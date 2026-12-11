// Files the popup hands to the worker for upload. A popup closes as soon as it loses focus, so the files wait here,
// in the extension's own IndexedDB, and the worker uploads them in the background. Each entry leaves when its upload ends.
const DB = 'tt-drop-queue';
const STORE = 'files';

function open(idb = globalThis.indexedDB) {
  return new Promise((resolve, reject) => {
    const request = idb.open(DB, 2);
    request.onupgradeneeded = () => {
      if (request.result.objectStoreNames.contains(STORE)) request.result.deleteObjectStore(STORE);
      request.result.createObjectStore(STORE, { autoIncrement: true });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function finish(transaction, value) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve(typeof value === 'function' ? value() : value);
    transaction.onerror = transaction.onabort = () => reject(transaction.error);
  });
}

async function withStore(mode, fn) {
  const db = await open();
  try {
    const transaction = db.transaction(STORE, mode);
    const result = fn(transaction.objectStore(STORE));
    return await finish(transaction, () => (result && 'result' in result ? result.result : undefined));
  } finally { db.close(); }
}

// The upload key goes with the file, so a worker restart resumes the same reservation instead of starting over.
// The place is where the files go: the storage (fast or slow) and the folder open at the time, or the root.
// A file from a dropped folder carries its folder path (the dropped folder first), so the same tree is made in Cloud.
export function queueFiles(files, place = {}) {
  const tier = place.tier === 'slow' ? 'slow' : 'fast';
  const folder = Number.isSafeInteger(place.folder) && place.folder > 0 ? place.folder : null;
  return withStore('readwrite', store => {
    for (const entry of files) {
      const file = entry instanceof Blob ? entry : entry.file;
      const dirs = entry instanceof Blob ? [] : cleanDirs(entry.dirs);
      store.add({ file, key: crypto.randomUUID(), tier, folder, dirs });
    }
  });
}

export function cleanDirs(dirs) {
  return Array.isArray(dirs) ? dirs.filter(name => typeof name === 'string' && name.trim() && name !== '.' && name !== '..' && !/[\u0000-\u001f/\\]/.test(name)).map(name => name.slice(0, 255)).slice(0, 19) : [];
}

export function queuedKeys() {
  return withStore('readonly', store => store.getAllKeys());
}

export async function readQueued(id) {
  const entry = await withStore('readonly', store => store.get(id));
  return entry && entry.file instanceof Blob && typeof entry.key === 'string' ? entry : null;
}

export function removeQueued(id) {
  return withStore('readwrite', store => store.delete(id));
}

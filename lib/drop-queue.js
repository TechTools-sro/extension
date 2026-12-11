// Files dropped on the popup wait here for the uploader page, because a popup closes as soon as it loses focus.
// The store belongs to the extension alone, holds only the dropped files and is emptied when the uploader takes them.
const DB = 'tt-drop-queue';
const STORE = 'files';

function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { autoIncrement: true });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function done(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = transaction.onabort = () => reject(transaction.error);
  });
}

export async function queueFiles(files) {
  const db = await open();
  try {
    const transaction = db.transaction(STORE, 'readwrite');
    for (const file of files) transaction.objectStore(STORE).add(file);
    await done(transaction);
  } finally { db.close(); }
}

export async function takeFiles() {
  const db = await open();
  try {
    const transaction = db.transaction(STORE, 'readwrite');
    const store = transaction.objectStore(STORE);
    const all = store.getAll();
    store.clear();
    await done(transaction);
    return all.result.filter(file => file instanceof File);
  } finally { db.close(); }
}

import { getJson, readAccount } from './cloud-api.js';
import { uploadFile } from './cloud-upload.js';
import { cleanDirs, queuedKeys, readQueued, removeQueued } from './drop-queue.js';

const KEEP_UPLOADED = 20;

export function uploadCode(error) {
  if (error?.status === 401) return 'SIGNED_OUT';
  if (error?.status === 409 && error.code !== 'UPLOAD_KEY_REUSED') return 'ACCOUNT';
  if (error?.status === 429) return 'RATE_LIMITED';
  if (error?.status === 503 && !error.code) return 'STORAGE_UNAVAILABLE';
  return typeof error?.code === 'string' ? error.code : 'OTHER';
}

// The worker uploads what the popup queued, one file at a time, and tells every open popup how far it got.
// A finished file leaves the list and is reported once by its Cloud id, so the popup can show it in the file list.
// A failed file keeps its bytes in the queue until the person retries or dismisses it.
// Names and progress live in the worker's memory only.
// Existing folders of one storage, so a folder dropped again fills the folder already there instead of failing.
async function readFolders(owner, tier) {
  const { status, data } = await getJson('/cloud-space-api/folders?tier=' + tier, { 'X-Expected-Account-Id': String(owner) });
  return status === 200 && Array.isArray(data?.folders) ? data.folders : [];
}

export function cloudUploads(helperSession, { queue = { queuedKeys, readQueued, removeQueued }, account = readAccount, upload = uploadFile, folders = readFolders } = {}) {
  const items = [];
  const uploaded = [];
  const watchers = new Set();
  let running = false, finished = 0;
  let batch = { files: 0, bytes: 0, done: 0, sent: 0 };

  const snapshot = () => ({
    view: 'uploads', running, finished, batch: { ...batch },
    uploaded: uploaded.map(entry => ({ ...entry })),
    items: items.map(({ id, name, size, sent, state, code }) => ({ id, name, size, sent, state, code })),
  });
  function publish() {
    const message = snapshot();
    for (const port of watchers) {
      try { port.postMessage(message); } catch { watchers.delete(port); }
    }
  }

  function startBatchIfIdle() {
    if (!items.some(item => item.state === 'waiting' || item.state === 'active')) batch = { files: 0, bytes: 0, done: 0, sent: 0 };
  }

  async function collect() {
    for (const id of await queue.queuedKeys().catch(() => [])) {
      if (items.some(item => item.id === id)) continue;
      const entry = await queue.readQueued(id).catch(() => null);
      if (!entry) { await queue.removeQueued(id).catch(() => {}); continue; }
      items.push({ id, name: entry.file.name || 'file', size: entry.file.size, sent: 0, state: 'waiting', code: null, file: entry.file, key: entry.key,
        tier: entry.tier === 'slow' ? 'slow' : 'fast', folder: Number.isSafeInteger(entry.folder) ? entry.folder : null, dirs: cleanDirs(entry.dirs) });
      batch.files++;
      batch.bytes += entry.file.size;
    }
  }

  async function succeed(item, row) {
    items.splice(items.indexOf(item), 1);
    batch.done++;
    batch.sent += item.size - item.sent;
    finished++;
    uploaded.push({ seq: finished, file: Number.isSafeInteger(row?.id) ? row.id : null, name: item.name, at: Date.now(), tier: item.tier, folder: item.folder });
    if (uploaded.length > KEEP_UPLOADED) uploaded.shift();
    await queue.removeQueued(item.id).catch(() => {});
    publish();
  }

  // A failed file leaves the batch totals, a retry puts it back.
  function fail(item, code) {
    batch.sent -= item.sent;
    batch.files--;
    batch.bytes -= item.size;
    item.state = 'failed';
    item.code = code;
    item.sent = 0;
    publish();
  }

  // Finds or makes each folder on the path, one level at a time, and answers the deepest folder's id.
  // known maps "tier/parent/name" to an id for this batch; the storage's folder list is read once per batch.
  async function folderFor(item, owner, session, known) {
    let parent = item.folder;
    for (const name of item.dirs) {
      const key = `${item.tier}/${parent ?? 'root'}/${name}`;
      if (!known.has(key)) {
        const find = async (fresh) => {
          if (fresh || !known.has(item.tier)) known.set(item.tier, await folders(owner, item.tier));
          return known.get(item.tier).find(row => row.name === name && (row.parent_id ?? null) === parent)?.id ?? null;
        };
        let id = await find(false);
        if (!id) {
          const reply = await session.call({ view: 'folder', account: owner, name, tier: item.tier, parent });
          id = reply.folder?.id ?? (reply.code === 'FOLDER_EXISTS' ? await find(true) : null);
          if (!id) throw Object.assign(new Error('folder'), { status: reply.status, code: reply.code || 'FOLDER' });
        }
        known.set(key, id);
      }
      parent = known.get(key);
    }
    return parent;
  }

  async function run() {
    if (running) return;
    startBatchIfIdle();
    running = true;
    const session = helperSession();
    const known = new Map();
    let owner = null;
    try {
      for (;;) {
        await collect();
        const item = items.find(entry => entry.state === 'waiting');
        if (!item) break;
        if (!owner) {
          const reply = await account();
          if (reply.status !== 200) {
            for (const entry of items.filter(e => e.state === 'waiting')) fail(entry, reply.status === 401 ? 'SIGNED_OUT' : 'OTHER');
            continue;
          }
          owner = reply.account.id;
        }
        item.state = 'active';
        publish();
        try {
          const folder = item.dirs.length ? await folderFor(item, owner, session, known) : item.folder;
          const row = await upload(item.file, { account: owner, key: item.key, tier: item.tier, folder, call: request => session.call(request), onProgress: sent => {
            batch.sent += sent - item.sent;
            item.sent = sent;
            publish();
          } });
          await succeed(item, row);
        } catch (error) {
          const code = uploadCode(error);
          if (['SIGNED_OUT', 'ACCOUNT', 'PREMIUM_REQUIRED'].includes(code)) { owner = null; known.clear(); }
          fail(item, code);
        }
      }
    } finally {
      await session.release();
      running = false;
      publish();
    }
  }

  async function dismiss(item) {
    if (!item || item.state === 'active') return;
    items.splice(items.indexOf(item), 1);
    if (item.state === 'waiting') { batch.files--; batch.bytes -= item.size; }
    await queue.removeQueued(item.id).catch(() => {});
    publish();
  }

  function watch(port) {
    watchers.add(port);
    port.onDisconnect.addListener(() => watchers.delete(port));
    port.onMessage.addListener(request => {
      const item = items.find(entry => entry.id === request?.id);
      if (request?.view === 'start') run();
      else if (request?.view === 'dismiss') dismiss(item);
      else if (request?.view === 'clear') { for (const entry of items.filter(e => e.state === 'failed')) dismiss(entry); }
      else if (request?.view === 'retry' && item?.state === 'failed') {
        startBatchIfIdle();
        item.state = 'waiting';
        item.code = null;
        batch.files++;
        batch.bytes += item.size;
        publish();
        run();
      }
    });
    port.postMessage(snapshot());
  }

  return { watch, run };
}

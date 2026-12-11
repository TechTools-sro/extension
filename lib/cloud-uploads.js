import { readAccount } from './cloud-api.js';
import { uploadFile } from './cloud-upload.js';
import { queuedKeys, readQueued, removeQueued } from './drop-queue.js';

const KEEP_FINISHED = 50;

export function uploadCode(error) {
  if (error?.status === 401) return 'SIGNED_OUT';
  if (error?.status === 409 && error.code !== 'UPLOAD_KEY_REUSED') return 'ACCOUNT';
  if (error?.status === 429) return 'RATE_LIMITED';
  if (error?.status === 503 && !error.code) return 'STORAGE_UNAVAILABLE';
  return typeof error?.code === 'string' ? error.code : 'OTHER';
}

// The worker uploads what the popup queued, one file at a time, and tells every open popup how far it got.
// Names and progress live in the worker's memory only. The popup shows them while it is open.
export function cloudUploads(helperSession, { queue = { queuedKeys, readQueued, removeQueued }, account = readAccount, upload = uploadFile } = {}) {
  const items = [];
  const watchers = new Set();
  let running = false, finished = 0;

  const snapshot = () => ({
    view: 'uploads', finished, running,
    items: items.map(({ id, name, size, sent, state, code }) => ({ id, name, size, sent, state, code })),
  });
  function publish() {
    const message = snapshot();
    for (const port of watchers) {
      try { port.postMessage(message); } catch { watchers.delete(port); }
    }
  }

  async function collect() {
    for (const id of await queue.queuedKeys().catch(() => [])) {
      if (items.some(item => item.id === id)) continue;
      const entry = await queue.readQueued(id).catch(() => null);
      if (!entry) { await queue.removeQueued(id).catch(() => {}); continue; }
      items.push({ id, name: entry.file.name || 'file', size: entry.file.size, sent: 0, state: 'waiting', code: null, file: entry.file, key: entry.key });
    }
  }

  async function end(item, state, code = null) {
    item.state = state;
    item.code = code;
    if (state === 'done') { item.sent = item.size; finished++; }
    item.file = null;
    await queue.removeQueued(item.id).catch(() => {});
    publish();
  }

  async function run() {
    if (running) return;
    running = true;
    const session = helperSession();
    let owner = null;
    try {
      for (;;) {
        await collect();
        const item = items.find(entry => entry.state === 'waiting');
        if (!item) break;
        if (!owner) {
          const reply = await account();
          if (reply.status !== 200) {
            for (const entry of items.filter(e => e.state === 'waiting')) await end(entry, 'failed', reply.status === 401 ? 'SIGNED_OUT' : 'OTHER');
            continue;
          }
          owner = reply.account.id;
        }
        item.state = 'active';
        publish();
        try {
          await upload(item.file, { account: owner, key: item.key, call: request => session.call(request), onProgress: sent => { item.sent = sent; publish(); } });
          await end(item, 'done');
        } catch (error) {
          const code = uploadCode(error);
          if (['SIGNED_OUT', 'ACCOUNT', 'PREMIUM_REQUIRED'].includes(code)) owner = null;
          await end(item, 'failed', code);
        }
      }
    } finally {
      await session.release();
      running = false;
      const over = items.filter(item => item.state === 'done' || item.state === 'failed').length - KEEP_FINISHED;
      if (over > 0) items.splice(0, over);
      publish();
    }
  }

  function watch(port) {
    watchers.add(port);
    port.onDisconnect.addListener(() => watchers.delete(port));
    port.onMessage.addListener(request => {
      if (request?.view === 'start') run();
      else if (request?.view === 'clear') {
        for (let i = items.length - 1; i >= 0; i--) if (items[i].state === 'done' || items[i].state === 'failed') items.splice(i, 1);
        publish();
      }
    });
    port.postMessage(snapshot());
  }

  return { watch, run };
}

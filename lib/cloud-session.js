import { CLOUD_HELPER_PATH, TECHTOOLS_ORIGIN } from './config.js';

export const HELPER_URL = TECHTOOLS_ORIGIN + CLOUD_HELPER_PATH;
const MARK_PREFIX = 'cloud-helper-';
const LOAD_TRIES = 100;
const PING_TRIES = 50;
const STEP_MS = 100;
const SHARE_TIMEOUT_MS = 190000;
const UPLOAD_TIMEOUT_MS = 190000;
const positive = value => Number.isSafeInteger(value) && value > 0;

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); })])
    .finally(() => clearTimeout(timer));
}

// Reads go straight from extension pages. Share and uploads are writes the server takes from a techtools.cz page alone,
// so they run in a script-free helper page the worker opens in the background and closes again.
export function connectCloud(browser, { delay = ms => new Promise(resolve => setTimeout(resolve, ms)), uploader = null } = {}) {
  const marker = id => MARK_PREFIX + id;
  let uploads = null;

  async function closeHelper(id) {
    const tab = await browser.tabs.get(id).catch(() => null);
    if (tab && (tab.pendingUrl || tab.url) === HELPER_URL) await browser.tabs.remove(id).catch(() => {});
    await browser.storage.session.remove(marker(id)).catch(() => {});
  }

  // A worker that died during a share left its helper open: only a tab it marked itself is closed.
  async function sweep() {
    const stored = await browser.storage.session.get(null).catch(() => ({}));
    for (const key of Object.keys(stored ?? {})) {
      if (key.startsWith(MARK_PREFIX)) await closeHelper(Number(key.slice(MARK_PREFIX.length)));
    }
  }

  async function ready(id, isClosed) {
    for (let i = 0; i < LOAD_TRIES && !isClosed(); i++) {
      const tab = await browser.tabs.get(id).catch(() => null);
      if (!tab) return false;
      if (tab.status === 'complete' && tab.url === HELPER_URL) break;
      await delay(STEP_MS);
    }
    for (let i = 0; i < PING_TRIES && !isClosed(); i++) {
      const reply = await withTimeout(browser.tabs.sendMessage(id, { type: 'cloud-ping' }, { frameId: 0 }), 1000).catch(() => null);
      if (reply?.ready === true) return true;
      await delay(STEP_MS);
    }
    return false;
  }

  async function openHelper(isClosed) {
    const tab = await browser.tabs.create({ url: HELPER_URL, active: false });
    await browser.storage.session.set({ [marker(tab.id)]: true });
    if (isClosed() || !(await ready(tab.id, isClosed))) {
      await closeHelper(tab.id);
      return null;
    }
    return tab.id;
  }

  // Share: one helper page for one request, opened and closed around it.
  function servePopup(port) {
    let closed = false, helper = null, busy = false;
    const isClosed = () => closed;
    async function release() {
      if (helper === null) return;
      const id = helper;
      helper = null;
      await closeHelper(id);
    }
    port.onDisconnect.addListener(() => {
      closed = true;
      release();
    });

    async function share(request) {
      const tab = await browser.tabs.create({ url: HELPER_URL, active: false });
      helper = tab.id;
      await browser.storage.session.set({ [marker(tab.id)]: true });
      if (closed || !(await ready(tab.id, isClosed))) return { status: 503 };
      // A publication can succeed even if its reply is lost, so it is sent once and never retried.
      const reply = await withTimeout(browser.tabs.sendMessage(tab.id, { type: 'cloud-share', account: request.account, file: request.file },
        { frameId: 0 }), SHARE_TIMEOUT_MS).catch(() => null);
      return reply && Number.isSafeInteger(reply.status) ? reply : { status: 503 };
    }

    port.onMessage.addListener(async request => {
      if (request?.view !== 'share' || busy || !Number.isSafeInteger(request.seq) ||
          !positive(request.account) || !positive(request.file)) return;
      busy = true;
      let result;
      try { result = await share(request); } catch { result = { status: 503 }; }
      await release();
      busy = false;
      if (!closed) port.postMessage({ seq: request.seq, status: result.status, url: result.url, expires: result.expires });
    });
  }

  // Uploads: one helper page serves a whole batch of reservations and chunks, one at a time, and closes after it.
  function helperSession() {
    let helper = null, done = false;
    const isClosed = () => done;
    function forward(request) {
      if (request.view === 'reserve') {
        const { name, size, key } = request;
        if (typeof name !== 'string' || !name || !Number.isSafeInteger(size) || size < 0 || typeof key !== 'string') return null;
        const tier = request.tier === 'slow' ? 'slow' : 'fast';
        const folder = positive(request.folder) ? request.folder : null;
        return { type: 'cloud-reserve', account: request.account, name, size, key, tier, folder };
      }
      if (request.view === 'folder') {
        if (typeof request.name !== 'string' || !request.name || (request.parent != null && !positive(request.parent))) return null;
        return { type: 'cloud-folder', account: request.account, name: request.name, tier: request.tier === 'slow' ? 'slow' : 'fast', parent: request.parent ?? null };
      }
      if (request.view === 'chunk') {
        if (!positive(request.file) || !Number.isSafeInteger(request.offset) || request.offset < 0 || typeof request.data !== 'string') return null;
        return { type: 'cloud-chunk', account: request.account, file: request.file, offset: request.offset, data: request.data };
      }
      return null;
    }
    async function call(request) {
      const message = positive(request?.account) ? forward(request) : null;
      if (!message) return { status: 400 };
      if (helper !== null && !(await browser.tabs.get(helper).catch(() => null))) helper = null;
      helper ??= await openHelper(isClosed);
      if (helper === null) return { status: 503 };
      const reply = await withTimeout(browser.tabs.sendMessage(helper, message, { frameId: 0 }), UPLOAD_TIMEOUT_MS).catch(() => null);
      return reply && Number.isSafeInteger(reply.status) ? { status: reply.status, code: reply.code ?? null, file: reply.file ?? null, folder: reply.folder ?? null } : { status: 503 };
    }
    async function release() {
      done = true;
      if (helper === null) return;
      const id = helper;
      helper = null;
      await closeHelper(id);
    }
    return { call, release };
  }

  browser.runtime.onConnect.addListener(port => {
    if (port.sender?.id !== browser.runtime.id || port.sender.url !== browser.runtime.getURL('popup.html')) return;
    if (port.name === 'tt-cloud') servePopup(port);
    else if (port.name === 'tt-cloud-upload') uploads?.watch(port);
  });

  uploads = uploader ? uploader(helperSession) : null;
  return { sweep, uploads };
}

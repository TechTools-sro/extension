import { CLOUD_HELPER_PATH, TECHTOOLS_ORIGIN } from './config.js';

export const HELPER_URL = TECHTOOLS_ORIGIN + CLOUD_HELPER_PATH;
const MARK_PREFIX = 'cloud-helper-';
const LOAD_TRIES = 100;
const PING_TRIES = 50;
const STEP_MS = 100;
const SHARE_TIMEOUT_MS = 190000;
const positive = value => Number.isSafeInteger(value) && value > 0;

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); })])
    .finally(() => clearTimeout(timer));
}

// Reads go straight from the popup. Only Share is a write that the server takes from a techtools.cz page alone,
// so it runs in a script-free helper page the worker opens in the background and closes again.
export function connectCloud(browser, { delay = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const marker = id => MARK_PREFIX + id;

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

  browser.runtime.onConnect.addListener(port => {
    if (port.name !== 'tt-cloud' || port.sender?.id !== browser.runtime.id ||
        port.sender.url !== browser.runtime.getURL('popup.html')) return;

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
  });

  return { sweep };
}

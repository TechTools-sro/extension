import { TECHTOOLS_ORIGIN } from './config.js';

const SESSION_PAGE = TECHTOOLS_ORIGIN + '/tools/magic-extension/session.html';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export function connectCloud(browser) {
  browser.runtime.onConnect.addListener(port => {
    if (port.name !== 'tt-cloud' || port.sender?.id !== browser.runtime.id ||
        port.sender.url !== browser.runtime.getURL('popup.html')) return;

    let closed = false, helper, tabId;
    const marker = id => 'cloud-helper-' + id;
    async function releaseHelper() {
      if (!helper) return;
      const id = helper;
      helper = undefined;
      const tab = await browser.tabs.get(id).catch(() => null);
      if (tab && !tab.active && (tab.pendingUrl || tab.url) === SESSION_PAGE) {
        await browser.tabs.remove(tab.id).catch(() => {});
      }
      await browser.storage.session.remove(marker(id));
    }
    port.onDisconnect.addListener(() => {
      closed = true;
      releaseHelper();
    });

    async function read(tab, request) {
      return browser.tabs.sendMessage(tab, { type: 'cloud-read', view: request.view,
        account: request.account, before: request.before, file: request.file }, { frameId: 0 });
    }
    async function requestData(request) {
      // A publication can succeed even if the reply is lost. Dispatch that write only once.
      if (request.view === 'share') return tabId === undefined ? { status: 503 } : await read(tabId, request);
      if (tabId !== undefined) {
        try {
          const result = await read(tabId, request);
          if (result) return result;
        } catch {
          // Its tab may have been closed between popup actions.
        }
        tabId = undefined;
      }
      const tabs = await browser.tabs.query({ url: TECHTOOLS_ORIGIN + '/' + '*' });
      for (const tab of tabs.filter(tab => !tab.discarded && !tab.incognito)) {
        if (closed) return;
        try {
          // Reclaim our own temporary tab after a worker restart.
          if (tab.url === SESSION_PAGE && !tab.active && (await browser.storage.session.get(marker(tab.id)))[marker(tab.id)]) {
            helper = tab.id;
            if (closed) { await releaseHelper(); return; }
          }
          const result = await read(tab.id, request);
          if (result) { tabId = tab.id; return result; }
        } catch {
          // A navigated or pre-update tab may have no content script.
        }
      }
      if (closed) return;
      if (helper) {
        const previous = await browser.tabs.get(helper).catch(() => null);
        if (previous && (previous.pendingUrl || previous.url) === SESSION_PAGE) {
          // Keep one helper through an outage. Explicit Retry can reopen it.
          throw new Error('unavailable');
        }
        await releaseHelper();
      }
      const created = await browser.tabs.create({ url: SESSION_PAGE, active: false });
      await browser.storage.session.set({ [marker(created.id)]: true });
      helper = created.id;
      if (closed) { await releaseHelper(); return; }
      for (let attempt = 0; !closed && attempt < 40; attempt++) {
        try {
          const result = await read(helper, request);
          if (result) { tabId = helper; return result; }
        } catch {
          // The first-party page is still loading.
        }
        await delay(100);
      }
      throw new Error('unavailable');
    }
    let queue = Promise.resolve();
    port.onMessage.addListener(request => {
      if (!['files', 'account', 'download', 'share'].includes(request?.view) || !Number.isSafeInteger(request.seq)) return;
      queue = queue.then(async () => {
        if (closed) return;
        let result;
        try { result = await requestData(request); } catch { result = { status: 503 }; }
        if (!closed) port.postMessage({ seq: request.seq, ...result });
      }).catch(() => {});
    });
  });
}

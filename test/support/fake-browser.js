import { startWorker } from '../../lib/tracker.js';

export const RUNTIME_ID = 'abcdefghijklmnopabcdefghijklmnop';
export const WINDOW_NONE = -1;
export const TRACKING = ['tabs', 'idle', 'webNavigation'];

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

class FakeEvent {
  constructor() {
    this.listeners = [];
  }
  addListener(fn) {
    this.listeners.push(fn);
  }
  fire(...args) {
    return this.listeners.map((fn) => fn(...args));
  }
}

class StorageArea {
  constructor() {
    this.data = {};
    this.accessLevel = null;
    this.rejectWrites = 0;
  }
  async get(keys) {
    if (keys === null || keys === undefined) return clone(this.data);
    const out = {};
    for (const key of Array.isArray(keys) ? keys : [keys]) {
      if (this.data[key] !== undefined) out[key] = clone(this.data[key]);
    }
    return out;
  }
  async set(items) {
    if (this.rejectWrites > 0) {
      this.rejectWrites -= 1;
      throw new Error('storage write refused');
    }
    Object.assign(this.data, clone(items));
  }
  async remove(keys) {
    for (const key of Array.isArray(keys) ? keys : [keys]) delete this.data[key];
  }
  async setAccessLevel(options) {
    this.accessLevel = options.accessLevel;
  }
}

export function okResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

// A browser whose tabs, windows, storage and clock outlive any worker instance, as in real Chrome.
export class FakeBrowser {
  constructor({ start = Date.UTC(2026, 10, 4, 10, 0, 0), granted = [] } = {}) {
    this.time = start;
    this.local = new StorageArea();
    this.session = new StorageArea();
    this.tabs = [];
    this.windows = [{ id: 1, type: 'normal', focused: true }];
    this.nextTabId = 100;
    this.nextDocumentId = 1;
    this.idleState = 'active';
    this.alarms = new Map();
    this.alarmCreates = [];
    this.timers = [];
    this.nextTimerId = 1;
    this.requests = [];
    this.server = (request) => this.defaultServer(request);
    this.platform = { os: 'linux', arch: 'x86-64', nacl_arch: 'x86-64' };
    this.createdTabs = [];
    this.grantedPermissions = new Set(granted);
    this.permissionRequests = [];
    this.allowPermissionRequests = true;
    this.downloadsApi = null;
    this.badgeText = null;
    this.worker = null;
    this.chrome = null;
  }

  now() {
    return this.time;
  }

  defaultServer(request) {
    if (request.url.endsWith('/sync')) {
      return okResponse({ success: true, received: request.body.analytics.length, duplicates: 0, rejected: [], truncated: false });
    }
    if (request.url.endsWith('/summary')) {
      return okResponse({ userId: request.body.userId, dateRange: { start: request.body.start_date, end: request.body.end_date }, summary: { totalVisits: 3, totalTimeSeconds: 120, totalTimeFormatted: '2m', uniqueDomains: 2, averageTimePerVisit: 40 } });
    }
    return new Response('', { status: 204 });
  }

  async fetch(url, init = {}) {
    const request = { url, init, body: init.body ? JSON.parse(init.body) : null, at: this.time };
    this.requests.push(request);
    return this.server(request);
  }

  syncBodies() {
    return this.requests.filter((r) => r.url.endsWith('/sync')).map((r) => r.body);
  }

  sentRows(type) {
    const rows = this.syncBodies().flatMap((body) => body.analytics);
    return type ? rows.filter((row) => row.type === type) : rows;
  }

  storedRows(type) {
    const rows = this.local.data.outbox ?? [];
    return type ? rows.filter((row) => row.type === type) : rows;
  }

  // Every row the worker produced, whether it is still queued or already went out.
  everRows(type) {
    const seen = new Set();
    const rows = [];
    for (const row of [...this.sentRows(), ...this.storedRows()]) {
      const key = row.eventId ?? JSON.stringify(row.data);
      if (seen.has(key) || (type && row.type !== type)) continue;
      seen.add(key);
      rows.push(row);
    }
    return rows.sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
  }

  buildChrome() {
    const browser = this;
    const events = {};
    const event = (name) => {
      events[name] = new FakeEvent();
      return events[name];
    };
    const tabView = (tab) => clone(tab);
    const api = {
      runtime: {
        id: RUNTIME_ID,
        lastError: undefined,
        getManifest: () => ({ version: '2.0.0' }),
        getPlatformInfo: async () => browser.platform,
        getURL: (path) => `chrome-extension://${RUNTIME_ID}/${path}`,
        setUninstallURL: async (url) => {
          browser.uninstallUrl = url;
        },
        onMessage: event('runtime.onMessage'),
        onStartup: event('runtime.onStartup'),
        onInstalled: event('runtime.onInstalled'),
      },
      storage: { local: browser.local, session: browser.session },
      alarms: {
        get: async (name) => (browser.alarms.has(name) ? { name, ...browser.alarms.get(name) } : undefined),
        create: async (name, info) => {
          browser.alarmCreates.push(name);
          browser.alarms.set(name, { periodMs: info.periodInMinutes * 60000, due: browser.time + info.periodInMinutes * 60000 });
        },
        clear: async (name) => browser.alarms.delete(name),
        onAlarm: event('alarms.onAlarm'),
      },
      action: {
        setBadgeText: async ({ text }) => {
          browser.badgeText = text;
        },
        setBadgeBackgroundColor: async () => {},
      },
      permissions: {
        contains: async ({ permissions }) => permissions.every((p) => browser.grantedPermissions.has(p)),
        getAll: async () => ({ permissions: [...browser.grantedPermissions], origins: ['https://techtools.cz/*'] }),
        request: async ({ permissions }) => {
          browser.permissionRequests.push(permissions);
          if (!browser.allowPermissionRequests) return false;
          await browser.grant(permissions);
          return true;
        },
        remove: async ({ permissions }) => {
          await browser.revoke(permissions);
          return true;
        },
        onAdded: event('permissions.onAdded'),
        onRemoved: event('permissions.onRemoved'),
      },
      tabs: {
        query: async (filter = {}) => {
          let result = browser.tabs;
          if (filter.active !== undefined) result = result.filter((t) => t.active === filter.active);
          if (filter.windowId !== undefined) result = result.filter((t) => t.windowId === filter.windowId);
          if (filter.audible !== undefined) result = result.filter((t) => Boolean(t.audible) === filter.audible);
          if (filter.lastFocusedWindow) {
            const last = browser.windows.find((w) => w.focused) ?? browser.windows[0];
            result = result.filter((t) => t.windowId === last?.id);
          }
          return result.map(tabView);
        },
        create: async ({ url }) => {
          browser.createdTabs.push(url);
          return { id: 999, url };
        },
        onActivated: event('tabs.onActivated'),
        onUpdated: event('tabs.onUpdated'),
        onCreated: event('tabs.onCreated'),
        onRemoved: event('tabs.onRemoved'),
        onReplaced: event('tabs.onReplaced'),
        onAttached: event('tabs.onAttached'),
      },
      windows: {
        WINDOW_ID_NONE: WINDOW_NONE,
        getLastFocused: async () => {
          const win = browser.windows.find((w) => w.focused) ?? browser.windows[0];
          if (!win) throw new Error('No last-focused window');
          return clone(win);
        },
        getAll: async () => browser.windows.filter((w) => w.type === 'normal').map(clone),
        onFocusChanged: event('windows.onFocusChanged'),
        onCreated: event('windows.onCreated'),
      },
    };
    browser.events = events;
    browser.attachOptional(api);
    return api;
  }

  // An optional API exists only once its permission is granted, as in Chrome.
  attachOptional(api) {
    const browser = this;
    const event = (name) => {
      this.events[name] = this.events[name] ?? new FakeEvent();
      return this.events[name];
    };
    if (this.grantedPermissions.has('idle') && !api.idle) {
      api.idle = {
        setDetectionInterval: (seconds) => {
          browser.idleInterval = seconds;
        },
        queryState: async () => browser.idleState,
        onStateChanged: event('idle.onStateChanged'),
      };
    }
    if (this.grantedPermissions.has('webNavigation') && !api.webNavigation) {
      api.webNavigation = {
        onCommitted: event('webNavigation.onCommitted'),
        onHistoryStateUpdated: event('webNavigation.onHistoryStateUpdated'),
        onReferenceFragmentUpdated: event('webNavigation.onReferenceFragmentUpdated'),
        onCreatedNavigationTarget: event('webNavigation.onCreatedNavigationTarget'),
        onErrorOccurred: event('webNavigation.onErrorOccurred'),
      };
    }
    if (this.grantedPermissions.has('downloads') && !api.downloads) {
      api.downloads = {
        onCreated: event('downloads.onCreated'),
        onChanged: event('downloads.onChanged'),
      };
    }
  }

  async grant(permissions) {
    const added = permissions.filter((p) => !this.grantedPermissions.has(p));
    for (const p of added) this.grantedPermissions.add(p);
    if (!this.chrome || added.length === 0) return;
    this.attachOptional(this.chrome);
    await this.fire('permissions.onAdded', { permissions: added, origins: [] });
  }

  async revoke(permissions) {
    const removed = permissions.filter((p) => this.grantedPermissions.has(p));
    for (const p of removed) this.grantedPermissions.delete(p);
    if (!this.chrome || removed.length === 0) return;
    await this.fire('permissions.onRemoved', { permissions: removed, origins: [] });
  }

  async boot() {
    this.chrome = this.buildChrome();
    this.worker = startWorker(this.chrome, {
      now: () => this.time,
      fetch: (url, init) => this.fetch(url, init),
      setTimeout: (fn, ms) => {
        const id = this.nextTimerId;
        this.nextTimerId += 1;
        this.timers.push({ id, at: this.time + ms, fn });
        return id;
      },
      clearTimeout: (id) => {
        this.timers = this.timers.filter((timer) => timer.id !== id);
      },
    });
    await this.worker.ready;
    return this;
  }

  // Worker death: its memory, listeners and timers vanish, the browser and its storage stay.
  killWorker() {
    this.worker = null;
    this.chrome = null;
    this.events = null;
    this.timers = [];
  }

  async restartWorker() {
    this.killWorker();
    return this.boot();
  }

  async restartBrowser() {
    this.killWorker();
    this.session = new StorageArea();
    await this.boot();
    await this.fire('runtime.onStartup');
  }

  async settle() {
    for (let i = 0; i < 6; i += 1) {
      await this.worker?.whenIdle();
      await new Promise((resolve) => setImmediate(resolve));
    }
    await this.worker?.whenIdle();
  }

  async fire(name, ...args) {
    if (!this.events) await this.boot();
    if (this.held) {
      this.held.push([name, args]);
      return;
    }
    this.events[name]?.fire(...args);
    await this.settle();
  }

  // Queue lag: Chrome's tab state runs ahead of the events the worker has been given. Events raised in `steps` arrive after it.
  async lagged(steps) {
    this.held = [];
    await steps();
    const held = this.held;
    this.held = null;
    for (const [name, args] of held) await this.fire(name, ...args);
  }

  async advance(ms) {
    const end = this.time + ms;
    for (;;) {
      const nextTimer = this.timers.reduce((min, t) => Math.min(min, t.at), Infinity);
      const nextAlarm = [...this.alarms.values()].reduce((min, a) => Math.min(min, a.due), Infinity);
      const next = Math.min(nextTimer, nextAlarm);
      if (next > end) break;
      this.time = Math.max(this.time, next);
      const dueTimers = this.timers.filter((t) => t.at <= this.time);
      this.timers = this.timers.filter((t) => t.at > this.time);
      for (const timer of dueTimers) timer.fn();
      for (const [name, alarm] of this.alarms) {
        if (alarm.due <= this.time) {
          alarm.due = this.time + alarm.periodMs;
          await this.fire('alarms.onAlarm', { name });
        }
      }
      await this.settle();
    }
    this.time = end;
    await this.settle();
  }

  // Laptop sleep: the clock jumps, no alarm or timer ran meanwhile.
  sleep(ms) {
    this.time += ms;
    for (const alarm of this.alarms.values()) alarm.due = this.time + 1;
  }

  tab(id) {
    return this.tabs.find((t) => t.id === id);
  }

  addTab({ url, title = '', windowId = 1, active = false, audible = false, openerTabId } = {}) {
    const tab = { id: this.nextTabId, windowId, url, title, active, audible, status: 'complete', incognito: false, mutedInfo: { muted: false } };
    if (openerTabId !== undefined) tab.openerTabId = openerTabId;
    this.nextTabId += 1;
    this.tabs.push(tab);
    if (active) this.tabs.filter((t) => t.windowId === windowId && t.id !== tab.id).forEach((t) => { t.active = false; });
    return tab;
  }

  async openTab(options) {
    const tab = this.addTab(options);
    await this.fire('tabs.onCreated', clone(tab));
    if (tab.active) await this.fire('tabs.onActivated', { tabId: tab.id, windowId: tab.windowId });
    return tab;
  }

  async commit(tabId, url, { transitionType = 'link', transitionQualifiers = [], title = null, complete = true } = {}) {
    const tab = this.tab(tabId);
    tab.url = url;
    // Until a page names itself Chrome shows its address as the title, scheme omitted.
    tab.title = url.replace(/^https?:\/\//, '');
    await this.fire('tabs.onUpdated', tabId, { status: 'loading', url }, clone(tab));
    tab.documentId = `doc-${this.nextDocumentId}`;
    this.nextDocumentId += 1;
    await this.fire('webNavigation.onCommitted', { tabId, frameId: 0, parentFrameId: -1, url, documentId: tab.documentId, transitionType, transitionQualifiers, timeStamp: this.time, documentLifecycle: 'active' });
    if (title !== null) {
      tab.title = title;
      await this.fire('tabs.onUpdated', tabId, { title }, clone(tab));
    }
    if (complete) await this.fire('tabs.onUpdated', tabId, { status: 'complete' }, clone(tab));
  }

  async pushState(tabId, url, { title = null, transitionType = 'link', kind = 'spa' } = {}) {
    const tab = this.tab(tabId);
    tab.url = url;
    const name = kind === 'spa' ? 'webNavigation.onHistoryStateUpdated' : 'webNavigation.onReferenceFragmentUpdated';
    await this.fire('tabs.onUpdated', tabId, { status: 'loading', url }, clone(tab));
    await this.fire(name, { tabId, frameId: 0, url, transitionType, transitionQualifiers: [] });
    if (title !== null) {
      tab.title = title;
      await this.fire('tabs.onUpdated', tabId, { title }, clone(tab));
    }
    await this.fire('tabs.onUpdated', tabId, { status: 'complete' }, clone(tab));
  }

  // As recorded in Chrome: a URL event and the error, never a commit. ERR_ABORTED (Stop, a 204, a download) has no URL event.
  async failNavigation(tabId, url, error = 'net::ERR_EMPTY_RESPONSE') {
    const tab = this.tab(tabId);
    if (error !== 'net::ERR_ABORTED') {
      tab.url = url;
      await this.fire('tabs.onUpdated', tabId, { status: 'loading', url }, clone(tab));
    }
    await this.fire('webNavigation.onErrorOccurred', { tabId, frameId: 0, url, error });
    if (error !== 'net::ERR_ABORTED') await this.fire('tabs.onUpdated', tabId, { status: 'complete' }, clone(tab));
  }

  async activate(tabId) {
    const tab = this.tab(tabId);
    this.tabs.filter((t) => t.windowId === tab.windowId).forEach((t) => { t.active = t.id === tabId; });
    await this.fire('tabs.onActivated', { tabId, windowId: tab.windowId });
  }

  async closeTab(tabId, replacementId = null) {
    const tab = this.tab(tabId);
    this.tabs = this.tabs.filter((t) => t.id !== tabId);
    await this.fire('tabs.onRemoved', tabId, { windowId: tab.windowId, isWindowClosing: false });
    if (replacementId !== null) await this.activate(replacementId);
  }

  async focus(windowId) {
    this.windows.forEach((w) => { w.focused = w.id === windowId; });
    await this.fire('windows.onFocusChanged', windowId);
  }

  async setIdle(state) {
    this.idleState = state;
    await this.fire('idle.onStateChanged', state);
  }

  async setAudible(tabId, audible) {
    const tab = this.tab(tabId);
    tab.audible = audible;
    await this.fire('tabs.onUpdated', tabId, { audible }, clone(tab));
  }

  // Sends a message the way Chrome does and resolves with the reply, or undefined when no reply comes.
  async message(message, sender = this.pageSender()) {
    if (!this.events) await this.boot();
    let replied;
    const replyPromise = new Promise((resolve) => {
      const results = this.events['runtime.onMessage'].fire(message, sender, (reply) => {
        replied = reply;
        resolve(reply);
      });
      if (!results.includes(true)) resolve(undefined);
    });
    const reply = await replyPromise;
    await this.settle();
    return reply ?? replied;
  }

  pageSender(path = 'popup.html') {
    return { id: RUNTIME_ID, url: `chrome-extension://${RUNTIME_ID}/${path}`, origin: `chrome-extension://${RUNTIME_ID}` };
  }

  contentSender(url = 'https://techtools.cz/tools/magic-extension/app/', documentId = undefined) {
    return { id: RUNTIME_ID, url, origin: new URL(url).origin, frameId: 0, documentId, tab: { id: 5 } };
  }

  // A real load of the page in a tab of its own, and the sender its content script then has.
  async openedPageSender(url = 'https://techtools.cz/tools/magic-extension/app/') {
    const tab = await this.openTab({ url: 'about:blank' });
    await this.commit(tab.id, url);
    return this.contentSender(url, tab.documentId);
  }

  // The welcome page asks Chrome for the Activity permissions in the click, then gives consent.
  async consent(settings = {}, { grant = true } = {}) {
    if (!this.worker) await this.boot();
    if (grant) await this.grant(TRACKING);
    return this.message({ action: 'giveConsent', settings }, this.pageSender('welcome.html'));
  }

  async sync() {
    return this.message({ action: 'syncNow' });
  }
}

export async function startedBrowser(options = {}) {
  const browser = new FakeBrowser(options);
  await browser.boot();
  await browser.consent(options.settings ?? {});
  return browser;
}

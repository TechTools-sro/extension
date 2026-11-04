import { WINDOW_NONE } from './config.js';

const SESSION_KEY = 'liveState';
const MIRROR_KEY = 'segmentMirror';
const MARKED_KEY = 'markedTabs';

export function createSerial() {
  let tail = Promise.resolve();
  return (task) => {
    const result = tail.then(task);
    tail = result.then(() => {}, () => {});
    return result;
  };
}

export function createLocalWriter(chrome) {
  let pending = {};
  return {
    put(key, value) {
      pending[key] = value;
    },
    async flush() {
      const batch = pending;
      if (Object.keys(batch).length === 0) return;
      pending = {};
      try {
        await chrome.storage.local.set(batch);
      } catch (error) {
        pending = { ...batch, ...pending };
        throw error;
      }
    },
  };
}

export function blankState() {
  return {
    focusedWindowId: WINDOW_NONE,
    idleState: 'active',
    lastTick: 0,
    segment: null,
    tabs: {},
    audible: {},
    downloads: {},
    pairingDocs: [],
  };
}

export function createStateStore(chrome, writer) {
  let mirrored = '';
  let marked = null;
  return {
    async loadLive() {
      const stored = await chrome.storage.session.get([SESSION_KEY]);
      return stored[SESSION_KEY] ?? null;
    },
    async loadMirror() {
      const stored = await chrome.storage.local.get([MIRROR_KEY]);
      return stored[MIRROR_KEY] ?? null;
    },
    clearMirror() {
      mirrored = '';
      writer.put(MIRROR_KEY, null);
    },
    // The mirror survives a browser crash, where storage.session does not.
    putMirror(state) {
      const segment = state.segment;
      if (!segment) {
        if (mirrored !== 'none') writer.put(MIRROR_KEY, null);
        mirrored = 'none';
        return;
      }
      const mark = `${segment.tabId}|${segment.url}|${segment.start}|${segment.title}|${state.lastTick}`;
      if (mark === mirrored) return;
      mirrored = mark;
      writer.put(MIRROR_KEY, { segment, lastTick: state.lastTick });
    },
    async loadMarkedTabs() {
      const stored = await chrome.storage.local.get([MARKED_KEY]);
      return Array.isArray(stored[MARKED_KEY]) ? stored[MARKED_KEY] : [];
    },
    // Tabs opened during a pause, by id only.
    putMarkedTabs(state) {
      const ids = Object.keys(state.tabs).filter((tabId) => state.tabs[tabId].tainted).map(Number);
      const mark = ids.join(',');
      if (mark === marked) return;
      marked = mark;
      writer.put(MARKED_KEY, ids);
    },
    async saveLive(state) {
      await chrome.storage.session.set({ [SESSION_KEY]: state });
    },
  };
}

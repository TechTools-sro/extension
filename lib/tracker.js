import {
  ALARM_FLUSH, ALARM_HEARTBEAT, DASHBOARD_URL, EARLY_FLUSH_ROWS, FLUSH_MINUTES, FULL_NAV_SETTLE_MS,
  HEARTBEAT_MINUTES, IDLE_SECONDS, LANDING_URL, LEGACY_ALARMS, MAX_EXCLUDED_DOMAINS, MAX_GAP_MS, PAIRING_DOCS_KEPT, ROLL_MS, SAME_URL_DEDUPE_MS,
  SEED_SETTLE_MS, SOFT_NAV_DEBOUNCE_MS, SOFT_NAV_MAX_WAIT_MS, TRACKING_PERMISSIONS, WINDOW_NONE,
} from './config.js';
import { createBadge } from './badge.js';
import { createMailWatch } from './mail-watch.js';
import { createMessageRouter, isPairingPage } from './messages.js';
import { createOutbox, migrateLegacyQueue, readClientInfo } from './outbox.js';
import {
  classifyUrl, cleanTitle, isClientRedirect, isExcluded, localDate, localDateDaysBack, mapTransition, maskId, normalizeDomainInput,
  nextLocalMidnight, parseWebUrl, siteKey,
} from './sanitize.js';
import { createPrefs } from './settings.js';
import { blankState, createLocalWriter, createSerial, createStateStore } from './state.js';
import { createStats } from './stats.js';

const DOWNLOAD_SIZE_FIELDS = ['fileSize', 'totalBytes'];

export function startWorker(chrome, deps = {}) {
  const now = deps.now ?? (() => Date.now());
  const fetchImpl = deps.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const timers = {
    set: deps.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms)),
    clear: deps.clearTimeout ?? ((id) => globalThis.clearTimeout(id)),
  };
  const makeId = deps.makeId ?? (() => globalThis.crypto.randomUUID());
  const extensionOrigin = chrome.runtime.getURL('').replace(/\/$/, '');

  const serial = createSerial();
  const writer = createLocalWriter(chrome);
  const store = createStateStore(chrome, writer);
  const prefs = createPrefs(chrome, writer, now);
  const stats = createStats(chrome, writer);
  const badge = createBadge(chrome);
  const mailWatch = createMailWatch(chrome, badge, { fetchImpl });
  let clientPromise = null;
  const clientInfo = () => {
    clientPromise = clientPromise ?? readClientInfo(chrome);
    return clientPromise;
  };
  const outbox = createOutbox({ chrome, writer, fetchImpl, now, timers, locked, prefs, stats, clientInfo, makeId, onRevoked: stopForRevokedId });

  let state = blankState();
  let dueTimer = null;
  let downloadsBound = false;
  let trackingBound = false;
  // Activity is optional: its browser permissions are asked for when it is turned on and given back when it is turned off.
  let hasPerms = false;

  async function commit() {
    outbox.persist();
    stats.persist();
    store.putMirror(state);
    store.putMarkedTabs(state);
    await writer.flush();
    await store.saveLive(state);
  }

  // Every state change runs here, one at a time, and is stored before the next one starts.
  function locked(task) {
    return serial(async () => {
      const result = await task(now());
      await commit();
      return result;
    });
  }

  function listen(event, handler) {
    event.addListener((...args) => {
      locked((t) => handler(t, ...args)).catch(() => {});
    });
  }

  const tracking = () => prefs.consented && hasPerms && !prefs.paused && !prefs.revoked;

  function clearLiveState() {
    state.segment = null;
    state.tabs = {};
    state.audible = {};
    state.downloads = {};
  }

  // The server said this id belongs to a closed account: nothing recorded under it may go anywhere.
  function stopForRevokedId() {
    prefs.setRevoked(true);
    clearLiveState();
    stats.clear();
    updateBadge();
  }

  function blankTab() {
    return { url: null, domain: null, title: '', visitUrl: null, visitAt: 0, fromDomain: null, tainted: false, failed: false, pending: null };
  }

  function tabInfo(tabId) {
    if (!state.tabs[tabId]) state.tabs[tabId] = blankTab();
    return state.tabs[tabId];
  }

  // A pause forgets every page, but a page opened during an earlier pause stays marked, and what was already sent is not a new visit.
  function pauseLiveState() {
    const tabs = Object.entries(state.tabs);
    clearLiveState();
    for (const [tabId, info] of tabs) {
      if (info.tainted || info.visitUrl) state.tabs[tabId] = { ...blankTab(), tainted: info.tainted, visitUrl: info.visitUrl, visitAt: info.visitAt };
    }
  }

  function appendTime(segment, start, end) {
    const duration = Math.round(Math.max(0, end - start) / 1000);
    if (duration < 1) return;
    outbox.append({
      type: 'timeSpent',
      timestamp: new Date(end).toISOString(),
      data: { url: segment.url, domain: segment.domain, title: segment.title, duration },
    });
  }

  // The server buckets time by the end stamp, so a segment over midnight is cut there: the old day's part ends a moment before it.
  function closeSegment(end) {
    const segment = state.segment;
    state.segment = null;
    if (!segment) return;
    const midnight = nextLocalMidnight(segment.start);
    if (end < midnight) {
      appendTime(segment, segment.start, end);
      return;
    }
    appendTime(segment, segment.start, midnight - 1);
    appendTime(segment, midnight, end);
  }

  function accrue(ms, t) {
    const date = localDate(t);
    const seconds = ms / 1000;
    if (state.idleState === 'idle') stats.add(date, 'idleSeconds', seconds);
    if (state.idleState === 'locked') stats.add(date, 'lockedSeconds', seconds);
    for (const domain of new Set(Object.values(state.audible))) stats.addAudible(date, domain, seconds);
  }

  // Runs first in every event: a gap over the limit means the machine slept, so nothing is credited for it.
  function beat(t) {
    const previous = state.lastTick;
    state.lastTick = t;
    if (!tracking() || !previous) return;
    const gap = t - previous;
    if (gap > MAX_GAP_MS || gap < 0) {
      closeSegment(previous);
    } else if (gap > 0) {
      accrue(gap, t);
    }
  }

  function makeVisit(p, info) {
    outbox.append({
      type: 'pageVisit',
      timestamp: new Date(p.at).toISOString(),
      data: { url: p.url, domain: p.domain, title: info.title, referrer: p.referrer, transition: p.transition, navKind: p.navKind, redirect: p.redirect },
    });
  }

  function emitVisit(info) {
    const p = info.pending;
    info.pending = null;
    if (info.visitUrl === p.url && p.at - info.visitAt < SAME_URL_DEDUPE_MS) return;
    makeVisit(p, info);
    info.visitUrl = p.url;
    info.visitAt = p.at;
  }

  function processDue(t) {
    for (const info of Object.values(state.tabs)) {
      if (info.pending?.seen && info.pending.dueAt <= t) emitVisit(info);
    }
  }

  function armDueTimer(t) {
    if (dueTimer !== null) timers.clear(dueTimer);
    dueTimer = null;
    let earliest = Infinity;
    for (const info of Object.values(state.tabs)) {
      if (info.pending?.seen && info.pending.dueAt < earliest) earliest = info.pending.dueAt;
    }
    if (earliest === Infinity) return;
    dueTimer = timers.set(() => {
      dueTimer = null;
      locked(async (when) => {
        beat(when);
        processDue(when);
        await evaluate(when);
      }).catch(() => {});
    }, Math.max(0, earliest - t) + 5);
  }

  async function currentTarget() {
    if (!tracking() || state.focusedWindowId === WINDOW_NONE || state.idleState !== 'active') return null;
    let tab;
    try {
      [tab] = await chrome.tabs.query({ active: true, windowId: state.focusedWindowId });
    } catch {
      return null;
    }
    if (!tab || tab.incognito || state.tabs[tab.id]?.tainted || state.tabs[tab.id]?.failed) return null;
    const verdict = classifyUrl(tab.url, prefs.settings);
    if (verdict.status !== 'ok') return null;
    return { tabId: tab.id, windowId: tab.windowId, url: verdict.url, domain: verdict.domain, title: cleanTitle(tab.title, tab.url) };
  }

  function noteLive(target, t) {
    const info = tabInfo(target.tabId);
    // The tab is ahead of its queued events: they replay in order and merge or split this row, so only note that it was seen.
    if (info.pending && info.pending.url !== target.url) {
      if (!info.pending.seen) {
        info.pending.seen = true;
        info.pending.at = t;
      }
      return;
    }
    info.url = target.url;
    info.domain = target.domain;
    if (target.title) info.title = target.title;
    if (info.pending && !info.pending.seen && info.pending.url === info.visitUrl) info.pending = null;
    if (info.pending) {
      if (!info.pending.seen) {
        info.pending.seen = true;
        info.pending.at = t;
      }
    } else if (info.visitUrl !== target.url) {
      info.pending = { url: target.url, domain: target.domain, transition: 'other', navKind: 'full', redirect: false, referrer: '', at: t, firstAt: t, dueAt: t + SEED_SETTLE_MS, seen: true };
    }
  }

  // The one place that decides whether time counts: it recomputes the wanted segment and opens or closes to match.
  async function evaluate(t) {
    const target = await currentTarget();
    const open = state.segment;
    if (open && (!target || open.tabId !== target.tabId || open.url !== target.url)) closeSegment(t);
    if (target) {
      if (!state.segment) {
        state.segment = { ...target, start: t };
      } else if (target.title) {
        state.segment.title = target.title;
      }
      noteLive(target, t);
    }
    processDue(t);
    armDueTimer(t);
  }

  function syncAudibleTab(tab) {
    const verdict = classifyUrl(tab.url, prefs.settings);
    const counts = tab.audible && !tab.mutedInfo?.muted && verdict.status === 'ok' && !state.tabs[tab.id]?.tainted;
    if (counts) state.audible[tab.id] = verdict.domain;
    else delete state.audible[tab.id];
  }

  async function reconcileAudible() {
    try {
      const tabs = await chrome.tabs.query({ audible: true });
      state.audible = {};
      tabs.forEach(syncAudibleTab);
    } catch {
      // Keep the last known set when the query fails.
    }
  }

  async function updatePeaks(t) {
    try {
      const [tabs, windows] = await Promise.all([chrome.tabs.query({}), chrome.windows.getAll({ windowTypes: ['normal'] })]);
      const date = localDate(t);
      stats.peak(date, 'tabsPeak', tabs.length);
      stats.peak(date, 'windowsPeak', windows.length);
      const alive = new Set(tabs.map((tab) => String(tab.id)));
      for (const id of Object.keys(state.tabs)) {
        if (!alive.has(id)) delete state.tabs[id];
      }
    } catch {
      // Counters are best effort and never hold up tracking.
    }
  }

  async function readFocusAndIdle() {
    try {
      const win = await chrome.windows.getLastFocused();
      state.focusedWindowId = win?.focused ? win.id : WINDOW_NONE;
    } catch {
      state.focusedWindowId = WINDOW_NONE;
    }
    try {
      state.idleState = await chrome.idle.queryState(IDLE_SECONDS);
    } catch {
      // Keep the last known idle state.
    }
  }

  async function taintAllTabs() {
    try {
      for (const tab of await chrome.tabs.query({})) tabInfo(tab.id).tainted = true;
    } catch {
      // No tabs to mark.
    }
  }

  // An extension reload clears storage.session, so the marks of open tabs come back from storage.local.
  async function restoreMarkedTabs() {
    const marked = await store.loadMarkedTabs();
    if (!marked.length) return;
    try {
      for (const tab of await chrome.tabs.query({})) {
        if (marked.includes(tab.id)) tabInfo(tab.id).tainted = true;
      }
    } catch {
      // No tabs to mark.
    }
  }

  async function seed(t) {
    if (!tracking()) return;
    await readFocusAndIdle();
    await reconcileAudible();
    await updatePeaks(t);
    await evaluate(t);
  }

  async function ensureAlarms() {
    const wanted = [[ALARM_HEARTBEAT, HEARTBEAT_MINUTES], [ALARM_FLUSH, FLUSH_MINUTES]];
    for (const [name, periodInMinutes] of wanted) {
      if (!(await chrome.alarms.get(name))) await chrome.alarms.create(name, { periodInMinutes });
    }
  }

  function updateBadge() {
    const attention = prefs.consented && (prefs.revoked || !hasPerms);
    badge.setActivity(attention ? '!' : prefs.consented && prefs.paused ? 'II' : '');
  }

  async function migrateLegacy() {
    const stored = await chrome.storage.local.get(['pendingSync', 'brainToken']);
    if (stored.pendingSync !== undefined) {
      outbox.adopt(migrateLegacyQueue(stored.pendingSync, prefs.settings, makeId, now()));
      outbox.persist();
      // The same write as the rows, so a death in between cannot migrate them twice.
      writer.put('pendingSync', null);
      await writer.flush();
      await chrome.storage.local.remove(['pendingSync']);
    }
    if (stored.brainToken !== undefined) await chrome.storage.local.remove(['brainToken']);
    // The admin console sync was removed in 3.0: its throttle has no reader left.
    await chrome.storage.session.remove(['brainThrottle']).catch(() => {});
    for (const name of LEGACY_ALARMS) await chrome.alarms.clear(name);
  }

  async function permissionsHeld() {
    try {
      return await chrome.permissions.contains({ permissions: [...TRACKING_PERMISSIONS] });
    } catch {
      return false;
    }
  }

  async function boot(t) {
    await Promise.all([prefs.load(), stats.load(), outbox.load()]);
    hasPerms = await permissionsHeld();
    await migrateLegacy();
    const live = await store.loadLive();
    if (live) {
      state = { ...blankState(), ...live };
    } else {
      state = blankState();
      const mirror = await store.loadMirror();
      if (mirror?.segment && prefs.consented) {
        state.segment = mirror.segment;
        closeSegment(mirror.lastTick);
      }
      store.clearMirror();
      if (prefs.consented && prefs.paused) await taintAllTabs();
      else await restoreMarkedTabs();
    }
    updateBadge();
    if (!prefs.consented) return;
    prefs.ensureUserId();
    await ensureAlarms();
    Promise.resolve(chrome.runtime.setUninstallURL?.(LANDING_URL)).catch(() => {});
    beat(t);
    await seed(t);
  }

  async function heartbeat(t) {
    beat(t);
    if (!tracking()) return;
    await readFocusAndIdle();
    await reconcileAudible();
    await updatePeaks(t);
    const open = state.segment;
    if (open && (t - open.start >= ROLL_MS || localDate(open.start) !== localDate(t))) closeSegment(t);
    await evaluate(t);
  }

  function softNavPending(t, tabId, info, verdict, transition, redirect) {
    const previous = info.pending;
    const firstAt = previous?.firstAt ?? t;
    const dueAt = Math.min(t + SOFT_NAV_DEBOUNCE_MS, firstAt + SOFT_NAV_MAX_WAIT_MS);
    const seen = state.segment?.tabId === tabId || previous?.seen === true;
    if (previous?.navKind === 'full') {
      previous.url = verdict.url;
      previous.domain = verdict.domain;
      previous.dueAt = dueAt;
      previous.seen = seen;
    } else {
      info.pending = { url: verdict.url, domain: verdict.domain, transition, navKind: 'spa', redirect, referrer: '', at: t, firstAt, dueAt, seen };
    }
    info.url = verdict.url;
    info.domain = verdict.domain;
  }

  function forgetPage(info) {
    info.url = null;
    info.domain = null;
    info.title = '';
    info.pending = null;
    info.visitUrl = null;
  }

  async function onCommitted(t, details) {
    if (!prefs.consented || prefs.revoked) return;
    const info = tabInfo(details.tabId);
    if (prefs.paused) {
      info.tainted = true;
      info.visitUrl = null;
      return;
    }
    beat(t);
    info.failed = false;
    const transition = mapTransition(details.transitionType, details.transitionQualifiers);
    const verdict = classifyUrl(details.url, prefs.settings);
    if (verdict.status !== 'ok') {
      if (info.pending?.seen) emitVisit(info);
      forgetPage(info);
      info.fromDomain = null;
      info.tainted = false;
      await evaluate(t);
      return;
    }
    if (transition !== 'reload') info.tainted = false;
    if (info.tainted) return;
    const qualifiers = details.transitionQualifiers ?? [];
    const follows = (transition === 'link' || transition === 'form') && !qualifiers.includes('forward_back');
    const from = info.fromDomain || info.domain;
    const referrer = follows && from && from !== verdict.domain ? from : '';
    // tabs.onUpdated already moved the pending row to this URL: the page being left still gets its visit.
    if (info.pending?.left) Object.assign(info.pending, info.pending.left, { left: null });
    if (info.pending?.seen && info.pending.url !== verdict.url) emitVisit(info);
    info.pending = {
      url: verdict.url,
      domain: verdict.domain,
      transition,
      navKind: 'full',
      redirect: isClientRedirect(qualifiers),
      referrer,
      at: t,
      firstAt: t,
      dueAt: t + FULL_NAV_SETTLE_MS,
      seen: state.segment?.tabId === details.tabId,
    };
    info.url = verdict.url;
    info.domain = verdict.domain;
    info.title = '';
    info.fromDomain = null;
    await evaluate(t);
  }

  // A failed load has a URL event and no commit, so the row it made goes and the error page earns no time. ERR_ABORTED (Stop, a 204, a download) stays on the old page.
  async function onNavigationError(t, details) {
    if (!tracking() || details.error === 'net::ERR_ABORTED') return;
    beat(t);
    const info = tabInfo(details.tabId);
    const pending = info.pending;
    if (pending?.left) Object.assign(pending, pending.left, { left: null });
    else if (pending?.navKind === 'spa') info.pending = null;
    info.url = null;
    info.domain = null;
    info.failed = true;
    await evaluate(t);
  }

  // A fragment change keeps the stripped URL, so it is neither a visit nor a split, and needs no listener.
  async function onSoftNavigation(t, details) {
    if (!prefs.consented || prefs.revoked) return;
    const info = tabInfo(details.tabId);
    if (prefs.paused) {
      info.tainted = true;
      info.visitUrl = null;
      return;
    }
    beat(t);
    const verdict = classifyUrl(details.url, prefs.settings);
    if (verdict.status !== 'ok') {
      forgetPage(info);
      await evaluate(t);
      return;
    }
    // A history event fires for replaceState with the same URL too, so it is not leaving: only a commit clears the mark.
    if (info.tainted) return;
    const transition = mapTransition(details.transitionType, details.transitionQualifiers);
    const redirect = isClientRedirect(details.transitionQualifiers);
    if (verdict.url === info.url) {
      if (info.pending?.left) info.pending.left = null;
      if (info.pending?.navKind === 'spa' && info.pending.url === verdict.url) {
        info.pending.transition = transition;
        info.pending.redirect = redirect;
      }
      return;
    }
    softNavPending(t, details.tabId, info, verdict, transition, redirect);
    armDueTimer(t);
  }

  async function onTabUpdated(t, tabId, change, tab) {
    if (!tracking()) return;
    beat(t);
    const info = tabInfo(tabId);
    if (change.audible !== undefined || change.mutedInfo !== undefined || change.url !== undefined) syncAudibleTab(tab);
    let reevaluate = false;
    if (change.url !== undefined) {
      const verdict = classifyUrl(change.url, prefs.settings);
      if (verdict.status !== 'ok') {
        if (info.pending?.seen) emitVisit(info);
        forgetPage(info);
        reevaluate = true;
      } else if (!info.tainted && verdict.url !== info.url) {
        // Chrome fires this before onCommitted, which still needs the domain being left.
        if (info.domain) info.fromDomain = info.domain;
        if (info.pending?.navKind === 'full' && !info.pending.left) info.pending.left = { url: info.pending.url, domain: info.pending.domain };
        softNavPending(t, tabId, info, verdict, 'other', false);
      }
    }
    if (change.title !== undefined) {
      const title = cleanTitle(change.title, tab.url);
      info.title = title;
      if (state.segment?.tabId === tabId && title) state.segment.title = title;
      if (title && tab.status === 'complete' && info.pending?.navKind === 'full') info.pending.dueAt = Math.min(info.pending.dueAt, t);
    }
    if (change.status === 'complete') {
      const title = cleanTitle(tab.title, tab.url);
      if (title) info.title = title;
      // A page that names itself after load gets the settle time, so its visit is written with the title known.
      if (info.title && info.pending?.navKind === 'full') info.pending.dueAt = Math.min(info.pending.dueAt, t);
      reevaluate = true;
    }
    if (reevaluate) {
      await evaluate(t);
    } else {
      processDue(t);
      armDueTimer(t);
    }
  }

  async function onTabCreated(t, tab) {
    if (!prefs.consented || prefs.revoked) return;
    if (prefs.paused) {
      tabInfo(tab.id).tainted = true;
      return;
    }
    beat(t);
    stats.add(localDate(t), 'tabsOpened');
    if (tab.openerTabId !== undefined) {
      const opener = state.tabs[tab.openerTabId]?.domain;
      if (opener) tabInfo(tab.id).fromDomain = opener;
    }
    await updatePeaks(t);
  }

  async function onTabRemoved(t, tabId) {
    if (!tracking()) {
      delete state.tabs[tabId];
      return;
    }
    beat(t);
    stats.add(localDate(t), 'tabsClosed');
    delete state.audible[tabId];
    const info = state.tabs[tabId];
    if (info?.pending?.seen) emitVisit(info);
    delete state.tabs[tabId];
    await updatePeaks(t);
    await evaluate(t);
  }

  async function onTabReplaced(t, addedTabId, removedTabId) {
    beat(t);
    if (state.tabs[removedTabId]) {
      state.tabs[addedTabId] = state.tabs[removedTabId];
      delete state.tabs[removedTabId];
    }
    if (state.audible[removedTabId]) {
      state.audible[addedTabId] = state.audible[removedTabId];
      delete state.audible[removedTabId];
    }
    if (state.segment?.tabId === removedTabId) state.segment.tabId = addedTabId;
    if (tracking()) await evaluate(t);
  }

  function isCountingDownloads() {
    return tracking() && prefs.settings.downloads;
  }

  function onDownloadCreated(t, item) {
    if (!isCountingDownloads() || item.incognito || item.state !== 'in_progress') return;
    beat(t);
    state.downloads[item.id] = Math.max(0, Number(item.fileSize) || 0, Number(item.totalBytes) || 0);
  }

  function onDownloadChanged(t, delta) {
    if (state.downloads[delta.id] === undefined) return;
    beat(t);
    for (const field of DOWNLOAD_SIZE_FIELDS) {
      const value = Number(delta[field]?.current);
      if (value > 0) state.downloads[delta.id] = value;
    }
    const outcome = delta.state?.current;
    if (outcome === 'complete' && isCountingDownloads()) {
      const date = localDate(t);
      stats.add(date, 'downloads');
      stats.add(date, 'downloadBytes', state.downloads[delta.id]);
    }
    if (outcome === 'complete' || outcome === 'interrupted') delete state.downloads[delta.id];
  }

  // The optional API exists only after the person grants it, and is read for sizes alone.
  function bindDownloads() {
    if (downloadsBound || !chrome.downloads) return;
    downloadsBound = true;
    listen(chrome.downloads.onCreated, onDownloadCreated);
    listen(chrome.downloads.onChanged, onDownloadChanged);
  }

  // A page already counted stays counted when its address changes form, or the setting itself would add visits.
  async function restateCountedPages() {
    let tabs = [];
    try {
      tabs = await chrome.tabs.query({});
    } catch {
      return;
    }
    for (const tab of tabs) {
      const info = state.tabs[tab.id];
      const verdict = classifyUrl(tab.url, prefs.settings);
      if (!info || verdict.status !== 'ok') continue;
      if (info.visitUrl) info.visitUrl = verdict.url;
      if (info.pending) info.pending.url = verdict.url;
      if (info.url) info.url = verdict.url;
    }
  }

  async function applyPrivacy(t) {
    beat(t);
    outbox.applyPrivacy();
    const allowed = (domain) => classifyUrl(`https://${domain}/`, prefs.settings).status === 'ok';
    stats.removeDomains((domain) => !allowed(domain));
    if (state.segment && !allowed(state.segment.domain)) state.segment = null;
    for (const info of Object.values(state.tabs)) {
      if (info.pending && !allowed(info.pending.domain)) info.pending = null;
      if (info.domain && !allowed(info.domain)) forgetPage(info);
      if (info.visitUrl && !allowed(parseWebUrl(info.visitUrl)?.domain)) info.visitUrl = null;
      if (info.fromDomain && !allowed(info.fromDomain)) info.fromDomain = null;
    }
    for (const [tabId, domain] of Object.entries(state.audible)) {
      if (!allowed(domain)) delete state.audible[tabId];
    }
    if (tracking()) await evaluate(t);
  }

  async function setPaused(t, paused) {
    beat(t);
    if (paused === prefs.paused) return;
    if (paused) {
      closeSegment(t);
      for (const info of Object.values(state.tabs)) {
        if (info.pending?.seen) emitVisit(info);
      }
      prefs.setPaused(true);
      pauseLiveState();
      armDueTimer(t);
    } else {
      prefs.setPaused(false);
      await seed(t);
    }
    updateBadge();
  }

  async function currentSite() {
    let tab = null;
    try {
      [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    } catch {
      tab = null;
    }
    const parsed = parseWebUrl(tab?.url);
    if (!parsed) return { domain: null, status: 'unsupported' };
    const verdict = classifyUrl(tab.url, prefs.settings);
    const status = verdict.status === 'ok' && state.tabs[tab.id]?.tainted ? 'pausedPage' : verdict.status;
    return { domain: siteKey(parsed.domain), status };
  }

  async function readStatus() {
    const info = outbox.info();
    return {
      ok: true,
      consented: prefs.consented,
      needsPermission: prefs.consented && !hasPerms,
      turnedOff: prefs.consent?.given === false,
      paused: prefs.paused,
      revoked: prefs.revoked,
      version: chrome.runtime.getManifest().version,
      pending: outbox.size(),
      lastSync: info.lastResult,
      lastSuccessAt: info.lastSuccessAt,
      nextAttemptAt: info.nextAttemptAt,
      site: await currentSite(),
    };
  }

  async function readSummary(range) {
    if (!prefs.consented || !prefs.userId) return { ok: false, error: 'no_consent' };
    if (prefs.revoked) return { ok: false, error: 'revoked' };
    const t = now();
    const end = localDate(t);
    const start = range === '7d' ? localDateDaysBack(t, 6) : end;
    let tz = 'UTC';
    try {
      tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      tz = 'UTC';
    }
    try {
      const response = await outbox.post('/summary', { userId: prefs.userId, start_date: start, end_date: end, tz });
      if (!response.ok) return { ok: false, error: `http_${response.status}` };
      const body = await response.json();
      return { ok: true, summary: body.summary ?? null, dateRange: body.dateRange ?? null };
    } catch {
      return { ok: false, error: 'network' };
    }
  }

  async function syncNow() {
    await locked(async (t) => {
      beat(t);
      if (state.segment) closeSegment(t);
      if (tracking()) await evaluate(t);
    });
    return outbox.flush({ force: true });
  }

  const pageActions = {
    ...mailWatch.pageActions,
    status: () => ready.then(readStatus),
    summary: async (message) => {
      await ready;
      return readSummary(message.range);
    },
    setPaused: (message) => locked(async (t) => {
      await setPaused(t, message.paused === true);
      return { ok: true, paused: prefs.paused };
    }),
    syncNow: async () => {
      await ready;
      return syncNow();
    },
    getSettings: async () => {
      await ready;
      return { ok: true, settings: prefs.settings };
    },
    saveSettings: (message) => locked(async (t) => {
      const patch = { ...(message.patch ?? {}) };
      if (patch.downloads === true && !(await hasDownloadsPermission())) patch.downloads = false;
      const domainOnlyBefore = prefs.settings.domainOnly;
      prefs.update(patch);
      if (prefs.settings.domainOnly !== domainOnlyBefore) await restateCountedPages();
      await applyPrivacy(t);
      bindDownloads();
      return { ok: true, settings: prefs.settings };
    }),
    excludeSite: (message) => locked(async (t) => {
      const domain = normalizeDomainInput(message.domain);
      if (!domain) return { ok: false, error: 'bad_domain' };
      const listed = prefs.settings.excludedDomains;
      if (!listed.includes(domain) && listed.length >= MAX_EXCLUDED_DOMAINS) return { ok: false, error: 'too_many' };
      prefs.update({ excludedDomains: [...listed, domain] });
      await applyPrivacy(t);
      return { ok: true, domain, settings: prefs.settings };
    }),
    includeSite: (message) => locked(async (t) => {
      const domain = normalizeDomainInput(message.domain);
      const listed = prefs.settings.excludedDomains;
      // A subdomain of an excluded site has no entry of its own to remove.
      if (!listed.includes(domain)) {
        const coveredBy = listed.find((entry) => isExcluded(domain, [entry]));
        if (coveredBy) return { ok: false, error: 'covered', coveredBy, settings: prefs.settings };
      }
      prefs.update({ excludedDomains: listed.filter((entry) => entry !== domain) });
      await applyPrivacy(t);
      return { ok: true, settings: prefs.settings };
    }),
    getId: async () => {
      await ready;
      return { ok: true, masked: maskId(prefs.userId), hasId: Boolean(prefs.userId) };
    },
    copyId: async () => {
      await ready;
      return { ok: true, userId: prefs.userId };
    },
    rotateId: () => locked(async (t) => {
      if (!prefs.consented) return { ok: false, error: 'no_consent' };
      beat(t);
      closeSegment(t);
      for (const info of Object.values(state.tabs)) {
        if (info.pending?.seen) emitVisit(info);
      }
      outbox.sealOwner();
      stats.clear();
      prefs.rotateUserId();
      if (prefs.revoked) {
        prefs.setRevoked(false);
        updateBadge();
        state.lastTick = t;
        await seed(t);
      } else if (tracking()) {
        await evaluate(t);
      }
      return { ok: true, masked: maskId(prefs.userId) };
    }),
    giveConsent: (message) => locked(async (t) => {
      // A second welcome tab keeps an enabled button: pressing it later must not reset what was chosen since.
      if (prefs.consented) return { ok: true, already: true, masked: maskId(prefs.userId), dashboard: DASHBOARD_URL };
      hasPerms = await permissionsHeld();
      if (!hasPerms) return { ok: false, error: 'permission' };
      bindTracking();
      prefs.update({ ...(message.settings ?? {}), downloads: false });
      prefs.ensureUserId();
      prefs.setConsent('welcome');
      prefs.setPaused(false);
      await ensureAlarms();
      Promise.resolve(chrome.runtime.setUninstallURL?.(LANDING_URL)).catch(() => {});
      updateBadge();
      state.lastTick = t;
      await seed(t);
      return { ok: true, masked: maskId(prefs.userId), dashboard: DASHBOARD_URL };
    }),
    // Turning Activity off sends what was recorded while it was on, keeps the id for a later turn on and gives the permissions back.
    disableActivity: async () => {
      await ready;
      if (!prefs.consented) return { ok: true, pending: outbox.size() };
      await locked(async (t) => {
        beat(t);
        closeSegment(t);
        for (const info of Object.values(state.tabs)) {
          if (info.pending?.seen) emitVisit(info);
        }
      });
      if (!prefs.revoked && outbox.size() > 0) await outbox.flush({ force: true }).catch(() => null);
      await locked(async (t) => {
        prefs.withdrawConsent();
        prefs.update({ downloads: false });
        clearLiveState();
        state.lastTick = 0;
        armDueTimer(t);
        await chrome.alarms.clear(ALARM_HEARTBEAT);
        await chrome.alarms.clear(ALARM_FLUSH);
        updateBadge();
      });
      try {
        await chrome.permissions.remove({ permissions: [...TRACKING_PERMISSIONS, 'downloads'] });
      } catch {
        // Chrome refuses to drop a permission it holds as required, which only an old manifest has.
      }
      hasPerms = await permissionsHeld();
      return { ok: true, pending: outbox.size() };
    },
  };

  async function hasDownloadsPermission() {
    try {
      return await chrome.permissions.contains({ permissions: ['downloads'] });
    } catch {
      return false;
    }
  }

  // A script can rewrite location and sender.url with replaceState, not the document a committed load created.
  function notePairingDocument(details) {
    if ((details.frameId !== 0 && details.parentFrameId !== -1) || !details.documentId || !isPairingPage(details)) return;
    state.pairingDocs = [...state.pairingDocs, details.documentId].slice(-PAIRING_DOCS_KEPT);
  }

  function isPairingDocument(sender) {
    return isPairingPage(sender) && state.pairingDocs.includes(sender.documentId);
  }

  const sharedActions = {
    getUserId: async (message, sender) => {
      await ready;
      const allowedHere = sender.origin === extensionOrigin || await locked(() => isPairingDocument(sender));
      if (!prefs.consented || prefs.revoked || !allowedHere) return { ok: false };
      return { ok: true, userId: prefs.userId };
    },
  };

  const contentActions = {};


  // A listener for browsing events exists only while Activity holds its permissions, so a browser with Activity off never wakes the worker for a tab.
  function watch(event, handler) {
    listen(event, (t, ...args) => (hasPerms ? handler(t, ...args) : undefined));
  }

  function bindTracking() {
    if (trackingBound || !chrome.idle || !chrome.webNavigation) return;
    trackingBound = true;
    chrome.idle.setDetectionInterval(IDLE_SECONDS);

    watch(chrome.tabs.onActivated, async (t, info) => {
      if (!tracking()) return;
      beat(t);
      if (info.windowId === state.focusedWindowId) stats.add(localDate(t), 'tabSwitches');
      await evaluate(t);
    });
    watch(chrome.tabs.onUpdated, async (t, tabId, change, tab) => {
      const relevant = change.url !== undefined || change.title !== undefined || change.status === 'complete' || change.audible !== undefined || change.mutedInfo !== undefined;
      if (relevant) await onTabUpdated(t, tabId, change, tab);
    });
    watch(chrome.tabs.onCreated, onTabCreated);
    watch(chrome.tabs.onRemoved, onTabRemoved);
    watch(chrome.tabs.onReplaced, onTabReplaced);
    watch(chrome.tabs.onAttached, async (t) => {
      if (!tracking()) return;
      beat(t);
      await evaluate(t);
    });
    watch(chrome.windows.onFocusChanged, async (t, windowId) => {
      if (!tracking()) return;
      beat(t);
      state.focusedWindowId = windowId;
      await evaluate(t);
    });
    watch(chrome.windows.onCreated, async (t) => {
      if (!tracking()) return;
      beat(t);
      await updatePeaks(t);
    });
    watch(chrome.idle.onStateChanged, async (t, newState) => {
      if (!tracking()) return;
      beat(t);
      state.idleState = newState;
      await evaluate(t);
    });
    watch(chrome.webNavigation.onCommitted, async (t, details) => {
      notePairingDocument(details);
      if (details.frameId !== 0 || (details.documentLifecycle && details.documentLifecycle !== 'active')) return;
      await onCommitted(t, details);
    });
    watch(chrome.webNavigation.onErrorOccurred, async (t, details) => {
      if (details.frameId === 0) await onNavigationError(t, details);
    });
    watch(chrome.webNavigation.onHistoryStateUpdated, async (t, details) => {
      if (details.frameId === 0) await onSoftNavigation(t, details);
    });
    watch(chrome.webNavigation.onCreatedNavigationTarget, (t, details) => {
      if (!tracking()) return;
      const source = state.tabs[details.sourceTabId]?.domain;
      if (source) tabInfo(details.tabId).fromDomain = source;
    });
  }

  async function permissionsChanged(t) {
    const held = await permissionsHeld();
    if (held === hasPerms) return;
    beat(t);
    if (!held) {
      closeSegment(t);
      for (const info of Object.values(state.tabs)) {
        if (info.pending?.seen) emitVisit(info);
      }
      clearLiveState();
      hasPerms = false;
      armDueTimer(t);
      updateBadge();
      return;
    }
    hasPerms = true;
    bindTracking();
    updateBadge();
    if (!prefs.consented) return;
    state.lastTick = t;
    await seed(t);
  }

  Promise.resolve(chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })).catch(() => {});
  Promise.resolve(chrome.storage.session.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })).catch(() => {});
  listen(chrome.alarms.onAlarm, async (t, alarm) => {
    if (alarm.name === ALARM_HEARTBEAT) await heartbeat(t);
    if (alarm.name === ALARM_FLUSH) {
      beat(t);
      outbox.flush().catch(() => {});
    }
    if (alarm.name === ALARM_HEARTBEAT && outbox.size() >= EARLY_FLUSH_ROWS) outbox.flush().catch(() => {});
  });
  // Tab ids do not survive a browser restart, so a stored mark could hit a new tab with the same id.
  listen(chrome.runtime.onStartup, async (t) => {
    beat(t);
    if (!prefs.paused) {
      for (const info of Object.values(state.tabs)) info.tainted = false;
    }
    await seed(t);
  });
  // Activity is off on a fresh install: no tab opens and nothing asks. The popup offers it.
  listen(chrome.runtime.onInstalled, async (t) => {
    beat(t);
    await seed(t);
  });
  listen(chrome.permissions.onAdded, async (t, added) => {
    if (added.permissions?.includes('downloads')) bindDownloads();
    if (!added.permissions?.some((name) => TRACKING_PERMISSIONS.includes(name))) return;
    await permissionsChanged(t);
  });
  listen(chrome.permissions.onRemoved, async (t, removed) => {
    if (removed.permissions?.includes('downloads')) {
      prefs.update({ downloads: false });
      state.downloads = {};
    }
    if (removed.permissions?.some((name) => TRACKING_PERMISSIONS.includes(name))) await permissionsChanged(t);
  });
  bindDownloads();
  bindTracking();

  chrome.runtime.onMessage.addListener(createMessageRouter({ runtimeId: chrome.runtime.id, extensionOrigin, pageActions, contentActions, sharedActions }));

  const ready = locked(boot).catch(() => {});

  return { ready, whenIdle: () => serial(() => {}), mailWatch };
}

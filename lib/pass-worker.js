// TechTools Pass in the service worker: holds the unlocked vault key in session memory, talks to /pass-api,
// fills logins into the page the user picked, and answers passkey requests only after the user confirmed them in
// a TechTools window (an extension page, which no web page can see, cover or click).
import { TECHTOOLS_ORIGIN } from './config.js';
import { readAccount } from './cloud-api.js';
import { createVault, openItem, sealItem, unlockVault } from './pass-crypto.js';
import { registrableDomain } from './pass-domains.js';
import { createPasskey, rpIdAllowed, signIn } from './pass-passkeys.js';

const LOCK_ALARM = 'tt-pass-lock';
const CLIPBOARD_ALARM = 'tt-pass-clipboard';
// Pass locks after 30 minutes without use, after 12 hours in any case, when the screen locks and when the browser closes.
const IDLE_MINUTES = 30;
const MAX_HOURS = 12;
const CONFIRM_MS = 3 * 60000;
// After the user turned a site's passkey request down, the site cannot open another TechTools window for a while.
const QUIET_MS = 30000;
const LIMITS = { name: 200, url: 2000, username: 500, password: 1000, notes: 10000 };

export function hostOf(url) {
  try { const parsed = new URL(url); return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.hostname.replace(/^www\./, '') : null; } catch { return null; }
}

// A login fills on its own host (with or without www.), and on subdomains only when it was saved for the whole
// registrable domain (bank.cz, never a shared suffix like github.io). A port saved with it must match. An https login
// never fills into a plain http page.
export function loginMatches(loginUrl, pageUrl) {
  let login, page;
  try { login = new URL(loginUrl); page = new URL(pageUrl); } catch { return false; }
  if (!['https:', 'http:'].includes(login.protocol) || !['https:', 'http:'].includes(page.protocol)) return false;
  if (page.protocol === 'http:' && login.protocol !== 'http:') return false;
  if (login.port && login.port !== page.port) return false;
  const loginHost = login.hostname.replace(/^www\./, '');
  const pageHost = page.hostname.replace(/^www\./, '');
  if (!loginHost || !pageHost) return false;
  if (pageHost === loginHost) return true;
  return pageHost.endsWith('.' + loginHost) && registrableDomain(loginHost) === loginHost;
}

export function cleanLogin(input) {
  if (!input || typeof input !== 'object') return null;
  const login = { v: 1 };
  for (const [field, max] of Object.entries(LIMITS)) {
    const value = input[field] ?? '';
    if (typeof value !== 'string' || value.length > max) return null;
    login[field] = field === 'password' || field === 'notes' ? value : value.trim();
  }
  if (login.url && !/^https?:\/\//i.test(login.url)) login.url = 'https://' + login.url;
  if (login.url && !hostOf(login.url)) return null;
  if (!login.name) login.name = hostOf(login.url) || login.username;
  return login.name || login.password ? login : null;
}

const b64url = /^[A-Za-z0-9_-]{1,1400}$/;

// What the page asked for, checked field by field. Anything odd sends the request to the browser's own dialog.
export function cleanRequest(request) {
  if (!request || !['create', 'get'].includes(request.type) || typeof request.challenge !== 'string' || !b64url.test(request.challenge)) return null;
  const uv = ['required', 'preferred', 'discouraged'].includes(request.uv) ? request.uv : 'preferred';
  const ids = list => (Array.isArray(list) ? list.filter(id => typeof id === 'string' && b64url.test(id)).slice(0, 64) : []);
  const rpId = typeof request.rpId === 'string' ? request.rpId : null;
  if (request.type === 'get') return { type: 'get', rpId, challenge: request.challenge, uv, allow: ids(request.allow) };
  const user = request.user;
  if (!user || typeof user.id !== 'string' || !/^[A-Za-z0-9_-]{1,86}$/.test(user.id) || !Array.isArray(request.algorithms)) return null;
  return {
    type: 'create', rpId, challenge: request.challenge, uv, exclude: ids(request.exclude), rpName: String(request.rpName ?? '').slice(0, 200),
    user: { id: user.id, name: String(user.name ?? '').slice(0, 200), displayName: String(user.displayName ?? '').slice(0, 200) },
    algorithms: request.algorithms.filter(Number.isInteger),
  };
}

export function passWorker(browser, { fetchImpl = (...args) => fetch(...args), account = readAccount } = {}) {
  const store = browser.storage.session;
  // Websites are the manifest's optional hosts, so the user grants them in one click and can take them back.
  const SITES = browser.runtime.getManifest().optional_host_permissions;
  const SCRIPTS = [
    { id: 'tt-pass', matches: SITES, js: ['pass-content.js'], runAt: 'document_start' },
    { id: 'tt-pass-webauthn', matches: SITES, js: ['pass-webauthn.js'], runAt: 'document_start', world: 'MAIN' },
  ];
  const confirmUrl = browser.runtime.getURL('pass-confirm.html');
  const popupUrl = browser.runtime.getURL('popup.html');
  const pending = new Map();
  const quiet = new Map();
  let cache = null;

  async function session() {
    const { passKey, passAccount, passUntil, passHardUntil } = await store.get(['passKey', 'passAccount', 'passUntil', 'passHardUntil']);
    if (!passKey || !Number.isSafeInteger(passAccount)) return null;
    const now = Date.now();
    if (!(now < passUntil) || !(now < passHardUntil)) { await lock(); return null; }
    return { key: passKey, account: passAccount };
  }

  async function lock() {
    cache = null;
    for (const token of [...pending.keys()]) finish(token, { fallback: true });
    await store.remove(['passKey', 'passAccount', 'passUntil', 'passHardUntil']);
    await browser.alarms.clear(LOCK_ALARM);
  }

  async function keep(key, accountId) {
    const now = Date.now();
    await store.set({ passKey: key, passAccount: accountId, passUntil: now + IDLE_MINUTES * 60000, passHardUntil: now + MAX_HOURS * 3600000 });
    browser.alarms.create(LOCK_ALARM, { when: now + IDLE_MINUTES * 60000 });
  }

  // Every use of Pass moves the idle lock on, never past the 12 hour limit.
  async function touch() {
    const { passHardUntil } = await store.get(['passHardUntil']);
    if (!Number.isFinite(passHardUntil)) return;
    const until = Math.min(Date.now() + IDLE_MINUTES * 60000, passHardUntil);
    await store.set({ passUntil: until });
    browser.alarms.create(LOCK_ALARM, { when: until });
  }

  async function api(method, path, accountId, body) {
    try {
      const response = await fetchImpl(TECHTOOLS_ORIGIN + '/pass-api' + path, {
        method, credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { 'X-Expected-Account-Id': String(accountId), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = response.status === 204 ? {} : await response.json().catch(() => null);
      return { status: response.status, code: data?.code ?? null, data };
    } catch {
      return { status: 503, code: 'UNAVAILABLE', data: null };
    }
  }

  // A reply that says the browser now signs in as someone else locks the vault at once.
  async function checked(reply) {
    if (reply.status === 401 || reply.code === 'ACCOUNT_CHANGED') await lock();
    return reply;
  }

  // Before a password or a passkey leaves the vault, the browser must still be signed in to the account that unlocked it.
  async function stillSignedIn(open) {
    const who = await account();
    if (who.status === 200 && who.account.id === open.account) return true;
    if (who.status === 401 || who.status === 200) await lock();
    return false;
  }

  async function items(open) {
    if (cache) return cache;
    const reply = await checked(await api('GET', '/items', open.account));
    if (reply.status !== 200 || !Array.isArray(reply.data?.items)) return null;
    const list = [];
    let broken = 0;
    for (const row of reply.data.items) {
      const value = Number.isSafeInteger(row?.id) ? await openItem(open.key, row, open.account) : null;
      if (value) list.push({ id: row.id, kind: row.kind, value, updated: row.updated_at }); else broken++;
    }
    cache = { list, broken };
    return cache;
  }

  // What the popup may show. A passkey's private key never leaves the worker.
  function shown(item) {
    if (item.kind === 'passkey') {
      const { rpId, rpName, userName, userDisplayName, createdAt } = item.value;
      return { id: item.id, kind: 'passkey', rpId, rpName, userName, userDisplayName, createdAt };
    }
    return { id: item.id, kind: 'login', ...item.value, updated: item.updated };
  }

  async function state() {
    const who = await account();
    if (who.status === 401) { await lock(); return { status: 'signed-out' }; }
    if (who.status !== 200) return { status: 'unavailable' };
    const open = await session();
    if (open && open.account !== who.account.id) await lock();
    const sites = await browser.permissions.contains({ origins: SITES }).catch(() => false);
    const base = { account: { id: who.account.id, name: who.account.name }, sites };
    if (open && open.account === who.account.id) return { ...base, status: 'unlocked' };
    const reply = await api('GET', '/vault', who.account.id);
    if (reply.status === 404) return { ...base, status: 'no-vault' };
    if (reply.status === 200) return { ...base, status: 'locked' };
    return { status: reply.status === 401 ? 'signed-out' : 'unavailable' };
  }

  // The master password typed again proves the person at the browser is the owner, for user verification.
  async function masterMatches(open, master) {
    if (typeof master !== 'string' || !master) return false;
    const reply = await checked(await api('GET', '/vault', open.account));
    return reply.status === 200 && (await unlockVault(reply.data?.vault, master)) === open.key;
  }

  async function fromPopup(message) {
    switch (message.type) {
      case 'pass-state': return state();
      case 'pass-lock': await lock(); return { ok: true };
      case 'pass-create': case 'pass-unlock': {
        if (typeof message.master !== 'string' || message.master.length < 10 || !Number.isSafeInteger(message.account)) return { code: 'INVALID' };
        if (message.type === 'pass-create') {
          const made = await createVault(message.master);
          const reply = await checked(await api('POST', '/vault', message.account, made.vault));
          if (reply.status !== 201) return { code: reply.code || 'UNAVAILABLE' };
          await keep(made.key, message.account);
          return { ok: true };
        }
        const reply = await checked(await api('GET', '/vault', message.account));
        if (reply.status !== 200) return { code: reply.code || 'UNAVAILABLE' };
        const key = await unlockVault(reply.data?.vault, message.master);
        if (!key) return { code: 'WRONG_PASSWORD' };
        await keep(key, message.account);
        cache = null;
        return { ok: true };
      }
      case 'pass-reset': {
        if (message.confirm !== 'DELETE' || typeof message.password !== 'string' || !message.password || !Number.isSafeInteger(message.account)) return { code: 'INVALID' };
        // The server erases Pass only with the TechTools account password, so nothing riding the session can wipe it.
        const reply = await checked(await api('DELETE', '/vault', message.account, { confirm: 'DELETE', password: message.password }));
        if (reply.status !== 204) return { code: reply.code || 'UNAVAILABLE' };
        await lock();
        return { ok: true };
      }
      case 'pass-copied': {
        browser.alarms.create(CLIPBOARD_ALARM, { delayInMinutes: 0.5 });
        return { ok: true };
      }
    }
    const open = await session();
    if (!open) return { code: 'LOCKED' };
    await touch();
    switch (message.type) {
      case 'pass-items': {
        const all = await items(open);
        return all ? { items: all.list.map(shown), broken: all.broken } : { code: 'UNAVAILABLE' };
      }
      case 'pass-save': {
        const login = cleanLogin(message.login);
        if (!login) return { code: 'INVALID' };
        const sealed = await sealItem(open.key, 'login', login, open.account);
        const editing = Number.isSafeInteger(message.id);
        const reply = await checked(await api(editing ? 'PUT' : 'POST', editing ? `/items/${message.id}` : '/items', open.account, editing ? { data: sealed.data, iv: sealed.iv } : sealed));
        cache = null;
        return reply.status === 200 || reply.status === 201 ? { ok: true, id: reply.data?.item?.id ?? message.id } : { code: reply.code || 'UNAVAILABLE' };
      }
      case 'pass-delete': {
        if (!Number.isSafeInteger(message.id)) return { code: 'INVALID' };
        const reply = await checked(await api('DELETE', `/items/${message.id}`, open.account));
        cache = null;
        return reply.status === 204 ? { ok: true } : { code: reply.code || 'UNAVAILABLE' };
      }
      case 'pass-fill': return fill(open, message.id, message.tabId);
    }
    return { code: 'INVALID' };
  }

  // The tab's address is read here, not taken from the popup, so a login only ever goes to its own site. The fill goes
  // to the one document that was checked, and the page side compares its own origin once more.
  async function fill(open, id, tabId) {
    const all = await items(open);
    const item = all?.list.find(entry => entry.id === id && entry.kind === 'login');
    if (!item || !Number.isSafeInteger(tabId)) return { code: 'INVALID' };
    const tab = await browser.tabs.get(tabId).catch(() => null);
    if (!tab?.url || !loginMatches(item.value.url, tab.url)) return { code: 'OTHER_SITE' };
    if (!(await stillSignedIn(open))) return { code: 'LOCKED' };
    try {
      const [injected] = await browser.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['pass-content.js'] });
      const target = injected?.documentId ? { documentId: injected.documentId } : { frameId: 0 };
      const reply = await browser.tabs.sendMessage(tabId, { type: 'pass-fill', origin: new URL(tab.url).origin, username: item.value.username, password: item.value.password }, target);
      return reply?.filled ? { ok: true } : { code: 'NO_FORM' };
    } catch {
      return { code: 'NO_ACCESS' };
    }
  }

  function finish(token, reply) {
    const entry = pending.get(token);
    if (!entry) return;
    pending.delete(token);
    clearTimeout(entry.timer);
    entry.resolve(reply);
    if (entry.windowId !== null) browser.windows.remove(entry.windowId).catch(() => {});
  }

  function decline(token) {
    const entry = pending.get(token);
    if (entry) quiet.set(entry.tabId, Date.now() + QUIET_MS);
    finish(token, { fallback: true });
  }

  // A page's passkey request: answered at once when Pass has nothing to offer, otherwise held until the user decides
  // in the TechTools window.
  async function fromPage(message, origin, tabId) {
    if (message.type === 'pass-webauthn-cancel') {
      for (const [token, entry] of pending) if (entry.tabId === tabId) finish(token, { fallback: true });
      return { ok: true };
    }
    const request = cleanRequest(message.request);
    if (!request || (quiet.get(tabId) ?? 0) > Date.now()) return { fallback: true };
    const open = await session();
    if (!open) return { fallback: true };
    const rpId = request.rpId ?? new URL(origin).hostname;
    if (!rpIdAllowed(rpId, origin)) return { fallback: true };
    if (!(await stillSignedIn(open))) return { fallback: true };
    const all = await items(open);
    if (!all) return { fallback: true };
    const passkeys = all.list.filter(item => item.kind === 'passkey' && item.value.rpId === rpId);
    let matches = [], exists = false;
    if (request.type === 'get') {
      matches = passkeys.filter(item => !request.allow.length || request.allow.includes(item.value.credentialId));
      if (!matches.length) return { fallback: true };
    } else {
      if (!request.algorithms.includes(-7)) return { fallback: true };
      exists = passkeys.some(item => request.exclude.includes(item.value.credentialId));
    }
    for (const [token, entry] of pending) if (entry.tabId === tabId) finish(token, { fallback: true });
    const token = crypto.randomUUID();
    return new Promise((resolve) => {
      const entry = { tabId, origin, rpId, request, matches, exists, needsMaster: request.uv === 'required', resolve, windowId: null, timer: null };
      entry.timer = setTimeout(() => decline(token), CONFIRM_MS);
      pending.set(token, entry);
      browser.windows.create({ url: `${confirmUrl}#${token}`, type: 'popup', width: 460, height: 460, focused: true })
        .then((made) => { if (pending.has(token)) entry.windowId = made.id; else browser.windows.remove(made.id).catch(() => {}); }, () => finish(token, { fallback: true }));
    });
  }

  // The TechTools window: it shows what the site asked for and returns the user's decision.
  async function fromConfirm(message) {
    const entry = pending.get(message.token);
    if (!entry) return { code: 'GONE' };
    if (message.type === 'pass-confirm-load') {
      return {
        kind: entry.request.type, rpId: entry.rpId, site: new URL(entry.origin).host, exists: entry.exists, needsMaster: entry.needsMaster,
        user: entry.request.type === 'create' ? { name: entry.request.user.name, displayName: entry.request.user.displayName } : null,
        matches: entry.matches.map(item => ({ id: item.value.credentialId, userName: item.value.userName, userDisplayName: item.value.userDisplayName })),
      };
    }
    if (message.choice === 'other') { decline(message.token); return { ok: true }; }
    if (entry.exists) { finish(message.token, { error: 'EXISTS' }); return { ok: true }; }
    const open = await session();
    if (!open) { finish(message.token, { fallback: true }); return { code: 'LOCKED' }; }
    const verified = entry.needsMaster && (await masterMatches(open, message.master));
    if (entry.needsMaster && !verified) return { code: 'WRONG_PASSWORD' };
    try {
      if (entry.request.type === 'get') {
        const item = entry.matches.find(match => match.value.credentialId === message.credentialId);
        if (!item) return { code: 'INVALID' };
        const credential = await signIn(item.value, { rpId: entry.rpId, challenge: entry.request.challenge }, entry.origin, { verified });
        await touch();
        finish(message.token, { credential });
        return { ok: true };
      }
      const made = await createPasskey({ ...entry.request, rpId: entry.rpId }, entry.origin, { verified });
      const sealed = await sealItem(open.key, 'passkey', made.passkey, open.account);
      const reply = await checked(await api('POST', '/items', open.account, sealed));
      cache = null;
      if (reply.status !== 201) { finish(message.token, { error: reply.code || 'UNAVAILABLE' }); return { code: 'UNAVAILABLE' }; }
      await touch();
      finish(message.token, { credential: made.credential });
      return { ok: true };
    } catch {
      finish(message.token, { error: 'INVALID' });
      return { code: 'INVALID' };
    }
  }

  async function registerScripts() {
    const granted = await browser.permissions.contains({ origins: SITES }).catch(() => false);
    const present = (await browser.scripting.getRegisteredContentScripts().catch(() => [])).map(script => script.id);
    const ours = SCRIPTS.map(script => script.id);
    if (granted) {
      const missing = SCRIPTS.filter(script => !present.includes(script.id));
      if (missing.length) await browser.scripting.registerContentScripts(missing).catch(() => {});
    } else {
      const stale = ours.filter(id => present.includes(id));
      if (stale.length) await browser.scripting.unregisterContentScripts({ ids: stale }).catch(() => {});
    }
  }

  // A copied password is wiped from the clipboard 30 seconds later, when the user allowed it (clipboardWrite).
  async function clearClipboard() {
    if (!(await browser.permissions.contains({ permissions: ['clipboardWrite'] }).catch(() => false)) || !browser.offscreen) return;
    try {
      await browser.offscreen.createDocument({ url: 'pass-offscreen.html', reasons: ['CLIPBOARD'], justification: 'Clear a password copied from TechTools Pass.' });
    } catch {
      // Already open from an earlier copy.
    }
    await browser.runtime.sendMessage({ type: 'pass-offscreen-clear' }).catch(() => {});
    await browser.offscreen.closeDocument().catch(() => {});
  }

  let watchingIdle = false;
  function watchIdle() {
    if (watchingIdle || !browser.idle?.onStateChanged) return;
    watchingIdle = true;
    browser.idle.onStateChanged.addListener(state => { if (state === 'locked') lock(); });
  }

  browser.runtime.onMessage.addListener((message, sender, reply) => {
    if (typeof message?.type !== 'string' || !message.type.startsWith('pass-') || sender.id !== browser.runtime.id) return false;
    const page = sender.url?.split(/[?#]/)[0];
    let work;
    // Extension pages are recognised by their address, which no web page can take, also when opened in a tab.
    if (page === popupUrl) {
      work = fromPopup(message);
    } else if (page === confirmUrl && message.type.startsWith('pass-confirm-') && typeof message.token === 'string') {
      work = fromConfirm(message);
    } else if (sender.tab && sender.frameId === 0 && (message.type === 'pass-webauthn' || message.type === 'pass-webauthn-cancel')) {
      const origin = sender.origin || (sender.url ? new URL(sender.url).origin : '');
      work = origin.startsWith('https://') ? fromPage(message, origin, sender.tab.id) : Promise.resolve({ fallback: true });
    } else {
      return false;
    }
    work.then(reply, () => reply({ code: 'UNAVAILABLE', fallback: true }));
    return true;
  });
  browser.windows?.onRemoved?.addListener((windowId) => {
    for (const [token, entry] of pending) if (entry.windowId === windowId) decline(token);
  });
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === LOCK_ALARM) session();
    if (alarm.name === CLIPBOARD_ALARM) clearClipboard();
  });
  browser.permissions.onAdded.addListener(() => { registerScripts(); watchIdle(); });
  browser.permissions.onRemoved.addListener(registerScripts);
  registerScripts();
  watchIdle();
  return { lock, session, fromPopup, fromPage, fromConfirm, pending };
}

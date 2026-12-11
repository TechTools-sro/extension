// TechTools Pass in the service worker: holds the unlocked vault key in session memory, talks to /pass-api,
// fills logins into the page the user picked and answers passkey requests that the user confirmed on the page.
import { TECHTOOLS_ORIGIN } from './config.js';
import { readAccount } from './cloud-api.js';
import { createVault, openItem, sealItem, unlockVault } from './pass-crypto.js';
import { createPasskey, rpIdAllowed, signIn } from './pass-passkeys.js';

const LOCK_ALARM = 'tt-pass-lock';
const LOCK_AFTER_MINUTES = 240;
const LIMITS = { name: 200, url: 2000, username: 500, password: 1000, notes: 10000 };

export function hostOf(url) {
  try { const parsed = new URL(url); return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.hostname.replace(/^www\./, '') : null; } catch { return null; }
}

// A login saved for example.com fills on example.com and its subdomains, never on another site.
export function loginMatches(loginUrl, pageUrl) {
  const login = hostOf(loginUrl);
  const page = hostOf(pageUrl);
  return Boolean(login && page && (page === login || page.endsWith('.' + login)));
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

export function passWorker(browser, { fetchImpl = (...args) => fetch(...args), account = readAccount } = {}) {
  const store = browser.storage.session;
  // Websites are the manifest's optional hosts, so the user grants them in one click and can take them back.
  const SITES = browser.runtime.getManifest().optional_host_permissions;
  const SCRIPTS = [
    { id: 'tt-pass', matches: SITES, js: ['pass-content.js'], runAt: 'document_start' },
    { id: 'tt-pass-webauthn', matches: SITES, js: ['pass-webauthn.js'], runAt: 'document_start', world: 'MAIN' },
  ];
  let cache = null;

  async function session() {
    const { passKey, passAccount, passUntil } = await store.get(['passKey', 'passAccount', 'passUntil']);
    if (!passKey || !Number.isSafeInteger(passAccount)) return null;
    if (Number.isFinite(passUntil) && Date.now() > passUntil) { await lock(); return null; }
    return { key: passKey, account: passAccount };
  }

  async function lock() {
    cache = null;
    await store.remove(['passKey', 'passAccount', 'passUntil']);
    await browser.alarms.clear(LOCK_ALARM);
  }

  async function keep(key, accountId) {
    const until = Date.now() + LOCK_AFTER_MINUTES * 60000;
    await store.set({ passKey: key, passAccount: accountId, passUntil: until });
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

  async function items(open) {
    if (cache) return cache;
    const reply = await checked(await api('GET', '/items', open.account));
    if (reply.status !== 200 || !Array.isArray(reply.data?.items)) return null;
    const list = [];
    let broken = 0;
    for (const row of reply.data.items) {
      const value = Number.isSafeInteger(row?.id) ? await openItem(open.key, row) : null;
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
        if (message.confirm !== 'DELETE' || !Number.isSafeInteger(message.account)) return { code: 'INVALID' };
        const reply = await checked(await api('DELETE', '/vault', message.account, { confirm: 'DELETE' }));
        await lock();
        return reply.status === 204 ? { ok: true } : { code: reply.code || 'UNAVAILABLE' };
      }
    }
    const open = await session();
    if (!open) return { code: 'LOCKED' };
    switch (message.type) {
      case 'pass-items': {
        const all = await items(open);
        return all ? { items: all.list.map(shown), broken: all.broken } : { code: 'UNAVAILABLE' };
      }
      case 'pass-save': {
        const login = cleanLogin(message.login);
        if (!login) return { code: 'INVALID' };
        const sealed = await sealItem(open.key, 'login', login);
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

  // The tab's address is read here, not taken from the popup, so a login only ever goes to its own site.
  async function fill(open, id, tabId) {
    const all = await items(open);
    const item = all?.list.find(entry => entry.id === id && entry.kind === 'login');
    if (!item || !Number.isSafeInteger(tabId)) return { code: 'INVALID' };
    const tab = await browser.tabs.get(tabId).catch(() => null);
    if (!tab?.url || !loginMatches(item.value.url, tab.url)) return { code: 'OTHER_SITE' };
    try {
      await browser.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['pass-content.js'] });
      const reply = await browser.tabs.sendMessage(tabId, { type: 'pass-fill', host: hostOf(tab.url), username: item.value.username, password: item.value.password }, { frameId: 0 });
      return reply?.filled ? { ok: true } : { code: 'NO_FORM' };
    } catch {
      return { code: 'NO_ACCESS' };
    }
  }

  async function fromPage(message, origin) {
    const open = await session();
    const rpId = typeof message.rpId === 'string' ? message.rpId : new URL(origin).hostname;
    if (!rpIdAllowed(rpId, origin)) return { fallback: true };
    if (!open) return { fallback: true, locked: true };
    const all = await items(open);
    if (!all) return { fallback: true };
    const passkeys = all.list.filter(item => item.kind === 'passkey' && item.value.rpId === rpId);
    const ids = list => (Array.isArray(list) ? list.filter(id => typeof id === 'string') : []);
    switch (message.type) {
      case 'pass-webauthn-probe': {
        const allow = ids(message.allow);
        const matches = passkeys.filter(item => !allow.length || allow.includes(item.value.credentialId))
          .map(item => ({ id: item.value.credentialId, userName: item.value.userName, userDisplayName: item.value.userDisplayName }));
        return { unlocked: true, rpId, matches, excluded: passkeys.some(item => ids(message.exclude).includes(item.value.credentialId)) };
      }
      case 'pass-webauthn-create': {
        const options = message.options;
        if (!options?.user || typeof options.user.id !== 'string' || typeof options.challenge !== 'string' || !Array.isArray(options.algorithms)) return { error: 'INVALID' };
        try {
          const made = await createPasskey({ ...options, rpId }, origin);
          const sealed = await sealItem(open.key, 'passkey', made.passkey);
          const reply = await checked(await api('POST', '/items', open.account, sealed));
          cache = null;
          return reply.status === 201 ? { credential: made.credential } : { error: reply.code || 'UNAVAILABLE' };
        } catch (error) {
          return { error: error.message === 'ALGORITHM' ? 'ALGORITHM' : 'INVALID' };
        }
      }
      case 'pass-webauthn-get': {
        const item = passkeys.find(entry => entry.value.credentialId === message.credentialId);
        if (!item || typeof message.challenge !== 'string') return { error: 'INVALID' };
        try { return { credential: await signIn(item.value, { rpId, challenge: message.challenge }, origin) }; } catch { return { error: 'INVALID' }; }
      }
    }
    return { error: 'INVALID' };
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

  const popupUrl = browser.runtime.getURL('popup.html');
  browser.runtime.onMessage.addListener((message, sender, reply) => {
    if (typeof message?.type !== 'string' || !message.type.startsWith('pass-') || sender.id !== browser.runtime.id) return false;
    let work;
    // The popup is recognised by its extension address, which no web page can take, also when it is opened in a tab.
    if (sender.url?.split(/[?#]/)[0] === popupUrl) {
      work = fromPopup(message);
    } else if (sender.tab && sender.frameId === 0 && message.type.startsWith('pass-webauthn-')) {
      const origin = sender.origin || (sender.url ? new URL(sender.url).origin : '');
      work = origin.startsWith('https://') ? fromPage(message, origin) : Promise.resolve({ fallback: true });
    } else {
      return false;
    }
    work.then(reply, () => reply({ code: 'UNAVAILABLE', fallback: true }));
    return true;
  });
  browser.alarms.onAlarm.addListener(alarm => { if (alarm.name === LOCK_ALARM) lock(); });
  browser.permissions.onAdded.addListener(registerScripts);
  browser.permissions.onRemoved.addListener(registerScripts);
  registerScripts();
  return { lock, session, fromPopup, fromPage };
}

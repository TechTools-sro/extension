import test from 'node:test';
import assert from 'node:assert/strict';
import { createVault, fromB64url, generatePassword, openItem, rewrapVault, sealItem, unlockVault } from '../lib/pass-crypto.js';
import { cbor, createPasskey, derSignature, rpIdAllowed, signIn } from '../lib/pass-passkeys.js';
import { cleanLogin, cleanRequest, loginMatches, passWorker } from '../lib/pass-worker.js';
import { isPublicSuffix, publicSuffix, registrableDomain } from '../lib/pass-domains.js';

test('the master password opens the vault key, a wrong one does not, and a new one opens the same key', async () => {
  const made = await createVault('correct horse battery', 100000);
  assert.equal(made.vault.kdf, 'pbkdf2-sha256');
  assert.equal(await unlockVault(made.vault, 'correct horse battery'), made.key);
  assert.equal(await unlockVault(made.vault, 'correct horse batterY'), null);
  const moved = await rewrapVault(made.key, 'another long password', 100000);
  assert.equal(await unlockVault(moved, 'another long password'), made.key);
  assert.equal(await unlockVault(moved, 'correct horse battery'), null);
  assert.ok(!JSON.stringify(made.vault).includes('correct'));
  assert.equal(await unlockVault({ ...made.vault, iterations: 1000 }, 'correct horse battery'), null, 'too few rounds are refused');
  assert.equal(await unlockVault({ ...made.vault, iterations: 50000000 }, 'correct horse battery'), null, 'a stalling round count is refused');
});

test('an item opens with its key, account and kind only', async () => {
  const { key } = await createVault('correct horse battery', 100000);
  const other = (await createVault('correct horse battery', 100000)).key;
  const sealed = await sealItem(key, 'login', { name: 'Bank', password: 's3cret' }, 7);
  assert.ok(!sealed.data.includes('s3cret'));
  assert.deepEqual(await openItem(key, sealed, 7), { name: 'Bank', password: 's3cret' });
  assert.equal(await openItem(other, sealed, 7), null);
  assert.equal(await openItem(key, sealed, 8), null, 'another account cannot be handed this item');
  assert.equal(await openItem(key, { ...sealed, kind: 'passkey' }, 7), null);
  await assert.rejects(sealItem(key, 'login', {}, null));
  const raw = Uint8Array.from(atob(key), c => c.charCodeAt(0));
  const legacyKey = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const iv = new Uint8Array(12);
  const old = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('login') }, legacyKey, new TextEncoder().encode('{"name":"Old"}')));
  assert.deepEqual(await openItem(key, { kind: 'login', iv: btoa(String.fromCharCode(...iv)), data: btoa(String.fromCharCode(...old)) }, 7), { name: 'Old' }, 'items from 3.5.0 still open');
});

test('generated passwords are long and mix every kind of character', () => {
  const seen = new Set();
  for (let i = 0; i < 50; i++) {
    const password = generatePassword();
    assert.equal(password.length, 20);
    assert.match(password, /[a-z]/);
    assert.match(password, /[A-Z]/);
    assert.match(password, /[2-9]/);
    assert.match(password, /[-_.!?@#%+=]/);
    seen.add(password);
  }
  assert.equal(seen.size, 50);
});

test('a passkey only serves its own site and its subdomains', () => {
  assert.ok(rpIdAllowed('example.com', 'https://example.com'));
  assert.ok(rpIdAllowed('example.com', 'https://login.example.com'));
  assert.ok(!rpIdAllowed('example.com', 'https://example.com.evil.net'));
  assert.ok(!rpIdAllowed('evil.net', 'https://example.com'));
  assert.ok(!rpIdAllowed('com', 'https://example.com'));
  assert.ok(!rpIdAllowed('example.com', 'http://example.com'));
  assert.ok(!rpIdAllowed('github.io', 'https://x.github.io'), 'a shared public suffix is never a relying party');
  assert.ok(!rpIdAllowed('co.uk', 'https://bank.co.uk'));
  assert.ok(rpIdAllowed('bank.co.uk', 'https://www.bank.co.uk'));
  assert.ok(rpIdAllowed('x.github.io', 'https://x.github.io'));
});

test('public suffixes come from the bundled list', () => {
  assert.equal(publicSuffix('a.b.example.co.uk'), 'co.uk');
  assert.equal(registrableDomain('a.b.example.co.uk'), 'example.co.uk');
  assert.equal(registrableDomain('x.github.io'), 'x.github.io');
  assert.ok(isPublicSuffix('github.io'));
  assert.ok(isPublicSuffix('cz'));
  assert.ok(!isPublicSuffix('techtools.cz'));
  assert.equal(registrableDomain('192.168.1.1'), null);
});

test('CBOR and DER come out the way WebAuthn reads them', () => {
  assert.deepEqual(cbor(new Map([[1, 2], [3, -7]])), [0xa2, 0x01, 0x02, 0x03, 0x26]);
  assert.deepEqual(cbor('fmt'), [0x63, 0x66, 0x6d, 0x74]);
  const raw = new Uint8Array(64);
  raw[0] = 0x80;
  raw[63] = 1;
  const der = derSignature(raw);
  assert.equal(der[0], 0x30);
  assert.deepEqual([...der.slice(2, 5)], [0x02, 33, 0]);
});

function decodeAuthData(bytes) {
  return { flags: bytes[32], count: bytes.slice(33, 37), credentialId: bytes.length > 37 ? bytes.slice(55, 55 + (bytes[53] << 8 | bytes[54])) : null };
}

test('a created passkey signs in and the signature checks out with its public key', async () => {
  const challenge = 'Y2hhbGxlbmdlLTEyMw';
  const { passkey, credential } = await createPasskey({ rpId: 'example.com', rpName: 'Example', user: { id: 'dXNlci0x', name: 'jan@example.com', displayName: 'Jan' }, challenge, algorithms: [-8, -7] }, 'https://example.com');
  assert.equal(credential.publicKeyAlgorithm, -7);
  const created = JSON.parse(new TextDecoder().decode(fromB64url(credential.clientDataJSON)));
  assert.deepEqual(created, { type: 'webauthn.create', challenge, origin: 'https://example.com', crossOrigin: false });
  const authData = decodeAuthData(fromB64url(credential.authenticatorData));
  assert.equal(authData.flags, 0x59, 'user verified is not claimed without the master password');
  assert.equal(Buffer.from(authData.credentialId).toString('base64url'), passkey.credentialId);
  await assert.rejects(createPasskey({ rpId: 'example.com', user: { id: 'eA' }, challenge, algorithms: [-257] }, 'https://example.com'), /ALGORITHM/);
  await assert.rejects(createPasskey({ rpId: 'other.com', user: { id: 'eA' }, challenge, algorithms: [-7] }, 'https://example.com'), /RP_ID/);

  const login = await signIn(passkey, { rpId: 'example.com', challenge: 'bG9naW4' }, 'https://login.example.com', { verified: true });
  assert.equal(fromB64url(login.authenticatorData)[32], 0x1d);
  assert.equal(login.userHandle, 'dXNlci0x');
  const publicKey = await crypto.subtle.importKey('spki', fromB64url(credential.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const der = fromB64url(login.signature);
  const part = (at) => { const length = der[at + 1]; const bytes = der.slice(at + 2, at + 2 + length); return bytes.length > 32 ? bytes.slice(-32) : Uint8Array.from([...new Uint8Array(32 - bytes.length), ...bytes]); };
  const rLength = der[3];
  const raw = Uint8Array.from([...part(2), ...part(4 + rLength)]);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', fromB64url(login.clientDataJSON)));
  const signed = Uint8Array.from([...fromB64url(login.authenticatorData), ...hash]);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, raw, signed));
  await assert.rejects(signIn(passkey, { rpId: 'example.com', challenge: 'eA' }, 'https://evil.net'), /RP_ID/);
});

test('a login fills on its own site and subdomains only, and is cleaned before it is sealed', () => {
  assert.ok(loginMatches('https://www.bank.cz/login', 'https://bank.cz/'));
  assert.ok(loginMatches('https://bank.cz', 'https://ib.bank.cz/x'));
  assert.ok(!loginMatches('https://bank.cz', 'https://bank.cz.evil.net'));
  assert.ok(!loginMatches('https://bank.cz', 'https://notbank.cz'));
  assert.ok(!loginMatches('', 'https://bank.cz'));
  assert.ok(!loginMatches('https://bank.cz', 'http://bank.cz/'), 'an https login never fills into http');
  assert.ok(!loginMatches('https://blogspot.com', 'https://evil.blogspot.com'), 'no subdomains below a public suffix');
  assert.ok(!loginMatches('https://ib.bank.cz', 'https://other.bank.cz'), 'a login for one host stays on it');
  assert.ok(loginMatches('https://ib.bank.cz', 'https://ib.bank.cz/x'));
  assert.ok(!loginMatches('https://bank.cz:8443', 'https://bank.cz/'), 'a saved port must match');
  assert.deepEqual(cleanLogin({ url: 'bank.cz', username: ' jan ', password: ' p ' }), { v: 1, name: 'bank.cz', url: 'https://bank.cz', username: 'jan', password: ' p ', notes: '' });
  assert.equal(cleanLogin({ password: 'x'.repeat(1001) }), null);
  assert.equal(cleanLogin({ url: 'https://' }), null);
  assert.equal(cleanLogin({ name: 7 }), null);
});

function fakeBrowser({ signedInAs = 7 } = {}) {
  const session = {};
  const listeners = [];
  const opened = [];
  const browser = {
    session, listeners, opened, signedInAs,
    runtime: { id: 'ext', getURL: path => 'chrome-extension://ext/' + path, getManifest: () => ({ optional_host_permissions: ['https://example/'] }), onMessage: { addListener: fn => listeners.push(fn) }, sendMessage: async () => ({}) },
    storage: { session: {
      get: async keys => Object.fromEntries(keys.filter(k => k in session).map(k => [k, session[k]])),
      set: async values => Object.assign(session, values),
      remove: async keys => { for (const k of keys) delete session[k]; },
    } },
    alarms: { create() {}, clear: async () => true, onAlarm: { addListener() {} } },
    permissions: { contains: async () => false, onAdded: { addListener() {} }, onRemoved: { addListener() {} } },
    scripting: { getRegisteredContentScripts: async () => [], executeScript: async () => [{ documentId: 'doc-1' }] },
    tabs: { get: async id => ({ id, url: id === 1 ? 'https://bank.cz/login' : 'https://evil.net/' }), sendMessage: async (tabId, message, target) => { browser.filled = { tabId, message, target }; return { filled: true }; } },
    windows: { create: async ({ url }) => { opened.push(url); return { id: opened.length }; }, remove: async () => {}, onRemoved: { addListener() {} } },
  };
  return browser;
}

function fakeServer() {
  const state = { vault: null, items: [], next: 1, calls: [] };
  const fetchImpl = async (url, options) => {
    const path = url.replace('https://techtools.cz/pass-api', '');
    state.calls.push([options.method, path, options.headers['X-Expected-Account-Id'], options.credentials]);
    const body = options.body ? JSON.parse(options.body) : null;
    const json = (status, data) => ({ status, json: async () => data });
    if (path === '/vault' && options.method === 'GET') return state.vault ? json(200, { vault: state.vault }) : json(404, { code: 'NO_VAULT' });
    if (path === '/vault' && options.method === 'POST') { state.vault = { ...body, revision: 1 }; return json(201, { vault: state.vault }); }
    if (path === '/items' && options.method === 'GET') return json(200, { items: state.items });
    if (path === '/items' && options.method === 'POST') { const item = { id: state.next++, ...body }; state.items.push(item); return json(201, { item }); }
    return json(404, { code: 'NOT_FOUND' });
  };
  return { state, fetchImpl };
}

function start(browser, server) {
  return passWorker(browser, { fetchImpl: server.fetchImpl, account: async () => (browser.signedInAs ? { status: 200, account: { id: browser.signedInAs, name: 'Jan' } } : { status: 401 }) });
}

// The page asks, the TechTools window loads the request and answers it, the page gets the result.
async function confirmed(pass, browser, request, answer) {
  const asked = pass.fromPage({ type: 'pass-webauthn', request }, 'https://bank.cz', 1);
  for (let i = 0; i < 50 && !pass.pending.size; i++) await new Promise(resolve => setTimeout(resolve, 5));
  const token = browser.opened.at(-1).split('#')[1];
  const shown = await pass.fromConfirm({ type: 'pass-confirm-load', token });
  const reply = answer ? await pass.fromConfirm({ type: 'pass-confirm-answer', token, ...answer(shown) }) : null;
  return { shown, reply, result: reply?.ok ? await asked : null, asked, token };
}

test('the worker creates Pass, keeps only ciphertext on the server and fills a login on its own site only', async () => {
  const browser = fakeBrowser();
  const server = fakeServer();
  const pass = start(browser, server);
  assert.equal((await pass.fromPopup({ type: 'pass-state' })).status, 'no-vault');
  assert.deepEqual(await pass.fromPopup({ type: 'pass-create', master: 'short', account: 7 }), { code: 'INVALID' });
  assert.deepEqual(await pass.fromPopup({ type: 'pass-create', master: 'a long master password', account: 7 }), { ok: true });
  assert.equal((await pass.fromPopup({ type: 'pass-state' })).status, 'unlocked');
  assert.ok(browser.session.passUntil - Date.now() <= 30 * 60000, 'idle lock within 30 minutes');
  assert.equal((await pass.fromPopup({ type: 'pass-save', login: { url: 'https://bank.cz', username: 'jan', password: 'tajne-heslo' } })).ok, true);
  assert.ok(!JSON.stringify(server.state).includes('tajne-heslo'));
  assert.ok(!JSON.stringify(server.state).includes('a long master password'));
  assert.ok(server.state.calls.every(call => call[2] === '7' && call[3] === 'include'));
  const listed = await pass.fromPopup({ type: 'pass-items' });
  assert.equal(listed.items[0].password, 'tajne-heslo');
  assert.deepEqual(await pass.fromPopup({ type: 'pass-fill', id: listed.items[0].id, tabId: 2 }), { code: 'OTHER_SITE' });
  assert.deepEqual(await pass.fromPopup({ type: 'pass-fill', id: listed.items[0].id, tabId: 1 }), { ok: true });
  assert.deepEqual(browser.filled.target, { documentId: 'doc-1' }, 'the fill goes to the document that was checked');
  assert.equal(browser.filled.message.origin, 'https://bank.cz');

  browser.signedInAs = 8;
  assert.deepEqual(await pass.fromPopup({ type: 'pass-fill', id: listed.items[0].id, tabId: 1 }), { code: 'LOCKED' }, 'another account signed in: nothing leaves the vault');
  assert.deepEqual(await pass.fromPopup({ type: 'pass-items' }), { code: 'LOCKED' });
  browser.signedInAs = 7;
  assert.deepEqual(await pass.fromPage({ type: 'pass-webauthn', request: { type: 'get', rpId: 'bank.cz', challenge: 'eA' } }, 'https://bank.cz', 1), { fallback: true });
  assert.deepEqual(await pass.fromPopup({ type: 'pass-unlock', master: 'a wrong master password', account: 7 }), { code: 'WRONG_PASSWORD' });
  assert.deepEqual(await pass.fromPopup({ type: 'pass-unlock', master: 'a long master password', account: 7 }), { ok: true });

  browser.session.passUntil = Date.now() - 1;
  assert.deepEqual(await pass.fromPopup({ type: 'pass-items' }), { code: 'LOCKED' }, 'idle Pass locks itself');
});

test('passkeys are saved and used only after the user confirms in the TechTools window', async () => {
  const browser = fakeBrowser();
  const server = fakeServer();
  const pass = start(browser, server);
  await pass.fromPopup({ type: 'pass-create', master: 'a long master password', account: 7 });
  const create = { type: 'create', rpId: 'bank.cz', rpName: 'Bank', user: { id: 'dQ', name: 'jan' }, challenge: 'Yw', algorithms: [-7] };

  assert.deepEqual(await pass.fromPage({ type: 'pass-webauthn', request: { ...create, rpId: 'evil.net' } }, 'https://bank.cz', 1), { fallback: true });
  assert.deepEqual(await pass.fromPage({ type: 'pass-webauthn', request: { ...create, algorithms: [-257] } }, 'https://bank.cz', 1), { fallback: true });
  assert.deepEqual(await pass.fromPage({ type: 'pass-webauthn', request: { type: 'get', rpId: 'bank.cz', challenge: 'eA' } }, 'https://bank.cz', 1), { fallback: true }, 'nothing saved yet');
  assert.equal(browser.opened.length, 0, 'no window when Pass has nothing to offer');

  const declined = await confirmed(pass, browser, create, () => ({ choice: 'other' }));
  assert.deepEqual(declined.result, { fallback: true });
  assert.deepEqual(await pass.fromPage({ type: 'pass-webauthn', request: create }, 'https://bank.cz', 1), { fallback: true }, 'a declined site waits before it can ask again');
  assert.equal(browser.opened.length, 1);
  assert.equal(server.state.items.length, 0);

  const other = start(browser, server);
  const saved = await confirmed(other, browser, create, () => ({ choice: 'save' }));
  assert.equal(saved.shown.site, 'bank.cz');
  assert.equal(saved.shown.user.name, 'jan');
  assert.equal(saved.result.credential.kind, 'create');
  assert.ok(!JSON.stringify(saved.shown).includes('privateKey'));

  const exists = await confirmed(other, browser, { ...create, exclude: [saved.result.credential.id] }, () => ({ choice: 'ok' }));
  assert.equal(exists.shown.exists, true);
  assert.deepEqual(exists.result, { error: 'EXISTS' }, 'an existing passkey is reported only after the user saw it');

  const get = { type: 'get', rpId: 'bank.cz', challenge: 'eHl6', uv: 'required' };
  const strict = await confirmed(other, browser, get, shown => ({ choice: 'use', credentialId: shown.matches[0].id, master: 'not the master password' }));
  assert.equal(strict.shown.needsMaster, true);
  assert.deepEqual(strict.reply, { code: 'WRONG_PASSWORD' });
  const retry = await other.fromConfirm({ type: 'pass-confirm-answer', token: strict.token, choice: 'use', credentialId: strict.shown.matches[0].id, master: 'a long master password' });
  assert.deepEqual(retry, { ok: true });
  const used = await strict.asked;
  assert.equal(fromB64url(used.credential.authenticatorData)[32] & 0x04, 0x04, 'verified with the master password');

  const loose = await confirmed(other, browser, { ...get, uv: 'preferred' }, shown => ({ choice: 'use', credentialId: shown.matches[0].id }));
  assert.equal(fromB64url(loose.result.credential.authenticatorData)[32] & 0x04, 0, 'no verification claimed without the master password');
  assert.deepEqual(await other.fromConfirm({ type: 'pass-confirm-load', token: loose.token }), { code: 'GONE' }, 'a token works once');
});

test('page requests are cleaned before anything else looks at them', () => {
  assert.equal(cleanRequest({ type: 'get', challenge: 'a b' }), null);
  assert.equal(cleanRequest({ type: 'other', challenge: 'eA' }), null);
  assert.equal(cleanRequest({ type: 'create', challenge: 'eA', user: { id: '../x' }, algorithms: [-7] }), null);
  assert.deepEqual(cleanRequest({ type: 'get', challenge: 'eA', rpId: 'bank.cz', allow: ['ok', 7, 'no/slash'], uv: 'weird' }), { type: 'get', rpId: 'bank.cz', challenge: 'eA', uv: 'preferred', allow: ['ok'] });
});

test('pages and other senders never reach the popup or window commands', async () => {
  const browser = fakeBrowser();
  start(browser, fakeServer());
  const [listener] = browser.listeners;
  const reply = () => {};
  assert.equal(listener({ type: 'pass-items' }, { id: 'ext', tab: { id: 1 }, frameId: 0, url: 'https://bank.cz/' }, reply), false);
  assert.equal(listener({ type: 'pass-confirm-answer', token: 'x' }, { id: 'ext', tab: { id: 1 }, frameId: 0, url: 'https://bank.cz/' }, reply), false);
  assert.equal(listener({ type: 'pass-items' }, { id: 'other', url: 'chrome-extension://ext/popup.html' }, reply), false);
  assert.equal(listener({ type: 'pass-webauthn' }, { id: 'ext', tab: { id: 1 }, frameId: 3, url: 'https://bank.cz/' }, reply), false);
  assert.equal(listener({ type: 'pass-items' }, { id: 'ext', url: 'chrome-extension://ext/pass-confirm.html#x' }, reply), false, 'the window only confirms');
  assert.equal(listener({ type: 'pass-state' }, { id: 'ext', url: 'chrome-extension://ext/popup.html' }, reply), true);
});

test('erasing Pass sends the account password to the server and keeps Pass when it is refused', async () => {
  const browser = fakeBrowser();
  const server = fakeServer();
  const deletes = [];
  const fetchImpl = async (url, options) => {
    if (options.method === 'DELETE') {
      deletes.push(JSON.parse(options.body));
      const ok = JSON.parse(options.body).password === 'account-pass';
      return { status: ok ? 204 : 403, json: async () => (ok ? {} : { code: 'WRONG_PASSWORD' }) };
    }
    return server.fetchImpl(url, options);
  };
  const pass = passWorker(browser, { fetchImpl, account: async () => ({ status: 200, account: { id: 7, name: 'Jan' } }) });
  await pass.fromPopup({ type: 'pass-create', master: 'a long master password', account: 7 });
  assert.deepEqual(await pass.fromPopup({ type: 'pass-reset', confirm: 'DELETE', account: 7 }), { code: 'INVALID' });
  assert.deepEqual(await pass.fromPopup({ type: 'pass-reset', confirm: 'DELETE', password: 'guess', account: 7 }), { code: 'WRONG_PASSWORD' });
  assert.equal((await pass.fromPopup({ type: 'pass-state' })).status, 'unlocked', 'a refused erase keeps Pass as it was');
  assert.deepEqual(await pass.fromPopup({ type: 'pass-reset', confirm: 'DELETE', password: 'account-pass', account: 7 }), { ok: true });
  assert.deepEqual(deletes.at(-1), { confirm: 'DELETE', password: 'account-pass' });
});

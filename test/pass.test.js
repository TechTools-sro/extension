import test from 'node:test';
import assert from 'node:assert/strict';
import { createVault, fromB64url, generatePassword, openItem, rewrapVault, sealItem, unlockVault } from '../lib/pass-crypto.js';
import { cbor, createPasskey, derSignature, rpIdAllowed, signIn } from '../lib/pass-passkeys.js';
import { cleanLogin, loginMatches, passWorker } from '../lib/pass-worker.js';

test('the master password opens the vault key, a wrong one does not, and a new one opens the same key', async () => {
  const made = await createVault('correct horse battery', 1000);
  assert.equal(made.vault.kdf, 'pbkdf2-sha256');
  assert.equal(await unlockVault(made.vault, 'correct horse battery'), made.key);
  assert.equal(await unlockVault(made.vault, 'correct horse batterY'), null);
  const moved = await rewrapVault(made.key, 'another long password', 1000);
  assert.equal(await unlockVault(moved, 'another long password'), made.key);
  assert.equal(await unlockVault(moved, 'correct horse battery'), null);
  assert.ok(!JSON.stringify(made.vault).includes('correct'));
});

test('an item opens with its key and kind only', async () => {
  const { key } = await createVault('correct horse battery', 1000);
  const other = (await createVault('correct horse battery', 1000)).key;
  const sealed = await sealItem(key, 'login', { name: 'Bank', password: 's3cret' });
  assert.ok(!sealed.data.includes('s3cret'));
  assert.deepEqual(await openItem(key, sealed), { name: 'Bank', password: 's3cret' });
  assert.equal(await openItem(other, sealed), null);
  assert.equal(await openItem(key, { ...sealed, kind: 'passkey' }), null);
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
  assert.equal(authData.flags, 0x5d);
  assert.equal(Buffer.from(authData.credentialId).toString('base64url'), passkey.credentialId);
  await assert.rejects(createPasskey({ rpId: 'example.com', user: { id: 'eA' }, challenge, algorithms: [-257] }, 'https://example.com'), /ALGORITHM/);
  await assert.rejects(createPasskey({ rpId: 'other.com', user: { id: 'eA' }, challenge, algorithms: [-7] }, 'https://example.com'), /RP_ID/);

  const login = await signIn(passkey, { rpId: 'example.com', challenge: 'bG9naW4' }, 'https://login.example.com');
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
  assert.deepEqual(cleanLogin({ url: 'bank.cz', username: ' jan ', password: ' p ' }), { v: 1, name: 'bank.cz', url: 'https://bank.cz', username: 'jan', password: ' p ', notes: '' });
  assert.equal(cleanLogin({ password: 'x'.repeat(1001) }), null);
  assert.equal(cleanLogin({ url: 'https://' }), null);
  assert.equal(cleanLogin({ name: 7 }), null);
});

function fakeBrowser() {
  const session = {};
  const listeners = [];
  return {
    session,
    listeners,
    runtime: { id: 'ext', getURL: path => 'chrome-extension://ext/' + path, getManifest: () => ({ optional_host_permissions: ['https://example/'] }), onMessage: { addListener: fn => listeners.push(fn) } },
    storage: { session: {
      get: async keys => Object.fromEntries(keys.filter(k => k in session).map(k => [k, session[k]])),
      set: async values => Object.assign(session, values),
      remove: async keys => { for (const k of keys) delete session[k]; },
    } },
    alarms: { create() {}, clear: async () => true, onAlarm: { addListener() {} } },
    permissions: { contains: async () => false, onAdded: { addListener() {} }, onRemoved: { addListener() {} } },
    scripting: { getRegisteredContentScripts: async () => [] },
    tabs: { get: async id => ({ id, url: id === 1 ? 'https://bank.cz/login' : 'https://evil.net/' }), sendMessage: async () => ({ filled: true }) },
  };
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

test('the worker creates Pass, keeps only ciphertext on the server and fills a login on its own site only', async () => {
  const browser = fakeBrowser();
  const server = fakeServer();
  const pass = passWorker(browser, { fetchImpl: server.fetchImpl, account: async () => ({ status: 200, account: { id: 7, name: 'Jan' } }) });
  assert.equal((await pass.fromPopup({ type: 'pass-state' })).status, 'no-vault');
  assert.deepEqual(await pass.fromPopup({ type: 'pass-create', master: 'short', account: 7 }), { code: 'INVALID' });
  assert.deepEqual(await pass.fromPopup({ type: 'pass-create', master: 'a long master password', account: 7 }), { ok: true });
  assert.equal((await pass.fromPopup({ type: 'pass-state' })).status, 'unlocked');
  assert.equal((await pass.fromPopup({ type: 'pass-save', login: { url: 'https://bank.cz', username: 'jan', password: 'tajne-heslo' } })).ok, true);
  assert.ok(!JSON.stringify(server.state).includes('tajne-heslo'));
  assert.ok(!JSON.stringify(server.state).includes('a long master password'));
  assert.ok(server.state.calls.every(call => call[2] === '7' && call[3] === 'include'));
  const listed = await pass.fromPopup({ type: 'pass-items' });
  assert.equal(listed.items[0].password, 'tajne-heslo');
  assert.deepEqual(await pass.fromPopup({ type: 'pass-fill', id: listed.items[0].id, tabId: 2 }), { code: 'OTHER_SITE' });

  await pass.fromPopup({ type: 'pass-lock' });
  assert.deepEqual(await pass.fromPopup({ type: 'pass-items' }), { code: 'LOCKED' });
  assert.deepEqual(await pass.fromPage({ type: 'pass-webauthn-probe' }, 'https://bank.cz'), { fallback: true, locked: true });
  assert.deepEqual(await pass.fromPopup({ type: 'pass-unlock', master: 'a wrong master password', account: 7 }), { code: 'WRONG_PASSWORD' });
  assert.deepEqual(await pass.fromPopup({ type: 'pass-unlock', master: 'a long master password', account: 7 }), { ok: true });

  const probe = await pass.fromPage({ type: 'pass-webauthn-probe', rpId: 'bank.cz' }, 'https://bank.cz');
  assert.deepEqual(probe, { unlocked: true, rpId: 'bank.cz', matches: [], excluded: false });
  assert.deepEqual(await pass.fromPage({ type: 'pass-webauthn-probe', rpId: 'evil.net' }, 'https://bank.cz'), { fallback: true });
  const made = await pass.fromPage({ type: 'pass-webauthn-create', rpId: 'bank.cz', options: { rpName: 'Bank', user: { id: 'dQ', name: 'jan' }, challenge: 'Yw', algorithms: [-7] } }, 'https://bank.cz');
  assert.equal(made.credential.kind, 'create');
  const again = await pass.fromPage({ type: 'pass-webauthn-probe', rpId: 'bank.cz', exclude: [made.credential.id] }, 'https://bank.cz');
  assert.equal(again.excluded, true);
  assert.equal(again.matches[0].userName, 'jan');
  const used = await pass.fromPage({ type: 'pass-webauthn-get', rpId: 'bank.cz', credentialId: made.credential.id, challenge: 'eHl6' }, 'https://bank.cz');
  assert.equal(used.credential.kind, 'get');
  const shown = await pass.fromPopup({ type: 'pass-items' });
  assert.ok(!JSON.stringify(shown).includes('privateKey'), 'the popup never sees a passkey private key');
});

test('pages and other senders never reach the popup commands', async () => {
  const browser = fakeBrowser();
  const server = fakeServer();
  passWorker(browser, { fetchImpl: server.fetchImpl, account: async () => ({ status: 200, account: { id: 7, name: 'Jan' } }) });
  const [listener] = browser.listeners;
  const reply = () => {};
  assert.equal(listener({ type: 'pass-items' }, { id: 'ext', tab: { id: 1 }, frameId: 0, url: 'https://bank.cz/' }, reply), false);
  assert.equal(listener({ type: 'pass-items' }, { id: 'other', url: 'chrome-extension://ext/popup.html' }, reply), false);
  assert.equal(listener({ type: 'pass-webauthn-probe' }, { id: 'ext', tab: { id: 1 }, frameId: 3, url: 'https://bank.cz/' }, reply), false);
  assert.equal(listener({ type: 'pass-state' }, { id: 'ext', url: 'chrome-extension://ext/popup.html' }, reply), true);
});

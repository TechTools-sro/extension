import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../cloud-bridge.js', import.meta.url), 'utf8');
const worker = { id: 'test', url: 'chrome-extension://test/background.js' };
const SHARE = { url: 'https://techtools.cz/tools/paste-share/view.html?p=unit123', expires_at: '2027-11-29T21:00:00Z', owner_token: 'private' };

function harness(response = { ok: true, status: 201, json: async () => SHARE }, { pathname = '/tools/magic-extension/session.html', origin = 'https://techtools.cz', top = true } = {}) {
  let listener = null;
  const requests = [];
  const win = {};
  win.top = top ? win : {};
  const chrome = { runtime: { id: 'test', getURL: path => 'chrome-extension://test/' + path, onMessage: { addListener: fn => { listener = fn; } } } };
  vm.runInNewContext(source, { window: win, location: { origin, pathname }, chrome, AbortSignal, atob, Uint8Array,
    fetch: async (path, options) => { requests.push([path, options]); return typeof response === 'function' ? response() : response; } });
  function send(message, sender = worker) {
    return new Promise(resolve => {
      if (!listener || !listener(message, sender, resolve)) setImmediate(() => resolve(null));
    });
  }
  return { send, requests, listening: () => listener !== null };
}

const plain = value => JSON.parse(JSON.stringify(value));

test('the bridge runs only in the top frame of the helper page on techtools.cz', () => {
  assert.equal(harness().listening(), true);
  assert.equal(harness(undefined, { pathname: '/tools/mail/' }).listening(), false);
  assert.equal(harness(undefined, { origin: 'https://evil.example' }).listening(), false);
  assert.equal(harness(undefined, { top: false }).listening(), false);
});

test('only the extension worker is answered: not a tab, not an extension page, not another extension', async () => {
  const h = harness();
  for (const sender of [{ id: 'other', url: worker.url }, { id: 'test', url: 'https://techtools.cz/' },
    { ...worker, tab: { id: 17 } }, { id: 'test', url: 'chrome-extension://test/popup.html' }]) {
    assert.equal(await h.send({ type: 'cloud-share', account: 7, file: 9 }, sender), null);
    assert.equal(await h.send({ type: 'cloud-ping' }, sender), null);
  }
  assert.equal(h.requests.length, 0);
  assert.deepEqual(plain(await h.send({ type: 'cloud-ping' })), { ready: true });
});

test('Share posts for the expected account and returns only the public URL and expiry', async () => {
  const h = harness();
  assert.deepEqual(plain(await h.send({ type: 'cloud-share', account: 7, file: 9 })), { status: 201, url: SHARE.url, expires: SHARE.expires_at });
  const [[path, options]] = h.requests;
  assert.equal(path, '/cloud-space-api/files/9/share');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers['X-Expected-Account-Id'], '7');
  assert.equal(options.credentials, 'same-origin');
  assert.equal(options.redirect, 'error');
});

test('a foreign link or a server refusal never reaches the popup as a link', async () => {
  const bad = harness({ ok: true, status: 201, json: async () => ({ url: 'https://example.test/', expires_at: SHARE.expires_at }) });
  assert.equal((await bad.send({ type: 'cloud-share', account: 7, file: 9 })).status, 502);
  const query = harness({ ok: true, status: 201, json: async () => ({ ...SHARE, url: SHARE.url + '&next=https://evil.example' }) });
  assert.equal((await query.send({ type: 'cloud-share', account: 7, file: 9 })).status, 502);
  for (const status of [401, 403, 409, 503]) {
    const h = harness({ ok: false, status, json: async () => ({ code: 'X', error: 'private details' }) });
    assert.deepEqual(plain(await h.send({ type: 'cloud-share', account: 7, file: 9 })), { status });
  }
  const broken = harness(() => { throw new Error('offline'); });
  assert.deepEqual(plain(await broken.send({ type: 'cloud-share', account: 7, file: 9 })), { status: 503 });
});

test('no message can name a URL, a read, a download or a malformed id', async () => {
  const h = harness();
  for (const message of [{ type: 'cloud-read', view: 'account' }, { type: 'cloud-read', view: 'download', account: 7, file: 9 },
    { type: 'cloud-share', account: 'url', file: 9 }, { type: 'cloud-share', account: 7, file: -1 },
    { type: 'cloud-share', account: 7, file: '9/../../me' }, { type: 'cloud-share', account: 7 }, { type: 'fetch', url: 'https://evil.example/' },
    { type: 'cloud-reserve', account: 7, name: '', size: 1, key: 'k'.repeat(36) }, { type: 'cloud-reserve', account: 7, name: 'a', size: -1, key: 'k'.repeat(36) },
    { type: 'cloud-reserve', account: 7, name: 'a', size: 1, key: '../x' }, { type: 'cloud-reserve', name: 'a', size: 1, key: 'k'.repeat(36) },
    { type: 'cloud-chunk', account: 7, file: 9, offset: 0, data: 'not base64!' }, { type: 'cloud-chunk', account: 7, file: 9, offset: -1, data: 'AAAA' },
    { type: 'cloud-chunk', account: 7, file: '9/share', offset: 0, data: 'AAAA' }, { type: 'cloud-chunk', account: 7, file: 9, offset: 0, data: '' },
    { type: 'cloud-chunk', account: 7, file: 9, offset: 0, data: 'A'.repeat(Math.ceil(4 * 1024 * 1024 / 3) * 4 + 4) }]) {
    assert.equal(await h.send(message), null, JSON.stringify(message));
  }
  assert.equal(h.requests.length, 0);
});

const ROW = { id: 41, name: 'a.pdf', size_bytes: 6, uploaded_bytes: 3, complete: false, storage_key: 'private', tier: 'fast' };

test('a reservation posts JSON for the expected account and returns only the upload state', async () => {
  const h = harness({ ok: true, status: 201, json: async () => ROW });
  const key = 'a1b2c3d4-e5f6-4711-8899-aabbccddeeff';
  assert.deepEqual(plain(await h.send({ type: 'cloud-reserve', account: 7, name: 'a.pdf', size: 6, key })),
    { status: 201, file: { id: 41, size: 6, uploaded: 3, complete: false } });
  const [[path, options]] = h.requests;
  assert.equal(path, '/cloud-space-api/files');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers['Content-Type'], 'application/json');
  assert.equal(options.headers['X-Expected-Account-Id'], '7');
  assert.deepEqual(JSON.parse(options.body), { name: 'a.pdf', size_bytes: 6, upload_key: key });
  await h.send({ type: 'cloud-reserve', account: 7, name: 'a.pdf', size: 6, key, tier: 'slow', folder: 12 });
  assert.deepEqual(JSON.parse(h.requests[1][1].body), { name: 'a.pdf', size_bytes: 6, upload_key: key, tier: 'slow', folder_id: 12 });
  assert.equal(await h.send({ type: 'cloud-reserve', account: 7, name: 'a.pdf', size: 6, key, tier: 'cold' }), null);
  assert.equal(await h.send({ type: 'cloud-reserve', account: 7, name: 'a.pdf', size: 6, key, folder: '12/../1' }), null);
});

test('a chunk is decoded and sent as bytes to the offset, and a refusal returns only status and code', async () => {
  const h = harness({ ok: true, status: 200, json: async () => ({ ...ROW, uploaded_bytes: 6, complete: true }) });
  const reply = await h.send({ type: 'cloud-chunk', account: 7, file: 41, offset: 3, data: Buffer.from('xyz').toString('base64') });
  assert.deepEqual(plain(reply), { status: 200, file: { id: 41, size: 6, uploaded: 6, complete: true } });
  const [[path, options]] = h.requests;
  assert.equal(path, '/cloud-space-api/files/41/chunks?offset=3');
  assert.equal(options.method, 'PUT');
  assert.equal(options.headers['Content-Type'], 'application/octet-stream');
  assert.equal(Buffer.from(options.body).toString(), 'xyz');
  const refused = harness({ ok: false, status: 413, json: async () => ({ code: 'QUOTA_EXCEEDED', error: 'details', used: 5 }) });
  assert.deepEqual(plain(await refused.send({ type: 'cloud-chunk', account: 7, file: 41, offset: 3, data: 'AAAA' })), { status: 413, code: 'QUOTA_EXCEEDED' });
  const odd = harness({ ok: false, status: 400, json: async () => ({ code: '<b>x</b>' }) });
  assert.deepEqual(plain(await odd.send({ type: 'cloud-chunk', account: 7, file: 41, offset: 3, data: 'AAAA' })), { status: 400, code: null });
});

test('a new folder posts its name, storage and parent, and only its id comes back', async () => {
  const h = harness({ ok: true, status: 201, json: async () => ({ id: 70, name: 'Fotky', parent_id: 5, tier: 'slow', secret: 'x' }) });
  assert.deepEqual(plain(await h.send({ type: 'cloud-folder', account: 7, name: 'Fotky', tier: 'slow', parent: 5 })), { status: 201, folder: { id: 70 } });
  const [[path, options]] = h.requests;
  assert.equal(path, '/cloud-space-api/folders');
  assert.deepEqual(JSON.parse(options.body), { name: 'Fotky', tier: 'slow', parent_id: 5 });
  assert.equal(options.headers['X-Expected-Account-Id'], '7');
  for (const bad of [{ name: 'a/b', tier: 'fast' }, { name: '', tier: 'fast' }, { name: 'x', tier: 'cold' }, { name: 'x', tier: 'fast', parent: -1 }]) {
    assert.equal(await h.send({ type: 'cloud-folder', account: 7, ...bad }), null);
  }
});

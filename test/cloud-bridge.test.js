import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../cloud-bridge.js', import.meta.url), 'utf8');
const worker = { id: 'test', url: 'chrome-extension://test/background.js' };
function harness(fileResponse) {
  let listener;
  const requests = [], downloads = [];
  const win = {}; win.top = win;
  const chrome = { runtime: { id: 'test', getURL: path => 'chrome-extension://test/' + path,
    onMessage: { addListener: fn => { listener = fn; } } } };
  vm.runInNewContext(source, { window: win, location: { origin: 'https://techtools.cz' }, chrome, AbortSignal,
    document: { createElement: () => ({ click() { downloads.push(this.href); } }) },
    fetch: async (path, options) => {
      requests.push([path, options]);
      if (fileResponse && path.startsWith('/cloud-space-api/files')) return fileResponse;
      return { status: 200, ok: true, json: async () => path.endsWith('/me')
        ? { id: 7, username: 'sample', display_name: 'Sample User', email: 'private', admin: true }
        : { files: [{ id: 9, name: 'sample', size_bytes: 1, uploaded_bytes: 1, complete: true, created_at: '2026-11-30T09:12:00Z',
          storage_key: 'private', mime_type: 'text/plain' }], next_before: 9, storage_available: true } };
    } });
  function read(input, sender = worker) {
    return new Promise(resolve => {
      if (!listener({ type: 'cloud-read', ...input }, sender, resolve)) resolve(null);
    });
  }
  return { read, requests, downloads };
}
test('the Cloud bridge accepts the extension worker only, in its own top frame', async () => {
  const h = harness();
  for (const sender of [ { id: 'other', url: worker.url }, { id: 'test', url: 'https://techtools.cz/' },
    { ...worker, tab: { id: 17 } }, { id: 'test', url: 'chrome-extension://test/options.html' } ]) {
    assert.equal(await h.read({ view: 'account' }, sender), null);
  }
  assert.equal(h.requests.length, 0);
});
test('the popup gets only display identity and current-owner file fields', async () => {
  const h = harness();
  assert.deepEqual(JSON.parse(JSON.stringify(await h.read({ view: 'account' }))), { status: 200, account: { id: 7, name: 'Sample User' } });
  const list = await h.read({ view: 'files', account: 7, before: 11 });
  assert.deepEqual(JSON.parse(JSON.stringify(list.files[0])), { id: 9, name: 'sample', size: 1, uploaded: 1, complete: true, created: '2026-11-30T09:12:00Z' });
  assert.equal(h.requests[1][0], '/cloud-space-api/files?before=11');
  assert.equal(h.requests[1][1].headers['X-Expected-Account-Id'], '7');
  assert.equal(h.requests[1][1].credentials, 'same-origin');
  assert.equal(h.requests[1][1].cache, 'no-store');
});
test('only the file permission response can report that Premium is required', async () => {
  const read = async response => JSON.parse(JSON.stringify(await harness(response).read({ view: 'files', account: 7 })));
  const denied = (status, code) => ({ ok: false, status, json: async () => ({ code, error: 'private details' }) });
  assert.deepEqual(await read(denied(403, 'PREMIUM_REQUIRED')), { status: 403, code: 'PREMIUM_REQUIRED' });
  assert.deepEqual(await read(denied(403, 'FORBIDDEN')), { status: 403 });
  assert.deepEqual(await read({ ok: false, status: 403, json: async () => { throw Error('not JSON'); } }), { status: 403 });
  for (const status of [401, 409, 503]) assert.deepEqual(await read(denied(status, 'PREMIUM_REQUIRED')), { status });
});
test('Share publishes a one-year link for the expected account and returns only the public URL and expiry', async () => {
  const url = 'https://techtools.cz/tools/paste-share/view.html?p=unit123', expires = '2027-11-29T21:00:00Z';
  const response = fields => ({ ok: true, status: 201, json: async () => fields });
  const h = harness(response({ url, expires_at: expires, owner_token: 'private' }));
  const result = await h.read({ view: 'share', file: 9, account: 7 });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { status: 201, url, expires });
  const [[path, options]] = h.requests;
  assert.equal(path, '/cloud-space-api/files/9/share');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers['X-Expected-Account-Id'], '7');
  assert.equal(options.credentials, 'same-origin');
  assert.equal((await harness(response({ url: 'https://example.test/', expires_at: expires }))
    .read({ view: 'share', file: 9, account: 7 })).status, 502);
  assert.equal(await h.read({ view: 'share', file: -1, account: 7 }), null);
  assert.equal(await h.read({ view: 'share', file: 9 }), null);
});

test('no input can supply a URL or a malformed account, file or cursor', async () => {
  const h = harness();
  for (const input of [ { view: 'delete' }, { view: 'files', account: 'url' }, { view: 'files', account: 1, before: '/me' },
    { view: 'download', account: 1, file: 'https://evil.example/' } ]) assert.equal(await h.read(input), null);
  assert.equal(h.requests.length, 0);
  assert.equal(h.downloads.length, 0);
  assert.equal((await h.read({ view: 'download', account: 7, file: 9 })).status, 202);
  assert.equal(h.downloads[0], '/cloud-space-api/files/9/download?expected_account_id=7');
});

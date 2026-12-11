import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { uploadFile, toBase64, UploadError } from '../lib/cloud-upload.js';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

// A server that keeps what it received, so a test can compare the bytes.
function server({ fail = [] } = {}) {
  const stored = [];
  const calls = [];
  let size = 0, uploaded = 0;
  const call = async request => {
    calls.push(request);
    const scripted = fail.shift();
    if (scripted) return scripted;
    if (request.view === 'reserve') { size = request.size; return { status: 201, file: { id: 41, size, uploaded, complete: uploaded === size } }; }
    if (request.offset !== uploaded) return { status: 409, code: 'OFFSET_MISMATCH' };
    const bytes = Buffer.from(request.data, 'base64');
    stored.push(bytes);
    uploaded += bytes.length;
    return { status: 200, file: { id: 41, size, uploaded, complete: uploaded === size } };
  };
  return { call, calls, stored: () => Buffer.concat(stored) };
}

const blob = text => new File([text], 'a.txt');

test('a file goes up in chunks at the confirmed offsets and comes back complete', async () => {
  const s = server();
  const progress = [];
  const row = await uploadFile(blob('abcdefghij'), { account: 7, call: s.call, key: 'k'.repeat(36), chunkBytes: 4, onProgress: n => progress.push(n) });
  assert.equal(row.complete, true);
  assert.equal(s.stored().toString(), 'abcdefghij');
  assert.deepEqual(s.calls.map(c => [c.view, c.offset]), [['reserve', undefined], ['chunk', 0], ['chunk', 4], ['chunk', 8]]);
  assert.deepEqual(progress, [0, 4, 8, 10]);
  assert.ok(s.calls.every(c => c.account === 7));
});

test('an empty file is complete after the reservation', async () => {
  const s = server();
  await uploadFile(blob(''), { account: 7, call: s.call });
  assert.deepEqual(s.calls.map(c => c.view), ['reserve']);
});

test('a lost reply re-reads the same reservation and goes on, a refusal stops at once', async () => {
  const s = server({ fail: [null, { status: 503 }] });
  const key = 'same-key-0123456789';
  await uploadFile(blob('abcdef'), { account: 7, call: s.call, key, chunkBytes: 4 });
  assert.equal(s.stored().toString(), 'abcdef');
  assert.ok(s.calls.filter(c => c.view === 'reserve').every(c => c.key === key), 'one upload key for the whole file');
  const refused = server({ fail: [{ status: 413, code: 'QUOTA_EXCEEDED' }] });
  await assert.rejects(uploadFile(blob('abc'), { account: 7, call: refused.call }), e => e instanceof UploadError && e.code === 'QUOTA_EXCEEDED' && e.status === 413);
  assert.equal(refused.calls.length, 1);
  const down = server({ fail: [{ status: 503 }, { status: 503 }, { status: 503 }] });
  await assert.rejects(uploadFile(blob('abc'), { account: 7, call: down.call }), e => e.status === 503);
  assert.equal(down.calls.length, 3, 'three tries, then it gives up');
});

test('base64 survives every byte value and large buffers', () => {
  const bytes = new Uint8Array(70000).map((_, i) => i % 256);
  assert.deepEqual(Buffer.from(toBase64(bytes.buffer), 'base64'), Buffer.from(bytes));
});

test('the popup only queues files and watches progress: it never writes to techtools.cz itself', () => {
  const popup = read('popup-cloud.js');
  assert.match(popup, /chrome\.runtime\.connect\(\{ name: 'tt-cloud-upload' \}\)/);
  assert.match(popup, /await queueFiles\(list, place\)/);
  assert.ok(!/fetch\(/.test(popup));
  assert.match(read('popup.js'), /cloudPanel\.upload\(files\)/);
  assert.match(read('popup.html'), /<input id="cloudInput" type="file" multiple hidden>/);
});

test('the worker uploads queued files one by one: a finished file leaves the list with its Cloud id, a failed one stays for retry', async () => {
  const { cloudUploads } = await import('../lib/cloud-uploads.js');
  const queued = new Map([[1, { file: new File(['abc'], 'a.txt'), key: 'k1'.repeat(10) }], [2, { file: new File(['defg'], 'b.txt'), key: 'k2'.repeat(10) }]]);
  const queue = { queuedKeys: async () => [...queued.keys()], readQueued: async id => queued.get(id) ?? null, removeQueued: async id => { queued.delete(id); } };
  const seen = [];
  let released = 0, failB = true;
  const helper = () => ({ call: async () => ({ status: 503 }), release: async () => { released++; } });
  const upload = async (file, { account, key, onProgress }) => {
    seen.push([file.name, account, key]);
    onProgress(file.size);
    if (file.name === 'b.txt' && failB) { const e = new Error('x'); e.status = 413; e.code = 'QUOTA_EXCEEDED'; throw e; }
    return { id: file.name === 'a.txt' ? 90 : 91, complete: true };
  };
  const ups = cloudUploads(helper, { queue, account: async () => ({ status: 200, account: { id: 7, name: 'x' } }), upload });
  const posted = [];
  let onMessage = null;
  const port = { postMessage: m => posted.push(m), onDisconnect: { addListener() {} }, onMessage: { addListener: fn => { onMessage = fn; } } };
  ups.watch(port);
  await ups.run();
  assert.deepEqual(seen, [['a.txt', 7, 'k1'.repeat(10)], ['b.txt', 7, 'k2'.repeat(10)]]);
  let last = posted.at(-1);
  assert.deepEqual(last.items.map(i => [i.name, i.state, i.code]), [['b.txt', 'failed', 'QUOTA_EXCEEDED']]);
  assert.deepEqual(last.uploaded.map(u => [u.seq, u.file, u.name]), [[1, 90, 'a.txt']]);
  assert.equal(last.finished, 1);
  assert.deepEqual(last.batch, { files: 1, bytes: 3, done: 1, sent: 3 }, 'the failed file left the batch totals');
  assert.ok(last.items.every(i => !('file' in i) && !('key' in i)), 'no file bytes or keys go to the popup');
  assert.deepEqual([...queued.keys()], [2], 'the failed file waits in the queue for a retry');
  failB = false;
  onMessage({ view: 'retry', id: 2 });
  await new Promise(resolve => setTimeout(resolve, 10));
  last = posted.at(-1);
  assert.deepEqual(last.items, []);
  assert.deepEqual(last.uploaded.map(u => u.file), [90, 91]);
  assert.equal(queued.size, 0);
  assert.equal(released, 2);
  const out = cloudUploads(helper, { queue: { ...queue, queuedKeys: async () => [3], readQueued: async () => ({ file: new File(['z'], 'c.txt'), key: 'k3'.repeat(10) }), removeQueued: async () => {} },
    account: async () => ({ status: 401 }), upload });
  out.watch(port);
  await out.run();
  assert.deepEqual(posted.at(-1).items.map(i => [i.state, i.code]), [['failed', 'SIGNED_OUT']]);
});

test('a dropped folder is made again in Cloud, reusing folders already there, and its files go inside', async () => {
  const { cloudUploads } = await import('../lib/cloud-uploads.js');
  const entries = new Map([
    [1, { file: new File(['a'], 'a.txt'), key: 'k1'.repeat(10), tier: 'slow', folder: 5, dirs: ['Fotky', 'Leto'] }],
    [2, { file: new File(['b'], 'b.txt'), key: 'k2'.repeat(10), tier: 'slow', folder: 5, dirs: ['Fotky', 'Leto'] }],
    [3, { file: new File(['c'], 'c.txt'), key: 'k3'.repeat(10), tier: 'slow', folder: 5, dirs: ['Fotky', '..', 'a/b'] }],
  ]);
  const queue = { queuedKeys: async () => [...entries.keys()], readQueued: async id => entries.get(id), removeQueued: async id => { entries.delete(id); } };
  const calls = [];
  const helper = () => ({ call: async request => { calls.push(request); return { status: 201, folder: { id: 70 + calls.length } }; }, release: async () => {} });
  const placed = [];
  const upload = async (file, options) => { placed.push([file.name, options.tier, options.folder]); return { id: 1, complete: true }; };
  const folders = async (owner, tier) => (tier === 'slow' ? [{ id: 60, name: 'Fotky', parent_id: 5, tier: 'slow' }, { id: 61, name: 'Fotky', parent_id: null, tier: 'slow' }] : []);
  await cloudUploads(helper, { queue, account: async () => ({ status: 200, account: { id: 7 } }), upload, folders }).run();
  assert.deepEqual(calls, [{ view: 'folder', account: 7, name: 'Leto', tier: 'slow', parent: 60 }], 'Fotky existed under folder 5, Leto was made once');
  assert.deepEqual(placed, [['a.txt', 'slow', 71], ['b.txt', 'slow', 71], ['c.txt', 'slow', 60]], 'unsafe path parts are dropped');
});

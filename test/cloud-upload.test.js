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

test('the uploader page and popup drop never write anything but files to Cloud and a queue mark', () => {
  const page = read('upload.js');
  assert.match(page, /chrome\.runtime\.connect\(\{ name: 'tt-cloud-upload' \}\)/);
  assert.ok(!/fetch\(/.test(page), 'the page itself never writes to techtools.cz');
  const uploader = read('lib/uploader.js');
  assert.match(uploader, /storage\.local\.set\(\{ dropQueued: Date\.now\(\) \}\)/);
  assert.match(read('popup.js'), /uploadDropped\(event\.dataTransfer\.files\)/);
  assert.match(read('upload.html'), /<input id="upInput" type="file" multiple hidden>/);
});

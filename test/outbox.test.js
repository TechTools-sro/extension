import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeBrowser, okResponse, startedBrowser, TRACKING } from './support/fake-browser.js';
import { migrateLegacyQueue } from '../lib/outbox.js';
import { normalizeSettings } from '../lib/settings.js';

function queued(n, extra = {}) {
  return Array.from({ length: n }, (_, i) => ({
    id: `row-${i}`,
    eventId: `event-${i}`,
    type: 'pageVisit',
    timestamp: '2026-11-04T09:00:00.000Z',
    queuedAt: Date.UTC(2026, 10, 4, 9),
    data: { url: `https://q${i}.example/`, domain: `q${i}.example`, title: 'T', referrer: '', transition: 'link', navKind: 'full', redirect: false, ...extra },
  }));
}

// No window and no tab, so the seed adds no peak counters and the queue holds exactly these rows.
async function browserWithRows(n, extra, { windows = [] } = {}) {
  const b = new FakeBrowser({ granted: TRACKING });
  b.windows = windows;
  b.local.data.userId = 'user_existing_id_12345';
  b.local.data.outbox = queued(n, extra);
  await b.boot();
  return b;
}

const pendingCount = (b) => b.storedRows().length;

test('envelope: schemaVersion 2, the id, client info and at most contract fields', async () => {
  const b = await browserWithRows(1);
  const result = await b.sync();
  assert.equal(result.ok, true);
  const [request] = b.requests.filter((r) => r.url.endsWith('/sync'));
  assert.equal(request.url, 'https://techtools.cz/magic-extension-api/sync');
  assert.equal(request.init.method, 'POST');
  assert.equal(request.init.credentials, 'omit');
  assert.equal(request.init.redirect, 'error');
  assert.deepEqual(Object.keys(request.body).sort(), ['analytics', 'client', 'schemaVersion', 'userId']);
  assert.equal(request.body.schemaVersion, 2);
  assert.equal(request.body.userId, 'user_existing_id_12345');
  const { client } = request.body;
  assert.deepEqual(Object.keys(client).sort(), ['app', 'appVersion', 'arch', 'kind', 'os', 'remote', 'timeZone', 'version']);
  assert.equal(client.kind, 'chrome');
  assert.equal(client.version, '2.0.0');
  assert.equal(client.os, 'linux');
  assert.equal(client.arch, 'x86-64');
  assert.equal(client.remote, null);
  assert.equal(typeof client.timeZone, 'string');
  const row = request.body.analytics[0];
  assert.deepEqual(Object.keys(row).sort(), ['data', 'eventId', 'timestamp', 'type']);
  assert.equal(row.eventId, 'event-0');
});

test('ack: received, duplicate and rejected rows all leave the queue', async () => {
  const b = await browserWithRows(5);
  b.server = (request) => okResponse({
    success: true,
    received: 2,
    duplicates: 1,
    rejected: [
      { index: 3, eventId: request.body.analytics[3].eventId, reason: 'unsupported_url' },
      { index: 4, eventId: request.body.analytics[4].eventId, reason: 'unknown_type' },
    ],
    truncated: false,
  });
  const result = await b.sync();
  assert.equal(result.ok, true);
  assert.equal(result.received, 2);
  assert.equal(result.duplicates, 1);
  assert.equal(result.rejected, 2);
  assert.equal(pendingCount(b), 0);
  const status = await b.message({ action: 'status' });
  assert.equal(status.pending, 0);
  assert.equal(status.lastSync.rejected, 2);
});

test('ack: a row recorded while the request is in flight stays queued', async () => {
  const b = await browserWithRows(2, {}, { windows: [{ id: 1, type: 'normal', focused: true }] });
  const tab = b.addTab({ url: 'https://in-flight.example/', title: 'Flight', active: true });
  await b.fire('runtime.onStartup');
  let release;
  b.server = (request) => new Promise((resolve) => {
    release = () => resolve(okResponse({ success: true, received: request.body.analytics.length, duplicates: 0, rejected: [], truncated: false }));
  });
  const pending = b.message({ action: 'syncNow' });
  await b.settle();
  b.time += 3000;
  await b.activate(b.addTab({ url: 'https://next.example/', title: 'Next' }).id);
  const inFlightRow = b.storedRows('timeSpent').find((row) => row.data.domain === 'in-flight.example');
  assert.ok(inFlightRow, 'a new row is appended during the request');
  release();
  b.server = () => okResponse({ success: true, received: 99, duplicates: 0, rejected: [], truncated: false });
  await pending;
  assert.ok(b.storedRows('timeSpent').some((row) => row.id === inFlightRow.id) || b.sentRows('timeSpent').some((row) => row.eventId === inFlightRow.eventId), 'the row was kept or sent in a later batch, never wiped');
  assert.equal(b.tab(tab.id).url, 'https://in-flight.example/');
});

test('5xx keeps every row, with the same eventId on the retry', async () => {
  const b = await browserWithRows(3);
  b.server = () => new Response('Bad gateway', { status: 502 });
  const failed = await b.sync();
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'http_502');
  assert.equal(failed.pending, 3);
  assert.equal(pendingCount(b), 3);
  const first = b.syncBodies()[0].analytics.map((row) => row.eventId);

  b.server = (request) => b.defaultServer(request);
  const ok = await b.sync();
  assert.equal(ok.ok, true);
  assert.equal(pendingCount(b), 0);
  assert.deepEqual(b.syncBodies()[1].analytics.map((row) => row.eventId), first);
});

test('408, 429 and 500 are retried, a transport failure too', async () => {
  for (const status of [408, 429, 500, 503]) {
    const b = await browserWithRows(2);
    b.server = () => new Response('', { status });
    const result = await b.sync();
    assert.equal(result.ok, false, String(status));
    assert.equal(pendingCount(b), 2, String(status));
  }
  const b = await browserWithRows(2);
  b.server = () => { throw new TypeError('Failed to fetch'); };
  const result = await b.sync();
  assert.equal(result.error, 'network');
  assert.equal(pendingCount(b), 2);
});

test('a failure backs off: the alarm skips, Sync now does not', async () => {
  const b = await browserWithRows(1);
  b.server = () => new Response('', { status: 503 });
  await b.sync();
  assert.equal(b.syncBodies().length, 1);
  await b.fire('alarms.onAlarm', { name: 'mx-flush' });
  await b.settle();
  assert.equal(b.syncBodies().length, 1, 'inside the backoff the alarm does not call');
  await b.sync();
  assert.equal(b.syncBodies().length, 2, 'Sync now is explicit');
  b.time += 60 * 1000 + 1;
  await b.fire('alarms.onAlarm', { name: 'mx-flush' });
  await b.settle();
  assert.equal(b.syncBodies().length, 2, 'the second failure doubled the wait');
  b.time += 60 * 1000;
  await b.fire('alarms.onAlarm', { name: 'mx-flush' });
  await b.settle();
  assert.equal(b.syncBodies().length, 3);
});

test('Retry-After is respected', async () => {
  const b = await browserWithRows(1);
  b.server = () => new Response('', { status: 429, headers: { 'Retry-After': '1800' } });
  await b.sync();
  b.time += 10 * 60 * 1000;
  await b.fire('alarms.onAlarm', { name: 'mx-flush' });
  await b.settle();
  assert.equal(b.syncBodies().length, 1);
  b.time += 21 * 60 * 1000;
  await b.fire('alarms.onAlarm', { name: 'mx-flush' });
  await b.settle();
  assert.equal(b.syncBodies().length, 2);
});

test('4xx envelope: 422 drops the batch instead of jamming, and says so', async () => {
  const b = await browserWithRows(3);
  b.server = () => okResponse({ code: 'INVALID_USER_ID' }, 422);
  const result = await b.sync();
  assert.equal(result.ok, false);
  assert.equal(result.error, 'http_422');
  assert.equal(result.code, 'INVALID_USER_ID');
  assert.equal(result.dropped, 3);
  assert.equal(pendingCount(b), 0);
  const status = await b.message({ action: 'status' });
  assert.equal(status.lastSync.ok, false);
  assert.equal(status.lastSync.dropped, 3);
  assert.equal(status.lastSync.code, 'INVALID_USER_ID');
});

test('4xx envelope: 400 drops one batch per attempt, the rest stay for the next one', async () => {
  const b = await browserWithRows(250);
  b.server = () => new Response('', { status: 400 });
  const result = await b.sync();
  assert.equal(result.dropped, 200);
  assert.equal(pendingCount(b), 50);
  assert.equal(b.syncBodies().length, 1);
});

test('a 200 that is not the API answer keeps the rows: captive portal, HTML, or success not true', async () => {
  for (const response of [() => new Response('<html>Sign in to Wi-Fi</html>', { status: 200 }), () => okResponse({ success: false }), () => okResponse({ error: 'x' })]) {
    const b = await browserWithRows(2);
    b.server = response;
    const result = await b.sync();
    assert.equal(result.ok, false);
    assert.equal(result.error, 'bad_response');
    assert.equal(pendingCount(b), 2);
  }
});

test('truncated: only the answered rows leave the queue', async () => {
  const b = await browserWithRows(10);
  b.server = () => okResponse({ success: true, received: 3, duplicates: 1, rejected: [{ index: 0, eventId: 'x', reason: 'unsupported_url' }], truncated: true });
  const result = await b.sync();
  assert.equal(result.sent, 5);
  assert.equal(pendingCount(b), 5);
  assert.deepEqual(b.storedRows().map((r) => r.id), ['row-5', 'row-6', 'row-7', 'row-8', 'row-9']);
});

test('truncated with nothing answered is a failure and not a spin', async () => {
  const b = await browserWithRows(2);
  b.server = () => okResponse({ success: true, received: 0, duplicates: 0, rejected: [], truncated: true });
  const result = await b.sync();
  assert.equal(result.ok, false);
  assert.equal(b.syncBodies().length, 1);
  assert.equal(pendingCount(b), 2);
});

test('batches hold at most 200 rows and the flush drains them all', async () => {
  const b = await browserWithRows(450);
  const result = await b.sync();
  assert.equal(result.ok, true);
  assert.equal(result.sent, 450);
  assert.deepEqual(b.syncBodies().map((body) => body.analytics.length), [200, 200, 50]);
  assert.equal(pendingCount(b), 0);
});

test('batches also respect the byte limit', async () => {
  const b = await browserWithRows(200, { title: 'x'.repeat(500), url: `https://big.example/${'p'.repeat(1900)}`, domain: 'big.example' });
  await b.sync();
  const sizes = b.requests.filter((r) => r.url.endsWith('/sync')).map((r) => r.init.body.length);
  assert.ok(sizes.length > 1);
  assert.ok(sizes.every((size) => size < 300 * 1024), sizes.join(','));
  assert.equal(pendingCount(b), 0);
});

test('the queue is capped by count and by age, oldest first', async () => {
  const b = new FakeBrowser({ granted: TRACKING });
  b.local.data.userId = 'user_existing_id_12345';
  const rows = queued(2005);
  rows[2004].queuedAt = b.time - 40 * 24 * 3600 * 1000;
  b.local.data.outbox = rows;
  await b.boot();
  const tab = b.addTab({ url: 'https://new.example/', title: 'New', active: true });
  await b.commit(tab.id, 'https://new.example/', { title: 'New' });
  const stored = b.storedRows();
  assert.ok(stored.length <= 2000);
  assert.equal(stored.at(-1).data.domain, 'new.example');
  assert.ok(!stored.some((row) => row.id === 'row-2004'), 'the over-age row is gone');
  assert.ok(!stored.some((row) => row.id === 'row-0'), 'the oldest row made room');
});

test('concurrent flushes share one request', async () => {
  const b = await browserWithRows(3);
  let calls = 0;
  let release;
  b.server = () => {
    calls += 1;
    return new Promise((resolve) => { release = () => resolve(okResponse({ success: true, received: 3, duplicates: 0, rejected: [], truncated: false })); });
  };
  const first = b.message({ action: 'syncNow' });
  const second = b.message({ action: 'syncNow' });
  await b.settle();
  release();
  await Promise.all([first, second]);
  assert.equal(calls, 1);
});

test('a hanging request times out and the rows stay', async () => {
  const b = await browserWithRows(2);
  b.server = (request) => new Promise((resolve, reject) => {
    request.init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  });
  const pending = b.message({ action: 'syncNow' });
  await b.settle();
  await b.advance(15100);
  const result = await pending;
  assert.equal(result.error, 'network');
  assert.equal(pendingCount(b), 2);
});

test('the sync alarm flushes on its own and removes what was answered', async () => {
  const b = await startedBrowser();
  const tab = await b.openTab({ url: 'about:blank', active: true });
  await b.commit(tab.id, 'https://auto.example/', { title: 'Auto' });
  await b.advance(5 * 60 * 1000 + 1000);
  assert.ok(b.syncBodies().length >= 1);
  assert.ok(b.sentRows('pageVisit').some((row) => row.data.domain === 'auto.example'));
  assert.ok(!b.storedRows('pageVisit').some((row) => row.data.domain === 'auto.example'));
});

test('Sync now closes the running time so the numbers include it, and reopens', async () => {
  const b = await startedBrowser();
  const tab = await b.openTab({ url: 'about:blank', active: true });
  await b.commit(tab.id, 'https://now.example/', { title: 'Now' });
  await b.advance(25000);
  const result = await b.sync();
  assert.equal(result.ok, true);
  assert.equal(b.sentRows('timeSpent').find((row) => row.data.domain === 'now.example').data.duration, 25);
  assert.equal(b.session.data.liveState.segment.url, 'https://now.example/');
});

test('a pending snapshot is replaced by the newer one, never duplicated', async () => {
  const b = await startedBrowser();
  b.server = () => new Response('', { status: 503 });
  await b.openTab({ url: 'https://a.example/' });
  await b.sync();
  await b.openTab({ url: 'https://b.example/' });
  await b.sync();
  const snapshots = b.storedRows('dailyStats');
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].data.tabsOpened, 2);
  assert.equal(snapshots[0].eventId, undefined, 'absolute rows need no eventId');
});

test('revoked: the server refuses a closed account\'s id, so tracking stops and the queue is dropped', async () => {
  const b = await startedBrowser();
  const tab = await b.openTab({ url: 'about:blank', active: true });
  await b.commit(tab.id, 'https://before.example/', { title: 'Before' });
  await b.setAudible(tab.id, true);
  await b.advance(10000);
  b.server = (request) => (request.url.endsWith('/sync') ? okResponse({ success: true, received: 0, revoked: true }) : b.defaultServer(request));
  const result = await b.sync();
  assert.equal(result.ok, false);
  assert.equal(result.error, 'revoked');
  assert.equal(b.local.data.idRevoked, true);
  assert.deepEqual(b.storedRows(), [], 'the queue is dropped');
  assert.equal(b.session.data.liveState.segment, null);
  assert.deepEqual(b.session.data.liveState.audible, {});
  assert.deepEqual(b.local.data.stats, {}, 'the day totals of the closed account are gone');
  assert.equal(b.badgeText, '!');

  const calls = b.requests.length;
  const after = await b.openTab({ url: 'about:blank', active: true });
  await b.commit(after.id, 'https://after.example/', { title: 'After' });
  await b.advance(20 * 60000);
  assert.deepEqual(b.storedRows(), [], 'nothing is recorded any more');
  assert.equal(b.requests.length, calls, 'nothing is sent any more');
  assert.deepEqual(await b.sync().then((r) => r.error), 'revoked');
  const status = await b.message({ action: 'status' });
  assert.equal(status.revoked, true);
  assert.deepEqual(await b.message({ action: 'summary', range: 'today' }), { ok: false, error: 'revoked' });
  assert.deepEqual(await b.message({ action: 'getUserId' }, await b.openedPageSender()), { ok: false }, 'the id is no longer offered to the board');
  await b.restartWorker();
  assert.equal((await b.message({ action: 'status' })).revoked, true, 'it survives a worker restart');
  assert.equal(b.session.data.liveState.segment, null);
});

test('revoked: a new id starts tracking again on the current tab', async () => {
  const b = await startedBrowser();
  const old = b.local.data.userId;
  const tab = await b.openTab({ url: 'about:blank', active: true });
  await b.commit(tab.id, 'https://page.example/', { title: 'Page' });
  b.server = (request) => (request.url.endsWith('/sync') ? okResponse({ success: true, received: 0, revoked: true }) : b.defaultServer(request));
  await b.sync();
  b.server = (request) => b.defaultServer(request);
  const reply = await b.message({ action: 'rotateId' });
  assert.equal(reply.ok, true);
  assert.notEqual(b.local.data.userId, old);
  assert.equal(b.local.data.idRevoked, false);
  assert.equal(b.session.data.liveState.segment.url, 'https://page.example/');
  assert.equal(b.badgeText, '');
  await b.advance(6000);
  const result = await b.sync();
  assert.equal(result.ok, true);
  assert.equal(b.syncBodies().at(-1).userId, b.local.data.userId);
});

test('an id refused with 200 and invalid_user_id rows is reported as such, and the rows leave', async () => {
  const b = await browserWithRows(2);
  b.server = (request) => okResponse({ success: true, received: 0, duplicates: 0, rejected: request.body.analytics.map((row, index) => ({ index, eventId: row.eventId, reason: 'invalid_user_id' })), truncated: false });
  const result = await b.sync();
  assert.equal(result.code, 'invalid_user_id');
  assert.equal(result.rejected, 2);
  assert.equal(pendingCount(b), 0);
  assert.equal((await b.message({ action: 'status' })).lastSync.code, 'invalid_user_id');
});

test('migrateLegacyQueue rebuilds rows, drops non-web and tab events, strips URLs', () => {
  let n = 0;
  const makeId = () => { n += 1; return `id-${n}`; };
  const rows = migrateLegacyQueue([
    { endpoint: '/visit', timestamp: '2026-05-01T10:00:00.000Z', data: { url: 'https://a.example/x?token=1#f', domain: 'a.example', title: 'A', referrer: '' } },
    { endpoint: '/time', timestamp: '2026-05-01T10:01:00.000Z', data: { url: 'https://b.example/y', domain: 'b.example', title: 'b.example/y?z=1', duration: 42 } },
    { endpoint: '/event', timestamp: '2026-05-01T10:02:00.000Z', data: { url: 'https://c.example/', event: 'tabActivated' } },
    { endpoint: '/visit', timestamp: '2026-05-01T10:03:00.000Z', data: { url: 'file:///home/me/tax.pdf', domain: '', title: 'tax' } },
    { endpoint: '/visit', timestamp: '2026-05-01T10:04:00.000Z', data: { url: 'chrome://settings', domain: 'settings', title: 'Settings' } },
    { endpoint: '/visit', timestamp: '2026-05-01T10:05:00.000Z', data: { url: 'http://192.168.1.1/admin', domain: '192.168.1.1', title: 'Router' } },
    { garbage: true },
    null,
  ], normalizeSettings({}), makeId);
  assert.deepEqual(rows.map((row) => [row.type, row.data.url]), [['pageVisit', 'https://a.example/x'], ['timeSpent', 'https://b.example/y']]);
  assert.equal(rows[1].data.duration, 42);
  assert.equal(rows[1].data.title, '');
  assert.ok(rows.every((row) => row.eventId && row.id));
  assert.deepEqual(migrateLegacyQueue(undefined, normalizeSettings({}), makeId), []);
});

test('a clock moved far forward does not throw the queue away, and a backoff set under a wrong clock ends', async () => {
  const b = await browserWithRows(3);
  b.time += 40 * 24 * 60 * 60 * 1000;
  await b.openTab({ url: 'https://later.example/' });
  const result = await b.sync();
  assert.equal(result.ok, true);
  assert.equal(b.sentRows('pageVisit').filter((row) => row.data.domain.startsWith('q')).length, 3);

  const stuck = await browserWithRows(2);
  stuck.local.data.syncInfo = { nextAttemptAt: stuck.time + 365 * 24 * 60 * 60 * 1000 };
  await stuck.restartWorker();
  await stuck.fire('alarms.onAlarm', { name: 'mx-flush' });
  await stuck.settle();
  assert.equal(stuck.sentRows('pageVisit').length, 2, 'the automatic flush runs again');

  const waiting = await browserWithRows(2);
  waiting.local.data.syncInfo = { nextAttemptAt: waiting.time + 30 * 60 * 1000 };
  await waiting.restartWorker();
  await waiting.fire('alarms.onAlarm', { name: 'mx-flush' });
  await waiting.settle();
  assert.equal(waiting.sentRows('pageVisit').length, 0, 'a real backoff still holds');
});

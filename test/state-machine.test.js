import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeBrowser, startedBrowser, WINDOW_NONE } from './support/fake-browser.js';

const MIN = 60000;
const HOUR = 60 * MIN;

async function browserOn(url = 'https://docs.example.com/guide', title = 'Guide') {
  const b = await startedBrowser();
  const tab = await b.openTab({ url: 'about:blank', active: true });
  await b.commit(tab.id, url, { title });
  return { b, tab };
}

function timeRows(b, domain) {
  return b.everRows('timeSpent').filter((row) => row.data.domain === domain);
}

function totalSeconds(rows) {
  return rows.reduce((sum, row) => sum + row.data.duration, 0);
}

test('a worker restart mid-dwell keeps the segment and credits the whole dwell', async () => {
  const { b, tab } = await browserOn();
  const started = b.time;
  await b.advance(30000);
  const live = b.session.data.liveState;
  assert.equal(live.segment.url, 'https://docs.example.com/guide');
  assert.equal(live.segment.start, started);

  b.killWorker();
  await b.advance(4.5 * MIN);
  assert.equal(b.session.data.liveState.segment.start, started, 'the alarm woke a new worker on the same segment');

  const other = b.addTab({ url: 'https://other.example/', active: false });
  await b.activate(other.id);
  assert.equal(b.tab(tab.id).active, false);
  const rows = timeRows(b, 'docs.example.com');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].data.duration, 300);
});

test('repeated worker deaths do not lose or double a long read', async () => {
  const { b } = await browserOn();
  for (let i = 0; i < 8; i += 1) {
    await b.advance(40000);
    b.killWorker();
    await b.advance(20000);
  }
  const other = b.addTab({ url: 'https://other.example/' });
  await b.activate(other.id);
  assert.equal(totalSeconds(timeRows(b, 'docs.example.com')), 480);
});

test('a long dwell rolls into rows without losing time', async () => {
  const { b } = await browserOn();
  await b.advance(25 * MIN);
  const other = b.addTab({ url: 'https://other.example/' });
  await b.activate(other.id);
  const rows = timeRows(b, 'docs.example.com');
  assert.ok(rows.length >= 2, 'long dwell is split');
  assert.ok(rows.every((row) => row.data.duration <= 660));
  assert.equal(totalSeconds(rows), 25 * 60);
  assert.equal(b.everRows('pageVisit').filter((row) => row.data.domain === 'docs.example.com').length, 1, 'a roll is not a new visit');
});

test('sleep caps the segment at lastTick and the sleep is not credited', async () => {
  const { b } = await browserOn();
  const started = b.time;
  await b.advance(90000);
  b.sleep(3 * HOUR);
  await b.advance(1);
  const rows = timeRows(b, 'docs.example.com');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].data.duration, 60, 'closed at the last heartbeat');
  assert.equal(rows[0].timestamp, new Date(started + 60000).toISOString());

  const wake = b.time;
  assert.equal(b.session.data.liveState.segment.start, wake, 'a new segment starts at wake');
  await b.advance(30000);
  await b.activate(b.addTab({ url: 'https://other.example/' }).id);
  assert.equal(totalSeconds(timeRows(b, 'docs.example.com')), 90);
});

test('sleep with a dead worker is capped by the first event after wake', async () => {
  const { b } = await browserOn();
  await b.advance(70000);
  b.killWorker();
  b.sleep(HOUR);
  const other = b.addTab({ url: 'https://other.example/' });
  await b.activate(other.id);
  const rows = timeRows(b, 'docs.example.com');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].data.duration, 60);
});

test('a gap under the limit is credited, so an alarm that slips does not cut a read', async () => {
  const { b } = await browserOn();
  for (const alarm of b.alarms.values()) alarm.due = b.time + 110000;
  await b.advance(100000);
  await b.activate(b.addTab({ url: 'https://other.example/' }).id);
  assert.equal(totalSeconds(timeRows(b, 'docs.example.com')), 100);
});

test('crash recovery turns the mirrored segment into a row that ends at lastTick', async () => {
  const { b, tab } = await browserOn();
  const started = b.time;
  await b.advance(150000);
  assert.ok(b.local.data.segmentMirror.segment, 'the open segment is mirrored to local storage');
  const lastTick = b.local.data.segmentMirror.lastTick;
  assert.equal(lastTick, started + 120000);

  b.time += HOUR;
  await b.restartBrowser();
  const rows = timeRows(b, 'docs.example.com');
  assert.equal(rows[0].data.duration, 120);
  assert.equal(rows[0].timestamp, new Date(lastTick).toISOString());
  assert.equal(rows[0].data.url, 'https://docs.example.com/guide');
  const mirror = b.local.data.segmentMirror;
  assert.equal(mirror.segment.start, b.time, 'the mirror now holds only the new segment');
  assert.equal(b.session.data.liveState.segment.tabId, tab.id, 'the restored tab is tracked again');
});

test('recovery runs once: restarting again does not produce the row a second time', async () => {
  const { b } = await browserOn();
  await b.advance(120000);
  b.windows[0].focused = false;
  await b.restartBrowser();
  const once = timeRows(b, 'docs.example.com').length;
  await b.restartBrowser();
  await b.restartWorker();
  assert.equal(timeRows(b, 'docs.example.com').length, once);
  assert.equal(once, 1);
});

test('seed: the tab open at browser start is tracked without a tab switch', async () => {
  const b = await startedBrowser();
  b.addTab({ url: 'https://restored.example/page', title: 'Restored', active: true });
  await b.restartBrowser();
  await b.advance(2000);
  assert.equal(b.everRows('pageVisit').length, 1);
  assert.equal(b.everRows('pageVisit')[0].data.url, 'https://restored.example/page');
  await b.advance(40000);
  await b.activate(b.addTab({ url: 'https://other.example/' }).id);
  assert.equal(totalSeconds(timeRows(b, 'restored.example')), 42);
});

test('seed on worker boot picks up focus and idle state, not a blank state', async () => {
  const b = await startedBrowser();
  b.addTab({ url: 'https://open.example/', active: true });
  b.idleState = 'locked';
  await b.restartBrowser();
  assert.equal(b.session.data.liveState.idleState, 'locked');
  assert.equal(b.session.data.liveState.segment, null, 'locked means no time');
  await b.setIdle('active');
  assert.equal(b.session.data.liveState.segment.url, 'https://open.example/');
});

test('alarms are not re-created on a worker restart, so their schedule does not slip', async () => {
  const b = await startedBrowser();
  assert.equal(b.alarmCreates.length, 2);
  const due = b.alarms.get('mx-flush').due;
  await b.advance(30000);
  await b.restartWorker();
  await b.restartWorker();
  await b.fire('runtime.onStartup');
  assert.equal(b.alarmCreates.length, 2);
  assert.equal(b.alarms.get('mx-flush').due, due);
});

test('a missing alarm is created again at boot', async () => {
  const b = await startedBrowser();
  b.alarms.delete('mx-heartbeat');
  await b.restartWorker();
  assert.ok(b.alarms.has('mx-heartbeat'));
  assert.equal(b.alarms.get('mx-heartbeat').periodMs, 60000);
  assert.equal(b.alarms.get('mx-flush').periodMs, 300000);
});

test('multi-window: alt-tab credits the old window and starts the new window on its own URL', async () => {
  const b = await startedBrowser();
  b.windows.push({ id: 2, type: 'normal', focused: false });
  const a = await b.openTab({ url: 'about:blank', active: true, windowId: 1 });
  await b.commit(a.id, 'https://a.example/docs', { title: 'A docs' });
  const inB = b.addTab({ url: 'https://b.example/page', title: 'B page', active: true, windowId: 2 });
  await b.advance(20000);
  await b.focus(2);
  assert.equal(b.session.data.liveState.segment.url, 'https://b.example/page');
  await b.advance(15000);
  await b.focus(1);
  const rows = b.everRows('timeSpent');
  assert.deepEqual(rows.map((r) => [r.data.url, r.data.duration]), [['https://a.example/docs', 20], ['https://b.example/page', 15]]);
  assert.equal(rows[1].data.title, 'B page');
  assert.equal(b.tab(inB.id).windowId, 2);
});

test('multi-window: the NONE a Linux window manager sends between windows loses no time', async () => {
  const b = await startedBrowser();
  b.windows.push({ id: 2, type: 'normal', focused: false });
  const a = await b.openTab({ url: 'about:blank', active: true, windowId: 1 });
  await b.commit(a.id, 'https://a.example/docs', { title: 'A' });
  b.addTab({ url: 'https://b.example/page', title: 'B', active: true, windowId: 2 });
  await b.advance(10000);
  await b.focus(WINDOW_NONE);
  await b.focus(2);
  await b.advance(5000);
  await b.focus(1);
  assert.deepEqual(b.everRows('timeSpent').map((r) => [r.data.domain, r.data.duration]), [['a.example', 10], ['b.example', 5]]);
});

test('multi-window: a tab event in the unfocused window does not move the timer', async () => {
  const b = await startedBrowser();
  b.windows.push({ id: 2, type: 'normal', focused: false });
  const a = await b.openTab({ url: 'about:blank', active: true, windowId: 1 });
  await b.commit(a.id, 'https://a.example/docs', { title: 'A' });
  const first = b.addTab({ url: 'https://b.example/one', active: true, windowId: 2 });
  const second = b.addTab({ url: 'https://b.example/two', active: false, windowId: 2 });
  await b.advance(10000);
  await b.closeTab(first.id, second.id);
  await b.advance(10000);
  assert.equal(b.session.data.liveState.segment.url, 'https://a.example/docs');
  assert.deepEqual(b.everRows('timeSpent'), []);
  await b.activate(b.addTab({ url: 'https://c.example/', windowId: 1 }).id);
  assert.deepEqual(b.everRows('timeSpent').map((r) => [r.data.domain, r.data.duration]), [['a.example', 20]]);
});

test('race: fast switching credits each page once and never the wrong one', async () => {
  const { b, tab } = await browserOn('https://a.example/', 'A');
  const tabB = b.addTab({ url: 'https://b.example/', title: 'B' });
  const tabC = b.addTab({ url: 'https://c.example/', title: 'C' });
  await b.advance(10000);
  const activate = (id) => {
    b.tabs.filter((t) => t.windowId === 1).forEach((t) => { t.active = t.id === id; });
    b.events['tabs.onActivated'].fire({ tabId: id, windowId: 1 });
  };
  activate(tabB.id);
  b.time += 100;
  activate(tabC.id);
  b.time += 100;
  await b.settle();
  const rows = b.everRows('timeSpent');
  assert.deepEqual(rows.map((r) => [r.data.domain, r.data.duration]), [['a.example', 10]]);
  assert.equal(b.session.data.liveState.segment.tabId, tabC.id);
  assert.notEqual(tab.id, tabC.id);
});

test('race: a handler never waits for the network, even with a hanging server', async () => {
  const { b } = await browserOn('https://a.example/', 'A');
  await b.advance(5000);
  let release;
  b.server = () => new Promise((resolve) => { release = resolve; });
  const flush = b.sync();
  await b.settle();
  const other = b.addTab({ url: 'https://b.example/', title: 'B' });
  await b.activate(other.id);
  assert.equal(b.session.data.liveState.segment.url, 'https://b.example/', 'state moved while the request hung');
  b.server = (request) => b.defaultServer(request);
  release(new Response(JSON.stringify({ success: true, received: 2, duplicates: 0, rejected: [], truncated: false }), { status: 200 }));
  await flush;
});

test('the predicate: no time while the window has no focus', async () => {
  const { b } = await browserOn();
  await b.advance(10000);
  await b.focus(WINDOW_NONE);
  await b.advance(HOUR);
  await b.focus(1);
  await b.advance(5000);
  await b.activate(b.addTab({ url: 'https://other.example/' }).id);
  assert.deepEqual(timeRows(b, 'docs.example.com').map((r) => r.data.duration), [10, 5]);
});

test('the predicate: an auto-refresh while away neither restarts time nor adds a visit', async () => {
  const { b, tab } = await browserOn();
  await b.advance(6000);
  await b.focus(WINDOW_NONE);
  const visits = b.everRows('pageVisit').length;
  await b.commit(tab.id, 'https://docs.example.com/guide', { transitionType: 'reload', title: 'Guide' });
  await b.advance(HOUR);
  assert.equal(b.session.data.liveState.segment, null);
  assert.deepEqual(timeRows(b, 'docs.example.com').map((r) => r.data.duration), [6]);
  await b.focus(1);
  await b.advance(1000);
  assert.equal(b.everRows('pageVisit').length, visits, 'coming back to a page you already saw is not a visit');
});

test('the predicate: idle and locked close the segment and active reopens it', async () => {
  const { b } = await browserOn();
  await b.advance(10000);
  await b.setIdle('idle');
  assert.equal(b.session.data.liveState.segment, null);
  await b.advance(50000);
  await b.setIdle('locked');
  await b.advance(50000);
  await b.setIdle('active');
  await b.advance(5000);
  await b.activate(b.addTab({ url: 'https://other.example/' }).id);
  assert.deepEqual(timeRows(b, 'docs.example.com').map((r) => r.data.duration), [10, 5]);
});

test('the predicate: a coffee break with another app focused gives no false row', async () => {
  const { b } = await browserOn();
  await b.focus(WINDOW_NONE);
  await b.setIdle('idle');
  await b.advance(30 * MIN);
  await b.setIdle('active');
  await b.advance(30 * MIN);
  assert.equal(b.session.data.liveState.segment, null);
  assert.deepEqual(timeRows(b, 'docs.example.com'), []);
});

test('the predicate: a non-web tab stops the time', async () => {
  const { b, tab } = await browserOn();
  await b.advance(5000);
  await b.commit(tab.id, 'chrome://settings/');
  assert.equal(b.session.data.liveState.segment, null);
  await b.advance(HOUR);
  assert.deepEqual(timeRows(b, 'docs.example.com').map((r) => r.data.duration), [5]);
});

test('pause: closes the segment, clears state and nothing opened during it is ever sent', async () => {
  const { b, tab } = await browserOn('https://before.example/page', 'Before');
  await b.advance(10000);
  await b.message({ action: 'setPaused', paused: true });
  assert.deepEqual(timeRows(b, 'before.example').map((r) => r.data.duration), [10]);
  const paused = b.session.data.liveState;
  assert.equal(paused.segment, null);
  for (const info of Object.values(paused.tabs)) assert.deepEqual([info.url, info.title, info.pending], [null, '', null]);

  await b.commit(tab.id, 'https://bank.example/secret?acct=1', { title: 'Secret bank' });
  const newTab = await b.openTab({ url: 'https://clinic.example/record', title: 'Clinic record', active: true });
  await b.commit(newTab.id, 'https://clinic.example/record', { title: 'Clinic record' });
  await b.advance(HOUR);
  const pausedJson = JSON.stringify(b.session.data) + JSON.stringify(b.local.data);
  assert.ok(!pausedJson.includes('bank.example') && !pausedJson.includes('clinic.example'), 'no URL or title is kept while paused');

  await b.message({ action: 'setPaused', paused: false });
  await b.advance(30000);
  await b.activate(tab.id);
  await b.advance(30000);
  await b.activate(newTab.id);
  await b.advance(30000);
  await b.fire('alarms.onAlarm', { name: 'mx-heartbeat' });
  await b.sync();
  const sent = JSON.stringify(b.syncBodies());
  assert.ok(!sent.includes('bank.example'), 'bank page never leaves the browser');
  assert.ok(!sent.includes('clinic.example'), 'clinic page never leaves the browser');
  assert.ok(!sent.includes('Secret'));
});

test('pause: resume counts no open tab as a new visit, and a page left during the pause counts again', async () => {
  const { b, tab } = await browserOn('https://a.example/page', 'A');
  await b.advance(6000);
  const other = await b.openTab({ url: 'https://c.example/page', title: 'C', active: true });
  await b.commit(other.id, 'https://c.example/page', { title: 'C' });
  await b.advance(6000);
  const before = b.everRows('pageVisit').length;
  await b.message({ action: 'setPaused', paused: true });
  await b.message({ action: 'setPaused', paused: false });
  await b.advance(3000);
  await b.activate(tab.id);
  await b.advance(6000);
  assert.equal(b.everRows('pageVisit').length, before, 'a tab return is not a visit');

  await b.message({ action: 'setPaused', paused: true });
  await b.commit(tab.id, 'https://b.example/during', { title: 'During' });
  await b.message({ action: 'setPaused', paused: false });
  await b.commit(tab.id, 'https://a.example/page', { title: 'A' });
  await b.advance(6000);
  assert.equal(b.everRows('pageVisit').length, before + 1, 'linking back to the first page is a real visit');
});

test('pause: a page that was already open resumes with a new segment and the pause is not credited', async () => {
  const { b } = await browserOn('https://before.example/page', 'Before');
  await b.advance(10000);
  await b.message({ action: 'setPaused', paused: true });
  await b.advance(HOUR);
  await b.message({ action: 'setPaused', paused: false });
  await b.advance(7000);
  await b.activate(b.addTab({ url: 'https://other.example/' }).id);
  assert.deepEqual(timeRows(b, 'before.example').map((r) => r.data.duration), [10, 7]);
});

test('pause: leaving the paused page after resume tracks the new page', async () => {
  const { b, tab } = await browserOn();
  await b.message({ action: 'setPaused', paused: true });
  await b.commit(tab.id, 'https://bank.example/secret', { title: 'Secret' });
  await b.message({ action: 'setPaused', paused: false });
  assert.equal(b.session.data.liveState.segment, null);
  await b.commit(tab.id, 'https://bank.example/secret', { transitionType: 'reload', title: 'Secret' });
  assert.equal(b.session.data.liveState.segment, null, 'a reload is still the page opened during pause');
  await b.pushState(tab.id, 'https://bank.example/secret#part', { kind: 'fragment' });
  assert.equal(b.session.data.liveState.segment, null, 'a fragment is still that page');
  await b.commit(tab.id, 'https://next.example/page', { title: 'Next' });
  assert.equal(b.session.data.liveState.segment.url, 'https://next.example/page');
});

test('pause: a history event on the page opened during it sends nothing and adds no referrer', async () => {
  const { b, tab } = await browserOn();
  await b.message({ action: 'setPaused', paused: true });
  await b.commit(tab.id, 'https://bank.example/secret?x=1', { title: 'Opened during pause' });
  await b.message({ action: 'setPaused', paused: false });
  await b.pushState(tab.id, 'https://bank.example/secret?x=1');
  await b.pushState(tab.id, 'https://bank.example/other');
  await b.advance(70 * 1000);
  const status = await b.message({ action: 'status' });
  assert.equal(status.site.status, 'pausedPage');
  await b.sync();
  assert.ok(!JSON.stringify(b.syncBodies()).includes('bank.example'));
  await b.commit(tab.id, 'https://next.example/page', { title: 'Next' });
  await b.advance(6000);
  const row = b.everRows('pageVisit').find((r) => r.data.domain === 'next.example');
  assert.equal(row.data.referrer, '');
});

test('pause: a second pause keeps the mark of a page opened during the first', async () => {
  const { b, tab } = await browserOn();
  await b.message({ action: 'setPaused', paused: true });
  await b.commit(tab.id, 'https://clinic.example/record', { title: 'Opened during pause' });
  await b.message({ action: 'setPaused', paused: false });
  await b.message({ action: 'setPaused', paused: true });
  await b.message({ action: 'setPaused', paused: false });
  await b.advance(70 * 1000);
  await b.sync();
  assert.ok(!JSON.stringify(b.syncBodies()).includes('clinic.example'));
  assert.ok(!JSON.stringify(b.local.data).includes('clinic.example'));
});

test('pause: an extension reload after resume keeps the mark, a browser restart ends it', async () => {
  const { b, tab } = await browserOn();
  await b.message({ action: 'setPaused', paused: true });
  await b.commit(tab.id, 'https://clinic.example/record', { title: 'Opened during pause' });
  await b.message({ action: 'setPaused', paused: false });
  b.killWorker();
  b.session = new b.session.constructor();
  await b.boot();
  await b.fire('runtime.onInstalled', { reason: 'update' });
  await b.advance(70 * 1000);
  await b.sync();
  assert.ok(!JSON.stringify(b.syncBodies()).includes('clinic.example'));
  assert.equal((await b.message({ action: 'status' })).site.status, 'pausedPage');

  await b.restartBrowser();
  assert.equal((await b.message({ action: 'status' })).site.status, 'ok');
  assert.deepEqual(b.local.data.markedTabs, []);
});

test('pause survives a browser restart: restored tabs stay unsent after resume', async () => {
  const { b, tab } = await browserOn();
  await b.message({ action: 'setPaused', paused: true });
  await b.commit(tab.id, 'https://bank.example/secret', { title: 'Secret' });
  await b.restartBrowser();
  await b.message({ action: 'setPaused', paused: false });
  await b.advance(30000);
  await b.sync();
  assert.ok(!JSON.stringify(b.syncBodies()).includes('bank.example'));
});

test('pause: automatic flush waits, while the explicit Sync now still sends earlier rows', async () => {
  const { b } = await browserOn();
  await b.advance(10000);
  await b.message({ action: 'setPaused', paused: true });
  await b.advance(20 * MIN);
  assert.equal(b.syncBodies().length, 0, 'no automatic upload while paused');
  const result = await b.sync();
  assert.equal(result.ok, true);
  assert.ok(b.sentRows('timeSpent').some((r) => r.data.domain === 'docs.example.com'));
});

test('clock moving backwards produces no negative or giant row', async () => {
  const { b } = await browserOn();
  await b.advance(10000);
  b.time -= 60000;
  await b.activate(b.addTab({ url: 'https://other.example/' }).id);
  for (const row of b.everRows('timeSpent')) assert.ok(row.data.duration >= 0 && row.data.duration < 60);
});

test('a clock set back during a read still records the read, closed at the last tick', async () => {
  const { b } = await browserOn();
  await b.advance(25 * MIN);
  b.time -= HOUR;
  await b.fire('alarms.onAlarm', { name: 'mx-heartbeat' });
  const total = b.everRows('timeSpent').reduce((sum, row) => sum + row.data.duration, 0);
  assert.ok(total >= 24 * 60 && total <= 26 * 60, String(total));
});

test('a clock set back past the oldest kept day does not fail the handlers that count', async () => {
  const start = Date.UTC(2026, 10, 4, 10, 0, 0);
  const { b } = await browserOn();
  for (let day = 0; day < 9; day += 1) {
    b.time = start + day * 24 * HOUR;
    await b.fire('alarms.onAlarm', { name: 'mx-heartbeat' });
  }
  b.time = start - 60 * 24 * HOUR;
  const other = b.addTab({ url: 'https://other.example/' });
  await b.activate(other.id);
  assert.equal(b.session.data.liveState.segment.domain, 'other.example', 'the tab switch moved the segment');
});

test('tabs.onReplaced moves the open segment to the new tab id', async () => {
  const { b, tab } = await browserOn();
  await b.advance(5000);
  const replacement = 777;
  b.tabs = b.tabs.map((t) => (t.id === tab.id ? { ...t, id: replacement } : t));
  await b.fire('tabs.onReplaced', replacement, tab.id);
  assert.equal(b.session.data.liveState.segment.tabId, replacement);
  assert.equal(b.everRows('timeSpent').length, 0);
});

test('nothing runs before the boot finished: an event during boot is queued after it', async () => {
  const b = new FakeBrowser();
  await b.boot();
  await b.consent();
  b.addTab({ url: 'https://queued.example/', active: true });
  b.killWorker();
  b.chrome = b.buildChrome();
  await b.boot();
  await b.settle();
  assert.equal(b.session.data.liveState.segment.url, 'https://queued.example/');
});

test('a refused storage write is kept and goes out with the next one', async () => {
  const { b } = await browserOn();
  await b.advance(10000);
  b.local.rejectWrites = 1;
  await b.activate(b.addTab({ url: 'https://other.example/' }).id);
  assert.ok(!(b.local.data.outbox ?? []).some((r) => r.type === 'timeSpent'), 'the refused write stored nothing');
  await b.fire('alarms.onAlarm', { name: 'mx-heartbeat' });
  assert.ok(b.local.data.outbox.some((r) => r.type === 'timeSpent' && r.data.domain === 'docs.example.com'));
});

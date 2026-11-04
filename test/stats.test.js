import test from 'node:test';
import assert from 'node:assert/strict';
import { startedBrowser } from './support/fake-browser.js';
import { localDate } from '../lib/sanitize.js';

const MIN = 60000;

async function dailyRow(b, date = localDate(b.time)) {
  await b.sync();
  return b.sentRows('dailyStats').filter((row) => row.data.date === date).at(-1)?.data;
}

function audible(b, domain) {
  return b.sentRows('domainDay').filter((row) => row.data.domain === domain).at(-1)?.data;
}

test('tab counters: opened, closed, switches, and peaks that stay after closing', async () => {
  const b = await startedBrowser();
  const a = await b.openTab({ url: 'https://a.example/', active: true });
  const c = await b.openTab({ url: 'https://c.example/', active: false });
  const d = await b.openTab({ url: 'https://d.example/', active: false });
  await b.activate(c.id);
  await b.activate(a.id);
  await b.closeTab(d.id);
  await b.closeTab(c.id);
  const row = await dailyRow(b);
  assert.equal(row.tabsOpened, 3);
  assert.equal(row.tabsClosed, 2);
  assert.equal(row.tabSwitches, 3, 'the activation of the first tab plus two switches');
  assert.equal(row.tabsPeak, 3);
  assert.equal(row.windowsPeak, 1);
  assert.deepEqual(Object.keys(row).sort(), ['date', 'downloadBytes', 'downloads', 'idleSeconds', 'lockedSeconds', 'tabSwitches', 'tabsClosed', 'tabsOpened', 'tabsPeak', 'windowsPeak'].sort());
});

test('dailyStats carry running totals, so a later row holds the sum and not a delta', async () => {
  const b = await startedBrowser();
  await b.openTab({ url: 'https://a.example/' });
  await b.sync();
  await b.openTab({ url: 'https://b.example/' });
  const row = await dailyRow(b);
  assert.equal(row.tabsOpened, 2);
});

test('a window switch event from another window is not a tab switch', async () => {
  const b = await startedBrowser();
  b.windows.push({ id: 2, type: 'normal', focused: false });
  const inTwo = b.addTab({ url: 'https://two.example/', windowId: 2, active: true });
  const inTwoB = b.addTab({ url: 'https://twob.example/', windowId: 2 });
  await b.activate(inTwo.id);
  await b.activate(inTwoB.id);
  const row = await dailyRow(b);
  assert.ok(!row || row.tabSwitches === 0);
});

test('counters survive a worker restart', async () => {
  const b = await startedBrowser();
  await b.openTab({ url: 'https://a.example/' });
  await b.restartWorker();
  await b.openTab({ url: 'https://b.example/' });
  await b.restartWorker();
  const row = await dailyRow(b);
  assert.equal(row.tabsOpened, 2);
});

test('idle and locked seconds accrue by state and sleep is not counted', async () => {
  const b = await startedBrowser();
  await b.openTab({ url: 'https://a.example/', active: true });
  await b.setIdle('idle');
  await b.advance(3 * MIN);
  await b.setIdle('locked');
  await b.advance(2 * MIN);
  b.sleep(5 * 60 * MIN);
  await b.setIdle('active');
  const row = await dailyRow(b);
  assert.equal(row.idleSeconds, 180);
  assert.equal(row.lockedSeconds, 120);
});

test('idle time does not add active time', async () => {
  const b = await startedBrowser();
  const tab = await b.openTab({ url: 'https://a.example/', active: true });
  await b.commit(tab.id, 'https://a.example/', { title: 'A' });
  await b.advance(10000);
  await b.setIdle('idle');
  await b.advance(10 * MIN);
  await b.setIdle('active');
  await b.activate(b.addTab({ url: 'about:blank' }).id);
  const total = b.everRows('timeSpent').reduce((sum, row) => sum + row.data.duration, 0);
  assert.equal(total, 10);
});

test('audible seconds are per domain and day, keep counting unfocused and stay out of active time', async () => {
  const b = await startedBrowser();
  const tab = await b.openTab({ url: 'about:blank', active: true });
  await b.commit(tab.id, 'https://music.example/album?id=SECRET', { title: 'Song name' });
  await b.setAudible(tab.id, true);
  await b.advance(2 * MIN);
  await b.focus(-1);
  await b.advance(MIN);
  await b.setAudible(tab.id, false);
  await b.advance(MIN);
  await b.sync();
  const row = audible(b, 'music.example');
  assert.equal(row.audibleSeconds, 180);
  assert.equal(row.date, localDate(b.time));
  assert.deepEqual(Object.keys(row).sort(), ['audibleSeconds', 'date', 'domain']);
  assert.ok(!JSON.stringify(b.sentRows('domainDay')).includes('Song name'));
});

test('two audible tabs of one domain count wall-clock time once', async () => {
  const b = await startedBrowser();
  const one = await b.openTab({ url: 'https://tube.example/a', active: true });
  const two = await b.openTab({ url: 'https://tube.example/b' });
  await b.setAudible(one.id, true);
  await b.setAudible(two.id, true);
  await b.advance(MIN);
  await b.sync();
  assert.equal(audible(b, 'tube.example').audibleSeconds, 60);
});

test('a muted tab does not count as audible', async () => {
  const b = await startedBrowser();
  const tab = await b.openTab({ url: 'https://tube.example/a', active: true });
  b.tab(tab.id).mutedInfo = { muted: true };
  await b.setAudible(tab.id, true);
  await b.advance(MIN);
  await b.sync();
  assert.equal(audible(b, 'tube.example'), undefined);
});

test('audible sleep gap is not counted, and an excluded site is never counted', async () => {
  const b = await startedBrowser({ settings: { excludedDomains: ['hidden.example'] } });
  const tab = await b.openTab({ url: 'https://tube.example/a', active: true });
  const hidden = await b.openTab({ url: 'https://hidden.example/a' });
  await b.setAudible(tab.id, true);
  await b.setAudible(hidden.id, true);
  await b.advance(MIN);
  b.sleep(60 * MIN);
  await b.advance(1);
  await b.sync();
  assert.equal(audible(b, 'tube.example').audibleSeconds, 60);
  assert.equal(audible(b, 'hidden.example'), undefined);
});

test('heartbeat picks up an audible tab whose event was missed', async () => {
  const b = await startedBrowser();
  const tab = await b.openTab({ url: 'https://tube.example/a', active: true });
  b.tab(tab.id).audible = true;
  await b.advance(3 * MIN);
  await b.sync();
  assert.equal(audible(b, 'tube.example').audibleSeconds, 120, 'counted from the first heartbeat that saw it');
});

test('counters split at local midnight', async () => {
  const start = new Date(2026, 10, 4, 23, 59, 0).getTime();
  const b = await startedBrowser({ start });
  await b.openTab({ url: 'https://a.example/', active: true });
  await b.advance(2 * MIN);
  await b.openTab({ url: 'https://b.example/' });
  await b.sync();
  const dates = b.sentRows('dailyStats').map((row) => row.data.date).sort();
  assert.deepEqual([...new Set(dates)], ['2026-11-04', '2026-11-05']);
});

test('a time segment crossing midnight is split at the next heartbeat', async () => {
  const start = new Date(2026, 10, 4, 23, 58, 30).getTime();
  const b = await startedBrowser({ start });
  const tab = await b.openTab({ url: 'about:blank', active: true });
  await b.commit(tab.id, 'https://late.example/', { title: 'Late' });
  await b.advance(3 * MIN);
  const rows = b.everRows('timeSpent');
  const midnight = new Date(2026, 10, 5, 0, 0, 0).getTime();
  assert.equal(rows.length, 2);
  assert.equal(Date.parse(rows[0].timestamp), midnight - 1, 'the old day ends a moment before midnight');
  assert.equal(rows[0].data.duration, 90);
  assert.ok(Date.parse(rows[1].timestamp) > midnight);
  assert.ok(rows[1].data.duration >= 1 && rows[1].data.duration <= 60);
});

test('a tab switch just after midnight cuts the segment the same way', async () => {
  const start = new Date(2026, 10, 4, 23, 59, 50).getTime();
  const b = await startedBrowser({ start });
  const tab = await b.openTab({ url: 'about:blank', active: true });
  await b.commit(tab.id, 'https://late.example/', { title: 'Late' });
  await b.advance(20000);
  await b.activate(b.addTab({ url: 'https://other.example/' }).id);
  const rows = b.everRows('timeSpent').filter((row) => row.data.domain === 'late.example');
  assert.deepEqual(rows.map((row) => row.data.duration), [10, 10]);
  assert.ok(new Date(rows[0].timestamp).getDate() === 4 && new Date(rows[1].timestamp).getDate() === 5);
});

test('nothing is counted during pause and nothing before consent', async () => {
  const b = await startedBrowser();
  await b.message({ action: 'setPaused', paused: true });
  const tab = await b.openTab({ url: 'https://a.example/', active: true });
  await b.setAudible(tab.id, true);
  await b.setIdle('idle');
  await b.advance(10 * MIN);
  await b.closeTab(tab.id);
  await b.sync();
  for (const { data } of b.sentRows('dailyStats')) {
    assert.deepEqual([data.tabsOpened, data.tabsClosed, data.tabSwitches, data.tabsPeak, data.idleSeconds, data.lockedSeconds], [0, 0, 0, 0, 0, 0]);
  }
  assert.deepEqual(b.sentRows('domainDay'), []);
});

test('downloads API is not touched without the optional permission', async () => {
  const b = await startedBrowser();
  assert.equal(b.chrome.downloads, undefined);
  const reply = await b.message({ action: 'saveSettings', patch: { downloads: true } });
  assert.equal(reply.settings.downloads, false, 'the setting cannot be on without the grant');
});

async function browserWithDownloads() {
  const b = await startedBrowser();
  b.grantedPermissions.add('downloads');
  await b.restartWorker();
  const reply = await b.message({ action: 'saveSettings', patch: { downloads: true } });
  assert.equal(reply.settings.downloads, true);
  return b;
}

const ITEM = { id: 1, state: 'in_progress', filename: '/home/me/SECRET-tax.pdf', url: 'https://files.example/SECRET-tax.pdf', finalUrl: 'https://files.example/final', referrer: 'https://site.example/', mime: 'application/pdf', fileSize: 1000, totalBytes: 1000, incognito: false };

test('downloads: a finished download adds a count and bytes and nothing else', async () => {
  const b = await browserWithDownloads();
  await b.fire('downloads.onCreated', ITEM);
  await b.fire('downloads.onChanged', { id: 1, totalBytes: { current: 2048 }, filename: { current: '/home/me/SECRET-tax.pdf' } });
  await b.fire('downloads.onChanged', { id: 1, state: { current: 'complete', previous: 'in_progress' } });
  const row = await dailyRow(b);
  assert.equal(row.downloads, 1);
  assert.equal(row.downloadBytes, 2048);
  const everything = JSON.stringify(b.syncBodies()) + JSON.stringify(b.local.data) + JSON.stringify(b.session.data);
  assert.ok(!everything.includes('SECRET'), 'file name and URL are discarded');
  assert.ok(!everything.includes('files.example'));
});

test('downloads: an interrupted one is not counted, an unknown size counts with 0 bytes', async () => {
  const b = await browserWithDownloads();
  await b.fire('downloads.onCreated', ITEM);
  await b.fire('downloads.onChanged', { id: 1, state: { current: 'interrupted' } });
  await b.fire('downloads.onCreated', { ...ITEM, id: 2, fileSize: -1, totalBytes: -1 });
  await b.fire('downloads.onChanged', { id: 2, state: { current: 'complete' } });
  const row = await dailyRow(b);
  assert.equal(row.downloads, 1);
  assert.equal(row.downloadBytes, 0);
});

test('downloads: survive a worker restart between start and finish', async () => {
  const b = await browserWithDownloads();
  await b.fire('downloads.onCreated', ITEM);
  await b.restartWorker();
  await b.fire('downloads.onChanged', { id: 1, state: { current: 'complete' } });
  const row = await dailyRow(b);
  assert.equal(row.downloads, 1);
  assert.equal(row.downloadBytes, 1000);
});

test('downloads: revoking the permission turns the setting off', async () => {
  const b = await browserWithDownloads();
  await b.fire('permissions.onRemoved', { permissions: ['downloads'] });
  const reply = await b.message({ action: 'getSettings' });
  assert.equal(reply.settings.downloads, false);
  await b.fire('downloads.onCreated', ITEM);
  await b.fire('downloads.onChanged', { id: 1, state: { current: 'complete' } });
  const row = await dailyRow(b);
  assert.ok(!row || row.downloads === 0);
});

test('downloads: permission granted while the worker runs binds the listeners', async () => {
  const b = await startedBrowser();
  b.grantedPermissions.add('downloads');
  b.chrome.downloads = { onCreated: { addListener: (fn) => { b.createdListener = fn; } }, onChanged: { addListener: (fn) => { b.changedListener = fn; } } };
  await b.fire('permissions.onAdded', { permissions: ['downloads'] });
  assert.equal(typeof b.createdListener, 'function');
  assert.equal(typeof b.changedListener, 'function');
});

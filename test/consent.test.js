import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeBrowser, okResponse, startedBrowser, TRACKING } from './support/fake-browser.js';

test('fresh install: Activity is off, no tab opens, no browsing permission is held and nothing is recorded or sent', async () => {
  const b = new FakeBrowser();
  await b.boot();
  await b.fire('runtime.onInstalled', { reason: 'install' });
  assert.deepEqual(b.createdTabs, [], 'no welcome tab is forced');
  assert.equal(b.chrome.idle, undefined);
  assert.equal(b.chrome.webNavigation, undefined);

  const tab = await b.openTab({ url: 'https://before.example/', title: 'Before', active: true });
  await b.commit(tab.id, 'https://before.example/page', { title: 'Before page' });
  await b.setAudible(tab.id, true);
  await b.advance(30 * 60000);
  await b.restartWorker();

  assert.deepEqual(b.requests, [], 'not one request');
  assert.equal(b.local.data.userId, undefined, 'no id before consent');
  assert.equal(b.local.data.consent, undefined);
  assert.deepEqual(b.alarms.size, 0, 'no alarm wakes the worker before consent');
  const stored = JSON.stringify(b.local.data) + JSON.stringify(b.session.data);
  assert.ok(!stored.includes('before.example'));
  assert.equal(b.badgeText, '', 'Activity off is normal, not a warning');
  const status = await b.message({ action: 'status' });
  assert.equal(status.consented, false);
  assert.equal(status.needsPermission, false);
});

test('consent without the browser permissions is refused and records nothing', async () => {
  const b = new FakeBrowser();
  await b.boot();
  b.addTab({ url: 'https://current.example/', active: true });
  const reply = await b.consent({}, { grant: false });
  assert.deepEqual(reply, { ok: false, error: 'permission' });
  assert.equal(b.local.data.consent, undefined);
  assert.equal(b.local.data.userId, undefined);
  assert.equal(b.alarms.size, 0);
});

test('turning Activity off sends what is queued, keeps the id, stops recording and gives the permissions back', async () => {
  const b = await startedBrowser();
  b.grantedPermissions.add('downloads');
  const id = b.local.data.userId;
  const tab = await b.openTab({ url: 'about:blank', active: true });
  await b.commit(tab.id, 'https://on.example/', { title: 'On' });
  await b.advance(30000);
  const reply = await b.message({ action: 'disableActivity' });
  assert.deepEqual(reply, { ok: true, pending: 0 });
  assert.ok(b.sentRows('timeSpent').some((row) => row.data.domain === 'on.example'), 'the open segment was sent');
  assert.equal(b.local.data.userId, id);
  assert.equal(b.local.data.consent.given, false);
  assert.equal(b.local.data.consent.source, 'off');
  assert.equal(b.local.data.settings.downloads, false);
  assert.deepEqual([...b.grantedPermissions], []);
  assert.equal(b.alarms.size, 0);
  assert.equal(b.badgeText, '');
  const sent = b.requests.length;
  await b.commit(tab.id, 'https://off.example/', { title: 'Off' });
  await b.advance(10 * 60000);
  await b.restartWorker();
  assert.equal(b.requests.length, sent, 'nothing after off');
  assert.ok(!JSON.stringify(b.local.data).includes('off.example'));
  const status = await b.message({ action: 'status' });
  assert.equal(status.consented, false);
  assert.equal(status.turnedOff, true);
});

test('a turned off install is not mistaken for a 1.x update on the next boot', async () => {
  const b = await startedBrowser();
  await b.message({ action: 'disableActivity' });
  await b.restartBrowser();
  assert.equal(b.local.data.consent.given, false);
  assert.equal((await b.message({ action: 'status' })).consented, false);
});

test('turning Activity on again keeps the same id', async () => {
  const b = await startedBrowser();
  const id = b.local.data.userId;
  await b.message({ action: 'disableActivity' });
  b.addTab({ url: 'https://again.example/', active: true });
  const reply = await b.consent();
  assert.equal(reply.ok, true);
  assert.equal(b.local.data.userId, id);
  assert.equal(b.local.data.consent.given, true);
  assert.equal(b.session.data.liveState.segment.url, 'https://again.example/');
});

test('an update that finds consent but not the permissions asks in the popup and records nothing until they come back', async () => {
  const b = new FakeBrowser();
  Object.assign(b.local.data, { userId: 'user_' + 'a'.repeat(32), consent: { given: true, at: '2026-11-04T09:00:00.000Z', source: 'welcome' }, outbox: [] });
  const tab = b.addTab({ url: 'https://waiting.example/', title: 'Waiting', active: true });
  await b.boot();
  await b.fire('runtime.onInstalled', { reason: 'update', previousVersion: '2.1.5' });
  const status = await b.message({ action: 'status' });
  assert.equal(status.consented, true);
  assert.equal(status.needsPermission, true);
  assert.equal(b.badgeText, '!');
  assert.equal(b.session.data.liveState.segment, null);
  assert.equal(b.local.data.userId, 'user_' + 'a'.repeat(32), 'the id is kept');
  assert.deepEqual([...b.alarms.keys()].sort(), ['mx-flush', 'mx-heartbeat'], 'queued rows still go out');
  await b.grant(TRACKING);
  assert.equal(b.session.data.liveState.segment.url, 'https://waiting.example/');
  assert.equal(b.badgeText, '');
  await b.commit(tab.id, 'https://waiting.example/next', { title: 'Next' });
  assert.ok(b.everRows('pageVisit').length >= 1);
});

test('permissions taken away in chrome://extensions stop recording at once and keep consent', async () => {
  const b = await startedBrowser();
  const tab = await b.openTab({ url: 'about:blank', active: true });
  await b.commit(tab.id, 'https://cut.example/', { title: 'Cut' });
  await b.advance(20000);
  await b.revoke(['webNavigation']);
  assert.equal(b.session.data.liveState.segment, null);
  assert.ok(b.everRows('timeSpent').some((row) => row.data.domain === 'cut.example'), 'time up to the cut is kept');
  assert.equal(b.badgeText, '!');
  assert.equal(b.local.data.consent.given, true);
});

test('fresh install: a reload does not open the welcome page again once consented', async () => {
  const b = await startedBrowser();
  b.createdTabs.length = 0;
  await b.fire('runtime.onInstalled', { reason: 'update', previousVersion: '2.0.0' });
  assert.deepEqual(b.createdTabs, []);
});

test('before consent the id is not handed out, and Sync now and summary refuse', async () => {
  const b = new FakeBrowser();
  await b.boot();
  const id = await b.message({ action: 'getUserId' }, await b.openedPageSender());
  assert.deepEqual(id, { ok: false });
  const sync = await b.sync();
  assert.equal(sync.ok, false);
  assert.equal(sync.error, 'no_consent');
  const summary = await b.message({ action: 'summary', range: 'today' });
  assert.equal(summary.ok, false);
  assert.deepEqual(b.requests, []);
});

test('Start tracking: creates the id, the alarms, applies the chosen settings and starts on the current tab', async () => {
  const b = new FakeBrowser();
  await b.boot();
  b.addTab({ url: 'https://current.example/page', title: 'Current', active: true });
  const reply = await b.consent({ domainOnly: true, sendTitles: false, excludedDomains: ['bank.example'], downloads: true });
  assert.equal(reply.ok, true);
  assert.match(b.local.data.userId, /^user_[0-9a-f]{32}$/);
  assert.equal(b.local.data.consent.given, true);
  assert.equal(b.local.data.consent.source, 'welcome');
  assert.equal(b.local.data.settings.domainOnly, true);
  assert.equal(b.local.data.settings.sendTitles, false);
  assert.deepEqual(b.local.data.settings.excludedDomains, ['bank.example']);
  assert.equal(b.local.data.settings.downloads, false, 'downloads need the permission from options');
  assert.equal(b.local.data.settings.skipPrivateHosts, true, 'private hosts are skipped on a fresh install');
  assert.deepEqual([...b.alarms.keys()].sort(), ['mx-flush', 'mx-heartbeat']);
  assert.equal(b.session.data.liveState.segment.url, 'https://current.example/');
  assert.equal(b.badgeText, '');
  assert.ok(!reply.userId, 'the reply does not carry the full id');
});

test('consent is stored: a restart keeps tracking and never asks again', async () => {
  const b = await startedBrowser();
  const id = b.local.data.userId;
  b.addTab({ url: 'https://kept.example/', active: true });
  await b.restartBrowser();
  assert.equal(b.local.data.userId, id);
  assert.equal(b.session.data.liveState.segment.url, 'https://kept.example/');
  assert.deepEqual(b.createdTabs, []);
});

test('update from 1.x: keeps tracking without asking, keeps the id, migrates the queue, drops the token', async () => {
  const b = new FakeBrowser({ granted: TRACKING });
  Object.assign(b.local.data, {
    userId: 'user_1716800000000_abc123xyz',
    isPaused: false,
    brainToken: 'SECRET-BRAIN-TOKEN',
    pendingSync: [
      { endpoint: '/visit', timestamp: '2026-11-04T09:00:00.000Z', data: { userId: 'user_1716800000000_abc123xyz', url: 'https://old.example/a?token=SECRET#f', domain: 'old.example', title: 'Old A', referrer: '' } },
      { endpoint: '/time', timestamp: '2026-11-04T09:01:00.000Z', data: { url: 'https://old.example/a?token=SECRET', domain: 'old.example', title: 'Old A', duration: 30 } },
      { endpoint: '/event', timestamp: '2026-11-04T09:02:00.000Z', data: { url: 'https://old.example/a', event: 'tabActivated' } },
      { endpoint: '/visit', timestamp: '2026-11-04T09:03:00.000Z', data: { url: 'file:///home/me/tax.pdf', domain: '', title: 'tax' } },
      { endpoint: '/visit', timestamp: '2026-11-04T09:04:00.000Z', data: { url: 'chrome://extensions', domain: 'extensions', title: 'Extensions' } },
    ],
  });
  b.alarms.set('syncPending', { periodMs: 300000, due: b.time + 300000 });
  b.addTab({ url: 'https://still.example/', title: 'Still', active: true });
  await b.boot();
  await b.fire('runtime.onInstalled', { reason: 'update', previousVersion: '1.4.0' });

  assert.deepEqual(b.createdTabs, [], 'no welcome page on an update');
  assert.equal(b.local.data.userId, 'user_1716800000000_abc123xyz');
  assert.equal(b.local.data.consent.given, true);
  assert.equal(b.local.data.consent.source, 'update');
  assert.equal(b.local.data.settings.skipPrivateHosts, false, 'an upgraded install keeps its stats as they were');
  assert.equal(b.local.data.pendingSync, undefined);
  assert.equal(b.local.data.brainToken, undefined);
  assert.ok(!b.alarms.has('syncPending'));
  assert.deepEqual([...b.alarms.keys()].sort(), ['mx-flush', 'mx-heartbeat']);
  assert.equal(b.session.data.liveState.segment.url, 'https://still.example/');

  const types = b.storedRows().filter((row) => row.data.domain === 'old.example').map((row) => [row.type, row.data.url]);
  assert.deepEqual(types, [['pageVisit', 'https://old.example/a'], ['timeSpent', 'https://old.example/a']]);

  await b.sync();
  const sent = JSON.stringify(b.syncBodies());
  assert.ok(!sent.includes('SECRET') && !sent.includes('tax.pdf'));
  assert.ok(!sent.includes('tabActivated'), 'v2 sends no tabEvent');
  assert.equal(b.syncBodies()[0].userId, 'user_1716800000000_abc123xyz');
});

test('update from 1.x: private hosts stay tracked until the person turns the setting on', async () => {
  const b = new FakeBrowser({ granted: TRACKING });
  Object.assign(b.local.data, { userId: 'user_1716800000000_abc123xyz' });
  const tab = b.addTab({ url: 'http://192.168.1.10/admin', title: 'Router', active: true });
  await b.boot();
  assert.equal(b.session.data.liveState.segment.url, 'http://192.168.1.10/admin');
  await b.message({ action: 'saveSettings', patch: { skipPrivateHosts: true } });
  assert.equal(b.session.data.liveState.segment, null);
  assert.equal(b.tab(tab.id).url, 'http://192.168.1.10/admin');
});

test('extension reload or update: the mirror is recovered although the browser did not restart', async () => {
  const b = await startedBrowser();
  const tab = await b.openTab({ url: 'about:blank', active: true });
  await b.commit(tab.id, 'https://reloaded.example/', { title: 'Reloaded' });
  await b.advance(70000);
  b.killWorker();
  b.session.data = {};
  await b.boot();
  await b.fire('runtime.onInstalled', { reason: 'update', previousVersion: '2.0.0' });
  const rows = b.everRows('timeSpent').filter((row) => row.data.domain === 'reloaded.example');
  assert.deepEqual(rows.map((row) => row.data.duration), [60]);
  assert.equal(b.session.data.liveState.segment.url, 'https://reloaded.example/');
});

test('update from 1.x: a paused install stays paused', async () => {
  const b = new FakeBrowser({ granted: TRACKING });
  Object.assign(b.local.data, { userId: 'user_1716800000000_abc123xyz', isPaused: true });
  b.addTab({ url: 'https://old.example/', active: true });
  await b.boot();
  assert.equal(b.session.data.liveState.segment, null);
  const status = await b.message({ action: 'status' });
  assert.equal(status.paused, true);
  assert.equal(status.consented, true);
  assert.equal(b.badgeText, 'II');
});

test('the migration runs once and later boots leave the queue alone', async () => {
  const b = new FakeBrowser();
  Object.assign(b.local.data, {
    userId: 'user_1716800000000_abc123xyz',
    pendingSync: [{ endpoint: '/visit', timestamp: '2026-11-04T09:00:00.000Z', data: { url: 'https://old.example/a', domain: 'old.example', title: 'A' } }],
  });
  await b.boot();
  await b.restartWorker();
  assert.equal(b.storedRows('pageVisit').filter((row) => row.data.domain === 'old.example').length, 1);
});

test('generate a new id: new rows go under the new one only, the bridge offers the new one', async () => {
  const b = await startedBrowser();
  const before = b.local.data.userId;
  const reply = await b.message({ action: 'rotateId' });
  assert.equal(reply.ok, true);
  assert.notEqual(b.local.data.userId, before);
  assert.match(b.local.data.userId, /^user_[0-9a-f]{32}$/);
  assert.ok(!reply.masked.includes(b.local.data.userId));
  const offered = await b.message({ action: 'getUserId' }, await b.openedPageSender());
  assert.equal(offered.userId, b.local.data.userId);
  const tab = await b.openTab({ url: 'about:blank', active: true });
  await b.commit(tab.id, 'https://after.example/', { title: 'After' });
  await b.advance(6000);
  await b.sync();
  const bodies = b.syncBodies();
  assert.ok(bodies.every((body) => [before, b.local.data.userId].includes(body.userId)));
  assert.ok(bodies.filter((body) => body.userId === before).every((body) => !JSON.stringify(body).includes('after.example')));
  assert.ok(bodies.some((body) => body.userId === b.local.data.userId && JSON.stringify(body).includes('after.example')));
});

test('options show a masked id and hand out the full one only for the copy button', async () => {
  const b = await startedBrowser();
  const masked = await b.message({ action: 'getId' });
  assert.equal(masked.ok, true);
  assert.ok(!masked.masked.includes(b.local.data.userId));
  assert.equal(masked.masked.length, 12);
  const full = await b.message({ action: 'copyId' });
  assert.equal(full.userId, b.local.data.userId);
});

test('the revoked wording tells the person what to do', async () => {
  const { describeSync, REVOKED_TEXT } = await import('../lib/ui.js');
  assert.equal(describeSync({ error: 'revoked' }).text, REVOKED_TEXT);
  assert.equal(describeSync({ error: 'revoked' }).tone, 'bad');
  assert.ok(REVOKED_TEXT.includes('new id'));
  assert.ok(describeSync({ sent: 2, rejected: 2, code: 'invalid_user_id' }).text.includes('new id'));
});

test('summary: POST with the local dates and the IANA zone, the id only in the body', async () => {
  const b = await startedBrowser({ start: new Date(2026, 10, 4, 0, 30).getTime() });
  const reply = await b.message({ action: 'summary', range: '7d' });
  assert.equal(reply.ok, true);
  assert.equal(reply.summary.totalVisits, 3);
  const request = b.requests.find((r) => r.url.endsWith('/summary'));
  assert.equal(request.init.method, 'POST');
  assert.ok(!request.url.includes('user_'));
  assert.equal(request.body.userId, b.local.data.userId);
  assert.equal(request.body.start_date, '2026-10-29');
  assert.equal(request.body.end_date, '2026-11-04');
  assert.equal(request.body.tz, Intl.DateTimeFormat().resolvedOptions().timeZone);
  const today = await b.message({ action: 'summary', range: 'today' });
  assert.equal(today.ok, true);
  assert.equal(b.requests.filter((r) => r.url.endsWith('/summary'))[1].body.start_date, '2026-11-04');
});

test('summary: a failure is reported, not hidden behind zeros', async () => {
  const b = await startedBrowser();
  b.server = () => new Response('', { status: 500 });
  assert.deepEqual(await b.message({ action: 'summary', range: 'today' }), { ok: false, error: 'http_500' });
  b.server = () => { throw new TypeError('Failed to fetch'); };
  assert.deepEqual(await b.message({ action: 'summary', range: 'today' }), { ok: false, error: 'network' });
});

test('status: reports the current site and its state for the popup', async () => {
  const b = await startedBrowser({ settings: { excludedDomains: ['gone.example'] } });
  const tab = await b.openTab({ url: 'about:blank', active: true });
  await b.commit(tab.id, 'https://www.live.example/page', { title: 'Live' });
  assert.deepEqual((await b.message({ action: 'status' })).site, { domain: 'live.example', status: 'ok' });
  await b.commit(tab.id, 'https://gone.example/', { title: 'Gone' });
  assert.deepEqual((await b.message({ action: 'status' })).site, { domain: 'gone.example', status: 'excluded' });
  await b.commit(tab.id, 'http://192.168.0.1/', { title: 'Router' });
  assert.deepEqual((await b.message({ action: 'status' })).site, { domain: '192.168.0.1', status: 'private' });
  await b.commit(tab.id, 'chrome://settings/');
  assert.deepEqual((await b.message({ action: 'status' })).site, { domain: null, status: 'unsupported' });
  await b.message({ action: 'setPaused', paused: true });
  await b.commit(tab.id, 'https://secret.example/', { title: 'S' });
  await b.message({ action: 'setPaused', paused: false });
  assert.deepEqual((await b.message({ action: 'status' })).site, { domain: 'secret.example', status: 'pausedPage' });
});

test('sync wording: every outcome reads true, and a failure is marked', async () => {
  const { describeSync, formatAgo } = await import('../lib/ui.js');
  assert.equal(describeSync(null).text, 'Nothing has been sent yet.');
  assert.equal(describeSync({ error: 'network' }, 3).tone, 'bad');
  assert.ok(describeSync({ error: 'network' }, 3).text.includes('3 rows still waiting'));
  assert.ok(describeSync({ error: 'http_503' }, 1).text.includes('HTTP 503'));
  assert.ok(describeSync({ error: 'http_503' }, 1).text.includes('1 row still waiting'));
  assert.equal(describeSync({ error: 'bad_response' }).tone, 'bad');
  assert.ok(describeSync({ error: 'http_422', code: 'INVALID_USER_ID', dropped: 2 }).text.includes('new id'));
  assert.ok(describeSync({ error: 'http_400', dropped: 2 }).text.includes('2 rows were dropped'));
  assert.equal(describeSync({ ok: true, sent: 0 }).tone, 'ok');
  const mixed = describeSync({ ok: true, sent: 5, duplicates: 1, rejected: 2 });
  assert.ok(mixed.text.includes('Sent 5 rows') && mixed.text.includes('1 already stored') && mixed.text.includes('2 refused'));
  assert.equal(mixed.tone, 'bad');
  assert.equal(formatAgo(1000, 1000 + 5000), 'just now');
  assert.equal(formatAgo(0, 5 * 60000), '5 min ago');
  assert.equal(formatAgo(0, 3 * 3600000), '3 h ago');
  assert.equal(formatAgo(0, 72 * 3600000), '3 days ago');
});

test('Start tracking in a stale welcome tab changes no setting and ends no pause', async () => {
  const b = await startedBrowser();
  await b.message({ action: 'excludeSite', domain: 'bank.example' });
  await b.message({ action: 'saveSettings', patch: { domainOnly: true } });
  await b.message({ action: 'setPaused', paused: true });
  const reply = await b.consent({ domainOnly: false, sendTitles: true, excludedDomains: [] });
  assert.equal(reply.ok, true);
  assert.equal(reply.already, true);
  const { settings } = await b.message({ action: 'getSettings' });
  assert.deepEqual(settings.excludedDomains, ['bank.example']);
  assert.equal(settings.domainOnly, true);
  assert.equal((await b.message({ action: 'status' })).paused, true);
});

test('a new id leaves queued rows and the day totals with the old id, and an answer about the old id does not stop the new one', async () => {
  const b = await startedBrowser();
  const tab = await b.openTab({ url: 'about:blank', active: true });
  await b.commit(tab.id, 'https://old.example/page', { title: 'Old' });
  await b.advance(6000);
  const oldId = b.local.data.userId;
  await b.message({ action: 'rotateId' });
  const newId = b.local.data.userId;
  assert.notEqual(newId, oldId);
  await b.commit(tab.id, 'https://new.example/page', { title: 'New' });
  await b.advance(6000);
  await b.sync();
  const bodies = b.syncBodies();
  const under = (id) => JSON.stringify(bodies.filter((body) => body.userId === id));
  assert.ok(under(oldId).includes('old.example'));
  assert.ok(under(oldId).includes('dailyStats'));
  assert.ok(!under(newId).includes('https://old.example/page'));
  assert.ok(under(newId).includes('new.example'));
  for (const body of bodies) assert.ok(body.analytics.every((row) => !('owner' in row)), 'the stamp never leaves');

  const c = await startedBrowser();
  const page = await c.openTab({ url: 'about:blank', active: true });
  await c.commit(page.id, 'https://old.example/page', { title: 'Old' });
  await c.advance(6000);
  const first = c.local.data.userId;
  await c.message({ action: 'rotateId' });
  c.server = (request) => (request.body.userId === first ? okResponse({ success: true, received: 0, revoked: true }) : c.defaultServer(request));
  await c.sync();
  assert.notEqual(c.local.data.idRevoked, true);
  assert.equal((await c.message({ action: 'status' })).revoked, false);
  assert.equal(c.storedRows().filter((row) => row.owner === first).length, 0);
});

test('update from 1.x: a queue older than 30 days migrates, and a death after the write does not double it', async () => {
  const b = new FakeBrowser();
  const old = new Date(b.time - 60 * 24 * 60 * 60 * 1000).toISOString();
  const recent = new Date(b.time - 24 * 60 * 60 * 1000).toISOString();
  Object.assign(b.local.data, {
    userId: 'user_1716800000000_abc123xyz',
    pendingSync: [
      { endpoint: '/visit', timestamp: old, data: { url: 'https://old.example/', domain: 'old.example', title: 'Old' } },
      { endpoint: '/visit', timestamp: recent, data: { url: 'https://recent.example/', domain: 'recent.example', title: 'Recent' } },
    ],
  });
  const remove = b.local.remove.bind(b.local);
  b.local.remove = async () => { throw new Error('the worker died'); };
  await b.boot();
  b.local.remove = remove;
  assert.equal(b.storedRows('pageVisit').length, 2);
  await b.restartWorker();
  assert.equal(b.storedRows('pageVisit').length, 2, 'the second boot migrates nothing');
  assert.equal(b.local.data.pendingSync, undefined);
});

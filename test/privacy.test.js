import test from 'node:test';
import assert from 'node:assert/strict';
import { startedBrowser } from './support/fake-browser.js';

async function run(settings = {}) {
  const b = await startedBrowser({ settings });
  const tab = await b.openTab({ url: 'about:blank', active: true });
  return { b, tab };
}

const switchAway = (b) => b.activate(b.addTab({ url: 'about:blank' }).id);

test('query, fragment and userinfo never reach storage or the wire', async () => {
  const { b, tab } = await run();
  await b.commit(tab.id, 'https://me:hunter2@login.example/reset?token=SECRET123#FRAG456', { title: 'Reset' });
  await b.advance(6000);
  await b.pushState(tab.id, 'https://login.example/reset/done?token=SECRET123', { title: 'Done' });
  await b.advance(6000);
  await switchAway(b);
  await b.sync();
  const everything = JSON.stringify(b.syncBodies()) + JSON.stringify(b.local.data) + JSON.stringify(b.session.data);
  for (const leak of ['SECRET123', 'FRAG456', 'hunter2']) assert.ok(!everything.includes(leak), leak);
  assert.ok(b.sentRows('pageVisit').some((row) => row.data.url === 'https://login.example/reset'));
});

test('a title that is really the address with its query is not sent', async () => {
  const { b, tab } = await run();
  const url = 'https://untitled.example/page?session=SECRET9';
  b.tab(tab.id).url = url;
  await b.fire('webNavigation.onCommitted', { tabId: tab.id, frameId: 0, url, transitionType: 'link', transitionQualifiers: [], documentLifecycle: 'active' });
  b.tab(tab.id).title = 'untitled.example/page?session=SECRET9';
  await b.fire('tabs.onUpdated', tab.id, { title: b.tab(tab.id).title }, { ...b.tab(tab.id) });
  await b.advance(6000);
  await switchAway(b);
  await b.sync();
  assert.ok(!JSON.stringify(b.syncBodies()).includes('SECRET9'));
});

test('non-web pages produce nothing at all', async () => {
  const { b, tab } = await run();
  for (const url of ['chrome://settings/', 'file:///home/me/tax.pdf', 'chrome-extension://abc/page.html', 'about:blank', 'data:text/plain,hello']) {
    await b.commit(tab.id, url, { title: 'Local thing' });
    await b.advance(7000);
  }
  await b.sync();
  assert.deepEqual(b.sentRows('pageVisit'), []);
  assert.deepEqual(b.sentRows('timeSpent'), []);
  assert.ok(!JSON.stringify(b.syncBodies()).includes('tax.pdf'));
});

test('private-network hosts are skipped by default', async () => {
  const { b, tab } = await run();
  for (const url of ['http://localhost:3000/app', 'http://192.168.1.1/admin', 'http://10.0.0.5/', 'http://nas/share', 'https://wiki.internal/page', 'http://printer.local/']) {
    await b.commit(tab.id, url, { title: 'Internal' });
    await b.advance(7000);
  }
  await b.sync();
  assert.deepEqual(b.sentRows('pageVisit'), []);
  assert.deepEqual(b.sentRows('timeSpent'), []);
});

test('private-network hosts are tracked when the setting allows it', async () => {
  const { b, tab } = await run({ skipPrivateHosts: false });
  await b.commit(tab.id, 'http://192.168.1.1/admin?x=1', { title: 'Router' });
  await b.advance(7000);
  await switchAway(b);
  await b.sync();
  assert.equal(b.sentRows('pageVisit')[0].data.url, 'http://192.168.1.1/admin');
});

test('an excluded domain and its subdomains are dropped before anything is queued', async () => {
  const { b, tab } = await run({ excludedDomains: ['bank.example'] });
  for (const url of ['https://bank.example/a', 'https://online.bank.example/b']) {
    await b.commit(tab.id, url, { title: 'Bank' });
    await b.advance(7000);
  }
  const stored = JSON.stringify(b.local.data.outbox ?? []) + JSON.stringify(b.session.data.liveState.segment);
  assert.ok(!stored.includes('bank.example'));
  await switchAway(b);
  await b.sync();
  assert.ok(!JSON.stringify(b.syncBodies()).includes('bank.example'));
});

test('excluding the current site drops its open segment, its queued rows and its audio totals', async () => {
  const { b, tab } = await run();
  await b.commit(tab.id, 'https://www.mail.example/inbox', { title: 'Inbox' });
  await b.advance(7000);
  await b.commit(tab.id, 'https://www.mail.example/sent', { title: 'Sent' });
  await b.setAudible(tab.id, true);
  await b.advance(7000);
  assert.ok(b.storedRows('timeSpent').length >= 1);

  const result = await b.message({ action: 'excludeSite', domain: 'www.mail.example' });
  assert.equal(result.domain, 'mail.example');
  assert.equal(b.session.data.liveState.segment, null);
  assert.deepEqual(b.session.data.liveState.audible, {});
  assert.deepEqual(b.storedRows('timeSpent'), []);
  assert.deepEqual(b.storedRows('pageVisit'), []);
  await b.advance(60000);
  await b.sync();
  assert.ok(!JSON.stringify(b.syncBodies()).includes('mail.example'));
  assert.ok(!JSON.stringify(b.local.data.stats).includes('mail.example'));
});

test('removing an exclusion tracks the site again from then on', async () => {
  const { b, tab } = await run({ excludedDomains: ['back.example'] });
  await b.commit(tab.id, 'https://back.example/', { title: 'Back' });
  assert.equal(b.session.data.liveState.segment, null);
  const reply = await b.message({ action: 'includeSite', domain: 'back.example' });
  assert.deepEqual(reply.settings.excludedDomains, []);
  assert.equal(b.session.data.liveState.segment.domain, 'back.example');
});

test('domain-only mode sends the origin alone, no title, for visits and time', async () => {
  const { b, tab } = await run({ domainOnly: true });
  await b.commit(tab.id, 'https://news.example/politics/story-1?ref=x', { title: 'Story one' });
  await b.advance(7000);
  await b.commit(tab.id, 'https://news.example/politics/story-2', { title: 'Story two' });
  await b.advance(7000);
  await switchAway(b);
  await b.sync();
  const rows = [...b.sentRows('pageVisit'), ...b.sentRows('timeSpent')];
  assert.ok(rows.length >= 2);
  for (const row of rows) {
    assert.equal(row.data.url, 'https://news.example/');
    assert.equal(row.data.title, '');
  }
  assert.ok(!JSON.stringify(b.syncBodies()).includes('politics'));
  assert.equal(b.sentRows('timeSpent').length, 1, 'same origin means one time segment');
});

test('domain-only mode adds no fragment rows', async () => {
  const { b, tab } = await run({ domainOnly: true });
  await b.commit(tab.id, 'https://app.example/inbox', { title: 'Inbox' });
  await b.advance(6000);
  await b.pushState(tab.id, 'https://app.example/inbox#message-1', { kind: 'fragment' });
  await b.advance(3000);
  assert.equal(b.storedRows('pageVisit').length, 1);
});

test('titles off blanks every title and keeps the URL', async () => {
  const { b, tab } = await run({ sendTitles: false });
  await b.commit(tab.id, 'https://shop.example/item', { title: 'Very private title' });
  await b.advance(7000);
  await switchAway(b);
  await b.sync();
  assert.ok(!JSON.stringify(b.syncBodies()).includes('Very private'));
  assert.equal(b.sentRows('pageVisit')[0].data.url, 'https://shop.example/item');
  assert.equal(b.sentRows('timeSpent')[0].data.title, '');
});

test('turning a privacy setting on reaches rows already queued', async () => {
  const { b, tab } = await run();
  await b.commit(tab.id, 'https://queue.example/page/deep', { title: 'Deep title' });
  await b.advance(7000);
  await switchAway(b);
  await b.message({ action: 'saveSettings', patch: { domainOnly: true } });
  const stored = JSON.stringify(b.storedRows());
  assert.ok(!stored.includes('Deep title') && !stored.includes('/page/deep'));
  await b.sync();
  assert.ok(!JSON.stringify(b.syncBodies()).includes('/page/deep'));
});

test('a row written by an older setting is redacted once more on the way out', async () => {
  const { b } = await run();
  b.storedRows();
  await b.message({ action: 'saveSettings', patch: { excludedDomains: ['gate.example'] } });
  b.killWorker();
  b.local.data.outbox = [{ id: 'x', eventId: 'e', type: 'pageVisit', timestamp: '2026-11-04T09:00:00.000Z', data: { url: 'https://gate.example/a?t=1', domain: 'gate.example', title: 'Gate' } }, { id: 'y', eventId: 'f', type: 'pageVisit', timestamp: '2026-11-04T09:00:00.000Z', data: { url: 'https://fine.example/a?t=1', domain: 'fine.example', title: 'Fine' } }];
  await b.boot();
  await b.sync();
  const sent = JSON.stringify(b.syncBodies());
  assert.ok(!sent.includes('gate.example'));
  assert.ok(sent.includes('https://fine.example/a"'));
});

test('an incognito tab object is never tracked even if one reaches the worker', async () => {
  const { b } = await run();
  const tab = b.addTab({ url: 'https://private.example/', title: 'Private', active: true });
  b.tab(tab.id).incognito = true;
  await b.activate(tab.id);
  await b.advance(7000);
  await b.sync();
  assert.ok(!JSON.stringify(b.syncBodies()).includes('private.example'));
});

test('Include on a subdomain of an excluded site says what covers it, and the list stays', async () => {
  const b = await startedBrowser();
  await b.message({ action: 'excludeSite', domain: 'example.com' });
  const reply = await b.message({ action: 'includeSite', domain: 'docs.example.com' });
  assert.equal(reply.ok, false);
  assert.equal(reply.coveredBy, 'example.com');
  assert.deepEqual(reply.settings.excludedDomains, ['example.com']);
  assert.equal((await b.message({ action: 'includeSite', domain: 'example.com' })).ok, true);
  assert.deepEqual((await b.message({ action: 'getSettings' })).settings.excludedDomains, []);
});

test('the exclusion after the last free place is refused, and a listed one still answers ok', async () => {
  const b = await startedBrowser();
  const full = Array.from({ length: 500 }, (_, i) => `site${i}.example`);
  await b.message({ action: 'saveSettings', patch: { excludedDomains: full } });
  const reply = await b.message({ action: 'excludeSite', domain: 'bank.example' });
  assert.deepEqual([reply.ok, reply.error], [false, 'too_many']);
  assert.equal((await b.message({ action: 'excludeSite', domain: 'site7.example' })).ok, true);
  assert.equal((await b.message({ action: 'getSettings' })).settings.excludedDomains.length, 500);
});

test('toggling domain-only adds no visit for a page never left', async () => {
  const b = await startedBrowser();
  const tab = await b.openTab({ url: 'about:blank', active: true });
  await b.commit(tab.id, 'https://a.example/page', { title: 'A' });
  await b.advance(6000);
  await b.message({ action: 'saveSettings', patch: { domainOnly: true } });
  await b.advance(6000);
  await b.message({ action: 'saveSettings', patch: { domainOnly: false } });
  await b.advance(6000);
  assert.equal(b.everRows('pageVisit').length, 1);
  assert.equal(b.session.data.liveState.segment.url, 'https://a.example/page');
});

test('Activity masks path parts that look like secrets and keeps readable ones', async () => {
  const { maskPath } = await import('../lib/sanitize.js');
  assert.equal(maskPath('/document/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit'), '/document/d/:token/edit');
  assert.equal(maskPath('/reset/a8f9c2e1b7d6e5f4a3b2'), '/reset/:id');
  assert.equal(maskPath('/j/84512345678'), '/j/:n');
  assert.equal(maskPath('/users/5f2b6c1e-2a3b-4c5d-8e9f-0123456789ab'), '/users/:id');
  assert.equal(maskPath('/blog/my-post-2024'), '/blog/my-post-2024');
  assert.equal(maskPath('/Hello-World-From-Prague-2026'), '/Hello-World-From-Prague-2026');
  assert.equal(maskPath('/orders/12345'), '/orders/12345');
});

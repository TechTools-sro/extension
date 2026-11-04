import test from 'node:test';
import assert from 'node:assert/strict';
import { startedBrowser, WINDOW_NONE } from './support/fake-browser.js';

async function browserWithTab() {
  const b = await startedBrowser();
  const tab = await b.openTab({ url: 'about:blank', active: true });
  return { b, tab };
}

const visits = (b, domain) => b.everRows('pageVisit').filter((row) => !domain || row.data.domain === domain);

test('a committed navigation in the focused tab is one visit with the contract fields', async () => {
  const { b, tab } = await browserWithTab();
  const committedAt = b.time;
  await b.commit(tab.id, 'https://a.example/page?x=1#y', { transitionType: 'typed', title: 'Page A' });
  const rows = visits(b);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].data, { url: 'https://a.example/page', domain: 'a.example', title: 'Page A', referrer: '', transition: 'typed', navKind: 'full', redirect: false });
  assert.equal(rows[0].timestamp, new Date(committedAt).toISOString());
  assert.match(rows[0].eventId, /^[0-9a-f-]{36}$/);
});

test('a page that never names itself still gets its visit after the settle time', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://notitle.example/', { complete: false });
  assert.equal(visits(b).length, 0);
  await b.advance(5100);
  assert.equal(visits(b).length, 1);
  assert.equal(visits(b)[0].data.title, '');
});

test('the visit survives a worker death during the settle time', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://slow.example/', { complete: false });
  b.killWorker();
  await b.advance(6000);
  await b.restartWorker();
  assert.equal(visits(b, 'slow.example').length, 1);
});

test('a worker restart does not repeat the visit of the page being read', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://once.example/', { title: 'Once' });
  await b.restartWorker();
  await b.advance(30000);
  await b.restartWorker();
  assert.equal(visits(b, 'once.example').length, 1);
});

test('only a client redirect sets the flag: a server redirect is the one commit of a real visit', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://r.example/', { transitionQualifiers: ['client_redirect'], title: 'R' });
  await b.advance(6000);
  await b.commit(tab.id, 'https://s.example/', { transitionQualifiers: ['server_redirect', 'from_address_bar'], transitionType: 'typed', title: 'S' });
  assert.equal(visits(b, 'r.example')[0].data.redirect, true);
  assert.equal(visits(b, 's.example')[0].data.redirect, false);
});

test('the same URL within 5 s in a tab counts once and after 5 s counts again', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://dup.example/', { title: 'Dup' });
  await b.advance(3000);
  await b.commit(tab.id, 'https://dup.example/', { transitionType: 'reload', title: 'Dup' });
  assert.equal(visits(b, 'dup.example').length, 1);
  await b.advance(6000);
  await b.commit(tab.id, 'https://dup.example/', { transitionType: 'reload', title: 'Dup' });
  const rows = visits(b, 'dup.example');
  assert.equal(rows.length, 2);
  assert.equal(rows[1].data.transition, 'reload');
});

test('referrer is the domain of the previous page in the tab, only for a followed link', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://search.example/results?q=private', { title: 'Results', transitionType: 'typed' });
  await b.advance(6000);
  await b.commit(tab.id, 'https://site.example/article', { title: 'Article' });
  await b.advance(6000);
  await b.commit(tab.id, 'https://site.example/next', { title: 'Next' });
  await b.advance(6000);
  await b.commit(tab.id, 'https://typed.example/', { title: 'Typed', transitionType: 'typed' });
  await b.advance(6000);
  await b.commit(tab.id, 'https://back.example/', { title: 'Back', transitionQualifiers: ['forward_back'] });
  assert.equal(visits(b, 'site.example')[0].data.referrer, 'search.example');
  assert.equal(visits(b, 'site.example')[1].data.referrer, '', 'same site is not a referrer');
  assert.equal(visits(b, 'typed.example')[0].data.referrer, '', 'typing an address has no referrer');
  assert.equal(visits(b, 'back.example')[0].data.referrer, '', 'back and forward have no referrer');
  assert.ok(!JSON.stringify(b.everRows()).includes('q=private'));
});

test('referrer comes from the opener tab on onCreated and on onCreatedNavigationTarget', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://source.example/list', { title: 'List' });
  const child = await b.openTab({ url: 'about:blank', active: true, openerTabId: tab.id });
  await b.commit(child.id, 'https://child.example/', { title: 'Child' });
  assert.equal(visits(b, 'child.example')[0].data.referrer, 'source.example');

  const target = b.addTab({ url: 'about:blank', active: false });
  await b.fire('webNavigation.onCreatedNavigationTarget', { sourceTabId: child.id, tabId: target.id, url: 'https://target.example/' });
  await b.commit(target.id, 'https://target.example/', { title: 'Target' });
  await b.activate(target.id);
  assert.equal(visits(b, 'target.example')[0].data.referrer, 'child.example');
});

test('a referrer from an excluded or a private page is not sent', async () => {
  const { b, tab } = await browserWithTab();
  await b.message({ action: 'excludeSite', domain: 'hidden.example' });
  await b.commit(tab.id, 'https://hidden.example/inbox', { title: 'Inbox', transitionType: 'typed' });
  await b.advance(6000);
  await b.commit(tab.id, 'https://public.example/', { title: 'Public' });
  await b.advance(6000);
  await b.commit(tab.id, 'http://192.168.1.10/admin', { title: 'Router' });
  await b.advance(6000);
  await b.commit(tab.id, 'https://after.example/', { title: 'After' });
  assert.equal(visits(b, 'public.example')[0].data.referrer, '');
  assert.equal(visits(b, 'after.example')[0].data.referrer, '');
});

test('SPA navigation is debounced per tab for 2 s, keeps the last URL and splits the time', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://app.example/start', { title: 'Start' });
  await b.advance(10000);
  await b.pushState(tab.id, 'https://app.example/a');
  await b.advance(500);
  await b.pushState(tab.id, 'https://app.example/b');
  await b.advance(500);
  await b.pushState(tab.id, 'https://app.example/c', { title: 'Route C' });
  await b.advance(1000);
  assert.equal(visits(b, 'app.example').length, 1, 'still inside the debounce');
  await b.advance(1100);
  const rows = visits(b, 'app.example');
  assert.equal(rows.length, 2);
  assert.equal(rows[1].data.url, 'https://app.example/c');
  assert.equal(rows[1].data.navKind, 'spa');
  assert.equal(rows[1].data.title, 'Route C');
  const times = b.everRows('timeSpent').map((r) => r.data.url);
  assert.equal(times[0], 'https://app.example/start');
  assert.ok(!times.includes('https://app.example/c'), 'the route still open has no row yet');
  assert.equal(b.session.data.liveState.segment.url, 'https://app.example/c');
});

test('a stream of history changes cannot postpone the visit forever', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://stream.example/0', { title: 'Zero' });
  await b.advance(6000);
  for (let i = 1; i <= 30; i += 1) {
    await b.pushState(tab.id, `https://stream.example/${i}`);
    await b.advance(1000);
  }
  const rows = visits(b, 'stream.example');
  assert.ok(rows.length >= 3 && rows.length <= 6, `got ${rows.length}`);
});

test('a history change that only touches the query is invisible and adds nothing', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://video.example/watch', { title: 'Video' });
  await b.advance(6000);
  for (let i = 0; i < 5; i += 1) {
    await b.pushState(tab.id, `https://video.example/watch?t=${i}`);
    await b.advance(7000);
  }
  assert.equal(visits(b, 'video.example').length, 1);
  assert.equal(b.everRows('timeSpent').length, 0, 'the time segment is not split either');
});

test('a fragment change is not a visit and does not split the time', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://doc.example/page', { title: 'Doc' });
  await b.advance(6000);
  await b.pushState(tab.id, 'https://doc.example/page#section-secret', { kind: 'fragment' });
  await b.advance(8000);
  await b.pushState(tab.id, 'https://doc.example/page#other-part', { kind: 'fragment' });
  await b.advance(8000);
  assert.equal(visits(b, 'doc.example').length, 1);
  assert.deepEqual(b.everRows('timeSpent'), []);
  assert.equal(b.session.data.liveState.segment.url, 'https://doc.example/page');
  assert.ok(!JSON.stringify(b.everRows()).includes('section-secret'));
  assert.ok(!JSON.stringify(b.session.data).includes('section-secret'));
});

test('a fragment right after the commit does not add a second visit', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://anchor.example/page', { complete: false });
  await b.pushState(tab.id, 'https://anchor.example/page#top', { kind: 'fragment' });
  await b.advance(6000);
  assert.equal(visits(b, 'anchor.example').length, 1);
  assert.equal(visits(b, 'anchor.example')[0].data.navKind, 'full');
});

test('the transition is remembered per tab and attached when the visit is finally written', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://front.example/', { title: 'Front' });
  const typedLater = await b.openTab({ url: 'about:blank', active: false });
  await b.commit(typedLater.id, 'https://held.example/', { title: 'Held', transitionType: 'form_submit' });
  await b.restartWorker();
  await b.advance(60000);
  await b.activate(typedLater.id);
  assert.equal(visits(b, 'held.example')[0].data.transition, 'form');
});

test('background tab: no row until it is first activated, then one visit at activation time', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://front.example/', { title: 'Front' });
  const background = await b.openTab({ url: 'about:blank', active: false, openerTabId: tab.id });
  await b.commit(background.id, 'https://later.example/read', { title: 'Later' });
  await b.advance(60000);
  assert.equal(visits(b, 'later.example').length, 0, 'opened but not seen');
  const activatedAt = b.time;
  await b.activate(background.id);
  const rows = visits(b, 'later.example');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].timestamp, new Date(activatedAt).toISOString());
  assert.equal(rows[0].data.title, 'Later');
  assert.equal(rows[0].data.referrer, 'front.example');
});

test('background tab: a page closed without ever being activated is never sent', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://front.example/', { title: 'Front' });
  const popunder = await b.openTab({ url: 'about:blank', active: false });
  await b.commit(popunder.id, 'https://popunder.example/ad', { title: 'Ad' });
  await b.advance(10000);
  await b.closeTab(popunder.id);
  await b.sync();
  assert.ok(!JSON.stringify(b.syncBodies()).includes('popunder.example'));
});

test('going back to a page through a new tab page is a new visit', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://again.example/', { title: 'Again', transitionType: 'typed' });
  await b.advance(6000);
  await b.commit(tab.id, 'chrome://newtab/', { transitionType: 'typed' });
  await b.advance(6000);
  await b.commit(tab.id, 'https://again.example/', { title: 'Again', transitionType: 'typed' });
  assert.equal(visits(b, 'again.example').length, 2);
});

test('tab return is a tab switch and not a visit', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://one.example/', { title: 'One' });
  const second = await b.openTab({ url: 'about:blank', active: true });
  await b.commit(second.id, 'https://two.example/', { title: 'Two' });
  for (let i = 0; i < 4; i += 1) {
    await b.advance(7000);
    await b.activate(tab.id);
    await b.advance(7000);
    await b.activate(second.id);
  }
  assert.equal(visits(b, 'one.example').length, 1);
  assert.equal(visits(b, 'two.example').length, 1);
  assert.equal(b.everRows('timeSpent').length, 8);
});

test('background reloads of a page already seen are not visits when you come back', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://dash.example/', { title: 'Dash' });
  const other = await b.openTab({ url: 'about:blank', active: true });
  await b.commit(other.id, 'https://other.example/', { title: 'Other' });
  for (let i = 0; i < 3; i += 1) {
    await b.advance(60000);
    await b.commit(tab.id, 'https://dash.example/', { transitionType: 'reload', title: 'Dash' });
  }
  await b.activate(tab.id);
  await b.advance(1000);
  assert.equal(visits(b, 'dash.example').length, 1);
});

test('a page reached while the window was unfocused is held until you look at it', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://before.example/', { title: 'Before' });
  await b.focus(WINDOW_NONE);
  await b.commit(tab.id, 'https://auto.example/', { title: 'Auto' });
  await b.advance(30000);
  assert.equal(visits(b, 'auto.example').length, 0);
  await b.focus(1);
  assert.equal(visits(b, 'auto.example').length, 1);
});

test('subframes and prerendering documents are ignored', async () => {
  const { b, tab } = await browserWithTab();
  await b.fire('webNavigation.onCommitted', { tabId: tab.id, frameId: 7, url: 'https://ads.example/frame', transitionType: 'auto_subframe', transitionQualifiers: [] });
  await b.fire('webNavigation.onCommitted', { tabId: tab.id, frameId: 0, url: 'https://pre.example/', transitionType: 'link', transitionQualifiers: [], documentLifecycle: 'prerender' });
  await b.fire('webNavigation.onHistoryStateUpdated', { tabId: tab.id, frameId: 3, url: 'https://ads.example/x', transitionType: 'link', transitionQualifiers: [] });
  await b.advance(6000);
  assert.deepEqual(visits(b), []);
});

test('a URL change seen only by tabs.onUpdated still moves the page', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://x.example/one', { title: 'One' });
  await b.advance(6000);
  b.tab(tab.id).url = 'https://x.example/two';
  await b.fire('tabs.onUpdated', tab.id, { url: 'https://x.example/two' }, { ...b.tab(tab.id) });
  await b.advance(2100);
  assert.equal(visits(b, 'x.example').length, 2);
  assert.equal(visits(b, 'x.example')[1].data.url, 'https://x.example/two');
  assert.equal(b.session.data.liveState.segment.url, 'https://x.example/two');
});

test('when tabs.onUpdated comes first, the commit still sets the real transition, once', async () => {
  const { b, tab } = await browserWithTab();
  b.tab(tab.id).url = 'https://order.example/';
  await b.fire('tabs.onUpdated', tab.id, { url: 'https://order.example/' }, { ...b.tab(tab.id) });
  await b.fire('webNavigation.onCommitted', { tabId: tab.id, frameId: 0, url: 'https://order.example/', transitionType: 'typed', transitionQualifiers: [], documentLifecycle: 'active' });
  await b.advance(6000);
  const rows = visits(b, 'order.example');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].data.transition, 'typed');
  assert.equal(rows[0].data.navKind, 'full');
});

test('a page left before it finished loading keeps its visit', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://slow.example/a', { complete: false });
  await b.advance(1000);
  await b.commit(tab.id, 'https://next.example/b', { title: 'B' });
  assert.equal(visits(b, 'slow.example').length, 1);
  assert.equal(visits(b, 'slow.example')[0].data.url, 'https://slow.example/a');
  assert.equal(visits(b, 'next.example').length, 1);
});

test('a page that rewrites its address while loading is still one visit, at the final address', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://spa.example/', { complete: false });
  await b.advance(500);
  await b.pushState(tab.id, 'https://spa.example/home');
  await b.advance(6000);
  assert.deepEqual(visits(b, 'spa.example').map((row) => row.data.url), ['https://spa.example/home']);
});

test('a page left for a non-web page before it finished loading keeps its visit', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://slow2.example/a', { complete: false });
  await b.advance(1000);
  await b.commit(tab.id, 'chrome://newtab/', { title: 'New Tab' });
  assert.equal(visits(b, 'slow2.example').length, 1);
});

test('a page that redirects itself at once keeps its visit while its events are still queued', async () => {
  const { b, tab } = await browserWithTab();
  const first = 'https://hop.example/first';
  const committed = { tabId: tab.id, frameId: 0, url: first, transitionType: 'typed', transitionQualifiers: [], documentLifecycle: 'active' };
  // Chrome's tab object is already on the next address when the first commit reaches the worker.
  tab.url = 'https://hop.example/after';
  await b.fire('tabs.onUpdated', tab.id, { status: 'loading', url: first }, { ...tab });
  await b.fire('webNavigation.onCommitted', committed);
  await b.fire('tabs.onUpdated', tab.id, { title: 'Redirecting' }, { ...tab, title: 'Redirecting' });
  await b.commit(tab.id, 'https://hop.example/after', { transitionQualifiers: ['client_redirect'], title: 'After' });
  await b.advance(6000);
  const rows = visits(b, 'hop.example').map((row) => [row.data.url, row.data.transition, row.data.redirect]);
  assert.deepEqual(rows, [[first, 'typed', false], ['https://hop.example/after', 'link', true]]);
});

test('a page that rewrites its address during load, with the tab ahead of the events, is one visit with its title and transition', async () => {
  const { b, tab } = await browserWithTab();
  await b.lagged(async () => {
    await b.commit(tab.id, 'https://app.example/pushload', { transitionType: 'typed', complete: false });
    await b.pushState(tab.id, 'https://app.example/pushload-a', { title: 'Push at load' });
  });
  await b.advance(6000);
  const rows = visits(b, 'app.example');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].data.url, 'https://app.example/pushload-a');
  assert.equal(rows[0].data.title, 'Push at load');
  assert.equal(rows[0].data.transition, 'typed');
});

test('a page that names itself after load waits for the title, and an untitled one for the settle time', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://late.example/page');
  assert.equal(visits(b, 'late.example').length, 0, 'status complete with no title does not write the row');
  await b.advance(1500);
  assert.equal(visits(b, 'late.example').length, 0);
  b.tab(tab.id).title = 'Late title';
  await b.fire('tabs.onUpdated', tab.id, { title: 'Late title' }, { ...b.tab(tab.id) });
  await b.advance(10);
  assert.deepEqual(visits(b, 'late.example').map((r) => r.data.title), ['Late title']);

  await b.commit(tab.id, 'https://never.example/page');
  await b.advance(1500);
  assert.equal(visits(b, 'never.example').length, 0);
  await b.advance(5000);
  assert.deepEqual(visits(b, 'never.example').map((r) => r.data.title), ['']);
});

test('a failed navigation is no visit and the error page earns no time, until the next commit', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://a.example/', { title: 'A' });
  await b.advance(6000);
  await b.failNavigation(tab.id, 'https://down.example/reset');
  await b.advance(30000);
  await b.fire('alarms.onAlarm', { name: 'mx-heartbeat' });
  assert.equal(visits(b, 'down.example').length, 0);
  assert.deepEqual(b.everRows('timeSpent').filter((r) => r.data.domain === 'down.example'), []);
  assert.equal(b.session.data.liveState.segment, null);

  await b.commit(tab.id, 'https://b.example/', { title: 'B' });
  await b.advance(6000);
  assert.equal(visits(b, 'b.example').length, 1);
  assert.equal(visits(b, 'b.example')[0].data.referrer, 'a.example', 'the page really left');
  assert.equal(b.session.data.liveState.segment.domain, 'b.example');
});

test('a failed navigation right after a load keeps the visit of the page it left', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://a.example/', { complete: false });
  await b.failNavigation(tab.id, 'https://down.example/reset');
  await b.advance(6000);
  assert.deepEqual(visits(b).map((r) => r.data.url), ['https://a.example/']);
});

test('net::ERR_ABORTED (Stop, a 204, a download) keeps tracking the page on screen', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://a.example/', { title: 'A' });
  await b.advance(6000);
  await b.failNavigation(tab.id, 'https://a.example/file.zip', 'net::ERR_ABORTED');
  assert.equal(b.session.data.liveState.segment.domain, 'a.example');
  await b.advance(5000);
  await b.activate(b.addTab({ url: 'https://other.example/' }).id);
  assert.deepEqual(b.everRows('timeSpent').filter((r) => r.data.domain === 'a.example').map((r) => r.data.duration), [11]);
  assert.equal(b.session.data.liveState.tabs[tab.id].failed, false);
});

test('back and forward are stored as other, on a commit and on a history event, so they stay in the totals', async () => {
  const { b, tab } = await browserWithTab();
  await b.commit(tab.id, 'https://a.example/typed', { transitionType: 'typed', title: 'A' });
  await b.advance(6000);
  await b.commit(tab.id, 'https://a.example/next', { title: 'Next' });
  await b.advance(6000);
  await b.commit(tab.id, 'https://a.example/typed', { transitionType: 'typed', transitionQualifiers: ['forward_back'], title: 'A' });
  await b.advance(6000);
  await b.commit(tab.id, 'https://a.example/again', { transitionType: 'reload', transitionQualifiers: ['forward_back'], title: 'Again' });
  await b.advance(6000);
  b.tab(tab.id).url = 'https://a.example/spa';
  await b.fire('webNavigation.onHistoryStateUpdated', { tabId: tab.id, frameId: 0, url: 'https://a.example/spa', transitionType: 'typed', transitionQualifiers: ['forward_back'] });
  await b.advance(6000);
  assert.deepEqual(visits(b).map((r) => r.data.transition), ['typed', 'link', 'other', 'other', 'other']);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeBrowser, RUNTIME_ID, startedBrowser } from './support/fake-browser.js';
import { isExtensionPage, isPairingPage, isTechtoolsContentScript } from '../lib/messages.js';

const OTHER_SITE = { id: RUNTIME_ID, url: 'https://evil.example/', origin: 'https://evil.example', frameId: 0, tab: { id: 9 } };
const FOREIGN_EXTENSION = { id: 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', url: 'chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz/page.html', origin: 'chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz' };
const PAGE_ACTIONS = ['status', 'summary', 'setPaused', 'syncNow', 'getSettings', 'saveSettings', 'excludeSite', 'includeSite', 'getId', 'copyId', 'rotateId', 'giveConsent', 'disableActivity', 'mailSeen', 'mailGone'];

const EXTENSION_ORIGIN = `chrome-extension://${RUNTIME_ID}`;

test('sender helpers accept the real senders and refuse lookalikes', () => {
  assert.equal(isExtensionPage({ id: RUNTIME_ID, origin: EXTENSION_ORIGIN, url: `${EXTENSION_ORIGIN}/options.html`, tab: { id: 1 } }, RUNTIME_ID, EXTENSION_ORIGIN), true, 'options runs in a tab');
  assert.equal(isExtensionPage({ id: RUNTIME_ID, origin: 'https://techtools.cz', url: 'https://techtools.cz/', tab: { id: 1 } }, RUNTIME_ID, EXTENSION_ORIGIN), false, 'a tab alone proves nothing');
  assert.equal(isExtensionPage({ id: RUNTIME_ID, url: `${EXTENSION_ORIGIN}/options.html` }, RUNTIME_ID, EXTENSION_ORIGIN), false, 'no origin, no trust');
  assert.equal(isExtensionPage(FOREIGN_EXTENSION, RUNTIME_ID, EXTENSION_ORIGIN), false);
  const app = { id: RUNTIME_ID, url: 'https://techtools.cz/tools/x', origin: 'https://techtools.cz', frameId: 0, tab: { id: 1 } };
  assert.equal(isTechtoolsContentScript(app, RUNTIME_ID), true);
  assert.equal(isTechtoolsContentScript({ ...app, frameId: 2 }, RUNTIME_ID), false, 'no subframes');
  assert.equal(isTechtoolsContentScript({ ...app, tab: undefined }, RUNTIME_ID), false);
  assert.equal(isTechtoolsContentScript({ ...app, origin: 'https://www.techtools.cz', url: 'https://www.techtools.cz/' }, RUNTIME_ID), false);
  assert.equal(isTechtoolsContentScript({ ...app, origin: 'https://techtools.cz.evil.example', url: 'https://techtools.cz.evil.example/' }, RUNTIME_ID), false);
  assert.equal(isTechtoolsContentScript({ ...app, origin: 'http://techtools.cz', url: 'http://techtools.cz/' }, RUNTIME_ID), false);
  assert.equal(isPairingPage({ url: 'https://techtools.cz/tools/magic-extension/app' }), true);
  assert.equal(isPairingPage({ url: 'https://techtools.cz/tools/magic-extension/app/' }), true);
  assert.equal(isPairingPage({ url: 'https://techtools.cz/tools/magic-extension/' }), false);
  assert.equal(isPairingPage({ url: 'https://techtools.cz/tools/magic-extension/application' }), false);
  assert.equal(isPairingPage({ url: 'https://evil.example/tools/magic-extension/app' }), false);
});

test('a content script on techtools.cz cannot use any popup or options action', async () => {
  const b = await startedBrowser();
  const id = b.local.data.userId;
  for (const action of PAGE_ACTIONS) {
    const reply = await b.message({ action, paused: true, domain: 'x.example', patch: { domainOnly: true } }, b.contentSender());
    assert.equal(reply, undefined, action);
  }
  assert.equal(b.local.data.isPaused, false);
  assert.equal(b.local.data.userId, id);
  assert.equal(b.local.data.settings.domainOnly, false);
});

test('a script on another site or a foreign extension gets nothing at all', async () => {
  const b = await startedBrowser();
  for (const sender of [OTHER_SITE, FOREIGN_EXTENSION]) {
    for (const action of [...PAGE_ACTIONS, 'getUserId']) {
      const reply = await b.message({ action, paused: true }, sender);
      assert.equal(reply, undefined, `${action} from ${sender.url}`);
    }
  }
  assert.equal(b.local.data.isPaused, false);
});

test('getUserId is allowed from an extension page as well', async () => {
  const b = await startedBrowser();
  const reply = await b.message({ action: 'getUserId' });
  assert.equal(reply.userId, b.local.data.userId);
});

test('the removed admin console actions get no reply from any sender', async () => {
  const b = await startedBrowser();
  for (const sender of [b.pageSender(), b.contentSender('https://techtools.cz/tools/calendar/')]) {
    for (const action of ['brainSync', 'brainRevoke', 'brainAllowed']) {
      assert.equal(await b.message({ action, unlockUrl: 'https://brain.techtools.cz/unlock?k=abc' }, sender), undefined, action);
    }
  }
  assert.ok(!b.requests.some((r) => r.url.includes('brain')));
});

test('unknown actions, prototype names and bad shapes get no reply', async () => {
  const b = await startedBrowser();
  for (const message of [{ action: 'toggleTracking' }, { action: 'setBrainToken', token: 'x' }, { action: 'getBrainToken' }, { action: 'forceSyncNow' }, { action: 'constructor' }, { action: '__proto__' }, { action: 7 }, {}, null, 'status']) {
    assert.equal(await b.message(message), undefined, JSON.stringify(message));
  }
});

test('getUserId is answered only on the board path', async () => {
  const b = await startedBrowser();
  const ok = await b.message({ action: 'getUserId' }, await b.openedPageSender());
  assert.equal(ok.userId, b.local.data.userId);
  for (const url of ['https://techtools.cz/', 'https://techtools.cz/tools/magic-extension/', 'https://techtools.cz/tools/calendar/']) {
    assert.deepEqual(await b.message({ action: 'getUserId' }, await b.openedPageSender(url)), { ok: false }, url);
  }
});

test('a page that rewrites its address to the board path with replaceState does not get the id', async () => {
  const b = await startedBrowser();
  const other = await b.openedPageSender('https://techtools.cz/tools/some-tool/');
  const rewritten = { ...other, url: 'https://techtools.cz/tools/magic-extension/app/' };
  assert.deepEqual(await b.message({ action: 'getUserId' }, rewritten), { ok: false });
  assert.deepEqual(await b.message({ action: 'getUserId' }, b.contentSender()), { ok: false }, 'no document at all');
});

test('the board document stays known over a worker restart', async () => {
  const b = await startedBrowser();
  const sender = await b.openedPageSender();
  await b.restartWorker();
  assert.equal((await b.message({ action: 'getUserId' }, sender)).userId, b.local.data.userId);
});

test('an update drops the stored throttle of the removed admin console sync', async () => {
  const b = new FakeBrowser();
  b.session.data.brainThrottle = { action: 'lock', at: 1 };
  await b.boot();
  assert.equal(b.session.data.brainThrottle, undefined);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { RUNTIME_ID, startedBrowser } from './support/fake-browser.js';
import { parseUnlockTicket } from '../lib/brain.js';
import { isExtensionPage, isPairingPage, isTechtoolsContentScript } from '../lib/messages.js';

const OTHER_SITE = { id: RUNTIME_ID, url: 'https://evil.example/', origin: 'https://evil.example', frameId: 0, tab: { id: 9 } };
const FOREIGN_EXTENSION = { id: 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', url: 'chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz/page.html', origin: 'chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz' };
const PAGE_ACTIONS = ['status', 'summary', 'setPaused', 'syncNow', 'getSettings', 'saveSettings', 'excludeSite', 'includeSite', 'getId', 'copyId', 'rotateId', 'giveConsent'];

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
    for (const action of [...PAGE_ACTIONS, 'getUserId', 'brainSync', 'brainRevoke', 'brainAllowed']) {
      const reply = await b.message({ action, paused: true, unlockUrl: 'https://brain.techtools.cz/unlock?k=abc' }, sender);
      assert.equal(reply, undefined, `${action} from ${sender.url}`);
    }
  }
  assert.equal(b.local.data.isPaused, false);
  assert.ok(!b.requests.some((r) => r.url.includes('brain')));
});

test('getUserId is allowed from an extension page as well', async () => {
  const b = await startedBrowser();
  const reply = await b.message({ action: 'getUserId' });
  assert.equal(reply.userId, b.local.data.userId);
});

test('an extension page cannot call the brain actions', async () => {
  const b = await startedBrowser();
  for (const action of ['brainSync', 'brainRevoke', 'brainAllowed']) {
    assert.equal(await b.message({ action, unlockUrl: 'https://brain.techtools.cz/unlock?k=abc' }), undefined, action);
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

test('parseUnlockTicket accepts only the fixed URL with the single k parameter', () => {
  assert.equal(parseUnlockTicket('https://brain.techtools.cz/unlock?k=abc-123'), 'abc-123');
  for (const url of [
    'https://evil.example/unlock?k=abc',
    'https://brain.techtools.cz.evil.example/unlock?k=abc',
    'http://brain.techtools.cz/unlock?k=abc',
    'https://brain.techtools.cz/other?k=abc',
    'https://brain.techtools.cz/unlock',
    'https://brain.techtools.cz/unlock?k=',
    'https://brain.techtools.cz/unlock?k=abc&next=https://evil.example/',
    'https://user:pw@brain.techtools.cz/unlock?k=abc',
    'https://brain.techtools.cz:8443/unlock?k=abc',
    'https://brain.techtools.cz/unlock?k=abc#frag',
    'not a url',
    null,
  ]) {
    assert.equal(parseUnlockTicket(url), null, String(url));
  }
});

test('brainSync fetches only the fixed URL, with credentials and no redirect following', async () => {
  const b = await startedBrowser();
  const bad = await b.message({ action: 'brainSync', unlockUrl: 'https://evil.example/steal' }, b.contentSender('https://techtools.cz/'));
  assert.deepEqual(bad, { ok: false, error: 'bad_url' });
  assert.equal(b.requests.length, 0);

  const good = await b.message({ action: 'brainSync', unlockUrl: 'https://brain.techtools.cz/unlock?k=ab%2Fc' }, b.contentSender('https://techtools.cz/'));
  assert.deepEqual(good, { ok: true });
  assert.equal(b.requests.length, 1);
  assert.equal(b.requests[0].url, 'https://brain.techtools.cz/unlock?k=ab%2Fc');
  assert.equal(b.requests[0].init.credentials, 'include');
  assert.equal(b.requests[0].init.redirect, 'manual');
  assert.equal(b.local.data.brainToken, undefined, 'the ticket is never stored');
  assert.ok(!JSON.stringify(b.local.data).includes('ab%2Fc') && !JSON.stringify(b.session.data).includes('ab%2Fc'));
});

test('brainRevoke calls the fixed lock URL and refuses any other', async () => {
  const b = await startedBrowser();
  const sender = b.contentSender('https://techtools.cz/');
  assert.deepEqual(await b.message({ action: 'brainRevoke', lockUrl: 'https://evil.example/lock' }, sender), { ok: false, error: 'bad_url' });
  assert.equal(b.requests.length, 0);
  assert.deepEqual(await b.message({ action: 'brainRevoke', lockUrl: 'https://brain.techtools.cz/lock' }, sender), { ok: true });
  assert.equal(b.requests[0].url, 'https://brain.techtools.cz/lock');
});

test('repeat brain calls are throttled, a change of direction is immediate', async () => {
  const b = await startedBrowser();
  const sender = b.contentSender('https://techtools.cz/');
  await b.message({ action: 'brainRevoke' }, sender);
  await b.message({ action: 'brainRevoke' }, sender);
  assert.equal(b.requests.length, 1);
  await b.message({ action: 'brainSync', unlockUrl: 'https://brain.techtools.cz/unlock?k=a' }, sender);
  assert.equal(b.requests.length, 2);
  b.time += 6 * 60000;
  await b.message({ action: 'brainSync', unlockUrl: 'https://brain.techtools.cz/unlock?k=a' }, sender);
  assert.equal(b.requests.length, 3);
});

test('storage is closed to content scripts', async () => {
  const b = await startedBrowser();
  await b.settle();
  assert.equal(b.local.accessLevel, 'TRUSTED_CONTEXTS');
  assert.equal(b.session.accessLevel, 'TRUSTED_CONTEXTS');
});

test('the 5 minute brain throttle survives a worker restart', async () => {
  const b = await startedBrowser();
  const locks = () => b.requests.filter((r) => r.url === 'https://brain.techtools.cz/lock').length;
  await b.message({ action: 'brainRevoke', lockUrl: 'https://brain.techtools.cz/lock' }, b.contentSender());
  await b.message({ action: 'brainRevoke', lockUrl: 'https://brain.techtools.cz/lock' }, b.contentSender());
  assert.equal(locks(), 1);
  await b.restartWorker();
  await b.message({ action: 'brainRevoke', lockUrl: 'https://brain.techtools.cz/lock' }, b.contentSender());
  assert.equal(locks(), 1);
  b.time += 5 * 60 * 1000;
  await b.message({ action: 'brainRevoke', lockUrl: 'https://brain.techtools.cz/lock' }, b.contentSender());
  assert.equal(locks(), 2);
});

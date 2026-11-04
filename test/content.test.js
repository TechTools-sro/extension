import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../content.js', import.meta.url), 'utf8');

async function runContent({ url, consented = true, tokenResponse = null, top = null, loadedFrom = null }) {
  const location = new URL(url);
  const posted = [];
  const messages = [];
  const fetches = [];
  const listeners = {};
  const documentListeners = {};
  const window = {
    location,
    postMessage: (data, origin) => posted.push({ data, origin }),
    addEventListener: (name, fn) => { listeners[name] = fn; },
  };
  window.top = top ?? window;
  const chrome = {
    runtime: {
      lastError: undefined,
      sendMessage(message, callback) {
        messages.push(message);
        const replies = {
          getUserId: consented ? { ok: true, userId: 'user_abc' } : { ok: false },
          brainAllowed: { ok: true, allowed: consented },
          brainSync: { ok: true },
          brainRevoke: { ok: true },
        };
        setImmediate(() => callback(replies[message.action]));
      },
    },
  };
  const fetch = async (path, init) => {
    fetches.push({ path, init });
    const { status, body } = tokenResponse ?? { status: 403, body: { lock_url: 'https://brain.techtools.cz/lock' } };
    return { status, json: async () => body };
  };
  const context = {
    window,
    document: { hidden: false, addEventListener: (name, fn) => { documentListeners[name] = fn; } },
    chrome,
    fetch,
    URL,
    performance: { getEntriesByType: () => [{ name: loadedFrom ?? url }] },
    Date,
    Promise,
    console,
  };
  vm.runInNewContext(SOURCE, context);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const plain = (value) => JSON.parse(JSON.stringify(value));
  return { get posted() { return plain(posted); }, get messages() { return plain(messages); }, get fetches() { return fetches.map(({ path, init }) => ({ path, init: plain(init) })); }, listeners, window };
}

test('board path: offers the id on load and on the ready ping, to the same origin only', async () => {
  const run = await runContent({ url: 'https://techtools.cz/tools/magic-extension/app/' });
  assert.deepEqual(run.posted, [{ data: { type: 'TRACKTOOLS_UID', uid: 'user_abc' }, origin: 'https://techtools.cz' }]);
  run.listeners.message({ isTrusted: true, source: run.window, origin: 'https://techtools.cz', data: { type: 'TRACKTOOLS_DASHBOARD_READY' } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(run.posted.length, 2);
});

test('board path: ignores a ping from another window, another origin or another type', async () => {
  const run = await runContent({ url: 'https://techtools.cz/tools/magic-extension/app/' });
  const before = run.posted.length;
  run.listeners.message({ source: {}, origin: 'https://techtools.cz', data: { type: 'TRACKTOOLS_DASHBOARD_READY' } });
  run.listeners.message({ source: run.window, origin: 'https://evil.example', data: { type: 'TRACKTOOLS_DASHBOARD_READY' } });
  run.listeners.message({ source: run.window, origin: 'https://techtools.cz', data: { type: 'OTHER' } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(run.posted.length, before);
});

test('the id is never offered off the board: landing page and other tools', async () => {
  for (const url of ['https://techtools.cz/tools/magic-extension/', 'https://techtools.cz/', 'https://techtools.cz/tools/calendar/', 'https://techtools.cz/tools/magic-extension/application']) {
    const run = await runContent({ url });
    assert.deepEqual(run.posted, [], url);
    assert.ok(!run.messages.some((m) => m.action === 'getUserId'), url);
    assert.equal(run.listeners.message, undefined, url);
  }
});

test('no consent: no id and no brain call', async () => {
  const run = await runContent({ url: 'https://techtools.cz/tools/magic-extension/app/', consented: false });
  assert.deepEqual(run.posted, []);
  assert.deepEqual(run.fetches, []);
});

test('another origin runs nothing even if the manifest were wrong', async () => {
  for (const url of ['https://evil.example/tools/magic-extension/app/', 'http://techtools.cz/tools/magic-extension/app/', 'http://localhost:3000/tools/magic-extension/app/']) {
    const run = await runContent({ url });
    assert.deepEqual(run.messages, [], url);
    assert.deepEqual(run.fetches, [], url);
  }
});

test('a subframe runs nothing', async () => {
  const run = await runContent({ url: 'https://techtools.cz/tools/magic-extension/app/', top: {} });
  assert.deepEqual(run.messages, []);
});

test('brain sync: an admin session relays the unlock URL to the worker', async () => {
  const run = await runContent({
    url: 'https://techtools.cz/tools/calendar/',
    tokenResponse: { status: 200, body: { ok: true, admin: true, unlock_url: 'https://brain.techtools.cz/unlock?k=abc', lock_url: 'https://brain.techtools.cz/lock' } },
  });
  assert.equal(run.fetches[0].path, '/shared-auth-api/brain-token');
  assert.equal(run.fetches[0].init.credentials, 'same-origin');
  assert.deepEqual(run.messages.at(-1), { action: 'brainSync', unlockUrl: 'https://brain.techtools.cz/unlock?k=abc' });
});

test('brain sync: no admin session relays the lock, and checks are throttled', async () => {
  const run = await runContent({ url: 'https://techtools.cz/' });
  assert.deepEqual(run.messages.at(-1), { action: 'brainRevoke', lockUrl: 'https://brain.techtools.cz/lock' });
  run.listeners.focus();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(run.fetches.length, 1);
});

test('the script holds no analytics code: no page URL, title or referrer is sent', () => {
  for (const banned of ['document.title', 'document.referrer', 'pageVisit', 'timeSpent', 'beforeunload', 'localhost', '127.0.0.1']) {
    assert.ok(!SOURCE.includes(banned), banned);
  }
});

test('the bridge goes by the address the document was loaded from, not the current one', async () => {
  const rewritten = await runContent({ url: 'https://techtools.cz/tools/magic-extension/app/', loadedFrom: 'https://techtools.cz/tools/some-tool/' });
  assert.deepEqual(rewritten.posted, []);
  assert.ok(!rewritten.messages.some((m) => m.action === 'getUserId'));
  const board = await runContent({ url: 'https://techtools.cz/tools/magic-extension/app/#overview' });
  assert.equal(board.posted.length, 1);
});

test('a synthetic ready event offers nothing', async () => {
  const run = await runContent({ url: 'https://techtools.cz/tools/magic-extension/app/' });
  run.listeners.message({ isTrusted: false, source: run.window, origin: 'https://techtools.cz', data: { type: 'TRACKTOOLS_DASHBOARD_READY' } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(run.posted.length, 1);
});

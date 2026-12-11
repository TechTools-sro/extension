import test from 'node:test';
import assert from 'node:assert/strict';
import { connectCloud, HELPER_URL } from '../lib/cloud-session.js';

const ID = 'test';
const POPUP = `chrome-extension://${ID}/popup.html`;

function fakeBrowser({ bridge = async (message) => (message.type === 'cloud-ping' ? { ready: true } : { status: 201, url: 'https://techtools.cz/tools/paste-share/view.html?p=a', expires: '2027-01-01T00:00:00Z' }) } = {}) {
  const tabs = new Map();
  const session = {};
  const created = [], messages = [], removed = [];
  let connect = null, nextId = 50;
  const browser = {
    runtime: { id: ID, getURL: path => `chrome-extension://${ID}/${path}`, onConnect: { addListener: fn => { connect = fn; } } },
    storage: { session: {
      get: async () => ({ ...session }),
      set: async items => Object.assign(session, items),
      remove: async key => { delete session[key]; },
    } },
    tabs: {
      create: async ({ url, active }) => { const tab = { id: nextId++, url, active, status: 'complete' }; tabs.set(tab.id, tab); created.push(tab); return tab; },
      get: async id => { if (!tabs.has(id)) throw new Error('no tab'); return { ...tabs.get(id) }; },
      remove: async id => { tabs.delete(id); removed.push(id); },
      sendMessage: async (id, message) => { messages.push([id, message]); return bridge(message); },
    },
  };
  function open(sender = { id: ID, url: POPUP }, name = 'tt-cloud') {
    const listeners = { message: [], disconnect: [] };
    const posted = [];
    const port = { name, sender, postMessage: m => posted.push(m),
      onMessage: { addListener: fn => listeners.message.push(fn) }, onDisconnect: { addListener: fn => listeners.disconnect.push(fn) } };
    connect(port);
    return { posted, send: async m => { await Promise.all(listeners.message.map(fn => fn(m))); }, close: () => listeners.disconnect.forEach(fn => fn()), listeners };
  }
  const api = connectCloud(browser, { delay: async () => {} });
  return { browser, open, created, messages, removed, tabs, session, api };
}

test('only the extension popup can open the Cloud port', () => {
  const b = fakeBrowser();
  for (const [sender, name] of [[{ id: 'other', url: POPUP }, 'tt-cloud'], [{ id: ID, url: `chrome-extension://${ID}/options.html` }, 'tt-cloud'],
    [{ id: ID, url: 'https://techtools.cz/', tab: { id: 1 } }, 'tt-cloud'], [{ id: ID, url: POPUP }, 'other']]) {
    const port = b.open(sender, name);
    assert.equal(port.listeners.message.length, 0, JSON.stringify(sender));
  }
});

test('Share opens the helper page in the background, sends one share message and closes the helper', async () => {
  const b = fakeBrowser();
  const port = b.open();
  await port.send({ view: 'share', seq: 1, account: 7, file: 9 });
  assert.deepEqual(b.created.map(t => [t.url, t.active]), [[HELPER_URL, false]]);
  const shares = b.messages.filter(([, m]) => m.type === 'cloud-share');
  assert.deepEqual(shares.map(([, m]) => m), [{ type: 'cloud-share', account: 7, file: 9 }]);
  assert.deepEqual(b.removed, [b.created[0].id]);
  assert.deepEqual(b.session, {}, 'the helper mark is gone');
  assert.deepEqual(port.posted, [{ seq: 1, status: 201, url: 'https://techtools.cz/tools/paste-share/view.html?p=a', expires: '2027-01-01T00:00:00Z' }]);
});

test('reads, downloads and malformed requests are not served by the worker', async () => {
  const b = fakeBrowser();
  const port = b.open();
  for (const request of [{ view: 'files', seq: 1, account: 7 }, { view: 'account', seq: 2 }, { view: 'download', seq: 3, account: 7, file: 9 },
    { view: 'share', seq: 4, account: '7', file: 9 }, { view: 'share', seq: 5, account: 7, file: 0 }, { view: 'share', account: 7, file: 9 }, { view: 'ping' }]) {
    await port.send(request);
  }
  assert.equal(b.created.length, 0);
  assert.deepEqual(port.posted, []);
});

test('a helper that never answers gives up with 503 and is still closed', async () => {
  const b = fakeBrowser({ bridge: async () => null });
  const port = b.open();
  await port.send({ view: 'share', seq: 1, account: 7, file: 9 });
  assert.deepEqual(port.posted, [{ seq: 1, status: 503, url: undefined, expires: undefined }]);
  assert.equal(b.messages.filter(([, m]) => m.type === 'cloud-share').length, 0, 'no share without a ready helper');
  assert.deepEqual(b.removed, [b.created[0].id]);
});

test('after a worker restart only helper tabs it marked are closed', async () => {
  const b = fakeBrowser();
  const mine = await b.browser.tabs.create({ url: HELPER_URL, active: false });
  const users = await b.browser.tabs.create({ url: HELPER_URL, active: true });
  const moved = await b.browser.tabs.create({ url: 'https://techtools.cz/tools/mail/', active: false });
  b.session['cloud-helper-' + mine.id] = true;
  b.session['cloud-helper-' + moved.id] = true;
  await b.api.sweep();
  assert.deepEqual(b.removed, [mine.id]);
  assert.ok(b.tabs.has(users.id) && b.tabs.has(moved.id));
  assert.deepEqual(b.session, {});
});

const UPLOADER = `chrome-extension://${ID}/upload.html`;

test('only the uploader page can open the upload port, and the popup port cannot upload', async () => {
  const b = fakeBrowser();
  for (const [sender, name] of [[{ id: ID, url: POPUP }, 'tt-cloud-upload'], [{ id: 'other', url: UPLOADER }, 'tt-cloud-upload'],
    [{ id: ID, url: UPLOADER + '?x' }, 'tt-cloud-upload'], [{ id: ID, url: UPLOADER }, 'tt-cloud']]) {
    assert.equal(b.open(sender, name).listeners.message.length, 0, JSON.stringify([sender, name]));
  }
  const popup = b.open();
  await popup.send({ view: 'reserve', seq: 1, account: 7, name: 'a', size: 1, key: 'k'.repeat(36) });
  assert.equal(b.created.length, 0);
});

test('one helper page serves a whole upload batch and closes when the batch is done', async () => {
  const b = fakeBrowser({ bridge: async m => (m.type === 'cloud-ping' ? { ready: true } : { status: 200, file: { id: 41, size: 6, uploaded: 6, complete: true } }) });
  const port = b.open({ id: ID, url: UPLOADER }, 'tt-cloud-upload');
  await port.send({ view: 'reserve', seq: 1, account: 7, name: 'a.pdf', size: 6, key: 'k'.repeat(36) });
  await port.send({ view: 'chunk', seq: 2, account: 7, file: 41, offset: 0, data: 'AAAA' });
  await port.send({ view: 'chunk', seq: 3, account: 7, file: 'x', offset: 0, data: 'AAAA' });
  assert.equal(b.created.length, 1, 'the helper is reused');
  const sent = b.messages.filter(([, m]) => m.type !== 'cloud-ping').map(([, m]) => m);
  assert.deepEqual(sent, [{ type: 'cloud-reserve', account: 7, name: 'a.pdf', size: 6, key: 'k'.repeat(36) },
    { type: 'cloud-chunk', account: 7, file: 41, offset: 0, data: 'AAAA' }]);
  assert.deepEqual(port.posted.map(r => r.seq), [1, 2]);
  assert.deepEqual(port.posted[1], { seq: 2, status: 200, code: null, file: { id: 41, size: 6, uploaded: 6, complete: true } });
  await port.send({ view: 'done' });
  assert.deepEqual(b.removed, [b.created[0].id]);
  assert.deepEqual(b.session, {});
});

test('a closed uploader closes its helper page', async () => {
  const b = fakeBrowser({ bridge: async m => (m.type === 'cloud-ping' ? { ready: true } : { status: 201, file: { id: 41, size: 6, uploaded: 0, complete: false } }) });
  const port = b.open({ id: ID, url: UPLOADER }, 'tt-cloud-upload');
  await port.send({ view: 'reserve', seq: 1, account: 7, name: 'a.pdf', size: 6, key: 'k'.repeat(36) });
  port.close();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(b.removed, [b.created[0].id]);
});

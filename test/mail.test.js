import test from 'node:test';
import assert from 'node:assert/strict';
import { activeMailbox, badgeCount, formatMailDate, shapeMessages, unreadFor } from '../lib/mail.js';
import { composeBadge } from '../lib/badge.js';
import { FakeBrowser, startedBrowser } from './support/fake-browser.js';

const LIST = {
  folder: 'INBOX',
  messages: Array.from({ length: 14 }, (_, i) => ({
    uid: 100 - i, seq: 50 - i, subject: i === 3 ? 'Line\r\nbreak\u0000' : `Subject ${i}`, size: 999, seen: i % 2 === 0,
    from: [{ name: i === 1 ? '' : `Sender ${i}`, email: `s${i}@example.com` }], to: [{ name: 'Me', email: 'me@techtools.cz' }],
    date: '2026-12-11T08:00:00Z', attachments: [{ name: 'secret.pdf' }], body: 'never', html: '<b>never</b>', preview: 'never',
  })),
};

test('the mail list keeps ten rows of sender, subject, date and unread mark, nothing else', () => {
  const rows = shapeMessages(LIST);
  assert.equal(rows.length, 10);
  assert.deepEqual(rows[0], { uid: 100, from: 'Sender 0', email: 's0@example.com', subject: 'Subject 0', date: '2026-12-11T08:00:00Z', unread: false });
  assert.equal(rows[1].from, 's1@example.com', 'an empty name falls back to the address');
  assert.equal(rows[1].unread, true);
  assert.equal(rows[3].subject, 'Line break', 'control characters are flattened');
  for (const row of rows) assert.deepEqual(Object.keys(row).sort(), ['date', 'email', 'from', 'subject', 'uid', 'unread']);
  assert.ok(!JSON.stringify(rows).includes('never') && !JSON.stringify(rows).includes('secret'));
});

test('malformed mail answers give no rows or drop the bad ones', () => {
  assert.equal(shapeMessages(null), null);
  assert.equal(shapeMessages({ messages: 'x' }), null);
  const rows = shapeMessages({ messages: [{ uid: 0 }, { uid: '5' }, null, { uid: 7, from: 'x', subject: 42, date: 'not a date' }] });
  assert.deepEqual(rows, [{ uid: 7, from: '', email: '', subject: '', date: '', unread: false }]);
  assert.equal(shapeMessages({ messages: [{ uid: 1, from: [{ name: 'x'.repeat(500) }], subject: 'y'.repeat(900) }] })[0].from.length, 120);
});

test('the unread count belongs to the mailbox the list shows', () => {
  const data = { counts: { 'a@techtools.cz': 4, 'b@techtools.cz': 9 }, drafts: {}, active: 'b@techtools.cz' };
  assert.equal(unreadFor(data, 'a@techtools.cz'), 4);
  assert.equal(unreadFor(data, null), 9);
  assert.equal(unreadFor({ counts: { 'a@techtools.cz': -1 } }, 'a@techtools.cz'), null);
  assert.equal(unreadFor({ counts: { 'a@techtools.cz': '3' } }, 'a@techtools.cz'), null);
  assert.equal(unreadFor({}, 'a@techtools.cz'), null);
  assert.equal(unreadFor(null, 'a@techtools.cz'), null);
});

test('only a signed-in session with a plain address names a mailbox', () => {
  assert.equal(activeMailbox({ authenticated: true, active: 'Jan@TechTools.cz' }), 'jan@techtools.cz');
  for (const session of [{ authenticated: false, active: 'a@techtools.cz' }, { authenticated: true }, { authenticated: true, active: 'a@b/c' }, { authenticated: 'yes', active: 'a@techtools.cz' }, null]) {
    assert.equal(activeMailbox(session), null);
  }
});

test('badge text and priority: a warning beats the unread count, the count beats the pause mark', () => {
  assert.equal(badgeCount(0), '');
  assert.equal(badgeCount(7), '7');
  assert.equal(badgeCount(120), '99+');
  assert.equal(badgeCount(-3), '');
  assert.deepEqual(composeBadge({ activity: '!', mail: 4 }), { text: '!', color: '#ffb454' });
  assert.deepEqual(composeBadge({ activity: 'II', mail: 4 }), { text: '4', color: '#3b82f6' });
  assert.deepEqual(composeBadge({ activity: 'II', mail: 0 }), { text: 'II', color: '#ffb454' });
  assert.deepEqual(composeBadge({}), { text: '', color: null });
});

test('mail dates read as a time today and a day otherwise', () => {
  const now = new Date('2026-12-11T15:00:00');
  assert.match(formatMailDate('2026-12-11T09:05:00', 'en', now), /9:05/);
  assert.match(formatMailDate('2026-12-02T09:05:00', 'en', now), /Dec/);
  assert.match(formatMailDate('2025-12-02T09:05:00', 'en', now), /2025/);
  assert.equal(formatMailDate('nope', 'en', now), '');
});

function mailServer(b, unseen) {
  b.server = async (request) => {
    if (request.url === 'https://techtools.cz/mail-api/unseen') return unseen();
    return b.defaultServer(request);
  };
}

test('the popup starts the unread watch, the alarm polls the count and a sign-out stops it', async () => {
  const b = new FakeBrowser();
  await b.boot();
  let reply = { status: 200, body: { counts: { 'me@techtools.cz': 3 }, active: 'me@techtools.cz' } };
  mailServer(b, async () => new Response(JSON.stringify(reply.body), { status: reply.status }));
  assert.deepEqual(await b.message({ action: 'mailSeen', count: 5 }), { ok: true });
  assert.equal(b.badgeText, '5');
  assert.equal(b.local.data.mailWatch, true);
  assert.ok(b.alarms.has('tt-mail'));
  assert.ok(!JSON.stringify(b.local.data).includes('me@techtools.cz'), 'no address is stored');
  await b.fire('alarms.onAlarm', { name: 'tt-mail' });
  assert.equal(b.badgeText, '3');
  const polled = b.requests.filter((r) => r.url.endsWith('/mail-api/unseen'));
  assert.equal(polled.length, 1);
  assert.equal(polled[0].init.credentials, 'include');
  reply = { status: 503, body: {} };
  await b.fire('alarms.onAlarm', { name: 'tt-mail' });
  assert.equal(b.badgeText, '3', 'a server hiccup keeps the last count');
  reply = { status: 401, body: { code: 'MAIL_AUTH_REQUIRED' } };
  await b.fire('alarms.onAlarm', { name: 'tt-mail' });
  assert.equal(b.badgeText, '');
  assert.equal(b.local.data.mailWatch, undefined);
  assert.ok(!b.alarms.has('tt-mail'), 'no polling after sign-out');
});

test('without a watch the mail alarm does nothing, and the popup can end the watch', async () => {
  const b = new FakeBrowser();
  await b.boot();
  mailServer(b, async () => assert.fail('no poll without a watch'));
  await b.fire('alarms.onAlarm', { name: 'tt-mail' });
  await b.message({ action: 'mailSeen', count: 2 });
  assert.deepEqual(await b.message({ action: 'mailSeen', count: '2' }), { ok: false, error: 'count' });
  assert.deepEqual(await b.message({ action: 'mailGone' }), { ok: true });
  assert.equal(b.badgeText, '');
  assert.ok(!b.alarms.has('tt-mail'));
});

test('an Activity warning outranks the unread count and the count survives a worker restart', async () => {
  const b = await startedBrowser();
  await b.message({ action: 'mailSeen', count: 8 });
  assert.equal(b.badgeText, '8');
  await b.restartWorker();
  await b.settle();
  assert.equal(b.badgeText, '8');
  await b.revoke(['tabs']);
  assert.equal(b.badgeText, '!');
});

test('the Mail tab writes text only, links through the validated deep link and stores nothing it shows', async () => {
  const { readFileSync } = await import('node:fs');
  const js = readFileSync(new URL('../popup-mail.js', import.meta.url), 'utf8');
  assert.ok(!/storage\./.test(js), 'no storage access from the Mail tab');
  assert.match(js, /const href = mailMessageUrl\(mailbox, FOLDER, message\.uid\);\n  if \(!href\) return null;/);
  assert.match(js, /link\.rel = 'noopener noreferrer'/);
  assert.match(js, /send\('mailSeen', \{ count \}\)/);
  assert.ok(!/\/mail-api\/messages\/\d|\/body|\/raw|\/source/.test(js), 'no message body is fetched');
  assert.equal([...js.matchAll(/method: 'POST'/g)].length, 1, 'the sign-on is the only write');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyUrl, cleanTitle, isExcluded, isPrivateHost, localDate, localDateDaysBack, mapTransition, maskId, normalizeDomainInput, parseWebUrl, redactRow,
} from '../lib/sanitize.js';
import { DEFAULT_SETTINGS, newUserId, normalizeSettings } from '../lib/settings.js';

const settings = (patch = {}) => normalizeSettings(patch);

test('parseWebUrl keeps origin and path and drops query, fragment and userinfo', () => {
  const parsed = parseWebUrl('https://me:hunter2@Example.com:8443/a/b?token=abc#frag');
  assert.deepEqual(parsed, { origin: 'https://example.com:8443', url: 'https://example.com:8443/a/b', domain: 'example.com' });
});

test('parseWebUrl refuses everything that is not http or https', () => {
  for (const url of ['file:///home/me/tax.pdf', 'chrome://settings', 'chrome-extension://abc/popup.html', 'about:blank', 'data:text/html,x', 'javascript:alert(1)', 'ftp://example.com/a', 'view-source:https://a.example/', '', null, undefined, 'not a url']) {
    assert.equal(parseWebUrl(url), null, String(url));
  }
});

test('parseWebUrl caps the URL at 2048 characters', () => {
  const parsed = parseWebUrl(`https://example.com/${'a'.repeat(5000)}`);
  assert.equal(parsed.url.length, 2048);
});

test('isPrivateHost covers loopback, RFC1918, link local, CGNAT, IPv6 and intranet names', () => {
  for (const host of ['localhost', 'foo.localhost', '127.0.0.1', '127.5.5.5', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.1.1', '100.64.0.1', '0.0.0.0', 'nas', 'printer.local', 'wiki.internal', 'router.lan', 'pc.home.arpa', 'app.corp', '[::1]', '[fe80::1]', '[fd12:3456::1]', '[::ffff:7f00:1]', '[::ffff:c0a8:101]']) {
    assert.equal(isPrivateHost(host), true, host);
  }
  for (const host of ['example.com', '8.8.8.8', '172.32.0.1', '192.169.0.1', '100.128.0.1', 'localhost.example.com', '[2606:4700:4700::1111]', '[::ffff:808:808]']) {
    assert.equal(isPrivateHost(host), false, host);
  }
});

test('a numeric form of a private address is caught after URL normalisation', () => {
  assert.equal(classifyUrl('http://2130706433/admin', settings()).status, 'private');
  assert.equal(classifyUrl('http://0x7f.1/admin', settings()).status, 'private');
});

test('normalizeDomainInput accepts hosts and URLs and refuses junk', () => {
  assert.equal(normalizeDomainInput('https://www.Example.com/path?x=1'), 'example.com');
  assert.equal(normalizeDomainInput('Mail.Google.com'), 'mail.google.com');
  assert.equal(normalizeDomainInput('*.example.org'), 'example.org');
  for (const bad of ['', '   ', 'exa mple.com', 'http://', null]) assert.equal(normalizeDomainInput(bad), null, String(bad));
});

test('isExcluded matches the domain and its subdomains and not lookalikes', () => {
  assert.equal(isExcluded('example.com', ['example.com']), true);
  assert.equal(isExcluded('mail.example.com', ['example.com']), true);
  assert.equal(isExcluded('notexample.com', ['example.com']), false);
  assert.equal(isExcluded('example.com.evil.net', ['example.com']), false);
});

test('classifyUrl applies the private and exclusion gates and the domain-only setting', () => {
  assert.deepEqual(classifyUrl('https://a.example/x?q=1', settings()), { status: 'ok', url: 'https://a.example/x', domain: 'a.example' });
  assert.equal(classifyUrl('http://192.168.1.1/', settings()).status, 'private');
  assert.equal(classifyUrl('http://192.168.1.1/', settings({ skipPrivateHosts: false })).status, 'ok');
  assert.equal(classifyUrl('https://a.example/', settings({ excludedDomains: ['a.example'] })).status, 'excluded');
  assert.equal(classifyUrl('https://a.example/deep/page?x=1', settings({ domainOnly: true })).url, 'https://a.example/');
  assert.equal(classifyUrl('file:///a', settings()).status, 'unsupported');
});

test('cleanTitle blanks an address shown as a title, because it holds the query', () => {
  const raw = 'https://shop.example/reset?token=abc';
  assert.equal(cleanTitle('shop.example/reset?token=abc', raw), '');
  assert.equal(cleanTitle(raw, raw), '');
  assert.equal(cleanTitle('https://other.example/?t=1', raw), '');
  assert.equal(cleanTitle('shop.example', raw), '');
  assert.equal(cleanTitle('Reset your password', raw), 'Reset your password');
});

test('cleanTitle blanks a title that repeats the query or the fragment, even with an IDN host', () => {
  assert.equal(cleanTitle('h\u00e1\u010dek.example/reset?token=abc', new URL('https://h\u00e1\u010dek.example/reset?token=abc').href), '');
  assert.equal(cleanTitle('Page #secret-part', 'https://a.example/page#secret-part'), '');
  assert.equal(cleanTitle('Page 2', 'https://a.example/page?p=2#top'), 'Page 2');
});

test('cleanTitle removes control characters and caps the length', () => {
  assert.equal(cleanTitle('a\tb\u0000c\n', 'https://x.example/'), 'a b c');
  assert.equal(cleanTitle('x'.repeat(900), 'https://x.example/').length, 512);
  assert.equal(cleanTitle(undefined, ''), '');
});

test('redactRow enforces every setting on a stored row', () => {
  const row = { type: 'pageVisit', data: { url: 'https://a.example/p?q=1', domain: 'a.example', title: 'Page', referrer: 'b.example' } };
  assert.equal(redactRow(row, settings()).data.url, 'https://a.example/p');
  assert.equal(redactRow(row, settings({ sendTitles: false })).data.title, '');
  assert.deepEqual(redactRow(row, settings({ domainOnly: true })).data.url, 'https://a.example/');
  assert.equal(redactRow(row, settings({ domainOnly: true })).data.title, '');
  assert.equal(redactRow(row, settings({ excludedDomains: ['a.example'] })), null);
  assert.equal(redactRow(row, settings({ excludedDomains: ['b.example'] })).data.referrer, '');
  assert.equal(redactRow({ ...row, data: { ...row.data, referrer: '10.0.0.1' } }, settings()).data.referrer, '');
  assert.equal(redactRow({ ...row, data: { ...row.data, referrer: 'a.example' } }, settings()).data.referrer, '');
  assert.equal(redactRow({ type: 'domainDay', data: { domain: 'a.example' } }, settings({ excludedDomains: ['a.example'] })), null);
  const daily = { type: 'dailyStats', data: { date: '2026-11-04' } };
  assert.equal(redactRow(daily, settings({ excludedDomains: ['a.example'] })), daily);
});

test('maskId never shows the middle of an id', () => {
  const masked = maskId('user_0123456789abcdef0123456789abcdef');
  assert.equal(masked, 'user_...cdef');
  assert.equal(maskId('short'), 'sh...');
  assert.equal(maskId(null), '');
});

test('newUserId is user_ plus 32 lowercase hex characters from getRandomValues', () => {
  const ids = new Set(Array.from({ length: 200 }, () => newUserId()));
  assert.equal(ids.size, 200);
  for (const id of ids) assert.match(id, /^user_[0-9a-f]{32}$/);
  let called = 0;
  const id = newUserId({ getRandomValues: (bytes) => { called += 1; bytes.fill(255); } });
  assert.equal(called, 1);
  assert.equal(id, `user_${'f'.repeat(32)}`);
});

test('normalizeSettings keeps defaults, refuses non-booleans and cleans the exclusion list', () => {
  assert.deepEqual(normalizeSettings(undefined), { ...DEFAULT_SETTINGS, excludedDomains: [] });
  const out = normalizeSettings({ domainOnly: 'yes', sendTitles: false, excludedDomains: ['https://www.a.example/x', 'a.example', 'not valid', 7] });
  assert.equal(out.domainOnly, false);
  assert.equal(out.sendTitles, false);
  assert.deepEqual(out.excludedDomains, ['a.example']);
});

test('localDate uses the local calendar and localDateDaysBack crosses months', () => {
  const t = new Date(2026, 10, 3, 0, 30).getTime();
  assert.equal(localDate(t), '2026-11-03');
  assert.equal(localDateDaysBack(t, 6), '2026-10-28');
});

test('mapTransition covers the contract values', () => {
  const map = { typed: 'typed', link: 'link', reload: 'reload', auto_bookmark: 'bookmark', form_submit: 'form', generated: 'generated', keyword: 'generated', start_page: 'other', auto_subframe: 'other' };
  for (const [from, to] of Object.entries(map)) assert.equal(mapTransition(from), to);
});

test('cleanTitle drops every form of the address Chrome shows as a title, and keeps real titles', () => {
  const cases = [
    ['leak.test:4711/notitle?q=a b&token=SECRET VALUE', 'http://leak.test:4711/notitle?q=a%20b&token=SECRET%20VALUE'],
    ['secure2.test:8443/notitle?q=a b&token=SECRET VALUE', 'https://secure2.test:8443/notitle?q=a%20b&token=SECRET%20VALUE'],
    ['münchen.test/notitle?q=a b', 'http://xn--mnchen-3ya.test/notitle?q=a%20b'],
    ['münchen.test/notitle?q=a b', 'https://xn--mnchen-3ya.test/notitle?q=a%20b'],
    ['leak.test:4711/notitle?token=café', 'http://leak.test:4711/notitle?token=caf%C3%A9'],
    ['example.com./x?q=a b', 'https://example.com./x?q=a%20b'],
    ['127.0.0.1:4711/search?q=a b', 'http://127.0.0.1:4711/search?q=a%20b'],
  ];
  for (const [title, url] of cases) assert.equal(cleanTitle(title, url), '', title);
  assert.equal(cleanTitle('Inbox (3) - user@example.com', 'https://example.com/mail'), 'Inbox (3) - user@example.com');
  assert.equal(cleanTitle('example.com - the best site', 'https://example.com/'), 'example.com - the best site');
  assert.equal(cleanTitle('Report 10:30', 'https://example.com/report'), 'Report 10:30');
});

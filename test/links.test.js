import test from 'node:test';
import assert from 'node:assert/strict';
import { cloudDownloadUrl, mailMessageUrl, pasteShareUrl, techtoolsUrl, toolUrl } from '../lib/links.js';

test('techtoolsUrl accepts plain techtools.cz paths only', () => {
  assert.equal(techtoolsUrl('/tools/mail/'), 'https://techtools.cz/tools/mail/');
  assert.equal(techtoolsUrl('https://techtools.cz/tools/qr-generator/'), 'https://techtools.cz/tools/qr-generator/');
  for (const raw of ['https://evil.example/', '//evil.example/', '/\\evil.example', 'http://techtools.cz/', 'https://techtools.cz.evil.example/',
    'https://www.techtools.cz/', 'https://obce.techtools.cz/', 'https://user:pw@techtools.cz/', 'https://techtools.cz:8443/', 'javascript:alert(1)',
    'data:text/html,x', 'tools/mail/', '/tools/mail/#x', '/tools/mail/?q=1', '', null, 7, {}, '/' + 'a'.repeat(3000)]) {
    assert.equal(techtoolsUrl(raw), null, String(raw).slice(0, 60));
  }
  assert.equal(techtoolsUrl('/tools/mail/?q=1', { allowQuery: true }), 'https://techtools.cz/tools/mail/?q=1');
});

test('toolUrl allows a tool page and nothing outside /tools/', () => {
  assert.equal(toolUrl('/tools/screen-share/'), 'https://techtools.cz/tools/screen-share/');
  assert.equal(toolUrl('./tools/x/'), null, 'the catalog already strips the dot');
  assert.equal(toolUrl('/tools/pdf-editor/index.html'), 'https://techtools.cz/tools/pdf-editor/index.html');
  assert.equal(toolUrl('/tools/empire-conquest/frontend/'), 'https://techtools.cz/tools/empire-conquest/frontend/');
  for (const raw of ['/', '/shared-auth-api/logout', '/tools/../shared-auth-api/me', '/tools/%2e%2e/x/', '/tools/x/y/z', '/tools/X/',
    '/tools/mail/?mailbox=a', 'https://saldo.techtools.cz/', 'https://stream.techtools.cz/', '/tools/x', '/tools/x/.hidden', '/tools/x/a.js', '/tools/x/y/z/']) {
    assert.equal(toolUrl(raw), null, raw);
  }
});

test('the Mail deep link names the mailbox, folder and uid, and refuses anything odd', () => {
  assert.equal(mailMessageUrl('Jan.Novak@techtools.cz', 'INBOX', 42), 'https://techtools.cz/tools/mail/?mailbox=jan.novak%40techtools.cz&folder=INBOX&uid=42');
  assert.equal(mailMessageUrl('a@techtools.cz', 'Archiv&AWE-', 7), 'https://techtools.cz/tools/mail/?mailbox=a%40techtools.cz&folder=Archiv%26AWE-&uid=7');
  for (const args of [['a@techtools.cz', 'INBOX', 0], ['a@techtools.cz', 'INBOX', 1.5], ['a@techtools.cz', 'INBOX', '42'], ['a@techtools.cz', '', 1],
    ['not an address', 'INBOX', 1], ['a@b/c', 'INBOX', 1], [null, 'INBOX', 1], ['a@techtools.cz', 'x'.repeat(201), 1]]) {
    assert.equal(mailMessageUrl(...args), null, JSON.stringify(args));
  }
});

test('the download address is built from two positive integers only', () => {
  assert.equal(cloudDownloadUrl(9, 7), 'https://techtools.cz/cloud-space-api/files/9/download?expected_account_id=7');
  for (const args of [[0, 7], [9, 0], ['9', 7], [9, '7'], [-1, 7], [9.5, 7], [Number.MAX_SAFE_INTEGER + 2, 7]]) assert.equal(cloudDownloadUrl(...args), null);
});

test('a Paste Share link must be the viewer on techtools.cz with one id', () => {
  const ok = 'https://techtools.cz/tools/paste-share/view.html?p=Ab_9-x';
  assert.equal(pasteShareUrl(ok), ok);
  for (const raw of [ok + '&x=1', ok + '#f', 'https://evil.example/tools/paste-share/view.html?p=a', 'https://techtools.cz/tools/paste-share/view.html?p=',
    'https://techtools.cz/tools/paste-share/view.html?p=a b', 'javascript:1', null]) {
    assert.equal(pasteShareUrl(raw), null, String(raw));
  }
});

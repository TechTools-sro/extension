import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileKind, formatDate, formatSize, shapeAccount, shapeFiles, shareable, splitName, uploadShare, SHARE_MAX_BYTES } from '../lib/cloud-format.js';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const MiB = 1024 ** 2;

test('file names keep their extension visible apart from the truncated stem', () => {
  assert.deepEqual(splitName('Faktura za listopad.pdf'), { stem: 'Faktura za listopad', ext: '.pdf' });
  assert.deepEqual(splitName('archive.tar.gz'), { stem: 'archive.tar', ext: '.gz' });
  assert.deepEqual(splitName('backup.sqlite3'), { stem: 'backup', ext: '.sqlite3' });
  for (const name of ['.bashrc', 'README', 'notes.', 'Version 2.0 final', 'x.' + 'a'.repeat(12)]) {
    assert.deepEqual(splitName(name), { stem: name, ext: '' }, name);
  }
});

test('the type icon follows the extension, case-insensitively, with a generic fallback', () => {
  assert.equal(fileKind('Report.PDF'), 'pdf');
  assert.equal(fileKind('IMG_1.jpeg'), 'image');
  assert.equal(fileKind('clip.mp4'), 'video');
  assert.equal(fileKind('song.flac'), 'audio');
  assert.equal(fileKind('photos.zip'), 'archive');
  assert.equal(fileKind('budget.xlsx'), 'sheet');
  assert.equal(fileKind('deck.pptx'), 'slides');
  assert.equal(fileKind('notes.md'), 'doc');
  assert.equal(fileKind('app.js'), 'code');
  assert.equal(fileKind('unknown.bin'), 'file');
  assert.equal(fileKind('README'), 'file');
});

test('sizes use binary units up to GiB and dates drop the current year', () => {
  assert.equal(formatSize(0, 'en'), '0 B');
  assert.equal(formatSize(1023, 'en'), '1,023 B');
  assert.equal(formatSize(184320, 'en'), '180 KiB');
  assert.equal(formatSize(4.2 * MiB, 'en'), '4.2 MiB');
  assert.equal(formatSize(1.8 * 1024 * MiB, 'cs'), '1,8 GiB');
  assert.equal(formatSize(undefined, 'en'), '0 B');
  const now = new Date('2026-12-01T12:00:00Z');
  assert.equal(formatDate('2026-11-30T09:12:00Z', 'en', now), 'Nov 30');
  assert.equal(formatDate('2025-06-02T08:00:00Z', 'en', now), 'Jun 2, 2025');
  for (const value of [undefined, null, 17, 'not a date']) assert.equal(formatDate(value, 'en', now), '');
});

test('an incomplete upload reports its progress and is never offered for Paste Share', () => {
  assert.equal(uploadShare({ size: 100, uploaded: 60, complete: false }), 0.6);
  assert.equal(uploadShare({ size: 100, uploaded: 100, complete: false }), 0.99);
  assert.equal(uploadShare({ size: 100, complete: false }), null);
  assert.equal(uploadShare({ size: 0, uploaded: 0, complete: false }), null);
  assert.equal(shareable({ size: 100, complete: false }), false);
  assert.equal(shareable({ size: 0, complete: true }), false);
  assert.equal(shareable({ size: 1, complete: true }), true);
  assert.equal(shareable({ size: SHARE_MAX_BYTES, complete: true }), true);
  assert.equal(shareable({ size: SHARE_MAX_BYTES + 1, complete: true }), false);
});

test('Cloud is its own tab beside Activity, with labelled panels', () => {
  const html = read('popup.html');
  assert.ok(!html.includes('<details'), 'no collapsible card');
  assert.match(html, /role="tablist"/);
  for (const [tab, panel] of [['tabActivity', 'activityView'], ['tabCloud', 'cloudView']]) {
    assert.match(html, new RegExp(`id="${tab}" role="tab"[^>]*aria-controls="${panel}"`));
    assert.match(html, new RegExp(`id="${panel}" role="tabpanel" aria-labelledby="${tab}"`));
  }
  for (const id of ['setup', 'revoked', 'main']) {
    assert.ok(html.indexOf('id="activityView"') < html.indexOf(`id="${id}"`), id);
    assert.ok(html.indexOf(`id="${id}"`) < html.indexOf('<footer'), id);
  }
  for (const id of ['cloudAccount', 'cloudNotice', 'cloudFiles', 'cloudMore', 'cloudRetry', 'cloudSignIn', 'cloudPremium', 'cloudMail', 'cloudShare']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
});

test('file rows use icon buttons with labels and the popup stores only the chosen tab', () => {
  const js = read('popup-cloud.js');
  assert.match(js, /setAttribute\('aria-label', label \+ ' ' \+ file\.name\)/);
  assert.match(js, /name\.title = file\.name/);
  const popupFiles = ['popup.js', 'popup-cloud.js', 'popup-activity.js'].map(read).join('\n');
  const writes = [...popupFiles.matchAll(/chrome\.storage\.local\.set\(([^)]*)\)/g)].map(match => match[1]);
  assert.deepEqual(writes, ['{ popupTab: name }']);
  assert.ok(!/storage\.(session|sync)/.test(popupFiles));
  const css = read('popup.css');
  assert.match(css, /\.icon-btn \{[^}]*width: 44px; height: 44px;/);
  assert.match(css, /\.tab \{[^}]*min-height: 46px;/);
});

test('Cloud reads go straight to techtools.cz from the popup, and only Share uses the worker', () => {
  const js = read('popup-cloud.js');
  const api = read('lib/cloud-api.js');
  assert.match(api, /fetch\(TECHTOOLS_ORIGIN \+ path, \{ credentials: 'include', cache: 'no-store', redirect: 'error'/);
  assert.match(js, /from '\.\/lib\/cloud-api\.js'/);
  assert.ok(!/method:/.test(api), 'the shared reads never write');
  assert.ok(!js.includes('tabs.query'), 'no walk over the user tabs');
  assert.match(js, /cloudDownloadUrl\(file\.id, account\)/);
  assert.match(js, /postMessage\(\{ view: 'share', seq, account, file \}\)/);
});

test('the account answer keeps only id and display name, the file list only the row fields', () => {
  assert.deepEqual(shapeAccount({ id: 7, username: 'sample', display_name: 'Sample User', email: 'private@techtools.cz', admin: true }), { id: 7, name: 'Sample User' });
  assert.deepEqual(shapeAccount({ id: 7, username: 'sample', display_name: '' }), { id: 7, name: 'sample' });
  for (const bad of [null, {}, { id: '7', username: 'x' }, { id: 0, username: 'x' }, { id: 7 }]) assert.equal(shapeAccount(bad), null);
  const list = shapeFiles({ files: [
    { id: 9, name: 'a.pdf', size_bytes: 10, uploaded_bytes: 10, complete: true, created_at: '2026-11-30T09:12:00Z', storage_key: 'private', mime_type: 'x' },
    { id: -1, name: 'bad' }, { id: 3 }, { id: 4, name: 'x'.repeat(400), size_bytes: 'big' },
  ], next_before: 9, storage_available: true });
  assert.deepEqual(list.files[0], { id: 9, name: 'a.pdf', size: 10, uploaded: 10, complete: true, created: '2026-11-30T09:12:00Z' });
  assert.equal(list.files.length, 2);
  assert.equal(list.files[1].name.length, 255);
  assert.equal(list.files[1].size, 0);
  assert.equal(list.next, 9);
  assert.equal(shapeFiles({ files: [], next_before: 'x', storage_available: false }).next, null);
  assert.equal(shapeFiles({ files: [] }).available, true);
  assert.equal(shapeFiles({ nope: 1 }), null);
});

test('a level of one storage keeps its folders, path and usage, and nothing else', async () => {
  const level = shapeFiles({ files: [], storage_available: true, tier: 'slow', other_tier_files: 3,
    folders: [{ id: 5, name: 'Faktury', tier: 'slow', parent_id: null, secret: 'x' }, { id: 0, name: 'bad' }, { id: 6 }],
    path: [{ id: 5, name: 'Faktury', tier: 'slow' }],
    storages: { fast: { used_bytes: 10, reserved_bytes: 5, quota_bytes: 100, available: true }, slow: { used_bytes: 'x', quota_bytes: 1000, available: false } } });
  assert.deepEqual(level.folders, [{ id: 5, name: 'Faktury' }]);
  assert.deepEqual(level.path, [{ id: 5, name: 'Faktury' }]);
  assert.deepEqual(level.storages, { fast: { used: 15, quota: 100, available: true }, slow: { used: 0, quota: 1000, available: false } });
  assert.equal(level.tier, 'slow');
  assert.equal(level.otherTierFiles, 3);
  const { cloudFolderDownloadUrl } = await import('../lib/links.js');
  assert.equal(cloudFolderDownloadUrl(5, 7), 'https://techtools.cz/cloud-space-api/folders/5/download?expected_account_id=7');
  assert.equal(cloudFolderDownloadUrl('5/../x', 7), null);
});

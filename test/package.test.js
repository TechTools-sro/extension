import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    if (name === '.git' || name === 'node_modules') return [];
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

const textFiles = walk(ROOT).filter((file) => /\.(js|json|html|css|md)$/.test(file) || file.endsWith('LICENSE'));
const shipped = textFiles.filter((file) => !file.includes(`${path.sep}test${path.sep}`));

test('manifest matches the contract', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, '3.6.0');
  assert.equal(manifest.side_panel, undefined, 'uploads stay in the popup');
  assert.equal(manifest.name, 'TechTools');
  assert.equal(manifest.content_security_policy.extension_pages, "script-src 'self'; object-src 'none'; base-uri 'none'");
  assert.equal(manifest.externally_connectable, undefined);
  assert.equal(manifest.web_accessible_resources, undefined);
  assert.equal(manifest.incognito, 'not_allowed');
  assert.deepEqual([...manifest.permissions].sort(), ['alarms', 'offscreen', 'scripting', 'storage'], 'install asks for nothing that reads browsing');
  assert.deepEqual(manifest.optional_host_permissions, ['https://*/*'], 'websites only after the user allows Pass on them');
  assert.ok(manifest.description.length <= 132, 'Chrome refuses a longer description');
  assert.deepEqual(manifest.optional_permissions, ['tabs', 'idle', 'webNavigation', 'downloads', 'clipboardWrite']);
  assert.deepEqual(manifest.host_permissions, ['https://techtools.cz/*']);
  assert.ok(!JSON.stringify(manifest).includes('brain'), 'no admin console host');
  assert.deepEqual(manifest.content_scripts.map((entry) => [entry.matches, entry.js]), [
    [['https://techtools.cz/tools/magic-extension/app*'], ['content.js']],
    [['https://techtools.cz/tools/magic-extension/session.html'], ['cloud-bridge.js']],
  ], 'scripts run on two techtools.cz pages and nowhere else');
  assert.ok(manifest.content_scripts.every((entry) => entry.all_frames === undefined));
  assert.equal(manifest.background.type, 'module');
  assert.equal(manifest.background.service_worker, 'background.js');
  assert.ok(!JSON.stringify(manifest).includes('<all_urls>'));
  assert.equal(manifest.externally_connectable, undefined);
  assert.equal(manifest.web_accessible_resources, undefined);
});

test('every file the manifest names exists', () => {
  const files = [manifest.background.service_worker, manifest.action.default_popup, manifest.options_page, ...manifest.content_scripts.flatMap((entry) => entry.js), ...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon), 'welcome.html', 'README.md', 'LICENSE'];
  for (const file of files) assert.ok(statSync(path.join(ROOT, file)).isFile(), file);
});

test('background.js stays a thin module', () => {
  const source = readFileSync(path.join(ROOT, 'background.js'), 'utf8');
  assert.ok(source.split('\n').length < 12);
  assert.ok(source.includes("from './lib/pass-worker.js'"));
  assert.ok(source.includes("from './lib/cloud-uploads.js'"));
  assert.ok(source.includes("from './lib/tracker.js'"));
  assert.ok(source.includes("from './lib/cloud-session.js'"));
});

test('no em dash anywhere and no emoji in the shipped files', () => {
  const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  for (const file of textFiles) {
    const text = readFileSync(file, 'utf8');
    assert.ok(!text.includes(String.fromCodePoint(0x2014)), `em dash in ${file}`);
    if (shipped.includes(file)) assert.ok(!emoji.test(text), `emoji in ${file}`);
  }
});

test('no remote code: pages load only local scripts and styles', () => {
  for (const file of shipped.filter((f) => f.endsWith('.html'))) {
    const html = readFileSync(file, 'utf8');
    for (const [, src] of html.matchAll(/<script[^>]*src="([^"]+)"/g)) assert.ok(!/^(https?:)?\/\//.test(src), `${file}: ${src}`);
    for (const [, href] of html.matchAll(/<link[^>]*href="([^"]+)"/g)) assert.ok(!/^(https?:)?\/\//.test(href), `${file}: ${href}`);
    assert.ok(!/<script(?![^>]*src=)[^>]*>/.test(html), `inline script in ${file}`);
    assert.ok(!/\son[a-z]+="/.test(html), `inline handler in ${file}`);
    assert.ok(!html.includes('@import'), `remote style in ${file}`);
  }
  for (const file of shipped.filter((f) => f.endsWith('.js') && !f.endsWith('package.test.js'))) {
    const js = readFileSync(file, 'utf8');
    assert.ok(!/\beval\(|new Function\(|importScripts\(/.test(js), `dynamic code in ${file}`);
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(js), `HTML sink in ${file}`);
  }
});

test('no forbidden API in the extension code', () => {
  const code = shipped.filter((f) => f.endsWith('.js')).map((f) => readFileSync(f, 'utf8')).join('\n');
  for (const banned of ['chrome.history', 'chrome.cookies', 'chrome.sessions', 'chrome.webRequest', 'chrome.management', 'chrome.topSites', 'chrome.bookmarks', 'captureVisibleTab', 'document.referrer', 'downloads.search', 'downloads.erase', 'removeFile', 'Math.random']) {
    assert.ok(!code.includes(banned), banned);
  }
});

test('code comments stay one line: no block comments in the extension', () => {
  for (const file of shipped.filter((f) => f.endsWith('.js'))) {
    assert.ok(!readFileSync(file, 'utf8').includes('/*'), file);
  }
});

test('the id is never logged', () => {
  for (const file of shipped.filter((f) => f.endsWith('.js'))) {
    const text = readFileSync(file, 'utf8');
    assert.ok(!/console\.(log|info|warn|error|debug)/.test(text), `console call in ${file}`);
  }
});

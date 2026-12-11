import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fold, loadCatalog, parseCatalog, searchTools } from '../lib/catalog.js';

const SAMPLE = { tools: [
  { slug: 'qr-generator', url: '/tools/qr-generator/index.html', name: 'QR Code Generator', desc: 'Make QR codes.', keywords: 'qr kod barcode', icon: 'fas fa-qrcode', bg: 'linear-gradient(135deg, #8B5CF6 0%, #6366f1 100%)' },
  { slug: 'pdf-editor', url: '/tools/pdf-editor/', name: 'PDF Editor', desc: 'Edit PDF files in the browser.', keywords: 'pdf upravit sloučit', bg: 'url(https://evil.example/track.png)' },
  { slug: 'mail', url: '/tools/mail/', name: 'TechTools Mail', desc: 'Webmail.', keywords: 'email pošta' },
  { slug: 'saldo', url: 'https://saldo.techtools.cz/', name: 'Saldo', desc: 'Accounting.' },
  { slug: 'evil', url: 'https://evil.example/', name: 'Evil' },
  { slug: 'proto', url: '//evil.example/x', name: 'Proto' },
  { slug: 'js', url: 'javascript:alert(1)', name: 'Script' },
  { slug: 'api', url: '/shared-auth-api/logout', name: 'Logout' },
  { slug: 'dup', url: '/tools/mail/', name: 'Duplicate' },
  { slug: 'noname', url: '/tools/noname/', name: '' },
  { slug: 'html', url: '/tools/html/', name: '<img src=x onerror=alert(1)>', desc: 'x'.repeat(900) },
  null, 'text',
] };

test('the catalog keeps only techtools.cz tool pages, once each, with plain text fields', () => {
  const tools = parseCatalog(SAMPLE);
  assert.deepEqual(tools.map((tool) => tool.url), [
    'https://techtools.cz/tools/qr-generator/index.html', 'https://techtools.cz/tools/pdf-editor/', 'https://techtools.cz/tools/mail/', 'https://techtools.cz/tools/html/',
  ]);
  assert.deepEqual(Object.keys(tools[0]).sort(), ['colors', 'desc', 'keywords', 'name', 'url']);
  assert.deepEqual(tools[0].colors, ['#8b5cf6', '#6366f1']);
  assert.deepEqual(tools[1].colors, [], 'anything but hex colours is dropped');
  assert.equal(tools[3].name, '<img src=x onerror=alert(1)>', 'kept as text, the popup renders it with textContent');
  assert.equal(tools[3].desc.length, 300);
  assert.equal(parseCatalog(null), null);
  assert.equal(parseCatalog({ tools: 'x' }), null);
});

test('the real catalog shape parses: every entry is a techtools.cz tool page', () => {
  const tools = parseCatalog({ tools: Array.from({ length: 400 }, (_, i) => ({ url: `/tools/t${i}/`, name: `Tool ${i}` })) });
  assert.equal(tools.length, 300, 'capped');
  assert.ok(tools.every((tool) => tool.url.startsWith('https://techtools.cz/tools/')));
});

test('search folds accents and ranks name matches first', () => {
  const tools = parseCatalog(SAMPLE);
  assert.equal(fold('Pošta Sloučit'), 'posta sloucit');
  assert.deepEqual(searchTools(tools, 'pdf').map((tool) => tool.name), ['PDF Editor']);
  assert.deepEqual(searchTools(tools, 'posta').map((tool) => tool.name), ['TechTools Mail']);
  assert.deepEqual(searchTools(tools, 'SLOUCIT').map((tool) => tool.name), ['PDF Editor']);
  assert.deepEqual(searchTools(tools, 'qr gen').map((tool) => tool.name), ['QR Code Generator']);
  assert.deepEqual(searchTools(tools, 'qr nothing'), [], 'every word must match');
  assert.equal(searchTools(tools, '  ').length, tools.length, 'an empty query lists everything in catalog order');
  const ranked = searchTools(parseCatalog({ tools: [
    { url: '/tools/a/', name: 'Converter', keywords: 'mail' }, { url: '/tools/b/', name: 'Mail Merge' }, { url: '/tools/c/', name: 'Webmail' },
  ] }), 'mail');
  assert.deepEqual(ranked.map((tool) => tool.name), ['Mail Merge', 'Webmail', 'Converter']);
});

function storage(initial = {}) {
  const data = { ...initial };
  return { data, chrome: { storage: { local: {
    get: async (keys) => Object.fromEntries(keys.filter((key) => key in data).map((key) => [key, structuredClone(data[key])])),
    set: async (items) => Object.assign(data, structuredClone(items)),
  } } } };
}

test('the catalog is fetched without cookies, cached for six hours and the stale copy is used when offline', async () => {
  const { data, chrome } = storage();
  const calls = [];
  const ok = async (url, init) => { calls.push([url, init]); return new Response(JSON.stringify(SAMPLE), { status: 200 }); };
  const first = await loadCatalog(chrome, { fetchImpl: ok, now: 1000 });
  assert.equal(first.tools.length, 4);
  assert.equal(calls[0][0], 'https://techtools.cz/tool-stats-api/catalog');
  assert.equal(calls[0][1].credentials, 'omit');
  assert.equal(calls[0][1].redirect, 'error');
  assert.equal(data.toolCatalog.at, 1000);
  assert.deepEqual(data.toolCatalog.tools[0].colors, ['#8b5cf6', '#6366f1']);
  await loadCatalog(chrome, { fetchImpl: ok, now: 1000 + 5 * 3600 * 1000 });
  assert.equal(calls.length, 1, 'fresh cache, no request');
  const offline = async () => { throw new Error('offline'); };
  const stale = await loadCatalog(chrome, { fetchImpl: offline, now: 1000 + 7 * 3600 * 1000 });
  assert.equal(stale.fresh, false);
  assert.equal(stale.tools.length, 4);
  const bad = async () => new Response(JSON.stringify({ tools: [{ url: 'https://evil.example/', name: 'x' }] }), { status: 200 });
  assert.equal((await loadCatalog(chrome, { fetchImpl: bad, now: 1000 + 8 * 3600 * 1000 })).tools.length, 4, 'an empty or hostile answer never replaces the cache');
});

test('a tampered cache is validated again before use', async () => {
  const { chrome } = storage({ toolCatalog: { at: 1000, tools: [{ url: 'https://evil.example/', name: 'Evil' }, { url: 'https://techtools.cz/tools/ok/', name: 'Ok', colors: ['#ABCDEF', 'red'] }] } });
  const { tools } = await loadCatalog(chrome, { fetchImpl: async () => { throw new Error('offline'); }, now: 2000 });
  assert.deepEqual(tools, [{ url: 'https://techtools.cz/tools/ok/', name: 'Ok', desc: '', keywords: '', colors: ['#abcdef'] }]);
});

test('the Tools tab opens only validated tool URLs and renders text only', () => {
  const js = readFileSync(new URL('../popup-tools.js', import.meta.url), 'utf8');
  assert.match(js, /const url = toolUrl\(tool\.url\);\n  if \(!url\) return;\n  chrome\.tabs\.create\(\{ url, active: !background \}\);/);
  assert.match(js, /input\.focus\(\)/);
  for (const key of ['ArrowDown', 'ArrowUp', 'Enter']) assert.ok(js.includes(`'${key}'`), key);
  assert.match(js, /badge\.style\.background = `linear-gradient\(135deg, \$\{from\}, \$\{to \?\? from\}\)`/);
});

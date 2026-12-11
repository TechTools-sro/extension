import { CATALOG_KEY, CATALOG_TTL_MS, CATALOG_URL } from './config.js';
import { toolUrl } from './links.js';

const MAX_TOOLS = 300;
const HEX = /#[0-9a-f]{6}\b/gi;
const text = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

export function fold(value) {
  return String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

// Only tools on https://techtools.cz with a plain tool path survive. Colours are reduced to two hex values.
export function parseCatalog(data) {
  if (!data || !Array.isArray(data.tools)) return null;
  const tools = [];
  const seen = new Set();
  for (const entry of data.tools.slice(0, MAX_TOOLS)) {
    if (!entry || typeof entry !== 'object') continue;
    const url = toolUrl(entry.url);
    const name = text(entry.name, 80);
    if (!url || !name || seen.has(url)) continue;
    seen.add(url);
    const paint = Array.isArray(entry.colors) ? entry.colors.join(' ') : entry.bg;
    const colors = (typeof paint === 'string' ? paint.match(HEX) : null) ?? [];
    tools.push({
      url,
      name,
      desc: text(entry.desc, 300),
      keywords: text(entry.keywords, 1000),
      colors: colors.slice(0, 2).map((color) => color.toLowerCase()),
    });
  }
  return tools;
}

function score(tool, words) {
  const name = fold(tool.name);
  const slug = fold(new URL(tool.url).pathname);
  const keywords = ` ${fold(tool.keywords)}`;
  const desc = fold(tool.desc);
  let total = 0;
  for (const word of words) {
    let best = 0;
    if (name.startsWith(word)) best = 100;
    else if (` ${name}`.includes(` ${word}`)) best = 80;
    else if (name.includes(word)) best = 60;
    else if (slug.includes(word)) best = 50;
    else if (keywords.includes(` ${word}`)) best = 30;
    else if (keywords.includes(word) || desc.includes(word)) best = 10;
    if (!best) return 0;
    total += best;
  }
  return total;
}

export function searchTools(tools, query) {
  const words = fold(query).split(/[^a-z0-9]+/).filter(Boolean).slice(0, 8);
  if (!words.length) return tools.slice();
  return tools
    .map((tool, index) => ({ tool, index, points: score(tool, words) }))
    .filter((hit) => hit.points > 0)
    .sort((a, b) => b.points - a.points || a.index - b.index)
    .map((hit) => hit.tool);
}

// The public catalog, cached in storage.local for a few hours. A stale copy is used when the fetch fails.
export async function loadCatalog(chrome, { fetchImpl = (...args) => fetch(...args), now = Date.now(), force = false } = {}) {
  const stored = (await chrome.storage.local.get([CATALOG_KEY]).catch(() => ({})))[CATALOG_KEY];
  const cached = stored && Number.isFinite(stored.at) ? parseCatalog({ tools: stored.tools }) : null;
  const fresh = cached?.length && now - stored.at < CATALOG_TTL_MS && stored.at <= now;
  if (fresh && !force) return { tools: cached, fresh: true };
  try {
    const response = await fetchImpl(CATALOG_URL, { credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000) });
    const tools = response.ok ? parseCatalog(await response.json()) : null;
    if (!tools?.length) throw new Error('catalog');
    await chrome.storage.local.set({ [CATALOG_KEY]: { at: now, tools } }).catch(() => {});
    return { tools, fresh: true };
  } catch {
    return { tools: cached ?? [], fresh: false };
  }
}

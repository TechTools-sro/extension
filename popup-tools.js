import { icon } from './lib/ui.js';
import { strings } from './lib/i18n.js';
import { loadCatalog, searchTools } from './lib/catalog.js';
import { toolUrl } from './lib/links.js';

const el = (id) => document.getElementById(id);
const t = strings({
  search: 'Search tools', loading: 'Loading tools…', none: 'No tool matches.', offline: 'The tool list could not be loaded.',
  all: 'All tools', retry: 'Try again',
}, {
  search: 'Hledat nástroje', loading: 'Načítám nástroje…', none: 'Žádný nástroj neodpovídá.', offline: 'Seznam nástrojů se nepodařilo načíst.',
  all: 'Všechny nástroje', retry: 'Zkusit znovu',
});

const input = el('toolSearch');
const list = el('toolList');
input.placeholder = t.search;
input.setAttribute('aria-label', t.search);
el('toolAll').textContent = t.all;
el('toolAll').append(icon('external'));
el('toolRetry').textContent = t.retry;
el('toolSearchIcon').append(icon('search'));

let tools = [];
let shown = [];
let active = 0;
let requested = false;

function open(tool, background) {
  const url = toolUrl(tool.url);
  if (!url) return;
  chrome.tabs.create({ url, active: !background });
  if (!background) window.close();
}

function mark(index) {
  const rows = list.children;
  if (!rows.length) {
    input.removeAttribute('aria-activedescendant');
    return;
  }
  active = Math.max(0, Math.min(index, rows.length - 1));
  for (let i = 0; i < rows.length; i += 1) rows[i].setAttribute('aria-selected', String(i === active));
  input.setAttribute('aria-activedescendant', rows[active].id);
  rows[active].scrollIntoView({ block: 'nearest' });
}

function row(tool, index) {
  const item = document.createElement('li');
  item.id = `tool-${index}`;
  item.className = 'tool-row';
  item.setAttribute('role', 'option');
  const badge = document.createElement('span');
  badge.className = 'tool-badge';
  badge.textContent = tool.name.charAt(0).toUpperCase();
  const [from, to] = tool.colors;
  if (from) badge.style.background = `linear-gradient(135deg, ${from}, ${to ?? from})`;
  const words = document.createElement('span');
  words.className = 'tool-text';
  const name = document.createElement('span');
  name.className = 'tool-name';
  name.textContent = tool.name;
  const desc = document.createElement('span');
  desc.className = 'tool-desc';
  desc.textContent = tool.desc;
  words.append(name, desc);
  item.append(badge, words);
  item.addEventListener('click', (event) => open(tool, event.ctrlKey || event.metaKey));
  item.addEventListener('auxclick', (event) => { if (event.button === 1) open(tool, true); });
  item.addEventListener('mousemove', () => { if (active !== index) mark(index); });
  return item;
}

function render() {
  shown = searchTools(tools, input.value);
  list.replaceChildren(...shown.map(row));
  if (tools.length) el('toolNotice').textContent = shown.length ? '' : t.none;
  mark(0);
}

async function load(force) {
  el('toolRetry').hidden = true;
  if (!tools.length) el('toolNotice').textContent = t.loading;
  const result = await loadCatalog(chrome, { force });
  tools = result.tools;
  el('toolNotice').textContent = tools.length ? '' : t.offline;
  el('toolRetry').hidden = tools.length > 0;
  render();
}

input.addEventListener('input', render);
input.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown') mark(active + 1);
  else if (event.key === 'ArrowUp') mark(active - 1);
  else if (event.key === 'PageDown') mark(active + 5);
  else if (event.key === 'PageUp') mark(active - 5);
  else if (event.key === 'Enter' && shown[active]) open(shown[active], event.ctrlKey || event.metaKey);
  else if (event.key === 'Escape' && input.value) input.value = '';
  else return;
  event.preventDefault();
  if (event.key === 'Escape') render();
});
el('toolRetry').addEventListener('click', () => load(true));

export const toolsPanel = {
  show() {
    input.focus();
    if (!requested) {
      requested = true;
      load(false);
    }
  },
  hide() {},
};

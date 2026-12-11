import { icon, send } from './lib/ui.js';
import { strings } from './lib/i18n.js';
import { activityPanel } from './popup-activity.js';
import { cloudPanel } from './popup-cloud.js';
import { mailPanel } from './popup-mail.js';
import { passPanel } from './popup-pass.js';
import { toolsPanel } from './popup-tools.js';

const PANELS = { tools: toolsPanel, mail: mailPanel, cloud: cloudPanel, pass: passPanel, activity: activityPanel };
const LABELS = strings(
  { tools: 'Tools', mail: 'Mail', cloud: 'Cloud', pass: 'Pass', activity: 'Activity' },
  { tools: 'Nástroje', mail: 'Mail', cloud: 'Cloud', pass: 'Pass', activity: 'Aktivita' },
);
const tabs = [...document.querySelectorAll('[role="tab"]')];
let current = null;

for (const button of tabs) {
  const name = button.dataset.tab;
  button.querySelector('.tab-name').textContent = LABELS[name];
  button.prepend(icon(name));
}

function show(name, remember) {
  if (!Object.hasOwn(PANELS, name)) name = 'tools';
  if (name === current) return;
  if (current) PANELS[current].hide();
  current = name;
  for (const button of tabs) {
    const on = button.dataset.tab === name;
    button.setAttribute('aria-selected', String(on));
    button.tabIndex = on ? 0 : -1;
    document.getElementById(button.getAttribute('aria-controls')).hidden = !on;
  }
  document.getElementById('state').hidden = name !== 'activity';
  // Only the chosen tab is stored. Account names, files and messages never enter storage.
  if (remember) chrome.storage.local.set({ popupTab: name });
  PANELS[name].show();
}

for (const button of tabs) {
  button.addEventListener('click', () => show(button.dataset.tab, true));
  button.addEventListener('keydown', (event) => {
    const index = tabs.indexOf(button);
    const target = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const nextTab = tabs[(target + tabs.length) % tabs.length];
    nextTab.focus();
    show(nextTab.dataset.tab, true);
  });
}

// Files dropped anywhere on the popup go to TechTools Cloud, never into the popup itself. Every drag is cancelled, because
// one Chrome does not report as files (a file manager's link to a file on Linux) would otherwise open the file in the popup.
const DROP_TEXT = strings(
  { text: 'Drop to upload to TechTools Cloud', folders: 'Folders are skipped. Drop the files inside them.', none: 'The browser did not hand over this file. Use Choose files.' },
  { text: 'Pusťte a nahraje se do TechTools Cloud', folders: 'Složky se přeskočí. Přetáhněte soubory z nich.', none: 'Prohlížeč tento soubor nepředal. Použijte Vybrat soubory.' },
);
const cover = document.getElementById('dropCover');
document.getElementById('dropText').textContent = DROP_TEXT.text;
let dragDepth = 0;
// Text dragged into the search box stays allowed.
const intoTextField = event => event.target instanceof HTMLInputElement && event.target.type !== 'file' && !(event.dataTransfer?.types ?? []).includes('Files');
function endDrag() {
  dragDepth = 0;
  cover.hidden = true;
  document.body.classList.remove('is-dragging');
}
window.addEventListener('dragenter', (event) => {
  if (intoTextField(event)) return;
  event.preventDefault();
  if (++dragDepth === 1) { cover.hidden = false; document.body.classList.add('is-dragging'); }
}, true);
window.addEventListener('dragover', (event) => {
  if (intoTextField(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
}, true);
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) endDrag();
}, true);
window.addEventListener('dragend', endDrag, true);
window.addEventListener('drop', (event) => {
  if (intoTextField(event)) return;
  event.preventDefault();
  endDrag();
  const transfer = event.dataTransfer;
  if (!transfer) return;
  // A folder arrives without readable bytes, so it is left out.
  const entries = [...transfer.items].filter(item => item.kind === 'file');
  let files = entries.filter(item => !item.webkitGetAsEntry?.()?.isDirectory).map(item => item.getAsFile()).filter(Boolean);
  if (!entries.length) files = [...transfer.files];
  show('cloud', true);
  if (files.length) cloudPanel.upload(files);
  const notice = document.getElementById('cloudNotice');
  if (!files.length) notice.textContent = entries.length ? DROP_TEXT.folders : DROP_TEXT.none;
  else if (files.length < entries.length) notice.textContent = DROP_TEXT.folders;
}, true);

document.getElementById('openOptions').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
  window.close();
});
send('status').then((status) => {
  if (status?.version) document.getElementById('version').textContent = `Version ${status.version}`;
});

chrome.storage.local.get(['popupTab', 'cloudPanelOpen']).then(({ popupTab, cloudPanelOpen }) => {
  if (cloudPanelOpen !== undefined) chrome.storage.local.remove('cloudPanelOpen');
  show(popupTab ?? (cloudPanelOpen === true ? 'cloud' : 'tools'), false);
}, () => show('tools', false));

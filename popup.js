import { icon, send } from './lib/ui.js';
import { strings } from './lib/i18n.js';
import { activityPanel } from './popup-activity.js';
import { cloudPanel } from './popup-cloud.js';
import { mailPanel } from './popup-mail.js';
import { toolsPanel } from './popup-tools.js';

const PANELS = { tools: toolsPanel, mail: mailPanel, cloud: cloudPanel, activity: activityPanel };
const LABELS = strings(
  { tools: 'Tools', mail: 'Mail', cloud: 'Cloud', activity: 'Activity' },
  { tools: 'Nástroje', mail: 'Mail', cloud: 'Cloud', activity: 'Aktivita' },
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

// Files dropped anywhere on the popup go to TechTools Cloud through the uploader, never into the popup itself.
const DROP_TEXT = strings({ text: 'Drop to upload to TechTools Cloud', folders: 'Folders are skipped. Drop the files inside them.' }, { text: 'Pusťte a nahraje se do TechTools Cloud', folders: 'Složky se přeskočí. Přetáhněte soubory z nich.' });
const cover = document.getElementById('dropCover');
document.getElementById('dropText').textContent = DROP_TEXT.text;
let dragDepth = 0;
const carriesFiles = event => [...(event.dataTransfer?.types ?? [])].includes('Files');
document.addEventListener('dragenter', (event) => {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  if (++dragDepth === 1) { cover.hidden = false; document.body.classList.add('is-dragging'); }
});
document.addEventListener('dragover', (event) => {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});
document.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) { cover.hidden = true; document.body.classList.remove('is-dragging'); }
});
document.addEventListener('drop', (event) => {
  event.preventDefault();
  dragDepth = 0;
  cover.hidden = true;
  document.body.classList.remove('is-dragging');
  if (!carriesFiles(event)) return;
  // A folder arrives without readable bytes, so it is left out.
  const entries = [...event.dataTransfer.items].filter(item => item.kind === 'file');
  const files = entries.filter(item => !item.webkitGetAsEntry?.()?.isDirectory).map(item => item.getAsFile()).filter(Boolean);
  show('cloud', true);
  cloudPanel.upload(files);
  if (files.length < entries.length) document.getElementById('cloudNotice').textContent = DROP_TEXT.folders;
});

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

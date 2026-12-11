import { byId, describeSync, formatAgo, renderExclusions, renderSample, requestActivityAccess, REVOKED_TEXT, send, setNote } from './lib/ui.js';

let settings = null;

const TOGGLES = ['domainOnly', 'sendTitles', 'skipPrivateHosts'];

function renderSettings() {
  for (const name of TOGGLES) byId(name).checked = settings[name];
  renderSample(byId('sample'), settings);
  renderExclusions(byId('excluded'), settings.excludedDomains, removeExclusion, 'No excluded sites yet.');
  byId('downloads').checked = settings.downloads;
  byId('downloadsHelp').textContent = settings.downloads
    ? 'On. Only counts and bytes are stored.'
    : 'Off. The extension has no access to downloads.';
}

async function save(patch) {
  const reply = await send('saveSettings', { patch });
  if (reply?.ok) {
    settings = reply.settings;
    renderSettings();
  }
  return reply;
}

async function removeExclusion(domain) {
  const reply = await send('includeSite', { domain });
  if (reply?.ok) {
    settings = reply.settings;
    renderSettings();
  }
}

async function addExclusion(event) {
  event.preventDefault();
  const input = byId('excludeInput');
  const error = byId('excludeError');
  const value = input.value.trim();
  if (!value) return;
  const reply = await send('excludeSite', { domain: value });
  if (!reply?.ok) {
    error.textContent = reply?.error === 'too_many'
      ? 'The list is full, so this site was not excluded. Remove one first.'
      : 'That does not look like a site name. Try one like bank.example.';
    error.hidden = false;
    return;
  }
  error.hidden = true;
  input.value = '';
  settings = reply.settings;
  renderSettings();
}

async function toggleDownloads() {
  const box = byId('downloads');
  const wanted = box.checked;
  const permission = { permissions: ['downloads'] };
  if (wanted) {
    let granted = false;
    try {
      granted = await chrome.permissions.request(permission);
    } catch {
      granted = false;
    }
    if (!granted) {
      box.checked = false;
      byId('downloadsHelp').textContent = 'Chrome did not grant the permission, so downloads stay off.';
      return;
    }
    await save({ downloads: true });
    return;
  }
  await save({ downloads: false });
  await chrome.permissions.remove(permission);
}

async function loadId() {
  const reply = await send('getId');
  byId('idValue').textContent = reply?.masked || 'No id yet';
}

async function copyId() {
  const reply = await send('copyId');
  const note = byId('idNote');
  if (!reply?.userId) {
    note.textContent = 'There is no id yet.';
    return;
  }
  try {
    await navigator.clipboard.writeText(reply.userId);
    note.textContent = 'Copied.';
  } catch {
    note.textContent = 'The browser refused access to the clipboard.';
  }
}

async function rotateId() {
  const yes = window.confirm('Generate a new id? This browser then reports under the new id. The old data stays where it is, under the old id.');
  if (!yes) return;
  const reply = await send('rotateId');
  if (reply?.ok) {
    byId('idValue').textContent = reply.masked;
    byId('idNote').textContent = 'New id in place. Open the dashboard while signed in to link it.';
    await loadStatus();
  }
}

function renderStatus(status) {
  byId('version').textContent = `Version ${status.version}`;
  byId('turnOff').hidden = !status.consented;
  if (!status.consented) {
    byId('stateLine').textContent = 'Activity is off. Nothing is recorded.';
    byId('trackingLine').textContent = 'Off';
    byId('syncLine').textContent = '';
    byId('pause').hidden = false;
    byId('pause').textContent = 'Turn on Activity';
    byId('pause').dataset.action = 'welcome';
    byId('sync').hidden = true;
    return;
  }
  if (status.needsPermission) {
    setNote(byId('stateLine'), { text: 'Activity is on, but Chrome no longer lets it see your tabs, so nothing is recorded.', tone: 'bad' });
    byId('trackingLine').textContent = 'No access';
    byId('pause').hidden = false;
    byId('pause').textContent = 'Allow access';
    byId('pause').dataset.action = 'access';
    byId('sync').hidden = false;
    return;
  }
  byId('sync').hidden = status.revoked;
  byId('pause').hidden = status.revoked;
  if (status.revoked) {
    setNote(byId('stateLine'), { text: REVOKED_TEXT, tone: 'bad' });
    byId('trackingLine').textContent = 'Stopped';
    byId('syncLine').textContent = '';
    return;
  }
  setNote(byId('stateLine'), { text: '', tone: '' });
  byId('stateLine').textContent = status.paused ? 'Paused: nothing is being recorded.' : 'Activity is on.';
  byId('trackingLine').textContent = status.paused ? 'Paused' : 'Tracking';
  byId('pause').textContent = status.paused ? 'Resume' : 'Pause';
  byId('pause').dataset.action = status.paused ? 'resume' : 'pause';
  const line = byId('syncLine');
  if (status.lastSync?.ok && status.lastSuccessAt) {
    const waiting = status.pending > 0 ? ` ${status.pending} waiting.` : '';
    setNote(line, { text: `Last sync ${formatAgo(status.lastSuccessAt)}.${waiting}`, tone: '' });
  } else {
    setNote(line, describeSync(status.lastSync, status.pending));
  }
}

async function loadStatus() {
  const status = await send('status');
  if (status?.ok) renderStatus(status);
}

async function pausePressed() {
  const action = byId('pause').dataset.action;
  if (action === 'welcome') {
    window.location.href = chrome.runtime.getURL('welcome.html');
    return;
  }
  if (action === 'access') {
    await requestActivityAccess();
    await loadStatus();
    return;
  }
  await send('setPaused', { paused: action === 'pause' });
  await loadStatus();
}

async function syncPressed() {
  const button = byId('sync');
  button.disabled = true;
  button.textContent = 'Syncing';
  const result = await send('syncNow');
  button.disabled = false;
  button.textContent = 'Sync now';
  setNote(byId('syncLine'), result ? describeSync(result, result.pending) : { text: 'The extension did not answer.', tone: 'bad' });
  if (result?.error === 'revoked') await loadStatus();
}

async function init() {
  for (const name of TOGGLES) {
    byId(name).addEventListener('change', (event) => save({ [name]: event.target.checked }));
  }
  byId('downloads').addEventListener('change', toggleDownloads);
  byId('excludeForm').addEventListener('submit', addExclusion);
  byId('copyId').addEventListener('click', copyId);
  byId('rotateId').addEventListener('click', rotateId);
  byId('pause').addEventListener('click', pausePressed);
  byId('sync').addEventListener('click', syncPressed);
  byId('turnOff').addEventListener('click', async () => {
    const reply = await send('disableActivity');
    await loadStatus();
    if (reply?.pending > 0) setNote(byId('syncLine'), { text: `${reply.pending} recorded rows could not be sent and wait until you turn Activity on again.`, tone: 'bad' });
  });
  const reply = await send('getSettings');
  if (reply?.ok) {
    settings = reply.settings;
    renderSettings();
  }
  await Promise.all([loadId(), loadStatus()]);
}

init();

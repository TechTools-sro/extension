import { byId, describeSync, formatAgo, requestActivityAccess, REVOKED_TEXT, send, setNote } from './lib/ui.js';

let range = 'today';
let siteDomain = null;
let siteStatus = 'unsupported';

const SITE_TEXT = {
  ok: 'Tracked on this site.',
  excluded: 'You excluded this site.',
  private: 'Private network address: not tracked.',
  pausedPage: 'Opened during a pause: not tracked until you leave this page.',
  unsupported: 'Only web pages are tracked.',
};

function renderSite(paused) {
  byId('siteName').textContent = siteDomain ?? 'No web page';
  byId('siteState').textContent = paused && siteStatus === 'ok' ? 'Tracking is paused.' : SITE_TEXT[siteStatus];
  const action = byId('siteAction');
  action.hidden = !(siteDomain && (siteStatus === 'ok' || siteStatus === 'pausedPage' || siteStatus === 'excluded'));
  action.textContent = siteStatus === 'excluded' ? 'Include' : 'Exclude';
  action.setAttribute('aria-label', `${siteStatus === 'excluded' ? 'Stop excluding' : 'Exclude'} ${siteDomain ?? 'this site'}`);
}

function renderStatus(status) {
  const state = byId('state');
  byId('version').textContent = `Version ${status.version}`;
  byId('needsAccess').hidden = !status.needsPermission;
  if (!status.consented || status.needsPermission) {
    state.textContent = status.needsPermission ? 'No access' : 'Off';
    state.className = status.needsPermission ? 'state is-paused' : 'state is-off';
    byId('setup').hidden = status.needsPermission;
    byId('main').hidden = true;
    byId('revoked').hidden = true;
    return;
  }
  byId('setup').hidden = true;
  byId('revoked').hidden = !status.revoked;
  byId('main').hidden = status.revoked;
  if (status.revoked) {
    state.textContent = 'Stopped';
    state.className = 'state is-paused';
    byId('revokedText').textContent = REVOKED_TEXT;
    return;
  }
  state.textContent = status.paused ? 'Paused' : 'Tracking';
  state.className = status.paused ? 'state is-paused' : 'state';
  byId('pause').textContent = status.paused ? 'Resume' : 'Pause';
  byId('pause').dataset.paused = String(status.paused);
  siteDomain = status.site.domain;
  siteStatus = status.site.status;
  renderSite(status.paused);
  renderSyncNote(status);
}

function renderSyncNote(status) {
  const note = byId('syncNote');
  if (status.lastSync?.ok && status.lastSuccessAt) {
    const waiting = status.pending > 0 ? ` ${status.pending} waiting.` : '';
    setNote(note, { text: `Synced ${formatAgo(status.lastSuccessAt)}.${waiting}`, tone: '' });
  } else {
    setNote(note, describeSync(status.lastSync, status.pending));
  }
}

async function loadStatus() {
  const status = await send('status');
  if (status?.ok) renderStatus(status);
  return status;
}

async function loadStats() {
  const numbers = byId('numbers');
  const error = byId('statsError');
  numbers.classList.add('is-loading');
  const wanted = range;
  const reply = await send('summary', { range: wanted });
  if (wanted !== range) return;
  numbers.classList.remove('is-loading');
  if (!reply?.ok || !reply.summary) {
    for (const id of ['statTime', 'statVisits', 'statSites']) byId(id).textContent = '-';
    error.textContent = reply?.error === 'network' ? 'Numbers need a connection to techtools.cz.' : 'The numbers could not be loaded from techtools.cz.';
    error.hidden = false;
    return;
  }
  error.hidden = true;
  const { summary } = reply;
  byId('statTime').textContent = summary.totalTimeFormatted ?? '0s';
  byId('statVisits').textContent = String(summary.totalVisits ?? 0);
  byId('statSites').textContent = String(summary.uniqueDomains ?? 0);
}

async function syncNow() {
  const button = byId('sync');
  button.disabled = true;
  button.textContent = 'Syncing';
  const result = await send('syncNow');
  button.disabled = false;
  button.textContent = 'Sync now';
  setNote(byId('syncNote'), result ? describeSync(result, result.pending) : { text: 'The extension did not answer.', tone: 'bad' });
  // The server just said this id is closed, so the panel stops showing a live tracker at once.
  if (result?.error === 'revoked') {
    await loadStatus();
    return;
  }
  await loadStats();
}

async function turnOff(note) {
  const reply = await send('disableActivity');
  const status = await loadStatus();
  if (!reply?.ok) {
    setNote(byId(note), { text: 'The extension did not answer. Try again.', tone: 'bad' });
    return status;
  }
  const waiting = reply.pending > 0 ? ` ${reply.pending} recorded rows could not be sent and wait until you turn it on again.` : '';
  setNote(byId('offNote'), { text: `Activity is off and Chrome took back its access.${waiting}`, tone: waiting ? 'bad' : 'ok' });
  return status;
}

function bind() {
  byId('turnOff').addEventListener('click', () => turnOff('syncNote'));
  byId('turnOffMissing').addEventListener('click', () => turnOff('accessNote'));
  byId('allowAccess').addEventListener('click', async () => {
    const granted = await requestActivityAccess();
    if (!granted) setNote(byId('accessNote'), { text: 'Chrome did not grant access, so nothing is recorded.', tone: 'bad' });
    const status = await loadStatus();
    if (status?.consented && !status.needsPermission && !status.revoked) loadStats();
  });
  byId('openWelcome').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
    window.close();
  });
  byId('openOptions').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });
  byId('pause').addEventListener('click', async () => {
    const paused = byId('pause').dataset.paused === 'true';
    await send('setPaused', { paused: !paused });
    await loadStatus();
  });
  byId('sync').addEventListener('click', syncNow);
  byId('newId').addEventListener('click', async () => {
    await send('rotateId');
    const status = await loadStatus();
    if (status?.consented && !status.revoked) loadStats();
  });
  byId('siteAction').addEventListener('click', async () => {
    if (!siteDomain) return;
    const reply = await send(siteStatus === 'excluded' ? 'includeSite' : 'excludeSite', { domain: siteDomain });
    await loadStatus();
    if (reply?.error === 'covered') byId('siteState').textContent = `Excluded through ${reply.coveredBy}. Remove that one in the settings to include this site.`;
    if (reply?.error === 'too_many') byId('siteState').textContent = 'The list of excluded sites is full, so this site is still tracked. Remove one in the settings first.';
  });
  for (const button of document.querySelectorAll('.range-btn')) {
    button.addEventListener('click', () => {
      range = button.dataset.range;
      for (const other of document.querySelectorAll('.range-btn')) {
        other.classList.toggle('is-on', other === button);
        other.setAttribute('aria-pressed', String(other === button));
      }
      loadStats();
    });
  }
}

bind();
loadStatus().then((status) => {
  if (status?.consented && !status.needsPermission && !status.revoked) loadStats();
});

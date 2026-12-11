import { byId, renderExclusions, renderSample, requestActivityAccess, send, setNote } from './lib/ui.js';
import { normalizeDomainInput } from './lib/sanitize.js';

const TOGGLES = ['domainOnly', 'sendTitles', 'skipPrivateHosts'];
const chosen = { domainOnly: false, sendTitles: true, skipPrivateHosts: true, excludedDomains: [] };

function render() {
  for (const name of TOGGLES) byId(name).checked = chosen[name];
  renderSample(byId('sample'), chosen);
  renderExclusions(byId('excluded'), chosen.excludedDomains, (domain) => {
    chosen.excludedDomains = chosen.excludedDomains.filter((entry) => entry !== domain);
    render();
  }, 'No excluded sites yet.');
}

function addExclusion(event) {
  event.preventDefault();
  const input = byId('excludeInput');
  const error = byId('excludeError');
  if (!input.value.trim()) return;
  const domain = normalizeDomainInput(input.value);
  if (!domain) {
    error.textContent = 'That does not look like a site name. Try one like bank.example.';
    error.hidden = false;
    return;
  }
  error.hidden = true;
  input.value = '';
  if (!chosen.excludedDomains.includes(domain)) chosen.excludedDomains.push(domain);
  render();
}

function showStarted() {
  const button = byId('start');
  button.disabled = true;
  button.textContent = 'Activity is on';
  setNote(byId('startNote'), { text: 'Open the dashboard while signed in and press Link to connect this browser.', tone: 'ok' });
  byId('dashboard').hidden = false;
}

async function start() {
  const button = byId('start');
  const granted = await requestActivityAccess();
  if (!granted) {
    setNote(byId('startNote'), { text: 'Chrome did not grant access to your tabs, so Activity stays off. Nothing was recorded.', tone: 'bad' });
    return;
  }
  button.disabled = true;
  const reply = await send('giveConsent', { settings: chosen });
  if (reply?.ok) {
    showStarted();
    return;
  }
  button.disabled = false;
  setNote(byId('startNote'), { text: 'The extension did not answer. Reload this page and try again.', tone: 'bad' });
}

async function init() {
  for (const name of TOGGLES) {
    byId(name).addEventListener('change', (event) => {
      chosen[name] = event.target.checked;
      render();
    });
  }
  byId('excludeForm').addEventListener('submit', addExclusion);
  byId('start').addEventListener('click', start);
  render();
  const status = await send('status');
  if (status?.consented && !status.needsPermission) showStarted();
  if (status?.turnedOff) {
    const saved = await send('getSettings');
    if (saved?.ok) {
      for (const name of TOGGLES) chosen[name] = saved.settings[name];
      chosen.excludedDomains = [...saved.settings.excludedDomains];
      render();
    }
  }
}

init();

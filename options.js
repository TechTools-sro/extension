// Provision (or clear) the TechTools Brain unlock token for this device.
const $ = (id) => document.getElementById(id);

chrome.runtime.sendMessage({ action: 'getBrainToken' }, (r) => {
  if (r && r.set) { $('msg').textContent = 'A token is saved on this device.'; }
});

$('save').addEventListener('click', () => {
  const token = $('token').value.trim();
  if (!token) { $('msg').textContent = 'Enter a token first.'; $('msg').className = 'muted'; return; }
  chrome.runtime.sendMessage({ action: 'setBrainToken', token }, () => {
    $('msg').textContent = '✓ Saved — brain.techtools.cz will auto-unlock on this device.';
    $('msg').className = 'ok';
    $('token').value = '';
  });
});

$('clear').addEventListener('click', () => {
  chrome.runtime.sendMessage({ action: 'setBrainToken', token: '' }, () => {
    $('msg').textContent = 'Cleared.'; $('msg').className = 'muted';
  });
});

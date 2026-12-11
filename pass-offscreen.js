// Wipes the clipboard 30 seconds after a password was copied from TechTools Pass. Opened by the worker only.
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.tab || message?.type !== 'pass-offscreen-clear') return false;
  const wipe = (event) => { event.clipboardData.setData('text/plain', ''); event.preventDefault(); };
  document.addEventListener('copy', wipe, { once: true });
  const done = document.execCommand('copy');
  document.removeEventListener('copy', wipe);
  reply({ cleared: done });
  return false;
});

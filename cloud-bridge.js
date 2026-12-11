// Runs only in the script-free helper page on techtools.cz and creates a Paste Share link for the extension worker.
(() => {
  if (location.origin !== 'https://techtools.cz' || location.pathname !== '/tools/magic-extension/session.html' || window.top !== window) return;
  const positive = value => Number.isSafeInteger(value) && value > 0;
  const SHARE_URL = /^https:\/\/techtools\.cz\/tools\/paste-share\/view\.html\?p=[A-Za-z0-9_-]{1,200}$/;
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('background.js') || sender.tab) return false;
    if (message?.type === 'cloud-ping') {
      respond({ ready: true });
      return false;
    }
    if (message?.type !== 'cloud-share' || !positive(message.account) || !positive(message.file)) return false;
    fetch('/cloud-space-api/files/' + message.file + '/share', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(180000),
      headers: { 'Content-Type': 'application/json', 'X-Expected-Account-Id': String(message.account) }, body: '{}',
    }).then(async response => {
      if (!response.ok) return { status: response.status };
      const data = await response.json();
      if (typeof data.url !== 'string' || !SHARE_URL.test(data.url) || !Number.isFinite(Date.parse(data.expires_at))) return { status: 502 };
      return { status: 201, url: data.url, expires: data.expires_at };
    }).then(respond, () => respond({ status: 503 }));
    return true;
  });
})();

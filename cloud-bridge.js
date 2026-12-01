// Run Cloud actions in the first-party website session for the extension popup.
(() => {
  if (location.origin !== 'https://techtools.cz' || window.top !== window) return;
  const positive = value => Number.isSafeInteger(value) && value > 0;
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('background.js') ||
        sender.tab || message?.type !== 'cloud-read') return false;
    const options = { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000) };
    let path;
    if (message.view === 'account') {
      path = '/shared-auth-api/me';
    } else if (message.view === 'files' && positive(message.account) && (message.before == null || positive(message.before))) {
      path = '/cloud-space-api/files' + (message.before ? '?before=' + message.before : '');
      options.headers = { 'X-Expected-Account-Id': String(message.account) };
    } else if (message.view === 'share' && positive(message.account) && positive(message.file)) {
      path = '/cloud-space-api/files/' + message.file + '/share';
      options.method = 'POST';
      options.headers = { 'Content-Type': 'application/json', 'X-Expected-Account-Id': String(message.account) };
      options.body = '{}';
      options.signal = AbortSignal.timeout(180000);
    } else if (message.view === 'download' && positive(message.account) && positive(message.file)) {
      // Navigation streams large files directly through Chrome's download manager.
      const link = document.createElement('a');
      link.href = '/cloud-space-api/files/' + message.file + '/download?expected_account_id=' + message.account;
      link.download = '';
      link.click();
      respond({ status: 202 });
      return false;
    } else {
      return false;
    }
    fetch(path, options).then(async response => {
      if (!response.ok) {
        if (message.view === 'files' && response.status === 403) {
          const error = await response.json().catch(() => null);
          if (error?.code === 'PREMIUM_REQUIRED') return { status: 403, code: 'PREMIUM_REQUIRED' };
        }
        return { status: response.status };
      }
      const data = await response.json();
      if (message.view === 'share') {
        if (typeof data.url !== 'string' || !/^https:\/\/techtools\.cz\/tools\/paste-share\/view\.html\?p=[A-Za-z0-9_-]+$/.test(data.url) ||
            !Number.isFinite(Date.parse(data.expires_at))) return { status: 502 };
        return { status: 201, url: data.url, expires: data.expires_at };
      }
      if (message.view === 'account') {
        if (!positive(data.id) || typeof data.username !== 'string') return { status: 502 };
        return { status: 200, account: { id: data.id, name: data.display_name || data.display || data.username } };
      }
      return { status: 200, files: data.files.map(({ id, name, size_bytes, uploaded_bytes, complete, created_at }) =>
        ({ id, name, size: size_bytes, uploaded: uploaded_bytes, complete, created: created_at })),
      next: data.next_before, available: data.storage_available };
    }).then(respond, () => respond({ status: 503 }));
    return true;
  });
})();

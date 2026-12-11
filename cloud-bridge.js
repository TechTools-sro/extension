// Runs only in the script-free helper page on techtools.cz. The server takes Cloud writes from a techtools.cz page alone,
// so the extension worker hands this page a Paste Share request, a new folder, or an upload reservation and its chunks.
(() => {
  if (location.origin !== 'https://techtools.cz' || location.pathname !== '/tools/magic-extension/session.html' || window.top !== window) return;
  const positive = value => Number.isSafeInteger(value) && value > 0;
  const SHARE_URL = /^https:\/\/techtools\.cz\/tools\/paste-share\/view\.html\?p=[A-Za-z0-9_-]{1,200}$/;
  const UPLOAD_KEY = /^[A-Za-z0-9_-]{16,64}$/;
  const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
  const CHUNK_MAX = 4 * 1024 * 1024;
  const CODE = /^[A-Z_]{1,40}$/;

  const send = (path, account, init) => fetch(path, {
    credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(180000), ...init,
    headers: { ...init.headers, 'X-Expected-Account-Id': String(account) },
  });

  // Only the upload state goes back: id, sizes and the done flag, or the status and a short error code.
  async function uploadReply(response) {
    const data = await response.json().catch(() => null);
    if (!response.ok) return { status: response.status, code: typeof data?.code === 'string' && CODE.test(data.code) ? data.code : null };
    if (!data || !positive(data.id) || !Number.isSafeInteger(data.size_bytes) || !Number.isSafeInteger(data.uploaded_bytes)) return { status: 502 };
    return { status: response.status, file: { id: data.id, size: data.size_bytes, uploaded: data.uploaded_bytes, complete: data.complete === true } };
  }

  function decode(data) {
    if (typeof data !== 'string' || data.length % 4 !== 0 || data.length > Math.ceil(CHUNK_MAX / 3) * 4 || !BASE64.test(data)) return null;
    const text = atob(data);
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return bytes.length > 0 && bytes.length <= CHUNK_MAX ? bytes : null;
  }

  function share(message) {
    return send('/cloud-space-api/files/' + message.file + '/share', message.account, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    }).then(async response => {
      if (!response.ok) return { status: response.status };
      const data = await response.json();
      if (typeof data.url !== 'string' || !SHARE_URL.test(data.url) || !Number.isFinite(Date.parse(data.expires_at))) return { status: 502 };
      return { status: 201, url: data.url, expires: data.expires_at };
    });
  }

  function reserve(message) {
    const { name, size, key } = message;
    if (typeof name !== 'string' || !name || name.length > 1024 || !Number.isSafeInteger(size) || size < 0 || typeof key !== 'string' || !UPLOAD_KEY.test(key)) return null;
    if (message.tier !== undefined && message.tier !== 'fast' && message.tier !== 'slow') return null;
    if (message.folder != null && !positive(message.folder)) return null;
    const body = { name, size_bytes: size, upload_key: key };
    if (message.tier) body.tier = message.tier;
    if (message.folder) body.folder_id = message.folder;
    return send('/cloud-space-api/files', message.account, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).then(uploadReply);
  }

  function chunk(message) {
    const bytes = positive(message.file) && Number.isSafeInteger(message.offset) && message.offset >= 0 ? decode(message.data) : null;
    if (!bytes) return null;
    return send('/cloud-space-api/files/' + message.file + '/chunks?offset=' + message.offset, message.account, {
      method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes,
    }).then(uploadReply);
  }

  // A folder for a dropped folder. Only its id goes back.
  function folder(message) {
    const { name } = message;
    if (typeof name !== 'string' || !name.trim() || name.length > 255 || /[\u0000-\u001f/\\]/.test(name)) return null;
    if (message.tier !== 'fast' && message.tier !== 'slow') return null;
    if (message.parent != null && !positive(message.parent)) return null;
    const body = { name, tier: message.tier };
    if (message.parent) body.parent_id = message.parent;
    return send('/cloud-space-api/folders', message.account, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).then(async response => {
      const data = await response.json().catch(() => null);
      if (!response.ok) return { status: response.status, code: typeof data?.code === 'string' && CODE.test(data.code) ? data.code : null };
      return positive(data?.id) ? { status: response.status, folder: { id: data.id } } : { status: 502 };
    });
  }

  const HANDLERS = { 'cloud-share': share, 'cloud-reserve': reserve, 'cloud-chunk': chunk, 'cloud-folder': folder };

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('background.js') || sender.tab) return false;
    if (message?.type === 'cloud-ping') {
      respond({ ready: true });
      return false;
    }
    const handler = Object.hasOwn(HANDLERS, message?.type) ? HANDLERS[message.type] : null;
    if (!handler || !positive(message.account) || (message.type === 'cloud-share' && !positive(message.file))) return false;
    const work = handler(message);
    if (!work) return false;
    work.then(respond, () => respond({ status: 503 }));
    return true;
  });
})();

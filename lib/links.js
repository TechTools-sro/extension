import { TECHTOOLS_ORIGIN } from './config.js';

const positive = (value) => Number.isSafeInteger(value) && value > 0;

// The one gate for every address the popup opens: https://techtools.cz with a plain path, nothing else.
export function techtoolsUrl(raw, { allowQuery = false } = {}) {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  const text = raw.trim();
  if (!text.startsWith('/') && !text.startsWith(`${TECHTOOLS_ORIGIN}/`)) return null;
  if (text.startsWith('//') || text.includes('\\')) return null;
  let url;
  try {
    url = new URL(text, `${TECHTOOLS_ORIGIN}/`);
  } catch {
    return null;
  }
  if (url.origin !== TECHTOOLS_ORIGIN || url.username || url.password || url.hash) return null;
  if (url.search && !allowQuery) return null;
  return url.href;
}

// A catalog entry may only point at a tool page on techtools.cz.
export function toolUrl(raw) {
  const href = techtoolsUrl(raw);
  if (!href) return null;
  return /^\/tools\/[a-z0-9][a-z0-9-]*\/(?:[a-z0-9][a-z0-9-]*\/)?(?:[a-z0-9][a-z0-9-]*\.html)?$/.test(new URL(href).pathname) ? href : null;
}

export function mailMessageUrl(mailbox, folder, uid) {
  if (!positive(uid) || typeof folder !== 'string' || !folder || folder.length > 200) return null;
  if (typeof mailbox !== 'string' || !/^[^\s@/?#]{1,64}@[a-z0-9.-]{1,190}$/i.test(mailbox)) return null;
  const params = new URLSearchParams({ mailbox: mailbox.toLowerCase(), folder, uid: String(uid) });
  return techtoolsUrl(`/tools/mail/?${params}`, { allowQuery: true });
}

export function cloudDownloadUrl(file, account) {
  if (!positive(file) || !positive(account)) return null;
  return techtoolsUrl(`/cloud-space-api/files/${file}/download?expected_account_id=${account}`, { allowQuery: true });
}

export function cloudFolderDownloadUrl(folder, account) {
  if (!positive(folder) || !positive(account)) return null;
  return techtoolsUrl(`/cloud-space-api/folders/${folder}/download?expected_account_id=${account}`, { allowQuery: true });
}

export function pasteShareUrl(raw) {
  if (typeof raw !== 'string' || !/^https:\/\/techtools\.cz\/tools\/paste-share\/view\.html\?p=[A-Za-z0-9_-]{1,200}$/.test(raw)) return null;
  return techtoolsUrl(raw, { allowQuery: true });
}

import { TECHTOOLS_ORIGIN } from './config.js';
import { shapeAccount, shapeFiles } from './cloud-format.js';

// Reads go straight from extension pages with the browser's TechTools sign-in. Writes go through the helper page.
export async function getJson(path, headers = {}) {
  try {
    const response = await fetch(TECHTOOLS_ORIGIN + path, { credentials: 'include', cache: 'no-store', redirect: 'error', headers, signal: AbortSignal.timeout(10000) });
    const data = await response.json().catch(() => null);
    return { status: response.status, data };
  } catch {
    return { status: 503, data: null };
  }
}

export async function readAccount() {
  const { status, data } = await getJson('/shared-auth-api/me');
  if (status !== 200) return { status: status === 401 ? 401 : 503 };
  const account = shapeAccount(data);
  return account ? { status: 200, account } : { status: 502 };
}

export async function readFiles(account, cursor) {
  const query = Number.isSafeInteger(cursor) && cursor > 0 ? '?before=' + cursor : '';
  const { status, data } = await getJson('/cloud-space-api/files' + query, { 'X-Expected-Account-Id': String(account) });
  if (status === 403 && data?.code === 'PREMIUM_REQUIRED') return { status: 403, code: 'PREMIUM_REQUIRED' };
  if (status !== 200) return { status };
  const list = shapeFiles(data);
  return list ? { status: 200, ...list } : { status: 502 };
}

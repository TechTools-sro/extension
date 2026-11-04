import { BRAIN_LOCK_URL, BRAIN_UNLOCK_URL } from './config.js';

const REFRESH_AFTER_MS = 5 * 60 * 1000;

// Only the ticket is taken from a message: the host and path always come from this file.
export function parseUnlockTicket(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (`${parsed.origin}${parsed.pathname}` !== BRAIN_UNLOCK_URL) return null;
  if (parsed.username || parsed.password || parsed.hash) return null;
  const keys = [...parsed.searchParams.keys()];
  if (keys.length !== 1 || keys[0] !== 'k') return null;
  const ticket = parsed.searchParams.get('k');
  return ticket ? ticket : null;
}

export function createBrain({ fetchImpl, now }) {
  let lastAction = null;
  let lastAt = 0;

  function call(url) {
    return fetchImpl(url, { credentials: 'include', redirect: 'manual', cache: 'no-store', referrerPolicy: 'no-referrer' }).catch(() => null);
  }

  function due(action) {
    const t = now();
    if (action === lastAction && t - lastAt < REFRESH_AFTER_MS) return false;
    lastAction = action;
    lastAt = t;
    return true;
  }

  return {
    async sync(unlockUrl) {
      const ticket = parseUnlockTicket(unlockUrl);
      if (!ticket) return { ok: false, error: 'bad_url' };
      if (due('unlock')) await call(`${BRAIN_UNLOCK_URL}?k=${encodeURIComponent(ticket)}`);
      return { ok: true };
    },
    async revoke(lockUrl) {
      if (lockUrl !== undefined && lockUrl !== BRAIN_LOCK_URL) return { ok: false, error: 'bad_url' };
      if (due('lock')) await call(BRAIN_LOCK_URL);
      return { ok: true };
    },
  };
}

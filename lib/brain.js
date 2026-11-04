import { BRAIN_LOCK_URL, BRAIN_UNLOCK_URL } from './config.js';

const REFRESH_AFTER_MS = 5 * 60 * 1000;
const THROTTLE_KEY = 'brainThrottle';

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

// The worker dies after 30 s idle, so the throttle lives in storage.session.
export function createBrain({ fetchImpl, now, session }) {
  let lastAction = null;
  let lastAt = 0;
  let loading = null;

  function load() {
    loading = loading ?? session.get([THROTTLE_KEY]).then((stored) => {
      lastAction = stored[THROTTLE_KEY]?.action ?? null;
      lastAt = stored[THROTTLE_KEY]?.at ?? 0;
    }).catch(() => {});
    return loading;
  }

  function call(url) {
    return fetchImpl(url, { credentials: 'include', redirect: 'manual', cache: 'no-store', referrerPolicy: 'no-referrer' }).catch(() => null);
  }

  async function due(action) {
    await load();
    const t = now();
    if (action === lastAction && t - lastAt < REFRESH_AFTER_MS) return false;
    lastAction = action;
    lastAt = t;
    await session.set({ [THROTTLE_KEY]: { action, at: t } }).catch(() => {});
    return true;
  }

  return {
    async sync(unlockUrl) {
      const ticket = parseUnlockTicket(unlockUrl);
      if (!ticket) return { ok: false, error: 'bad_url' };
      if (await due('unlock')) await call(`${BRAIN_UNLOCK_URL}?k=${encodeURIComponent(ticket)}`);
      return { ok: true };
    },
    async revoke(lockUrl) {
      if (lockUrl !== undefined && lockUrl !== BRAIN_LOCK_URL) return { ok: false, error: 'bad_url' };
      if (await due('lock')) await call(BRAIN_LOCK_URL);
      return { ok: true };
    },
  };
}

import { ALARM_MAIL, MAIL_MINUTES, MAIL_WATCH_KEY, TECHTOOLS_ORIGIN } from './config.js';
import { unreadFor } from './mail.js';

const UNSEEN_URL = `${TECHTOOLS_ORIGIN}/mail-api/unseen`;
const MAX_COUNT = 1000000;

// The unread count on the toolbar. It polls only after the popup saw a signed-in mailbox, and stops at the first sign-out.
export function createMailWatch(chrome, badge, { fetchImpl = (...args) => fetch(...args) } = {}) {
  async function start(count) {
    await chrome.storage.local.set({ [MAIL_WATCH_KEY]: true });
    if (!(await chrome.alarms.get(ALARM_MAIL))) await chrome.alarms.create(ALARM_MAIL, { periodInMinutes: MAIL_MINUTES });
    await badge.setMail(count);
  }

  async function stop() {
    await chrome.storage.local.remove(MAIL_WATCH_KEY);
    await chrome.alarms.clear(ALARM_MAIL);
    await badge.setMail(0);
  }

  async function poll() {
    const stored = await chrome.storage.local.get([MAIL_WATCH_KEY]);
    if (stored[MAIL_WATCH_KEY] !== true) {
      await chrome.alarms.clear(ALARM_MAIL);
      return;
    }
    let response;
    try {
      response = await fetchImpl(UNSEEN_URL, { credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000) });
    } catch {
      return;
    }
    if (response.status === 401) {
      await stop();
      return;
    }
    if (!response.ok) return;
    const count = unreadFor(await response.json().catch(() => null), null);
    if (count !== null) await badge.setMail(count);
  }

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm?.name === ALARM_MAIL) poll().catch(() => {});
  });

  return {
    poll,
    pageActions: {
      mailSeen: async (message) => {
        const count = message?.count;
        if (!Number.isSafeInteger(count) || count < 0 || count > MAX_COUNT) return { ok: false, error: 'count' };
        await start(count);
        return { ok: true };
      },
      mailGone: async () => {
        await stop();
        return { ok: true };
      },
    },
  };
}

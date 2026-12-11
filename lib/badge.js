import { badgeCount } from './mail.js';

const KEY = 'badgeState';
const WARN = '#ffb454';
const MAIL = '#3b82f6';

// An Activity warning beats the unread count, and the count beats the pause mark.
export function composeBadge({ activity = '', mail = 0 } = {}) {
  if (activity === '!') return { text: '!', color: WARN };
  const count = badgeCount(mail);
  if (count) return { text: count, color: MAIL };
  if (activity) return { text: activity, color: WARN };
  return { text: '', color: null };
}

// The worker dies often, so both inputs live in storage.session. Only a number and a short mark are kept.
export function createBadge(chrome) {
  let state = null;
  let tail = Promise.resolve();

  async function load() {
    if (state) return state;
    const stored = await chrome.storage.session.get([KEY]).catch(() => ({}));
    state = { activity: '', mail: 0, ...(stored?.[KEY] ?? {}) };
    return state;
  }

  function update(patch) {
    tail = tail.then(async () => {
      const current = await load();
      Object.assign(current, patch);
      await chrome.storage.session.set({ [KEY]: { activity: current.activity, mail: current.mail } }).catch(() => {});
      const { text, color } = composeBadge(current);
      await Promise.resolve(chrome.action?.setBadgeText?.({ text })).catch(() => {});
      if (color) await Promise.resolve(chrome.action?.setBadgeBackgroundColor?.({ color })).catch(() => {});
    }).catch(() => {});
    return tail;
  }

  return {
    setActivity: (activity) => update({ activity }),
    setMail: (count) => update({ mail: Number.isSafeInteger(count) && count > 0 ? count : 0 }),
  };
}

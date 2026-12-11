export const MAIL_LIST_SIZE = 10;

const positive = (value) => Number.isSafeInteger(value) && value > 0;
const clean = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '');

// The list keeps sender, subject, date and the unread mark. Bodies, recipients, sizes and attachments are dropped here.
export function shapeMessages(data, limit = MAIL_LIST_SIZE) {
  if (!data || !Array.isArray(data.messages)) return null;
  return data.messages
    .filter((message) => message && positive(message.uid))
    .slice(0, limit)
    .map((message) => {
      const from = Array.isArray(message.from) ? message.from.find((entry) => entry && typeof entry === 'object') : null;
      const email = clean(from?.email, 254);
      const date = typeof message.date === 'string' && Number.isFinite(Date.parse(message.date)) ? message.date : '';
      return {
        uid: message.uid,
        from: clean(from?.name, 120) || email,
        email,
        subject: clean(message.subject, 300),
        date,
        unread: message.seen === false,
      };
    });
}

// The INBOX unread count of the mailbox the list shows, or null when the server could not say.
export function unreadFor(data, mailbox) {
  if (!data || typeof data.counts !== 'object' || data.counts === null) return null;
  const active = typeof mailbox === 'string' && mailbox ? mailbox : data.active;
  if (typeof active !== 'string') return null;
  const count = data.counts[active];
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

export function activeMailbox(session) {
  if (session?.authenticated !== true || typeof session.active !== 'string') return null;
  return /^[^\s@/?#]{1,64}@[a-z0-9.-]{1,190}$/i.test(session.active) ? session.active.toLowerCase() : null;
}

export function badgeCount(count) {
  if (!Number.isSafeInteger(count) || count <= 0) return '';
  return count > 99 ? '99+' : String(count);
}

export function formatMailDate(value, locale, now = new Date()) {
  const date = new Date(typeof value === 'string' ? Date.parse(value) : NaN);
  if (!Number.isFinite(date.getTime())) return '';
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(date);
  const sameYear = date.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(locale, sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}

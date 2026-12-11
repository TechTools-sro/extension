import { icon, send } from './lib/ui.js';
import { locale, strings } from './lib/i18n.js';
import { mailMessageUrl } from './lib/links.js';
import { activeMailbox, formatMailDate, shapeMessages, unreadFor } from './lib/mail.js';

const API = 'https://techtools.cz';
const FOLDER = 'INBOX';
const el = (id) => document.getElementById(id);
const t = strings({
  title: 'Inbox', open: 'Open Mail', wait: 'Opening your mailbox…', guest: 'Sign in to TechTools to see your latest mail here.',
  sign: 'Sign in to TechTools', none: 'Your TechTools account has no @techtools.cz mailbox.', create: 'Get a mailbox',
  empty: 'Your inbox is empty.', error: 'Could not load your mail.', retry: 'Try again', unread: 'Unread',
  noSubject: '(no subject)', unknown: 'Unknown sender', count: (n) => (n === 1 ? '1 unread' : `${n} unread`),
}, {
  title: 'Doručená pošta', open: 'Otevřít Mail', wait: 'Otevírám schránku…', guest: 'Přihlaste se do TechTools a uvidíte tu nejnovější poštu.',
  sign: 'Přihlásit se do TechTools', none: 'Váš účet TechTools nemá schránku @techtools.cz.', create: 'Založit schránku',
  empty: 'Doručená pošta je prázdná.', error: 'Poštu se nepodařilo načíst.', retry: 'Zkusit znovu', unread: 'Nepřečteno',
  noSubject: '(bez předmětu)', unknown: 'Neznámý odesílatel', count: (n) => `nepřečteno: ${n}`,
});

el('mailTitle').textContent = t.title;
el('mailOpen').textContent = t.open;
el('mailOpen').append(icon('external'));
el('mailSignIn').textContent = t.sign;
el('mailCreate').textContent = t.create;
el('mailRetry').textContent = t.retry;
el('mailHero').append(icon('mail'));

// Senders and subjects stay in this page while it is open. Only the unread count goes to the worker, for the badge.
let generation = 0;
let loaded = false;
let busy = false;

async function call(path, init = {}) {
  try {
    const response = await fetch(API + path, { credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000), ...init });
    return { status: response.status, data: await response.json().catch(() => null) };
  } catch {
    return { status: 0, data: null };
  }
}

function state({ notice = '', signIn = false, create = false, retry = false, account = '' } = {}) {
  el('mailNotice').textContent = notice;
  el('mailSignIn').hidden = !signIn;
  el('mailCreate').hidden = !create;
  el('mailRetry').hidden = !retry;
  el('mailAccount').textContent = account;
}

function row(message, mailbox) {
  const href = mailMessageUrl(mailbox, FOLDER, message.uid);
  if (!href) return null;
  const item = document.createElement('li');
  const link = document.createElement('a');
  link.className = 'mail-row' + (message.unread ? ' is-unread' : '');
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  const top = document.createElement('span');
  top.className = 'mail-top';
  const from = document.createElement('span');
  from.className = 'mail-from';
  from.textContent = message.from || t.unknown;
  if (message.email) from.title = message.email;
  const date = document.createElement('time');
  date.className = 'mail-date';
  date.textContent = formatMailDate(message.date, locale);
  if (message.date) date.dateTime = message.date;
  top.append(from, date);
  const subject = document.createElement('span');
  subject.className = 'mail-subject';
  subject.textContent = message.subject || t.noSubject;
  if (message.unread) {
    const dot = document.createElement('span');
    dot.className = 'mail-dot';
    dot.title = t.unread;
    dot.setAttribute('aria-label', t.unread);
    top.prepend(dot);
  }
  link.append(top, subject);
  item.append(link);
  return item;
}

async function mailbox(version) {
  const session = await call('/mail-api/session');
  if (version !== generation) return { gone: true };
  if (session.status !== 200) return { error: true };
  const active = activeMailbox(session.data);
  if (active) return { mailbox: active };
  const me = await call('/shared-auth-api/me');
  if (version !== generation) return { gone: true };
  if (me.status === 401) return { guest: true };
  if (me.status !== 200) return { error: true };
  // The same single sign-on TechTools Mail runs on its own page load: it opens the account's own mailbox, never another.
  const sso = await call('/mail-api/sso', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-TechTools-Mail': '1' }, body: '{}' });
  if (version !== generation) return { gone: true };
  if (sso.status === 200 && sso.data?.no_mailbox === true) return { none: true };
  if (sso.status === 401) return { guest: true };
  const opened = sso.status === 200 ? activeMailbox({ authenticated: true, active: sso.data?.active }) : null;
  return opened ? { mailbox: opened } : { error: true };
}

async function load() {
  if (busy) return;
  busy = true;
  const version = generation;
  try {
    if (!loaded) state({ notice: t.wait });
    const found = await mailbox(version);
    if (found.gone) return;
    if (found.guest || found.none) {
      el('mailList').replaceChildren();
      loaded = false;
      state(found.guest ? { notice: t.guest, signIn: true } : { notice: t.none, create: true });
      send('mailGone');
      return;
    }
    if (found.error) {
      if (!loaded) state({ notice: t.error, retry: true });
      return;
    }
    const [list, unseen] = await Promise.all([
      call(`/mail-api/messages?folder=${FOLDER}&page=1&per_page=10`),
      call('/mail-api/unseen'),
    ]);
    if (version !== generation) return;
    if (list.status === 401) {
      el('mailList').replaceChildren();
      loaded = false;
      state({ notice: t.guest, signIn: true });
      send('mailGone');
      return;
    }
    const messages = list.status === 200 ? shapeMessages(list.data) : null;
    if (!messages) {
      if (!loaded) state({ notice: t.error, retry: true });
      return;
    }
    el('mailList').replaceChildren(...messages.map((message) => row(message, found.mailbox)).filter(Boolean));
    loaded = true;
    const count = unseen.status === 200 ? unreadFor(unseen.data, found.mailbox) : null;
    state({ notice: messages.length ? '' : t.empty, account: count ? `${found.mailbox} · ${t.count(count)}` : found.mailbox });
    if (count !== null) send('mailSeen', { count });
  } finally {
    busy = false;
  }
}

el('mailRetry').addEventListener('click', () => load());

export const mailPanel = {
  show() {
    load();
  },
  hide() {
    generation++;
    busy = false;
    loaded = false;
    el('mailList').replaceChildren();
    state();
  },
};

const SVG_NS = 'http://www.w3.org/2000/svg';

const ICONS = {
  close: ['M6 6l12 12', 'M18 6L6 18'],
};

export function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name]) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

export function send(action, payload = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action, ...payload }, (reply) => {
      resolve(chrome.runtime.lastError ? null : reply);
    });
  });
}

export function byId(id) {
  return document.getElementById(id);
}

export function formatAgo(ms, nowMs = Date.now()) {
  const seconds = Math.max(0, Math.round((nowMs - ms) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

export const REVOKED_TEXT = 'This id belonged to an account that was closed. Tracking stopped and nothing is sent. Generate a new id to start again.';

function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

// One wording of a sync result for every page, so a failure reads the same everywhere.
export function describeSync(result, pending = 0) {
  if (!result) return { text: 'Nothing has been sent yet.', tone: '' };
  const waiting = pending > 0 ? ` ${plural(pending, 'row')} still waiting.` : '';
  if (result.error === 'network') return { text: `Could not reach techtools.cz. It will try again.${waiting}`, tone: 'bad' };
  if (result.error === 'bad_response') return { text: `The server gave an answer that is not the API. It will try again.${waiting}`, tone: 'bad' };
  if (result.error === 'no_consent') return { text: 'Tracking has not been started yet.', tone: 'bad' };
  if (result.error === 'revoked') return { text: REVOKED_TEXT, tone: 'bad' };
  if (result.code === 'INVALID_USER_ID' || result.code === 'invalid_user_id') {
    return { text: 'The server refused this id, so the rows were dropped. Generate a new id in the settings.', tone: 'bad' };
  }
  if (result.dropped > 0) return { text: `The server refused the request (${result.error}), so ${plural(result.dropped, 'row')} were dropped.${waiting}`, tone: 'bad' };
  if (result.error) return { text: `The server answered ${result.error.replace('http_', 'HTTP ')}. It will try again.${waiting}`, tone: 'bad' };
  if (!result.sent) return { text: `Nothing new to send.${waiting}`, tone: 'ok' };
  const parts = [`Sent ${plural(result.sent, 'row')}`];
  if (result.duplicates) parts.push(`${result.duplicates} already stored`);
  if (result.rejected) parts.push(`${result.rejected} refused by the server`);
  return { text: `${parts.join(', ')}.${waiting}`, tone: result.rejected ? 'bad' : 'ok' };
}

export function setNote(element, { text, tone }) {
  element.textContent = text;
  element.classList.toggle('note-bad', tone === 'bad');
  element.classList.toggle('note-ok', tone === 'ok');
}

// Renders the removable list of excluded domains. The caller decides what removal does.
export function renderExclusions(list, domains, onRemove, emptyText) {
  list.replaceChildren();
  if (domains.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'note';
    empty.textContent = emptyText;
    list.append(empty);
    return;
  }
  for (const domain of domains) {
    const chip = document.createElement('div');
    chip.className = 'chip';
    const name = document.createElement('span');
    name.textContent = domain;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Stop excluding ${domain}`);
    remove.append(icon('close'));
    remove.addEventListener('click', () => onRemove(domain));
    chip.append(name, remove);
    list.append(chip);
  }
}

// The live sample shows on real strings what the current settings send and keep.
export function renderSample(root, settings) {
  const sample = { scheme: 'https://', user: 'me:secret@', host: 'shop.example', path: '/orders/1042', query: '?token=8fk2', fragment: '#details', title: 'Your order 1042' };
  root.replaceChildren();
  const row = (label, build) => {
    const wrap = document.createElement('div');
    wrap.className = 'wire-row';
    const name = document.createElement('span');
    name.className = 'wire-label';
    name.textContent = label;
    wrap.append(name);
    build(wrap);
    root.append(wrap);
  };
  const piece = (parent, text, kept) => {
    const span = document.createElement('span');
    span.className = kept ? 'sent' : 'gone';
    span.textContent = text;
    parent.append(span);
  };
  row('Page address', (wrap) => {
    piece(wrap, sample.scheme, true);
    piece(wrap, sample.user, false);
    piece(wrap, sample.host, true);
    piece(wrap, sample.path, !settings.domainOnly);
    piece(wrap, sample.query, false);
    piece(wrap, sample.fragment, false);
  });
  row('Page title', (wrap) => {
    piece(wrap, sample.title, settings.sendTitles && !settings.domainOnly);
  });
}

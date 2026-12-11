import { TRACKING_PERMISSIONS } from './config.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const ICONS = {
  close: ['M6 6l12 12', 'M18 6L6 18'],
  pass: ['M5 11h14v10H5z', 'M8 11V7a4 4 0 0 1 8 0v4', 'M12 15v2'],
  key: ['M10.5 13.5a4 4 0 1 1 3-3L21 18v3h-3v-2h-2v-2h-2z', 'M7 10h.01'],
  passkey: ['M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M3 21v-1a6 6 0 0 1 9-5.2', 'M18 13a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z', 'M18 18v4', 'M18 20.5h2'],
  copy: ['M9 9h11v11H9z', 'M5 15H4V4h11v1'],
  user: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M4 21a8 8 0 0 1 16 0'],
  eye: ['M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
  dice: ['M4 4h16v16H4z', 'M8.5 8.5h.01', 'M15.5 15.5h.01', 'M12 12h.01'],
  edit: ['M4 20h4L19 9l-4-4L4 16z', 'M14 6l4 4'],
  fill: ['M4 12h11', 'M11 8l4 4-4 4', 'M15 4h5v16h-5'],
  activity: ['M3 12h4l3 7 4-14 3 7h4'],
  search: ['M16.5 10.5a6 6 0 1 1-12 0 6 6 0 1 1 12 0z', 'M15 15l5 5'],
  tools: ['M4 4h6v6H4z', 'M14 4h6v6h-6z', 'M4 14h6v6H4z', 'M14 14h6v6h-6z'],
  mail: ['M4 6h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z', 'M3.5 7l8.5 6 8.5-6'],
  cloud: ['M7 18h10.5a4.5 4.5 0 0 0 .5-8.97A6 6 0 0 0 6.34 8.1 5 5 0 0 0 7 18z'],
  download: ['M12 4v11', 'M7 10l5 5 5-5', 'M5 20h14'],
  upload: ['M12 16V5', 'M7 10l5-5 5 5', 'M5 20h14'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  chevron: ['M9 6l6 6-6 6'],
  bolt: ['M13 3L5 14h6l-1 7 8-11h-6z'],
  disk: ['M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0', 'M4 6v12c0 1.66 3.58 3 8 3s8-1.34 8-3V6', 'M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3'],
  retry: ['M20 11a8 8 0 1 0-2.34 5.66', 'M20 4v7h-7'],
  alert: ['M12 8v5', 'M12 16.5v.5', 'M10.3 3.9L2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z'],
  share: ['M12 3v12', 'M8 7l4-4 4 4', 'M5 12v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7'],
  external: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5'],
  file: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5'],
  doc: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5', 'M9 13h6', 'M9 17h4'],
  pdf: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5', 'M9 13h6', 'M9 17h6'],
  image: ['M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z', 'M10.5 9.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0z', 'M20 15l-5-5L5 20'],
  video: ['M4 6h11a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z', 'M16 10l5-3v10l-5-3'],
  audio: ['M9 18V5l11-2v13', 'M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0z', 'M20 16a3 3 0 1 1-6 0 3 3 0 1 1 6 0z'],
  archive: ['M3 4h18v4H3z', 'M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8', 'M10 12h4'],
  sheet: ['M4 4h16v16H4z', 'M4 10h16', 'M4 15h16', 'M10 4v16'],
  slides: ['M3 4h18', 'M4 4v11a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V4', 'M12 16v4', 'M8 20h8'],
  code: ['M8 8l-4 4 4 4', 'M16 8l4 4-4 4', 'M13.5 5l-3 14'],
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

// Called first in a click handler: Chrome shows its prompt only for a user gesture.
export async function requestActivityAccess() {
  try {
    return await chrome.permissions.request({ permissions: [...TRACKING_PERMISSIONS] });
  } catch {
    return false;
  }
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
  if (result.error === 'no_consent') return { text: 'Activity is off.', tone: 'bad' };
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

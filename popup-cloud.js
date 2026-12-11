import { icon } from './lib/ui.js';
import { locale, strings } from './lib/i18n.js';
import { cloudDownloadUrl, pasteShareUrl } from './lib/links.js';
import { fileKind, formatDate, formatSize, shapeAccount, shapeFiles, shareable, splitName, uploadShare } from './lib/cloud-format.js';

const API = 'https://techtools.cz';
const el = id => document.getElementById(id);
const t = strings({
  copyLink: 'Copy link', close: 'Close', copied: 'Link copied.', preparing: 'Creating your link…',
  expires: 'This link is valid for one year, until ', shareError: 'Could not get the link. Close this dialog and try again.',
  selectCopy: 'The link is selected. Press Ctrl+C or ⌘C to copy it.',
  out: 'Signed out', wait: 'Checking your account…', guest: 'Sign in to see your files.',
  premium: 'Get Premium', locked: 'Activate free TechTools Premium to get 5 GB in TechTools Cloud.',
  sign: 'Sign in to TechTools', empty: 'No files yet.', offline: 'File storage is unavailable.',
  error: 'Could not load TechTools Cloud.', more: 'More files', retry: 'Try again', mail: 'Open in Mail',
  share: 'Share', download: 'Download', partial: 'Incomplete upload', limit: 'Paste Share supports files from 1 B to 250 MiB.',
  partialShort: 'Incomplete', of: ' of ', uploaded: 'Uploaded ', changed: 'The signed-in account changed. The list was reloaded.',
}, {
  copyLink: 'Kopírovat odkaz', close: 'Zavřít', copied: 'Odkaz zkopírován.', preparing: 'Vytvářím odkaz…',
  expires: 'Odkaz platí jeden rok, do ', shareError: 'Odkaz se nepodařilo načíst. Zavřete dialog a zkuste to znovu.',
  selectCopy: 'Odkaz je označený. Zkopírujte ho pomocí Ctrl+C nebo ⌘C.',
  out: 'Odhlášeno', wait: 'Ověřuji účet…', guest: 'Pro soubory se přihlaste ke svému účtu.',
  premium: 'Získat Premium', locked: 'Pro 5 GB v TechTools Cloud si aktivujte bezplatné Premium.',
  sign: 'Přihlásit se do TechTools', empty: 'Zatím žádné soubory.', offline: 'Úložiště souborů není dostupné.',
  error: 'TechTools Cloud se nepodařilo načíst.', more: 'Další soubory', retry: 'Zkusit znovu', mail: 'Otevřít v Mailu',
  share: 'Sdílet', download: 'Stáhnout', partial: 'Nedokončené nahrávání', limit: 'Paste Share podporuje soubory od 1 B do 250 MiB.',
  partialShort: 'Nedokončeno', of: ' z ', uploaded: 'Nahráno ', changed: 'Přihlášený účet se změnil. Seznam byl znovu načten.',
});

el('cloudSignIn').textContent = t.sign;
el('cloudPremium').textContent = t.premium;
el('cloudMore').textContent = t.more;
el('cloudMail').textContent = t.mail;
el('cloudMail').append(icon('external'));
el('cloudRetry').textContent = t.retry;
el('cloudHero').append(icon('cloud'));

// Account names and file lists live in this page only, for as long as the popup is open.
let identity = null, next = null, loaded = false, generation = 0, visible = false;
const shareDialog = el('cloudShare');
const shareInput = el('cloudShareUrl');
const shareCopy = el('cloudShareCopy');
const shareStatus = el('cloudShareStatus');
let shareRevision = 0, port = null, serial = 0;
const pending = new Map();

async function getJson(path, headers = {}) {
  try {
    const response = await fetch(API + path, { credentials: 'include', cache: 'no-store', redirect: 'error', headers, signal: AbortSignal.timeout(10000) });
    const data = await response.json().catch(() => null);
    return { status: response.status, data };
  } catch {
    return { status: 503, data: null };
  }
}

async function readAccount() {
  const { status, data } = await getJson('/shared-auth-api/me');
  if (status !== 200) return { status: status === 401 ? 401 : 503 };
  const account = shapeAccount(data);
  return account ? { status: 200, account } : { status: 502 };
}

async function readFiles(account, cursor) {
  const query = Number.isSafeInteger(cursor) && cursor > 0 ? '?before=' + cursor : '';
  const { status, data } = await getJson('/cloud-space-api/files' + query, { 'X-Expected-Account-Id': String(account) });
  if (status === 403 && data?.code === 'PREMIUM_REQUIRED') return { status: 403, code: 'PREMIUM_REQUIRED' };
  if (status !== 200) return { status };
  const list = shapeFiles(data);
  return list ? { status: 200, ...list } : { status: 502 };
}

shareCopy.textContent = t.copyLink;
el('cloudShareClose').textContent = t.close;
el('cloudShareClose').onclick = () => shareDialog.close();
shareDialog.addEventListener('close', () => {
  shareRevision++;
  shareInput.value = '';
  shareInput.hidden = shareCopy.hidden = true;
  shareStatus.textContent = el('cloudShareName').textContent = '';
});
shareCopy.onclick = async () => {
  const revision = shareRevision;
  try {
    await navigator.clipboard.writeText(shareInput.value);
    if (revision === shareRevision) shareStatus.textContent = t.copied;
  } catch {
    if (revision !== shareRevision) return;
    shareInput.focus();
    shareInput.select();
    shareStatus.textContent = t.selectCopy;
  }
};

// Share is the one write: the worker runs it in a techtools.cz helper page. The port keeps the worker awake meanwhile.
function shareRequest(account, file) {
  if (!port) {
    const connection = chrome.runtime.connect({ name: 'tt-cloud' });
    port = connection;
    connection.onMessage.addListener(reply => {
      const done = pending.get(reply?.seq);
      if (done) { pending.delete(reply.seq); done(reply); }
    });
    connection.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (port === connection) port = null;
      for (const done of pending.values()) done({ status: 503 });
      pending.clear();
    });
  }
  return new Promise(resolve => {
    const seq = ++serial;
    const keepAlive = setInterval(() => {
      try {
        port?.postMessage({ view: 'ping' });
      } catch {
        // A closed port already answered the request with 503.
      }
    }, 20000);
    pending.set(seq, reply => { clearInterval(keepAlive); resolve(reply); });
    try { port.postMessage({ view: 'share', seq, account, file }); }
    catch { pending.delete(seq); clearInterval(keepAlive); resolve({ status: 503 }); }
  });
}

function showLimit(file) {
  if (shareDialog.open) return;
  shareRevision++;
  el('cloudShareName').textContent = file.name;
  shareStatus.textContent = t.limit;
  shareDialog.showModal();
}

async function showShare(file, account) {
  if (shareDialog.open) return;
  const revision = ++shareRevision;
  el('cloudShareName').textContent = file.name;
  shareStatus.textContent = t.preparing;
  shareInput.value = '';
  shareInput.hidden = shareCopy.hidden = true;
  shareDialog.showModal();
  const reply = await shareRequest(account, file.id);
  if (!shareDialog.open || revision !== shareRevision || identity !== account) return;
  const url = reply.status === 201 ? pasteShareUrl(reply.url) : null;
  if (!url || !Number.isFinite(Date.parse(reply.expires))) {
    if (reply.status === 401 || reply.status === 409) {
      reset();
      el('cloudNotice').textContent = t.changed;
      await refresh();
    } else { shareStatus.textContent = t.shareError; }
    return;
  }
  shareInput.value = url;
  shareStatus.textContent = t.expires + new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(new Date(reply.expires)) + '.';
  shareInput.hidden = shareCopy.hidden = false;
  shareCopy.focus();
}

function reset() {
  if (shareDialog.open) shareDialog.close();
  identity = null;
  next = null;
  loaded = false;
  el('cloudAccount').textContent = '';
  el('cloudPremium').hidden = true;
  el('cloudFiles').replaceChildren();
  el('cloudMail').hidden = el('cloudMore').hidden = el('cloudSignIn').hidden = el('cloudRetry').hidden = true;
}

function unavailable(guest) {
  reset();
  if (guest) el('cloudAccount').textContent = t.out;
  el('cloudNotice').textContent = guest ? t.guest : t.error;
  el('cloudRetry').hidden = guest;
  el('cloudSignIn').hidden = !guest;
}

function download(file, account) {
  const url = cloudDownloadUrl(file.id, account);
  if (!url) return;
  // The server checks the account in the address and answers with an attachment, so Chrome saves it and closes the tab.
  chrome.tabs.create({ url, active: false }).catch(() => { el('cloudNotice').textContent = t.error; });
}

function fileRow(file, available, account) {
  const item = document.createElement('li');
  item.className = 'cloud-row';
  const kind = document.createElement('span');
  kind.className = 'cloud-icon kind-' + fileKind(file.name);
  kind.append(icon(fileKind(file.name)));
  const text = document.createElement('div');
  text.className = 'cloud-text';
  const name = document.createElement('span');
  name.className = 'cloud-name';
  name.title = file.name;
  const { stem, ext } = splitName(file.name);
  const stemPart = document.createElement('span');
  stemPart.className = 'cloud-stem';
  stemPart.textContent = stem;
  const extPart = document.createElement('span');
  extPart.className = 'cloud-ext';
  extPart.textContent = ext;
  name.append(stemPart, extPart);
  const meta = document.createElement('span');
  meta.className = 'cloud-meta';
  const size = formatSize(file.size, locale);
  const date = formatDate(file.created, locale);
  const progress = uploadShare(file);
  if (file.complete) {
    meta.textContent = [size, date].filter(Boolean).join(' · ');
  } else {
    item.classList.add('is-partial');
    const percent = progress === null ? '' : new Intl.NumberFormat(locale, { style: 'percent' }).format(progress);
    meta.textContent = t.partialShort + ' · ' + (percent ? percent + t.of : '') + size;
    meta.title = t.partial + (percent ? ' · ' + t.uploaded + percent + t.of + size : '');
  }
  text.append(name, meta);
  if (!file.complete && progress !== null) {
    const bar = document.createElement('span');
    bar.className = 'cloud-progress';
    const fill = document.createElement('span');
    fill.style.width = Math.round(progress * 100) + '%';
    bar.append(fill);
    text.append(bar);
  }
  item.append(kind, text);
  const actions = document.createElement('div');
  actions.className = 'cloud-actions';
  function action(label, glyph, fn) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'icon-btn';
    button.title = label;
    button.setAttribute('aria-label', label + ' ' + file.name);
    button.append(icon(glyph));
    button.addEventListener('click', fn);
    actions.append(button);
    return button;
  }
  if (file.complete && available) {
    action(t.download, 'download', () => download(file, account));
    if (shareable(file)) {
      action(t.share, 'share', () => showShare(file, account));
    } else {
      const limited = action(t.share, 'share', () => showLimit(file));
      limited.setAttribute('aria-disabled', 'true');
      limited.title = t.limit;
    }
  }
  if (actions.childElementCount) item.append(actions);
  return item;
}

async function list(account, cursor, version) {
  el('cloudMore').disabled = true;
  const data = await readFiles(account, cursor);
  if (version !== generation || account !== identity) return;
  el('cloudMore').disabled = false;
  if (data.status === 403 && data.code === 'PREMIUM_REQUIRED') {
    loaded = false;
    next = null;
    el('cloudFiles').replaceChildren();
    el('cloudMore').hidden = el('cloudMail').hidden = true;
    el('cloudNotice').textContent = t.locked;
    el('cloudPremium').hidden = false;
    return;
  }
  if (data.status === 401 || data.status === 409) {
    reset();
    if (data.status === 409) el('cloudNotice').textContent = t.changed;
    queueMicrotask(refresh);
    return;
  }
  if (data.status !== 200) { unavailable(false); return; }
  loaded = true;
  el('cloudPremium').hidden = true;
  el('cloudMail').hidden = false;
  for (const file of data.files) el('cloudFiles').append(fileRow(file, data.available, account));
  for (const stem of el('cloudFiles').querySelectorAll('.cloud-stem:not(.is-cut)')) {
    stem.classList.toggle('is-cut', stem.scrollWidth > stem.clientWidth);
  }
  next = data.next;
  el('cloudMore').hidden = !next;
  el('cloudNotice').textContent = !data.available ? t.offline : el('cloudFiles').childElementCount ? '' : t.empty;
}

let checking = false;
async function refresh() {
  if (!visible || checking || document.hidden) return;
  const version = generation;
  checking = true;
  try {
    if (!identity) el('cloudNotice').textContent = t.wait;
    const reply = await readAccount();
    if (version !== generation) return;
    if (reply.status !== 200) { unavailable(reply.status === 401); return; }
    if (identity !== reply.account.id) {
      reset();
      identity = reply.account.id;
    }
    el('cloudAccount').textContent = reply.account.name;
    if (!loaded) await list(identity, null, version);
  } finally {
    if (version === generation) checking = false;
  }
}

el('cloudMore').addEventListener('click', () => { if (next && identity) list(identity, next, generation); });
el('cloudRetry').addEventListener('click', () => { reset(); refresh(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
window.addEventListener('focus', () => refresh());

export const cloudPanel = {
  show() {
    visible = true;
    refresh();
  },
  hide() {
    visible = false;
    generation++;
    checking = false;
    reset();
    el('cloudNotice').textContent = '';
  },
};

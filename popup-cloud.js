import { icon } from './lib/ui.js';
import { locale, strings } from './lib/i18n.js';
import { cloudDownloadUrl, pasteShareUrl } from './lib/links.js';
import { fileKind, formatDate, formatSize, shareable, splitName, uploadShare } from './lib/cloud-format.js';
import { readAccount, readFiles } from './lib/cloud-api.js';
import { queueFiles } from './lib/drop-queue.js';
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
  dropHere: 'Drop files here to upload to TechTools Cloud', choose: 'Choose files', clear: 'Dismiss failed',
  waiting: 'Waiting', failed: 'Not uploaded', retry: 'Try again', dismiss: 'Remove', newBadge: 'New',
  uploadingTitle: (n, all) => `Uploading ${n} of ${all}`, failedTitle: n => (n === 1 ? '1 file was not uploaded' : `${n} files were not uploaded`),
  left: 'left', toastOne: name => `Uploaded: ${name}`, toastMany: n => `${n} files uploaded`,
  queueError: 'The files could not be prepared for upload. Try again.',
  codes: {
    PREMIUM_REQUIRED: 'Needs TechTools Premium.', QUOTA_EXCEEDED: 'Not enough space left in TechTools Cloud.',
    FILE_TOO_LARGE: 'A file can be up to 100 GB.', FILE_LIMIT: 'TechTools Cloud is full: 10,000 files at most.',
    INVALID_NAME: 'This file name is not allowed.', RATE_LIMITED: 'Too many uploads. Try again in a minute.',
    STORAGE_UNAVAILABLE: 'Storage is temporarily unavailable.', ACCOUNT: 'The signed-in account changed.',
    SIGNED_OUT: 'Sign in to TechTools first.', OTHER: 'The upload did not finish.',
  },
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
  dropHere: 'Přetáhněte soubory sem a nahrají se do TechTools Cloud', choose: 'Vybrat soubory', clear: 'Zavřít chyby',
  waiting: 'Čeká', failed: 'Nenahráno', retry: 'Zkusit znovu', dismiss: 'Odebrat', newBadge: 'Nový',
  uploadingTitle: (n, all) => `Nahrávám ${n} z ${all}`, failedTitle: n => (n === 1 ? '1 soubor se nenahrál' : n < 5 ? `${n} soubory se nenahrály` : `${n} souborů se nenahrálo`),
  left: 'zbývá', toastOne: name => `Nahráno: ${name}`, toastMany: n => (n < 5 ? `Nahrány ${n} soubory` : `Nahráno ${n} souborů`),
  queueError: 'Soubory se nepodařilo připravit k nahrání. Zkuste to znovu.',
  codes: {
    PREMIUM_REQUIRED: 'Potřebuje TechTools Premium.', QUOTA_EXCEEDED: 'V TechTools Cloud už není dost místa.',
    FILE_TOO_LARGE: 'Soubor může mít nejvýš 100 GB.', FILE_LIMIT: 'TechTools Cloud je plný: nejvýš 10 000 souborů.',
    INVALID_NAME: 'Tento název souboru není povolený.', RATE_LIMITED: 'Moc nahrávání naráz. Zkuste to za minutu.',
    STORAGE_UNAVAILABLE: 'Úložiště je dočasně nedostupné.', ACCOUNT: 'Přihlášený účet se změnil.',
    SIGNED_OUT: 'Nejdřív se přihlaste do TechTools.', OTHER: 'Nahrávání se nedokončilo.',
  },
});

el('cloudSignIn').textContent = t.sign;
el('cloudPremium').textContent = t.premium;
el('cloudMore').textContent = t.more;
el('cloudMail').textContent = t.mail;
el('cloudMail').append(icon('external'));
el('cloudRetry').textContent = t.retry;
el('cloudDropText').textContent = t.dropHere;
el('cloudDropIcon').append(icon('upload'));
el('cloudPick').textContent = t.choose;
el('cloudUploadClear').textContent = t.clear;
el('cloudHero').append(icon('cloud'));

// Account names and file lists live in this page only, for as long as the popup is open.
let identity = null, next = null, loaded = false, generation = 0, visible = false;
const shareDialog = el('cloudShare');
const shareInput = el('cloudShareUrl');
const shareCopy = el('cloudShareCopy');
const shareStatus = el('cloudShareStatus');
let shareRevision = 0, port = null, serial = 0;
const pending = new Map();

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
  el('cloudMail').hidden = el('cloudMore').hidden = el('cloudSignIn').hidden = el('cloudRetry').hidden = el('cloudDrop').hidden = true;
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
  if (file.id) item.dataset.file = String(file.id);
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

async function list(account, cursor, version, replace = false) {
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
  el('cloudDrop').hidden = !data.available;
  const rows = data.files.map(file => fileRow(file, data.available, account));
  if (replace) el('cloudFiles').replaceChildren(...rows); else el('cloudFiles').append(...rows);
  markNew();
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

// Uploads run in the worker, so they go on when the popup closes. The popup queues files and shows their progress.
// A finished file leaves the upload card and lights up in the file list below.
const percent = new Intl.NumberFormat(locale, { style: 'percent' });
const RECENT_MS = 60000;
let uploadPort = null, seenSeq = null, speed = 0, lastSample = null, toastTimer = 0, reloadTimer = 0;
const fresh = new Set();

function clock(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const s = Math.ceil(seconds);
  return s < 60 ? s + ' s' : Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

function sample(batch) {
  const now = performance.now();
  if (lastSample && batch.sent >= lastSample.sent) {
    const dt = (now - lastSample.at) / 1000;
    if (dt >= 0.4) {
      const rate = (batch.sent - lastSample.sent) / dt;
      speed = speed ? speed * 0.6 + rate * 0.4 : rate;
      lastSample = { at: now, sent: batch.sent };
    }
  } else {
    lastSample = { at: now, sent: batch.sent };
    speed = 0;
  }
}

function itemRow(item) {
  const li = document.createElement('li');
  li.className = 'up-item is-' + item.state;
  const kind = document.createElement('span');
  kind.className = 'cloud-icon kind-' + (item.state === 'failed' ? 'pdf' : fileKind(item.name));
  kind.append(icon(item.state === 'failed' ? 'alert' : fileKind(item.name)));
  const text = document.createElement('div');
  text.className = 'up-item-text';
  const name = document.createElement('span');
  name.className = 'up-item-name';
  name.textContent = name.title = item.name;
  const meta = document.createElement('span');
  meta.className = 'up-item-meta';
  const size = formatSize(item.size, locale);
  const share = item.size ? Math.min(item.sent / item.size, 1) : 0;
  meta.textContent = item.state === 'failed' ? t.failed + ' · ' + (t.codes[item.code] ?? t.codes.OTHER)
    : item.state === 'active' ? formatSize(item.sent, locale) + t.of + size : t.waiting + ' · ' + size;
  text.append(name, meta);
  if (item.state === 'active') {
    const bar = document.createElement('span');
    bar.className = 'up-item-bar';
    const fill = document.createElement('span');
    fill.style.width = (share * 100).toFixed(1) + '%';
    bar.append(fill);
    text.append(bar);
  }
  li.append(kind, text);
  const action = (label, glyph, view) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'icon-btn';
    button.title = label;
    button.setAttribute('aria-label', label + ' ' + item.name);
    button.append(icon(glyph));
    button.addEventListener('click', () => uploads().postMessage({ view, id: item.id }));
    li.append(button);
  };
  if (item.state === 'active') {
    const pct = document.createElement('span');
    pct.className = 'up-item-percent';
    pct.textContent = percent.format(share);
    li.append(pct);
  } else if (item.state === 'failed') {
    action(t.retry, 'retry', 'retry');
    action(t.dismiss, 'close', 'dismiss');
  } else {
    action(t.dismiss, 'close', 'dismiss');
  }
  return li;
}

function toast(text) {
  const box = el('cloudToast');
  box.replaceChildren(icon('check'), document.createTextNode(text));
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 4000);
}

// Rows of freshly uploaded files get a mark and a short flash. The first one is scrolled into view.
function markNew() {
  let first = null;
  for (const row of el('cloudFiles').querySelectorAll('.cloud-row[data-file]')) {
    if (!fresh.has(Number(row.dataset.file)) || row.classList.contains('is-new')) continue;
    row.classList.add('is-new');
    const badge = document.createElement('span');
    badge.className = 'cloud-new';
    badge.textContent = t.newBadge;
    row.querySelector('.cloud-name').append(badge);
    first ??= row;
  }
  first?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function reloadList() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    if (!identity || !visible || checking) return;
    next = null;
    list(identity, null, generation, true);
  }, 300);
}

function showUploads(state) {
  const items = Array.isArray(state.items) ? state.items : [];
  const batch = state.batch ?? { files: 0, bytes: 0, done: 0, sent: 0 };
  const active = items.filter(item => item.state === 'waiting' || item.state === 'active');
  const failed = items.filter(item => item.state === 'failed');
  const card = el('cloudUploads');
  card.hidden = items.length === 0;
  card.classList.toggle('is-running', active.length > 0);
  card.classList.toggle('is-failed', !active.length && failed.length > 0);
  el('cloudUploadIcon').replaceChildren(icon(active.length ? 'upload' : 'alert'));
  if (active.length) {
    sample(batch);
    const share = batch.bytes ? Math.min(batch.sent / batch.bytes, 1) : 0;
    el('cloudUploadTitle').textContent = t.uploadingTitle(Math.min(batch.done + 1, batch.files), batch.files);
    const rest = speed > 0 ? clock((batch.bytes - batch.sent) / speed) : '';
    el('cloudUploadStats').textContent = [formatSize(batch.sent, locale) + t.of + formatSize(batch.bytes, locale),
      speed > 0 ? formatSize(speed, locale) + '/s' : '', rest ? t.left + ' ' + rest : ''].filter(Boolean).join(' · ');
    el('cloudUploadPercent').textContent = percent.format(share);
    el('cloudUploadBar').style.width = (share * 100).toFixed(1) + '%';
  } else {
    lastSample = null;
    speed = 0;
    el('cloudUploadTitle').textContent = t.failedTitle(failed.length);
    el('cloudUploadStats').textContent = '';
    el('cloudUploadPercent').textContent = '';
    el('cloudUploadBar').style.width = '0';
  }
  el('cloudUploadTrack').hidden = !active.length;
  el('cloudUploadList').replaceChildren(...items.map(itemRow));
  el('cloudUploadClear').hidden = active.length > 0 || failed.length < 2;

  // Uploads finished since the popup last looked: the first look counts only the last minute.
  const uploaded = Array.isArray(state.uploaded) ? state.uploaded : [];
  const news = uploaded.filter(entry => (seenSeq === null ? Date.now() - entry.at < RECENT_MS : entry.seq > seenSeq));
  seenSeq = state.finished ?? seenSeq;
  if (news.length) {
    for (const entry of news) if (Number.isSafeInteger(entry.file)) fresh.add(entry.file);
    if (!active.length) toast(news.length === 1 ? t.toastOne(news[0].name) : t.toastMany(news.length));
    reloadList();
  }
}

function uploads() {
  if (uploadPort) return uploadPort;
  const connection = chrome.runtime.connect({ name: 'tt-cloud-upload' });
  uploadPort = connection;
  connection.onMessage.addListener(message => { if (message?.view === 'uploads') showUploads(message); });
  connection.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (uploadPort === connection) uploadPort = null;
  });
  return connection;
}

async function upload(files) {
  const list = [...files].filter(file => file instanceof File);
  if (!list.length) return;
  try {
    await queueFiles(list);
  } catch {
    el('cloudNotice').textContent = t.queueError;
    return;
  }
  try { uploads().postMessage({ view: 'start' }); } catch { uploadPort = null; uploads().postMessage({ view: 'start' }); }
}

el('cloudPick').addEventListener('click', () => el('cloudInput').click());
el('cloudInput').addEventListener('change', () => {
  upload(el('cloudInput').files);
  el('cloudInput').value = '';
});
el('cloudUploadClear').addEventListener('click', () => uploads().postMessage({ view: 'clear' }));

export const cloudPanel = {
  show() {
    visible = true;
    uploads();
    refresh();
  },
  upload,
  hide() {
    visible = false;
    generation++;
    checking = false;
    reset();
    el('cloudNotice').textContent = '';
  },
};

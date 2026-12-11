import { icon } from './lib/ui.js';
import { locale, strings } from './lib/i18n.js';
import { cloudDownloadUrl, cloudFolderDownloadUrl, pasteShareUrl } from './lib/links.js';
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
  dropHere: 'Drop files or folders here to upload to TechTools Cloud', dropTo: 'Drop files or folders here. They go to ', choose: 'Choose files', chooseFolder: 'Choose a folder',
  fast: 'Fast storage', slow: 'Slow storage', root: 'Cloud', folderEmpty: 'This folder is empty.', storageEmpty: 'Nothing in this storage yet.',
  openFolder: 'Open folder', zip: 'Download as ZIP', otherTier: n => `${n} more ${n === 1 ? 'file is' : 'files are'} here in the other storage`, of2: ' of ', clear: 'Dismiss failed',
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
  dropHere: 'Přetáhněte sem soubory nebo složky a nahrají se do TechTools Cloud', dropTo: 'Přetáhněte sem soubory nebo složky. Nahrají se do: ', choose: 'Vybrat soubory', chooseFolder: 'Vybrat složku',
  fast: 'Rychlé úložiště', slow: 'Pomalé úložiště', root: 'Cloud', folderEmpty: 'Tahle složka je prázdná.', storageEmpty: 'V tomhle úložišti zatím nic není.',
  openFolder: 'Otevřít složku', zip: 'Stáhnout jako ZIP', otherTier: n => `V druhém úložišti ${n === 1 ? 'je tu ještě 1 soubor' : n < 5 ? `jsou tu ještě ${n} soubory` : `je tu ještě ${n} souborů`}`, of2: ' z ', clear: 'Zavřít chyby',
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
el('cloudPickFolder').textContent = t.chooseFolder;
el('cloudUploadClear').textContent = t.clear;
el('cloudHero').append(icon('cloud'));

// Account names and file lists live in this page only, for as long as the popup is open.
let identity = null, next = null, loaded = false, generation = 0, visible = false;
// Where the list is: one storage and one folder in it (null = its root). Uploads go there too.
let place = { tier: 'fast', folder: null }, placeName = [], placeToken = 0;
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
  el('cloudMail').hidden = el('cloudMore').hidden = el('cloudSignIn').hidden = el('cloudRetry').hidden = el('cloudDrop').hidden = el('cloudPlaces').hidden = el('cloudOther').hidden = true;
  place = { tier: 'fast', folder: null };
  placeName = [];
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

function folderRow(folder, account) {
  const item = document.createElement('li');
  item.className = 'cloud-row is-folder';
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'folder-open';
  open.setAttribute('aria-label', t.openFolder + ' ' + folder.name);
  const kind = document.createElement('span');
  kind.className = 'cloud-icon kind-folder';
  kind.append(icon('folder'));
  const name = document.createElement('span');
  name.className = 'cloud-name';
  const stem = document.createElement('span');
  stem.className = 'cloud-stem';
  stem.textContent = name.title = folder.name;
  name.append(stem);
  open.append(kind, name, icon('chevron'));
  open.addEventListener('click', () => go({ tier: place.tier, folder: folder.id }));
  item.append(open);
  const actions = document.createElement('div');
  actions.className = 'cloud-actions';
  const zip = document.createElement('button');
  zip.type = 'button';
  zip.className = 'icon-btn';
  zip.title = t.zip;
  zip.setAttribute('aria-label', t.zip + ' ' + folder.name);
  zip.append(icon('download'));
  zip.addEventListener('click', () => {
    const url = cloudFolderDownloadUrl(folder.id, account);
    if (url) chrome.tabs.create({ url, active: false }).catch(() => { el('cloudNotice').textContent = t.error; });
  });
  actions.append(zip);
  item.append(actions);
  return item;
}

function tierButton(tier, storage) {
  const button = el(tier === 'fast' ? 'tierFast' : 'tierSlow');
  button.setAttribute('aria-pressed', String(place.tier === tier));
  const glyph = document.createElement('span');
  glyph.className = 'tier-icon';
  glyph.append(icon(tier === 'fast' ? 'bolt' : 'disk'));
  const name = document.createElement('span');
  name.className = 'tier-name';
  name.textContent = t[tier];
  const use = document.createElement('span');
  use.className = 'tier-use';
  if (storage && storage.quota > 0) {
    const meter = document.createElement('span');
    meter.className = 'tier-meter';
    const fill = document.createElement('span');
    fill.style.width = Math.min(100, (storage.used / storage.quota) * 100).toFixed(1) + '%';
    meter.append(fill);
    use.append(document.createTextNode(formatSize(storage.used, locale) + t.of2 + formatSize(storage.quota, locale)), meter);
  }
  button.replaceChildren(glyph, name, use);
}

function crumbs(path) {
  const nav = el('cloudCrumbs');
  const parts = [{ id: null, name: t.root + ' · ' + t[place.tier] }, ...path];
  nav.replaceChildren();
  parts.forEach((part, index) => {
    if (index) nav.append(icon('chevron'));
    if (index === parts.length - 1) {
      const here = document.createElement('span');
      here.setAttribute('aria-current', 'page');
      here.textContent = part.name;
      nav.append(here);
    } else {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = part.name;
      button.addEventListener('click', () => go({ tier: place.tier, folder: part.id }));
      nav.append(button);
    }
  });
  placeName = parts.map(part => part.name);
  el('cloudDropText').textContent = t.dropTo + [t[place.tier], ...path.map(part => part.name)].join(' › ');
}

function go(target) {
  place = { tier: target.tier === 'slow' ? 'slow' : 'fast', folder: Number.isSafeInteger(target.folder) ? target.folder : null };
  next = null;
  el('cloudFiles').classList.add('is-loading');
  if (identity) list(identity, null, generation, true);
}

async function list(account, cursor, version, replace = false) {
  el('cloudMore').disabled = true;
  const token = ++placeToken;
  const data = await readFiles(account, cursor, place);
  if (version !== generation || account !== identity || token !== placeToken) return;
  el('cloudMore').disabled = false;
  el('cloudFiles').classList.remove('is-loading');
  if (data.status === 403 && data.code === 'PREMIUM_REQUIRED') {
    loaded = false;
    next = null;
    el('cloudFiles').replaceChildren();
    el('cloudMore').hidden = el('cloudMail').hidden = el('cloudPlaces').hidden = true;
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
  if (data.status === 404 && place.folder) { go({ tier: place.tier, folder: null }); return; }
  if (data.status !== 200) { unavailable(false); return; }
  loaded = true;
  el('cloudPremium').hidden = true;
  el('cloudMail').hidden = false;
  el('cloudPlaces').hidden = false;
  el('cloudDrop').hidden = !data.available;
  tierButton('fast', data.storages.fast);
  tierButton('slow', data.storages.slow);
  const first = !cursor;
  if (first) crumbs(data.path);
  const rows = [...(first ? data.folders.map(folder => folderRow(folder, account)) : []),
    ...data.files.map(file => fileRow(file, data.available, account))];
  if (replace || first) el('cloudFiles').replaceChildren(...rows); else el('cloudFiles').append(...rows);
  for (const stem of el('cloudFiles').querySelectorAll('.cloud-stem:not(.is-cut)')) {
    stem.classList.toggle('is-cut', stem.scrollWidth > stem.clientWidth);
  }
  markNew();
  next = data.next;
  el('cloudMore').hidden = !next;
  el('cloudOther').hidden = !(first && data.otherTierFiles);
  if (first && data.otherTierFiles) el('cloudOther').textContent = t.otherTier(data.otherTierFiles);
  el('cloudNotice').textContent = !data.available ? t.offline : el('cloudFiles').childElementCount ? '' : (place.folder ? t.folderEmpty : t.storageEmpty);
}

for (const button of [el('tierFast'), el('tierSlow')]) {
  button.addEventListener('click', () => { if (button.dataset.tier !== place.tier) go({ tier: button.dataset.tier, folder: null }); });
}
el('cloudOther').addEventListener('click', () => go({ tier: place.tier === 'fast' ? 'slow' : 'fast', folder: place.folder }));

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

// Takes files, or { file, dirs } for a file inside a dropped or chosen folder (dirs = its folder path, the folder itself first).
async function upload(files) {
  const list = [...files].filter(entry => entry instanceof File || (entry?.file instanceof File && Array.isArray(entry.dirs)));
  if (!list.length) return;
  try {
    await queueFiles(list, place);
  } catch {
    el('cloudNotice').textContent = t.queueError;
    return;
  }
  try { uploads().postMessage({ view: 'start' }); } catch { uploadPort = null; uploads().postMessage({ view: 'start' }); }
}

el('cloudPick').addEventListener('click', () => el('cloudInput').click());
el('cloudPickFolder').addEventListener('click', () => el('cloudFolderInput').click());
el('cloudFolderInput').addEventListener('change', () => {
  upload([...el('cloudFolderInput').files].map(file => ({ file, dirs: (file.webkitRelativePath || '').split('/').slice(0, -1) })));
  el('cloudFolderInput').value = '';
});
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

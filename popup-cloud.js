import { icon } from './lib/ui.js';
import { fileKind, formatDate, formatSize, shareable, splitName, uploadShare } from './lib/cloud-format.js';

const el = id => document.getElementById(id);
const cs = /^cs\b/i.test(chrome.i18n.getUILanguage());
const locale = cs ? 'cs' : 'en';
const tabs = [el('tabActivity'), el('tabCloud')];
let tab = 'activity';
const active = () => tab === 'cloud';
const t = cs ? {
  copyLink: 'Kopírovat odkaz', close: 'Zavřít', copied: 'Odkaz zkopírován.', preparing: 'Vytvářím odkaz…',
  expires: 'Odkaz platí jeden rok, do ', shareError: 'Odkaz se nepodařilo načíst. Zavřete dialog a zkuste to znovu.',
  selectCopy: 'Odkaz je označený. Zkopírujte ho pomocí Ctrl+C nebo ⌘C.',
  out: 'Odhlášeno', wait: 'Ověřuji účet…', guest: 'Pro soubory se přihlaste ke svému účtu.',
  premium: 'Získat Premium', locked: 'Pro 5\u00a0GB v TechTools Cloud si aktivujte bezplatné Premium.',
  sign: 'Přihlásit se do TechTools', empty: 'Zatím žádné soubory.', offline: 'Úložiště souborů není dostupné.',
  error: 'TechTools Cloud se nepodařilo načíst.', more: 'Další soubory', retry: 'Zkusit znovu', mail: 'Otevřít v Mailu',
  share: 'Sdílet', download: 'Stáhnout', partial: 'Nedokončené nahrávání', limit: 'Paste Share podporuje soubory od 1\u00a0B do 250\u00a0MiB.',
  activity: 'Aktivita', cloud: 'Cloud', partialShort: 'Nedokončeno', of: ' z ', uploaded: 'Nahráno '
} : {
  copyLink: 'Copy link', close: 'Close', copied: 'Link copied.', preparing: 'Creating your link…',
  expires: 'This link is valid for one year, until ', shareError: 'Could not get the link. Close this dialog and try again.',
  selectCopy: 'The link is selected. Press Ctrl+C or ⌘C to copy it.',
  out: 'Signed out', wait: 'Checking your account…', guest: 'Sign in to see your files.',
  premium: 'Get Premium', locked: 'Activate free TechTools Premium to get 5\u00a0GB in TechTools Cloud.',
  sign: 'Sign in to TechTools', empty: 'No files yet.', offline: 'File storage is unavailable.',
  error: 'Could not load TechTools Cloud.', more: 'More files', retry: 'Try again', mail: 'Open in Mail',
  share: 'Share', download: 'Download', partial: 'Incomplete upload', limit: 'Paste Share supports files from 1\u00a0B to 250\u00a0MiB.',
  activity: 'Activity', cloud: 'Cloud', partialShort: 'Incomplete', of: ' of ', uploaded: 'Uploaded '
};
el('cloudSignIn').textContent = t.sign;
el('cloudPremium').textContent = t.premium;
el('cloudMore').textContent = t.more;
el('cloudMail').textContent = t.mail;
el('cloudMail').append(icon('external'));
el('cloudRetry').textContent = t.retry;
el('cloudHero').append(icon('cloud'));
tabs[0].querySelector('.tab-name').textContent = t.activity;
tabs[1].querySelector('.tab-name').textContent = t.cloud;
tabs[0].prepend(icon('activity'));
tabs[1].prepend(icon('cloud'));
let port, serial = 0, identity, next, loaded = false, interval, generation = 0, checking;
const pending = new Map();
let summaryRead, reconnects = 0;
const shareDialog = el('cloudShare');
const shareInput = el('cloudShareUrl');
const shareCopy = el('cloudShareCopy');
const shareStatus = el('cloudShareStatus');
let shareRevision = 0;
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
  const reply = await request('share', { account, file: file.id });
  if (!shareDialog.open || revision !== shareRevision || identity !== account) return;
  if (reply.status !== 201) {
    if (reply.status === 401 || reply.status === 409) {
      clear();
      await refresh();
    } else { shareStatus.textContent = t.shareError; }
    return;
  }
  shareInput.value = reply.url;
  shareStatus.textContent = t.expires + new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(new Date(reply.expires)) + '.';
  shareInput.hidden = shareCopy.hidden = false;
  shareCopy.focus();
}

// Show the current website account on the Cloud tab while the Activity tab is open.
async function accountSummary() {
  if (active() || document.hidden || !document.hasFocus() || summaryRead) return;
  const controller = new AbortController();
  summaryRead = controller;
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch('https://techtools.cz/shared-auth-api/me', { credentials: 'include',
      cache: 'no-store', redirect: 'error', signal: controller.signal });
    const data = response.ok ? await response.json() : null;
    if (controller !== summaryRead || active()) return;
    el('cloudAccount').textContent = data?.display_name || data?.username || (response.status === 401 ? t.out : '');
  } catch {
    if (controller === summaryRead) el('cloudAccount').textContent = '';
  } finally {
    clearTimeout(timeout);
    if (controller === summaryRead) summaryRead = null;
  }
}


function clear() {
  if (shareDialog.open) shareDialog.close();
  identity = null;
  next = null;
  loaded = false;
  el('cloudAccount').textContent = '';
  el('cloudPremium').hidden = true;
  el('cloudFiles').replaceChildren();
  el('cloudMail').hidden = el('cloudMore').hidden = el('cloudSignIn').hidden = el('cloudRetry').hidden = true;
}

function clearPending() {
  for (const reply of pending.values()) reply({ status: 503 });
  pending.clear();
}

function request(view, values = {}) {
  if (!port) return Promise.resolve({ status: 503 });
  return new Promise(resolve => {
    const seq = ++serial;
    pending.set(seq, resolve);
    try { port.postMessage({ view, seq, ...values }); }
    catch { pending.delete(seq); resolve({ status: 503 }); }
  });
}

function unavailable(guest) {
  clear();
  if (guest) el('cloudAccount').textContent = t.out;
  el('cloudNotice').textContent = guest ? t.guest : t.error;
  el('cloudRetry').hidden = guest;
  el('cloudSignIn').hidden = !guest;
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
    meta.textContent = [size, date].filter(Boolean).join(' \u00b7 ');
  } else {
    item.classList.add('is-partial');
    const percent = progress === null ? '' : new Intl.NumberFormat(locale, { style: 'percent' }).format(progress);
    meta.textContent = t.partialShort + ' \u00b7 ' + (percent ? percent + t.of : '') + size;
    meta.title = t.partial + (percent ? ' \u00b7 ' + t.uploaded + percent + t.of + size : '');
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
  function action(label, glyph, fn, checked = true) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'icon-btn';
    button.title = label;
    button.setAttribute('aria-label', label + ' ' + file.name);
    button.append(icon(glyph));
    button.addEventListener('click', async () => {
      if (!checked) { fn(); return; }
      button.disabled = true;
      const version = generation;
      try {
        const reply = await request('account');
        if (version !== generation) return;
        if (reply.status !== 200 || reply.account?.id !== account || identity !== account) {
          clear();
          await refresh();
          return;
        }
        await fn();
      } catch {
        if (version === generation) el('cloudNotice').textContent = t.error;
      } finally { button.disabled = false; }
    });
    actions.append(button);
    return button;
  }
  if (file.complete && available) {
    action(t.download, 'download', async () => {
      const result = await request('download', { account, file: file.id });
      if (result.status !== 202 && identity === account) el('cloudNotice').textContent = t.error;
    });
    if (shareable(file)) {
      action(t.share, 'share', () => showShare(file, account));
    } else {
      const limited = action(t.share, 'share', () => showLimit(file), false);
      limited.setAttribute('aria-disabled', 'true');
      limited.title = t.limit;
    }
  }
  if (actions.childElementCount) item.append(actions);
  return item;
}

async function list(account, cursor, version) {
  el('cloudMore').disabled = true;
  const data = await request('files', { account, before: cursor });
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
  if (data.status !== 200 || !Array.isArray(data.files)) {
    unavailable(data.status === 401);
    if (data.status === 409) queueMicrotask(refresh);
    return;
  }
  loaded = true;
  el('cloudPremium').hidden = true;
  el('cloudMail').hidden = false;
  for (const file of data.files) {
    if (Number.isSafeInteger(file.id) && file.id > 0 && typeof file.name === 'string') {
      el('cloudFiles').append(fileRow(file, data.available, account));
    }
  }
  for (const stem of el('cloudFiles').querySelectorAll('.cloud-stem:not(.is-cut)')) {
    stem.classList.toggle('is-cut', stem.scrollWidth > stem.clientWidth);
  }
  next = data.next;
  el('cloudMore').hidden = !next;
  el('cloudNotice').textContent = !data.available ? t.offline : el('cloudFiles').childElementCount ? '' : t.empty;
}

async function refresh() {
  if (!port || checking || document.hidden) return;
  const version = generation;
  checking = true;
  try {
    const reply = await request('account');
    if (version !== generation) return;
    if (reply.status !== 200 || !reply.account?.id) { unavailable(reply.status === 401); return; }
    if (identity !== reply.account.id) {
      clear();
      identity = reply.account.id;
    }
    el('cloudAccount').textContent = reply.account.name;
    if (!loaded) await list(identity, null, version);
  } finally {
    if (version === generation) checking = false;
  }
}

function stop() {
  generation++;
  summaryRead?.abort();
  summaryRead = null;
  if (port) { const old = port; port = null; old.disconnect(); }
  clearPending();
  clearInterval(interval);
  checking = false;
  clear();
  el('cloudNotice').textContent = '';
}

function start() {
  if (!active()) { accountSummary(); return; }
  if (document.hidden || port) return;
  summaryRead?.abort();
  summaryRead = null;
  el('cloudNotice').textContent = t.wait;
  const connection = chrome.runtime.connect({ name: 'tt-cloud' });
  port = connection;
  connection.onMessage.addListener(reply => {
    const done = pending.get(reply.seq);
    if (reply.status === 200 || reply.status === 401) reconnects = 0;
    if (done) { pending.delete(reply.seq); done(reply); }
  });
  connection.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (port !== connection) return;
    port = null;
    stop();
    unavailable(false);
    // A suspended worker can disappear while the real toolbar popup stays open.
    if (reconnects < 3) {
      const attempt = ++reconnects;
      const revision = generation;
      setTimeout(() => {
        if (generation === revision && active() && !port && document.hasFocus()) start();
      }, attempt * 1000);
    }
  });
  refresh();
  interval = setInterval(refresh, 5000);
}

function show(name) {
  tab = name;
  for (const button of tabs) {
    const on = button.dataset.tab === name;
    button.setAttribute('aria-selected', String(on));
    button.tabIndex = on ? 0 : -1;
    el(button.getAttribute('aria-controls')).hidden = !on;
  }
}

// Remember only the chosen tab. Account names and file lists never enter storage.
let chosen = false;
function choose(name) {
  chosen = true;
  if (name === tab) return;
  show(name);
  reconnects = 0;
  chrome.storage.local.set({ popupTab: name });
  chrome.storage.local.remove('cloudPanelOpen');
  stop();
  start();
}
for (const button of tabs) {
  button.addEventListener('click', () => choose(button.dataset.tab));
  button.addEventListener('keydown', event => {
    const index = tabs.indexOf(button);
    const target = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const nextTab = tabs[(target + tabs.length) % tabs.length];
    nextTab.focus();
    choose(nextTab.dataset.tab);
  });
}
chrome.storage.local.get(['popupTab', 'cloudPanelOpen']).then(({ popupTab, cloudPanelOpen }) => {
  const saved = popupTab === 'cloud' || (popupTab === undefined && cloudPanelOpen === true) ? 'cloud' : 'activity';
  if (chosen || saved === tab) return;
  show(saved);
  stop();
  start();
});
el('cloudMore').addEventListener('click', () => { if (next && identity) list(identity, next, generation); });
el('cloudRetry').addEventListener('click', () => { reconnects = 0; stop(); start(); });
document.addEventListener('visibilitychange', () => document.hidden ? stop() : start());
window.addEventListener('blur', stop);
window.addEventListener('focus', start);
window.addEventListener('pagehide', stop);
window.addEventListener('pageshow', start);

accountSummary();
setInterval(accountSummary, 10000);

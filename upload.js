import { icon } from './lib/ui.js';
import { locale, strings } from './lib/i18n.js';
import { formatSize } from './lib/cloud-format.js';
import { readAccount, readFiles } from './lib/cloud-api.js';
import { uploadFile } from './lib/cloud-upload.js';
import { takeFiles } from './lib/drop-queue.js';

const el = id => document.getElementById(id);
const t = strings({
  mail: 'Open in Mail', drop: 'Drop files here', dropNote: 'They upload to TechTools Cloud right away.', pick: 'Choose files',
  sign: 'Sign in to TechTools', premium: 'Get Premium', wait: 'Checking your account…', out: 'Signed out',
  guest: 'Sign in to TechTools to upload files.', locked: 'Activate free TechTools Premium to get 5 GB in TechTools Cloud.',
  error: 'TechTools Cloud is not reachable. Try again in a moment.', waiting: 'Waiting', uploading: 'Uploading',
  done: 'Uploaded', failed: 'Failed', clear: 'Clear finished', uploads: 'Uploads', folders: 'Folders cannot be uploaded here. Drop the files inside them, or use Open in Mail.',
  summary: (ok, all) => `Uploaded ${ok} of ${all}`, leave: 'Closing stops the upload.',
  codes: {
    PREMIUM_REQUIRED: 'Needs TechTools Premium.', QUOTA_EXCEEDED: 'Not enough space left in TechTools Cloud.',
    FILE_TOO_LARGE: 'A file can be up to 100 GB.', FILE_LIMIT: 'TechTools Cloud is full: 10,000 files at most.',
    INVALID_NAME: 'The file name is not allowed.', RATE_LIMITED: 'Too many uploads. Try again in a minute.',
    STORAGE_UNAVAILABLE: 'Storage is temporarily unavailable.', ACCOUNT: 'The signed-in account changed. Drop the files again.',
    SIGNED_OUT: 'You were signed out.', OTHER: 'The upload did not finish.',
  },
}, {
  mail: 'Otevřít v Mailu', drop: 'Přetáhněte soubory sem', dropNote: 'Hned se nahrají do TechTools Cloud.', pick: 'Vybrat soubory',
  sign: 'Přihlásit se do TechTools', premium: 'Získat Premium', wait: 'Ověřuji účet…', out: 'Odhlášeno',
  guest: 'Pro nahrávání se přihlaste ke svému účtu TechTools.', locked: 'Pro 5 GB v TechTools Cloud si aktivujte bezplatné Premium.',
  error: 'TechTools Cloud teď není dostupný. Zkuste to za chvíli.', waiting: 'Čeká', uploading: 'Nahrávám',
  done: 'Nahráno', failed: 'Nenahráno', clear: 'Skrýt hotové', uploads: 'Nahrávání', folders: 'Složky tady nahrát nejdou. Přetáhněte soubory z nich, nebo použijte Otevřít v Mailu.',
  summary: (ok, all) => `Nahráno ${ok} z ${all}`, leave: 'Zavřením se nahrávání zastaví.',
  codes: {
    PREMIUM_REQUIRED: 'Potřebuje TechTools Premium.', QUOTA_EXCEEDED: 'V TechTools Cloud už není dost místa.',
    FILE_TOO_LARGE: 'Soubor může mít nejvýš 100 GB.', FILE_LIMIT: 'TechTools Cloud je plný: nejvýš 10 000 souborů.',
    INVALID_NAME: 'Tento název souboru není povolený.', RATE_LIMITED: 'Moc nahrávání naráz. Zkuste to za minutu.',
    STORAGE_UNAVAILABLE: 'Úložiště je dočasně nedostupné.', ACCOUNT: 'Přihlášený účet se změnil. Přetáhněte soubory znovu.',
    SIGNED_OUT: 'Byli jste odhlášeni.', OTHER: 'Nahrávání se nedokončilo.',
  },
});

document.documentElement.lang = locale;
el('upMail').textContent = t.mail;
el('upZoneText').textContent = t.drop;
el('upZoneNote').textContent = t.dropNote;
el('upPick').textContent = t.pick;
el('upSignIn').textContent = t.sign;
el('upPremium').textContent = t.premium;
el('upClear').textContent = t.clear;
el('upList').setAttribute('aria-label', t.uploads);
el('upZoneIcon').append(icon('upload'));
el('upPick').prepend(icon('upload'));

const number = new Intl.NumberFormat(locale, { style: 'percent' });
const queue = [];
let account = null, ready = false, running = false;

// The worker relays every write to the techtools.cz helper page. One request at a time, so a reply needs no routing.
let port = null, serial = 0;
const pending = new Map();
function call(request) {
  if (!port) {
    const connection = chrome.runtime.connect({ name: 'tt-cloud-upload' });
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
    pending.set(seq, resolve);
    try { port.postMessage({ ...request, seq }); } catch { pending.delete(seq); resolve({ status: 503 }); }
  });
}
setInterval(() => {
  if (!running) return;
  try {
    port?.postMessage({ view: 'ping' });
  } catch {
    // A closed port already failed the request.
  }
}, 20000);

function setNotice(text) { el('upNotice').textContent = text; }

async function checkAccount() {
  setNotice(account ? '' : t.wait);
  el('upSignIn').hidden = el('upPremium').hidden = true;
  const reply = await readAccount();
  if (reply.status === 401) {
    account = null; ready = false;
    el('upAccount').textContent = t.out;
    setNotice(t.guest);
    el('upSignIn').hidden = false;
  } else if (reply.status !== 200) {
    ready = false;
    setNotice(t.error);
  } else {
    account = reply.account.id;
    el('upAccount').textContent = reply.account.name;
    const files = await readFiles(account);
    ready = files.status === 200;
    if (files.code === 'PREMIUM_REQUIRED') { setNotice(t.locked); el('upPremium').hidden = false; }
    else setNotice(ready ? '' : t.error);
  }
  el('upZone').classList.toggle('is-off', !ready);
  return ready;
}

function row(file) {
  const item = document.createElement('li');
  item.className = 'up-row';
  const name = document.createElement('span');
  name.className = 'up-name';
  name.textContent = name.title = file.name;
  const meta = document.createElement('span');
  meta.className = 'up-meta';
  const bar = document.createElement('span');
  bar.className = 'up-bar';
  const fill = document.createElement('span');
  bar.append(fill);
  item.append(name, meta, bar);
  el('upList').append(item);
  return { item, meta, fill };
}

function paint(entry) {
  const share = entry.file.size ? entry.sent / entry.file.size : (entry.state === 'done' ? 1 : 0);
  const size = formatSize(entry.file.size, locale);
  entry.view.item.className = 'up-row' + (entry.state === 'done' ? ' is-done' : entry.state === 'failed' ? ' is-failed' : '');
  entry.view.fill.style.width = Math.round(share * 100) + '%';
  entry.view.meta.textContent = entry.state === 'done' ? t.done + ' · ' + size
    : entry.state === 'failed' ? t.failed + ' · ' + entry.reason
    : entry.state === 'active' ? t.uploading + ' ' + number.format(share) + ' · ' + size : t.waiting + ' · ' + size;
}

function summarize() {
  const all = queue.length;
  el('upBatch').hidden = all === 0;
  if (!all) return;
  const ok = queue.filter(entry => entry.state === 'done').length;
  const bytes = queue.reduce((sum, entry) => sum + entry.file.size, 0);
  const sent = queue.reduce((sum, entry) => sum + (entry.state === 'failed' ? 0 : entry.sent), 0);
  el('upTotal').value = bytes ? sent / bytes : ok / all;
  el('upSummary').textContent = t.summary(ok, all) + (bytes ? ' · ' + number.format(bytes ? sent / bytes : 0) : '');
  el('upClear').hidden = running || !queue.some(entry => entry.state === 'done' || entry.state === 'failed');
}

function reason(error) {
  if (error.status === 401) return t.codes.SIGNED_OUT;
  if (error.status === 409 && error.code !== 'UPLOAD_KEY_REUSED') return t.codes.ACCOUNT;
  if (error.status === 429) return t.codes.RATE_LIMITED;
  if (error.status === 503 && !error.code) return t.codes.STORAGE_UNAVAILABLE;
  return t.codes[error.code] ?? t.codes.OTHER;
}

async function run() {
  if (running) return;
  running = true;
  try {
    for (let entry; (entry = queue.find(item => item.state === 'waiting'));) {
      if (!ready && !(await checkAccount())) {
        for (const item of queue.filter(i => i.state === 'waiting')) { item.state = 'failed'; item.reason = el('upNotice').textContent || t.codes.OTHER; paint(item); }
        break;
      }
      entry.state = 'active';
      paint(entry);
      summarize();
      try {
        await uploadFile(entry.file, { account, call, onProgress: sent => { entry.sent = sent; paint(entry); summarize(); } });
        entry.sent = entry.file.size;
        entry.state = 'done';
      } catch (error) {
        entry.state = 'failed';
        entry.reason = reason(error);
        if (error.status === 401 || error.status === 409 || error.code === 'PREMIUM_REQUIRED') ready = false;
      }
      paint(entry);
      summarize();
    }
  } finally {
    running = false;
    try {
      port?.postMessage({ view: 'done' });
    } catch {
      // The worker closes the helper page when the port goes away.
    }
    summarize();
  }
}

function add(files) {
  const list = [...files].filter(file => file instanceof File);
  if (!list.length) return;
  for (const file of list) {
    const entry = { file, state: 'waiting', sent: 0, reason: '', view: row(file) };
    queue.push(entry);
    paint(entry);
  }
  summarize();
  run();
}

// A folder arrives as an entry without readable bytes, so it is left out and named in the notice.
function filesFrom(transfer) {
  const items = [...(transfer.items ?? [])].filter(item => item.kind === 'file');
  let folders = 0;
  const files = [];
  if (items.length) {
    for (const item of items) {
      if (item.webkitGetAsEntry?.()?.isDirectory) { folders++; continue; }
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  } else { files.push(...(transfer.files ?? [])); }
  if (folders) setNotice(t.folders);
  return files;
}

let depth = 0;
const carriesFiles = event => [...(event.dataTransfer?.types ?? [])].includes('Files');
document.addEventListener('dragenter', event => {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  if (++depth === 1) document.body.classList.add('is-over');
});
document.addEventListener('dragover', event => {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});
document.addEventListener('dragleave', () => {
  depth = Math.max(0, depth - 1);
  if (!depth) document.body.classList.remove('is-over');
});
document.addEventListener('drop', event => {
  event.preventDefault();
  depth = 0;
  document.body.classList.remove('is-over');
  if (carriesFiles(event)) add(filesFrom(event.dataTransfer));
});

el('upPick').addEventListener('click', () => el('upInput').click());
el('upInput').addEventListener('change', () => {
  add(el('upInput').files);
  el('upInput').value = '';
});
el('upClear').addEventListener('click', () => {
  for (const entry of queue.filter(item => item.state === 'done' || item.state === 'failed')) {
    entry.view.item.remove();
    queue.splice(queue.indexOf(entry), 1);
  }
  summarize();
});
window.addEventListener('beforeunload', event => { if (running) { event.preventDefault(); event.returnValue = t.leave; } });
window.addEventListener('focus', () => { if (!running) checkAccount(); });

async function takeDropped() {
  const dropped = await takeFiles().catch(() => []);
  if (dropped.length) add(dropped);
}
// The popup leaves dropped files in the queue and marks it, so an open panel picks them up too.
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.dropQueued) takeDropped(); });
checkAccount().then(takeDropped);

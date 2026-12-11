import { icon } from './lib/ui.js';
import { strings } from './lib/i18n.js';
import { generatePassword } from './lib/pass-crypto.js';
import { hostOf, loginMatches } from './lib/pass-worker.js';

const el = id => document.getElementById(id);
const t = strings({
  wait: 'Checking your account…', out: 'Signed out', guest: 'Sign in to TechTools to use Pass.', error: 'TechTools Pass is not available right now.',
  signIn: 'Sign in to TechTools', retry: 'Try again', add: 'Add password', lock: 'Lock',
  createText: 'Pass keeps your passwords and passkeys, encrypted on this device before they reach TechTools. Choose a master password. Nobody, TechTools included, can recover it.',
  unlockText: 'Pass is locked. Enter your master password.', master: 'Master password', repeat: 'Master password again',
  create: 'Create Pass', unlock: 'Unlock', forgot: 'Forgot the master password?', working: 'Working…',
  short: 'Use at least 10 characters.', mismatch: 'The two passwords differ.', wrong: 'Wrong master password.', failed: 'That did not work. Try again.',
  resetAsk: 'Without the master password nothing in Pass can be opened. To erase Pass and start again, enter your TechTools account password (not the master password).',
  resetLabel: 'TechTools account password', resetWrong: 'Wrong account password.', resetLimit: 'Too many wrong passwords. Try again in 15 minutes.',
  sitesText: 'Allow Pass on websites to fill passwords, save and use passkeys, and wipe a copied password from the clipboard after 30 seconds.', sitesOn: 'Allow on websites',
  search: 'Search', empty: 'Nothing saved yet. Add a password, or create a passkey on a website.', none: 'Nothing matches.',
  here: 'this site', passkey: 'Passkey', broken: n => `${n} item(s) could not be opened.`,
  copyUser: 'Copy username', copyPassword: 'Copy password', fill: 'Fill in on this page', edit: 'Edit', remove: 'Delete',
  copied: 'Copied.', filled: 'Filled in.', saved: 'Saved.', deleted: 'Deleted.', noForm: 'No login form found on this page.',
  noAccess: 'Pass cannot reach this page. Allow Pass on websites first.', otherSite: 'This login belongs to another site.',
  newTitle: 'New password', editTitle: 'Edit password', name: 'Name', url: 'Website', user: 'Username or e-mail', password: 'Password', notes: 'Notes',
  show: 'Show password', generate: 'Generate a strong password', save: 'Save', cancel: 'Cancel', needSome: 'Fill in a name or a password.',
  confirmDelete: 'Delete for good? Click Delete again.', passkeyFor: 'Passkey for',
}, {
  wait: 'Ověřuji účet…', out: 'Odhlášeno', guest: 'Pro Pass se přihlaste do TechTools.', error: 'TechTools Pass teď není dostupný.',
  signIn: 'Přihlásit se do TechTools', retry: 'Zkusit znovu', add: 'Přidat heslo', lock: 'Zamknout',
  createText: 'Pass uchová vaše hesla a passkeys. Šifrují se v tomto zařízení dřív, než dorazí do TechTools. Zvolte hlavní heslo. Nikdo, ani TechTools, ho neumí obnovit.',
  unlockText: 'Pass je zamčený. Zadejte hlavní heslo.', master: 'Hlavní heslo', repeat: 'Hlavní heslo znovu',
  create: 'Vytvořit Pass', unlock: 'Odemknout', forgot: 'Zapomněli jste hlavní heslo?', working: 'Pracuji…',
  short: 'Použijte aspoň 10 znaků.', mismatch: 'Hesla se neshodují.', wrong: 'Špatné hlavní heslo.', failed: 'Nepovedlo se. Zkuste to znovu.',
  resetAsk: 'Bez hlavního hesla nejde v Passu nic otevřít. Pro vymazání Passu a nový začátek zadejte heslo k účtu TechTools (ne hlavní heslo).',
  resetLabel: 'Heslo k účtu TechTools', resetWrong: 'Špatné heslo k účtu.', resetLimit: 'Příliš mnoho špatných hesel. Zkuste to za 15 minut.',
  sitesText: 'Povolte Pass na webech, aby vyplňoval hesla, ukládal a používal passkeys a po 30 sekundách mazal zkopírované heslo ze schránky.', sitesOn: 'Povolit na webech',
  search: 'Hledat', empty: 'Zatím tu nic není. Přidejte heslo, nebo vytvořte passkey na webu.', none: 'Nic neodpovídá.',
  here: 'tento web', passkey: 'Passkey', broken: n => `Položek, které nejdou otevřít: ${n}.`,
  copyUser: 'Kopírovat jméno', copyPassword: 'Kopírovat heslo', fill: 'Vyplnit na této stránce', edit: 'Upravit', remove: 'Smazat',
  copied: 'Zkopírováno.', filled: 'Vyplněno.', saved: 'Uloženo.', deleted: 'Smazáno.', noForm: 'Na stránce není přihlašovací formulář.',
  noAccess: 'Pass na tuhle stránku nedosáhne. Nejdřív povolte Pass na webech.', otherSite: 'Tohle přihlášení patří jinému webu.',
  newTitle: 'Nové heslo', editTitle: 'Upravit heslo', name: 'Název', url: 'Web', user: 'Jméno nebo e-mail', password: 'Heslo', notes: 'Poznámka',
  show: 'Ukázat heslo', generate: 'Vygenerovat silné heslo', save: 'Uložit', cancel: 'Zrušit', needSome: 'Vyplňte název nebo heslo.',
  confirmDelete: 'Opravdu smazat? Klikněte na Smazat ještě jednou.', passkeyFor: 'Passkey pro',
});

const ask = message => chrome.runtime.sendMessage(message).catch(() => ({ code: 'UNAVAILABLE' }));
let visible = false, account = null, items = [], tab = null, mode = null, editing = null, toastTimer = 0, token = 0;

el('passSignIn').textContent = t.signIn;
el('passRetry').textContent = t.retry;
el('passAdd').replaceChildren(icon('key'), document.createTextNode(t.add));
el('passLock').replaceChildren(icon('pass'), document.createTextNode(t.lock));
el('passMasterLabel').textContent = t.master;
el('passRepeatLabel').textContent = t.repeat;
el('passForgot').textContent = t.forgot;
el('passSitesText').textContent = t.sitesText;
el('passSitesOn').textContent = t.sitesOn;
el('passSearch').placeholder = el('passSearch').ariaLabel = t.search;
for (const [id, text] of [['passNameLabel', t.name], ['passUrlLabel', t.url], ['passUserLabel', t.user], ['passPasswordLabel', t.password], ['passNotesLabel', t.notes], ['passCancel', t.cancel], ['passSave', t.save], ['passDelete', t.remove]]) el(id).textContent = text;
el('passShow').title = t.show;
el('passShow').ariaLabel = t.show;
el('passShow').append(icon('eye'));
el('passGenerate').title = t.generate;
el('passGenerate').ariaLabel = t.generate;
el('passGenerate').append(icon('dice'));

function toast(text) {
  const box = el('passToast');
  box.replaceChildren(icon('check'), document.createTextNode(text));
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 2500);
}

function notice(text) {
  el('passNotice').textContent = text;
}

const MESSAGES = { OTHER_SITE: t.otherSite, NO_FORM: t.noForm, NO_ACCESS: t.noAccess, WRONG_PASSWORD: t.wrong };

function showOnly(parts) {
  for (const id of ['passSignIn', 'passRetry', 'passGate', 'passVault', 'passAdd', 'passLock']) el(id).hidden = !parts.includes(id);
}

async function activeTab() {
  const [found] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  return found ?? null;
}

async function refresh() {
  const mine = ++token;
  notice(t.wait);
  const state = await ask({ type: 'pass-state' });
  if (mine !== token || !visible) return;
  account = state.account ?? null;
  el('passAccount').textContent = account ? account.name : (state.status === 'signed-out' ? t.out : '');
  notice('');
  if (state.status === 'signed-out') { showOnly(['passSignIn']); notice(t.guest); return; }
  if (state.status === 'unavailable' || !account) { showOnly(['passRetry']); notice(t.error); return; }
  if (state.status === 'unlocked') { await openVault(state.sites); return; }
  gate(state.status === 'no-vault' ? 'create' : 'unlock');
}

function gate(kind) {
  mode = kind;
  showOnly(['passGate']);
  el('passGateText').textContent = kind === 'create' ? t.createText : t.unlockText;
  el('passRepeatRow').hidden = kind !== 'create';
  el('passMaster').autocomplete = kind === 'create' ? 'new-password' : 'current-password';
  el('passGateGo').textContent = kind === 'create' ? t.create : t.unlock;
  el('passForgot').hidden = kind !== 'unlock';
  el('passGateError').textContent = '';
  el('passMasterLabel').textContent = t.master;
  el('passMaster').value = el('passRepeat').value = '';
  el('passMaster').focus();
}

el('passGate').addEventListener('submit', async (event) => {
  event.preventDefault();
  const master = el('passMaster').value;
  const error = el('passGateError');
  if (mode === 'reset') {
    if (!master) { error.textContent = t.resetAsk; return; }
    error.textContent = t.working;
    const reply = await ask({ type: 'pass-reset', confirm: 'DELETE', password: master, account: account?.id });
    el('passMaster').value = '';
    if (!reply?.ok) { error.textContent = reply?.code === 'WRONG_PASSWORD' ? t.resetWrong : reply?.code === 'RATE_LIMITED' ? t.resetLimit : t.failed; return; }
    el('passMasterLabel').textContent = t.master;
    refresh();
    return;
  }
  if (master.length < 10) { error.textContent = t.short; return; }
  if (mode === 'create' && master !== el('passRepeat').value) { error.textContent = t.mismatch; return; }
  error.textContent = t.working;
  el('passGateGo').disabled = true;
  const reply = await ask({ type: mode === 'create' ? 'pass-create' : 'pass-unlock', master, account: account?.id });
  el('passGateGo').disabled = false;
  if (!reply?.ok) { error.textContent = MESSAGES[reply?.code] ?? t.failed; el('passMaster').select(); return; }
  el('passMaster').value = el('passRepeat').value = '';
  refresh();
});

el('passForgot').addEventListener('click', () => {
  mode = 'reset';
  el('passGateError').textContent = t.resetAsk;
  el('passForgot').hidden = true;
  el('passMaster').value = '';
  el('passMaster').autocomplete = 'current-password';
  el('passMasterLabel').textContent = t.resetLabel;
  el('passRepeatRow').hidden = true;
  el('passGateGo').textContent = t.remove;
  el('passMaster').focus();
});

async function openVault(sites) {
  showOnly(['passVault', 'passAdd', 'passLock']);
  el('passSites').hidden = sites;
  tab = await activeTab();
  const reply = await ask({ type: 'pass-items' });
  if (!visible) return;
  if (reply?.code === 'LOCKED') { refresh(); return; }
  if (!Array.isArray(reply?.items)) { notice(t.error); return; }
  items = reply.items;
  render();
  if (reply.broken) notice(t.broken(reply.broken));
}

function iconButton(name, label, run) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon-btn';
  button.title = label;
  button.ariaLabel = label;
  button.append(icon(name));
  button.addEventListener('click', run);
  return button;
}

// A copied password is wiped from the clipboard 30 seconds later, when Chrome lets Pass do that.
async function copy(text, secret = false) {
  try { await navigator.clipboard.writeText(text); toast(t.copied); } catch { notice(t.failed); return; }
  if (secret) ask({ type: 'pass-copied' });
}

function row(item) {
  const here = Boolean(tab?.url) && (item.kind === 'login' ? loginMatches(item.url, tab.url) : loginMatches('https://' + item.rpId, tab.url));
  const li = document.createElement('li');
  li.className = 'cloud-row' + (here ? ' is-here' : '');
  const kind = document.createElement('span');
  kind.className = 'cloud-icon kind-' + item.kind;
  kind.append(icon(item.kind === 'login' ? 'key' : 'passkey'));
  const text = document.createElement('span');
  text.className = 'cloud-text';
  const name = document.createElement('span');
  name.className = 'cloud-name';
  const stem = document.createElement('span');
  stem.className = 'cloud-stem';
  stem.textContent = item.kind === 'login' ? item.name : (item.rpName || item.rpId);
  name.append(stem);
  if (item.kind === 'passkey') { const tag = document.createElement('span'); tag.className = 'pass-tag'; tag.textContent = t.passkey; name.append(tag); }
  if (here) { const tag = document.createElement('span'); tag.className = 'pass-tag'; tag.textContent = t.here; name.append(tag); }
  const meta = document.createElement('span');
  meta.className = 'cloud-meta';
  meta.textContent = [item.kind === 'login' ? item.username : (item.userName || item.userDisplayName), item.kind === 'login' ? hostOf(item.url) : item.rpId].filter(Boolean).join(' · ');
  text.append(name, meta);
  const actions = document.createElement('div');
  actions.className = 'cloud-actions';
  if (item.kind === 'login') {
    if (here) actions.append(iconButton('fill', t.fill, () => fill(item)));
    if (item.username) actions.append(iconButton('user', t.copyUser, () => copy(item.username)));
    if (item.password) actions.append(iconButton('copy', t.copyPassword, () => copy(item.password, true)));
    actions.append(iconButton('edit', t.edit, () => edit(item)));
  } else {
    const remove = iconButton('close', t.remove, async () => {
      if (remove.dataset.armed !== '1') { remove.dataset.armed = '1'; notice(t.confirmDelete); return; }
      await removeItem(item.id);
    });
    actions.append(remove);
  }
  li.append(kind, text, actions);
  return li;
}

function render() {
  const query = el('passSearch').value.trim().toLowerCase();
  const rank = item => (tab?.url && (item.kind === 'login' ? loginMatches(item.url, tab.url) : loginMatches('https://' + item.rpId, tab.url)) ? 0 : 1);
  const shown = items
    .filter(item => !query || [item.name, item.url, item.username, item.rpId, item.rpName, item.userName, item.notes].some(v => v?.toLowerCase().includes(query)))
    .sort((a, b) => rank(a) - rank(b) || String(a.name ?? a.rpId).localeCompare(String(b.name ?? b.rpId)));
  el('passList').replaceChildren(...shown.map(row));
  notice(items.length ? (shown.length ? '' : t.none) : t.empty);
}

el('passSearch').addEventListener('input', render);

async function fill(item) {
  const reply = await ask({ type: 'pass-fill', id: item.id, tabId: tab?.id });
  if (reply?.ok) { toast(t.filled); window.close(); return; }
  notice(MESSAGES[reply?.code] ?? t.failed);
}

async function removeItem(id) {
  const reply = await ask({ type: 'pass-delete', id });
  if (!reply?.ok) { notice(t.failed); return; }
  toast(t.deleted);
  openVault(el('passSites').hidden);
}

function edit(item) {
  editing = item;
  el('passEditTitle').textContent = item ? t.editTitle : t.newTitle;
  const suggested = !item && tab?.url && hostOf(tab.url) ? new URL(tab.url).origin : '';
  el('passName').value = item?.name ?? (suggested ? hostOf(suggested) : '');
  el('passUrl').value = item?.url ?? suggested;
  el('passUser').value = item?.username ?? '';
  el('passPassword').value = item?.password ?? '';
  el('passPassword').type = 'password';
  el('passNotes').value = item?.notes ?? '';
  el('passDelete').hidden = !item;
  el('passDelete').dataset.armed = '';
  el('passEditError').textContent = '';
  el('passEdit').showModal();
  (item ? el('passPassword') : el('passName')).focus();
}

el('passAdd').addEventListener('click', () => edit(null));
el('passCancel').addEventListener('click', () => el('passEdit').close());
el('passShow').addEventListener('click', () => { el('passPassword').type = el('passPassword').type === 'password' ? 'text' : 'password'; });
el('passGenerate').addEventListener('click', () => { el('passPassword').value = generatePassword(); el('passPassword').type = 'text'; });
el('passDelete').addEventListener('click', async () => {
  if (el('passDelete').dataset.armed !== '1') { el('passDelete').dataset.armed = '1'; el('passEditError').textContent = t.confirmDelete; return; }
  el('passEdit').close();
  await removeItem(editing.id);
});
el('passEditForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const login = { name: el('passName').value, url: el('passUrl').value, username: el('passUser').value, password: el('passPassword').value, notes: el('passNotes').value };
  if (!login.name.trim() && !login.password) { el('passEditError').textContent = t.needSome; return; }
  el('passSave').disabled = true;
  const reply = await ask({ type: 'pass-save', id: editing?.id, login });
  el('passSave').disabled = false;
  if (!reply?.ok) { el('passEditError').textContent = t.failed; return; }
  el('passEdit').close();
  toast(t.saved);
  openVault(el('passSites').hidden);
});

el('passLock').addEventListener('click', async () => {
  await ask({ type: 'pass-lock' });
  items = [];
  el('passList').replaceChildren();
  refresh();
});
el('passRetry').addEventListener('click', refresh);
// The popup may close while Chrome asks. The worker starts Pass on websites as soon as access is granted.
el('passSitesOn').addEventListener('click', async () => {
  const granted = await chrome.permissions.request({ origins: chrome.runtime.getManifest().optional_host_permissions, permissions: ['clipboardWrite'] }).catch(() => false);
  if (granted) { el('passSites').hidden = true; tab = await activeTab(); render(); }
});

export const passPanel = {
  show() { visible = true; refresh(); },
  hide() { visible = false; token++; if (el('passEdit').open) el('passEdit').close(); },
};

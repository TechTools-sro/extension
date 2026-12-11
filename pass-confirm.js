import { strings } from './lib/i18n.js';

// The TechTools window for one passkey request. It belongs to the extension: the site that asked cannot see, cover or
// click it. It shows which site asked and returns the user's decision to the worker.
const el = id => document.getElementById(id);
const t = strings({
  saveTitle: 'Save a passkey in TechTools Pass?', useTitle: 'Sign in with a passkey from TechTools Pass?', existsTitle: 'This passkey is already in TechTools Pass',
  saveText: 'The site above asks to create a passkey for this account:', useText: 'The site above asks you to sign in. Pick the account:',
  existsText: 'Pass already keeps a passkey for this account on this site.', save: 'Save in TechTools Pass', ok: 'OK',
  other: 'Use another device', master: 'This site asks to verify it is you. Enter your master password.', masterLabel: 'Master password',
  wrong: 'Wrong master password.', failed: 'That did not work.', gone: 'This request is no longer waiting.', working: 'Working…',
}, {
  saveTitle: 'Uložit passkey do TechTools Pass?', useTitle: 'Přihlásit se passkey z TechTools Pass?', existsTitle: 'Tento passkey už v TechTools Pass je',
  saveText: 'Web výše chce vytvořit passkey pro tento účet:', useText: 'Web výše chce, abyste se přihlásili. Vyberte účet:',
  existsText: 'Pass už pro tento účet na tomto webu passkey má.', save: 'Uložit do TechTools Pass', ok: 'OK',
  other: 'Použít jiné zařízení', master: 'Web chce ověřit, že jste to vy. Zadejte hlavní heslo.', masterLabel: 'Hlavní heslo',
  wrong: 'Špatné hlavní heslo.', failed: 'Nepovedlo se.', gone: 'Tento požadavek už nečeká.', working: 'Pracuji…',
});
const token = location.hash.slice(1);
const ask = message => chrome.runtime.sendMessage({ ...message, token }).catch(() => ({ code: 'GONE' }));
let info = null;

function button(label, sub, run, primary) {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = primary ? 'btn btn-primary' : 'btn';
  node.textContent = label;
  if (sub) { const small = document.createElement('small'); small.textContent = sub; node.append(small); }
  node.addEventListener('click', run);
  return node;
}

async function answer(choice) {
  const master = el('confirmMaster').value;
  for (const node of document.querySelectorAll('button')) node.disabled = true;
  el('confirmError').textContent = t.working;
  const reply = await ask({ type: 'pass-confirm-answer', ...choice, master: info?.needsMaster ? master : undefined });
  if (reply?.ok) { window.close(); return; }
  for (const node of document.querySelectorAll('button')) node.disabled = false;
  el('confirmError').textContent = reply?.code === 'WRONG_PASSWORD' ? t.wrong : reply?.code === 'GONE' ? t.gone : t.failed;
  if (reply?.code === 'WRONG_PASSWORD') el('confirmMaster').select();
}

el('confirmOther').textContent = t.other;
el('confirmOther').addEventListener('click', () => answer({ choice: 'other' }));
el('confirmMasterLabel').textContent = t.masterLabel;
el('confirmMasterForm').addEventListener('submit', event => event.preventDefault());

ask({ type: 'pass-confirm-load' }).then((reply) => {
  if (!reply || reply.code) { el('confirmTitle').textContent = t.gone; el('confirmOther').hidden = true; return; }
  info = reply;
  el('confirmSite').textContent = reply.site + (reply.rpId !== reply.site ? ` (${reply.rpId})` : '');
  const choices = el('confirmChoices');
  if (reply.exists) {
    el('confirmTitle').textContent = t.existsTitle;
    el('confirmText').textContent = t.existsText;
    choices.append(button(t.ok, '', () => answer({ choice: 'ok' }), true));
    return;
  }
  if (reply.needsMaster) {
    el('confirmMasterForm').hidden = false;
    el('confirmText').textContent = t.master;
  }
  if (reply.kind === 'create') {
    el('confirmTitle').textContent = t.saveTitle;
    if (!reply.needsMaster) el('confirmText').textContent = t.saveText;
    choices.append(button(t.save, [reply.user.name, reply.user.displayName].filter(Boolean).join(' · '), () => answer({ choice: 'save' }), true));
  } else {
    el('confirmTitle').textContent = t.useTitle;
    if (!reply.needsMaster) el('confirmText').textContent = t.useText;
    for (const match of reply.matches) {
      choices.append(button(match.userDisplayName || match.userName || reply.rpId, match.userDisplayName ? match.userName : '', () => answer({ choice: 'use', credentialId: match.id }), reply.matches.length === 1));
    }
  }
  (reply.needsMaster ? el('confirmMaster') : choices.firstChild)?.focus();
});

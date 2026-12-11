// TechTools Pass, extension side of a web page (runs only after the user allowed Pass on websites).
// Fills a login the user picked in the popup, and asks the user on the page before a passkey is saved or used.
(() => {
  if (globalThis.ttPassContent) return;
  globalThis.ttPassContent = true;
  const cs = /^cs\b/i.test(chrome.i18n?.getUILanguage?.() ?? '');
  const t = cs ? {
    saveTitle: 'Uložit passkey do TechTools Pass?', save: 'Uložit do TechTools Pass', other: 'Použít jiné zařízení',
    useTitle: 'Přihlásit se passkey z TechTools Pass', for: 'pro', working: 'Pracuji…', failed: 'Nepovedlo se. Zkuste to znovu nebo použijte jiné zařízení.',
  } : {
    saveTitle: 'Save a passkey in TechTools Pass?', save: 'Save in TechTools Pass', other: 'Use another device',
    useTitle: 'Sign in with a passkey from TechTools Pass', for: 'for', working: 'Working…', failed: 'That did not work. Try again or use another device.',
  };

  const host = () => location.hostname.replace(/^www\./, '');
  const visible = (field) => field.offsetParent !== null && !field.disabled && !field.readOnly && field.type !== 'hidden';

  function setValue(field, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    field.focus();
    setter.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // The visible password field, and the text or e-mail field just before it in the same form.
  function fillLogin(username, password) {
    const passwords = [...document.querySelectorAll('input[type="password"]')].filter(visible);
    const inputs = [...document.querySelectorAll('input')].filter(field => visible(field) && /^(text|email|tel)$/.test(field.type));
    const secret = passwords[0] ?? null;
    const scope = secret?.form ?? document;
    const candidates = inputs.filter(field => scope.contains(field) && (!secret || (field.compareDocumentPosition(secret) & Node.DOCUMENT_POSITION_FOLLOWING)));
    const user = candidates.find(field => /user|mail|login|name/i.test(field.autocomplete + field.name + field.id)) ?? candidates.at(-1) ?? (secret ? null : inputs[0] ?? null);
    if (user && username) setValue(user, username);
    if (secret && password) setValue(secret, password);
    return Boolean(secret || user);
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab || message?.type !== 'pass-fill') return false;
    reply({ filled: message.host === host() && fillLogin(String(message.username ?? ''), String(message.password ?? '')) });
    return false;
  });

  let open = null;
  const STYLE = `
    :host { all: initial; }
    .box { position: fixed; top: 16px; right: 16px; z-index: 2147483647; width: 340px; box-sizing: border-box; padding: 16px;
      border: 1px solid #2c3550; border-radius: 12px; background: #141a2b; color: #e8ecf6; box-shadow: 0 12px 40px rgb(0 0 0 / .45);
      font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
    .brand { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; color: #8fb4ff; font-size: 12px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; }
    h2 { margin: 0 0 4px; font-size: 15px; font-weight: 700; }
    p { margin: 0 0 12px; color: #a9b3cc; font-size: 13px; overflow-wrap: anywhere; }
    button { display: block; width: 100%; margin-top: 8px; padding: 9px 12px; border: 1px solid #2c3550; border-radius: 9px; background: #1d2538;
      color: #e8ecf6; font: inherit; font-weight: 600; text-align: left; cursor: pointer; }
    button:hover { border-color: #6ea1ff; }
    button.primary { border-color: #6ea1ff; background: #2a4ea0; text-align: center; }
    button.quiet { border-color: transparent; background: none; color: #a9b3cc; text-align: center; }
    button small { display: block; color: #a9b3cc; font-weight: 400; }
    button:disabled { opacity: .6; cursor: default; }`;

  // A closed shadow root: the page can neither read nor click into it, and only real clicks count.
  function dialog(title, detail) {
    close();
    const holder = document.createElement('tt-pass');
    const root = holder.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLE);
    root.adoptedStyleSheets = [sheet];
    const box = document.createElement('div');
    box.className = 'box';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', title);
    const brand = document.createElement('div');
    brand.className = 'brand';
    brand.textContent = 'TechTools Pass';
    const heading = document.createElement('h2');
    heading.textContent = title;
    const text = document.createElement('p');
    text.textContent = detail;
    box.append(brand, heading, text);
    root.append(box);
    document.documentElement.append(holder);
    open = { holder, box, text };
    return open;
  }

  function close() {
    open?.holder.remove();
    open = null;
  }

  function choice(view, label, sub, kind) {
    return new Promise((resolve) => {
      const button = document.createElement('button');
      button.type = 'button';
      if (kind) button.className = kind;
      button.textContent = label;
      if (sub) { const small = document.createElement('small'); small.textContent = sub; button.append(small); }
      button.addEventListener('click', (event) => { if (event.isTrusted) resolve(button); });
      view.box.append(button);
    });
  }

  const worker = message => chrome.runtime.sendMessage(message).catch(() => ({ fallback: true }));
  let current = null;

  async function handle(id, request) {
    const probe = await worker({ type: 'pass-webauthn-probe', rpId: request.rpId, allow: request.allow, exclude: request.exclude });
    if (!probe?.unlocked) return { fallback: true };
    if (request.type === 'create') {
      if (probe.excluded) return { error: 'EXISTS' };
      const view = dialog(t.saveTitle, `${request.user.name || request.user.displayName} ${t.for} ${probe.rpId}`);
      const picked = await Promise.race([choice(view, t.save, '', 'primary'), choice(view, t.other, '', 'quiet')]);
      if (current !== id) return { fallback: true };
      if (picked.className === 'quiet') { close(); return { fallback: true }; }
      view.text.textContent = t.working;
      for (const button of view.box.querySelectorAll('button')) button.disabled = true;
      const made = await worker({ type: 'pass-webauthn-create', rpId: request.rpId, options: { rpName: request.rpName, user: request.user, challenge: request.challenge, algorithms: request.algorithms } });
      close();
      return made?.error === 'ALGORITHM' ? { fallback: true } : made;
    }
    if (!probe.matches.length) return { fallback: true };
    const view = dialog(t.useTitle, probe.rpId);
    const buttons = probe.matches.map(match => choice(view, match.userDisplayName || match.userName || probe.rpId, match.userDisplayName ? match.userName : '').then(() => match));
    const picked = await Promise.race([...buttons, choice(view, t.other, '', 'quiet').then(() => null)]);
    if (current !== id) return { fallback: true };
    close();
    if (!picked) return { fallback: true };
    return worker({ type: 'pass-webauthn-get', rpId: request.rpId, credentialId: picked.id, challenge: request.challenge });
  }

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== window || !data || typeof data.id !== 'string') return;
    if (data.ttpass === 'cancel' && data.id === current) { current = null; close(); return; }
    if (data.ttpass !== 'req' || !data.request || !['create', 'get'].includes(data.request.type)) return;
    current = data.id;
    window.postMessage({ ttpass: 'res', id: data.id, ack: true }, location.origin);
    handle(data.id, data.request).then(
      reply => window.postMessage({ ttpass: 'res', id: data.id, reply }, location.origin),
      () => window.postMessage({ ttpass: 'res', id: data.id, reply: { fallback: true } }, location.origin),
    );
  });
})();

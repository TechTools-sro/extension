// TechTools Pass, extension side of a web page (runs only on sites where the user allowed Pass).
// It fills a login the user picked in the popup, and hands the page's passkey requests to the worker. The user decides
// about a passkey in a TechTools window, never on the page, so the page cannot hide, cover or fake that choice.
(() => {
  if (globalThis.ttPassContent) return;
  globalThis.ttPassContent = true;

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

  // Only the worker sends a fill, and only for the origin it checked. A page that navigated away in between gets nothing.
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab || message?.type !== 'pass-fill') return false;
    reply({ filled: window.top === window && message.origin === location.origin && fillLogin(String(message.username ?? ''), String(message.password ?? '')) });
    return false;
  });

  const worker = message => chrome.runtime.sendMessage(message).catch(() => ({ fallback: true }));
  let current = null;

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== window || !data || typeof data.id !== 'string') return;
    if (data.ttpass === 'cancel' && data.id === current) {
      current = null;
      worker({ type: 'pass-webauthn-cancel' });
      return;
    }
    if (data.ttpass !== 'req' || !data.request || !['create', 'get'].includes(data.request.type)) return;
    current = data.id;
    window.postMessage({ ttpass: 'res', id: data.id, ack: true }, location.origin);
    worker({ type: 'pass-webauthn', request: data.request }).then(
      reply => window.postMessage({ ttpass: 'res', id: data.id, reply: reply ?? { fallback: true } }, location.origin),
      () => window.postMessage({ ttpass: 'res', id: data.id, reply: { fallback: true } }, location.origin),
    );
  });
})();

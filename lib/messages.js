import { PAIRING_PATH, TECHTOOLS_ORIGIN } from './config.js';

// Options opens in a tab, so sender.tab proves nothing: an extension page is known by its origin.
export function isExtensionPage(sender, runtimeId, extensionOrigin) {
  return Boolean(sender) && sender.id === runtimeId && sender.origin === extensionOrigin;
}

export function isTechtoolsContentScript(sender, runtimeId) {
  if (!sender || sender.id !== runtimeId || !sender.tab || sender.frameId !== 0) return false;
  if (sender.origin !== TECHTOOLS_ORIGIN || typeof sender.url !== 'string') return false;
  try {
    return new URL(sender.url).origin === TECHTOOLS_ORIGIN;
  } catch {
    return false;
  }
}

export function isPairingPage(sender) {
  try {
    const { origin, pathname } = new URL(sender.url);
    if (origin !== TECHTOOLS_ORIGIN) return false;
    return pathname === PAIRING_PATH || pathname.startsWith(`${PAIRING_PATH}/`);
  } catch {
    return false;
  }
}

export function createMessageRouter({ runtimeId, extensionOrigin, pageActions, contentActions, sharedActions }) {
  return (message, sender, sendResponse) => {
    const action = message?.action;
    if (typeof action !== 'string') return false;
    const fromPage = isExtensionPage(sender, runtimeId, extensionOrigin);
    const fromContent = isTechtoolsContentScript(sender, runtimeId);
    let handler = null;
    if (Object.hasOwn(pageActions, action) && fromPage) handler = pageActions[action];
    if (Object.hasOwn(contentActions, action) && fromContent) handler = contentActions[action];
    if (Object.hasOwn(sharedActions, action) && (fromPage || fromContent)) handler = sharedActions[action];
    if (!handler) return false;
    Promise.resolve()
      .then(() => handler(message, sender))
      .then((reply) => sendResponse(reply), () => sendResponse({ ok: false, error: 'failed' }));
    return true;
  };
}

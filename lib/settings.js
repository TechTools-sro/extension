import { MAX_EXCLUDED_DOMAINS } from './config.js';
import { normalizeDomainInput } from './sanitize.js';

export const DEFAULT_SETTINGS = Object.freeze({
  domainOnly: false,
  sendTitles: true,
  skipPrivateHosts: true,
  excludedDomains: Object.freeze([]),
  downloads: false,
});

export function normalizeSettings(raw, base = DEFAULT_SETTINGS) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const flag = (name) => (typeof input[name] === 'boolean' ? input[name] : base[name]);
  const list = Array.isArray(input.excludedDomains) ? input.excludedDomains : base.excludedDomains;
  const excludedDomains = [...new Set(list.map(normalizeDomainInput).filter(Boolean))].slice(0, MAX_EXCLUDED_DOMAINS);
  return {
    domainOnly: flag('domainOnly'),
    sendTitles: flag('sendTitles'),
    skipPrivateHosts: flag('skipPrivateHosts'),
    excludedDomains,
    downloads: flag('downloads'),
  };
}

export function newUserId(cryptoImpl = globalThis.crypto) {
  const bytes = new Uint8Array(16);
  cryptoImpl.getRandomValues(bytes);
  return `user_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function createPrefs(chrome, writer, now) {
  const prefs = {
    settings: normalizeSettings({}),
    consent: null,
    paused: false,
    userId: null,
    revoked: false,

    get consented() {
      return prefs.consent?.given === true;
    },

    async load() {
      const stored = await chrome.storage.local.get(['settings', 'consent', 'isPaused', 'userId', 'idRevoked']);
      prefs.settings = normalizeSettings(stored.settings);
      prefs.consent = stored.consent ?? null;
      prefs.paused = stored.isPaused === true;
      prefs.userId = typeof stored.userId === 'string' && stored.userId ? stored.userId : null;
      prefs.revoked = stored.idRevoked === true;
      // A 1.x install holds an id but no consent record: it keeps tracking unasked, and its stats keep private hosts.
      if (!prefs.consent && prefs.userId) {
        prefs.setConsent('update');
        prefs.update({ skipPrivateHosts: false });
      }
    },

    setConsent(source) {
      prefs.consent = { given: true, at: new Date(now()).toISOString(), source };
      writer.put('consent', prefs.consent);
    },

    // A record of the choice, never null: an install with an id and no record is a 1.x update that keeps tracking.
    withdrawConsent() {
      prefs.consent = { given: false, at: new Date(now()).toISOString(), source: 'off' };
      writer.put('consent', prefs.consent);
    },

    setPaused(paused) {
      prefs.paused = paused;
      writer.put('isPaused', paused);
    },

    update(patch) {
      prefs.settings = normalizeSettings(patch, prefs.settings);
      writer.put('settings', prefs.settings);
      return prefs.settings;
    },

    ensureUserId() {
      if (!prefs.userId) prefs.rotateUserId();
      return prefs.userId;
    },

    rotateUserId() {
      prefs.userId = newUserId();
      writer.put('userId', prefs.userId);
      return prefs.userId;
    },

    setRevoked(revoked) {
      prefs.revoked = revoked;
      writer.put('idRevoked', revoked);
    },
  };
  return prefs;
}

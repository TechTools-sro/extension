// TechTools Pass encryption. The master password never leaves this device: it unwraps a random vault key,
// and every item is sealed with that key (AES-256-GCM, the item kind bound as additional data). The server keeps ciphertext only.
export const KDF = 'pbkdf2-sha256';
export const ITERATIONS = 600000;
// A vault with fewer rounds is refused (weak), and with far more (a server stalling the browser) as well.
const MIN_ITERATIONS = 100000;
const MAX_ITERATIONS = 10000000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function toB64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text = '';
  for (let i = 0; i < view.length; i += 0x8000) text += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(text);
}

export function fromB64(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw new TypeError('not base64');
  return Uint8Array.from(atob(text), c => c.charCodeAt(0));
}

export function toB64url(bytes) {
  return toB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text)) throw new TypeError('not base64url');
  const padded = text.replace(/-/g, '+').replace(/_/g, '/');
  return fromB64(padded + '='.repeat((4 - padded.length % 4) % 4));
}

export function randomBytes(length) {
  return crypto.getRandomValues(new Uint8Array(length));
}

async function wrappingKey(master, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', encoder.encode(master), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// A new vault: the fields the server stores, and the raw vault key that stays in this browser's session memory.
export async function createVault(master, iterations = ITERATIONS) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const raw = randomBytes(32);
  const kek = await wrappingKey(master, salt, iterations);
  const wrapped = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode('tt-pass-vault') }, kek, raw);
  return { vault: { kdf: KDF, iterations, salt: toB64(salt), wrapped_key: toB64(wrapped), wrap_iv: toB64(iv) }, key: toB64(raw) };
}

// The same vault key under a new master password.
export async function rewrapVault(key, master, iterations = ITERATIONS) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const kek = await wrappingKey(master, salt, iterations);
  const wrapped = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode('tt-pass-vault') }, kek, fromB64(key));
  return { kdf: KDF, iterations, salt: toB64(salt), wrapped_key: toB64(wrapped), wrap_iv: toB64(iv) };
}

// Answers the raw vault key, or null when the master password is wrong.
export async function unlockVault(vault, master) {
  if (!vault || vault.kdf !== KDF || !Number.isSafeInteger(vault.iterations) || vault.iterations < MIN_ITERATIONS || vault.iterations > MAX_ITERATIONS) return null;
  try {
    const kek = await wrappingKey(master, fromB64(vault.salt), vault.iterations);
    const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(vault.wrap_iv), additionalData: encoder.encode('tt-pass-vault') }, kek, fromB64(vault.wrapped_key));
    return raw.byteLength === 32 ? toB64(raw) : null;
  } catch {
    return null;
  }
}

function itemKey(key, usage) {
  return crypto.subtle.importKey('raw', fromB64(key), 'AES-GCM', false, [usage]);
}

// Each item is bound to its account and kind, so the server can neither hand one account's item to another
// nor pass a login off as a passkey. Items sealed before 3.5.1 were bound to the kind only and still open.
function binding(kind, account) {
  return encoder.encode(`tt-pass:2:${account}:${kind}`);
}

export async function sealItem(key, kind, value, account) {
  if (!Number.isSafeInteger(account)) throw new TypeError('account');
  const iv = randomBytes(12);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: binding(kind, account) }, await itemKey(key, 'encrypt'), encoder.encode(JSON.stringify(value)));
  return { kind, data: toB64(data), iv: toB64(iv) };
}

// An item that does not open with this key and account (or was moved to another kind) answers null.
export async function openItem(key, item, account) {
  const decryptKey = await itemKey(key, 'decrypt').catch(() => null);
  if (!decryptKey) return null;
  for (const additionalData of [binding(item.kind, account), encoder.encode(item.kind)]) {
    try {
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(item.iv), additionalData }, decryptKey, fromB64(item.data));
      const value = JSON.parse(decoder.decode(plain));
      return value && typeof value === 'object' ? value : null;
    } catch {
      continue;
    }
  }
  return null;
}

const SETS = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '-_.!?@#%+='];

// A password with every character class, picked without bias.
export function generatePassword(length = 20) {
  const all = SETS.join('');
  const pick = (alphabet) => {
    const limit = 256 - (256 % alphabet.length);
    for (;;) {
      const [byte] = randomBytes(1);
      if (byte < limit) return alphabet[byte % alphabet.length];
    }
  };
  for (;;) {
    let out = '';
    for (let i = 0; i < length; i++) out += pick(all);
    if (SETS.every(set => [...out].some(c => set.includes(c)))) return out;
  }
}

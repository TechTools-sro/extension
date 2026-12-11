// TechTools Pass as a passkey authenticator (ES256, synced, no attestation), the way password managers act as one.
import { fromB64, fromB64url, randomBytes, toB64, toB64url } from './pass-crypto.js';
import { isPublicSuffix } from './pass-domains.js';

const encoder = new TextEncoder();
// The authenticator's identifier. All zeros means "not given", which every site accepts with attestation "none".
const AAGUID = new Uint8Array(16);
// User present, backup eligible, backed up. User verified only after the master password was typed for this very request.
// Creation adds attested credential data.
const FLAGS = 0x01 | 0x08 | 0x10;
const VERIFIED = 0x04;
const ATTESTED = 0x40;

function head(major, length) {
  if (length < 24) return [major << 5 | length];
  if (length < 0x100) return [major << 5 | 24, length];
  if (length < 0x10000) return [major << 5 | 25, length >> 8, length & 0xff];
  return [major << 5 | 26, length >>> 24, length >> 16 & 0xff, length >> 8 & 0xff, length & 0xff];
}

// Enough CBOR for an attestation object and a COSE key: integers, text, bytes and maps in the order given.
export function cbor(value) {
  if (Number.isInteger(value)) return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') { const bytes = encoder.encode(value); return [...head(3, bytes.length), ...bytes]; }
  if (value instanceof Uint8Array) return [...head(2, value.length), ...value];
  if (value instanceof Map) return [...head(5, value.size), ...[...value].flatMap(([k, v]) => [...cbor(k), ...cbor(v)])];
  throw new TypeError('cbor');
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

// The relying party may name the page's host or a parent domain of it, never another site and never a public suffix
// such as cz, co.uk or github.io (the browser's own rule), so sibling sites on a shared domain never share passkeys.
export function rpIdAllowed(rpId, origin) {
  let host;
  try { const url = new URL(origin); if (url.protocol !== 'https:') return false; host = url.hostname; } catch { return false; }
  if (typeof rpId !== 'string' || !rpId || rpId !== rpId.toLowerCase() || /^\d+\.\d+\.\d+\.\d+$|^\[/.test(host)) return false;
  return (host === rpId || host.endsWith('.' + rpId)) && rpId.includes('.') && !isPublicSuffix(rpId);
}

export function clientData(type, challenge, origin) {
  return encoder.encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
}

// r || s from WebCrypto becomes the ASN.1 DER signature WebAuthn expects.
export function derSignature(raw) {
  const int = (bytes) => {
    let i = 0;
    while (i < bytes.length - 1 && bytes[i] === 0) i++;
    let out = bytes.slice(i);
    if (out[0] & 0x80) out = concat(new Uint8Array([0]), out);
    return concat(new Uint8Array([0x02, out.length]), out);
  };
  const r = int(raw.slice(0, 32));
  const s = int(raw.slice(32, 64));
  return concat(new Uint8Array([0x30, r.length + s.length]), r, s);
}

function coseKey(jwk) {
  return new Uint8Array(cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, fromB64url(jwk.x)], [-3, fromB64url(jwk.y)]])));
}

// options: { rpId, rpName, user: { id (base64url), name, displayName }, challenge (base64url), algorithms: [numbers] }.
// Answers the stored passkey (secret, goes into the vault) and the credential for the page.
export async function createPasskey(options, origin, { verified = false } = {}) {
  if (!rpIdAllowed(options.rpId, origin)) throw new Error('RP_ID');
  if (!options.algorithms.includes(-7)) throw new Error('ALGORITHM');
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const credentialId = randomBytes(16);
  const authData = concat(await sha256(encoder.encode(options.rpId)), new Uint8Array([FLAGS | ATTESTED | (verified ? VERIFIED : 0), 0, 0, 0, 0]), AAGUID,
    new Uint8Array([0, credentialId.length]), credentialId, coseKey(jwk));
  const attestation = new Uint8Array(cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]])));
  const data = clientData('webauthn.create', options.challenge, origin);
  const passkey = {
    v: 1, rpId: options.rpId, rpName: String(options.rpName || options.rpId).slice(0, 200), userHandle: options.user.id,
    userName: String(options.user.name || '').slice(0, 200), userDisplayName: String(options.user.displayName || '').slice(0, 200),
    credentialId: toB64url(credentialId), privateKey: toB64(pkcs8), createdAt: new Date().toISOString(),
  };
  const credential = {
    kind: 'create', id: passkey.credentialId, clientDataJSON: toB64url(data), attestationObject: toB64url(attestation),
    authenticatorData: toB64url(authData), publicKey: toB64url(spki), publicKeyAlgorithm: -7, transports: ['hybrid', 'internal'],
  };
  return { passkey, credential };
}

// Signs a login challenge with a stored passkey.
export async function signIn(passkey, options, origin, { verified = false } = {}) {
  if (options.rpId !== passkey.rpId || !rpIdAllowed(passkey.rpId, origin)) throw new Error('RP_ID');
  const key = await crypto.subtle.importKey('pkcs8', fromB64(passkey.privateKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const authData = concat(await sha256(encoder.encode(passkey.rpId)), new Uint8Array([FLAGS | (verified ? VERIFIED : 0), 0, 0, 0, 0]));
  const data = clientData('webauthn.get', options.challenge, origin);
  const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, concat(authData, await sha256(data))));
  return {
    kind: 'get', id: passkey.credentialId, clientDataJSON: toB64url(data), authenticatorData: toB64url(authData),
    signature: toB64url(derSignature(raw)), userHandle: passkey.userHandle,
  };
}

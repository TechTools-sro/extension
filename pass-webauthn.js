// TechTools Pass, page side (runs in the page's own world, only after the user allowed Pass on websites).
// It offers passkey requests to TechTools Pass first; the user confirms each one in a TechTools window. Whenever Pass is locked, has nothing for the site or the user picks
// another device, the browser's own passkey dialog runs exactly as without the extension.
(() => {
  if (!globalThis.CredentialsContainer || !globalThis.PublicKeyCredential || window.top !== window) return;
  const proto = CredentialsContainer.prototype;
  const nativeCreate = proto.create;
  const nativeGet = proto.get;
  const pending = new Map();

  const b64url = (source) => {
    const bytes = source instanceof ArrayBuffer ? new Uint8Array(source) : new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
    let text = '';
    for (const byte of bytes) text += String.fromCharCode(byte);
    return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  const buffer = (text) => {
    const padded = text.replace(/-/g, '+').replace(/_/g, '/');
    return Uint8Array.from(atob(padded + '='.repeat((4 - padded.length % 4) % 4)), c => c.charCodeAt(0)).buffer;
  };

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== window || !data || data.ttpass !== 'res' || !pending.has(data.id)) return;
    const entry = pending.get(data.id);
    if (data.ack) { clearTimeout(entry.timer); return; }
    pending.delete(data.id);
    entry.resolve(data.reply);
  });

  // Without an answer from the extension within a second, the browser handles the request. The answer itself waits for
  // the user's decision in the TechTools window, at most three minutes.
  function ask(request, signal) {
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      const timer = setTimeout(() => { pending.delete(id); resolve({ fallback: true }); }, 1000);
      pending.set(id, { resolve, timer });
      signal?.addEventListener('abort', () => {
        pending.delete(id);
        window.postMessage({ ttpass: 'cancel', id }, location.origin);
        reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
      }, { once: true });
      window.postMessage({ ttpass: 'req', id, request }, location.origin);
    });
  }

  function own(target, values) {
    for (const [name, value] of Object.entries(values)) Object.defineProperty(target, name, { value, enumerable: true, configurable: true });
    return target;
  }

  function credential(found, extensions) {
    const results = extensions?.credProps ? { credProps: { rk: true } } : {};
    const json = { id: found.id, rawId: found.id, type: 'public-key', authenticatorAttachment: 'platform', clientExtensionResults: results };
    let response;
    if (found.kind === 'create') {
      response = own(Object.create(AuthenticatorAttestationResponse.prototype), {
        clientDataJSON: buffer(found.clientDataJSON), attestationObject: buffer(found.attestationObject),
        getTransports: () => [...found.transports], getAuthenticatorData: () => buffer(found.authenticatorData),
        getPublicKey: () => buffer(found.publicKey), getPublicKeyAlgorithm: () => found.publicKeyAlgorithm,
      });
      json.response = { clientDataJSON: found.clientDataJSON, attestationObject: found.attestationObject, authenticatorData: found.authenticatorData,
        transports: [...found.transports], publicKey: found.publicKey, publicKeyAlgorithm: found.publicKeyAlgorithm };
    } else {
      response = own(Object.create(AuthenticatorAssertionResponse.prototype), {
        clientDataJSON: buffer(found.clientDataJSON), authenticatorData: buffer(found.authenticatorData),
        signature: buffer(found.signature), userHandle: found.userHandle ? buffer(found.userHandle) : null,
      });
      json.response = { clientDataJSON: found.clientDataJSON, authenticatorData: found.authenticatorData, signature: found.signature, userHandle: found.userHandle };
    }
    return own(Object.create(PublicKeyCredential.prototype), {
      id: found.id, rawId: buffer(found.id), type: 'public-key', authenticatorAttachment: 'platform', response,
      getClientExtensionResults: () => ({ ...results }), toJSON: () => json,
    });
  }

  function settle(reply, fallback, extensions) {
    if (reply?.credential) return credential(reply.credential, extensions);
    if (reply?.error === 'EXISTS') throw new DOMException('A passkey for this account is already in TechTools Pass.', 'InvalidStateError');
    if (reply?.error) throw new DOMException('TechTools Pass could not complete the request.', 'NotAllowedError');
    return fallback();
  }

  proto.create = function create(options) {
    const key = options?.publicKey;
    const run = () => nativeCreate.call(this, options);
    try {
      if (!key || options.signal?.aborted || key.authenticatorSelection?.authenticatorAttachment === 'cross-platform') return run();
      const request = {
        type: 'create', rpId: key.rp?.id || location.hostname, rpName: key.rp?.name || '',
        user: { id: b64url(key.user.id), name: String(key.user.name ?? ''), displayName: String(key.user.displayName ?? '') },
        challenge: b64url(key.challenge), algorithms: (key.pubKeyCredParams ?? []).map(p => p.alg),
        exclude: (key.excludeCredentials ?? []).map(c => b64url(c.id)), uv: key.authenticatorSelection?.userVerification ?? 'preferred',
      };
      return ask(request, options.signal).then(reply => settle(reply, run, key.extensions));
    } catch {
      return run();
    }
  };

  proto.get = function get(options) {
    const key = options?.publicKey;
    const run = () => nativeGet.call(this, options);
    try {
      if (!key || options.signal?.aborted || options.mediation === 'conditional') return run();
      const request = { type: 'get', rpId: key.rpId || location.hostname, challenge: b64url(key.challenge), allow: (key.allowCredentials ?? []).map(c => b64url(c.id)), uv: key.userVerification ?? 'preferred' };
      return ask(request, options.signal).then(reply => settle(reply, run, key.extensions));
    } catch {
      return run();
    }
  };
})();

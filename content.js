// Runs only on https://techtools.cz: the dashboard pairing bridge and the admin brain sync. Nothing else.
(function () {
  'use strict';

  var ORIGIN = 'https://techtools.cz';
  var PAIRING_PATH = '/tools/magic-extension/app';
  if (window.location.origin !== ORIGIN || window.top !== window) return;

  function ask(message) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage(message, function (reply) {
          resolve(chrome.runtime.lastError ? null : reply);
        });
      } catch (error) {
        resolve(null);
      }
    });
  }

  function pairingBridge() {
    // The address the document was loaded from: a script on another page can rewrite location before this runs.
    var loaded = performance.getEntriesByType('navigation')[0];
    var path = new URL(loaded ? loaded.name : window.location.href).pathname;
    if (path !== PAIRING_PATH && path.indexOf(PAIRING_PATH + '/') !== 0) return;

    function offerId() {
      ask({ action: 'getUserId' }).then(function (reply) {
        if (reply && reply.ok && reply.userId) {
          window.postMessage({ type: 'TRACKTOOLS_UID', uid: reply.userId }, ORIGIN);
        }
      });
    }

    offerId();
    window.addEventListener('message', function (event) {
      if (!event.isTrusted || event.source !== window || event.origin !== ORIGIN) return;
      if (event.data && event.data.type === 'TRACKTOOLS_DASHBOARD_READY') offerId();
    });
  }

  // The session cookie is first party here, so only this script can ask who is signed in.
  function brainAccountSync() {
    var lastCheck = 0;

    function check() {
      var now = Date.now();
      if (now - lastCheck < 30000) return;
      lastCheck = now;
      ask({ action: 'brainAllowed' }).then(function (reply) {
        if (!reply || !reply.allowed) return null;
        return fetch('/shared-auth-api/brain-token', { credentials: 'same-origin' }).then(function (response) {
          return response.json().then(function (body) {
            if (response.status === 200 && body && body.unlock_url) {
              return ask({ action: 'brainSync', unlockUrl: body.unlock_url });
            }
            if (body && body.lock_url) return ask({ action: 'brainRevoke', lockUrl: body.lock_url });
            return null;
          });
        });
      }).catch(function () {});
    }

    check();
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) check();
    });
  }

  pairingBridge();
  brainAccountSync();
})();

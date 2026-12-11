// Runs only on the TechTools dashboard: the pairing bridge that offers this browser's id. Nothing else.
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

  pairingBridge();
})();

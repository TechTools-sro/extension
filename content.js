// TrackTools - Content Script for Page Analytics

(function() {
  // Avoid tracking chrome:// and extension pages
  if (window.location.protocol === 'chrome:' ||
      window.location.protocol === 'chrome-extension:') {
    return;
  }

  // --- Dashboard pairing bridge --------------------------------------------------------------
  // On the Magic Extension dashboard ONLY, hand our locally-stored User ID to the page so it
  // auto-connects (claims) it to the signed-in TechTools account — no manual paste. Restricted
  // to the dashboard origin so the User ID is never exposed to any other site this runs on.
  // Protocol must match tools/magic-extension/script.js (setupExtensionBridge / onExtensionMessage).
  (function dashboardPairingBridge() {
    var h = window.location.hostname;
    var onDashboard = (h === 'techtools.cz' || h === 'www.techtools.cz' || h === 'localhost' || h === '127.0.0.1')
                      && window.location.pathname.indexOf('/tools/magic-extension') === 0;
    if (!onDashboard) return;

    function sendUid() {
      try {
        chrome.runtime.sendMessage({ action: 'getUserId' }, function (resp) {
          if (chrome.runtime.lastError) return;            // service worker asleep / context gone
          if (resp && resp.userId) {
            window.postMessage({ type: 'TRACKTOOLS_UID', uid: resp.userId }, window.location.origin);
          }
        });
      } catch (e) { /* extension context invalidated — ignore */ }
    }

    sendUid();                                              // offer proactively (page may load after us)
    window.addEventListener('message', function (e) {       // …and reply to the dashboard's ready ping
      if (e.source !== window || e.origin !== window.location.origin) return;
      if (e.data && e.data.type === 'TRACKTOOLS_DASHBOARD_READY') sendUid();
    });
  })();

  let startTime = Date.now();
  let isActive = true;
  let totalActiveTime = 0;

  // Send page visit event
  function trackPageVisit() {
    chrome.runtime.sendMessage({
      action: 'pageVisit',
      url: window.location.href,
      title: document.title,
      referrer: document.referrer
    });
  }

  // Send time spent data
  function trackTimeSpent() {
    if (totalActiveTime > 0) {
      chrome.runtime.sendMessage({
        action: 'timeSpent',
        url: window.location.href,
        title: document.title,
        duration: Math.round(totalActiveTime / 1000) // Convert to seconds
      });
    }
  }

  // Track visibility changes
  function handleVisibilityChange() {
    if (document.hidden) {
      // Page became hidden - accumulate active time
      if (isActive) {
        totalActiveTime += Date.now() - startTime;
        isActive = false;
      }
    } else {
      // Page became visible - reset start time
      startTime = Date.now();
      isActive = true;
    }
  }

  // Track when user leaves page
  function handleBeforeUnload() {
    if (isActive) {
      totalActiveTime += Date.now() - startTime;
    }
    trackTimeSpent();
  }

  // Initialize tracking
  function init() {
    // Track initial page visit
    trackPageVisit();

    // Listen for visibility changes
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // Track time spent when leaving
    window.addEventListener('beforeunload', handleBeforeUnload);

    // Also track on pagehide for mobile browsers
    window.addEventListener('pagehide', handleBeforeUnload);
  }

  // Wait for DOM to be ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  console.log('TrackTools content script initialized');
})();

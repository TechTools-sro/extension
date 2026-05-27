// Magic Extension — popup script
// Surfaces the full feature set: today/7-day analytics (visits, time, unique sites,
// avg per visit), tracking pause/resume, the offline sync queue + force-sync, the
// User ID (for dashboard pairing), and the live extension version.

const API_BASE_URL = 'https://techtools.cz/magic-extension-api';

let currentUserId = null;
let currentRange = 'today';

document.addEventListener('DOMContentLoaded', init);

function init() {
  // Live version from the manifest (no hardcoding).
  try { document.getElementById('version').textContent = 'v' + chrome.runtime.getManifest().version; } catch (_) {}

  // User ID → then load its stats.
  chrome.runtime.sendMessage({ action: 'getUserId' }, (resp) => {
    if (resp && resp.userId) {
      currentUserId = resp.userId;
      document.getElementById('userId').value = resp.userId;
      loadStats();
    }
  });

  // Tracking on/off.
  chrome.runtime.sendMessage({ action: 'getTrackingStatus' }, (resp) => {
    updateStatusUI(resp && resp.isPaused);
  });

  // Offline sync queue.
  refreshPending();

  document.getElementById('copyBtn').addEventListener('click', copyUserId);
  document.getElementById('pauseBtn').addEventListener('click', toggleTracking);
  document.getElementById('syncBtn').addEventListener('click', syncNow);
  document.querySelectorAll('.range-btn').forEach((b) => {
    b.addEventListener('click', () => setRange(b.dataset.range));
  });
}

// ---- Stats ----------------------------------------------------------------

function setRange(range) {
  if (range === currentRange) return;
  currentRange = range;
  document.querySelectorAll('.range-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.range === range);
  });
  loadStats();
}

function rangeDates() {
  const end = new Date();
  const start = new Date();
  if (currentRange === '7d') start.setDate(start.getDate() - 6);
  const fmt = (d) => d.toISOString().split('T')[0];
  return { start: fmt(start), end: fmt(end) };
}

async function loadStats() {
  if (!currentUserId) return;
  setStats('…', '…', '…', '…');
  try {
    const { start, end } = rangeDates();
    const res = await fetch(
      `${API_BASE_URL}/analytics/${encodeURIComponent(currentUserId)}?start_date=${start}&end_date=${end}`
    );
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const s = data.summary || {};
    setStats(
      s.totalVisits != null ? s.totalVisits : 0,
      s.totalTimeFormatted || '0s',
      s.uniqueDomains != null ? s.uniqueDomains : 0,
      formatDuration(s.averageTimePerVisit || 0)
    );
  } catch (err) {
    console.error('Failed to load stats:', err);
    setStats('–', '–', '–', '–');
  }
}

function setStats(visits, time, sites, avg) {
  document.getElementById('statVisits').textContent = visits;
  document.getElementById('statTime').textContent = time;
  document.getElementById('statSites').textContent = sites;
  document.getElementById('statAvg').textContent = avg;
}

function formatDuration(sec) {
  sec = Math.round(sec || 0);
  if (sec < 60) return sec + 's';
  const m = Math.floor(sec / 60), s = sec % 60;
  if (m < 60) return s ? `${m}m ${s}s` : `${m}m`;
  const h = Math.floor(m / 60), mm = m % 60;
  return mm ? `${h}h ${mm}m` : `${h}h`;
}

// ---- Tracking status ------------------------------------------------------

function toggleTracking() {
  chrome.runtime.sendMessage({ action: 'toggleTracking' }, (resp) => {
    updateStatusUI(resp && resp.isPaused);
  });
}

function updateStatusUI(isPaused) {
  const statusEl = document.getElementById('status');
  const statusText = document.getElementById('statusText');
  const pauseBtn = document.getElementById('pauseBtn');
  if (isPaused) {
    statusEl.classList.add('paused');
    statusText.textContent = 'Tracking Paused';
    pauseBtn.textContent = 'Resume';
  } else {
    statusEl.classList.remove('paused');
    statusText.textContent = 'Tracking Active';
    pauseBtn.textContent = 'Pause';
  }
}

// ---- Offline sync queue ---------------------------------------------------

function refreshPending() {
  chrome.runtime.sendMessage({ action: 'getPendingCount' }, (resp) => {
    const count = (resp && resp.count) || 0;
    const badge = document.getElementById('pendingBadge');
    const sub = document.getElementById('syncSub');
    if (count > 0) {
      badge.textContent = count;
      badge.style.display = 'inline-block';
      sub.textContent = `${count} event${count === 1 ? '' : 's'} queued offline`;
    } else {
      badge.style.display = 'none';
      sub.textContent = 'All events synced';
    }
  });
}

function syncNow() {
  const btn = document.getElementById('syncBtn');
  const label = document.getElementById('syncLabel');
  const prev = label.textContent;
  label.textContent = 'Syncing…';
  btn.disabled = true;
  chrome.runtime.sendMessage({ action: 'forceSyncNow' }, () => {
    // The background worker syncs on an alarm fired ~immediately; give it a beat,
    // then refresh the queue count and stats.
    setTimeout(() => {
      label.textContent = prev;
      btn.disabled = false;
      refreshPending();
      loadStats();
    }, 1500);
  });
}

// ---- User ID --------------------------------------------------------------

function copyUserId() {
  const input = document.getElementById('userId');
  input.select();
  document.execCommand('copy');
  const btn = document.getElementById('copyBtn');
  btn.textContent = 'Copied!';
  setTimeout(() => (btn.textContent = 'Copy'), 1500);
}

console.log('Magic Extension popup initialized');

import { STATS_KEEP_DAYS } from './config.js';

const COUNTERS = ['tabsOpened', 'tabsClosed', 'tabSwitches', 'tabsPeak', 'windowsPeak', 'idleSeconds', 'lockedSeconds', 'downloads', 'downloadBytes'];

function blankDay() {
  const day = { audible: {}, dirty: false, dirtyDomains: [] };
  for (const name of COUNTERS) day[name] = 0;
  return day;
}

export function createStats(chrome, writer) {
  let days = {};
  let changed = false;

  function day(date) {
    if (!days[date]) {
      days[date] = blankDay();
      prune(date);
    }
    return days[date];
  }

  // The day being written always stays: a clock set back must not prune it and fail the handler that counts on it.
  function prune(writing) {
    const keep = Object.keys(days).sort().slice(-STATS_KEEP_DAYS);
    for (const date of Object.keys(days)) {
      if (date !== writing && !keep.includes(date)) delete days[date];
    }
  }

  return {
    async load() {
      const stored = await chrome.storage.local.get(['stats']);
      days = stored.stats && typeof stored.stats === 'object' ? stored.stats : {};
    },

    add(date, name, amount = 1) {
      const d = day(date);
      d[name] += amount;
      d.dirty = true;
      changed = true;
    },

    peak(date, name, value) {
      const d = day(date);
      if (value > d[name]) {
        d[name] = value;
        d.dirty = true;
        changed = true;
      }
    },

    addAudible(date, domain, seconds) {
      const d = day(date);
      d.audible[domain] = (d.audible[domain] || 0) + seconds;
      if (!d.dirtyDomains.includes(domain)) d.dirtyDomains.push(domain);
      changed = true;
    },

    clear() {
      days = {};
      changed = true;
    },

    removeDomains(shouldRemove) {
      for (const d of Object.values(days)) {
        for (const domain of Object.keys(d.audible)) {
          if (shouldRemove(domain)) delete d.audible[domain];
        }
        d.dirtyDomains = d.dirtyDomains.filter((domain) => !shouldRemove(domain));
      }
      changed = true;
    },

    // Absolute totals of each changed day, so a replay on the server cannot double count.
    takeSnapshots(nowMs) {
      const rows = [];
      const timestamp = new Date(nowMs).toISOString();
      for (const [date, d] of Object.entries(days)) {
        if (d.dirty) {
          const data = { date };
          for (const name of COUNTERS) data[name] = Math.round(d[name]);
          rows.push({ type: 'dailyStats', key: `dailyStats:${date}`, timestamp, data });
          d.dirty = false;
          changed = true;
        }
        for (const domain of d.dirtyDomains) {
          rows.push({
            type: 'domainDay',
            key: `domainDay:${date}:${domain}`,
            timestamp,
            data: { date, domain, audibleSeconds: Math.round(d.audible[domain] || 0) },
          });
          changed = true;
        }
        d.dirtyDomains = [];
      }
      return rows;
    },

    persist() {
      if (!changed) return;
      changed = false;
      writer.put('stats', days);
    },
  };
}

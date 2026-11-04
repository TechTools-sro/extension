import {
  API_BASE, BACKOFF_BASE_MS, BACKOFF_MAX_MS, BATCH_BYTES, BATCH_ROWS, MAX_BATCHES_PER_FLUSH,
  OUTBOX_MAX_AGE_MS, OUTBOX_MAX_ROWS, REQUEST_TIMEOUT_MS, SCHEMA_VERSION,
} from './config.js';
import { parseWebUrl, redactRow } from './sanitize.js';

const EVENT_TYPES = new Set(['pageVisit', 'timeSpent']);
const MAX_RETRY_AFTER_SECONDS = 3600;

function blankInfo() {
  return { failures: 0, nextAttemptAt: 0, lastAttemptAt: null, lastSuccessAt: null, lastResult: null };
}

export function isRetryableStatus(status) {
  return status === 408 || status === 429 || status >= 500;
}

function toCount(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

export async function readClientInfo(chrome, nav = globalThis.navigator) {
  const client = { kind: 'chrome', version: chrome.runtime.getManifest().version, app: 'Chrome', appVersion: null, os: null, arch: null, timeZone: null, remote: null };
  try {
    const platform = await chrome.runtime.getPlatformInfo();
    client.os = platform.os ?? null;
    client.arch = platform.arch ?? null;
  } catch {
    // The envelope stays valid without a platform.
  }
  const brands = nav?.userAgentData?.brands ?? [];
  const brand = brands.find((b) => !/not.?a.?brand|chromium/i.test(b.brand)) ?? brands.find((b) => /chromium/i.test(b.brand));
  if (brand) {
    client.app = brand.brand.replace(/^Google /, '');
    client.appVersion = String(brand.version);
  }
  try {
    client.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? null;
  } catch {
    client.timeZone = null;
  }
  return client;
}

// A 1.x queue carries full URLs, so each row is rebuilt through the same gate as a new one.
export function migrateLegacyQueue(pendingSync, settings, makeId) {
  if (!Array.isArray(pendingSync)) return [];
  const rows = [];
  for (const item of pendingSync) {
    const data = item?.data;
    if (!data || !parseWebUrl(data.url)) continue;
    let row = null;
    const timestamp = typeof item.timestamp === 'string' ? item.timestamp : data.timestamp;
    if (item.endpoint === '/visit') {
      row = { type: 'pageVisit', timestamp, data: { url: data.url, domain: data.domain, title: data.title, referrer: '', navKind: 'full', redirect: false } };
    } else if (item.endpoint === '/time') {
      row = { type: 'timeSpent', timestamp, data: { url: data.url, domain: data.domain, title: data.title, duration: toCount(data.duration) } };
    }
    if (!row) continue;
    const clean = redactRow(row, settings);
    if (clean) rows.push({ ...clean, id: makeId(), eventId: makeId(), queuedAt: Date.parse(timestamp) || null });
  }
  return rows;
}

export function createOutbox({ chrome, writer, fetchImpl, now, timers, locked, prefs, stats, clientInfo, makeId, onRevoked }) {
  let rows = [];
  let info = blankInfo();
  let dirty = false;
  let inFlight = null;

  function evict(nowMs) {
    const floor = nowMs - OUTBOX_MAX_AGE_MS;
    const before = rows.length;
    // Every earlier row past the limit at once is a clock jump or a month away, not a jammed queue: those rows get a new term.
    const earlier = rows.filter((row) => row.queuedAt && row.queuedAt < nowMs);
    if (earlier.length > 0 && earlier.every((row) => row.queuedAt < floor)) earlier.forEach((row) => { row.queuedAt = nowMs; });
    rows = rows.filter((row) => !row.queuedAt || row.queuedAt >= floor);
    if (rows.length > OUTBOX_MAX_ROWS) rows = rows.slice(rows.length - OUTBOX_MAX_ROWS);
    if (rows.length !== before) dirty = true;
  }

  function append(input) {
    const clean = redactRow(input, prefs.settings);
    if (!clean) return null;
    const stamped = { ...clean, id: makeId(), queuedAt: now(), owner: prefs.userId };
    if (EVENT_TYPES.has(stamped.type)) stamped.eventId = stamped.eventId ?? makeId();
    if (stamped.key) {
      const index = rows.findIndex((row) => row.key === stamped.key && ownerOf(row) === stamped.owner);
      if (index >= 0) rows.splice(index, 1);
    }
    rows.push(stamped);
    evict(stamped.queuedAt);
    dirty = true;
    return stamped;
  }

  // A row goes out under the id it was recorded for. A row from before stamps counts as the current id's.
  function ownerOf(row) {
    return row.owner ?? prefs.userId;
  }

  function wireRow(row) {
    const wire = { type: row.type, timestamp: row.timestamp, data: row.data };
    if (row.eventId) wire.eventId = row.eventId;
    return wire;
  }

  function prepareBatch() {
    for (const snapshot of stats.takeSnapshots(now())) append(snapshot);
    const batch = [];
    let bytes = 0;
    const keep = [];
    for (const row of rows) {
      const clean = redactRow(row, prefs.settings);
      if (!clean) {
        dirty = true;
        continue;
      }
      keep.push(clean);
      if (batch.length >= BATCH_ROWS || (batch.length > 0 && ownerOf(clean) !== ownerOf(batch[0]))) continue;
      const size = JSON.stringify(wireRow(clean)).length;
      if (batch.length > 0 && bytes + size > BATCH_BYTES) continue;
      batch.push(clean);
      bytes += size;
    }
    rows = keep;
    return batch;
  }

  async function post(path, body) {
    const controller = new AbortController();
    const timer = timers.set(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await fetchImpl(`${API_BASE}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      });
    } finally {
      timers.clear(timer);
    }
  }

  async function send(batch) {
    let response;
    try {
      const client = await clientInfo();
      response = await post('/sync', { schemaVersion: SCHEMA_VERSION, userId: ownerOf(batch[0]), client, analytics: batch.map(wireRow) });
    } catch {
      return { kind: 'retry', error: 'network' };
    }
    const { status } = response;
    if (isRetryableStatus(status)) {
      return { kind: 'retry', error: `http_${status}`, status, retryAfter: toCount(response.headers?.get?.('retry-after')) };
    }
    if (status >= 400) {
      let code = null;
      try {
        code = (await response.json())?.code ?? null;
      } catch {
        code = null;
      }
      return { kind: 'drop', error: `http_${status}`, status, code };
    }
    let data;
    try {
      data = await response.json();
    } catch {
      return { kind: 'retry', error: 'bad_response', status };
    }
    if (data?.success !== true) return { kind: 'retry', error: 'bad_response', status };
    if (data.revoked === true) return { kind: 'revoked', error: 'revoked', status };
    return { kind: 'ack', status, data };
  }

  function settle(batch, outcome, total, nowMs) {
    info.lastAttemptAt = nowMs;
    dirty = true;
    if (outcome.kind === 'retry') {
      info.failures += 1;
      const backoff = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (info.failures - 1));
      info.nextAttemptAt = nowMs + Math.max(backoff, Math.min(outcome.retryAfter || 0, MAX_RETRY_AFTER_SECONDS) * 1000);
      total.ok = false;
      total.error = outcome.error;
      total.status = outcome.status ?? null;
      return false;
    }
    if (outcome.kind === 'drop') {
      remove(batch);
      info.failures = 0;
      info.nextAttemptAt = 0;
      total.ok = false;
      total.error = outcome.error;
      total.status = outcome.status;
      total.code = outcome.code;
      total.dropped += batch.length;
      return false;
    }
    if (outcome.kind === 'revoked') {
      const owner = ownerOf(batch[0]);
      rows = rows.filter((row) => ownerOf(row) !== owner);
      // An answer about an id this browser has already left says nothing about the id it uses now.
      if (owner !== prefs.userId) return true;
      total.ok = false;
      total.error = 'revoked';
      onRevoked();
      return false;
    }
    const { data } = outcome;
    const received = toCount(data.received);
    const duplicates = toCount(data.duplicates);
    const rejected = Array.isArray(data.rejected) ? data.rejected.length : 0;
    const answered = data.truncated === true ? Math.min(batch.length, received + duplicates + rejected) : batch.length;
    if (answered === 0) {
      return settle(batch, { kind: 'retry', error: 'bad_response', status: outcome.status }, total, nowMs);
    }
    remove(batch.slice(0, answered));
    info.failures = 0;
    info.nextAttemptAt = 0;
    info.lastSuccessAt = nowMs;
    total.sent += answered;
    total.received += received;
    total.duplicates += duplicates;
    total.rejected += rejected;
    if (rejected > 0 && data.rejected.some((row) => row?.reason === 'invalid_user_id')) total.code = 'invalid_user_id';
    return answered === batch.length;
  }

  function remove(batch) {
    const ids = new Set(batch.map((row) => row.id));
    rows = rows.filter((row) => !ids.has(row.id));
    dirty = true;
  }

  // Further ahead than any backoff or Retry-After can ask is a clock that was wrong when it was set.
  function backingOff() {
    const wait = info.nextAttemptAt - now();
    return wait > 0 && wait <= Math.max(BACKOFF_MAX_MS, MAX_RETRY_AFTER_SECONDS * 1000);
  }

  async function drain(force) {
    const total = { ok: true, sent: 0, received: 0, duplicates: 0, rejected: 0, dropped: 0, error: null, status: null, code: null, skipped: false };
    if (!prefs.consented || !prefs.userId) {
      return { ...total, ok: false, error: 'no_consent', pending: rows.length };
    }
    if (prefs.revoked) return { ...total, ok: false, error: 'revoked', pending: 0 };
    if (!force && (prefs.paused || backingOff())) {
      return { ...total, skipped: true, pending: rows.length };
    }
    let attempted = false;
    for (let round = 0; round < MAX_BATCHES_PER_FLUSH; round += 1) {
      const batch = await locked(() => prepareBatch());
      if (batch.length === 0) break;
      attempted = true;
      const outcome = await send(batch);
      const carryOn = await locked((t) => settle(batch, outcome, total, t));
      if (!carryOn) break;
    }
    const pending = rows.length;
    if (attempted || force) {
      await locked((t) => {
        info.lastResult = { at: t, ok: total.ok, sent: total.sent, duplicates: total.duplicates, rejected: total.rejected, dropped: total.dropped, error: total.error, code: total.code, pending };
        dirty = true;
      });
    }
    return { ...total, pending };
  }

  return {
    append,

    async load() {
      const stored = await chrome.storage.local.get(['outbox', 'syncInfo']);
      rows = Array.isArray(stored.outbox) ? stored.outbox : [];
      info = { ...blankInfo(), ...(stored.syncInfo ?? {}) };
    },

    // Before the id changes: what is queued, today's totals included, stays with the id it was recorded for.
    sealOwner() {
      for (const snapshot of stats.takeSnapshots(now())) append(snapshot);
      for (const row of rows) row.owner = ownerOf(row);
      dirty = true;
    },

    adopt(migrated) {
      if (migrated.length === 0) return;
      rows = [...migrated, ...rows];
      evict(now());
      dirty = true;
    },

    // A privacy setting also reaches rows that are queued but not sent yet.
    applyPrivacy() {
      const next = [];
      for (const row of rows) {
        const clean = redactRow(row, prefs.settings);
        if (clean) next.push(clean);
      }
      rows = next;
      dirty = true;
    },

    size() {
      return rows.length;
    },

    rows() {
      return rows;
    },

    info() {
      return info;
    },

    persist() {
      if (!dirty) return;
      dirty = false;
      writer.put('outbox', rows);
      writer.put('syncInfo', info);
    },

    flush({ force = false } = {}) {
      if (!inFlight) {
        inFlight = drain(force).finally(() => {
          inFlight = null;
        });
      }
      return inFlight;
    },

    post,
  };
}

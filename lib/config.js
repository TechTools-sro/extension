export const API_BASE = 'https://techtools.cz/magic-extension-api';
export const TECHTOOLS_ORIGIN = 'https://techtools.cz';
export const DASHBOARD_URL = 'https://techtools.cz/tools/magic-extension/app/';
export const LANDING_URL = 'https://techtools.cz/tools/magic-extension/';
export const PAIRING_PATH = '/tools/magic-extension/app';
export const PAIRING_DOCS_KEPT = 20;
export const MAIL_PATH = '/tools/mail/';
export const CLOUD_HELPER_PATH = '/tools/magic-extension/session.html';
export const CATALOG_URL = 'https://techtools.cz/tool-stats-api/catalog';
export const CATALOG_KEY = 'toolCatalog';
export const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;

export const TRACKING_PERMISSIONS = Object.freeze(['tabs', 'idle', 'webNavigation']);
export const ALARM_MAIL = 'tt-mail';
export const MAIL_MINUTES = 5;
export const MAIL_WATCH_KEY = 'mailWatch';

export const SCHEMA_VERSION = 2;
export const WINDOW_NONE = -1;

export const ALARM_HEARTBEAT = 'mx-heartbeat';
export const ALARM_FLUSH = 'mx-flush';
export const LEGACY_ALARMS = ['syncPending'];
export const HEARTBEAT_MINUTES = 1;
export const FLUSH_MINUTES = 5;

export const IDLE_SECONDS = 120;
export const MAX_GAP_MS = 2 * 60 * 1000;
export const ROLL_MS = 10 * 60 * 1000;
export const SOFT_NAV_DEBOUNCE_MS = 2000;
export const SOFT_NAV_MAX_WAIT_MS = 10000;
export const FULL_NAV_SETTLE_MS = 5000;
export const SEED_SETTLE_MS = 1500;
export const SAME_URL_DEDUPE_MS = 5000;

export const BATCH_ROWS = 200;
export const BATCH_BYTES = 256 * 1024;
export const MAX_BATCHES_PER_FLUSH = 10;
export const EARLY_FLUSH_ROWS = 100;
export const OUTBOX_MAX_ROWS = 2000;
export const OUTBOX_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const REQUEST_TIMEOUT_MS = 15000;
export const BACKOFF_BASE_MS = 60 * 1000;
export const BACKOFF_MAX_MS = 30 * 60 * 1000;
export const STATS_KEEP_DAYS = 8;
export const MAX_EXCLUDED_DOMAINS = 500;
export const MAX_TITLE_CHARS = 512;
export const MAX_URL_CHARS = 2048;

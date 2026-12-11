export const SHARE_MIN_BYTES = 1;
export const SHARE_MAX_BYTES = 250 * 1024 ** 2;
export const TIERS = ['fast', 'slow'];

const KINDS = {
  pdf: ['pdf'],
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'heic', 'heif', 'bmp', 'tif', 'tiff', 'svg', 'ico'],
  video: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v', 'wmv', 'mpg', 'mpeg', '3gp'],
  audio: ['mp3', 'wav', 'flac', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'wma'],
  archive: ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'iso', 'dmg'],
  sheet: ['xls', 'xlsx', 'xlsm', 'ods', 'csv', 'tsv', 'numbers'],
  slides: ['ppt', 'pptx', 'odp', 'key'],
  doc: ['doc', 'docx', 'odt', 'rtf', 'txt', 'md', 'pages', 'epub', 'eml', 'msg'],
  code: ['js', 'mjs', 'ts', 'json', 'html', 'htm', 'css', 'xml', 'yml', 'yaml', 'toml', 'ini', 'py', 'rb', 'sh', 'sql',
    'c', 'h', 'cpp', 'java', 'rs', 'go', 'php', 'sqlite', 'sqlite3', 'db'],
};
const BY_EXTENSION = new Map(Object.entries(KINDS).flatMap(([kind, list]) => list.map(ext => [ext, kind])));

export function splitName(name) {
  const dot = name.lastIndexOf('.');
  if (dot < 1 || dot === name.length - 1 || name.length - dot > 9 || /\s/.test(name.slice(dot))) return { stem: name, ext: '' };
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

export function fileKind(name) {
  const { ext } = splitName(name);
  return BY_EXTENSION.get(ext.slice(1).toLowerCase()) || 'file';
}

export function formatSize(bytes, locale) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let value = Math.max(0, Number(bytes) || 0), unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value) + '\u00a0' + units[unit];
}

export function formatDate(value, locale, now = new Date()) {
  const date = new Date(typeof value === 'string' ? Date.parse(value) : NaN);
  if (!Number.isFinite(date.getTime())) return '';
  const sameYear = date.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(locale, sameYear ? { day: 'numeric', month: 'short' }
    : { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}

export function uploadShare(file) {
  if (!Number.isSafeInteger(file.uploaded) || !(file.size > 0)) return null;
  return Math.min(Math.max(file.uploaded / file.size, 0), 0.99);
}

export function shareable(file) {
  return file.complete === true && file.size >= SHARE_MIN_BYTES && file.size <= SHARE_MAX_BYTES;
}

const positive = value => Number.isSafeInteger(value) && value > 0;
const text = (value, max) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : '');

// Only the display name and the id leave the account answer: no e-mail, no flags.
export function shapeAccount(data) {
  if (!data || !positive(data.id) || typeof data.username !== 'string') return null;
  return { id: data.id, name: text(data.display_name, 80) || text(data.display, 80) || text(data.username, 80) };
}

export function shapeFiles(data) {
  if (!data || !Array.isArray(data.files)) return null;
  const files = data.files.filter(file => file && positive(file.id) && typeof file.name === 'string' && file.name)
    .slice(0, 200)
    .map(({ id, name, size_bytes, uploaded_bytes, complete, created_at }) => ({
      id, name: name.slice(0, 255), size: Number.isSafeInteger(size_bytes) && size_bytes >= 0 ? size_bytes : 0,
      uploaded: Number.isSafeInteger(uploaded_bytes) && uploaded_bytes >= 0 ? uploaded_bytes : null,
      complete: complete === true, created: typeof created_at === 'string' ? created_at : '',
    }));
  const folders = (Array.isArray(data.folders) ? data.folders : []).filter(f => f && positive(f.id) && typeof f.name === 'string' && f.name)
    .slice(0, 500).map(({ id, name }) => ({ id, name: name.slice(0, 255) }));
  const path = (Array.isArray(data.path) ? data.path : []).filter(f => f && positive(f.id) && typeof f.name === 'string')
    .slice(0, 32).map(({ id, name }) => ({ id, name: name.slice(0, 255) }));
  const storages = {};
  for (const tier of TIERS) {
    const entry = data.storages?.[tier];
    if (!entry) continue;
    const bytes = value => (Number.isSafeInteger(value) && value >= 0 ? value : 0);
    storages[tier] = { used: bytes(entry.used_bytes) + bytes(entry.reserved_bytes), quota: bytes(entry.quota_bytes), available: entry.available !== false };
  }
  return {
    files, next: positive(data.next_before) ? data.next_before : null, available: data.storage_available !== false,
    folders, path, storages, tier: TIERS.includes(data.tier) ? data.tier : null,
    otherTierFiles: Number.isSafeInteger(data.other_tier_files) && data.other_tier_files > 0 ? data.other_tier_files : 0,
  };
}

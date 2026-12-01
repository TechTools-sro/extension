export const SHARE_MIN_BYTES = 1;
export const SHARE_MAX_BYTES = 250 * 1024 ** 2;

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

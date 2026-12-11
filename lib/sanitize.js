import { MAX_TITLE_CHARS, MAX_URL_CHARS } from './config.js';

const PRIVATE_SUFFIXES = ['.localhost', '.local', '.localdomain', '.internal', '.intranet', '.lan', '.home', '.corp', '.home.arpa'];
const HOST_PATTERN = /^(\[[0-9a-f:.]+\]|[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*)$/;

export function parseWebUrl(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const domain = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!domain) return null;
  return { origin: parsed.origin, url: `${parsed.origin}${maskPath(parsed.pathname)}`.slice(0, MAX_URL_CHARS), domain };
}

// Path parts that look like secrets or personal ids (document keys, reset tokens, meeting numbers, UUIDs, long hex)
// are replaced before a row is stored, so a shared link never leaves the device inside an Activity row.
export function maskPath(pathname) {
  return pathname.split('/').map((part) => {
    let text = part;
    try { text = decodeURIComponent(part); } catch { text = part; }
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)) return ':id';
    if (/^[0-9a-f]{12,}$/i.test(text) && /\d/.test(text)) return ':id';
    if (/^\d{7,}$/.test(text)) return ':n';
    // Readable slugs stay: words and short numbers joined by - or _ (my-post-2024, Hello-World-2026).
    const words = text.split(/[-_]/);
    if (words.length > 1 && words.every(word => /^[A-Za-z]+$/.test(word) || /^\d{1,6}$/.test(word))) return part;
    if (text.length >= 16 && /^[A-Za-z0-9_=+.-]+$/.test(text) && /\d/.test(text) && /[A-Za-z]/.test(text)) return ':token';
    if (text.length >= 24 && /^[A-Za-z0-9_-]+$/.test(text) && /[A-Z]/.test(text) && /[a-z]/.test(text)) return ':token';
    return part;
  }).join('/');
}

function isPrivateIpv4(host) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const a = Number(match[1]);
  const b = Number(match[2]);
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168);
}

function isPrivateIpv6(host) {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === '::' || h === '::1' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h)) return true;
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
  if (!mapped) return false;
  const hi = parseInt(mapped[1], 16);
  const lo = parseInt(mapped[2], 16);
  return isPrivateIpv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
}

export function isPrivateHost(host) {
  const h = String(host || '').toLowerCase();
  if (!h) return true;
  if (h.startsWith('[')) return isPrivateIpv6(h);
  if (isPrivateIpv4(h)) return true;
  if (!h.includes('.')) return true;
  return PRIVATE_SUFFIXES.some((suffix) => h.endsWith(suffix));
}

export function normalizeDomainInput(input) {
  if (typeof input !== 'string') return null;
  let text = input.trim().toLowerCase().replace(/^\*\./, '');
  if (!text) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(text)) text = `https://${text}`;
  let host;
  try {
    host = new URL(text).hostname;
  } catch {
    return null;
  }
  host = host.replace(/\.$/, '').replace(/^www\./, '');
  if (!host || host.length > 253 || !HOST_PATTERN.test(host)) return null;
  return host;
}

export function siteKey(domain) {
  return String(domain || '').toLowerCase().replace(/^www\./, '');
}

export function isExcluded(domain, excludedDomains) {
  const d = String(domain || '').toLowerCase();
  return (excludedDomains || []).some((entry) => d === entry || d.endsWith(`.${entry}`));
}

export function classifyUrl(raw, settings) {
  const parsed = parseWebUrl(raw);
  if (!parsed) return { status: 'unsupported' };
  if (settings.skipPrivateHosts && isPrivateHost(parsed.domain)) return { status: 'private', domain: parsed.domain };
  if (isExcluded(parsed.domain, settings.excludedDomains)) return { status: 'excluded', domain: parsed.domain };
  return { status: 'ok', url: settings.domainOnly ? `${parsed.origin}/` : parsed.url, domain: parsed.domain };
}

export function cleanTitle(title, rawUrl = '') {
  if (typeof title !== 'string') return '';
  const text = Array.from(title, (ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? ' ' : ch)).join('').trim();
  if (!text) return '';
  // Chrome shows the address as the title until the page names itself, and that address holds the query.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return '';
  const raw = String(rawUrl);
  const bare = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  if (bare && (text === bare || text === bare.replace(/\/$/, ''))) return '';
  const parsed = parseWebUrl(raw);
  if (parsed && (namesOwnHost(text, parsed.domain) || holdsQueryOrFragment(text, raw))) return '';
  return text.slice(0, MAX_TITLE_CHARS);
}

// Chrome's address-as-title omits the scheme, keeps the port, shows IDN as Unicode and decodes %20. Parsing it covers all of those.
function namesOwnHost(text, domain) {
  let parsed;
  try {
    parsed = new URL(`http://${text}`);
  } catch {
    return false;
  }
  return !parsed.username && !parsed.password && siteKey(parsed.hostname.replace(/\.$/, '')) === siteKey(domain);
}

function holdsQueryOrFragment(text, raw) {
  const { search, hash } = new URL(raw);
  return (search.length > 1 && text.includes(search)) || (hash.length > 1 && text.includes(hash));
}

function cleanReferrer(referrer, ownDomain, settings) {
  const host = String(referrer || '').toLowerCase();
  if (!host || host === ownDomain) return '';
  if (settings.skipPrivateHosts && isPrivateHost(host)) return '';
  if (isExcluded(host, settings.excludedDomains)) return '';
  return host;
}

// The last gate before a row is stored or sent, so a row can never carry more than the settings allow.
export function redactRow(row, settings) {
  if (row.type === 'pageVisit' || row.type === 'timeSpent') {
    const verdict = classifyUrl(row.data?.url, settings);
    if (verdict.status !== 'ok') return null;
    const titles = settings.sendTitles && !settings.domainOnly;
    const data = { ...row.data, url: verdict.url, domain: verdict.domain, title: titles ? cleanTitle(row.data.title, row.data.url) : '' };
    if (row.type === 'pageVisit') data.referrer = cleanReferrer(row.data.referrer, verdict.domain, settings);
    return { ...row, data };
  }
  if (row.type === 'domainDay') {
    const domain = row.data?.domain;
    if (settings.skipPrivateHosts && isPrivateHost(domain)) return null;
    if (isExcluded(domain, settings.excludedDomains)) return null;
  }
  return row;
}

export function maskId(id) {
  const text = String(id || '');
  if (text.length <= 12) return text ? `${text.slice(0, 2)}...` : '';
  return `${text.slice(0, 5)}...${text.slice(-4)}`;
}

export function localDate(ms) {
  const d = new Date(ms);
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

export function localDateDaysBack(ms, days) {
  const d = new Date(ms);
  return localDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() - days).getTime());
}

export function nextLocalMidnight(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

const TRANSITIONS = {
  typed: 'typed',
  link: 'link',
  reload: 'reload',
  auto_bookmark: 'bookmark',
  form_submit: 'form',
  generated: 'generated',
  keyword: 'generated',
  keyword_generated: 'generated',
};

// Back and forward commit with the original type, so a page reached by typing would count as typed again.
export function mapTransition(type, qualifiers = []) {
  return (qualifiers || []).includes('forward_back') ? 'other' : TRANSITIONS[type] || 'other';
}

// A server redirect is the one commit of a real navigation and must count. A client redirect follows a page that counted already.
export function isClientRedirect(qualifiers) {
  return (qualifiers || []).includes('client_redirect');
}

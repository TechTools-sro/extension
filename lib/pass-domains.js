// Which part of a host name a site owns. A passkey or a login never spans a public suffix such as co.uk or github.io.
import { PUBLIC_SUFFIX_RULES } from './public-suffixes.js';

let rules = null;
function table() {
  if (!rules) {
    rules = { exact: new Set(), wild: new Set(), except: new Set() };
    for (const rule of PUBLIC_SUFFIX_RULES.split(' ')) {
      if (rule.startsWith('!')) rules.except.add(rule.slice(1));
      else if (rule.startsWith('*.')) rules.wild.add(rule.slice(2));
      else rules.exact.add(rule);
    }
  }
  return rules;
}

const IP = /^(\d+\.\d+\.\d+\.\d+|\[[0-9a-f:.]+\])$/i;

// The public suffix of a host, by the list's rules; an unknown top-level label is a suffix of its own ("*").
export function publicSuffix(host) {
  if (typeof host !== 'string' || !host || IP.test(host)) return null;
  const labels = host.toLowerCase().replace(/\.$/, '').split('.');
  const { exact, wild, except } = table();
  for (let i = 0; i < labels.length; i++) {
    const name = labels.slice(i).join('.');
    if (except.has(name)) return labels.slice(i + 1).join('.');
    if (exact.has(name)) return name;
    if (i > 0 && wild.has(name)) return labels.slice(i - 1).join('.');
  }
  return labels.at(-1);
}

export function isPublicSuffix(host) {
  const suffix = publicSuffix(host);
  return suffix !== null && suffix === host.toLowerCase().replace(/\.$/, '');
}

// The registrable domain (eTLD+1): example.co.uk for a.b.example.co.uk. Null for IPs and public suffixes.
export function registrableDomain(host) {
  const suffix = publicSuffix(host);
  if (!suffix) return null;
  const clean = host.toLowerCase().replace(/\.$/, '');
  if (clean === suffix) return null;
  const rest = clean.slice(0, -suffix.length - 1).split('.');
  return rest.at(-1) + '.' + suffix;
}

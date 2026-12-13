'use strict';

// Use identical URL parsing and limits in the settings editor and the store.
function normalizeDomainHost(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim().replace(/^https?:\/\//i, '');
  const authority = raw.split(/[/?#]/, 1)[0];
  const wildcard = authority.startsWith('*.');
  const address = wildcard ? authority.slice(2) : authority;
  if (!address || /[\s\\@%*]/.test(address) || address.endsWith(':')) return null;
  try {
    const host = new URL('http://' + address).hostname.replace(/\.$/, '');
    if (host.startsWith('[')) return wildcard ? null : host;
    if (host.length > 253 || host.split('.').some(label =>
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
    if (/^[\d.]+$/.test(host) && (wildcard || address.split(':')[0].replace(/\.$/, '') !== host)) return null;
    return wildcard ? '*.' + host : host;
  } catch {
    return null;
  }
}

function normalizeDomainRules(rules) {
  if (!Array.isArray(rules) || rules.length > 100) return null;
  const result = [];
  for (const rule of rules) {
    const host = normalizeDomainHost(rule?.host);
    if (!host) return null;
    const { maxConnections, speedLimitKBps, enabled } = rule;
    if (!Number.isInteger(maxConnections) || maxConnections < 1 || maxConnections > 16 ||
        !Number.isFinite(speedLimitKBps) || speedLimitKBps < 0 || speedLimitKBps > 8796093022207 ||
        typeof enabled !== 'boolean') return null;
    result.push({ host, maxConnections, speedLimitKBps, enabled });
  }
  return result;
}

function upsertDomainRule(draft, rule) {
  const index = draft.findIndex(row => normalizeDomainHost(row.host) === rule.host);
  if (index < 0) {
    if (draft.length >= 100) return -1;
    draft.push(rule);
    return draft.length - 1;
  }
  Object.assign(draft[index], rule);
  return index;
}

if (typeof module !== 'undefined') module.exports = { normalizeDomainRules, upsertDomainRule };

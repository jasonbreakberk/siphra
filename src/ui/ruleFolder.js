'use strict';

// Keep settings validation and download routing identical on every platform.
function sanitizeCustomRuleFolder(value) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}<>:"|?*]/u.test(value)) return null;
  const folder = value.trim().replace(/\\/g, '/');
  if (!folder || folder.length > 200) return null;
  for (const part of folder.split('/')) {
    if (!part || part !== part.trim() || part.endsWith('.') || part.startsWith('..')) return null;
    if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part)) return null;
  }
  return folder;
}

if (typeof module !== 'undefined') module.exports = { sanitizeCustomRuleFolder };

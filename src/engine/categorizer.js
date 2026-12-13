'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { execFile } = require('child_process');

const BIDI_CONTROL_RE = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g;

/**
 * Canonical IDM-compatible category definitions matching %USERPROFILE%\Downloads.
 */
const DEFAULT_CATEGORIES = [
  {
    id: 'video',
    name: 'Video',
    folder: 'Video',
    label: 'Video',
    icon: 'video',
    color: '#8B5CF6',
    enabled: true,
    extensions: [
      'mp4', 'mkv', 'webm', 'avi', 'mov', 'flv', 'wmv', 'm4v',
      'ts', 'mpeg', 'mpg', '3gp', 'ogv', 'vob', 'm3u8', 'mpd'
    ]
  },
  {
    id: 'compressed',
    name: 'Compressed',
    folder: 'Compressed',
    label: 'Sıkıştırılmış (Compressed)',
    icon: 'archive',
    color: '#F59E0B',
    enabled: true,
    extensions: [
      'zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'dmg',
      'img', 'cab', 'tgz', 'tar.gz', 'tar.bz2', 'tar.xz', 'tar.zst', 'zst', 'wim'
    ]
  },
  {
    id: 'programs',
    name: 'Programs',
    folder: 'Programs',
    label: 'Programlar (Programs)',
    icon: 'terminal',
    color: '#3B82F6',
    enabled: true,
    extensions: [
      'exe', 'msi', 'msix', 'appx', 'bat', 'cmd', 'ps1', 'com',
      'scr', 'apk', 'jar', 'appinstaller', 'vbs', 'deb', 'rpm'
    ]
  },
  {
    id: 'documents',
    name: 'Documents',
    folder: 'Documents',
    label: 'Belgeler (Documents)',
    icon: 'fileText',
    color: '#10B981',
    enabled: true,
    extensions: [
      'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt',
      'rtf', 'csv', 'epub', 'mobi', 'md', 'odt', 'ods', 'odp',
      'json', 'xml', 'srt', 'vtt', 'ass'
    ]
  },
  {
    id: 'music',
    name: 'Music',
    folder: 'Music',
    label: 'Müzik (Music)',
    icon: 'music',
    color: '#EC4899',
    enabled: true,
    extensions: [
      'mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'wma', 'opus',
      'alac', 'aiff', 'mid'
    ]
  },
  {
    id: 'images',
    name: 'Images',
    folder: 'Images',
    label: 'Görseller (Images)',
    icon: 'image',
    color: '#06B6D4',
    enabled: true,
    extensions: [
      'jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'ico',
      'avif', 'tiff', 'tif', 'heic', 'psd'
    ]
  },
  {
    id: 'other',
    name: 'Other',
    folder: 'Other',
    label: 'Diğer (Other)',
    icon: 'box',
    color: '#64748B',
    enabled: true,
    extensions: []
  }
];

const CATEGORY_MAP = {};
for (const cat of DEFAULT_CATEGORIES) {
  CATEGORY_MAP[cat.id] = cat;
  CATEGORY_MAP[cat.folder] = cat;
}

const COMPOUND_EXTENSIONS = [
  'tar.gz',
  'tar.bz2',
  'tar.xz',
  'tar.zst',
  'tar.lzma'
];

const DYNAMIC_SCRIPT_EXTENSIONS = new Set([
  'php', 'asp', 'aspx', 'jsp', 'cgi', 'do', 'ashx', 'pl', 'py', 'cfm'
]);

const GENERIC_URL_SEGMENTS = new Set([
  'download', 'get', 'fetch', 'stream', 'file', 'videoplayback',
  'index', 'watch', 'play', 'dl', 'attachment'
]);

const MIME_TO_EXT = {
  // Video
  'video/mp4': 'mp4',
  'video/x-m4v': 'm4v',
  'video/x-matroska': 'mkv',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-msvideo': 'avi',
  'video/avi': 'avi',
  'video/x-flv': 'flv',
  'video/x-ms-wmv': 'wmv',
  'video/mp2t': 'ts',
  'video/mpeg': 'mpeg',
  'video/3gpp': '3gp',
  'video/ogg': 'ogv',
  'video/x-mpegurl': 'm3u8',
  'application/vnd.apple.mpegurl': 'm3u8',
  'application/x-mpegurl': 'm3u8',
  'audio/mpegurl': 'm3u8',
  'audio/x-mpegurl': 'm3u8',
  'application/dash+xml': 'mpd',

  // Compressed
  'application/zip': 'zip',
  'application/x-zip': 'zip',
  'application/x-zip-compressed': 'zip',
  'application/vnd.rar': 'rar',
  'application/x-rar': 'rar',
  'application/x-rar-compressed': 'rar',
  'application/x-7z-compressed': '7z',
  'application/x-tar': 'tar',
  'application/gzip': 'gz',
  'application/x-gzip': 'gz',
  'application/x-bzip2': 'bz2',
  'application/x-xz': 'xz',
  'application/zstd': 'zst',
  'application/x-zstd': 'zst',
  'application/x-iso9660-image': 'iso',
  'application/x-apple-diskimage': 'dmg',
  'application/vnd.ms-cab-compressed': 'cab',

  // Programs
  'application/x-msdownload': 'exe',
  'application/x-msdos-program': 'exe',
  'application/x-executable': 'exe',
  'application/x-dosexec': 'exe',
  'application/vnd.microsoft.portable-executable': 'exe',
  'application/x-msi': 'msi',
  'application/vnd.microsoft.msi': 'msi',
  'application/vnd.android.package-archive': 'apk',
  'application/java-archive': 'jar',
  'application/x-debian-package': 'deb',
  'application/x-rpm': 'rpm',
  'application/msix': 'msix',
  'application/appx': 'appx',

  // Documents
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'text/markdown': 'md',
  'application/rtf': 'rtf',
  'text/rtf': 'rtf',
  'application/epub+zip': 'epub',
  'application/x-mobipocket-ebook': 'mobi',
  'application/vnd.oasis.opendocument.text': 'odt',
  'application/vnd.oasis.opendocument.spreadsheet': 'ods',
  'application/vnd.oasis.opendocument.presentation': 'odp',
  'application/json': 'json',
  'application/xml': 'xml',
  'text/xml': 'xml',
  'application/x-subrip': 'srt',
  'text/vtt': 'vtt',

  // Music
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mpeg3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/aac': 'aac',
  'audio/ogg': 'ogg',
  'application/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/opus': 'opus',
  'audio/x-ms-wma': 'wma',
  'audio/aiff': 'aiff',
  'audio/x-aiff': 'aiff',
  'audio/midi': 'mid',

  // Images
  'image/jpeg': 'jpg',
  'image/pjpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico',
  'image/avif': 'avif',
  'image/tiff': 'tiff',
  'image/heic': 'heic',
  'image/vnd.adobe.photoshop': 'psd'
};

const WINDOWS_RESERVED_NAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf) {
  if (typeof zlib.crc32 === 'function') {
    return zlib.crc32(buf) >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Returns true if path exists on disk (including dangling symlinks / reparse points).
 */
function pathExistsOrSymlinkSync(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return false;
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    return true;
  }
}

/**
 * Checks whether targetPath itself is a symbolic link or Windows junction/reparse point.
 */
function isReparseOrSymlinkSync(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return false;
  try {
    const st = fs.lstatSync(targetPath);
    return Boolean(st && st.isSymbolicLink());
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    throw err;
  }
}

/**
 * Verifies that neither targetPath nor any existing path component under rootDir is a symlink/reparse point.
 */
function assertSafeDirectoryNoSymlinkSync(targetPath, rootDir = null) {
  if (!targetPath || typeof targetPath !== 'string') return false;
  const resolvedTarget = path.resolve(targetPath);

  if (rootDir && typeof rootDir === 'string') {
    const resolvedRoot = path.resolve(rootDir);
    if (isReparseOrSymlinkSync(resolvedRoot)) {
      const err = new Error(`Symlink / reparse point hedef dizin engellendi: ${resolvedRoot}`);
      err.code = 'ERR_SYMLINK_TARGET';
      throw err;
    }
    const rel = path.relative(resolvedRoot, resolvedTarget);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      const parts = rel.split(path.sep).filter(Boolean);
      let cursor = resolvedRoot;
      for (const seg of parts) {
        cursor = path.join(cursor, seg);
        if (isReparseOrSymlinkSync(cursor)) {
          const err = new Error(`Symlink / reparse point alt dizin engellendi: ${cursor}`);
          err.code = 'ERR_SYMLINK_TARGET';
          throw err;
        }
      }
      return true;
    }
  }

  if (isReparseOrSymlinkSync(resolvedTarget)) {
    const err = new Error(`Symlink / reparse point hedef yol engellendi: ${resolvedTarget}`);
    err.code = 'ERR_SYMLINK_TARGET';
    throw err;
  }
  return true;
}

/**
 * Returns the user's default Windows Downloads folder (e.g. %USERPROFILE%\Downloads).
 */
function getDefaultDownloadsDir() {
  return path.join(os.homedir(), 'Downloads');
}

/**
 * Normalizes a category name or ID against the provided categories list.
 */
function normalizeCategory(categoryRef, categories = DEFAULT_CATEGORIES) {
  if (!categoryRef || typeof categoryRef !== 'string') return null;
  const needle = categoryRef.trim().toLowerCase();
  if (!needle || needle === 'auto') return null;

  const list = Array.isArray(categories) && categories.length ? categories : DEFAULT_CATEGORIES;
  for (const cat of list) {
    if (
      (cat.id && cat.id.toLowerCase() === needle) ||
      (cat.name && cat.name.toLowerCase() === needle) ||
      (cat.folder && cat.folder.toLowerCase() === needle)
    ) {
      return cat;
    }
  }
  return CATEGORY_MAP[needle] || null;
}

/**
 * Ensures all enabled category folders exist under baseDir and returns a map of { FolderName: fullPath }.
 */
function ensureCategoryDirs(baseDir = getDefaultDownloadsDir(), categories = DEFAULT_CATEGORIES) {
  const rootDir = path.resolve(baseDir || getDefaultDownloadsDir());
  assertSafeDirectoryNoSymlinkSync(rootDir);
  fs.mkdirSync(rootDir, { recursive: true });

  const list = Array.isArray(categories) && categories.length ? categories : DEFAULT_CATEGORIES;
  const result = {};

  for (const cat of list) {
    const folderName = cat.folder || cat.name;
    if (!folderName) continue;
    if (cat.enabled === false) {
      if (cat.id === 'other') {
        result[folderName] = rootDir;
      }
      continue;
    }
    const dirPath = path.join(rootDir, folderName);
    assertSafeDirectoryNoSymlinkSync(dirPath, rootDir);
    fs.mkdirSync(dirPath, { recursive: true });
    result[folderName] = dirPath;
  }

  return result;
}

/**
 * Safely splits a filename into { stem, ext } preserving compound extensions like .tar.gz.
 */
function splitFilenameAndExt(filename) {
  if (!filename || typeof filename !== 'string') {
    return { stem: '', ext: '' };
  }
  const lower = filename.toLowerCase();
  for (const compound of COMPOUND_EXTENSIONS) {
    const suffix = '.' + compound;
    if (lower.endsWith(suffix) && filename.length > suffix.length) {
      return {
        stem: filename.slice(0, filename.length - suffix.length),
        ext: compound
      };
    }
  }

  const lastDot = filename.lastIndexOf('.');
  if (lastDot > 0 && lastDot < filename.length - 1) {
    const rawExt = filename.slice(lastDot + 1).toLowerCase();
    // Only treat plausible extension tokens (<= 16 alphanumeric chars) as extensions
    if (/^[a-z0-9]{1,16}$/.test(rawExt)) {
      return {
        stem: filename.slice(0, lastDot),
        ext: rawExt
      };
    }
  }

  return { stem: filename, ext: '' };
}

/**
 * Decodes RFC 2047 encoded words if present in Content-Disposition headers.
 */
function decodeRfc2047(value) {
  if (!value || !value.includes('=?')) return value;
  return value.replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (full, charset, enc, text) => {
    try {
      const upperEnc = enc.toUpperCase();
      let buf;
      if (upperEnc === 'B') {
        buf = Buffer.from(text, 'base64');
      } else {
        const qp = text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_, hex) =>
          String.fromCharCode(parseInt(hex, 16))
        );
        buf = Buffer.from(qp, 'latin1');
      }
      const normCharset = charset.toLowerCase();
      if (normCharset.includes('utf-8') || normCharset.includes('utf8')) {
        return buf.toString('utf8');
      }
      if (normCharset.includes('iso-8859-1') || normCharset.includes('latin1')) {
        return buf.toString('latin1');
      }
      return buf.toString('utf8');
    } catch {
      return full;
    }
  });
}

/**
 * Repairs common Latin-1 mojibake of UTF-8 sequences in quoted header strings.
 */
function repairMojibake(str) {
  if (!str || typeof str !== 'string') return str;
  // Heuristic: only attempt if string contains characters in 0x80..0xFF and no >0xFF chars
  let hasHighLatin1 = false;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code > 0xff) return str; // already genuine Unicode (e.g., Turkish İ/ş/ğ)
    if (code >= 0x80) hasHighLatin1 = true;
  }
  if (!hasHighLatin1) return str;

  try {
    const decoded = Buffer.from(str, 'latin1').toString('utf8');
    if (!decoded.includes('\uFFFD') && decoded !== str) {
      return decoded;
    }
  } catch {
    // ignore
  }
  return str;
}

function safeDecodeURIComponent(str) {
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

function splitContentDispositionSegments(headerValue) {
  const segments = [];
  let current = '';
  let inQuotes = false;
  let escaped = false;

  for (let i = 0; i < headerValue.length; i++) {
    const ch = headerValue[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (inQuotes && ch === '\\') {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (ch === ';' && !inQuotes) {
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function unquoteHeaderValue(raw) {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\(.)/g, '$1');
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function decodeRfc5987ExtValue(extVal) {
  if (!extVal || typeof extVal !== 'string') return null;
  const trimmed = unquoteHeaderValue(extVal).trim();
  if (!trimmed) return null;

  const rfc5987 = trimmed.match(/^([A-Za-z0-9_+-]+)'([^']*)'(.*)$/);
  if (!rfc5987) return null;

  const charset = (rfc5987[1] || 'utf-8').trim().toLowerCase();
  const encodedPart = rfc5987[3] || '';
  if (!encodedPart) return null;

  if (charset === 'iso-8859-1' || charset === 'latin1' || charset === 'iso8859-1') {
    if (!/^(?:%[0-9A-Fa-f]{2}|[^%])*$/.test(encodedPart)) return null;
    return encodedPart.replace(/%([0-9A-Fa-f]{2})/g, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16))
    );
  }
  if (charset === 'utf-8' || charset === 'utf8' || charset === 'us-ascii' || charset === 'ascii') {
    try {
      return decodeURIComponent(encodedPart);
    } catch {
      return null;
    }
  }
  try {
    return decodeURIComponent(encodedPart);
  } catch {
    return null;
  }
}

/**
 * Parses Content-Disposition header (RFC 6266 & RFC 5987 filename*=UTF-8'') with escaped-quote
 * awareness, path-traversal protection, and Bidi control stripping.
 */
function parseContentDisposition(headerValue) {
  if (!headerValue || typeof headerValue !== 'string') return null;

  const segments = splitContentDispositionSegments(headerValue);
  let extCandidate = null;
  let plainCandidate = null;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const eqIdx = seg.indexOf('=');
    if (eqIdx === -1) {
      // Disposition type token (e.g. "attachment") - skip
      continue;
    }
    const key = seg.slice(0, eqIdx).trim().toLowerCase();
    const rawVal = seg.slice(eqIdx + 1).trim();
    if (!rawVal) continue;

    if (key === 'filename*') {
      const decoded = decodeRfc5987ExtValue(rawVal);
      if (decoded && !extCandidate) {
        extCandidate = decoded;
      }
    } else if (key === 'filename' && !plainCandidate) {
      let val = unquoteHeaderValue(rawVal);
      val = decodeRfc2047(val);
      val = repairMojibake(val);
      if (val) plainCandidate = val;
    }
  }

  const normalizeCandidate = (candidate) => {
    if (!candidate || typeof candidate !== 'string') return null;
    const cleaned = candidate.replace(BIDI_CONTROL_RE, '').replace(/[\x00-\x1f\x7f]/g, '');
    const normalized = cleaned.replace(/\\/g, '/').trim();
    const base = path.posix.basename(normalized).trim();
    if (!base || base === '.' || base === '..') return null;
    return base;
  };

  return normalizeCandidate(extCandidate) || normalizeCandidate(plainCandidate);
}

/**
 * Infers a lowercase file extension (without leading dot) from a Content-Type header.
 */
function inferExtensionFromMime(contentType) {
  if (!contentType || typeof contentType !== 'string') return null;
  const mime = contentType.split(';')[0].trim().toLowerCase();
  if (!mime) return null;
  return MIME_TO_EXT[mime] || null;
}

/**
 * Sanitizes a filename for Windows NTFS while stripping Bidi overrides and preserving Unicode characters.
 */
function sanitizeFilename(rawName, maxLength = 200) {
  let name = typeof rawName === 'string' ? rawName : '';

  // Remove Unicode bidirectional control characters (e.g. RLO/LRO/PDI spoofing) and ASCII control characters
  name = name.replace(BIDI_CONTROL_RE, '');
  name = name.replace(/[\x00-\x1f\x7f]/g, '');

  // Replace ':' with ' - ' for clean readable video/media titles
  name = name.replace(/\s*:\s*/g, ' - ');

  // Replace remaining Windows illegal characters (< > " / \ | ? *) with _
  name = name.replace(/[<>"/\\|?*]/g, '_');

  // Collapse whitespace & trim
  name = name.replace(/\s+/g, ' ').trim();

  // Strip trailing dots and spaces (Windows silently drops them)
  name = name.replace(/[. ]+$/, '');

  // Strip leading dots if name became just dots, or keep dotfiles? Better strip leading spaces/dots if empty stem
  name = name.replace(/^\.+/, m => (m.length === name.length ? '' : m));

  if (!name) {
    name = `download_${Date.now()}`;
  }

  let { stem, ext } = splitFilenameAndExt(name);

  if (!stem && ext) {
    stem = `download_${Date.now()}`;
  } else if (!stem) {
    stem = `download_${Date.now()}`;
  }

  // Guard Windows reserved device names (CON, PRN, AUX, NUL, COM1-9, LPT1-9)
  const firstSegment = stem.split('.')[0];
  if (WINDOWS_RESERVED_NAMES.test(firstSegment)) {
    stem = '_' + stem;
  }

  // Reconstruct and enforce code-point aware maxLength while preserving extension
  const limit = Math.max(16, Number.isFinite(maxLength) ? maxLength : 200);
  const extSuffix = ext ? '.' + ext : '';
  const maxStemLen = Math.max(8, limit - extSuffix.length);

  const stemPoints = Array.from(stem);
  if (stemPoints.length > maxStemLen) {
    stem = stemPoints.slice(0, maxStemLen).join('').replace(/[. ]+$/, '');
    if (!stem) stem = 'file';
  }

  const finalName = (stem + extSuffix).replace(/[. ]+$/, '');
  return finalName || `download_${Date.now()}`;
}

function globToRegExp(pattern) {
  const escaped = String(pattern || '')
    .trim()
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp('^' + escaped + '$', 'i');
}

function matchDomainPattern(domainPattern, rawUrl) {
  if (!domainPattern || typeof domainPattern !== 'string') return true;
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  let hostname = '';
  let fullUrlLower = rawUrl.toLowerCase();
  try {
    hostname = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (!hostname) return false;

  const patterns = domainPattern.split(/[,\s;]+/).map((p) => p.trim().toLowerCase()).filter(Boolean);
  if (patterns.length === 0) return true;

  for (const pat of patterns) {
    if (pat.includes('/')) {
      if (globToRegExp(pat.includes('://') ? pat : `*://${pat}*`).test(fullUrlLower)) {
        return true;
      }
      continue;
    }
    if (pat.startsWith('*.')) {
      const bare = pat.slice(2);
      if (hostname === bare || hostname.endsWith('.' + bare)) return true;
      continue;
    }
    if (pat.includes('*') || pat.includes('?')) {
      if (globToRegExp(pat).test(hostname)) return true;
      continue;
    }
    if (hostname === pat || hostname.endsWith('.' + pat)) {
      return true;
    }
  }
  return false;
}

function matchExtensionPattern(extensionPattern, effectiveExt) {
  if (!extensionPattern || (Array.isArray(extensionPattern) && extensionPattern.length === 0)) return true;
  const list = Array.isArray(extensionPattern)
    ? extensionPattern
    : String(extensionPattern).split(/[,\s;]+/);
  const cleaned = list
    .map((x) => String(x || '').trim().toLowerCase().replace(/^\*\./, '').replace(/^\.+/, ''))
    .filter(Boolean);
  if (cleaned.length === 0) return true;
  if (!effectiveExt) return false;
  const lowerExt = effectiveExt.toLowerCase();
  return cleaned.some((pat) => (pat.includes('*') || pat.includes('?') ? globToRegExp(pat).test(lowerExt) : pat === lowerExt));
}

/**
 * Evaluates user-defined customCategoryRules (domain/host pattern + extension pattern -> target category/folder + tag).
 */
function matchCustomCategoryRule(customCategoryRules, context = {}) {
  if (!Array.isArray(customCategoryRules) || customCategoryRules.length === 0) return null;
  const { url = '', filename = '', mimeType = '', categories = DEFAULT_CATEGORIES } = context;

  let { ext: fileExt } = splitFilenameAndExt(filename || '');
  if (!fileExt || DYNAMIC_SCRIPT_EXTENSIONS.has(fileExt)) {
    const mimeExt = inferExtensionFromMime(mimeType);
    if (mimeExt) fileExt = mimeExt;
  }
  if (!fileExt && url) {
    try {
      const seg = path.posix.basename(new URL(url).pathname || '');
      fileExt = splitFilenameAndExt(seg).ext || '';
    } catch {
      // ignore
    }
  }

  for (const rule of customCategoryRules) {
    if (!rule || rule.enabled === false) continue;
    const domainPat = rule.domainPattern || rule.hostPattern || rule.domain || rule.host || rule.pattern || '';
    const extPat = rule.extensionPattern || rule.extensions || rule.extPattern || rule.ext || '';
    const targetCatRef = rule.category || rule.categoryId || rule.folder || rule.targetFolder || rule.targetCategory || '';

    if (!domainPat && (!extPat || (Array.isArray(extPat) && extPat.length === 0))) continue;
    if (!targetCatRef) continue;

    if (domainPat && !matchDomainPattern(domainPat, url)) continue;
    if (extPat && !matchExtensionPattern(extPat, fileExt)) continue;

    const existingCat = normalizeCategory(String(targetCatRef), categories);
    const cleanFolder = sanitizeFilename(String(rule.folder || rule.targetFolder || existingCat?.folder || targetCatRef).replace(/[\\/]+/g, '_').trim(), 64);
    const folder = cleanFolder && cleanFolder !== '.' && cleanFolder !== '..' ? cleanFolder : (existingCat?.folder || 'Other');
    const id = existingCat ? existingCat.id : folder.toLowerCase().replace(/[^a-z0-9_-]+/g, '_');

    return {
      id,
      name: existingCat?.name || folder,
      folder,
      label: rule.label || existingCat?.label || folder,
      icon: existingCat?.icon || 'box',
      color: existingCat?.color || '#64748B',
      enabled: existingCat ? existingCat.enabled !== false : true,
      tag: typeof rule.tag === 'string' ? rule.tag.trim() : '',
      matchedRuleId: rule.id || null,
      isCustomRule: true
    };
  }
  return null;
}

/**
 * Detects the canonical Siphra category metadata for a filename/MIME/override (evaluating custom rules first).
 */
function detectCategory(
  filename,
  mimeType = '',
  overrideCategory = null,
  audioOnly = false,
  customCategories = null,
  url = '',
  customCategoryRules = null
) {
  const categories = Array.isArray(customCategories) && customCategories.length
    ? customCategories
    : DEFAULT_CATEGORIES;

  const formatMeta = (cat) => ({
    id: cat.id,
    name: cat.name || cat.folder,
    folder: cat.folder || cat.name,
    label: cat.label || cat.folder || cat.name,
    icon: cat.icon || 'box',
    color: cat.color || '#64748B',
    enabled: cat.enabled !== false,
    tag: cat.tag || '',
    matchedRuleId: cat.matchedRuleId || null,
    isCustomRule: Boolean(cat.isCustomRule)
  });

  // 1. Explicit override category (user-selected)
  if (overrideCategory && String(overrideCategory).trim().toLowerCase() !== 'auto') {
    if (audioOnly) {
      const matchedOverride = normalizeCategory(overrideCategory, categories);
      if (!matchedOverride || matchedOverride.id === 'video') {
        const musicCat = normalizeCategory('music', categories) || CATEGORY_MAP.music;
        return formatMeta(musicCat);
      }
      return formatMeta(matchedOverride);
    }
    const matchedOverride = normalizeCategory(overrideCategory, categories);
    if (matchedOverride) {
      return formatMeta(matchedOverride);
    }
  }

  // 2. Site/extension custom category rules take precedence over default extension/MIME routing
  if (Array.isArray(customCategoryRules) && customCategoryRules.length > 0) {
    const customMatch = matchCustomCategoryRule(customCategoryRules, {
      url,
      filename,
      mimeType,
      categories
    });
    if (customMatch) {
      return formatMeta(customMatch);
    }
  }

  // 3. Audio-only media download override takes precedence over default 'video' category
  if (audioOnly) {
    const musicCat = normalizeCategory('music', categories) || CATEGORY_MAP.music;
    return formatMeta(musicCat);
  }

  // 3. Extension matching (compound first, then single; fallback to MIME)
  const { ext: fileExt } = splitFilenameAndExt(filename || '');
  let effectiveExt = fileExt;
  if (!effectiveExt || DYNAMIC_SCRIPT_EXTENSIONS.has(effectiveExt)) {
    const mimeExt = inferExtensionFromMime(mimeType);
    if (mimeExt) effectiveExt = mimeExt;
  }

  const matchExtension = (ext) => categories.find((cat) =>
    cat.id !== 'other' && cat.enabled !== false &&
    Array.isArray(cat.extensions) && cat.extensions.some(e => e.toLowerCase() === ext.toLowerCase())
  );
  const fileCategory = effectiveExt && matchExtension(effectiveExt);
  if (fileCategory) return formatMeta(fileCategory);

  // 4. Broad MIME prefix fallback
  if (mimeType && typeof mimeType === 'string') {
    const mime = mimeType.split(';')[0].trim().toLowerCase();
    if (mime.startsWith('video/')) {
      const cat = normalizeCategory('video', categories);
      if (cat && cat.enabled !== false) return formatMeta(cat);
    }
    if (mime.startsWith('audio/')) {
      const cat = normalizeCategory('music', categories);
      if (cat && cat.enabled !== false) return formatMeta(cat);
    }
    if (mime.startsWith('image/')) {
      const cat = normalizeCategory('images', categories);
      if (cat && cat.enabled !== false) return formatMeta(cat);
    }
    if (mime === 'text/plain' || mime === 'application/pdf') {
      const cat = normalizeCategory('documents', categories);
      if (cat && cat.enabled !== false) return formatMeta(cat);
    }
  }

  // 5. Fallback to URL extension check if filename didn't have one
  if (!effectiveExt && url) {
    try {
      const u = new URL(url);
      const seg = path.posix.basename(u.pathname || '');
      const { ext: urlExt } = splitFilenameAndExt(seg);
      const urlCategory = urlExt && matchExtension(urlExt);
      if (urlCategory) return formatMeta(urlCategory);
    } catch {
      // ignore invalid URL
    }
  }

  const otherCat = normalizeCategory('other', categories) || CATEGORY_MAP.other;
  return formatMeta(otherCat);
}

/**
 * High-level categorization helper that evaluates customCategoryRules before default routing.
 */
function categorize(input = {}, options = {}) {
  const opts = typeof input === 'string'
    ? { ...(options || {}), filename: input }
    : { ...(input || {}), ...(options || {}) };

  const effectiveCategories =
    opts.customCategories || opts.categories || opts.settings?.categories || null;
  const effectiveRules =
    opts.customCategoryRules || opts.rules || opts.settings?.customCategoryRules || null;

  return detectCategory(
    opts.filename || '',
    opts.mimeType || opts.contentType || '',
    opts.overrideCategory ?? opts.category ?? null,
    Boolean(opts.audioOnly),
    effectiveCategories,
    opts.finalUrl || opts.url || '',
    effectiveRules
  );
}

/**
 * Extracts a filename candidate from a URL pathname.
 */
function extractFilenameFromUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl);
    const pathname = parsed.pathname || '';
    if (pathname && !pathname.endsWith('/')) {
      const rawSeg = path.posix.basename(pathname);
      if (rawSeg) {
        const decoded = safeDecodeURIComponent(rawSeg).trim();
        if (decoded && decoded !== '.' && decoded !== '..' && !GENERIC_URL_SEGMENTS.has(decoded.toLowerCase())) {
          return decoded;
        }
      }
    }
    // Check common query filename hints when pathname is empty or generic (e.g. /download?file=setup.exe)
    for (const key of ['filename', 'file', 'name', 'dl']) {
      const qVal = parsed.searchParams.get(key);
      if (qVal && typeof qVal === 'string') {
        const base = path.posix.basename(qVal.replace(/\\/g, '/')).trim();
        if (base && base !== '.' && base !== '..' && splitFilenameAndExt(base).ext) {
          return base;
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Formats a compact timestamp for fallback filenames.
 */
function formatTimestampTag(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    date.getFullYear() +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    '-' +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
}

/**
 * Full 7-step filename, category folder, Windows sanitization, and collision resolver.
 */
function resolveTargetPath(options = {}) {
  const {
    url = '',
    finalUrl = '',
    headers = {},
    contentDisposition = '',
    contentType = '',
    explicitFilename = '',
    filename = '',
    mediaTitle = '',
    defaultExt = '',
    overrideCategory = null,
    category = null,
    audioOnly = false,
    baseDownloadDir = '',
    savePath = '',
    collisionPolicy = '',
    collisionStyle = '',
    reservedPaths = new Set(),
    settings = null,
    customCategories = null,
    customCategoryRules = null,
    ensureDir = true
  } = options;

  const effectiveCategories =
    customCategories || settings?.categories || DEFAULT_CATEGORIES;
  const effectiveCustomRules =
    customCategoryRules || settings?.customCategoryRules || null;
  const effectiveCollisionPolicy =
    collisionPolicy || settings?.collisionPolicy || 'rename';
  const effectiveCollisionStyle =
    collisionStyle || settings?.collisionStyle || 'parens';
  const effectiveBaseDir =
    baseDownloadDir || settings?.baseDownloadDir || getDefaultDownloadsDir();
  const effectiveOverride = overrideCategory || category || null;

  const headerCD =
    contentDisposition ||
    headers['content-disposition'] ||
    headers['Content-Disposition'] ||
    '';
  const headerCT =
    contentType ||
    headers['content-type'] ||
    headers['Content-Type'] ||
    '';

  let candidateName = null;
  let explicitSaveDir = null;

  // Step 0: If caller passed a full savePath, extract dir and basename
  if (savePath && typeof savePath === 'string' && savePath.trim()) {
    const resolved = path.resolve(savePath.trim());
    explicitSaveDir = path.dirname(resolved);
    candidateName = path.basename(resolved);
  }

  // Step 1: Explicit filename override
  if (!candidateName) {
    const userName = (explicitFilename || filename || '').trim();
    if (userName) {
      candidateName = path.posix.basename(userName.replace(/\\/g, '/'));
    }
  }

  // Step 2: Content-Disposition header
  if (!candidateName && headerCD) {
    candidateName = parseContentDisposition(headerCD);
  }

  // Step 3: Media title (yt-dlp / stream capture)
  if (!candidateName && mediaTitle && typeof mediaTitle === 'string' && mediaTitle.trim()) {
    candidateName = mediaTitle.trim();
  }

  // Step 4: URL pathname fallback
  const targetUrl = finalUrl || url;
  if (!candidateName && targetUrl) {
    candidateName = extractFilenameFromUrl(targetUrl);
  }

  // Synthesize fallback name if URL ended in / or generic script
  if (!candidateName) {
    let hostTag = 'download';
    try {
      const h = new URL(targetUrl).hostname.replace(/^www\./i, '');
      if (h) hostTag = h.split('.')[0] || 'download';
    } catch {
      // ignore
    }
    candidateName = `${hostTag}-${formatTimestampTag()}`;
  }

  // Step 5: MIME-type or defaultExt extension inference
  const mimeExt = inferExtensionFromMime(headerCT);
  const cleanDefaultExt = defaultExt ? String(defaultExt).replace(/^\./, '').toLowerCase() : '';
  const parsedCandidate = splitFilenameAndExt(candidateName);

  if (!parsedCandidate.ext) {
    const chosenExt =
      cleanDefaultExt ||
      (mimeExt && mimeExt !== 'html' ? mimeExt : '') ||
      (audioOnly ? 'mp3' : 'bin');
    candidateName = `${candidateName}.${chosenExt}`;
  } else if (DYNAMIC_SCRIPT_EXTENSIONS.has(parsedCandidate.ext)) {
    const replacementExt = cleanDefaultExt || (mimeExt && mimeExt !== 'html' ? mimeExt : '');
    if (replacementExt) {
      candidateName = `${parsedCandidate.stem}.${replacementExt}`;
    }
  }

  // Category detection
  const categoryMeta = detectCategory(
    candidateName,
    headerCT,
    effectiveOverride,
    audioOnly,
    effectiveCategories,
    targetUrl,
    effectiveCustomRules
  );

  // Target directory resolution
  let dirPath;
  if (explicitSaveDir) {
    dirPath = explicitSaveDir;
  } else if (categoryMeta.enabled === false) {
    dirPath = path.resolve(effectiveBaseDir);
  } else {
    dirPath = path.join(path.resolve(effectiveBaseDir), categoryMeta.folder);
  }

  assertSafeDirectoryNoSymlinkSync(dirPath, explicitSaveDir ? null : path.resolve(effectiveBaseDir));

  if (ensureDir) {
    fs.mkdirSync(dirPath, { recursive: true });
  }

  // Step 6: Windows illegal character sanitization & MAX_PATH headroom guard
  const maxNameLen = Math.max(32, Math.min(200, 240 - dirPath.length - 1));
  const sanitizedName = sanitizeFilename(candidateName, maxNameLen);
  const { stem, ext } = splitFilenameAndExt(sanitizedName);

  // Step 7: Collision resolution against disk + active/queued reservedPaths
  const reservedSet = new Set();
  if (reservedPaths) {
    for (const p of reservedPaths) {
      if (typeof p === 'string' && p) {
        const normP = path.resolve(p);
        reservedSet.add(p);
        reservedSet.add(p.toLowerCase());
        reservedSet.add(normP);
        reservedSet.add(normP.toLowerCase());
      }
    }
  }

  const isReservedByOther = (candidateFullPath) => {
    const normCandidate = path.resolve(candidateFullPath);
    return (
      reservedSet.has(candidateFullPath) ||
      reservedSet.has(candidateFullPath.toLowerCase()) ||
      reservedSet.has(normCandidate) ||
      reservedSet.has(normCandidate.toLowerCase())
    );
  };

  const existsOnDisk = (candidateFullPath) => {
    const normCandidate = path.resolve(candidateFullPath);
    return (
      pathExistsOrSymlinkSync(normCandidate) ||
      pathExistsOrSymlinkSync(normCandidate + '.voltdm.part') ||
      pathExistsOrSymlinkSync(normCandidate + '.part') ||
      pathExistsOrSymlinkSync(normCandidate + '.voltdm.json') ||
      pathExistsOrSymlinkSync(normCandidate + '.ytdl') ||
      pathExistsOrSymlinkSync(normCandidate + '.voltdm.hls')
    );
  };

  const isTaken = (candidateFullPath) => {
    return isReservedByOther(candidateFullPath) || existsOnDisk(candidateFullPath);
  };

  let finalFilename = sanitizedName;
  let fullPath = path.join(dirPath, finalFilename);
  let collisionApplied = false;

  // Even in 'overwrite' mode, NEVER allow overwriting an active writer's reservation or a symlink/reparse point
  const mustDisambiguate =
    isReservedByOther(fullPath) ||
    isReparseOrSymlinkSync(fullPath) ||
    (effectiveCollisionPolicy !== 'overwrite' && existsOnDisk(fullPath));

  if (mustDisambiguate) {
    const extSuffix = ext ? '.' + ext : '';
    let counter = 1;
    while (counter < 10000) {
      const tag =
        effectiveCollisionStyle === 'underscore'
          ? `_${counter + 1}`
          : ` (${counter})`;
      const maxStemChars = Math.max(4, maxNameLen - extSuffix.length - tag.length);
      const stemPoints = Array.from(stem);
      const trimmedStem =
        stemPoints.length > maxStemChars
          ? stemPoints.slice(0, maxStemChars).join('').replace(/[. ]+$/, '')
          : stem;
      const candidate = `${trimmedStem}${tag}${extSuffix}`;
      const candidatePath = path.join(dirPath, candidate);
      if (!isTaken(candidatePath)) {
        finalFilename = candidate;
        fullPath = candidatePath;
        collisionApplied = true;
        break;
      }
      counter++;
    }
  }

  return {
    filename: finalFilename,
    extension: ext,
    category: categoryMeta.folder,
    categoryId: categoryMeta.id,
    categoryMeta,
    tag: categoryMeta.tag || '',
    matchedRuleId: categoryMeta.matchedRuleId || null,
    dirPath,
    fullPath,
    savePath: fullPath,
    tempPath: fullPath + '.voltdm.part',
    collisionApplied
  };
}

/**
 * Validates a relative archive entry path against Zip-Slip (path traversal, absolute paths,
 * drive letters, null bytes) and resolves it safely inside resolvedDestDir.
 */
function resolveSafeArchiveEntryPath(resolvedDestDir, rawEntryName) {
  if (!rawEntryName || typeof rawEntryName !== 'string') {
    const err = new Error('Geçersiz arşiv giriş adı');
    err.code = 'ERR_ZIP_SLIP';
    throw err;
  }
  if (rawEntryName.includes('\0')) {
    const err = new Error(`Zip-Slip engellendi (null byte): ${rawEntryName}`);
    err.code = 'ERR_ZIP_SLIP';
    throw err;
  }
  const slashNorm = rawEntryName.replace(/\\/g, '/');
  if (slashNorm.startsWith('/') || /^[A-Za-z]:/.test(slashNorm)) {
    const err = new Error(`Zip-Slip engellendi (mutlak yol): ${rawEntryName}`);
    err.code = 'ERR_ZIP_SLIP';
    throw err;
  }

  const isDir = slashNorm.endsWith('/');
  const rawSegments = slashNorm.split('/').filter((seg) => seg.length > 0);
  const safeSegments = [];

  for (const seg of rawSegments) {
    if (seg === '.') continue;
    if (seg === '..') {
      const err = new Error(`Zip-Slip engellendi (dizin çıkışı): ${rawEntryName}`);
      err.code = 'ERR_ZIP_SLIP';
      throw err;
    }
    if (/^[A-Za-z]:/.test(seg)) {
      const err = new Error(`Zip-Slip engellendi (sürücü harfi): ${rawEntryName}`);
      err.code = 'ERR_ZIP_SLIP';
      throw err;
    }
    // Sanitize Windows-illegal chars and Bidi overrides inside segment while keeping valid names intact
    let cleanSeg = seg
      .replace(BIDI_CONTROL_RE, '')
      .replace(/[\x00-\x1f\x7f<>:"|?*]/g, '_')
      .replace(/[. ]+$/, '');
    if (!cleanSeg) cleanSeg = '_';
    if (WINDOWS_RESERVED_NAMES.test(cleanSeg.split('.')[0])) {
      cleanSeg = '_' + cleanSeg;
    }
    safeSegments.push(cleanSeg);
  }

  if (safeSegments.length === 0) {
    return { isDir: true, targetPath: resolvedDestDir, relPath: '' };
  }

  const targetPath = path.resolve(resolvedDestDir, ...safeSegments);
  const rel = path.relative(resolvedDestDir, targetPath);
  if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
    const err = new Error(`Zip-Slip engellendi (hedef dizin dışı): ${rawEntryName}`);
    err.code = 'ERR_ZIP_SLIP';
    throw err;
  }

  // Extra case-insensitive Windows prefix check
  const normRoot = resolvedDestDir.endsWith(path.sep)
    ? resolvedDestDir.toLowerCase()
    : resolvedDestDir.toLowerCase() + path.sep;
  if (!targetPath.toLowerCase().startsWith(normRoot)) {
    const err = new Error(`Zip-Slip engellendi (kapsama dışı): ${rawEntryName}`);
    err.code = 'ERR_ZIP_SLIP';
    throw err;
  }

  return {
    isDir,
    targetPath,
    relPath: safeSegments.join('/')
  };
}

/**
 * Reads an archive's ZIP Central Directory entries without extracting anything.
 * Strictly rejects truncated or malformed Central Directories.
 */
function parseZipCentralDirectory(buf) {
  const minEocd = 22;
  if (!Buffer.isBuffer(buf) || buf.length < minEocd) {
    const err = new Error('Geçersiz veya bozuk ZIP arşivi');
    err.code = 'ERR_ARCHIVE_CORRUPT';
    throw err;
  }

  const maxSearch = Math.min(buf.length, 65535 + minEocd);
  let eocdOffset = -1;
  for (let i = buf.length - minEocd; i >= buf.length - maxSearch; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + minEocd + commentLen === buf.length) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset === -1) {
    const err = new Error('ZIP End of Central Directory imzası bulunamadı');
    err.code = 'ERR_ARCHIVE_CORRUPT';
    throw err;
  }

  let totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let cdSize = buf.readUInt32LE(eocdOffset + 12);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);

  // Zip64 EOCD support if values are 0xFFFF / 0xFFFFFFFF
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locOffset = eocdOffset - 20;
    if (locOffset >= 0 && buf.readUInt32LE(locOffset) === 0x07064b50) {
      const z64Offset = Number(buf.readBigUInt64LE(locOffset + 8));
      if (z64Offset >= 0 && z64Offset + 56 <= buf.length && buf.readUInt32LE(z64Offset) === 0x06064b50) {
        totalEntries = Number(buf.readBigUInt64LE(z64Offset + 32));
        cdSize = Number(buf.readBigUInt64LE(z64Offset + 40));
        cdOffset = Number(buf.readBigUInt64LE(z64Offset + 48));
      }
    }
  }

  if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > buf.length) {
    const err = new Error('ZIP Central Directory sınır dışı');
    err.code = 'ERR_ARCHIVE_CORRUPT';
    throw err;
  }

  const entries = [];
  let ptr = cdOffset;
  const cdEnd = cdOffset + cdSize;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (ptr + 46 > cdEnd) {
      const err = new Error('Kesik ZIP Central Directory: beklenen giriş sayısına ulaşılamadı');
      err.code = 'ERR_ARCHIVE_CORRUPT';
      throw err;
    }
    if (buf.readUInt32LE(ptr) !== 0x02014b50) {
      const err = new Error('Bozuk ZIP Central Directory girişi');
      err.code = 'ERR_ARCHIVE_CORRUPT';
      throw err;
    }
    const flags = buf.readUInt16LE(ptr + 8);
    const method = buf.readUInt16LE(ptr + 10);
    const crc32 = buf.readUInt32LE(ptr + 16);
    let compressedSize = buf.readUInt32LE(ptr + 20);
    let uncompressedSize = buf.readUInt32LE(ptr + 24);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const externalAttr = buf.readUInt32LE(ptr + 38);
    let localHeaderOffset = buf.readUInt32LE(ptr + 42);

    const nameStart = ptr + 46;
    const nameEnd = nameStart + nameLen;
    const nextPtr = nameEnd + extraLen + commentLen;
    if (nextPtr > cdEnd || nextPtr > buf.length) {
      const err = new Error('Kesik ZIP dosya başlığı');
      err.code = 'ERR_ARCHIVE_CORRUPT';
      throw err;
    }

    // Parse Zip64 extra field (0x0001) if needed
    if (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      let ePtr = nameEnd;
      const eEnd = nameEnd + extraLen;
      while (ePtr + 4 <= eEnd) {
        const headerId = buf.readUInt16LE(ePtr);
        const dataSize = buf.readUInt16LE(ePtr + 2);
        if (headerId === 0x0001 && ePtr + 4 + dataSize <= eEnd) {
          let fPtr = ePtr + 4;
          if (uncompressedSize === 0xffffffff && fPtr + 8 <= ePtr + 4 + dataSize) {
            uncompressedSize = Number(buf.readBigUInt64LE(fPtr));
            fPtr += 8;
          }
          if (compressedSize === 0xffffffff && fPtr + 8 <= ePtr + 4 + dataSize) {
            compressedSize = Number(buf.readBigUInt64LE(fPtr));
            fPtr += 8;
          }
          if (localHeaderOffset === 0xffffffff && fPtr + 8 <= ePtr + 4 + dataSize) {
            localHeaderOffset = Number(buf.readBigUInt64LE(fPtr));
          }
          break;
        }
        ePtr += 4 + dataSize;
      }
    }

    const nameBuf = buf.subarray(nameStart, nameEnd);
    let entryName = nameBuf.toString('utf8');
    if (!(flags & 0x0800) && entryName.includes('\uFFFD')) {
      entryName = nameBuf.toString('latin1');
    }
    const unixMode = (externalAttr >>> 16) & 0o170000;
    const isSymlink = unixMode === 0o120000;

    entries.push({
      entryName,
      flags,
      method,
      crc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      isSymlink,
      encrypted: Boolean(flags & 0x0001)
    });

    ptr = nextPtr;
  }

  if (entries.length !== totalEntries || ptr !== cdEnd) {
    const err = new Error('Bozuk ZIP Central Directory boyutu veya giriş sayısı');
    err.code = 'ERR_ARCHIVE_CORRUPT';
    throw err;
  }

  return entries;
}

function execTarAsync(args) {
  return new Promise((resolve, reject) => {
    execFile('tar.exe', args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(stderr?.trim() || err.message || 'tar.exe hatası'));
        return;
      }
      resolve(stdout || '');
    });
  });
}

function registerArchiveCollisionCheck(seenFilesLower, seenDirsLower, relPath, isDir) {
  if (!relPath) return;
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!norm) return;
  const parts = norm.split('/').filter(Boolean);
  let ancestor = '';
  for (let i = 0; i < parts.length - 1; i++) {
    ancestor = ancestor ? `${ancestor}/${parts[i]}` : parts[i];
    const ancLower = ancestor.toLowerCase();
    if (seenFilesLower.has(ancLower)) {
      const err = new Error(`Arşiv içinde dosya/dizin çakışması: ${relPath}`);
      err.code = 'ERR_ARCHIVE_COLLISION';
      throw err;
    }
    seenDirsLower.add(ancLower);
  }
  const relLower = norm.toLowerCase();
  if (isDir) {
    if (seenFilesLower.has(relLower)) {
      const err = new Error(`Arşiv içinde dosya/dizin çakışması: ${relPath}`);
      err.code = 'ERR_ARCHIVE_COLLISION';
      throw err;
    }
    seenDirsLower.add(relLower);
  } else {
    if (seenFilesLower.has(relLower) || seenDirsLower.has(relLower)) {
      const err = new Error(`Arşiv içinde çakışan Windows dosya adı (case-insensitive): ${relPath}`);
      err.code = 'ERR_ARCHIVE_COLLISION';
      throw err;
    }
    seenFilesLower.add(relLower);
  }
}

function assertNoSymlinksInDestination(targetDir, relPaths = []) {
  if (isReparseOrSymlinkSync(targetDir)) {
    const err = new Error(`Hedef dizin symlink/reparse point olamaz: ${targetDir}`);
    err.code = 'ERR_SYMLINK_TARGET';
    throw err;
  }
  const parentDir = path.dirname(targetDir);
  if (isReparseOrSymlinkSync(parentDir)) {
    const err = new Error(`Üst dizin symlink/reparse point olamaz: ${parentDir}`);
    err.code = 'ERR_SYMLINK_TARGET';
    throw err;
  }
  for (const relPath of relPaths) {
    if (!relPath) continue;
    const parts = relPath.replace(/\\/g, '/').split('/').filter(Boolean);
    let cursor = targetDir;
    for (const seg of parts) {
      cursor = path.join(cursor, seg);
      if (isReparseOrSymlinkSync(cursor)) {
        const err = new Error(`Hedef yolda symlink/reparse point bulundu: ${cursor}`);
        err.code = 'ERR_SYMLINK_TARGET';
        throw err;
      }
    }
  }
}

function walkExtractedTreeSync(rootDir, maxEntries, maxTotalBytes) {
  const files = [];
  const allRelPaths = [];
  let entryCount = 0;
  let totalBytes = 0;

  const visit = (dir, relPrefix) => {
    const items = fs.readdirSync(dir, { withFileTypes: true });
    for (const item of items) {
      entryCount++;
      if (entryCount > maxEntries) {
        const err = new Error(`Arşiv çok fazla giriş içeriyor (>${maxEntries})`);
        err.code = 'ERR_ARCHIVE_BUDGET';
        throw err;
      }
      const full = path.join(dir, item.name);
      const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        const err = new Error(`Arşiv içinde symlink engellendi: ${rel}`);
        err.code = 'ERR_ZIP_SLIP';
        throw err;
      }
      allRelPaths.push(rel);
      if (st.isDirectory()) {
        visit(full, rel);
      } else if (st.isFile()) {
        totalBytes += st.size;
        if (totalBytes > maxTotalBytes) {
          const err = new Error(`Arşiv boyut sınırı aşıldı (${totalBytes} > ${maxTotalBytes})`);
          err.code = 'ERR_ARCHIVE_BUDGET';
          throw err;
        }
        files.push(rel);
      } else {
        const err = new Error(`Desteklenmeyen arşiv dosya türü: ${rel}`);
        err.code = 'ERR_ZIP_SLIP';
        throw err;
      }
    }
  };

  visit(rootDir, '');
  return { files, allRelPaths, entryCount, totalBytes };
}

function parseTarBlockSize(buf, offset) {
  const field = buf.subarray(offset + 124, offset + 136);
  if (field[0] & 0x80) {
    // GNU/base-256 positive size encoding
    let val = 0n;
    for (let i = 1; i < field.length; i++) {
      val = (val << 8n) | BigInt(field[i]);
    }
    return Number(val);
  }
  const oct = field.toString('ascii').replace(/\0.*$/, '').trim();
  if (!oct) return 0;
  const parsed = parseInt(oct, 8);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function inspectTarBufferPreFlight(tarBuf, maxEntries, maxTotalBytes) {
  let offset = 0;
  let entryCount = 0;
  let totalBytes = 0;

  while (offset + 512 <= tarBuf.length) {
    const block = tarBuf.subarray(offset, offset + 512);
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (block[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const typeFlag = String.fromCharCode(block[156] || 48);
    const size = parseTarBlockSize(tarBuf, offset);
    offset += 512;

    if (typeFlag === '1' || typeFlag === '2' || typeFlag === '3' || typeFlag === '4' || typeFlag === '6') {
      const err = new Error(`TAR arşivinde symlink/hardlink/özel dosya engellendi (type=${typeFlag})`);
      err.code = 'ERR_ZIP_SLIP';
      throw err;
    }

    // Ignore PAX extended headers ('x', 'g') and GNU longname/longlink ('L', 'K') from user entry count
    const isMetaHeader = typeFlag === 'x' || typeFlag === 'g' || typeFlag === 'L' || typeFlag === 'K';
    if (!isMetaHeader) {
      entryCount++;
      if (entryCount > maxEntries) {
        const err = new Error(`Arşiv çok fazla dosya içeriyor (${entryCount} > ${maxEntries})`);
        err.code = 'ERR_ARCHIVE_BUDGET';
        throw err;
      }
      totalBytes += size;
      if (totalBytes > maxTotalBytes) {
        const err = new Error(`Arşiv boyut sınırı aşıldı (${totalBytes} > ${maxTotalBytes})`);
        err.code = 'ERR_ARCHIVE_BUDGET';
        throw err;
      }
    }

    const paddedData = Math.ceil(size / 512) * 512;
    offset += paddedData;
  }
}

function parseTarVerboseLineSize(vLine) {
  // Anchored right before localized/ISO date+time field so spaces in uname/gname cannot shift columns
  const m = vLine.match(/\b(\d+)\s+(?:[A-Za-zÇĞİÖŞÜçğıöşü.]{2,12}\s+\d{1,2}|\d{4}-\d{2}-\d{2})\s+(?:\d{1,2}:\d{2}|\d{4})\s+/);
  if (m) return Number(m[1]);
  const cols = vLine.split(/\s+/);
  if (cols.length >= 5 && /^\d+$/.test(cols[4])) return Number(cols[4]);
  return 0;
}

function moveStagingTreeIntoTargetSync(stagingDir, targetDir) {
  if (!pathExistsOrSymlinkSync(targetDir)) {
    fs.mkdirSync(path.dirname(targetDir), { recursive: true });
    try {
      fs.renameSync(stagingDir, targetDir);
      return;
    } catch (err) {
      if (err && err.code !== 'EXDEV' && err.code !== 'EPERM' && err.code !== 'EACCES') {
        throw err;
      }
    }
  }

  if (isReparseOrSymlinkSync(targetDir)) {
    const err = new Error(`Hedef dizin symlink/reparse point olamaz: ${targetDir}`);
    err.code = 'ERR_SYMLINK_TARGET';
    throw err;
  }

  // Only mark targetDir as created by us if our non-recursive mkdir atomically created it
  let createdTargetDirByUs = false;
  try {
    fs.mkdirSync(targetDir);
    createdTargetDirByUs = true;
  } catch (mkErr) {
    if (!mkErr || mkErr.code !== 'EEXIST') {
      fs.mkdirSync(targetDir, { recursive: true });
    }
  }

  const writtenFiles = [];
  const createdDirs = [];

  const copyMoveDir = (src, dst) => {
    const items = fs.readdirSync(src, { withFileTypes: true });
    for (const item of items) {
      const srcPath = path.join(src, item.name);
      const dstPath = path.join(dst, item.name);
      if (isReparseOrSymlinkSync(dstPath)) {
        const err = new Error(`Hedef yol symlink/reparse point olduğu için yazılmadı: ${dstPath}`);
        err.code = 'ERR_SYMLINK_TARGET';
        throw err;
      }
      const st = fs.lstatSync(srcPath);
      if (st.isDirectory()) {
        try {
          fs.mkdirSync(dstPath);
          createdDirs.push(dstPath);
        } catch (subMkErr) {
          if (!subMkErr || subMkErr.code !== 'EEXIST') {
            fs.mkdirSync(dstPath, { recursive: true });
            createdDirs.push(dstPath);
          }
        }
        copyMoveDir(srcPath, dstPath);
      } else {
        fs.mkdirSync(path.dirname(dstPath), { recursive: true });
        try {
          fs.renameSync(srcPath, dstPath);
        } catch (err) {
          if (err && (err.code === 'EXDEV' || err.code === 'EPERM' || err.code === 'EACCES')) {
            fs.copyFileSync(srcPath, dstPath);
          } else {
            throw err;
          }
        }
        writtenFiles.push(dstPath);
      }
    }
  };

  try {
    copyMoveDir(stagingDir, targetDir);
  } catch (err) {
    for (let i = writtenFiles.length - 1; i >= 0; i--) {
      try { fs.unlinkSync(writtenFiles[i]); } catch {}
    }
    for (let i = createdDirs.length - 1; i >= 0; i--) {
      try { fs.rmdirSync(createdDirs[i]); } catch {}
    }
    if (createdTargetDirByUs) {
      // Non-recursive rmdir: only removes targetDir if it is still empty (never deletes files created by another process)
      try { fs.rmdirSync(targetDir); } catch {}
    }
    throw err;
  }
}

/**
 * Safely extracts a .zip (or .tar/.tar.gz/.tgz) archive inside an isolated staging directory first,
 * enforcing Zip-Slip, symlink/reparse-point, CRC-32, compression-ratio, case-insensitive collision,
 * and total uncompressed byte/entry budgets before moving into the destination directory.
 */
async function extractArchiveSafe(archivePath, destDir = null, options = {}) {
  if (!archivePath || typeof archivePath !== 'string') {
    throw new Error('Arşiv yolu gereklidir');
  }
  const resolvedArchive = path.resolve(archivePath);
  if (!fs.existsSync(resolvedArchive)) {
    throw new Error(`Arşiv dosyası bulunamadı: ${resolvedArchive}`);
  }

  const maxEntries = Number.isFinite(options.maxEntries) ? Math.max(1, options.maxEntries) : 10000;
  const maxTotalBytes = Number.isFinite(options.maxTotalUncompressedBytes)
    ? Math.max(0, options.maxTotalUncompressedBytes)
    : (Number.isFinite(options.maxTotalBytes) ? Math.max(0, options.maxTotalBytes) : 2 * 1024 * 1024 * 1024);
  const hasExplicitRatio = Number.isFinite(options.maxCompressionRatio);
  const maxCompressionRatio = hasExplicitRatio ? Math.max(1, options.maxCompressionRatio) : 250;
  const ratioMinUncompressedBytes = hasExplicitRatio ? 1 : 65536;

  const archiveBase = path.basename(resolvedArchive);
  const { stem, ext } = splitFilenameAndExt(archiveBase);

  let targetDir = destDir && typeof destDir === 'string' && destDir.trim()
    ? path.resolve(destDir.trim())
    : path.join(path.dirname(resolvedArchive), sanitizeFilename(stem || 'extracted'));

  // Handle folder collision when auto-creating extract target dir if requested
  if (!destDir && pathExistsOrSymlinkSync(targetDir) && options.uniqueFolder) {
    let counter = 1;
    while (pathExistsOrSymlinkSync(`${targetDir} (${counter})`) && counter < 1000) {
      counter++;
    }
    targetDir = `${targetDir} (${counter})`;
  }

  const targetParent = path.dirname(targetDir);
  if (isReparseOrSymlinkSync(targetParent)) {
    const err = new Error(`Hedef üst dizin symlink/reparse point olamaz: ${targetParent}`);
    err.code = 'ERR_SYMLINK_TARGET';
    throw err;
  }
  if (isReparseOrSymlinkSync(targetDir)) {
    const err = new Error(`Hedef dizin symlink/reparse point olamaz: ${targetDir}`);
    err.code = 'ERR_SYMLINK_TARGET';
    throw err;
  }

  fs.mkdirSync(targetParent, { recursive: true });
  const stagingDir = path.join(
    targetParent,
    `.siphra-staging-${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`
  );

  try {
    fs.mkdirSync(stagingDir, { recursive: true });

    // Non-ZIP tar archives via Windows built-in bsdtar after pre-inspecting every entry in staging
    if (ext === 'tar' || ext === 'tgz' || ext === 'tar.gz' || ext === 'tar.bz2' || ext === 'tar.xz') {
      if (ext === 'tar') {
        const tarBuf = fs.readFileSync(resolvedArchive);
        inspectTarBufferPreFlight(tarBuf, maxEntries, maxTotalBytes);
      } else if (ext === 'tgz' || ext === 'tar.gz') {
        const gzBuf = fs.readFileSync(resolvedArchive);
        const maxTarStream = Math.min(2 * 1024 * 1024 * 1024, maxTotalBytes + maxEntries * 1024 + 65536);
        let tarBuf;
        try {
          tarBuf = zlib.gunzipSync(gzBuf, { maxOutputLength: Math.max(1024, maxTarStream) });
        } catch (gzErr) {
          const err = new Error(`TAR.GZ bütçe veya akış hatası: ${gzErr.message}`);
          err.code = gzErr?.code === 'ERR_BUFFER_TOO_LARGE' || /buffer/i.test(gzErr?.message || '')
            ? 'ERR_ARCHIVE_BUDGET'
            : 'ERR_ARCHIVE_CORRUPT';
          throw err;
        }
        inspectTarBufferPreFlight(tarBuf, maxEntries, maxTotalBytes);
      }

      const [listing, verboseListing] = await Promise.all([
        execTarAsync(['-tf', resolvedArchive]),
        execTarAsync(['-tvf', resolvedArchive])
      ]);
      const lines = listing.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const verboseLines = verboseListing.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

      if (lines.length > maxEntries) {
        const err = new Error(`Arşiv çok fazla dosya içeriyor (${lines.length} > ${maxEntries})`);
        err.code = 'ERR_ARCHIVE_BUDGET';
        throw err;
      }

      let declaredTarBytes = 0;
      for (const vLine of verboseLines) {
        const modeChar = vLine[0];
        if (modeChar === 'l' || modeChar === 'h' || modeChar === 'b' || modeChar === 'c' || modeChar === 'p' || modeChar === 's' || /\s+link\s+to\s+/i.test(vLine) || /\s+->\s+/.test(vLine)) {
          const err = new Error(`TAR arşivinde symlink/özel dosya engellendi: ${vLine}`);
          err.code = 'ERR_ZIP_SLIP';
          throw err;
        }
        const lineSize = parseTarVerboseLineSize(vLine);
        if (lineSize > 0) {
          declaredTarBytes += lineSize;
          if (declaredTarBytes > maxTotalBytes) {
            const err = new Error(`Arşiv boyut sınırı aşıldı (${declaredTarBytes} > ${maxTotalBytes})`);
            err.code = 'ERR_ARCHIVE_BUDGET';
            throw err;
          }
        }
      }

      const seenFilesLower = new Set();
      const seenDirsLower = new Set();
      const validated = lines.map((entryName) => {
        const safe = resolveSafeArchiveEntryPath(stagingDir, entryName);
        registerArchiveCollisionCheck(seenFilesLower, seenDirsLower, safe.relPath, safe.isDir);
        return safe;
      });

      assertNoSymlinksInDestination(targetDir, validated.map((v) => v.relPath));

      await execTarAsync(['-xf', resolvedArchive, '-C', stagingDir]);
      const walked = walkExtractedTreeSync(stagingDir, maxEntries, maxTotalBytes);
      moveStagingTreeIntoTargetSync(stagingDir, targetDir);

      return {
        ok: true,
        archivePath: resolvedArchive,
        destDir: targetDir,
        extractedFiles: walked.files,
        fileCount: walked.files.length,
        totalBytes: walked.totalBytes
      };
    }

    // Pure Node.js ZIP extraction inside stagingDir with full pre-flight validation
    const zipBuf = fs.readFileSync(resolvedArchive);
    const entries = parseZipCentralDirectory(zipBuf);

    if (entries.length > maxEntries) {
      const err = new Error(`Arşiv çok fazla giriş içeriyor (${entries.length} > ${maxEntries})`);
      err.code = 'ERR_ARCHIVE_BUDGET';
      throw err;
    }

    let declaredTotalBytes = 0;
    let needsFallbackTar = false;
    const plan = [];
    const seenFilesLower = new Set();
    const seenDirsLower = new Set();

    for (const entry of entries) {
      if (entry.encrypted) {
        const err = new Error(`Şifreli ZIP girişi desteklenmiyor: ${entry.entryName}`);
        err.code = 'ERR_ARCHIVE_CORRUPT';
        throw err;
      }
      if (entry.isSymlink) {
        const err = new Error(`Zip-Slip güvenlik engeli (symlink): ${entry.entryName}`);
        err.code = 'ERR_ZIP_SLIP';
        throw err;
      }
      if (!Number.isFinite(entry.uncompressedSize) || entry.uncompressedSize < 0 || !Number.isFinite(entry.compressedSize) || entry.compressedSize < 0) {
        const err = new Error(`Geçersiz ZIP giriş boyutu: ${entry.entryName}`);
        err.code = 'ERR_ARCHIVE_CORRUPT';
        throw err;
      }

      declaredTotalBytes += entry.uncompressedSize;
      if (declaredTotalBytes > maxTotalBytes) {
        const err = new Error(`Arşiv boyut sınırı aşıldı (${declaredTotalBytes} > ${maxTotalBytes})`);
        err.code = 'ERR_ARCHIVE_BUDGET';
        throw err;
      }

      if (entry.method !== 0 && entry.uncompressedSize >= ratioMinUncompressedBytes) {
        if (entry.compressedSize === 0 || (entry.uncompressedSize / entry.compressedSize) > maxCompressionRatio) {
          const err = new Error(`ZIP sıkıştırma oranı bütçesi aşıldı: ${entry.entryName}`);
          err.code = 'ERR_ARCHIVE_BUDGET';
          throw err;
        }
      }

      const safe = resolveSafeArchiveEntryPath(stagingDir, entry.entryName);
      registerArchiveCollisionCheck(seenFilesLower, seenDirsLower, safe.relPath, safe.isDir);

      if (entry.method !== 0 && entry.method !== 8) {
        needsFallbackTar = true;
      }
      plan.push({ entry, safe });
    }

    assertNoSymlinksInDestination(targetDir, plan.map((p) => p.safe.relPath));

    if (needsFallbackTar) {
      await execTarAsync(['-xf', resolvedArchive, '-C', stagingDir]);
      const walked = walkExtractedTreeSync(stagingDir, maxEntries, maxTotalBytes);
      moveStagingTreeIntoTargetSync(stagingDir, targetDir);
      return {
        ok: true,
        archivePath: resolvedArchive,
        destDir: targetDir,
        extractedFiles: walked.files,
        fileCount: walked.files.length,
        totalBytes: walked.totalBytes
      };
    }

    const extractedFiles = [];
    let totalWritten = 0;

    for (const { entry, safe } of plan) {
      if (safe.isDir) {
        fs.mkdirSync(safe.targetPath, { recursive: true });
        continue;
      }

      const lfhOff = entry.localHeaderOffset;
      if (lfhOff < 0 || lfhOff + 30 > zipBuf.length || zipBuf.readUInt32LE(lfhOff) !== 0x04034b50) {
        const err = new Error(`Geçersiz ZIP Local File Header: ${entry.entryName}`);
        err.code = 'ERR_ARCHIVE_CORRUPT';
        throw err;
      }
      const lfhNameLen = zipBuf.readUInt16LE(lfhOff + 26);
      const lfhExtraLen = zipBuf.readUInt16LE(lfhOff + 28);
      const dataStart = lfhOff + 30 + lfhNameLen + lfhExtraLen;
      const dataEnd = dataStart + entry.compressedSize;
      if (dataEnd > zipBuf.length) {
        const err = new Error(`Kesik ZIP verisi: ${entry.entryName}`);
        err.code = 'ERR_ARCHIVE_CORRUPT';
        throw err;
      }

      const compressedSlice = zipBuf.subarray(dataStart, dataEnd);
      const remainingBudget = Math.max(0, maxTotalBytes - totalWritten);
      let outBuf;

      if (entry.method === 0) {
        if (entry.compressedSize !== entry.uncompressedSize) {
          const err = new Error(`ZIP STORE boyut tutarsızlığı: ${entry.entryName}`);
          err.code = 'ERR_ARCHIVE_CORRUPT';
          throw err;
        }
        outBuf = compressedSlice;
      } else {
        if (entry.uncompressedSize > remainingBudget) {
          const err = new Error(`Arşiv boyut sınırı aşıldı (${totalWritten + entry.uncompressedSize} > ${maxTotalBytes})`);
          err.code = 'ERR_ARCHIVE_BUDGET';
          throw err;
        }
        const entryBudget = Math.min(entry.uncompressedSize, remainingBudget);
        try {
          outBuf = zlib.inflateRawSync(compressedSlice, {
            maxOutputLength: Math.max(1, entryBudget)
          });
        } catch (inflateErr) {
          const err = new Error(`ZIP açma bütçesi veya akış hatası (${entry.entryName}): ${inflateErr.message}`);
          err.code = inflateErr?.code === 'ERR_BUFFER_TOO_LARGE' || /buffer/i.test(inflateErr?.message || '')
            ? 'ERR_ARCHIVE_BUDGET'
            : 'ERR_ARCHIVE_CORRUPT';
          throw err;
        }
      }

      if (outBuf.length !== entry.uncompressedSize) {
        const err = new Error(`ZIP açılmış boyut uyuşmazlığı (${outBuf.length} !== ${entry.uncompressedSize}): ${entry.entryName}`);
        err.code = 'ERR_ARCHIVE_BUDGET';
        throw err;
      }

      if (entry.method !== 0 && outBuf.length >= ratioMinUncompressedBytes) {
        if (entry.compressedSize === 0 || (outBuf.length / entry.compressedSize) > maxCompressionRatio) {
          const err = new Error(`ZIP sıkıştırma oranı bütçesi aşıldı: ${entry.entryName}`);
          err.code = 'ERR_ARCHIVE_BUDGET';
          throw err;
        }
      }

      const actualCrc = computeCrc32(outBuf);
      if ((actualCrc >>> 0) !== (entry.crc32 >>> 0)) {
        const err = new Error(`ZIP CRC-32 doğrulama hatası: ${entry.entryName}`);
        err.code = 'ERR_ARCHIVE_CRC';
        throw err;
      }

      totalWritten += outBuf.length;
      if (totalWritten > maxTotalBytes) {
        const err = new Error(`Arşiv boyut sınırı aşıldı (${totalWritten} > ${maxTotalBytes})`);
        err.code = 'ERR_ARCHIVE_BUDGET';
        throw err;
      }

      fs.mkdirSync(path.dirname(safe.targetPath), { recursive: true });
      fs.writeFileSync(safe.targetPath, outBuf);
      extractedFiles.push(safe.relPath);
    }

    // Re-verify destination symlinks right before promoting staging into targetDir
    assertNoSymlinksInDestination(targetDir, plan.map((p) => p.safe.relPath));
    moveStagingTreeIntoTargetSync(stagingDir, targetDir);

    return {
      ok: true,
      archivePath: resolvedArchive,
      destDir: targetDir,
      extractedFiles,
      fileCount: extractedFiles.length,
      totalBytes: totalWritten
    };
  } finally {
    // Only clean up our isolated stagingDir; never recursively delete targetDir on failure
    // because another process may have created targetDir during async extraction.
    if (pathExistsOrSymlinkSync(stagingDir)) {
      try {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // best-effort staging cleanup
      }
    }
  }
}

const DEFAULT_DISK_SAFETY_MARGIN_BYTES = 50 * 1024 * 1024; // 50 MB safety floor

function formatBytesHuman(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num < 0) return '0 B';
  if (num >= 1024 * 1024 * 1024) return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (num >= 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`;
  if (num >= 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${Math.round(num)} B`;
}

/**
 * Checks available free disk space on the volume hosting targetDir via fs.statfsSync.
 * Returns { ok, supported, checkedDir, freeBytes, totalBytes, requiredBytes, safetyMarginBytes, message }.
 */
function checkDiskSpaceSync(targetDir, requiredBytes = 0, options = {}) {
  const reqBytes = Number.isFinite(Number(requiredBytes)) && Number(requiredBytes) > 0
    ? Math.floor(Number(requiredBytes))
    : 0;
  const safetyMarginBytes = Number.isFinite(Number(options.safetyMarginBytes)) && Number(options.safetyMarginBytes) >= 0
    ? Math.floor(Number(options.safetyMarginBytes))
    : DEFAULT_DISK_SAFETY_MARGIN_BYTES;

  if (typeof fs.statfsSync !== 'function') {
    return {
      ok: true,
      supported: false,
      checkedDir: targetDir || null,
      freeBytes: null,
      totalBytes: null,
      requiredBytes: reqBytes,
      safetyMarginBytes,
      message: null
    };
  }

  // Walk up to the nearest existing ancestor directory so statfsSync works before mkdir
  let probeDir = path.resolve(targetDir || getDefaultDownloadsDir());
  for (let i = 0; i < 16; i++) {
    if (fs.existsSync(probeDir)) break;
    const parent = path.dirname(probeDir);
    if (!parent || parent === probeDir) break;
    probeDir = parent;
  }

  let stat;
  try {
    stat = fs.statfsSync(probeDir);
  } catch {
    return {
      ok: true,
      supported: false,
      checkedDir: probeDir,
      freeBytes: null,
      totalBytes: null,
      requiredBytes: reqBytes,
      safetyMarginBytes,
      message: null
    };
  }

  const bsize = Number(stat.bsize || stat.frsize || 0);
  const bavail = Number(stat.bavail ?? stat.bfree ?? 0);
  const blocks = Number(stat.blocks || 0);
  const freeBytes = bsize > 0 && bavail >= 0 ? bavail * bsize : null;
  const totalBytes = bsize > 0 && blocks >= 0 ? blocks * bsize : null;

  if (freeBytes === null || reqBytes <= 0) {
    return {
      ok: true,
      supported: true,
      checkedDir: probeDir,
      freeBytes,
      totalBytes,
      requiredBytes: reqBytes,
      safetyMarginBytes,
      message: null
    };
  }

  const neededWithMargin = reqBytes + safetyMarginBytes;
  const ok = freeBytes >= neededWithMargin;
  const message = ok
    ? null
    : `Yetersiz disk alanı: ${formatBytesHuman(reqBytes)} (+${formatBytesHuman(safetyMarginBytes)} güvenlik payı) gerekli, ancak ${probeDir} üzerinde yalnızca ${formatBytesHuman(freeBytes)} boş alan var.`;

  return {
    ok,
    supported: true,
    checkedDir: probeDir,
    freeBytes,
    totalBytes,
    requiredBytes: reqBytes,
    safetyMarginBytes,
    message
  };
}

/**
 * Throws ERR_INSUFFICIENT_DISK_SPACE if targetDir lacks requiredBytes + safetyMarginBytes.
 */
function assertSufficientDiskSpace(targetDir, requiredBytes, options = {}) {
  const info = checkDiskSpaceSync(targetDir, requiredBytes, options);
  if (!info.ok) {
    const err = new Error(info.message || 'Yetersiz disk alanı');
    err.code = 'ERR_INSUFFICIENT_DISK_SPACE';
    err.statusCode = 507;
    err.freeBytes = info.freeBytes;
    err.totalBytes = info.totalBytes;
    err.requiredBytes = info.requiredBytes;
    err.safetyMarginBytes = info.safetyMarginBytes;
    err.checkedDir = info.checkedDir;
    throw err;
  }
  return info;
}

// Node filesystem errors and native tool diagnostics use different disk quota messages.
function isDiskFull(err) {
  return ['DISK_FULL', 'ENOSPC', 'EDQUOT'].includes(err?.code) ||
    /\b(?:ENOSPC|EDQUOT|DISK_FULL)\b|no space left on device|disk quota exceeded|not enough space on the disk|disk full/i.test(err?.message || '');
}

function normalizeDiskError(err) {
  if (!isDiskFull(err) || err.code === 'DISK_FULL') return err;
  return Object.assign(new Error('DISK_FULL: Diskte boş alan veya yazma kotası kalmadı.', { cause: err }),
    { code: 'DISK_FULL' });
}

module.exports = {
  isDiskFull,
  normalizeDiskError,
  DEFAULT_CATEGORIES,
  CATEGORY_MAP,
  MIME_TO_EXT,
  COMPOUND_EXTENSIONS,
  DEFAULT_DISK_SAFETY_MARGIN_BYTES,
  getDefaultDownloadsDir,
  ensureCategoryDirs,
  normalizeCategory,
  splitFilenameAndExt,
  parseContentDisposition,
  inferExtensionFromMime,
  sanitizeFilename,
  matchCustomCategoryRule,
  detectCategory,
  categorize,
  resolveTargetPath,
  extractArchiveSafe,
  isReparseOrSymlinkSync,
  isReparseOrSymlink: isReparseOrSymlinkSync,
  assertSafeDirectoryNoSymlinkSync,
  parseZipCentralDirectory,
  resolveSafeArchiveEntryPath,
  formatBytesHuman,
  checkDiskSpaceSync,
  assertSufficientDiskSpace
};

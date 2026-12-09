// Link handling for Scribd and Studocu: which links are documents, where to
// open them, safe file names, and turning a pasted list into a download plan.

export const SUPPORTED_FORMATS = ['pdf', 'docx', 'txt'];

// Every path Scribd uses for an uploaded document. They all share one id
// space and all open in the same /embeds/<id>/content viewer.
//   /document/123/Title      normal documents
//   /doc/123/Title           old links
//   /presentation/123/Title  slide decks
//   /embeds/123/content      the embed viewer itself
//   /fullscreen/123          old full-screen viewer
//   /mobile/document/123     old mobile site
//   /document/123/Title/...  any extra path after the title
const DOCUMENT_PATH =
  /^\/(?:mobile\/)?(?:document|doc|presentation|embeds|fullscreen|read-document)\/(\d+)(?:\/([^/?#]*))?/i;

// Scribd's store items. They are not uploaded documents: books and audiobooks
// are protected and have no page viewer, so they cannot be saved.
const STORE_PATH = /^\/(?:mobile\/)?(book|read|audiobook|listen|podcast|podcast-show|article|magazine|sheet-music|series)\/(\d+)/i;

export function isScribdHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return host === 'scribd.com' || host.endsWith('.scribd.com');
}

// Studocu runs on studocu.com (with country paths such as /row/, /pk/,
// /en-gb/) plus a few country domains.
const STUDOCU_DOMAINS = ['studocu.com', 'studocu.vn', 'studocu.id'];

export function isStudocuHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return STUDOCU_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

// /<country>/document/<institution>/<course>/<title>/<id>; the id is the last
// path part. Some countries use a translated word for "document".
const STUDOCU_PATH = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/|row\/)?(?:document|documento|dokument|tai-lieu|dokumen)\/(?:[^/]+\/)*?([^/]+)\/(\d+)\/?$/i;

function toUrl(link, isHost = isScribdHost) {
  let text = String(link ?? '').trim();
  if (!text) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  try {
    const url = new URL(text);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!isHost(url.hostname)) return null;
    return url;
  } catch {
    return null;
  }
}

function decode(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/**
 * Parse a Scribd document link.
 * Returns { docId, slug, kind, secretPassword, embedUrl } or null.
 */
export function parseScribdUrl(link) {
  const url = toUrl(link);
  if (!url) return null;
  const match = url.pathname.match(DOCUMENT_PATH);
  if (!match) return null;

  const docId = match[1];
  let slug = decode(match[2] || '');
  if (slug.toLowerCase() === 'content') slug = '';
  const kind = /presentation/i.test(url.pathname) ? 'presentation' : 'document';

  const secretPassword = url.searchParams.get('secret_password') || null;
  let embedUrl = `https://www.scribd.com/embeds/${docId}/content`;
  if (secretPassword) embedUrl += `?secret_password=${encodeURIComponent(secretPassword)}`;

  return { site: 'scribd', key: docId, docId, slug, kind, secretPassword, embedUrl, openUrl: embedUrl };
}

/**
 * Parse a Studocu document link.
 * Returns { site: 'studocu', key, docId, slug, kind, openUrl } or null.
 */
export function parseStudocuUrl(link) {
  const url = toUrl(link, isStudocuHost);
  if (!url) return null;
  const match = url.pathname.match(STUDOCU_PATH);
  if (!match) return null;
  const docId = match[2];
  return {
    site: 'studocu',
    key: `studocu:${docId}`,
    docId,
    slug: decode(match[1]),
    kind: 'document',
    secretPassword: null,
    openUrl: `https://${url.hostname.toLowerCase()}${url.pathname}`,
  };
}

/** Any supported document link (Scribd or Studocu), or null. */
export function parseDocumentUrl(link) {
  return parseScribdUrl(link) || parseStudocuUrl(link);
}

/**
 * Why a Scribd link cannot be downloaded, or '' if it is not a known
 * Scribd store link (books, audiobooks, ...).
 */
export function unsupportedReason(link) {
  const url = toUrl(link);
  if (!url) return '';
  const match = url.pathname.match(STORE_PATH);
  if (!match) return '';
  const kind = match[1].toLowerCase();
  if (kind === 'audiobook' || kind === 'listen' || kind.startsWith('podcast')) {
    return 'Audiobooks and podcasts are audio, not documents, so they cannot be saved.';
  }
  return 'Scribd books and magazines are protected ebooks. Only uploaded documents and presentations can be saved.';
}

export function redactUrl(url) {
  return String(url ?? '').replace(/(secret_password=)[^&#]*/g, '$1REDACTED');
}

export function sanitizeFilename(name, fallback = 'scribd_document') {
  const cleaned = String(name ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim();
  return cleaned || fallback;
}

export function baseNameFromUrl(link) {
  const info = parseDocumentUrl(link);
  if (info) return sanitizeFilename(info.slug || info.docId);
  const path = String(link ?? '').split(/[?#]/)[0].replace(/\/+$/, '');
  return sanitizeFilename(decode(path.split('/').pop() || ''));
}

/** Split pasted text into links: whitespace separated, lines starting with # ignored. */
export function readLinksFromText(text) {
  const links = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    links.push(...line.split(/\s+/));
  }
  return links;
}

export function normalizeFormats(formats) {
  const wanted = new Set((Array.isArray(formats) ? formats : []).map((format) => String(format).toLowerCase()));
  const chosen = SUPPORTED_FORMATS.filter((format) => wanted.has(format));
  return chosen.length ? chosen : ['pdf'];
}

/**
 * Validate links, drop duplicates and give every document a unique name.
 * `reserved.ids` / `reserved.names` hold documents that are already queued.
 */
export function planDownloads(urls, reserved = {}) {
  const seenIds = new Set(reserved.ids || []);
  const usedNames = new Set([...(reserved.names || [])].map((name) => String(name).toLowerCase()));
  const jobs = [];
  const invalid = [];
  const duplicates = [];

  for (const url of urls || []) {
    const info = parseDocumentUrl(url);
    if (!info) {
      invalid.push(url);
      continue;
    }
    if (seenIds.has(info.key)) {
      duplicates.push(url);
      continue;
    }
    seenIds.add(info.key);

    let baseName = baseNameFromUrl(url);
    if (usedNames.has(baseName.toLowerCase())) baseName = `${baseName}-${info.docId}`;
    usedNames.add(baseName.toLowerCase());
    jobs.push({ url, info, baseName });
  }
  return { jobs, invalid, duplicates };
}

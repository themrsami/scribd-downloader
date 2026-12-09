import { normalizeFormats, parseDocumentUrl, readLinksFromText, unsupportedReason } from '../lib/url.js';

const REPO_URL = 'https://github.com/themrsami/scribd-downloader';
const FORMAT_NAMES = { pdf: 'PDF', docx: 'Word', txt: 'Text' };
const ICONS = {
  cancel: 'M6 6l12 12M18 6 6 18',
  retry: 'M4 12a8 8 0 1 0 2.5-5.8M4 4v4h4',
  folder: 'M3 7.5A1.5 1.5 0 0 1 4.5 6h4l2 2.2h9A1.5 1.5 0 0 1 21 9.7v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z',
  remove: 'M5 7h14M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3',
  link: 'M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1',
  page: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h4',
};

const $ = (id) => document.getElementById(id);
const els = {
  version: $('version'),
  download: $('download'),
  downloadLabel: $('download-label'),
  heroSub: $('hero-sub'),
  toggle: $('toggle-links'),
  toggleIcon: $('toggle-icon'),
  toggleTitle: $('toggle-title'),
  toggleSub: $('toggle-sub'),
  linksCard: $('links-card'),
  links: $('links'),
  linksCount: $('links-count'),
  feedback: $('feedback'),
  queue: $('queue'),
  jobs: $('jobs'),
  clear: $('clear'),
  promo: $('promo'),
  formats: [...document.querySelectorAll('input[name="format"]')],
};

/** The Scribd or Studocu document open in the current tab, if any. */
let currentDoc = null;
/** true = download the current page; false = use the links box. */
let usePage = false;
let jobsCache = [];

const send = (message) => chrome.runtime.sendMessage(message);
const selectedFormats = () => els.formats.filter((input) => input.checked).map((input) => input.value);

function setFeedback(text, bad = false) {
  els.feedback.textContent = text;
  els.feedback.classList.toggle('bad', bad);
}

function refreshHero() {
  const formats = selectedFormats();
  const linkCount = readLinksFromText(els.links.value).length;
  const busy = jobsCache.some((job) => job.status === 'running');
  els.download.classList.toggle('busy', busy);

  if (usePage) {
    const noun = currentDoc.info.kind === 'presentation' ? 'presentation' : 'document';
    els.downloadLabel.textContent = `Download this ${noun}`;
    els.heroSub.textContent = currentDoc.title;
    els.download.disabled = !formats.length;
  } else {
    els.downloadLabel.textContent =
      linkCount > 1 ? `Download ${linkCount} documents` : linkCount === 1 ? 'Download 1 document' : 'Download from links';
    els.heroSub.textContent = linkCount ? 'Saved one after another to Downloads' : 'Paste Scribd or Studocu links below to start';
    els.download.disabled = !formats.length || !linkCount;
  }
  if (!formats.length) els.heroSub.textContent = 'Turn on at least one format below';
  els.linksCount.textContent = linkCount ? `${linkCount} link${linkCount === 1 ? '' : 's'}` : '';
}

function setIcon(svg, path) {
  svg.replaceChildren();
  const element = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  element.setAttribute('d', path);
  svg.append(element);
}

function setMode(page) {
  usePage = page && Boolean(currentDoc);
  els.linksCard.classList.toggle('open', !usePage);
  els.linksCard.setAttribute('aria-hidden', String(usePage));
  els.toggle.hidden = !currentDoc;
  els.toggle.setAttribute('aria-expanded', String(!usePage));
  if (usePage) {
    setIcon(els.toggleIcon, ICONS.link);
    els.toggleTitle.textContent = 'Paste other links';
    els.toggleSub.textContent = 'Bulk download many documents at once';
  } else {
    setIcon(els.toggleIcon, ICONS.page);
    els.toggleTitle.textContent = 'Back to this page';
    els.toggleSub.textContent = 'Download the document open in this tab';
    setTimeout(() => els.links.focus(), 50);
  }
  setFeedback('');
  refreshHero();
}

function titleFromTab(tab, info) {
  const cleaned = (tab.title || '')
    .replace(/\s*[|–—-]\s*(Scribd|Studocu)\s*$/i, '')
    .replace(/\s*\|\s*PDF.*$/i, '')
    .trim();
  if (cleaned && !/^(scribd|studocu)$/i.test(cleaned)) return cleaned;
  return info.slug ? info.slug.replace(/[-_]+/g, ' ') : `Document ${info.docId}`;
}

// ---------------------------------------------------------------- jobs list

function iconButton(kind, label, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon-button';
  button.title = label;
  button.setAttribute('aria-label', label);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  setIcon(svg, ICONS[kind]);
  button.append(svg);
  button.addEventListener('click', onClick);
  return button;
}

function statusText(job) {
  const formats = Object.keys(FORMAT_NAMES)
    .filter((format) => job.formats.includes(format))
    .map((format) => FORMAT_NAMES[format])
    .join(', ');
  switch (job.status) {
    case 'queued':
      return `Waiting · ${formats}`;
    case 'running':
      if (job.total && job.step === 'Downloading pages') return `Page ${job.page} of ${job.total}`;
      return `${job.step || 'Starting'}…`;
    case 'done': {
      const pages = `${job.total} page${job.total === 1 ? '' : 's'}`;
      return job.warning ? `✓ Saved · ${pages} · ${job.warning}` : `✓ Saved · ${pages} · ${formats}`;
    }
    case 'cancelled':
      return 'Cancelled';
    default:
      return job.error || 'Something went wrong.';
  }
}

function renderJob(job) {
  const item = document.createElement('li');
  item.className = `job ${job.status}`;

  const title = document.createElement('div');
  title.className = 'job-title';
  title.textContent = job.title || job.name;
  title.title = job.displayUrl || '';

  const status = document.createElement('div');
  status.className = 'job-status';
  status.textContent = statusText(job);

  const actions = document.createElement('div');
  actions.className = 'job-actions';
  if (job.status === 'queued' || job.status === 'running') {
    actions.append(iconButton('cancel', 'Cancel', () => send({ type: 'cancel', id: job.id })));
  } else {
    if (job.status === 'done' && job.files?.length) {
      actions.append(iconButton('folder', 'Show in folder', () => chrome.downloads.show(job.files[0].downloadId)));
    } else {
      actions.append(iconButton('retry', 'Try again', () => send({ type: 'retry', id: job.id })));
    }
    actions.append(iconButton('remove', 'Remove from list', () => send({ type: 'remove', id: job.id })));
  }
  item.append(title, actions, status);

  if (job.status === 'running') {
    const bar = document.createElement('div');
    bar.className = 'bar';
    const fill = document.createElement('i');
    const known = job.total > 0 && job.step === 'Downloading pages';
    bar.setAttribute('role', 'progressbar');
    if (known) {
      fill.style.width = `${Math.max(4, (100 * job.page) / job.total)}%`;
      bar.setAttribute('aria-valuemin', '0');
      bar.setAttribute('aria-valuemax', String(job.total));
      bar.setAttribute('aria-valuenow', String(job.page));
    } else {
      bar.classList.add('busy');
    }
    bar.append(fill);
    item.append(bar);
  }
  return item;
}

function renderJobs(jobs) {
  jobsCache = jobs || [];
  const list = [...jobsCache].reverse(); // newest first
  els.queue.hidden = !list.length;
  els.clear.hidden = !list.some((job) => !['queued', 'running'].includes(job.status));
  els.jobs.replaceChildren(...list.map(renderJob));
  refreshHero();
}

// ---------------------------------------------------------------- actions

function explainInvalid(invalid) {
  if (!invalid.length) return '';
  const reason = invalid.map(unsupportedReason).find(Boolean);
  if (reason) return reason;
  return invalid.length === 1
    ? 'One link is not a Scribd or Studocu document link.'
    : `${invalid.length} links are not Scribd or Studocu document links.`;
}

async function startDownload() {
  const formats = normalizeFormats(selectedFormats());
  const urls = usePage ? [currentDoc.url] : readLinksFromText(els.links.value);
  if (!urls.length) return;

  els.download.disabled = true;
  try {
    const result = await send({ type: 'enqueue', urls, formats });
    if (result?.error) throw new Error(result.error);

    const notes = [];
    if (result.added) notes.push(result.added === 1 ? 'Download started.' : `${result.added} downloads added.`);
    if (result.duplicates) notes.push(`${result.duplicates} already in the list.`);
    const invalid = explainInvalid(result.invalid);
    if (invalid) notes.push(invalid);
    setFeedback(notes.join(' '), !result.added);
    if (!usePage) els.links.value = result.invalid.join('\n');
  } catch (error) {
    setFeedback(`Could not start: ${error.message}`, true);
  }
  refreshHero();
}

async function setupPromo() {
  const { promoHidden } = await chrome.storage.local.get('promoHidden');
  els.promo.hidden = Boolean(promoHidden);
  const hide = (forever) => {
    els.promo.hidden = true;
    // "Maybe later" hides it for this popup only; the close button and starring hide it for good.
    if (forever) chrome.storage.local.set({ promoHidden: true });
  };
  $('promo-star').addEventListener('click', () => {
    chrome.tabs.create({ url: REPO_URL });
    hide(true);
  });
  $('promo-later').addEventListener('click', () => hide(false));
  $('promo-close').addEventListener('click', () => hide(true));
  $('promo-report').addEventListener('click', () => chrome.tabs.create({ url: `${REPO_URL}/issues/new` }));
}

async function init() {
  els.version.textContent = `v${chrome.runtime.getManifest().version}`;
  const [{ formats }, session, tabs] = await Promise.all([
    chrome.storage.local.get('formats'),
    chrome.storage.session.get('jobs'),
    chrome.tabs.query({ active: true, currentWindow: true }),
  ]);

  const saved = normalizeFormats(formats);
  for (const input of els.formats) input.checked = saved.includes(input.value);

  // popup.html?url=...&title=... previews the popup for a given page.
  const preview = new URLSearchParams(location.search);
  const tab = preview.get('url') ? { url: preview.get('url'), title: preview.get('title') || '' } : tabs[0];
  const info = tab?.url ? parseDocumentUrl(tab.url) : null;
  if (info) currentDoc = { url: tab.url, info, title: titleFromTab(tab, info) };

  // Turn off transitions for the first paint so the links box does not animate open.
  els.linksCard.style.transition = 'none';
  setMode(Boolean(currentDoc));
  requestAnimationFrame(() => els.linksCard.style.removeProperty('transition'));
  renderJobs(session.jobs);
  setupPromo();

  for (const input of els.formats) {
    input.addEventListener('change', () => {
      chrome.storage.local.set({ formats: selectedFormats() });
      refreshHero();
    });
  }
  els.links.addEventListener('input', () => {
    setFeedback('');
    refreshHero();
  });
  els.links.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !els.download.disabled) startDownload();
  });
  els.toggle.addEventListener('click', () => setMode(!usePage));
  els.download.addEventListener('click', startDownload);
  els.clear.addEventListener('click', () => send({ type: 'clear-finished' }));

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes.jobs) renderJobs(changes.jobs.newValue);
  });
}

init();

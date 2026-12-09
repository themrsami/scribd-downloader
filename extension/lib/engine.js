// Runs one document: opens it in a background tab, loads the pages, prints
// each page to exactly one PDF sheet and/or reads its text and images.
//
// Scribd: the /embeds/<id>/content viewer, pages loaded in batches of 8.
// Studocu: the document page itself, one page at a time; only pages Studocu
// sends to this browser are saved, the rest are reported as locked.
//
// Polling is done from here (the service worker), not with timers inside
// the page: Chrome throttles timers in background tabs heavily.

import { PDFDocument } from '../vendor/pdf-lib.esm.min.js';
import { classifyLoadFailure } from './diagnostics.js';
import {
  checkBatch,
  extractPages,
  failureInfo,
  isolatePage,
  pageInfo,
  preparePage,
  releaseBatch,
  startBatch,
} from './page-scripts.js';
import {
  studocuCloneReady,
  studocuClonePage,
  studocuInfo,
  studocuIsolate,
  studocuLoadPage,
  studocuPrepare,
  studocuRemoveClone,
} from './studocu-scripts.js';

export class CancelledError extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'CancelledError';
  }
}

const BATCH_SIZE = 8;
const READY_TIMEOUT_MS = 45_000;
const PAGE_TIMEOUT_MS = 60_000;
const TAB_LOAD_TIMEOUT_MS = 60_000;
const STUDOCU_PAGE_WAIT_MS = 8_000; // a page Studocu sends usually appears in 1-2 s
const STUDOCU_LOCKED_WAIT_MS = 1_200; // once pages stop arriving, check the rest quickly

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function waitForTabLoad(tabId) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(), TAB_LOAD_TIMEOUT_MS);
    const done = (error) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      if (error) reject(error);
      else resolve();
    };
    const onUpdated = (id, change) => {
      if (id === tabId && change.status === 'complete') done();
    };
    const onRemoved = (id) => {
      if (id === tabId) done(new CancelledError());
    };
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.get(tabId).then(
      (tab) => {
        if (tab.status === 'complete') done();
      },
      () => {}
    );
  });
}

const PRINT_OPTIONS = {
  landscape: false,
  displayHeaderFooter: false,
  printBackground: true,
  scale: 1,
  marginTop: 0,
  marginBottom: 0,
  marginLeft: 0,
  marginRight: 0,
  preferCSSPageSize: true,
  pageRanges: '1',
  transferMode: 'ReturnAsBase64',
};

async function mergePdf(pdfPages, checkCancel) {
  const merged = await PDFDocument.create();
  for (const bytes of pdfPages) {
    checkCancel();
    const source = await PDFDocument.load(bytes);
    const [copied] = await merged.copyPages(source, [0]);
    merged.addPage(copied);
  }
  return merged.save();
}

/**
 * job: { site, openUrl (or embedUrl), formats }
 * Returns { pdf: Uint8Array | null, pages, pageCount, totalPages, lockedPages }.
 */
export async function exportDocument(job, { isCancelled = () => false, onProgress = () => {} } = {}) {
  let detached = false;
  let tabId = null;
  const target = () => ({ tabId });
  const onDetach = (source) => {
    if (source.tabId === tabId) detached = true;
  };
  const checkCancel = () => {
    if (detached || isCancelled()) throw new CancelledError();
  };
  const send = (method, params = {}) => chrome.debugger.sendCommand(target(), method, params);
  async function evaluate(fn, ...args) {
    checkCancel();
    const expression = `(${fn.toString()})(${args.map((arg) => JSON.stringify(arg)).join(',')})`;
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'Page script failed');
    }
    return result.result?.value;
  }
  async function printPage(size) {
    await send('Emulation.setEmulatedMedia', { media: 'print' });
    const printed = await send('Page.printToPDF', {
      ...PRINT_OPTIONS,
      paperWidth: size.width / 96,
      paperHeight: size.height / 96,
    });
    await send('Emulation.setEmulatedMedia', { media: '' });
    checkCancel();
    return base64ToBytes(printed.data);
  }
  /** Poll a page check until its count is stable on two reads. */
  async function waitForCount(check) {
    let info = { count: 0 };
    let last = -1;
    let stable = 0;
    const readyBy = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < readyBy) {
      info = (await evaluate(check).catch(() => null)) || { count: 0 };
      if (info.count > 0 && info.count === last) {
        if (++stable >= 2) break;
      } else stable = 0;
      last = info.count;
      await sleep(300);
    }
    return info;
  }
  async function failWithReason(site) {
    const page = (await evaluate(failureInfo).catch(() => null)) || {};
    const reason = classifyLoadFailure(page.title, page.body, page.url);
    if (site === 'studocu' && reason.code === 'no-pages') {
      throw new Error('Studocu did not show any pages for this document. Open it in a tab to check it loads, then try again.');
    }
    throw new Error(reason.message.replace(/Scribd/g, site === 'studocu' ? 'Studocu' : 'Scribd'));
  }

  const ctx = { job, evaluate, send, printPage, waitForCount, failWithReason, checkCancel, onProgress };

  try {
    const tab = await chrome.tabs.create({ url: job.openUrl || job.embedUrl, active: false });
    tabId = tab.id;
    await waitForTabLoad(tabId);
    checkCancel();

    chrome.debugger.onDetach.addListener(onDetach);
    await chrome.debugger.attach(target(), '1.3');
    // Keep the hidden tab running at full speed.
    await send('Page.enable').catch(() => {});
    await send('Page.setWebLifecycleState', { state: 'active' }).catch(() => {});
    await send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    onProgress({ step: 'Opening document' });

    return job.site === 'studocu' ? await exportStudocu(ctx) : await exportScribd(ctx);
  } finally {
    chrome.debugger.onDetach.removeListener(onDetach);
    if (tabId !== null) {
      if (!detached) await chrome.debugger.detach(target()).catch(() => {});
      await chrome.tabs.remove(tabId).catch(() => {});
    }
  }
}

// ---------------------------------------------------------------- Scribd

async function exportScribd({ job, evaluate, send, printPage, waitForCount, failWithReason, checkCancel, onProgress }) {
  const wantsPdf = job.formats.includes('pdf');
  const wantsContent = job.formats.includes('txt') || job.formats.includes('docx');

  const info = await waitForCount(pageInfo);
  if (!info.count || !info.hasManager) await failWithReason('scribd');

  // Render pages at their original width, so the PDF has the original paper size.
  const viewportWidth = Math.round(Math.min(1800, Math.max(800, (info.maxWidth || 900) + 80)));
  await send('Emulation.setDeviceMetricsOverride', { width: viewportWidth, height: 1400, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  await evaluate(preparePage);
  await evaluate(() => window.scrollTo(0, 0));

  const total = info.count;
  const pdfPages = [];
  const pages = [];
  onProgress({ step: 'Downloading pages', page: 0, total });

  for (let start = 1; start <= total; start += BATCH_SIZE) {
    const numbers = [];
    for (let n = start; n < start + BATCH_SIZE && n <= total; n++) numbers.push(n);

    const started = await evaluate(startBatch, numbers);
    if (!started?.supported) throw new Error('This Scribd viewer is not supported. Try again later.');
    if (started.failed.length) {
      throw new Error(`Page ${started.failed[0].pageNum} could not be loaded (${started.failed[0].reason}).`);
    }

    const deadline = Date.now() + PAGE_TIMEOUT_MS;
    for (;;) {
      const state = await evaluate(checkBatch, numbers);
      if (state.ready.length === numbers.length && state.fonts) break;
      if (Date.now() > deadline) {
        const missing = numbers.filter((n) => !state.ready.includes(n));
        if (missing.length) throw new Error(`Page ${missing[0]} did not load in time. Check your connection and try again.`);
        break;
      }
      await sleep(150);
    }
    await sleep(120); // let the last images paint

    if (wantsContent) {
      await send('Emulation.setEmulatedMedia', { media: '' });
      pages.push(...(await evaluate(extractPages, numbers)));
    }
    if (wantsPdf) {
      for (const pageNum of numbers) {
        const size = await evaluate(isolatePage, pageNum);
        if (!size) continue;
        pdfPages.push(await printPage(size));
        onProgress({ step: 'Downloading pages', page: pageNum, total });
      }
    } else {
      onProgress({ step: 'Downloading pages', page: numbers[numbers.length - 1], total });
    }

    await evaluate(releaseBatch, numbers);
    await send('HeapProfiler.collectGarbage').catch(() => {});
  }

  let pdf = null;
  if (wantsPdf) {
    if (!pdfPages.length) throw new Error('No pages could be printed.');
    onProgress({ step: 'Building PDF' });
    pdf = await mergePdf(pdfPages, checkCancel);
  }
  return { pdf, pages, pageCount: total, totalPages: total, lockedPages: 0 };
}

// ---------------------------------------------------------------- Studocu

async function exportStudocu({ job, evaluate, send, printPage, waitForCount, failWithReason, checkCancel, onProgress }) {
  const wantsPdf = job.formats.includes('pdf');
  const wantsContent = job.formats.includes('txt') || job.formats.includes('docx');

  const info = await waitForCount(studocuInfo);
  if (!info.count) await failWithReason('studocu');

  await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 1400, deviceScaleFactor: 1, mobile: false });
  await evaluate(studocuPrepare);

  const total = info.count;
  const pdfPages = [];
  const pages = [];
  let saved = 0;
  let locked = 0;
  let misses = 0;
  onProgress({ step: 'Downloading pages', page: 0, total });

  for (let index = 0; index < total; index++) {
    const pageNum = index + 1;
    // Scroll the page into view and wait for Studocu to fill it in.
    const deadline = Date.now() + (misses >= 2 ? STUDOCU_LOCKED_WAIT_MS : STUDOCU_PAGE_WAIT_MS);
    let state;
    for (;;) {
      state = await evaluate(studocuLoadPage, index);
      if (state.loaded || state.locked || !state.exists || Date.now() > deadline) break;
      await sleep(200);
    }
    if (!state.loaded) {
      locked += 1;
      misses += 1;
      onProgress({ step: 'Downloading pages', page: pageNum, total });
      continue;
    }
    misses = 0;

    const size = await evaluate(studocuClonePage, index, pageNum);
    if (!size) {
      locked += 1;
      continue;
    }
    const readyBy = Date.now() + 15_000;
    while (!(await evaluate(studocuCloneReady, pageNum)) && Date.now() < readyBy) await sleep(150);
    await sleep(80);

    if (wantsContent) {
      await send('Emulation.setEmulatedMedia', { media: '' });
      const [page] = await evaluate(extractPages, [pageNum], 'sdl-page-');
      pages.push(page);
    }
    if (wantsPdf) {
      await evaluate(studocuIsolate, pageNum);
      pdfPages.push(await printPage(size));
    }
    await evaluate(studocuRemoveClone, pageNum);
    saved += 1;
    onProgress({ step: 'Downloading pages', page: pageNum, total });
  }

  if (!saved) {
    throw new Error('Studocu did not show any pages of this document to this browser. If it needs Premium, sign in to Studocu in Chrome first.');
  }

  let pdf = null;
  if (wantsPdf) {
    onProgress({ step: 'Building PDF' });
    pdf = await mergePdf(pdfPages, checkCancel);
  }
  return { pdf, pages, pageCount: saved, totalPages: total, lockedPages: locked };
}

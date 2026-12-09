// Runs one document: opens its embed page in a background tab, loads the
// pages in small batches, prints each page to exactly one PDF sheet and/or
// reads its text and images, then frees the batch.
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
    chrome.tabs.get(tabId).then((tab) => {
      if (tab.status === 'complete') done();
    }, () => {});
  });
}

/**
 * job: { embedUrl, formats }
 * Returns { pdf: Uint8Array | null, pages: extracted pages, pageCount }.
 */
export async function exportDocument(job, { isCancelled = () => false, onProgress = () => {} } = {}) {
  const wantsPdf = job.formats.includes('pdf');
  const wantsContent = job.formats.includes('txt') || job.formats.includes('docx');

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

  try {
    const tab = await chrome.tabs.create({ url: job.embedUrl, active: false });
    tabId = tab.id;
    await waitForTabLoad(tabId);
    checkCancel();

    chrome.debugger.onDetach.addListener(onDetach);
    await chrome.debugger.attach(target(), '1.3');
    // Keep the hidden tab running at full speed.
    await send('Page.enable').catch(() => {});
    await send('Page.setWebLifecycleState', { state: 'active' }).catch(() => {});
    await send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});

    // Wait for the viewer to know its pages (count stable on two checks).
    onProgress({ step: 'Opening document' });
    let info = { count: 0 };
    let last = -1;
    let stable = 0;
    const readyBy = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < readyBy) {
      info = (await evaluate(pageInfo).catch(() => null)) || { count: 0 };
      if (info.count > 0 && info.count === last) {
        if (++stable >= 2) break;
      } else stable = 0;
      last = info.count;
      await sleep(300);
    }
    if (!info.count || !info.hasManager) {
      const page = (await evaluate(failureInfo).catch(() => null)) || {};
      throw new Error(classifyLoadFailure(page.title, page.body, page.url).message);
    }

    // Render pages at their original width, so the PDF has the original paper size.
    const viewportWidth = Math.round(Math.min(1800, Math.max(800, (info.maxWidth || 900) + 80)));
    await send('Emulation.setDeviceMetricsOverride', {
      width: viewportWidth,
      height: 1400,
      deviceScaleFactor: 1,
      mobile: false,
    });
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

      // Wait until every page in the batch has its content and images.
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
          await send('Emulation.setEmulatedMedia', { media: 'print' });
          const printed = await send('Page.printToPDF', {
            landscape: false,
            displayHeaderFooter: false,
            printBackground: true,
            scale: 1,
            paperWidth: size.width / 96,
            paperHeight: size.height / 96,
            marginTop: 0,
            marginBottom: 0,
            marginLeft: 0,
            marginRight: 0,
            preferCSSPageSize: true,
            pageRanges: '1',
            transferMode: 'ReturnAsBase64',
          });
          checkCancel();
          pdfPages.push(base64ToBytes(printed.data));
          onProgress({ step: 'Downloading pages', page: pageNum, total });
        }
        await send('Emulation.setEmulatedMedia', { media: '' });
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
      const merged = await PDFDocument.create();
      for (const bytes of pdfPages) {
        checkCancel();
        const source = await PDFDocument.load(bytes);
        const [copied] = await merged.copyPages(source, [0]);
        merged.addPage(copied);
      }
      pdf = await merged.save();
    }

    return { pdf, pages, pageCount: total };
  } finally {
    chrome.debugger.onDetach.removeListener(onDetach);
    if (tabId !== null) {
      if (!detached) await chrome.debugger.detach(target()).catch(() => {});
      await chrome.tabs.remove(tabId).catch(() => {});
    }
  }
}

// Functions that run inside the Scribd embed page (through the debugger's
// Runtime.evaluate). Each one is self-contained: it is sent as source text,
// so it must not use anything from this module's scope.
//
// The embed viewer exposes window.docManager.pages[n] (1-based) with
// load(), display(), turnOnImages(), remove() and innerPageElem, and renders
// each page into #outer_page_<n>.

export function pageInfo() {
  const manager = window.docManager;
  const managed = manager && manager.pages ? Object.values(manager.pages).filter(Boolean) : [];
  const outer = document.querySelectorAll('.outer_page').length;
  return {
    count: Math.max(outer, managed.length),
    hasManager: managed.length > 0,
    maxWidth: Math.max(0, ...managed.map((page) => Number(page.origWidth) || 0)),
  };
}

export function failureInfo() {
  return {
    title: document.title || '',
    body: document.body ? document.body.innerText.slice(0, 4000) : '',
    url: location.href,
  };
}

export function preparePage() {
  const close = [
    '[class*="cookie"] [class*="close"]',
    '[class*="cookie"] [class*="dismiss"]',
    '[class*="consent"] [class*="close"]',
    '[class*="consent"] [class*="dismiss"]',
    'button[aria-label="Close"]',
    'button[aria-label="Dismiss"]',
  ];
  for (const selector of close) {
    try {
      document.querySelectorAll(selector).forEach((button) => button.click());
    } catch {}
  }
  const remove = [
    '#onetrust-consent-sdk',
    '#onetrust-banner-sdk',
    '.cc-window',
    '.cc-banner',
    '[class*="osano-cm"]',
    '[id*="osano"]',
    '.toolbar_top',
    '.toolbar_bottom',
  ];
  for (const selector of remove) {
    try {
      document.querySelectorAll(selector).forEach((element) => element.remove());
    } catch {}
  }

  document.querySelectorAll('.document_scroller').forEach((element) => {
    element.setAttribute('data-scribd-print-root', 'true');
    Object.assign(element.style, {
      position: 'static',
      top: 'auto',
      bottom: 'auto',
      left: 'auto',
      right: 'auto',
      overflow: 'visible',
      maxHeight: 'none',
      height: 'auto',
      margin: '0',
      padding: '0',
    });
  });

  document.getElementById('scribd-dl-print-styles')?.remove();
  const style = document.createElement('style');
  style.id = 'scribd-dl-print-styles';
  style.textContent = `
    [class*="cookie"], [class*="Cookie"], [class*="consent"], [class*="Consent"], [class*="gdpr"],
    [id*="cookie"], [id*="consent"], [class*="osano-cm"], [id*="osano"] { display: none !important; }
    [data-scribd-print-root="true"], .document_scroller {
      position: static !important; inset: auto !important; overflow: visible !important;
      height: auto !important; max-height: none !important; margin: 0 !important; padding: 0 !important;
    }
    @media print {
      html, body { margin: 0 !important; padding: 0 !important;
        -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      .toolbar_top, .toolbar_bottom { display: none !important; }
      mjx-container, .MathJax, .katex, math, svg { visibility: visible !important; overflow: visible !important; }
    }`;
  document.head.appendChild(style);
  return true;
}

/** Ask the viewer to load these pages. */
export function startBatch(pageNumbers) {
  const manager = window.docManager;
  if (!manager || !manager.pages) return { supported: false };
  const failed = [];
  for (const pageNum of pageNumbers) {
    const page = manager.pages[pageNum];
    if (!page) {
      failed.push({ pageNum, reason: 'page object missing' });
      continue;
    }
    try {
      if (!page.innerPageElem && !page.loadHasStarted) page.load();
    } catch (error) {
      failed.push({ pageNum, reason: String(error) });
    }
  }
  return { supported: true, failed };
}

/** Which of these pages are loaded, shown and have all their images. */
export function checkBatch(pageNumbers) {
  const manager = window.docManager;
  const ready = [];
  for (const pageNum of pageNumbers) {
    const page = manager && manager.pages ? manager.pages[pageNum] : null;
    if (!page || !page.innerPageElem) continue;
    try {
      page.display();
      if (!page._imagesTurnedOn) page.turnOnImages();
    } catch {}
    const images = Array.from(page.innerPageElem.querySelectorAll('img'));
    if (images.every((image) => image.complete)) ready.push(pageNum);
  }
  const fonts = document.fonts ? document.fonts.status === 'loaded' : true;
  return { ready, fonts };
}

/** Free printed pages so long documents do not use too much memory. */
export function releaseBatch(pageNumbers) {
  const manager = window.docManager;
  if (!manager || !manager.pages) return;
  for (const pageNum of pageNumbers) {
    const page = manager.pages[pageNum];
    if (!page) continue;
    try {
      page.remove();
    } catch {
      document.querySelector(`#outer_page_${pageNum} .newpage`)?.remove();
    }
  }
}

/** Make the print layout show only this page, at its exact size. */
export function isolatePage(pageNum) {
  const target = document.getElementById(`outer_page_${pageNum}`);
  if (!target) return null;
  document.getElementById('scribd-dl-isolate')?.remove();
  document.querySelectorAll('[data-scribd-dl-target]').forEach((page) => page.removeAttribute('data-scribd-dl-target'));
  const rect = target.getBoundingClientRect();
  const width = Math.ceil(rect.width);
  const height = Math.ceil(rect.height);
  if (!width || !height) return null;
  target.setAttribute('data-scribd-dl-target', 'true');
  const style = document.createElement('style');
  style.id = 'scribd-dl-isolate';
  style.textContent = `
    @page { size: ${width}px ${height}px; margin: 0; }
    @media print {
      html, body {
        width: ${width}px !important; height: ${height}px !important;
        min-width: ${width}px !important; min-height: ${height}px !important;
        max-width: ${width}px !important; max-height: ${height}px !important;
        margin: 0 !important; padding: 0 !important; overflow: hidden !important;
      }
      .outer_page { display: none !important; }
      .outer_page[data-scribd-dl-target="true"] {
        display: block !important; visibility: visible !important; position: absolute !important;
        top: 0 !important; left: 0 !important; right: auto !important; bottom: auto !important;
        width: ${width}px !important; height: ${height}px !important;
        min-width: 0 !important; min-height: 0 !important; max-width: none !important; max-height: none !important;
        margin: 0 !important; padding: 0 !important; transform: none !important;
        break-before: auto !important; break-after: auto !important; break-inside: auto !important;
        overflow: hidden !important;
      }
    }`;
  document.head.appendChild(style);
  return { width, height };
}

/**
 * Read text runs and images of loaded pages, in the CSS pixel space of each
 * page box (#outer_page_<n> on Scribd, #sdl-page-<n> for Studocu copies; 1px = 0.75pt).
 */
export function extractPages(pageNumbers, idPrefix = 'outer_page_') {
  const scaleCache = new Map();
  const measure = document.createElement('canvas').getContext('2d');

  function ownScale(element) {
    const transform = getComputedStyle(element).transform;
    if (!transform || transform === 'none') return 1;
    const match = transform.match(/matrix(3d)?\(([^)]+)\)/);
    if (!match) return 1;
    const values = match[2].split(',').map(parseFloat);
    return Math.hypot(values[0], values[1]) || 1;
  }
  function cumulativeScale(element, root) {
    if (!element || element === root.parentElement) return 1;
    if (scaleCache.has(element)) return scaleCache.get(element);
    const scale = ownScale(element) * cumulativeScale(element.parentElement, root);
    scaleCache.set(element, scale);
    return scale;
  }
  function fontName(fontFamily) {
    const names = fontFamily
      .split(',')
      .map((name) => name.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean);
    return names.find((name) => !/^ff[0-9a-z]+$/i.test(name)) || names[0] || '';
  }
  function layerZ(element) {
    const layer = element.closest('.text_layer, .image_layer');
    return layer ? parseInt(getComputedStyle(layer).zIndex, 10) || 0 : 0;
  }
  function clipFractions(image) {
    const clip = getComputedStyle(image).clip;
    const width = image.offsetWidth;
    const height = image.offsetHeight;
    const crop = { top: 0, right: 1, bottom: 1, left: 0 };
    const match = clip && clip.match(/rect\(([^)]+)\)/);
    if (!match || !width || !height) return crop;
    const parts = match[1].split(/[,\s]+/).filter(Boolean);
    if (parts.length !== 4) return crop;
    const value = (part, fallback, total) =>
      part === 'auto' ? fallback : Math.min(1, Math.max(0, parseFloat(part) / total));
    crop.top = value(parts[0], 0, height);
    crop.right = value(parts[1], 1, width);
    crop.bottom = value(parts[2], 1, height);
    crop.left = value(parts[3], 0, width);
    return crop;
  }

  return pageNumbers.map((pageNum) => {
    const outer = document.getElementById(`${idPrefix}${pageNum}`);
    if (!outer) return { pageNum, width: 0, height: 0, runs: [], images: [] };
    const base = outer.getBoundingClientRect();
    const textRoots = outer.querySelectorAll('.text_layer');
    const roots = textRoots.length ? Array.from(textRoots) : [outer];
    const runs = [];

    for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const text = node.textContent;
        if (!text) continue;
        const parent = node.parentElement;
        const style = getComputedStyle(parent);
        if (style.visibility === 'hidden' || style.display === 'none') continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;

        const scale = cumulativeScale(parent, outer);
        const size = parseFloat(style.fontSize) * scale;
        const weight = parseInt(style.fontWeight, 10) || 400;
        const family = fontName(style.fontFamily);

        let visibleWidth = 0;
        let fallbackWidth = 0;
        let visibleLeft = 0;
        measure.font = `${style.fontStyle} ${weight} ${size}px "${family}"`;
        const spaceWidth = measure.measureText(' ').width;
        const trimmed = text.replace(/\s+$/, '');
        const lead = trimmed.length - trimmed.replace(/^\s+/, '').length;
        if (trimmed.length > lead) {
          const visibleRange = document.createRange();
          visibleRange.setStart(node, lead);
          visibleRange.setEnd(node, trimmed.length);
          const visibleRect = visibleRange.getBoundingClientRect();
          visibleWidth = visibleRect.width;
          visibleLeft = visibleRect.left - base.left;
          fallbackWidth = measure.measureText(trimmed.slice(lead).replace(/ /g, ' ')).width;
        }

        runs.push({
          text,
          vx: visibleLeft,
          vw: visibleWidth,
          fw: fallbackWidth,
          sw: spaceWidth,
          x: rect.left - base.left,
          y: rect.top - base.top,
          w: rect.width,
          size,
          color: style.color,
          font: family,
          bold: weight >= 600 || /bold|black|heavy/i.test(family),
          italic: style.fontStyle !== 'normal' || /italic|oblique/i.test(family),
          spacing: (parseFloat(style.letterSpacing) || 0) * scale,
          z: layerZ(parent),
        });
      }
    }

    const images = Array.from(outer.querySelectorAll('img'))
      .map((image) => {
        const rect = image.getBoundingClientRect();
        const crop = clipFractions(image);
        const left = Math.max(rect.left + crop.left * rect.width, base.left);
        const right = Math.min(rect.left + crop.right * rect.width, base.right);
        const top = Math.max(rect.top + crop.top * rect.height, base.top);
        const bottom = Math.min(rect.top + crop.bottom * rect.height, base.bottom);
        return {
          src: image.currentSrc || image.src || '',
          x: left - base.left,
          y: top - base.top,
          w: right - left,
          h: bottom - top,
          z: layerZ(image),
          crop:
            rect.width && rect.height
              ? {
                  left: (left - rect.left) / rect.width,
                  top: (top - rect.top) / rect.height,
                  right: (rect.right - right) / rect.width,
                  bottom: (rect.bottom - bottom) / rect.height,
                }
              : null,
        };
      })
      .filter((image) => image.src && image.w >= 1 && image.h >= 1 && image.w * image.h >= 16);

    return { pageNum, width: base.width, height: base.height, runs, images };
  });
}

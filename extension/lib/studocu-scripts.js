// Functions that run inside a Studocu document page (through the debugger's
// Runtime.evaluate). Each one is self-contained: it is sent as source text.
//
// Studocu renders each page as HTML: #page-container > [data-page-index] >
// .pf (one page) > .pc (its content: a background image and positioned
// text). Styles are scoped under .p2hv. A page's .pc only appears once
// Studocu has sent it to this viewer; pages it does not send (for example
// Premium-only pages) stay empty and are reported as locked, never forced.
//
// To print or read one page without the site around it, the page is copied
// into #sdl-root at 4/3 scale (pdf2htmlEX sizes are in points; 4/3 gives CSS
// pixels, so an A4 page prints as A4).

export function studocuInfo() {
  const pages = document.querySelectorAll('#page-container > [data-page-index]');
  return { count: pages.length };
}

export function studocuPrepare() {
  // The extension's own Download button is added to this tab too; keep it out of the files.
  document.querySelectorAll('[data-scribd-downloader]').forEach((el) => el.remove());
  document.getElementById('sdl-style')?.remove();
  const style = document.createElement('style');
  style.id = 'sdl-style';
  style.textContent = `
    #sdl-root { position: absolute; left: -100000px; top: 0; }
    #sdl-root .sdl-page { position: relative; overflow: hidden; background: #fff; }
    #sdl-root .sdl-page > .pf {
      position: absolute !important; top: 0; left: 0; margin: 0 !important;
      box-shadow: none !important; transform-origin: 0 0;
    }
    @media print {
      html, body {
        margin: 0 !important; padding: 0 !important; background: #fff !important;
        height: auto !important; overflow: visible !important;
        -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important;
      }
      html > *:not(head):not(body), body > *:not(#sdl-root) { display: none !important; }
      #sdl-root { position: static !important; }
      #sdl-root .sdl-page { display: none !important; }
      #sdl-root .sdl-page[data-sdl-target] { display: block !important; }
    }`;
  document.head.appendChild(style);
  if (!document.getElementById('sdl-root')) {
    const root = document.createElement('div');
    root.id = 'sdl-root';
    root.className = 'p2hv';
    document.body.appendChild(root);
  }
  return true;
}

/**
 * Scroll a page into view so Studocu loads it; report whether it is ready.
 * Pages beyond the free preview arrive as a pre-blurred picture
 * (/pages/blurred/...) with no page content: those are reported as locked.
 */
export function studocuLoadPage(index) {
  const wrapper = document.querySelectorAll('#page-container > [data-page-index]')[index];
  if (!wrapper) return { exists: false, loaded: false };
  wrapper.scrollIntoView({ block: 'center' });
  const content = wrapper.querySelector('.pc');
  if (!content) {
    const blurred = Array.from(wrapper.querySelectorAll('img')).some((image) => /\/blurred\//.test(image.src));
    return { exists: true, loaded: false, locked: blurred };
  }
  const images = Array.from(content.querySelectorAll('img'));
  const fonts = document.fonts ? document.fonts.status === 'loaded' : true;
  return { exists: true, loaded: images.every((image) => image.complete) && fonts };
}

/** Copy page `index` into the print area as #sdl-page-<pageNum>. */
export function studocuClonePage(index, pageNum) {
  const wrapper = document.querySelectorAll('#page-container > [data-page-index]')[index];
  const page = wrapper && wrapper.querySelector('.pf');
  const root = document.getElementById('sdl-root');
  if (!page || !root) return null;
  const scale = 4 / 3;
  const width = page.offsetWidth;
  const height = page.offsetHeight;
  if (!width || !height) return null;
  const box = document.createElement('div');
  box.className = 'sdl-page';
  box.id = `sdl-page-${pageNum}`;
  box.style.width = `${Math.ceil(width * scale)}px`;
  box.style.height = `${Math.ceil(height * scale)}px`;
  const copy = page.cloneNode(true);
  copy.style.transform = `scale(${scale})`;
  box.appendChild(copy);
  root.appendChild(box);
  return { width: Math.ceil(width * scale), height: Math.ceil(height * scale) };
}

export function studocuCloneReady(pageNum) {
  const box = document.getElementById(`sdl-page-${pageNum}`);
  if (!box) return false;
  return Array.from(box.querySelectorAll('img')).every((image) => image.complete);
}

/** Print only this copied page, on a sheet of its exact size. */
export function studocuIsolate(pageNum) {
  const box = document.getElementById(`sdl-page-${pageNum}`);
  if (!box) return null;
  document.querySelectorAll('#sdl-root [data-sdl-target]').forEach((el) => el.removeAttribute('data-sdl-target'));
  box.setAttribute('data-sdl-target', 'true');
  const width = parseInt(box.style.width, 10);
  const height = parseInt(box.style.height, 10);
  document.getElementById('sdl-page-size')?.remove();
  const style = document.createElement('style');
  style.id = 'sdl-page-size';
  style.textContent = `@page { size: ${width}px ${height}px; margin: 0; }`;
  document.head.appendChild(style);
  return { width, height };
}

export function studocuRemoveClone(pageNum) {
  document.getElementById(`sdl-page-${pageNum}`)?.remove();
}

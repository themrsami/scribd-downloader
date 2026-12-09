// Adds a floating "Download" button to Scribd and Studocu document pages.
// It hands the page's link to the extension; the download itself runs in the
// background, so this script stays tiny. Styles live in a shadow root so the
// page and the button cannot affect each other.

(() => {
  if (window.__scribdDownloaderButton) return;
  window.__scribdDownloaderButton = true;

  const host = document.createElement('div');
  host.setAttribute('data-scribd-downloader', '');
  host.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483647;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; }
      .wrap {
        display: flex; align-items: center; gap: 6px;
        font: 14px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
        animation: pop .3s cubic-bezier(.2,.8,.2,1);
      }
      @keyframes pop { from { opacity: 0; transform: translateY(8px); } }
      button { font: inherit; cursor: pointer; border: 0; }
      .main {
        position: relative; overflow: hidden; isolation: isolate;
        display: flex; align-items: center; gap: 10px;
        max-width: 340px; padding: 7px 16px 7px 7px; border-radius: 12px;
        background: #c96442; color: #fff;
        box-shadow: 0 1px 2px rgba(110,50,25,.25), 0 6px 18px rgba(41,38,27,.18);
        transition: background .2s, transform .2s cubic-bezier(.2,.8,.2,1);
      }
      .main:hover { background: #b5573a; }
      .main:active { transform: scale(.98); }
      .main:focus-visible, .close:focus-visible { outline: 2px solid #c96442; outline-offset: 2px; }
      .fill {
        position: absolute; inset: 0 auto 0 0; width: 0; z-index: -1;
        background: rgba(255,255,255,.18);
        transition: width .35s cubic-bezier(.2,.8,.2,1);
      }
      .icon {
        flex: none; display: grid; place-items: center; width: 30px; height: 30px; border-radius: 9px;
        background: rgba(255,255,255,.18);
      }
      .icon svg { width: 17px; height: 17px; fill: none; stroke: #fff; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
      .label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        font: 500 15px/1.2 ui-serif, "Iowan Old Style", "Palatino Linotype", Georgia, serif; }
      .busy .icon svg { animation: bob 1.2s ease-in-out infinite; }
      @keyframes bob { 50% { transform: translateY(2px); } }
      .done { background: #3f7a4a; }
      .done:hover { background: #356a3f; }
      .error { background: #faf9f5; color: #b3412e; box-shadow: inset 0 0 0 1px #e5e2d6, 0 6px 18px rgba(41,38,27,.15); }
      .error:hover { background: #f0eee6; }
      .error .icon { background: #f6e9e2; }
      .error .icon svg { stroke: #b3412e; }
      .close {
        display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px;
        background: #faf9f5; color: #6f6c62; font-size: 16px; line-height: 1;
        box-shadow: inset 0 0 0 1px #e5e2d6, 0 2px 8px rgba(41,38,27,.12);
        transition: background .2s, color .2s;
      }
      .close:hover { background: #f0eee6; color: #29261b; }
    </style>
    <div class="wrap">
      <button class="main" type="button" title="Save with Scribd Downloader (works on Studocu too)">
        <span class="fill"></span>
        <span class="icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19h14"/></svg></span>
        <span class="label" role="status">Download</span>
      </button>
      <button class="close" type="button" aria-label="Hide download button" title="Hide">&times;</button>
    </div>
  `;

  const main = root.querySelector('.main');
  const label = root.querySelector('.label');
  const fill = root.querySelector('.fill');
  let jobId = null;
  let busy = false;

  function show(text, state = '', percent = 0) {
    label.textContent = text;
    main.className = `main ${state}`.trim();
    main.title = text;
    fill.style.width = `${percent}%`;
  }

  async function start() {
    if (busy) return;
    busy = true;
    show('Starting…', 'busy');
    try {
      const result = await chrome.runtime.sendMessage({ type: 'enqueue', urls: [location.href], fromPage: true });
      if (result?.error) throw new Error(result.error);
      if (result.added) show('Waiting…', 'busy');
      else if (result.duplicates) show('Already downloading…', 'busy');
      else {
        busy = false;
        show('Not a document page', 'error');
      }
    } catch {
      busy = false;
      // Happens when the extension was reloaded or updated.
      show('Reload the page and try again', 'error');
    }
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type !== 'job-update') return;
    const job = message.job;
    if (jobId && job.id !== jobId && job.status !== 'running') return;
    jobId = job.id;
    if (job.status === 'running') {
      const percent = job.total ? Math.floor((100 * job.page) / job.total) : 0;
      show(
        job.step === 'Downloading pages' ? `Downloading ${percent}%` : `${job.step || 'Starting'}…`,
        'busy',
        job.step === 'Downloading pages' ? percent : 0
      );
    } else if (job.status === 'done') {
      busy = false;
      jobId = null;
      show('Saved to Downloads', 'done');
    } else if (job.status === 'cancelled') {
      busy = false;
      jobId = null;
      show('Download');
    } else if (job.status === 'error') {
      busy = false;
      jobId = null;
      show(`Failed: ${job.error || 'try again'}`, 'error');
    }
  });

  main.addEventListener('click', start);
  root.querySelector('.close').addEventListener('click', () => host.remove());
  document.documentElement.append(host);
})();

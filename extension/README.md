# Scribd Downloader - Chrome extension

The same downloader as [`scribd-downloader.py`](../scribd-downloader.py), as a Chrome extension. No Python, no terminal: open a Scribd document or presentation, or a Studocu document, and click **Download**.

It is not affiliated with Scribd.

## Features

Everything the Python downloader does:

- **PDF, Word and Text** - an exact PDF copy, an editable `.docx`, or plain `.txt`. Pick one or several.
- **One click** - a Download button appears on Scribd and Studocu document pages, and in the toolbar popup.
- **Bulk download** - paste many links at once. Duplicates are skipped, a failed document does not stop the rest.
- **Any Scribd link** - documents (`/document/`), presentations (`/presentation/`), old `/doc/`, `/fullscreen/` and `/mobile/document/` links, embed links (`/embeds/.../content`), locale sites (`de.`, `es.`, `fr.` ...), links without `https://` or a title, and private shared links with `secret_password`. Book and audiobook links get a clear message instead (they are protected ebooks, not page documents).
- **Studocu too** - Studocu document links (`studocu.com/<country>/document/.../<id>`, plus `studocu.vn` and `studocu.id`) work in the popup, in bulk lists and with the page button. Only the pages Studocu shows to your browser are saved: if part of a document is Premium-only and you are not signed in to a Premium account, those pages are skipped and the download says how many.
- **Clear errors** - if a document does not load, it says why: deleted document, "verify you are human" check, blocked network, wrong password, or login page.
- **Progress, cancel and retry** - page-by-page progress in the popup and on the toolbar icon.
- **No login, no server** - everything runs in your own browser. Nothing is sent anywhere except to Scribd.

## Screenshots

| On a Scribd presentation | Bulk download in progress |
|------------------|---------------------------|
| ![Popup on a Scribd document page](screenshots/popup-this-page.png) | ![Bulk download with progress, an error and finished items](screenshots/popup-bulk-progress.png) |

The Download button that appears on Scribd document and presentation pages, after a download:

![In-page button showing "Saved to Downloads"](screenshots/page-button-saved.png)

## Benchmarks

Measured on one Windows 11 machine with Chrome 157. Times depend on your connection, CPU and the document.

| Document | Pages | Formats | Extension | Python downloader |
|----------|------:|---------|----------:|------------------:|
| Resume template | 2 | PDF + Word + Text | 3 s | - |
| Workday course manual | 307 | PDF + Word + Text | 80 s | 160-169 s |
| Presentation (slides) | 24 | PDF + Word + Text | 10 s | - |

The presentation was measured with Chrome 158 (headless) running the extension's download engine.

For the 307-page run the extension spent about 70 s loading and printing the pages and about 10 s building the Word file. Output sizes: PDF 22.5 MB, Word 12.1 MB, Text 0.3 MB.

The extension is faster here mainly because it reuses the browser that is already open instead of starting a new one, and downloads the Word file's images several at a time.

## Install (developer mode)

1. Download or clone this repository.
2. Open `chrome://extensions` in Chrome (or Edge, Brave).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the `extension` folder.
5. Pin **Scribd Downloader** to the toolbar.

Needs Chrome 120 or newer.

## Use

**One document or presentation:** open it on Scribd and click the **Download** button at the bottom right of the page. Or click the toolbar icon, choose the formats, and press the big **Download this document** card.

**Several documents:** click the toolbar icon, choose **Paste other links**, paste the links (one per line) and press **Download N documents**. They are downloaded one after another.

Files are saved to your Downloads folder, named after the document.

## The "started debugging this browser" bar

While a download runs, Chrome shows a bar saying *"Scribd Downloader started debugging this browser"*. This is expected.

Chrome only lets an extension print a page to PDF through its debugger interface, and it always shows this bar when that interface is in use. The extension uses it only on the background tab it opens for the document, and the bar goes away when the download ends. Pressing **Cancel** on the bar stops the download.

## How it works

It follows the same steps as the Python script, using the browser you already have instead of launching a second one:

1. Opens the document's embed page in a background tab.
2. Loads pages in batches of 8, prints each page to exactly one PDF sheet, then frees the batch to keep memory low.
3. For Word and Text, reads the text and images from Scribd's page HTML and rebuilds lines, paragraphs, lists and columns.
4. Merges the PDF sheets ([pdf-lib](https://pdf-lib.js.org/), MIT, bundled in `vendor/`), writes the `.docx` directly, and saves the files.

| Folder / file | What it is |
|---------------|------------|
| `manifest.json` | Extension manifest (Manifest V3) |
| `background.js` | Download queue, saving files |
| `lib/engine.js` | Runs one document: load, print, extract |
| `lib/page-scripts.js` | Code that runs inside the Scribd page |
| `lib/layout.js` | Rebuilds paragraphs and lists (port of the Python layout code) |
| `lib/docx.js`, `lib/zip.js` | Writes the Word file |
| `lib/url.js`, `lib/diagnostics.js` | Link parsing, error explanations |
| `popup/` | Toolbar popup |
| `content/button.js` | Download button on Scribd pages |
| `tools/make_icons.py` | Regenerates the icons |

### Permissions

| Permission | Why |
|------------|-----|
| `debugger` | Print pages to PDF (see above) |
| `downloads` | Save the finished files |
| `storage` | Remember your format choice and the download list |
| `offscreen` | Hand finished files to Chrome's download manager |
| `scribd.com`, `scribdassets.com` | Open documents and fetch their images |
| `studocu.com`, `studocu.vn`, `studocu.id` | Open Studocu documents and fetch their images |

## Tests

Unit tests need only Node 20+ (no install step):

```bash
cd extension
npm test
```

30 tests cover link parsing (including presentation, book and Studocu links), bulk planning, error explanations, the layout engine, the ZIP writer and the Word writer.

Checked against the Python downloader, with the extension loaded in real Chrome:

| Check | Result |
|-------|--------|
| Layout engine vs. Python, same page data (317 pages, 3 documents) | Identical text, paragraphs and footers |
| 2-page document, all formats | PDF text and page sizes identical, TXT identical, Word text identical |
| 307-page document, all formats | Done in 80 s. PDF identical to Python's (pages, sizes, text, images). Word file opens in Microsoft Word as exactly 307 pages |
| Bulk: 4 links (one invalid, one deleted document) | Valid ones saved, clear message for the other two |
| Cancel mid-download | Stops within a page, background tab closed |
| Download button on a live Scribd page | PDF saved |
| Presentation link (`/presentation/...`, 24 slides), all formats | PDF has 24 sheets at the original slide size and matches the slides; Word and Text complete |
| Popup in light and dark mode, on and off a Scribd page | Checked in the browser |

## Limitations

Same as the Python downloader's Word and Text export:

- Scanned documents have no text layer, so Text is mostly empty (no OCR).
- Complex layouts (multi-column magazines, tables) may need touch-ups in Word.
- Word uses the fonts installed on your computer, so very tight layouts can look slightly different.

Also:

- Scribd books, audiobooks, podcasts and magazines cannot be saved: they are protected store items, not uploaded documents.
- Studocu: pages that Studocu does not show to your browser are not saved: Premium pages, and pages Studocu blurs once your free preview limit is used up. Those pages are skipped and counted, never unlocked; they appear in the file once your Studocu account can see them.
- Downloads run one document at a time.
- Keep Chrome open until a download finishes. Closing the browser, or the background tab, stops it.

## Changelog

**1.2.0**

- Fixed: the extension's own Download button could appear in Studocu PDFs.
- Blurred (preview-limited) Studocu pages are recognised at once and counted as locked.
- New: Studocu documents. Paste a Studocu link or click the button on a Studocu document page; you get the same PDF, Word and Text files. Pages Studocu does not show to your browser are skipped and counted in the result.

**1.1.0**

- Fixed: the extension did not start when installed from GitHub, because its `lib/` folder was missing from the repository (a Python `.gitignore` rule excluded it).
- New: Scribd presentation links (`/presentation/...`), plus `/fullscreen/`, `/mobile/document/` and embed links.
- New: clear message for book, audiobook and podcast links, which cannot be saved.
- New: redesigned popup and in-page button: warm ivory surfaces, terracotta accent and serif titles, with dark mode and live progress.

## Disclaimer

For educational purposes only. Respect copyright law and Scribd's Terms of Service, and only download documents you have the right to access.

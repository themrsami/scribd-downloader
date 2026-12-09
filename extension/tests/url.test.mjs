import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  baseNameFromUrl,
  normalizeFormats,
  parseDocumentUrl,
  parseScribdUrl,
  planDownloads,
  readLinksFromText,
  redactUrl,
  sanitizeFilename,
  unsupportedReason,
} from '../lib/url.js';
import { classifyLoadFailure } from '../lib/diagnostics.js';

const EMBED = 'https://www.scribd.com/embeds/123456789/content';

test('accepts Scribd document links in every common shape', () => {
  const links = [
    'https://www.scribd.com/document/123456789/Document-Title',
    'https://www.scribd.com/doc/123456789/Document-Title',
    'https://de.scribd.com/document/123456789/Document-Title',
    'https://es.scribd.com/document/123456789/Document-Title',
    'https://scribd.com/document/123456789/Document-Title',
    'http://www.scribd.com/document/123456789/Document-Title',
    'www.scribd.com/document/123456789/Document-Title',
    'scribd.com/document/123456789',
    'https://www.scribd.com/document/123456789/',
    'https://www.scribd.com/document/123456789/Title?utm_source=x#page=2',
    'https://WWW.SCRIBD.COM/document/123456789/Title',
    'https://www.scribd.com/embeds/123456789/content',
    '  https://de.scribd.com/document/123456789/Title  ',
  ];
  for (const link of links) {
    const info = parseScribdUrl(link);
    assert.ok(info, link);
    assert.equal(info.docId, '123456789', link);
    assert.equal(info.embedUrl, EMBED, link);
  }
});

test('rejects lookalike domains and non-document pages', () => {
  const links = [
    '',
    'not a url',
    'https://notscribd.com/document/123456789/Title',
    'https://evil-scribd.com/document/123456789/Title',
    'https://scribd.com.evil.com/document/123456789/Title',
    'https://www.scribd.com/user/123456789/someone',
    'https://www.scribd.com/document/abc/Title',
    'ftp://www.scribd.com/document/123456789/Title',
    'https://www.scribd.com/',
  ];
  for (const link of links) assert.equal(parseScribdUrl(link), null, link);
});

test('keeps and encodes secret_password, and hides it when shown', () => {
  const info = parseScribdUrl('https://de.scribd.com/document/123456789/Title?x=1&secret_password=a%2Bb%26c%3D');
  assert.equal(info.secretPassword, 'a+b&c=');
  assert.equal(info.embedUrl, `${EMBED}?secret_password=a%2Bb%26c%3D`);
  assert.equal(redactUrl(`${EMBED}?secret_password=AbC123&x=1`), `${EMBED}?secret_password=REDACTED&x=1`);
  assert.equal(redactUrl(EMBED), EMBED);
});

test('file names are safe on every system', () => {
  assert.equal(baseNameFromUrl('https://www.scribd.com/document/123456789/Document-Title'), 'Document-Title');
  assert.equal(baseNameFromUrl('https://de.scribd.com/document/123456789/Mein%20Dokument'), 'Mein Dokument');
  assert.equal(baseNameFromUrl('https://www.scribd.com/document/123456789'), '123456789');
  assert.equal(baseNameFromUrl('https://www.scribd.com/document/123456789/A%3AB%3FC'), 'A_B_C');
  assert.equal(sanitizeFilename('a<b>c:d"e/f\\g|h?i*j'), 'a_b_c_d_e_f_g_h_i_j');
  assert.equal(sanitizeFilename('  .hidden.  '), 'hidden');
  assert.equal(sanitizeFilename(''), 'scribd_document');
});

test('pasted text is split into links; comments and blank lines are ignored', () => {
  const text = '# my list\n\nhttps://a\r\n  https://b   https://c\n# done\n';
  assert.deepEqual(readLinksFromText(text), ['https://a', 'https://b', 'https://c']);
  assert.deepEqual(readLinksFromText(''), []);
});

test('bulk plan drops duplicates, reports bad links, avoids name clashes', () => {
  const a = 'https://www.scribd.com/document/111/Report';
  const b = 'https://de.scribd.com/document/222/Report';
  const c = 'https://www.scribd.com/document/333/Other';
  const plan = planDownloads([a, b, a, 'https://example.com/x', c]);
  assert.deepEqual(plan.invalid, ['https://example.com/x']);
  assert.equal(plan.duplicates.length, 1);
  assert.deepEqual(plan.jobs.map((job) => job.info.docId), ['111', '222', '333']);
  assert.deepEqual(plan.jobs.map((job) => job.baseName), ['Report', 'Report-222', 'Other']);

  // Documents already downloading are skipped; their names stay reserved.
  const second = planDownloads([a, c], { ids: new Set(['111']), names: new Set(['other']) });
  assert.equal(second.duplicates.length, 1);
  assert.deepEqual(second.jobs.map((job) => job.baseName), ['Other-333']);
});

test('formats are normalised and default to PDF', () => {
  assert.deepEqual(normalizeFormats(['DOCX', 'pdf', 'docx', 'epub']), ['pdf', 'docx']);
  assert.deepEqual(normalizeFormats([]), ['pdf']);
  assert.deepEqual(normalizeFormats(undefined), ['pdf']);
});

test('explains why a document did not load', () => {
  const cases = [
    ['Just a moment...', '', '', 'bot-check'],
    ['', 'Verify you are human by completing the action below.', '', 'bot-check'],
    ['Access denied', '', '', 'denied'],
    // Exactly what scribd.com shows for a deleted / missing document.
    ['Scribd', "Document Not Found\nSorry, we can't display this document.", '', 'not-found'],
    ['Scribd', '', 'https://www.scribd.com/embeds/1/content?secret_password=x', 'bad-password'],
    ['Scribd', 'This document is private', '', 'private'],
    ['Log in', '', 'https://www.scribd.com/login', 'login'],
    ['Scribd', '', 'https://www.scribd.com/embeds/1/content', 'no-pages'],
  ];
  for (const [title, body, url, code] of cases) {
    const reason = classifyLoadFailure(title, body, url);
    assert.equal(reason.code, code, `${title} / ${body}`);
    assert.ok(reason.message.length > 20);
  }
});

test('presentations and other viewer links are documents too', () => {
  const links = [
    'https://www.scribd.com/presentation/750829343/Notes-Receivable',
    'https://scribd.com/presentation/750829343',
    'https://de.scribd.com/presentation/750829343/Notes-Receivable?language_settings_changed=English',
    'https://www.scribd.com/fullscreen/750829343',
    'https://www.scribd.com/mobile/document/750829343/Notes-Receivable',
    'https://www.scribd.com/document/750829343/Notes-Receivable/extra',
    'https://www.scribd.com/embeds/750829343/content?start_page=1&view_mode=scroll',
    'https://m.scribd.com/doc/750829343',
  ];
  for (const link of links) {
    const info = parseScribdUrl(link);
    assert.ok(info, link);
    assert.equal(info.docId, '750829343', link);
    assert.equal(info.embedUrl, 'https://www.scribd.com/embeds/750829343/content', link);
  }
  assert.equal(parseScribdUrl('https://www.scribd.com/presentation/750829343/Notes-Receivable').kind, 'presentation');
  assert.equal(baseNameFromUrl('https://www.scribd.com/presentation/750829343/Notes-Receivable'), 'Notes-Receivable');
});

test('books and audiobooks are explained, not silently rejected', () => {
  for (const link of [
    'https://www.scribd.com/book/123456/Some-Novel',
    'https://www.scribd.com/read/123456/Some-Novel',
    'https://www.scribd.com/audiobook/123456/Some-Audiobook',
    'https://www.scribd.com/podcast/123456/Episode',
  ]) {
    assert.equal(parseScribdUrl(link), null, link);
    assert.ok(unsupportedReason(link).length > 20, link);
  }
  assert.equal(unsupportedReason('https://www.scribd.com/document/1/x'), '');
  assert.equal(unsupportedReason('https://example.com/book/1'), '');
});

test('Studocu document links', () => {
  const link =
    'https://www.studocu.com/row/document/pakistan-international-public-school/ecp-syllabus-for-2025/ecp-syllabus-senior-junior-assistant-test-patterns-and-composition/133957109?sid=638f6bfc';
  const info = parseDocumentUrl(link);
  assert.equal(info.site, 'studocu');
  assert.equal(info.docId, '133957109');
  assert.equal(info.key, 'studocu:133957109');
  assert.equal(info.slug, 'ecp-syllabus-senior-junior-assistant-test-patterns-and-composition');
  assert.ok(!info.openUrl.includes('sid='), 'tracking id is dropped');
  assert.equal(baseNameFromUrl(link), 'ecp-syllabus-senior-junior-assistant-test-patterns-and-composition');

  for (const ok of [
    'studocu.com/pk/document/university-of-karachi/accounting/advance-accounting-notes/1615416',
    'https://www.studocu.com/en-gb/document/a/b/c/42/',
    'https://www.studocu.com/document/a/b/c/42',
    'https://www.studocu.vn/vn/document/a/b/c/42',
  ]) {
    assert.equal(parseDocumentUrl(ok)?.site, 'studocu', ok);
  }
  for (const bad of [
    'https://www.studocu.com/row/quiz/accounting-notes-ta-098/6634710',
    'https://www.studocu.com/row/course/a/b/7097485',
    'https://www.studocu.com/row/search/accounting',
    'https://evilstudocu.com/row/document/a/b/c/42',
  ]) {
    assert.equal(parseDocumentUrl(bad), null, bad);
  }
});

test('a Scribd and a Studocu document with the same number are both kept', () => {
  const plan = planDownloads([
    'https://www.scribd.com/document/42/x',
    'https://www.studocu.com/row/document/a/b/x/42',
    'https://www.studocu.com/pk/document/a/b/x/42',
  ]);
  assert.equal(plan.jobs.length, 2);
  assert.equal(plan.duplicates.length, 1);
});

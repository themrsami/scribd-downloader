// Turns the text runs and images read from Scribd's page HTML into lines,
// paragraphs and ordered blocks. Port of the Python downloader's layout code.

const round1 = (value) => Math.round(value * 10) / 10;
const num = (value) => Number(value) || 0;

export function cssColorToHex(color) {
  const text = String(color || '').trim().toLowerCase();
  let match = text.match(/^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
  if (match) {
    return match
      .slice(1, 4)
      .map((part) => Math.min(255, parseInt(part, 10)).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
  }
  match = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (match) {
    let value = match[1];
    if (value.length === 3) value = [...value].map((char) => char + char).join('');
    return value.toUpperCase();
  }
  return null;
}

const NO_SPACE_BEFORE = new Set([...'.,;:!?)]}%’”\'']);
const NO_SPACE_AFTER = new Set([...'([{‘“$']);
const LIST_MARKER = /^\s*(?:[•●▪■‣⁃◦·\-–—*]|\(?(?:\d{1,3}|[a-zA-Z]|[ivxlcdm]{1,6})[.)])\s/;

export function startsWithListMarker(text) {
  return LIST_MARKER.test(text || '');
}

/** [font, size px, colour hex, bold, italic, letter spacing px] */
function runStyle(run) {
  const size = num(run.size);
  let spacing = num(run.spacing);
  // Scribd adds tiny letter-spacing for kerning and on one-glyph spans; only
  // keep real letter-spaced text such as spaced-out headings.
  if (Math.abs(spacing) < 0.04 * size || (run.text || '').trim().length < 4) spacing = 0;
  return [run.font || '', round1(size), cssColorToHex(run.color), Boolean(run.bold), Boolean(run.italic), round1(spacing)];
}

const sameStyle = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);

/** Width of a run in px; caps Scribd's inflated rects with a per-character estimate. */
export function estimatedWidth(run) {
  const text = run.text || '';
  const estimate = text.trimEnd().length * 0.6 * num(run.size);
  const measured = num(run.w);
  if (measured <= 0) return estimate;
  return estimate > 0 ? Math.min(measured, estimate) : measured;
}

function lineWidths(visibleRuns, segments, tabular) {
  if (tabular || !visibleRuns.length) return [0, 0];
  if (!visibleRuns.every((run) => num(run.vw) > 0 && num(run.fw) > 0)) return [0, 0];
  const left = Math.min(...visibleRuns.map((run) => num(run.vx) || run.x));
  const right = Math.max(...visibleRuns.map((run) => (num(run.vx) || run.x) + num(run.vw)));
  const glyphs = visibleRuns.reduce((sum, run) => sum + num(run.fw), 0);
  const countSpaces = (text) => (text.match(/ /g) || []).length;
  const innerSpaces = visibleRuns.reduce((sum, run) => sum + countSpaces(run.text.replace(/ /g, ' ').trim()), 0);
  const lineText = segments.map((segment) => segment.text).join('');
  const boundarySpaces = Math.max(0, countSpaces(lineText) - innerSpaces);
  const spaceWidth = visibleRuns.reduce((sum, run) => sum + num(run.sw), 0) / visibleRuns.length;
  return [Math.max(0, right - left), glyphs + boundarySpaces * spaceWidth];
}

/** Group positioned runs into visual lines, left to right. */
export function buildLines(runs) {
  const cleaned = [];
  for (const run of runs || []) {
    let text = (run.text || '').replace(/ /g, ' ');
    if (!text) continue;
    const stripped = text.trim();
    if (stripped.length === 1 && stripped >= '' && stripped <= '') {
      // Symbol fonts map bullets into the Private Use Area.
      text = text.replace(stripped, '•');
    }
    cleaned.push({ ...run, text, size: num(run.size) || 1 });
  }
  cleaned.sort((a, b) => a.y - b.y || a.x - b.x);

  const grouped = [];
  for (const run of cleaned) {
    const group = grouped[grouped.length - 1];
    if (group) {
      const anchor = group.anchor;
      const tolerance = Math.max(1.5, 0.45 * Math.max(run.size, anchor.size));
      if (Math.abs(run.y - anchor.y) <= tolerance) {
        group.runs.push(run);
        if (run.text.trim()) group.anchor = run;
        continue;
      }
    }
    grouped.push({ y: run.y, anchor: run, runs: [run] });
  }

  const lines = [];
  for (const group of grouped) {
    const lineRuns = [...group.runs].sort((a, b) => a.x - b.x);
    let segments = [];
    let previous = null;
    let previousVisible = null;
    const tabStops = [];

    for (const run of lineRuns) {
      let text = run.text;
      if (previous && segments.length) {
        const gap = run.x - (previous.x + num(previous.w));
        const size = Math.min(run.size, previous.size);
        let columnGap = 0;
        let columnSize = size;
        if (previousVisible) {
          columnGap = run.x - (previousVisible.x + estimatedWidth(previousVisible));
          columnSize = Math.max(run.size, previousVisible.size);
        }
        const before = segments[segments.length - 1].text;
        if (columnGap > 2.5 * columnSize && text.trim()) {
          for (let i = segments.length - 1; i >= 0; i--) {
            segments[i].text = segments[i].text.trimEnd();
            if (segments[i].text) break;
          }
          text = `\t${text.trimStart()}`;
          tabStops.push(run.x);
        } else if (
          before &&
          gap > 0.2 * size &&
          !text.startsWith(' ') &&
          !before.endsWith(' ') &&
          !NO_SPACE_BEFORE.has(text[0]) &&
          !NO_SPACE_AFTER.has(before[before.length - 1])
        ) {
          text = ` ${text}`;
        }
      }

      const style = runStyle(run);
      const last = segments[segments.length - 1];
      if (last && sameStyle(last.style, style)) last.text += text;
      else segments.push({ text, style });
      previous = run;
      if (run.text.trim()) previousVisible = run;
    }

    if (segments.length) {
      segments[0].text = segments[0].text.trimStart();
      segments[segments.length - 1].text = segments[segments.length - 1].text.trimEnd();
    }
    segments = segments.filter((segment) => segment.text);
    if (!segments.length || !segments.map((segment) => segment.text).join('').trim()) continue;

    const visibleRuns = lineRuns.filter((run) => run.text.trim());
    const visible = visibleRuns.length ? visibleRuns : lineRuns;
    const [widthOriginal, widthWord] = lineWidths(visible, segments, tabStops.length > 0);
    lines.push({
      x: Math.min(...visible.map((run) => run.x)),
      x_end: Math.max(...visible.map((run) => run.x + estimatedWidth(run))),
      y: Math.min(...visible.map((run) => run.y)),
      size: Math.max(...visible.map((run) => run.size)),
      tabular: tabStops.length > 0,
      tab_stops: tabStops,
      segments,
      width_original: widthOriginal,
      width_word: widthWord,
    });
  }
  return lines;
}

const lineText = (line) => line.segments.map((segment) => segment.text).join('');

/** Merge lines into paragraphs using spacing, size and indent. */
export function buildParagraphs(lines, pageWidth = 0) {
  const groups = [];
  const rightEdge = Math.max(0, ...lines.map((line) => line.x_end));

  for (const line of lines) {
    const current = groups[groups.length - 1];
    if (current) {
      const first = current.lines[0];
      const previous = current.lines[current.lines.length - 1];
      const size = Math.max(line.size, previous.size);
      const gap = line.y - previous.y;
      const sameSize = Math.abs(line.size - previous.size) <= 0.15 * size;
      const close = gap > 0 && gap <= 1.8 * size;
      let aligned;
      if (current.list) {
        aligned = first.x - size <= line.x && line.x <= first.x + 5 * size;
      } else {
        aligned = Math.abs(line.x - previous.x) <= 1.5 * size;
        if (current.lines.length === 1 && first.x - 5 * size < line.x && line.x < first.x) aligned = true;
      }
      const left = Math.min(...current.lines.map((entry) => entry.x));
      const previousShort = rightEdge > left && previous.x_end - left < 0.75 * (rightEdge - left);
      const previousEnd = lineText(previous).trimEnd().slice(-1);
      const leadIn =
        line.segments[0].style[3] &&
        !previous.segments[previous.segments.length - 1].style[3] &&
        ['.', '!', '?', ':'].includes(previousEnd);
      const newItem = startsWithListMarker(lineText(line)) || leadIn || line.tabular || previous.tabular;
      if (sameSize && close && aligned && !previousShort && !newItem) {
        current.lines.push(line);
        continue;
      }
    }
    groups.push({ lines: [line], list: startsWithListMarker(lineText(line)) });
  }

  return groups.map((group) => {
    const paragraphLines = group.lines;
    const segments = [];
    paragraphLines.forEach((line, index) => {
      const lineSegments = line.segments.map((segment) => ({ ...segment }));
      if (index > 0 && segments.length) {
        const last = segments[segments.length - 1];
        const joiner = last.text.endsWith('-') ? '' : ' ';
        if (sameStyle(lineSegments[0].style, last.style)) last.text += joiner + lineSegments.shift().text;
        else last.text += joiner;
      }
      segments.push(...lineSegments);
    });

    const tabStops = paragraphLines.flatMap((line) => line.tab_stops || []);
    const size = Math.max(...paragraphLines.map((line) => line.size));
    let centered = false;
    if (pageWidth > 0 && !tabStops.length) {
      centered = paragraphLines.every(
        (line) => Math.abs((line.x + line.x_end) / 2 - pageWidth / 2) <= 0.04 * pageWidth && line.x > 0.12 * pageWidth
      );
      if (paragraphLines.length === 1) {
        const line = paragraphLines[0];
        centered = centered && line.x_end - line.x < 0.7 * pageWidth;
      } else {
        const lefts = paragraphLines.map((line) => line.x);
        const centers = paragraphLines.map((line) => (line.x + line.x_end) / 2);
        centered =
          centered &&
          Math.max(...lefts) - Math.min(...lefts) > 0.5 * size &&
          Math.max(...centers) - Math.min(...centers) <= 0.03 * pageWidth;
      }
      centered = centered && !startsWithListMarker(lineText(paragraphLines[0]));
    }

    const widthWord = paragraphLines.reduce((sum, line) => sum + (line.width_word || 0), 0);
    const widthOriginal = paragraphLines.reduce((sum, line) => sum + (line.width_original || 0), 0);
    const last = paragraphLines[paragraphLines.length - 1];
    return {
      x: paragraphLines[0].x,
      x_wrap: paragraphLines.length > 1 ? Math.min(...paragraphLines.slice(1).map((line) => line.x)) : paragraphLines[0].x,
      x_end: Math.max(...paragraphLines.map((line) => line.x_end)),
      y: paragraphLines[0].y,
      y_end: last.y + last.size,
      size,
      line_count: paragraphLines.length,
      width_ratio: widthWord > 0 ? widthOriginal / widthWord : null,
      centered,
      list: group.list,
      tab_stops: tabStops,
      segments,
    };
  });
}

export function paragraphText(paragraph) {
  return paragraph.segments.map((segment) => segment.text).join('');
}

/** Small marker images just left of a paragraph become "•" bullets. Returns the other images. */
function attachImageBullets(paragraphs, images) {
  const sizes = paragraphs.map((paragraph) => paragraph.size).sort((a, b) => a - b);
  if (!sizes.length) return [...images];
  const bodySize = sizes[Math.floor(sizes.length / 2)];

  const remaining = [];
  for (const image of images) {
    if (!(image.w > 0 && image.w <= 1.5 * bodySize)) {
      remaining.push(image);
      continue;
    }
    const marked = paragraphs.filter((paragraph) => {
      const distance = paragraph.x - (image.x + image.w);
      return (
        distance >= 0 &&
        distance <= 4 * paragraph.size &&
        image.y - 0.8 * paragraph.size <= paragraph.y &&
        paragraph.y <= image.y + image.h &&
        !startsWithListMarker(paragraphText(paragraph))
      );
    });
    if (!marked.length) {
      remaining.push(image);
      continue;
    }
    for (const paragraph of marked) {
      const first = paragraph.segments[0].style;
      paragraph.segments.unshift({ text: '• ', style: [first[0], first[1], first[2], false, false, 0] });
      if ((paragraph.line_count || 1) === 1) paragraph.x_wrap = paragraph.x;
      paragraph.x = image.x;
      paragraph.list = true;
    }
  }
  return remaining;
}

function isOpaqueImage(src) {
  const text = String(src || '').toLowerCase();
  if (text.startsWith('data:')) return text.startsWith('data:image/jpeg') || text.startsWith('data:image/jpg');
  const path = text.split(/[?#]/)[0];
  return path.endsWith('.jpg') || path.endsWith('.jpeg');
}

/** Drop text hidden under an image (edited PDFs keep old text under a patch). */
export function removeCoveredRuns(runs, images, pageWidth = 0, pageHeight = 0) {
  const pageArea = num(pageWidth) * num(pageHeight);
  const covers = (images || []).filter(
    (image) => image.z !== undefined && image.z !== null && (pageArea <= 0 || image.w * image.h < 0.4 * pageArea)
  );
  const all = [...(runs || [])];
  if (!covers.length) return all;

  const overlappedByHigherText = (run, size) => {
    const start = run.x;
    const end = run.x + estimatedWidth(run);
    return all.some(
      (other) =>
        other !== run &&
        num(other.z) > run.z &&
        (other.text || '').trim() &&
        Math.abs(other.y - run.y) <= 0.5 * size &&
        Math.min(end, other.x + estimatedWidth(other)) - Math.max(start, other.x) > 0.3 * (end - start)
    );
  };

  return all.filter((run) => {
    if (run.z === undefined || run.z === null || !(run.text || '').trim()) return true;
    const size = num(run.size);
    const centerX = run.x + estimatedWidth(run) / 2;
    const centerY = run.y + 0.4 * size;
    const covering = covers.filter(
      (image) =>
        image.z > run.z &&
        image.x <= centerX &&
        centerX <= image.x + image.w &&
        image.y <= centerY &&
        centerY <= image.y + image.h
    );
    if (covering.some((image) => isOpaqueImage(image.src))) return false;
    if (covering.length && overlappedByHigherText(run, size)) return false;
    return true;
  });
}

/** Thin line images on a text line ("coursework in ____.") become underscores. */
export function convertLineImagesToText(runs, images, pageWidth = 0) {
  const result = [...(runs || [])];
  const remaining = [];
  const textRuns = result.filter((run) => (run.text || '').trim());

  for (const image of images || []) {
    const isLine = image.h > 0 && image.h <= 3 && image.w >= 3 * image.h;
    if (!isLine || (pageWidth && image.w > 0.4 * pageWidth)) {
      remaining.push(image);
      continue;
    }
    const lineRuns = textRuns.filter((run) => run.y <= image.y && image.y <= run.y + 1.4 * num(run.size));
    const neighbours = lineRuns.filter(
      (run) =>
        Math.abs(run.x + estimatedWidth(run) - image.x) <= 3 * run.size ||
        Math.abs(run.x - (image.x + image.w)) <= 3 * run.size
    );
    if (!neighbours.length) {
      remaining.push(image);
      continue;
    }
    const model = neighbours.reduce((best, run) => (Math.abs(run.x - image.x) < Math.abs(best.x - image.x) ? run : best));
    const size = num(model.size) || 1;
    const count = Math.max(2, Math.round(image.w / (0.5 * size)));
    result.push({ ...model, text: '_'.repeat(count), x: image.x, w: image.w, bold: false, italic: false });
  }
  return [result, remaining];
}

/** One extracted page -> ordered blocks (paragraphs and images). */
export function layoutPage(page) {
  const width = num(page.width);
  const height = num(page.height);
  let images = page.images || [];
  let runs = removeCoveredRuns(page.runs, images, width, height);
  [runs, images] = convertLineImagesToText(runs, images, width);
  const paragraphs = buildParagraphs(buildLines(runs), width);
  images = attachImageBullets(paragraphs, images);

  const blocks = paragraphs.map((paragraph) => ({ type: 'paragraph', ...paragraph }));
  for (const image of images) {
    let behind = paragraphs.some(
      (paragraph) => Math.min(image.y + image.h, paragraph.y_end) - Math.max(image.y, paragraph.y) > 1
    );
    behind =
      behind ||
      images.some(
        (other) => other !== image && Math.min(image.y + image.h, other.y + other.h) - Math.max(image.y, other.y) > 1
      );
    behind = behind || image.h <= 6;
    blocks.push({ type: 'image', ...image, behind });
  }
  blocks.sort((a, b) => round1(a.y) - round1(b.y) || a.x - b.x);
  return blocks;
}

export function renderText(pages) {
  const parts = [];
  for (const page of pages || []) {
    const paragraphs = layoutPage(page)
      .filter((block) => block.type === 'paragraph')
      .map(paragraphText);
    parts.push(`===== Page ${page.pageNum} =====`);
    parts.push(paragraphs.join('\n\n'));
  }
  return `${parts.join('\n\n').trimEnd()}\n`;
}

/** Footer text with numbers ignored, so "Page 3" and "Page 4" match. */
export function footerKey(block) {
  return paragraphText(block).replace(/\s+/g, ' ').replace(/\d+/g, '#').trim().toLowerCase();
}

/** Short text at the bottom of many pages: running titles, copyright lines, page numbers. */
export function findRepeatingFooters(pages, pageBlocks, zone = 0.85) {
  if (pages.length < 3) return new Set();
  const counts = new Map();
  pages.forEach((page, index) => {
    const height = num(page.height);
    if (height <= 0) return;
    const seen = new Set();
    const flow = pageBlocks[index].filter((block) => !block.behind);
    for (let i = flow.length - 1; i >= 0; i--) {
      const block = flow[i];
      if (block.type !== 'paragraph' || block.y < zone * height || (block.line_count || 1) > 2) break;
      seen.add(footerKey(block));
    }
    for (const key of seen) counts.set(key, (counts.get(key) || 0) + 1);
  });
  const minimum = Math.max(2, Math.floor(0.2 * pages.length));
  return new Set([...counts].filter(([key, count]) => key && count >= minimum).map(([key]) => key));
}

// Writes extracted Scribd pages as an editable Word (.docx) file.
//
// Each Scribd page becomes one Word section with the same paper size and
// margins taken from where the text sits. Text keeps fonts, sizes, colours,
// bold/italic, letter spacing, indents and tab columns; line heights and gaps
// are copied so pages do not overflow; repeating page footers go into real
// Word footers; images that share space with text float behind it.
// Port of the Python downloader's write_docx_file().

import { findRepeatingFooters, footerKey, layoutPage } from './layout.js';
import { createZip } from './zip.js';

const PX_TO_EMU = 9525; // 1 CSS px = 1/96 inch
const MIN_MARGIN_PX = 0.15 * 96;
const DEFAULT_WIDTH_PX = 8.5 * 96;
const DEFAULT_HEIGHT_PX = 11 * 96;
const BULLET_GLYPHS = new Set(['•', '●', '▪', '■', '◦', '·', '‣', '⁃']);
const DOT_LEADER = /[ \t]*(?:\.[ ]?){4,}[ \t]*|[ \t]*…{2,}[ \t]*/;

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const twips = (px) => Math.round(px * 15); // px -> 1/20 pt
const emu = (px) => Math.round(px * PX_TO_EMU);

export function escapeXml(text) {
  return (
    String(text ?? '')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  );
}

function imageType(data) {
  if (!data || data.length < 4) return null;
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'png';
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpeg';
  if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46) return 'gif';
  return null;
}

function textXml(text) {
  return text
    .split(/(\t|\n)/)
    .map((part) => {
      if (part === '\t') return '<w:tab/>';
      if (part === '\n') return '<w:br/>';
      return part ? `<w:t xml:space="preserve">${escapeXml(part)}</w:t>` : '';
    })
    .join('');
}

function srcRect(crop) {
  if (!crop) return '';
  const sides = [
    ['l', crop.left],
    ['t', crop.top],
    ['r', crop.right],
    ['b', crop.bottom],
  ]
    .map(([name, value]) => [name, Math.round(clamp(Number(value) || 0, 0, 1) * 100000)])
    .filter(([, value]) => value > 0);
  return sides.length ? `<a:srcRect ${sides.map(([name, value]) => `${name}="${value}"`).join(' ')}/>` : '';
}

function graphicXml(media, widthEmu, heightEmu, crop) {
  return (
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>' +
    `<pic:nvPicPr><pic:cNvPr id="0" name="${media.file}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${media.rId}"/>${srcRect(crop)}<a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${widthEmu}" cy="${heightEmu}"/></a:xfrm>` +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>'
  );
}

class Paragraph {
  constructor() {
    this.tabs = [];
    this.spacing = '';
    this.ind = '';
    this.jc = '';
    this.sectPr = '';
    this.runs = [];
  }

  xml() {
    const tabs = this.tabs.length
      ? `<w:tabs>${[...this.tabs].sort((a, b) => a.pos - b.pos).map((tab) => tab.xml).join('')}</w:tabs>`
      : '';
    return `<w:p><w:pPr>${tabs}${this.spacing}${this.ind}${this.jc}${this.sectPr}</w:pPr>${this.runs.join('')}</w:p>`;
  }
}

/**
 * pages: extracted pages ({ pageNum, width, height, runs, images }).
 * loadImage(src, crop) -> { data: Uint8Array, crop } (crop still to apply in Word, or null).
 * Returns { bytes, failedImages }.
 */
export async function buildDocx(pages, { loadImage } = {}) {
  let failedImages = 0;
  let drawingId = 0;
  let zOrder = 0;
  const imageCache = new Map(); // src + crop -> { data, crop, type } | null
  const media = new Map(); // src + crop -> { rId, file, data }
  const footers = [];

  async function getImage(block) {
    const key = `${block.src}\n${JSON.stringify(block.crop || null)}`;
    if (!imageCache.has(key)) {
      let value = null;
      try {
        if (loadImage) {
          const result = await loadImage(block.src, block.crop || null);
          const type = imageType(result?.data);
          if (type) value = { data: result.data, crop: result.crop || null, type };
        }
      } catch {
        value = null;
      }
      imageCache.set(key, value);
    }
    const image = imageCache.get(key);
    if (!image) return null;
    if (!media.has(key)) {
      const number = media.size + 1;
      media.set(key, {
        rId: `rIdImg${number}`,
        file: `image${number}.${image.type === 'jpeg' ? 'jpeg' : image.type}`,
        data: image.data,
        type: image.type,
      });
    }
    return { ...image, media: media.get(key) };
  }

  function inlineRun(image, widthPx, heightPx) {
    drawingId += 1;
    const cx = emu(widthPx);
    const cy = emu(heightPx);
    return (
      '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
      `<wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
      `<wp:docPr id="${drawingId}" name="Picture ${drawingId}"/>` +
      '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
      `${graphicXml(image.media, cx, cy, image.crop)}</wp:inline></w:drawing></w:r>`
    );
  }

  function anchorRun(image, block, offsetY) {
    drawingId += 1;
    zOrder += 1;
    const cx = emu(block.w);
    const cy = emu(block.h);
    return (
      '<w:r><w:drawing>' +
      `<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${zOrder}" behindDoc="1" ` +
      'locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>' +
      `<wp:positionH relativeFrom="page"><wp:posOffset>${Math.trunc(block.x * PX_TO_EMU)}</wp:posOffset></wp:positionH>` +
      `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${Math.trunc(offsetY * PX_TO_EMU)}</wp:posOffset></wp:positionV>` +
      `<wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>` +
      `<wp:docPr id="${drawingId}" name="Picture ${drawingId}"/><wp:cNvGraphicFramePr/>` +
      `${graphicXml(image.media, cx, cy, image.crop)}</wp:anchor></w:drawing></w:r>`
    );
  }

  async function addImageParagraph(container, block, gap, area) {
    const image = await getImage(block);
    if (!image) {
      failedImages += 1;
      return null;
    }
    const scale = Math.min(1, area.contentWidth / block.w);
    const width = block.w * scale;
    const height = block.h * scale;
    const paragraph = new Paragraph();
    paragraph.spacing = `<w:spacing w:before="${twips(Math.min(gap, area.pageHeight))}" w:after="0" w:line="240" w:lineRule="auto"/>`;
    const indent = clamp(block.x - area.left, 0, area.contentWidth * 0.8);
    if (indent + width <= area.contentWidth && indent > 0) paragraph.ind = `<w:ind w:left="${twips(indent)}"/>`;
    paragraph.runs.push(inlineRun(image, width, height));
    container.push(paragraph);
    return { paragraph, height };
  }

  function addTextParagraph(container, block, gap, area) {
    const size = block.size;
    const lineCount = block.line_count || 1;
    let lineHeight = size * 1.2;
    if (lineCount > 1) {
      const pitch = (block.y_end - size - block.y) / (lineCount - 1);
      if (pitch >= size && pitch <= 3 * size) lineHeight = pitch;
    }
    lineHeight = Math.max(lineHeight, size * 1.05);

    const paragraph = new Paragraph();
    paragraph.spacing =
      `<w:spacing w:before="${twips(Math.min(gap, area.pageHeight))}" w:after="0" ` +
      `w:line="${twips(lineHeight)}" w:lineRule="exact"/>`;

    const { left, contentWidth, rightEdge } = area;
    const indent = clamp(block.x - left, 0, contentWidth * 0.8);
    if (block.centered) {
      paragraph.jc = '<w:jc w:val="center"/>';
    } else {
      const attributes = [];
      const wrapIndent = clamp((block.x_wrap ?? block.x) - left, 0, contentWidth * 0.8);
      if (wrapIndent > 0.5) attributes.push(`w:left="${twips(wrapIndent)}"`);
      const first = indent - wrapIndent;
      if (Math.abs(first) > 0.5) {
        attributes.push(first < 0 ? `w:hanging="${twips(-first)}"` : `w:firstLine="${twips(first)}"`);
      }
      if (lineCount > 1) {
        const rightIndent = left + contentWidth - (block.x_end + area.slack);
        if (rightIndent > size) attributes.push(`w:right="${twips(rightIndent)}"`);
      }
      if (attributes.length) paragraph.ind = `<w:ind ${attributes.join(' ')}/>`;
    }

    const tabStops = block.tab_stops || [];
    tabStops.forEach((tabX, index) => {
      if (index === tabStops.length - 1 && block.x_end >= rightEdge - 2 * size) {
        const pos = twips(Math.min(rightEdge - left, contentWidth));
        paragraph.tabs.push({ pos, xml: `<w:tab w:val="right" w:pos="${pos}"/>` });
      } else {
        const pos = twips(clamp(tabX - left, 0, contentWidth));
        paragraph.tabs.push({ pos, xml: `<w:tab w:val="left" w:pos="${pos}"/>` });
      }
    });

    const segments = block.segments.map((segment) => ({ ...segment }));
    const fullText = segments.map((segment) => segment.text).join('');
    const leader = fullText.match(DOT_LEADER);
    let characterScale = null;
    if (block.width_ratio && !tabStops.length && !leader) {
      const scale = 100 * block.width_ratio;
      if (scale <= 97) characterScale = Math.round(clamp(scale, 50, 100));
    }
    if (leader && fullText.slice(leader.index + leader[0].length).trim() && fullText.slice(0, leader.index).trim()) {
      for (const segment of segments) {
        if (DOT_LEADER.test(segment.text)) {
          segment.text = segment.text.replace(DOT_LEADER, '\t').replace(/\t\s*\t/g, '\t');
          break;
        }
      }
      const pos = twips(Math.min(rightEdge - left, contentWidth));
      paragraph.tabs.push({ pos, xml: `<w:tab w:val="right" w:leader="dot" w:pos="${pos}"/>` });
    }

    for (const segment of segments) {
      const [fontName, styleSize, color, bold, italic, spacing] = segment.style;
      const isBullet = BULLET_GLYPHS.has(segment.text.trim());
      const fontSize = isBullet ? Math.max(styleSize, size * 0.8) : styleSize;
      let rPr = '';
      if (fontName) {
        const font = escapeXml(fontName);
        rPr += `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}" w:cs="${font}"/>`;
      }
      if (bold) rPr += '<w:b/>';
      if (italic) rPr += '<w:i/>';
      if (color) rPr += `<w:color w:val="${color}"/>`;
      if (spacing) rPr += `<w:spacing w:val="${Math.round(spacing * 0.75 * 20)}"/>`;
      if (characterScale && !isBullet && !spacing) rPr += `<w:w w:val="${characterScale}"/>`;
      if (fontSize) {
        const halfPoints = Math.round(clamp(fontSize * 0.75, 1, 400) * 2);
        rPr += `<w:sz w:val="${halfPoints}"/><w:szCs w:val="${halfPoints}"/>`;
      }
      paragraph.runs.push(`<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}${textXml(segment.text)}</w:r>`);
    }

    container.push(paragraph);
    return { paragraph, height: lineCount * lineHeight };
  }

  /** Writes flowing blocks; returns [{ paragraph, y, gap, block }] for anchoring images. */
  async function writeBlocks(container, blocks, top, area) {
    let cursor = top;
    const written = [];
    for (const block of blocks) {
      const gap = Math.max(0, block.y - cursor);
      const result =
        block.type === 'image'
          ? await addImageParagraph(container, block, gap, area)
          : addTextParagraph(container, block, gap, area);
      if (!result) continue;
      written.push({ paragraph: result.paragraph, y: block.y, gap, block });
      cursor = Math.max(cursor, block.y) + result.height;
    }
    return written;
  }

  const pageBlocks = pages.map(layoutPage);
  const footerTexts = findRepeatingFooters(pages, pageBlocks);
  const body = [];
  let sectionXml = '';

  for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    const page = pages[pageIndex];
    const widthPx = Number(page.width) || DEFAULT_WIDTH_PX;
    const heightPx = Number(page.height) || DEFAULT_HEIGHT_PX;
    const blocks = pageBlocks[pageIndex];
    const flow = blocks.filter((block) => !block.behind);

    const footerBlocks = [];
    for (let i = flow.length - 1; i >= 0; i--) {
      const block = flow[i];
      if (block.type === 'paragraph' && footerTexts.has(footerKey(block))) footerBlocks.unshift(block);
      else break;
    }
    const content = flow.slice(0, flow.length - footerBlocks.length);

    const leftEdge = flow.length ? Math.min(...flow.map((block) => block.x)) : 48;
    const rightEdge = flow.length
      ? Math.max(...flow.map((block) => (block.type === 'paragraph' ? block.x_end : block.x + block.w)))
      : widthPx - 48;
    const topEdge = content.length ? Math.min(...content.map((block) => block.y)) : 48;

    const slack = 0.02 * widthPx;
    const leftMargin = clamp(leftEdge, MIN_MARGIN_PX, widthPx * 0.4);
    const rightMargin = clamp(widthPx - rightEdge - slack, MIN_MARGIN_PX, widthPx * 0.4);
    const topMargin = clamp(topEdge, MIN_MARGIN_PX, heightPx * 0.4);
    let bottomMargin = MIN_MARGIN_PX;
    if (footerBlocks.length) bottomMargin = clamp(heightPx - footerBlocks[0].y, MIN_MARGIN_PX, heightPx * 0.4);
    const contentWidth = Math.max(96, widthPx - leftMargin - rightMargin);
    const area = { left: leftMargin, contentWidth, rightEdge, pageHeight: heightPx, slack };

    // Footer part for this section.
    const footer = [];
    let footerDistance = MIN_MARGIN_PX / 2;
    if (footerBlocks.length) {
      const footerTop = footerBlocks[0].y;
      const footerBottom = Math.max(...footerBlocks.map((block) => block.y_end ?? block.y + (block.h || 0)));
      footerDistance = clamp(heightPx - footerBottom - 4, 0, bottomMargin);
      await writeBlocks(footer, footerBlocks, footerTop, area);
    }
    footers.push(footer);

    let written = await writeBlocks(body, content, topMargin, area);
    if (!written.length) {
      const empty = new Paragraph();
      body.push(empty);
      written = [{ paragraph: empty, y: topMargin, gap: 0, block: null }];
    }

    // Background and side images float at their original spot, anchored to
    // the paragraph just above so they move with their text.
    for (const block of blocks) {
      if (!block.behind) continue;
      const image = await getImage(block);
      if (!image) {
        failedImages += 1;
        continue;
      }
      const above = written.filter((entry) => entry.y <= block.y + 2);
      const entry = above.length ? above[above.length - 1] : written[0];
      let offset = block.y - entry.y + entry.gap;
      if (entry.block && entry.block.type === 'paragraph' && block.h <= 6) {
        const belowText = block.y - entry.block.y_end;
        if (belowText >= 0 && belowText <= 0.6 * entry.block.size) offset += 0.15 * entry.block.size;
      }
      entry.paragraph.runs.push(anchorRun(image, block, offset));
    }

    const width = twips(widthPx);
    const height = twips(heightPx);
    sectionXml =
      `<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter${pageIndex + 1}"/>` +
      `<w:pgSz w:w="${width}" w:h="${height}"${width > height ? ' w:orient="landscape"' : ''}/>` +
      `<w:pgMar w:top="${twips(topMargin)}" w:right="${twips(rightMargin)}" w:bottom="${twips(bottomMargin)}" ` +
      `w:left="${twips(leftMargin)}" w:header="${twips(MIN_MARGIN_PX)}" w:footer="${twips(footerDistance)}" w:gutter="0"/>` +
      '</w:sectPr>';
    if (pageIndex < pages.length - 1) body[body.length - 1].sectPr = sectionXml;
  }

  if (!pages.length) {
    sectionXml =
      `<w:sectPr><w:pgSz w:w="${twips(DEFAULT_WIDTH_PX)}" w:h="${twips(DEFAULT_HEIGHT_PX)}"/>` +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
    body.push(new Paragraph());
  }

  const documentXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${NS}><w:body>` +
    `${body.map((paragraph) => paragraph.xml()).join('')}${sectionXml}</w:body></w:document>`;

  const entries = [];
  const imageTypes = new Set([...media.values()].map((item) => item.type));
  entries.push({
    name: '[Content_Types].xml',
    data:
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      [...imageTypes].map((type) => `<Default Extension="${type}" ContentType="image/${type}"/>`).join('') +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' +
      footers
        .map(
          (_, index) =>
            `<Override PartName="/word/footer${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>`
        )
        .join('') +
      '</Types>',
  });
  entries.push({
    name: '_rels/.rels',
    data:
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>',
  });
  entries.push({ name: 'word/document.xml', data: documentXml });
  entries.push({
    name: 'word/styles.xml',
    data:
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/>' +
      '<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>' +
      '<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
      '</w:styles>',
  });
  entries.push({
    name: 'word/settings.xml',
    data:
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:defaultTabStop w:val="720"/><w:compat>' +
      '<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/>' +
      '</w:compat></w:settings>',
  });

  const footerRels = [];
  footers.forEach((footer, index) => {
    const name = `footer${index + 1}.xml`;
    const paragraphs = footer.length ? footer.map((paragraph) => paragraph.xml()).join('') : '<w:p/>';
    entries.push({
      name: `word/${name}`,
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:ftr ${NS}>${paragraphs}</w:ftr>`,
    });
    footerRels.push(
      `<Relationship Id="rIdFooter${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="${name}"/>`
    );
  });

  entries.push({
    name: 'word/_rels/document.xml.rels',
    data:
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '<Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>' +
      footerRels.join('') +
      [...media.values()]
        .map(
          (item) =>
            `<Relationship Id="${item.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${item.file}"/>`
        )
        .join('') +
      '</Relationships>',
  });
  for (const item of media.values()) entries.push({ name: `word/media/${item.file}`, data: item.data, store: true });

  return { bytes: await createZip(entries), failedImages };
}

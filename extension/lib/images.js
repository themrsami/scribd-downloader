// Downloads the images used on Scribd pages for the Word file, several at a
// time, and cuts sprite images down to the part the page shows. Word cannot
// reliably crop slivers itself, so pixels are cropped here when possible.

const CONCURRENCY = 6;

async function fetchBytes(src) {
  const response = await fetch(src, { credentials: 'omit', referrer: 'https://www.scribd.com/' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

function kind(data) {
  if (data[0] === 0x89 && data[1] === 0x50) return 'png';
  if (data[0] === 0xff && data[1] === 0xd8) return 'jpeg';
  if (data[0] === 0x47 && data[1] === 0x49) return 'gif';
  return 'other';
}

const hasCrop = (crop) => crop && ['left', 'top', 'right', 'bottom'].some((side) => Number(crop[side]) > 0);

async function reencode(data, crop, type) {
  const bitmap = await createImageBitmap(new Blob([data]));
  const width = bitmap.width;
  const height = bitmap.height;
  let left = 0;
  let top = 0;
  let right = width;
  let bottom = height;
  if (hasCrop(crop)) {
    left = Math.round((Number(crop.left) || 0) * width);
    top = Math.round((Number(crop.top) || 0) * height);
    right = Math.max(width - Math.round((Number(crop.right) || 0) * width), Math.min(width, left + 1));
    bottom = Math.max(height - Math.round((Number(crop.bottom) || 0) * height), Math.min(height, top + 1));
  }
  const canvas = new OffscreenCanvas(right - left, bottom - top);
  canvas.getContext('2d').drawImage(bitmap, left, top, right - left, bottom - top, 0, 0, right - left, bottom - top);
  bitmap.close();
  const blob = await canvas.convertToBlob(
    type === 'jpeg' ? { type: 'image/jpeg', quality: 0.95 } : { type: 'image/png' }
  );
  return new Uint8Array(await blob.arrayBuffer());
}

export function createImageLoader() {
  const raw = new Map(); // src -> Promise<Uint8Array>

  const get = (src) => {
    if (!raw.has(src)) raw.set(src, fetchBytes(src));
    return raw.get(src);
  };

  /** loadImage(src, crop) -> { data, crop } where crop is what Word still has to apply. */
  async function loadImage(src, crop) {
    const data = await get(src);
    const type = kind(data);
    if (!hasCrop(crop) && type !== 'other') return { data, crop: null };
    try {
      return { data: await reencode(data, crop, type), crop: null };
    } catch {
      return { data, crop };
    }
  }

  loadImage.preload = async (sources) => {
    const queue = [...new Set(sources.filter(Boolean))];
    const workers = Array.from({ length: CONCURRENCY }, async () => {
      while (queue.length) {
        const src = queue.shift();
        await get(src).catch(() => {});
      }
    });
    await Promise.all(workers);
  };

  return loadImage;
}

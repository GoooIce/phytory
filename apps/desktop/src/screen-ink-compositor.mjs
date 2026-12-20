/**
 * Pure-Node Offscreen PNG Decoder/Encoder & Vector Ink Compositor (ADR-0040 §4 / #313).
 *
 * Composites captured display PNG frames with User -> Model Canvas2D ink strokes
 * (`pen`, `rect`, `arrow`) into a single compressed PNG buffer using ONLY Node built-in
 * `node:zlib` — zero external native modules, zero Swift/Metal, zero Windows PEs.
 */
import { deflateSync, inflateSync } from 'node:zlib';
import {
  SCREEN_INK_MAX_SNAPSHOT_BYTES,
  normalizeUserInkStrokes,
  resolveScreenInkPalette,
} from '../../../packages/workbench-protocols/src/screen-ink-contract.mjs';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_PNG_DIMENSION = 16_384;
const MAX_PNG_PIXELS = 64 * 1024 * 1024;

// Standard IEEE 802.3 CRC-32 lookup table for PNG chunks
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffers) {
  let c = 0xffffffff;
  for (const buf of buffers) {
    for (let i = 0; i < buf.length; i += 1) {
      c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32([typeBuf, data]), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Encode an 8-bit RGBA pixel buffer into a valid compressed PNG `Buffer`.
 */
export function encodePngRgba({ width, height, rgba, compressionLevel = 6 }) {
  const w = Math.max(1, Math.trunc(width));
  const h = Math.max(1, Math.trunc(height));
  if (!(rgba instanceof Uint8Array) || rgba.byteLength !== w * h * 4) {
    throw new RangeError(`Expected RGBA buffer of length ${w * h * 4}, received ${rgba?.byteLength ?? 0}`);
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // deflate compression
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // non-interlaced

  const stride = w * 4;
  const raw = Buffer.allocUnsafe((stride + 1) * h);
  for (let y = 0; y < h; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // Filter type 0 (None)
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }
  const compressed = deflateSync(raw, { level: compressionLevel });

  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Decode an 8-bit non-interlaced RGB (colorType 2) or RGBA (colorType 6) PNG into `{ width, height, rgba }`.
 */
export function decodePngRgba(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature');
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks = [];

  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) {
      throw new Error(`Truncated PNG chunk ${type}`);
    }
    if (type === 'IHDR') {
      if (length !== 13) {
        throw new Error(`Invalid PNG IHDR chunk length: ${length}`);
      }
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      interlace = buf[dataStart + 12];
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width > MAX_PNG_DIMENSION || height > MAX_PNG_DIMENSION || width * height > MAX_PNG_PIXELS) {
    throw new Error(`PNG dimensions exceed safety limit (${width}x${height})`);
  }

  if (width <= 0 || height <= 0 || bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format (w=${width}, h=${height}, depth=${bitDepth}, colorType=${colorType}, interlace=${interlace})`);
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const expectedLen = (stride + 1) * height;
  const inflated = inflateSync(Buffer.concat(idatChunks), { maxOutputLength: expectedLen });
  if (inflated.length < expectedLen) {
    throw new Error(`PNG scanline buffer underflow (${inflated.length} < ${expectedLen})`);
  }

  const recon = new Uint8Array(width * height * bpp);
  for (let y = 0; y < height; y += 1) {
    const inRow = y * (stride + 1);
    const filter = inflated[inRow];
    const outRow = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const rawByte = inflated[inRow + 1 + x];
      const left = x >= bpp ? recon[outRow + x - bpp] : 0;
      const up = y > 0 ? recon[outRow - stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? recon[outRow - stride + x - bpp] : 0;
      let val = rawByte;
      if (filter === 1) val = (rawByte + left) & 0xff;
      else if (filter === 2) val = (rawByte + up) & 0xff;
      else if (filter === 3) val = (rawByte + ((left + up) >>> 1)) & 0xff;
      else if (filter === 4) val = (rawByte + paethPredictor(left, up, upLeft)) & 0xff;
      else if (filter !== 0) throw new Error(`Unsupported PNG filter type ${filter}`);
      recon[outRow + x] = val;
    }
  }

  if (bpp === 4) {
    return { width, height, rgba: recon };
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
    rgba[j] = recon[i];
    rgba[j + 1] = recon[i + 1];
    rgba[j + 2] = recon[i + 2];
    rgba[j + 3] = 255;
  }
  return { width, height, rgba };
}

function parseHexRgb(hex) {
  const clean = typeof hex === 'string' && /^#[0-9a-f]{6}$/i.test(hex) ? hex.slice(1) : 'c23a3a';
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function blendPixel(rgba, width, height, x, y, r, g, b, alpha) {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || iy < 0 || ix >= width || iy >= height) return;
  const idx = (iy * width + ix) * 4;
  const a = Math.max(0, Math.min(1, alpha));
  const inv = 1 - a;
  rgba[idx] = Math.round(r * a + rgba[idx] * inv);
  rgba[idx + 1] = Math.round(g * a + rgba[idx + 1] * inv);
  rgba[idx + 2] = Math.round(b * a + rgba[idx + 2] * inv);
  rgba[idx + 3] = 255;
}

function drawDisk(rgba, width, height, cx, cy, radius, rgb, alpha = 0.96) {
  const [r, g, b] = rgb;
  const rad = Math.max(0.75, radius);
  const minX = Math.max(0, Math.floor(cx - rad - 1));
  const maxX = Math.min(width - 1, Math.ceil(cx + rad + 1));
  const minY = Math.max(0, Math.floor(cy - rad - 1));
  const maxY = Math.min(height - 1, Math.ceil(cy + rad + 1));
  for (let py = minY; py <= maxY; py += 1) {
    for (let px = minX; px <= maxX; px += 1) {
      const dist = Math.hypot(px - cx, py - cy);
      if (dist <= rad) {
        blendPixel(rgba, width, height, px, py, r, g, b, alpha);
      } else if (dist < rad + 1) {
        blendPixel(rgba, width, height, px, py, r, g, b, alpha * (1 - (dist - rad)));
      }
    }
  }
}

function drawSegment(rgba, width, height, x0, y0, x1, y1, thickness, rgb) {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(1, Math.ceil(dist * 1.5));
  const radius = Math.max(0.75, thickness / 2);
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    drawDisk(rgba, width, height, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, radius, rgb);
  }
}

function drawFilledTriangle(rgba, width, height, p0, p1, p2, rgb) {
  const [r, g, b] = rgb;
  const minX = Math.max(0, Math.floor(Math.min(p0.x, p1.x, p2.x)));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(p0.x, p1.x, p2.x)));
  const minY = Math.max(0, Math.floor(Math.min(p0.y, p1.y, p2.y)));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(p0.y, p1.y, p2.y)));
  const edge = (a, bPt, c) => (c.x - a.x) * (bPt.y - a.y) - (c.y - a.y) * (bPt.x - a.x);
  for (let py = minY; py <= maxY; py += 1) {
    for (let px = minX; px <= maxX; px += 1) {
      const pt = { x: px + 0.5, y: py + 0.5 };
      const w0 = edge(p1, p2, pt);
      const w1 = edge(p2, p0, pt);
      const w2 = edge(p0, p1, pt);
      const sameSign = (w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0);
      if (sameSign) {
        blendPixel(rgba, width, height, px, py, r, g, b, 0.98);
      }
    }
  }
}

function downscaleRgbaNearest(src, srcW, srcH, dstW, dstH) {
  const out = new Uint8Array(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  for (let y = 0; y < dstH; y += 1) {
    const sy = Math.min(srcH - 1, Math.floor((y + 0.5) * scaleY));
    for (let x = 0; x < dstW; x += 1) {
      const sx = Math.min(srcW - 1, Math.floor((x + 0.5) * scaleX));
      const srcIdx = (sy * srcW + sx) * 4;
      const dstIdx = (y * dstW + x) * 4;
      out[dstIdx] = src[srcIdx];
      out[dstIdx + 1] = src[srcIdx + 1];
      out[dstIdx + 2] = src[srcIdx + 2];
      out[dstIdx + 3] = src[srcIdx + 3];
    }
  }
  return out;
}

/**
 * Composite a captured display PNG frame with normalized User -> Model ink strokes
 * (`pen`, `rect`, `arrow`) into a single compressed PNG image strictly bounded within
 * `SCREEN_INK_MAX_SNAPSHOT_BYTES`.
 */
export function compositeScreenAndInkPng({
  screenPng = null,
  strokes = [],
  displayBounds = { width: 1440, height: 900 },
  theme = 'archival-light',
  maxEdge = 1600,
  maxSnapshotBytes = SCREEN_INK_MAX_SNAPSHOT_BYTES,
  nativeImage = null,
} = {}) {
  const logicalW = Math.max(1, Number(displayBounds?.width) || 1440);
  const logicalH = Math.max(1, Number(displayBounds?.height) || 900);
  const palette = resolveScreenInkPalette(theme);
  const cleanStrokes = normalizeUserInkStrokes(strokes, { width: logicalW, height: logicalH });

  let width;
  let height;
  let rgba;

  if (screenPng && screenPng.byteLength > 0) {
    const decoded = decodePngRgba(screenPng);
    width = decoded.width;
    height = decoded.height;
    rgba = new Uint8Array(decoded.rgba);
  } else {
    // Fallback blank canvas if display frame was unavailable (never fails silently with invalid image)
    const ratio = Math.min(1, maxEdge / Math.max(logicalW, logicalH));
    width = Math.max(1, Math.round(logicalW * ratio));
    height = Math.max(1, Math.round(logicalH * ratio));
    rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i += 1) {
      rgba[i * 4] = 248;
      rgba[i * 4 + 1] = 247;
      rgba[i * 4 + 2] = 244;
      rgba[i * 4 + 3] = 255;
    }
  }

  // Downscale very large 4K/5K screen frames before compositing so output stays crisp and compact
  const longEdge = Math.max(width, height);
  if (maxEdge > 0 && longEdge > maxEdge) {
    const scale = maxEdge / longEdge;
    const nextW = Math.max(1, Math.round(width * scale));
    const nextH = Math.max(1, Math.round(height * scale));
    rgba = downscaleRgbaNearest(rgba, width, height, nextW, nextH);
    width = nextW;
    height = nextH;
  }

  const sx = width / logicalW;
  const sy = height / logicalH;
  const sAvg = (sx + sy) / 2;

  for (const stroke of cleanStrokes) {
    const rgb = parseHexRgb(palette[stroke.color] ?? palette.danger);
    const thickness = Math.max(1.5, stroke.strokeWidth * sAvg);

    if (stroke.tool === 'pen') {
      for (let i = 1; i < stroke.points.length; i += 1) {
        const a = stroke.points[i - 1];
        const b = stroke.points[i];
        drawSegment(rgba, width, height, a.x * sx, a.y * sy, b.x * sx, b.y * sy, thickness, rgb);
      }
    } else if (stroke.tool === 'rect') {
      const x1 = stroke.x * sx;
      const y1 = stroke.y * sy;
      const x2 = (stroke.x + stroke.width) * sx;
      const y2 = (stroke.y + stroke.height) * sy;
      drawSegment(rgba, width, height, x1, y1, x2, y1, thickness, rgb);
      drawSegment(rgba, width, height, x2, y1, x2, y2, thickness, rgb);
      drawSegment(rgba, width, height, x2, y2, x1, y2, thickness, rgb);
      drawSegment(rgba, width, height, x1, y2, x1, y1, thickness, rgb);
    } else if (stroke.tool === 'arrow') {
      const fx = stroke.fromX * sx;
      const fy = stroke.fromY * sy;
      const tx = stroke.toX * sx;
      const ty = stroke.toY * sy;
      drawSegment(rgba, width, height, fx, fy, tx, ty, thickness, rgb);
      const angle = Math.atan2(ty - fy, tx - fx);
      const headLen = Math.max(8, thickness * 4.2);
      const spread = Math.PI / 6;
      drawFilledTriangle(
        rgba,
        width,
        height,
        { x: tx, y: ty },
        { x: tx - headLen * Math.cos(angle - spread), y: ty - headLen * Math.sin(angle - spread) },
        { x: tx - headLen * Math.cos(angle + spread), y: ty - headLen * Math.sin(angle + spread) },
        rgb,
      );
    }
  }

  let buffer = encodePngRgba({ width, height, rgba, compressionLevel: 6 });
  let mediaType = 'image/png';

  // Optional JPEG compression when running inside Electron and PNG exceeds soft budget (900 KB)
  if (
    buffer.byteLength > 900 * 1024
    && nativeImage
    && typeof nativeImage.createFromBuffer === 'function'
  ) {
    try {
      const img = nativeImage.createFromBuffer(buffer);
      if (img && typeof img.toJPEG === 'function') {
        const jpeg = img.toJPEG(82);
        if (jpeg && jpeg.byteLength > 0 && jpeg.byteLength < buffer.byteLength) {
          buffer = jpeg;
          mediaType = 'image/jpeg';
        }
      }
    } catch {
      /* retain PNG if nativeImage JPEG conversion unavailable */
    }
  }

  if (buffer.byteLength > maxSnapshotBytes) {
    const wasJpeg = mediaType === 'image/jpeg';
    const shrink = Math.sqrt((maxSnapshotBytes * 0.75) / buffer.byteLength);
    const nextW = Math.max(1, Math.round(width * shrink));
    const nextH = Math.max(1, Math.round(height * shrink));
    const shrunk = downscaleRgbaNearest(rgba, width, height, nextW, nextH);
    width = nextW;
    height = nextH;
    const shrunkPng = encodePngRgba({ width, height, rgba: shrunk, compressionLevel: 9 });
    buffer = shrunkPng;
    mediaType = 'image/png';
    if (
      (wasJpeg || shrunkPng.byteLength > maxSnapshotBytes)
      && nativeImage
      && typeof nativeImage.createFromBuffer === 'function'
    ) {
      try {
        const img = nativeImage.createFromBuffer(shrunkPng);
        if (img && typeof img.toJPEG === 'function') {
          const jpeg = img.toJPEG(78);
          if (jpeg && jpeg.byteLength > 0 && (wasJpeg || jpeg.byteLength < shrunkPng.byteLength)) {
            buffer = jpeg;
            mediaType = 'image/jpeg';
          }
        }
      } catch {
        /* retain PNG fallback if nativeImage JPEG conversion fails */
      }
    }
  }

  return Object.freeze({
    mediaType,
    width,
    height,
    bytes: buffer.byteLength,
    strokeCount: cleanStrokes.length,
    buffer,
  });
}

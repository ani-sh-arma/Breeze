/**
 * Zero-dependency PNG Codec, Diff Heatmap & Block-SSIM Comparator
 *
 * Pure Node 24 ES module using only `node:zlib`:
 *  - `decodePng(buffer)` — decodes 8-bit RGB (colorType 2) and RGBA (colorType 6)
 *    PNGs across all 5 scanline filters (None, Sub, Up, Average, Paeth) into
 *    normalized `{ width, height, rgba: Uint8Array }`.
 *  - `encodePng(width, height, rgba)` — writes a standard 8-bit RGBA PNG buffer
 *    (signature, IHDR, zlib-deflated IDAT with filter byte 0, IEND + CRC32).
 *  - `comparePngBuffers(baselineBuf, currentBuf, { channelTolerance = 10 })` —
 *    computes pixel diff metrics, meanAbsDelta, 8x8 block luminance SSIM, and a
 *    viewable magenta-over-dimmed-grayscale diff heatmap PNG buffer.
 *  - `computeImageVariance(rgba)` — computes exact population luminance variance
 *    to detect blank or solid-color screenshots.
 */

import zlib from 'node:zlib';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Precomputed IEEE 802.3 CRC-32 lookup table for PNG chunks.
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(typeAscii, data) {
  const typeBuf = Buffer.from(typeAscii, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.allocUnsafe(4 + data.length);
  typeBuf.copy(crcInput, 0);
  data.copy(crcInput, 4);

  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lenBuf, crcInput, crcBuf]);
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

function toNodeBuffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new TypeError('Expected a Buffer or Uint8Array PNG input');
}

/**
 * Decode an 8-bit RGB or RGBA non-interlaced PNG buffer.
 * @param {Buffer|Uint8Array} buffer
 * @returns {{ width: number, height: number, rgba: Uint8Array }}
 */
export function decodePng(buffer) {
  const buf = toNodeBuffer(buffer);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('Invalid PNG signature');
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let compressionMethod = 0;
  let filterMethod = 0;
  let interlaceMethod = 0;
  let sawIhdr = false;
  const idatChunks = [];

  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) {
      throw new Error(`Truncated PNG chunk "${type}" at offset ${offset}`);
    }

    if (type === 'IHDR') {
      if (length !== 13) {
        throw new Error(`Invalid IHDR length: ${length}`);
      }
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      compressionMethod = buf[dataStart + 10];
      filterMethod = buf[dataStart + 11];
      interlaceMethod = buf[dataStart + 12];
      sawIhdr = true;
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4; // advance past CRC
  }

  if (!sawIhdr || width <= 0 || height <= 0) {
    throw new Error(`Invalid PNG dimensions (${width}x${height})`);
  }
  if (compressionMethod !== 0 || filterMethod !== 0) {
    throw new Error(`Unsupported PNG compression/filter method (${compressionMethod}/${filterMethod})`);
  }
  if (interlaceMethod !== 0) {
    throw new Error(`Unsupported interlaced PNG (interlaceMethod=${interlaceMethod})`);
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType}); expected 8-bit RGB/RGBA`);
  }
  if (idatChunks.length === 0) {
    throw new Error('PNG contains no IDAT chunks');
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const expectedRawBytes = height * (stride + 1);
  if (raw.length < expectedRawBytes) {
    throw new Error(`Truncated PNG IDAT payload (got ${raw.length} bytes, expected >= ${expectedRawBytes})`);
  }

  const unfiltered = new Uint8Array(height * stride);
  let rawOffset = 0;

  for (let y = 0; y < height; y++) {
    const filter = raw[rawOffset++];
    const rowStart = y * stride;
    const prevRowStart = (y - 1) * stride;

    switch (filter) {
      case 0: // None
        unfiltered.set(raw.subarray(rawOffset, rawOffset + stride), rowStart);
        rawOffset += stride;
        break;
      case 1: // Sub
        for (let x = 0; x < stride; x++) {
          const byte = raw[rawOffset++];
          const a = x >= bpp ? unfiltered[rowStart + x - bpp] : 0;
          unfiltered[rowStart + x] = (byte + a) & 0xff;
        }
        break;
      case 2: // Up
        for (let x = 0; x < stride; x++) {
          const byte = raw[rawOffset++];
          const b = y > 0 ? unfiltered[prevRowStart + x] : 0;
          unfiltered[rowStart + x] = (byte + b) & 0xff;
        }
        break;
      case 3: // Average
        for (let x = 0; x < stride; x++) {
          const byte = raw[rawOffset++];
          const a = x >= bpp ? unfiltered[rowStart + x - bpp] : 0;
          const b = y > 0 ? unfiltered[prevRowStart + x] : 0;
          unfiltered[rowStart + x] = (byte + ((a + b) >> 1)) & 0xff;
        }
        break;
      case 4: // Paeth
        for (let x = 0; x < stride; x++) {
          const byte = raw[rawOffset++];
          const a = x >= bpp ? unfiltered[rowStart + x - bpp] : 0;
          const b = y > 0 ? unfiltered[prevRowStart + x] : 0;
          const c = x >= bpp && y > 0 ? unfiltered[prevRowStart + x - bpp] : 0;
          unfiltered[rowStart + x] = (byte + paethPredictor(a, b, c)) & 0xff;
        }
        break;
      default:
        throw new Error(`Unsupported PNG scanline filter type: ${filter}`);
    }
  }

  if (colorType === 6) {
    return { width, height, rgba: unfiltered };
  }

  // Promote RGB -> RGBA with opaque alpha=255.
  const pixelCount = width * height;
  const rgba = new Uint8Array(pixelCount * 4);
  for (let i = 0, src = 0, dst = 0; i < pixelCount; i++, src += 3, dst += 4) {
    rgba[dst] = unfiltered[src];
    rgba[dst + 1] = unfiltered[src + 1];
    rgba[dst + 2] = unfiltered[src + 2];
    rgba[dst + 3] = 255;
  }
  return { width, height, rgba };
}

/**
 * Encode an 8-bit RGBA pixel buffer into a valid PNG Buffer.
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array|Buffer} rgba
 * @returns {Buffer}
 */
export function encodePng(width, height, rgba) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`Invalid PNG dimensions (${width}x${height})`);
  }
  const stride = width * 4;
  const expectedLength = height * stride;
  if (!rgba || typeof rgba.length !== 'number' || rgba.length < expectedLength) {
    throw new Error(`Invalid RGBA buffer length (got ${rgba?.length ?? 0}, expected >= ${expectedLength})`);
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression method: deflate
  ihdr[11] = 0; // filter method: adaptive
  ihdr[12] = 0; // interlace method: none

  const raw = Buffer.allocUnsafe(height * (stride + 1));
  const srcView = rgba instanceof Uint8Array
    ? rgba
    : Uint8Array.from(rgba);

  for (let y = 0; y < height; y++) {
    const rawRowStart = y * (stride + 1);
    const srcRowStart = y * stride;
    raw[rawRowStart] = 0; // filter byte 0 (None)
    raw.set(srcView.subarray(srcRowStart, srcRowStart + stride), rawRowStart + 1);
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });

  return Buffer.concat([
    PNG_SIG,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Compute population variance of Rec.601 luminance across an RGBA buffer.
 * Solid/blank images return 0.
 * @param {Uint8Array|Buffer} rgba
 * @returns {number}
 */
export function computeImageVariance(rgba) {
  if (!rgba || typeof rgba.length !== 'number' || rgba.length < 4) {
    return 0;
  }
  const pixelCount = Math.floor(rgba.length / 4);
  if (pixelCount <= 0) return 0;

  let sum = 0;
  for (let i = 0; i < pixelCount * 4; i += 4) {
    sum += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  }
  const mean = sum / pixelCount;

  let sqDiffSum = 0;
  for (let i = 0; i < pixelCount * 4; i += 4) {
    const luma = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    const diff = luma - mean;
    sqDiffSum += diff * diff;
  }

  return Math.round((sqDiffSum / pixelCount) * 1000) / 1000;
}

function computeBlockSsim(lumaA, lumaB, width, height, blockSize = 8) {
  // Standard SSIM stability constants for 8-bit luminance [0, 255].
  const C1 = (0.01 * 255) ** 2; // 6.5025
  const C2 = (0.03 * 255) ** 2; // 58.5225

  let totalSsim = 0;
  let blockCount = 0;

  for (let by = 0; by < height; by += blockSize) {
    const yEnd = Math.min(by + blockSize, height);
    for (let bx = 0; bx < width; bx += blockSize) {
      const xEnd = Math.min(bx + blockSize, width);
      const count = (yEnd - by) * (xEnd - bx);
      if (count <= 0) continue;

      let sumX = 0;
      let sumY = 0;
      for (let y = by; y < yEnd; y++) {
        const row = y * width;
        for (let x = bx; x < xEnd; x++) {
          const idx = row + x;
          sumX += lumaA[idx];
          sumY += lumaB[idx];
        }
      }

      const muX = sumX / count;
      const muY = sumY / count;

      let varX = 0;
      let varY = 0;
      let covXY = 0;
      for (let y = by; y < yEnd; y++) {
        const row = y * width;
        for (let x = bx; x < xEnd; x++) {
          const idx = row + x;
          const dx = lumaA[idx] - muX;
          const dy = lumaB[idx] - muY;
          varX += dx * dx;
          varY += dy * dy;
          covXY += dx * dy;
        }
      }

      if (count > 1) {
        varX /= count;
        varY /= count;
        covXY /= count;
      }

      const num = (2 * muX * muY + C1) * (2 * covXY + C2);
      const den = (muX * muX + muY * muY + C1) * (varX + varY + C2);
      const ssim = den > 0 ? num / den : 1;
      totalSsim += Math.max(0, Math.min(1, ssim));
      blockCount++;
    }
  }

  if (blockCount === 0) return 1;
  const meanSsim = totalSsim / blockCount;
  if (meanSsim >= 0.999999999) return 1;
  return Math.round(meanSsim * 1_000_000) / 1_000_000;
}

/**
 * Compare two PNG buffers and generate pixel diff statistics, 8x8 block SSIM,
 * and a magenta-over-dimmed-grayscale diff heatmap PNG buffer.
 * @param {Buffer|Uint8Array} baselineBuf
 * @param {Buffer|Uint8Array} currentBuf
 * @param {{ channelTolerance?: number }} [options]
 */
export function comparePngBuffers(baselineBuf, currentBuf, { channelTolerance = 10 } = {}) {
  const base = decodePng(baselineBuf);
  const curr = decodePng(currentBuf);

  const sizeMismatch = base.width !== curr.width || base.height !== curr.height;
  const width = Math.max(base.width, curr.width);
  const height = Math.max(base.height, curr.height);
  const totalPixels = width * height;

  const lumaA = new Float64Array(totalPixels);
  const lumaB = new Float64Array(totalPixels);
  const diffRgba = new Uint8Array(totalPixels * 4);

  let diffPixelCount = 0;
  let sumAbsDelta = 0;

  for (let y = 0; y < height; y++) {
    const inBaseY = y < base.height;
    const inCurrY = y < curr.height;
    for (let x = 0; x < width; x++) {
      const pIdx = y * width + x;
      const outIdx = pIdx * 4;
      const inBase = inBaseY && x < base.width;
      const inCurr = inCurrY && x < curr.width;

      let r1 = 0, g1 = 0, b1 = 0, a1 = 0;
      let r2 = 0, g2 = 0, b2 = 0, a2 = 0;

      if (inBase) {
        const idx1 = (y * base.width + x) * 4;
        r1 = base.rgba[idx1];
        g1 = base.rgba[idx1 + 1];
        b1 = base.rgba[idx1 + 2];
        a1 = base.rgba[idx1 + 3];
      }
      if (inCurr) {
        const idx2 = (y * curr.width + x) * 4;
        r2 = curr.rgba[idx2];
        g2 = curr.rgba[idx2 + 1];
        b2 = curr.rgba[idx2 + 2];
        a2 = curr.rgba[idx2 + 3];
      }

      const lyA = 0.299 * r1 + 0.587 * g1 + 0.114 * b1;
      const lyB = 0.299 * r2 + 0.587 * g2 + 0.114 * b2;
      lumaA[pIdx] = lyA;
      lumaB[pIdx] = lyB;

      const dr = Math.abs(r1 - r2);
      const dg = Math.abs(g1 - g2);
      const db = Math.abs(b1 - b2);
      const da = Math.abs(a1 - a2);

      sumAbsDelta += dr + dg + db;

      const changed = !inBase || !inCurr || Math.max(dr, dg, db, da) > channelTolerance;
      if (changed) {
        diffPixelCount++;
        // Bright magenta highlight for changed pixels.
        diffRgba[outIdx] = 255;
        diffRgba[outIdx + 1] = 0;
        diffRgba[outIdx + 2] = 220;
        diffRgba[outIdx + 3] = 255;
      } else {
        // Dimmed grayscale base image for unchanged pixels.
        const dimmed = Math.round(lyB * 0.42);
        diffRgba[outIdx] = dimmed;
        diffRgba[outIdx + 1] = dimmed;
        diffRgba[outIdx + 2] = dimmed;
        diffRgba[outIdx + 3] = 255;
      }
    }
  }

  const diffPct = totalPixels > 0 ? Math.round((diffPixelCount / totalPixels) * 10000) / 100 : 0;
  const meanAbsDelta = totalPixels > 0 ? Math.round((sumAbsDelta / (totalPixels * 3)) * 1000) / 1000 : 0;
  const blockSsim = computeBlockSsim(lumaA, lumaB, width, height, 8);
  const diffPngBuffer = encodePng(width, height, diffRgba);

  return {
    width,
    height,
    sizeMismatch,
    diffPixelCount,
    diffPct,
    meanAbsDelta,
    blockSsim,
    diffPngBuffer,
  };
}

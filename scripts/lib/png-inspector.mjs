/**
 * Zero-dependency PNG Decoder & Rendered Pixel Region Inspector
 *
 * Decodes real RGBA/RGB PNG screenshots captured via WebDriver BiDi using Node's
 * built-in `zlib.inflateSync` so autonomous agents can mathematically verify:
 *  - Actual rendered WebRender pixel RGBs in toolbar, sidebar, URL bar, and viewport
 *  - Luminance differences between Dark & Light themes
 *  - Non-blank rendering / color distance against Breeze palette hex tokens
 */

import zlib from 'node:zlib';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('Invalid PNG signature');
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlaceMethod = 0;
  const idatChunks = [];

  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > buf.length) break;

    if (type === 'IHDR') {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      interlaceMethod = buf[dataStart + 12];
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4; // skip CRC
  }

  if (width <= 0 || height <= 0) {
    throw new Error(`Invalid PNG dimensions (${width}x${height})`);
  }
  if (interlaceMethod !== 0) {
    throw new Error(`Unsupported interlaced PNG (interlaceMethod=${interlaceMethod})`);
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType})`);
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const expectedRawBytes = height * (stride + 1);
  if (raw.length < expectedRawBytes) {
    throw new Error(`Truncated PNG IDAT payload (got ${raw.length} bytes, expected >= ${expectedRawBytes})`);
  }
  const pixels = Buffer.alloc(height * stride);

  let rawOffset = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[rawOffset++];
    const rowStart = y * stride;
    const prevRowStart = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const byte = raw[rawOffset++];
      const a = x >= bpp ? pixels[rowStart + x - bpp] : 0;
      const b = y > 0 ? pixels[prevRowStart + x] : 0;
      const c = x >= bpp && y > 0 ? pixels[prevRowStart + x - bpp] : 0;

      let val;
      switch (filter) {
        case 0:
          val = byte;
          break;
        case 1:
          val = (byte + a) & 0xff;
          break;
        case 2:
          val = (byte + b) & 0xff;
          break;
        case 3:
          val = (byte + ((a + b) >> 1)) & 0xff;
          break;
        case 4:
          val = (byte + paethPredictor(a, b, c)) & 0xff;
          break;
        default:
          throw new Error(`Unsupported PNG filter ${filter}`);
      }
      pixels[rowStart + x] = val;
    }
  }

  return { width, height, bpp, pixels };
}

export function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  const n = Number.parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbDistance([r1, g1, b1], [r2, g2, b2]) {
  return Math.sqrt((r1 - r2) ** 2 + (g1 - g2) ** 2 + (b1 - b2) ** 2);
}

export function sampleRegionMedianRgb(decoded, { x, y, w, h }) {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(decoded.width, Math.floor(x + w));
  const y1 = Math.min(decoded.height, Math.floor(y + h));

  const rs = [];
  const gs = [];
  const bs = [];
  const stepX = Math.max(1, Math.floor((x1 - x0) / 24));
  const stepY = Math.max(1, Math.floor((y1 - y0) / 16));

  for (let py = y0; py < y1; py += stepY) {
    for (let px = x0; px < x1; px += stepX) {
      const idx = (py * decoded.width + px) * decoded.bpp;
      rs.push(decoded.pixels[idx]);
      gs.push(decoded.pixels[idx + 1]);
      bs.push(decoded.pixels[idx + 2]);
    }
  }

  if (rs.length === 0) return { rgb: [0, 0, 0], luma: 0, samples: 0 };
  const med = (arr) => {
    arr.sort((a, b) => a - b);
    return arr[Math.floor(arr.length / 2)];
  };
  const rgb = [med(rs), med(gs), med(bs)];
  const luma = Math.round((0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) * 10) / 10;
  return { rgb, luma, samples: rs.length };
}

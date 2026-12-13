import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function insideRoundedRect(x, y, width, height, pad, radius) {
  const minX = pad;
  const maxX = width - 1 - pad;
  const minY = pad;
  const maxY = height - 1 - pad;
  if (x < minX || x > maxX || y < minY || y > maxY) return false;
  const cx = Math.max(minX + radius, Math.min(maxX - radius, x));
  const cy = Math.max(minY + radius, Math.min(maxY - radius, y));
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

function insideCircle(x, y, cx, cy, r) {
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

function renderCloudPng(width, height, { rounded = true } = {}) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  const minDim = Math.min(width, height);
  const pad = rounded ? Math.max(1, Math.round(minDim * 0.047)) : 0;
  const radius = rounded ? Math.max(2, Math.round(minDim * 0.2)) : 0;

  const cx = width / 2;
  const cy = height / 2;
  const scale = minDim / 256;

  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const rowStart = y * (width * 4 + 1) + 1;
      const idx = rowStart + x * 4;

      if (rounded && !insideRoundedRect(x, y, width, height, pad, radius)) {
        raw[idx] = 0;
        raw[idx + 1] = 0;
        raw[idx + 2] = 0;
        raw[idx + 3] = 0;
        continue;
      }

      const t = (x + y) / (width + height);
      const bgR = Math.round(26 + (52 - 26) * t);
      const bgG = Math.round(115 + (168 - 115) * t);
      const bgB = Math.round(232 + (83 - 232) * t);

      const inCloud =
        insideCircle(x, y, cx, cy - 14 * scale, 40 * scale) ||
        insideCircle(x, y, cx - 36 * scale, cy + 6 * scale, 30 * scale) ||
        insideCircle(x, y, cx + 36 * scale, cy + 6 * scale, 28 * scale) ||
        (x >= cx - 36 * scale &&
          x <= cx + 36 * scale &&
          y >= cy &&
          y <= cy + 36 * scale);

      if (inCloud) {
        raw[idx] = 255;
        raw[idx + 1] = 255;
        raw[idx + 2] = 255;
        raw[idx + 3] = 255;
      } else {
        raw[idx] = bgR;
        raw[idx + 1] = bgG;
        raw[idx + 2] = bgB;
        raw[idx + 3] = 255;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

const outDir = path.join(process.cwd(), 'build');
const appxDir = path.join(outDir, 'appx');
fs.mkdirSync(appxDir, { recursive: true });

const png256 = renderCloudPng(256, 256, { rounded: true });
fs.writeFileSync(path.join(outDir, 'icon.png'), png256);

// Windows ICO container wrapping 256x256 PNG
const icoHeader = Buffer.alloc(6);
icoHeader.writeUInt16LE(0, 0);
icoHeader.writeUInt16LE(1, 2);
icoHeader.writeUInt16LE(1, 4);

const icoEntry = Buffer.alloc(16);
icoEntry[0] = 0;
icoEntry[1] = 0;
icoEntry[2] = 0;
icoEntry[3] = 0;
icoEntry.writeUInt16LE(1, 4);
icoEntry.writeUInt16LE(32, 6);
icoEntry.writeUInt32LE(png256.length, 8);
icoEntry.writeUInt32LE(22, 12);

fs.writeFileSync(path.join(outDir, 'icon.ico'), Buffer.concat([icoHeader, icoEntry, png256]));

// Microsoft Store AppX / MSIX tile assets
fs.writeFileSync(path.join(appxDir, 'StoreLogo.png'), renderCloudPng(50, 50, { rounded: true }));
fs.writeFileSync(path.join(appxDir, 'Square44x44Logo.png'), renderCloudPng(44, 44, { rounded: true }));
fs.writeFileSync(path.join(appxDir, 'Square150x150Logo.png'), renderCloudPng(150, 150, { rounded: false }));
fs.writeFileSync(path.join(appxDir, 'Wide310x150Logo.png'), renderCloudPng(310, 150, { rounded: false }));

console.log('Generated build/icon.png, build/icon.ico, and build/appx/* Store assets');

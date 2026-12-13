import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SIZE = 256;
const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE);

function setPixel(x, y, r, g, b, a = 255) {
  if (x < 0 || x >= SIZE || y < 0 || y >= SIZE) return;
  const rowStart = y * (SIZE * 4 + 1) + 1;
  const idx = rowStart + x * 4;
  raw[idx] = r;
  raw[idx + 1] = g;
  raw[idx + 2] = b;
  raw[idx + 3] = a;
}

function insideRoundedRect(x, y, pad, radius) {
  const min = pad;
  const max = SIZE - 1 - pad;
  if (x < min || x > max || y < min || y > max) return false;
  const cx = Math.max(min + radius, Math.min(max - radius, x));
  const cy = Math.max(min + radius, Math.min(max - radius, y));
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

function insideCircle(x, y, cx, cy, r) {
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0; // filter type 0
  for (let x = 0; x < SIZE; x++) {
    if (!insideRoundedRect(x, y, 12, 52)) {
      setPixel(x, y, 0, 0, 0, 0);
      continue;
    }

    // Blue-to-emerald gradient background
    const t = (x + y) / (2 * SIZE);
    const bgR = Math.round(26 + (52 - 26) * t);
    const bgG = Math.round(115 + (168 - 115) * t);
    const bgB = Math.round(232 + (83 - 232) * t);

    // Crisp white cloud silhouette in center
    const inCloud =
      insideCircle(x, y, 128, 114, 40) ||
      insideCircle(x, y, 92, 134, 30) ||
      insideCircle(x, y, 164, 134, 28) ||
      (x >= 92 && x <= 164 && y >= 128 && y <= 164);

    if (inCloud) {
      setPixel(x, y, 255, 255, 255, 255);
    } else {
      setPixel(x, y, bgR, bgG, bgB, 255);
    }
  }
}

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

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const idat = zlib.deflateSync(raw, { level: 9 });
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  makeChunk('IHDR', ihdr),
  makeChunk('IDAT', idat),
  makeChunk('IEND', Buffer.alloc(0)),
]);

const outDir = path.join(process.cwd(), 'build');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon.png'), png);

// Wrap 256x256 PNG inside a standard Windows ICO container (supported by Vista+)
const icoHeader = Buffer.alloc(6);
icoHeader.writeUInt16LE(0, 0); // reserved
icoHeader.writeUInt16LE(1, 2); // type: 1 = icon
icoHeader.writeUInt16LE(1, 4); // count: 1 image

const icoEntry = Buffer.alloc(16);
icoEntry[0] = 0; // width: 0 means 256
icoEntry[1] = 0; // height: 0 means 256
icoEntry[2] = 0; // color count
icoEntry[3] = 0; // reserved
icoEntry.writeUInt16LE(1, 4); // color planes
icoEntry.writeUInt16LE(32, 6); // bits per pixel
icoEntry.writeUInt32LE(png.length, 8); // image byte size
icoEntry.writeUInt32LE(22, 12); // offset (6 + 16)

const ico = Buffer.concat([icoHeader, icoEntry, png]);
fs.writeFileSync(path.join(outDir, 'icon.ico'), ico);
console.log('Generated build/icon.png and build/icon.ico');

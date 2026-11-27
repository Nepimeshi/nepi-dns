const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Pure Node 256x256 PNG + ICO generator for Nepi DNS
const size = 256;
const raw = Buffer.alloc(size * (size * 4 + 1));

function clamp(v, min = 0, max = 255) {
  return Math.max(min, Math.min(max, Math.round(v)));
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq ? ((px - x1) * dx + (py - y1) * dy) / lenSq : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

const cx = size / 2;
const cy = size / 2;

for (let y = 0; y < size; y++) {
  const rowStart = y * (size * 4 + 1);
  raw[rowStart] = 0; // filter none
  for (let x = 0; x < size; x++) {
    const idx = rowStart + 1 + x * 4;
    const nx = (x - cx) / (size / 2);
    const ny = (y - cy) / (size / 2);

    // Rounded square SDF
    const rx = Math.abs(nx) - 0.68;
    const ry = Math.abs(ny) - 0.68;
    const cornerDist = Math.hypot(Math.max(rx, 0), Math.max(ry, 0)) + Math.min(Math.max(rx, ry), 0) - 0.24;

    if (cornerDist > 0.015) {
      raw[idx] = 0;
      raw[idx + 1] = 0;
      raw[idx + 2] = 0;
      raw[idx + 3] = 0;
      continue;
    }

    const alphaEdge = cornerDist < 0 ? 1 : Math.max(0, 1 - cornerDist / 0.015);

    // Deep indigo -> cyan -> emerald diagonal gradient background
    const t = Math.max(0, Math.min(1, (x + y) / (size * 2)));
    let r = 20 + t * 14;
    let g = 24 + t * 52;
    let b = 62 + (1 - t) * 70 + t * 55;

    // Bright glowing inner radial bloom
    const rDist = Math.hypot(nx, ny);
    const glow = Math.max(0, 1 - rDist * 1.15);
    r += glow * 65;
    g += glow * 95;
    b += glow * 130;

    // Draw crisp glowing isometric hexagon prism (Nepi DNS emblem)
    const R = 74;
    const pts = [];
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i - Math.PI / 2;
      pts.push([cx + Math.cos(a) * R, cy + Math.sin(a) * R]);
    }
    let minD = 999;
    for (let i = 0; i < 6; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % 6];
      minD = Math.min(minD, distToSegment(x, y, x1, y1, x2, y2));
    }
    // Inner Y spokes
    minD = Math.min(minD, distToSegment(x, y, cx, cy, pts[1][0], pts[1][1]));
    minD = Math.min(minD, distToSegment(x, y, cx, cy, pts[3][0], pts[3][1]));
    minD = Math.min(minD, distToSegment(x, y, cx, cy, pts[5][0], pts[5][1]));

    if (minD < 9) {
      const lineMix = minD < 6.5 ? 1 : Math.max(0, 1 - (minD - 6.5) / 2.5);
      r = r * (1 - lineMix) + 245 * lineMix;
      g = g * (1 - lineMix) + 252 * lineMix;
      b = b * (1 - lineMix) + 255 * lineMix;
    } else if (minD < 18) {
      const halo = (1 - (minD - 9) / 9) * 0.45;
      r += halo * 90;
      g += halo * 210;
      b += halo * 240;
    }

    raw[idx] = clamp(r);
    raw[idx + 1] = clamp(g);
    raw[idx + 2] = clamp(b);
    raw[idx + 3] = clamp(alphaEdge * 255);
  }
}

// CRC32 for PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(size, 0);
ihdr.writeUInt32BE(size, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const idat = zlib.deflateSync(raw, { level: 9 });
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  pngChunk('IHDR', ihdr),
  pngChunk('IDAT', idat),
  pngChunk('IEND', Buffer.alloc(0))
]);

// Wrap 256x256 PNG inside valid Windows .ICO container (Vista+ standard)
const icoHeader = Buffer.alloc(6);
icoHeader.writeUInt16LE(0, 0); // reserved
icoHeader.writeUInt16LE(1, 2); // type 1 = ICO
icoHeader.writeUInt16LE(1, 4); // 1 image

const icoEntry = Buffer.alloc(16);
icoEntry[0] = 0; // 0 means 256px
icoEntry[1] = 0;
icoEntry[2] = 0;
icoEntry[3] = 0;
icoEntry.writeUInt16LE(1, 4); // color planes
icoEntry.writeUInt16LE(32, 6); // bits per pixel
icoEntry.writeUInt32LE(png.length, 8); // size
icoEntry.writeUInt32LE(22, 12); // offset (6 + 16)

const ico = Buffer.concat([icoHeader, icoEntry, png]);

const outDir = path.join(__dirname, '..', 'assets');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon.png'), png);
fs.writeFileSync(path.join(outDir, 'icon.ico'), ico);
console.log('Generated assets/icon.png and assets/icon.ico successfully!');

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const rootDir = path.resolve(import.meta.dirname, '..');
const sourceIcon = path.join(rootDir, 'public', 'icons', 'icon.png');
const iconsDir = path.join(rootDir, 'public', 'icons');
const publicDir = path.join(rootDir, 'public');
const appDir = path.join(rootDir, 'src', 'app');

const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let j = 0; j < 8; j += 1) {
    c = c & 1 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  crcTable[i] = c;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createChunk(type, data) {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, 'ascii');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  return chunk;
}

function createSolidBadgePng(width, height, bg = [9, 10, 16, 255], fg = [99, 102, 241, 255]) {
  const rowSize = width * 4;
  const rawData = Buffer.alloc((rowSize + 1) * height);
  const radius = width * 0.42;

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * (rowSize + 1);
    rawData[rowOffset] = 0;
    for (let x = 0; x < width; x += 1) {
      const pixelOffset = rowOffset + 1 + x * 4;
      const dx = x - width / 2;
      const dy = y - height / 2;
      const px = Math.hypot(dx, dy) <= radius ? fg : bg;
      rawData[pixelOffset] = px[0];
      rawData[pixelOffset + 1] = px[1];
      rawData[pixelOffset + 2] = px[2];
      rawData[pixelOffset + 3] = px[3];
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    createChunk('IHDR', ihdr),
    createChunk('IDAT', zlib.deflateSync(rawData)),
    createChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function generate() {
  let sharpLib = null;
  try {
    const mod = await import('sharp');
    sharpLib = mod.default || mod;
  } catch {
    sharpLib = null;
  }

  fs.mkdirSync(iconsDir, { recursive: true });
  fs.mkdirSync(appDir, { recursive: true });

  if (sharpLib && fs.existsSync(sourceIcon)) {
    await sharpLib(sourceIcon).resize(192, 192).png({ quality: 95 }).toFile(path.join(iconsDir, 'icon-192.png'));
    await sharpLib(sourceIcon).resize(512, 512).png({ quality: 95 }).toFile(path.join(iconsDir, 'icon-512.png'));
    const innerSize = Math.round(512 * 0.85);
    const innerBuf = await sharpLib(sourceIcon).resize(innerSize, innerSize).toBuffer();
    await sharpLib({
      create: { width: 512, height: 512, channels: 4, background: { r: 9, g: 10, b: 16, alpha: 1 } },
    })
      .composite([{ input: innerBuf, gravity: 'center' }])
      .png()
      .toFile(path.join(iconsDir, 'icon-maskable-512.png'));
    await sharpLib(sourceIcon).resize(180, 180).png({ quality: 95 }).toFile(path.join(iconsDir, 'apple-touch-icon.png'));
    await sharpLib(sourceIcon).resize(32, 32).png().toFile(path.join(publicDir, 'favicon.png'));
    const favIcoBuf = await sharpLib(sourceIcon).resize(48, 48).png().toBuffer();
    fs.writeFileSync(path.join(publicDir, 'favicon.ico'), favIcoBuf);
    fs.writeFileSync(path.join(appDir, 'favicon.ico'), favIcoBuf);
    fs.writeFileSync(path.join(appDir, 'icon.png'), await sharpLib(sourceIcon).resize(64, 64).png().toBuffer());
    console.log('All icons generated via sharp successfully!');
    return;
  }

  // Fallback built-in PNG generator when optional `sharp` package is not installed.
  fs.writeFileSync(path.join(iconsDir, 'icon-192.png'), createSolidBadgePng(192, 192));
  fs.writeFileSync(path.join(iconsDir, 'icon-512.png'), createSolidBadgePng(512, 512));
  fs.writeFileSync(path.join(iconsDir, 'icon-maskable-512.png'), createSolidBadgePng(512, 512));
  fs.writeFileSync(path.join(iconsDir, 'apple-touch-icon.png'), createSolidBadgePng(180, 180));
  fs.writeFileSync(path.join(publicDir, 'favicon.png'), createSolidBadgePng(32, 32));
  const favBuf = createSolidBadgePng(48, 48);
  fs.writeFileSync(path.join(publicDir, 'favicon.ico'), favBuf);
  fs.writeFileSync(path.join(appDir, 'favicon.ico'), favBuf);
  fs.writeFileSync(path.join(appDir, 'icon.png'), createSolidBadgePng(64, 64));
  console.log('All icons generated using built-in Node fallback!');
}

generate().catch(err => {
  console.error('Error generating icons:', err);
  process.exit(1);
});

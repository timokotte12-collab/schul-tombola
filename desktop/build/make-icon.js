'use strict';
// Builds build/icon.ico (PNG-in-ICO, 16-256 px) from public/icons/icon-512.png. Run: electron build/make-icon.js
const { app, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const SIZES = [256, 64, 48, 32, 24, 16];
function ico(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, e);
    header.writeUInt8(size >= 256 ? 0 : size, e + 1);
    header.writeUInt16LE(1, e + 4);
    header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(data.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...pngs.map((p) => p.data)]);
}
app.whenReady().then(() => {
  const src = nativeImage.createFromPath(path.join(__dirname, '..', '..', 'public', 'icons', 'icon-512.png'));
  const pngs = SIZES.map((size) => ({ size, data: src.resize({ width: size, height: size, quality: 'best' }).toPNG() }));
  fs.writeFileSync(path.join(__dirname, 'icon.ico'), ico(pngs));
  fs.writeFileSync(path.join(__dirname, 'icon.png'), pngs[0].data);
  app.quit();
});

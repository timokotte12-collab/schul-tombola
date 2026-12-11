// Builds dist/Webhus Dashboard-win32-x64 from the installed Electron runtime: no second download,
// no zip extraction (extract-zip stalls under Node 26). Run: npm run package
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as ResEdit from 'resedit';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const NAME = pkg.productName;
const electronDist = path.join(root, 'node_modules', 'electron', 'dist');
const out = path.join(root, 'dist', `${NAME}-win32-x64`);
const stage = path.join(root, 'dist', '.stage');
const exe = path.join(out, `${NAME}.exe`);

if (!fs.existsSync(path.join(electronDist, 'electron.exe'))) {
  throw new Error('Electron runtime missing: node_modules/electron/dist/electron.exe (npm install)');
}

// 1. Runtime
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(electronDist, out, { recursive: true });
fs.renameSync(path.join(out, 'electron.exe'), exe);
fs.rmSync(path.join(out, 'resources', 'default_app.asar'), { force: true });

// 2. App code as resources/app.asar (only src/ and a stripped package.json)
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });
fs.cpSync(path.join(root, 'src'), path.join(stage, 'src'), { recursive: true });
const { name, productName, version, description, main, author } = pkg;
fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({ name, productName, version, description, main, author }, null, 2));
await asar.createPackage(stage, path.join(out, 'resources', 'app.asar'));
fs.rmSync(stage, { recursive: true, force: true });

// 3. Icon and version info in the .exe
const image = ResEdit.NtExecutable.from(fs.readFileSync(exe), { ignoreCert: true });
const res = ResEdit.NtExecutableResource.from(image);
const ico = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(root, 'build', 'icon.ico')));
const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
const groupId = groups[0]?.id ?? 1;
const lang = groups[0]?.lang ?? 1033;
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groupId, lang, ico.icons.map((i) => i.data));

const [vi] = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
const [major, minor, patch] = version.split('.').map(Number);
const strings = {
  ProductName: NAME,
  FileDescription: NAME,
  CompanyName: 'Kotte dat Webhus',
  LegalCopyright: `© ${new Date().getFullYear()} Kotte dat Webhus`,
  OriginalFilename: `${NAME}.exe`,
  InternalName: NAME,
  FileVersion: version,
  ProductVersion: version,
};
for (const l of vi.getAllLanguagesForStringValues()) vi.setStringValues(l, strings);
vi.setFileVersion(major, minor, patch, 0);
vi.setProductVersion(major, minor, patch, 0);
vi.outputToResourceEntries(res.entries);
res.outputResource(image);
fs.writeFileSync(exe, Buffer.from(image.generate()));

console.log(`built: ${out}`);

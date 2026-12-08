// Builds dist/GarSellerAssistant-v<version>.zip: unzip anywhere and double-click GarSellerAssistant.exe.
// Usage: node tools/package.js   (after `npm install`)
// No-Node branch: the zip holds the small Windows app (GarSellerAssistant.exe, see host/) and app/ with the
// window (ui/, including the app logic bundled into ui/core.js), the item link database and a fresh price
// snapshot. The window uses the Microsoft Edge WebView2 Runtime built into Windows 10 and 11, so neither a
// browser engine nor Node.js is bundled. Node.js is only used here, to build.
// It never includes the data/ folder (your personal lists, sales and API keys).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { UA, isLinkId, norm } from '../lib/links.js';
import { LedgerReader } from '../lib/ledger.js';
import { readJson, writeJson } from '../lib/store.js';
import { displayVersion } from '../lib/core.js';
import { buildHost } from './build-host.mjs';
import { buildCore } from './build-core.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = readJson(path.join(root, 'package.json'));
const version = displayVersion(pkg.version);
const seed = path.join(root, 'seed');
const step = (m) => console.log(`\n== ${m}`);
const get = async (url) => {
  const r = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
};

// 1. Link database
step('Item link database');
// seed/item-links.json is the shipped link list. Each build adds links for items it doesn't have yet,
// from your game ledgers and mnm-db's open data. Existing entries are never changed.
const shipped = readJson(path.join(seed, 'item-links.json'));
if (!shipped?.count) throw new Error('seed/item-links.json is missing');
console.log(`shipped links: ${shipped.count}`);
const allLinks = shipped.links;
const known = new Set(Object.keys(allLinks).map(norm));
let added = 0;
const addExtra = (name, id) => {
  if (name && isLinkId(id) && !known.has(norm(name))) {
    allLinks[name] = id.toLowerCase();
    known.add(norm(name));
    added++;
  }
};
try {
  const r = new LedgerReader(() => ({ server: 'Trem' }));
  for (const s of r.servers()) {
    const rr = new LedgerReader(() => ({ server: s }));
    rr.scan();
    for (const l of rr.links()) addExtra(l.name, l.id); // item names + ids only; nothing personal
  }
} catch (e) {
  console.log('(no local game ledgers found, skipping)', e.message);
}

// 2. Data snapshot so the tool works on first launch
step('Data snapshot');
fs.mkdirSync(path.join(seed, 'cache'), { recursive: true });
for (const f of ['auctions.json', 'trades.json', 'data-ea.json']) {
  const j = await get(`https://mnm-db.com/${f}`);
  writeJson(path.join(seed, 'cache', f), j);
  if (f === 'data-ea.json') for (const it of Object.values(j.items || {})) addExtra(it.name, it.gameId);
  console.log(`mnm-db ${f}`);
}
writeJson(path.join(seed, 'cache', 'prices-meta.json'), { fetchedAt: new Date().toISOString() });
// The item name list (for search) is not re-downloaded: the package reuses seed/cache/item-names.json.
if (!fs.existsSync(path.join(seed, 'cache', 'item-names.json'))) throw new Error('seed/cache/item-names.json is missing');
writeJson(path.join(seed, 'item-links.json'), { description: shipped.description || 'Item link ids that ship with Gar Seller Assistant.', generatedAt: new Date().toISOString(), count: Object.keys(allLinks).length, links: allLinks });
console.log(`item links: ${Object.keys(allLinks).length} (${added} new)`);

// 3. App logic for the window
step('App logic (ui/core.js)');
const core = await buildCore();
console.log(`ui/core.js: ${(core.bytes / 1024).toFixed(0)} KB, bundled packages: ${core.packages.join(', ')}`);

// 4. Windows app
step('Windows app');
const dist = path.join(root, 'dist');
const stage = path.join(dist, `stage-${version}`);
const out = path.join(stage, 'GarSellerAssistant');
const app = path.join(out, 'app');
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(app, { recursive: true });
buildHost(out, app);

// 5. App files
step('App files');
for (const f of ['ui', 'seed']) fs.cpSync(path.join(root, f), path.join(app, f), { recursive: true });
fs.rmSync(path.join(app, 'ui', 'art', 'icon.png'), { force: true }); // only used to make the .exe icon
writeJson(path.join(app, 'package.json'), { name: pkg.name, productName: pkg.productName, version: pkg.version, description: pkg.description, private: true });

// Readme and licences (including those of the packages bundled into ui/core.js)
fs.copyFileSync(path.join(root, 'READ ME FIRST.txt'), path.join(out, 'READ ME FIRST.txt'));
const lic = path.join(app, 'licenses');
fs.mkdirSync(lic, { recursive: true });
fs.copyFileSync(path.join(root, 'ui', 'fonts', 'OFL.txt'), path.join(lic, 'Cinzel-font (SIL OFL).txt'));
fs.copyFileSync(path.join(root, 'host', 'vendor', 'LICENSE.WebView2.txt'), path.join(lic, 'Microsoft WebView2 SDK.txt'));
for (const p of core.packages) {
  const dir = path.join(root, 'node_modules', p);
  const files = fs.readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice|unlicense)/i.test(f));
  for (const f of files) fs.copyFileSync(path.join(dir, f), path.join(lic, `${p.replace('/', '__')} - ${f}${path.extname(f) ? '' : '.txt'}`));
  if (files.length) continue;
  // Some packages declare their licence only in package.json: write a notice from it.
  const meta = readJson(path.join(dir, 'package.json'), {});
  if (meta.license !== 'MIT') throw new Error(`No licence file found for bundled package ${p} (declared: ${meta.license})`);
  const holder = typeof meta.author === 'string' ? meta.author : meta.author?.name || p;
  const repo = typeof meta.repository === 'string' ? meta.repository : meta.repository?.url || '';
  fs.writeFileSync(
    path.join(lic, `${p.replace('/', '__')} - LICENSE.txt`),
    `${p} ${meta.version || ''}\nLicence: MIT (as declared in the package's package.json; the package ships no licence file)\n${repo ? `Source: ${repo}\n` : ''}\nCopyright (c) ${holder}\n\n` +
      'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:\n\n' +
      'The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.\n\n' +
      'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.\n',
  );
}

// 6. Zip
step('Zip');
const zip = path.join(dist, `GarSellerAssistant-v${version}.zip`);
fs.rmSync(zip, { force: true });
try {
  execFileSync(path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe'), ['-a', '-c', '-f', zip, '-C', stage, 'GarSellerAssistant'], { stdio: 'inherit' });
} catch {
  execFileSync('powershell', ['-NoProfile', '-Command', `Compress-Archive -Path '${out}' -DestinationPath '${zip}' -CompressionLevel Optimal`], { stdio: 'inherit' });
}
fs.rmSync(stage, { recursive: true, force: true });
console.log(`\nBuilt ${zip} (${(fs.statSync(zip).size / 1048576).toFixed(1)} MB)`);

// Bundles the app logic (lib/, plus the optional Anthropic SDK) into ui/core.js so it runs inside the app
// window. Node's fs/path/os are swapped for small stand-ins in web/ that call GarSellerAssistant.exe.
// Usage: node tools/build-core.mjs   (esbuild is a development-only dependency)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function buildCore() {
  const out = path.join(root, 'ui', 'core.js');
  const r = await build({
    entryPoints: [path.join(root, 'web', 'entry.js')],
    outfile: out,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    minify: true,
    legalComments: 'eof',
    charset: 'utf8',
    alias: {
      'node:fs': path.join(root, 'web', 'shim-fs.js'),
      'node:path': path.join(root, 'web', 'shim-path.js'),
      'node:os': path.join(root, 'web', 'shim-os.js'),
    },
    banner: { js: '// Gar Seller Assistant app logic, built from lib/ by tools/build-core.mjs. Do not edit; edit lib/ instead.' },
    logLevel: 'warning',
    metafile: true,
  });
  // Packages bundled in, so their licences can ship with the app.
  const packages = new Set();
  for (const file of Object.keys(r.metafile.inputs)) {
    const m = file.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
    if (m) packages.add(m[1]);
  }
  return { out, bytes: Object.values(r.metafile.outputs)[0].bytes, packages: [...packages].sort() };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { out, bytes } = await buildCore();
  console.log(`Built ${out} (${(bytes / 1024).toFixed(0)} KB)`);
}

// Development: bundles lib/ into ui/core.js, builds GarSellerAssistant.exe into build/dev, and runs it on the
// project folder with a separate test data folder (build/dev-data, or GSA_DATA if set).
// Usage: npm start   (set GSA_DEVTOOLS=1 for F12 developer tools)
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildHost } from './build-host.mjs';
import { buildCore } from './build-core.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
await buildCore();
const exe = buildHost();
spawn(exe, [], {
  stdio: 'inherit',
  env: { ...process.env, GSA_APPDIR: root, GSA_DATA: process.env.GSA_DATA || path.join(root, 'build', 'dev-data') },
}).on('exit', (code) => process.exit(code ?? 0));

// Entry point of ui/core.js (built by tools/build-core.mjs): the app logic from lib/, running in the window.
// fetch is replaced by ui/bridge.js before this runs, so internet requests go through GarSellerAssistant.exe.
import { createCore } from '../lib/core.js';
import { hostEnv } from './host.js';

globalThis.GsaCore = {
  /** Create and start the app logic with the folders the exe chose. */
  boot() {
    const env = hostEnv();
    const core = createCore({ root: env.appDir, dataDir: env.dataDir });
    core.start();
    return core;
  },
};

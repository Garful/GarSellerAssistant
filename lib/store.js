import fs from 'node:fs';
import path from 'node:path';

/** Small JSON file store with atomic, debounced writes. */
export class JsonStore {
  constructor(file, defaults) {
    this.file = file;
    this.timer = null;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let data = {};
    if (fs.existsSync(file)) {
      try {
        data = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (e) {
        const bad = file + '.corrupt-' + Date.now();
        fs.copyFileSync(file, bad);
        console.warn(`Could not read ${file} (${e.message}). A copy was saved as ${bad}.`);
      }
    }
    this.data = mergeDefaults(data, defaults);
  }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 250);
  }

  flush() {
    clearTimeout(this.timer);
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    fs.renameSync(tmp, this.file);
  }
}

function mergeDefaults(data, defaults) {
  if (Array.isArray(defaults)) return Array.isArray(data) ? data : structuredClone(defaults);
  if (defaults && typeof defaults === 'object') {
    const out = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    for (const [k, v] of Object.entries(defaults)) out[k] = k in out ? mergeDefaults(out[k], v) : structuredClone(v);
    return out;
  }
  return data === undefined ? defaults : data;
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

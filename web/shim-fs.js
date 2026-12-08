// Stand-in for node:fs (only the calls lib/ uses), backed by GarSellerAssistant.exe.
import { H } from './host.js';

const enoent = (e, p) => {
  const err = new Error(`${String(e?.message || e).split('\n')[0]} (${p})`);
  err.code = 'ENOENT';
  return err;
};
const wrap = (fn, p) => {
  try {
    return fn();
  } catch (e) {
    throw enoent(e, p);
  }
};

// A folder listing also returns each entry's size and date, so statSync right after it needs no extra call.
const statCache = new Map();
let statCacheAt = 0;
const cacheKey = (p) => String(p).replace(/\//g, '\\').toLowerCase();

const toStat = (s) => ({
  mtimeMs: s.mtimeMs,
  size: s.size,
  isFile: () => !s.dir,
  isDirectory: () => s.dir,
});

const fs = {
  existsSync: (p) => !!H().Exists(String(p)),
  mkdirSync: (p) => wrap(() => H().MkDir(String(p)), p),
  readFileSync: (p) => wrap(() => H().ReadText(String(p)), p),
  writeFileSync: (p, data) => wrap(() => H().WriteText(String(p), String(data)), p),
  renameSync: (a, b) => wrap(() => H().Move(String(a), String(b)), a),
  copyFileSync: (a, b) => wrap(() => H().Copy(String(a), String(b)), a),
  statSync: (p) => {
    if (Date.now() - statCacheAt < 2000) {
      const hit = statCache.get(cacheKey(p));
      if (hit) return toStat(hit);
    }
    return toStat(JSON.parse(wrap(() => H().Stat(String(p)), p)));
  },
  readdirSync: (p, opts) => {
    const list = JSON.parse(wrap(() => H().ListDir(String(p)), p));
    if (Date.now() - statCacheAt >= 2000) statCache.clear();
    statCacheAt = Date.now();
    const base = String(p).replace(/[\\/]+$/, '');
    for (const e of list) statCache.set(cacheKey(base + '\\' + e.name), e);
    return opts?.withFileTypes ? list.map((e) => ({ name: e.name, isDirectory: () => e.dir, isFile: () => !e.dir })) : list.map((e) => e.name);
  },
};
export default fs;
export const { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, copyFileSync, statSync, readdirSync } = fs;

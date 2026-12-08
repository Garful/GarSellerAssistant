import fs from 'node:fs';
import path from 'node:path';
import { JsonStore, readJson, writeJson } from './store.js';

export const UA = 'GarSellerAssistant/1.0 (personal Monsters and Memories auction helper)';
const WIKI = 'https://monstersandmemories.wiki';
const DAY = 24 * 3600 * 1000;

export const norm = (s) =>
  String(s || '')
    .trim()
    .toLowerCase()
    .replace(/[‘’`]/g, "'")
    .replace(/\s+/g, ' ');

export const slugify = (name) =>
  norm(name)
    .replace(/'/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

export const isLinkId = (s) => typeof s === 'string' && /^[0-9a-f]{24}$/i.test(s);

// Matches the game link format: <a href="item|ID">[Name]</a>
const LINK_RE = /<a\s+href\s*=\s*["']item\|([0-9a-fA-F]{24})["']\s*>\s*\[([^\]]+)\]\s*<\/a>/g;

/**
 * Local database of item name -> in-game link id.
 * Filled from (1) your own game ledgers, (2) mnm-db's open data, (3) links you paste,
 * (4) the link list that ships with the tool, and (5) one-at-a-time lookups for items you add (never in bulk).
 */
export class LinkDb {
  constructor(dataDir, getSettings) {
    this.cacheDir = path.join(dataDir, 'cache');
    this.store = new JsonStore(path.join(dataDir, 'links.json'), { items: {} });
    this.getSettings = getSettings;
    // Item name list for search ({at, items:[{id,name}]}). Older versions saved it under another file name.
    const namesFile = path.join(this.cacheDir, 'item-names.json');
    const oldNamesFile = path.join(this.cacheDir, 'wiki-items.json');
    try {
      if (!fs.existsSync(namesFile) && fs.existsSync(oldNamesFile)) fs.renameSync(oldNamesFile, namesFile);
    } catch {}
    this.nameList = readJson(namesFile, null);
    this.slugByName = new Map();
    this.indexNameList();
    // Older versions tagged shipped links with an old source name.
    let retagged = false;
    for (const e of Object.values(this.items)) if (e.source === 'wiki') (e.source = 'seed'), (retagged = true);
    if (retagged) this.store.save();
    this.lastWikiCall = 0;
    this.blockedUntil = 0;
    this.inFlight = false;
  }

  get items() {
    return this.store.data.items;
  }

  get(name) {
    const e = this.items[norm(name)];
    return e && e.id ? e : null;
  }

  set(name, id, source) {
    if (!name || !isLinkId(id)) return false;
    const k = norm(name);
    const cur = this.items[k];
    if (cur && cur.id === id.toLowerCase()) return false;
    this.items[k] = { name: String(name).trim(), id: id.toLowerCase(), source, at: new Date().toISOString() };
    this.store.save();
    return true;
  }

  /** Learn links from pasted text. Returns [{name,id}] found. */
  learnFromText(text) {
    const found = [];
    for (const m of String(text || '').matchAll(LINK_RE)) {
      found.push({ name: m[2].trim(), id: m[1].toLowerCase() });
      this.set(m[2].trim(), m[1], 'paste');
    }
    return found;
  }

  stats() {
    const bySource = {};
    let total = 0;
    for (const e of Object.values(this.items)) {
      if (!e.id) continue;
      total++;
      bySource[e.source] = (bySource[e.source] || 0) + 1;
    }
    return { total, bySource, knownNames: this.nameList?.items?.length || 0 };
  }

  indexNameList() {
    this.slugByName.clear();
    for (const it of this.nameList?.items || []) this.slugByName.set(norm(it.name), it.id);
  }

  /** Names for autocomplete: the item name list + anything we have a link for. */
  allNames() {
    const map = new Map();
    for (const it of this.nameList?.items || []) map.set(norm(it.name), it.name);
    for (const e of Object.values(this.items)) if (e.id) map.set(norm(e.name), e.name);
    return map;
  }

  /** Load the link list that ships with the tool (seed/item-links.json). Never overwrites. */
  loadSeed(seed, source = 'seed') {
    let n = 0;
    for (const [name, id] of Object.entries(seed?.links || {})) {
      if (this.get(name)) continue;
      if (this.set(name, id, source)) n++;
    }
    return n;
  }

  /** mnm-db publishes item game ids in its open data (data-ea.json). */
  seedFromMnmdb(dataEa) {
    let n = 0;
    for (const it of Object.values(dataEa?.items || {})) if (it?.name && isLinkId(it.gameId) && !this.get(it.name) && this.set(it.name, it.gameId, 'mnm-db')) n++;
    return n;
  }

  /**
   * Single-item wiki lookup, only ever started by the user clicking "Check log and wiki for item link".
   * There is deliberately no way to look up many items at once. Calls are spaced at least 3 s apart,
   * a "not found" answer is remembered for 10 minutes, and if the wiki says "slow down" (HTTP 429)
   * no further wiki calls are made until its Retry-After time has passed.
   * Returns { entry, status }: status is found | no-link | not-on-wiki | busy | error.
   */
  async lookupWikiOnce(name) {
    const hit = this.get(name);
    if (hit) return { entry: hit, status: 'found' };
    if (this.blockedUntil > Date.now()) return { entry: null, status: 'busy', retryAt: new Date(this.blockedUntil).toISOString() };
    const miss = this.items[norm(name)];
    if (miss && !miss.id && miss.missingAt && Date.now() - Date.parse(miss.missingAt) < 10 * 60 * 1000) return { entry: null, status: miss.wikiStatus || 'no-link', cached: true };
    if (this.inFlight) return { entry: null, status: 'busy' };
    this.inFlight = true;
    try {
      const wait = 3000 - (Date.now() - this.lastWikiCall);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.lastWikiCall = Date.now();
      const headers = { 'User-Agent': UA, Accept: 'application/json' };
      const key = this.getSettings().wikiPartnerKey?.trim();
      let res;
      if (key) res = await fetch(`${WIKI}/api/partner/v1/item/${encodeURIComponent(name)}`, { headers: { ...headers, Authorization: `Bearer ${key}` } });
      else res = await fetch(`${WIKI}/api/items/${encodeURIComponent(this.slugByName.get(norm(name)) || slugify(name))}`, { headers });
      if (res.status === 429) {
        this.blockedUntil = Date.now() + (Number(res.headers.get('retry-after')) || 300) * 1000;
        return { entry: null, status: 'busy', retryAt: new Date(this.blockedUntil).toISOString() };
      }
      let status = 'no-link';
      let id = null;
      let wikiName = name;
      if (res.status === 404) status = 'not-on-wiki';
      else if (!res.ok) return { entry: null, status: 'error', error: `HTTP ${res.status}` };
      else {
        const j = await res.json();
        const it = j.item || j.data || j;
        id = key ? it.gameLinkId : it.item_link_id;
        wikiName = (key ? it.gameName || it.name : it.item_name) || name;
      }
      if (isLinkId(id)) {
        this.set(wikiName, id, 'lookup');
        if (norm(wikiName) !== norm(name)) this.set(name, id, 'lookup');
        return { entry: this.get(name), status: 'found' };
      }
      this.items[norm(name)] = { name, id: null, source: 'lookup', missingAt: new Date().toISOString(), wikiStatus: status };
      this.store.save();
      return { entry: null, status };
    } catch (e) {
      return { entry: null, status: 'error', error: e.message };
    } finally {
      this.inFlight = false;
    }
  }
}

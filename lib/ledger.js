import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { parseCoin, UNIT } from './coin.js';
import { isLinkId } from './links.js';

// Monsters & Memories writes a daily activity ledger per character:
//   %USERPROFILE%\AppData\LocalLow\Niche Worlds Cult\Monsters and Memories\<server>\<Character>\Ledger\<Character>_Character_<date>.json
// This reader opens those files read-only. Event codes used here:
//   act_13 loot, act_27 harvest, act_24 sold to a vendor, act_16 player trade (what you gave), act_20 player trade (what you got).
// Every item event also carries the item's in-game link id, which feeds the link database.

export const defaultLogRoot = () =>
  path.join(os.homedir(), 'AppData', 'LocalLow', 'Niche Worlds Cult', 'Monsters and Memories');

const b64 = (s) => {
  if (typeof s !== 'string' || !s) return '';
  try {
    // atob + TextDecoder work both in Node and in the window (which has no Buffer).
    const t = new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
    return /^[\x20-\x7e]*$/.test(t) ? t : '';
  } catch {
    return '';
  }
};
const tryJson = (s) => {
  if (s && typeof s === 'object') return s;
  if (typeof s !== 'string' || !s.startsWith('{')) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};
const decodeName = (f02) => (typeof f02 === 'string' && f02.startsWith('name_') ? b64(f02.slice(5)) || f02.slice(5) : f02 || '');
// Trade logs give every item a "quantity". For stackable items it is the stack size, but for single items
// (gear, lightstones...) the game writes another number there (charges?): a Whalebone Spear shows up as 20
// and a Great Lightstone as 1800. Stacks in the game top out at 20.
const MAX_STACK = 20;
const GEAR = new Set(
  `sword broadsword longsword shortsword greatsword blade dagger dirk knife spear lance pike halberd staff crook scepter rod wand
  maul mace hammer club cudgel flail morningstar axe greataxe hatchet bow longbow shortbow crossbow scimitar rapier sabre saber
  katana claymore trident sickle scythe glaive shield buckler aegis helm helmet cap hood mask circlet crown coif cowl hat visor
  breastplate chestplate cuirass tunic robe vest jerkin leathers hauberk brigandine chainmail shirt mantle cloak cape shawl
  spaulders pauldrons shoulderpads epaulets gauntlets gloves mitts handwraps bracer bracers wristplate wristguard vambraces cuff
  bracelet bangle girdle belt sash greaves leggings warleggings legplates pants trousers kilt boots sabatons scaleboots slippers
  shoes sandals treads ring earring necklace pendant amulet choker torc charm talisman lightstone spellbook bag satchel pouch
  backpack sack crate`.split(/\s+/),
);
/** The main noun of an item name: "Ruby Pendant of the Nine" -> "pendant", "Thornbark Bracer" -> "bracer". */
const headNoun = (name) => {
  const main = String(name).split(/:/).pop().split(/\s+of\s+/i)[0].trim();
  return (main.split(/\s+/).pop() || '').toLowerCase().replace(/[^a-z]/g, '');
};
/**
 * How many items a trade entry really holds. Trust the logged quantity when the item is known to stack
 * (the logs show it in a stack outside trades). Otherwise count 1 when the number is bigger than any stack
 * or the item is gear.
 */
export function tradeItemQty(name, raw, stackable) {
  const q = Math.max(1, Math.round(Number(raw) || 1));
  if (q === 1 || stackable?.has(String(name).toLowerCase())) return q;
  if (q > MAX_STACK || GEAR.has(headNoun(name))) return 1;
  return q;
}

const tradeCoin = (d) =>
  (d.tradingPp || 0) * UNIT.p + (d.tradingGp || 0) * UNIT.g + (d.tradingSp || 0) * UNIT.s + (d.tradingCp || 0);

export function parseLedgerFile(file, character) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const social = /_Social_/i.test(path.basename(file));
  const out = { links: [], loot: [], vendor: [], tradeEvents: [], inv: [], stacks: [] };
  // inv: +/- item counts used to estimate what each character still carries.
  const inv = (name, delta, at, code) => name && delta && out.inv.push({ name, delta, at, code, character });
  // stacks: items seen in a stack (count over 1) outside trades, so their trade quantities can be trusted.
  const stack = (name, n) => name && Number(n) > 1 && out.stacks.push(name.toLowerCase());
  for (const v of Object.values(raw)) {
    if (!Array.isArray(v)) continue;
    for (const e of v) {
      if (!e || typeof e !== 'object') continue;
      const d = tryJson(e.f03) || {};
      const at = e.f04;
      // Link ids from any item event (own or party member's)
      if (d.d04 && d.d05) {
        const id = isLinkId(d.d05) ? d.d05 : b64(d.d05);
        if (isLinkId(id)) out.links.push({ name: d.d04, id });
      }
      if (Array.isArray(d.items)) for (const it of d.items) if (it?.name && isLinkId(it.publicLinkID)) out.links.push({ name: it.name, id: it.publicLinkID });
      if (social) continue; // party events: only used for links
      if (d.d04 && e.f01 !== 'act_16' && e.f01 !== 'act_20') stack(d.d04, d.d01);
      switch (e.f01) {
        case 'act_13':
        case 'act_27':
          if (d.d04) out.loot.push({ name: d.d04, qty: Number(d.d01) || 1, at, character, kind: e.f01 === 'act_27' ? 'harvest' : 'loot' });
          inv(d.d04, Number(d.d01) || 1, at, e.f01);
          break;
        case 'act_11': // dropped
        case 'act_15': // destroyed
          inv(d.d04, -(Number(d.d01) || 1), at, e.f01);
          break;
        case 'act_24': {
          const total = parseCoin(b64(d.d03) || d.d03);
          const qty = Number(d.d01) || 1;
          if (d.d04 && total != null) out.vendor.push({ name: d.d04, qty, total, unit: Math.round(total / qty), at, character });
          inv(d.d04, -qty, at, e.f01);
          break;
        }
        case 'act_16':
        case 'act_20':
          // Trade quantities are checked later (see tradeItemQty), once every file has been read.
          for (const it of d.items || []) inv(it.name, (e.f01 === 'act_16' ? -1 : 1) * (Number(it.quantity) || 1), at, e.f01);
          out.tradeEvents.push({
            type: e.f01 === 'act_16' ? 'gave' : 'got',
            partner: decodeName(e.f02),
            at,
            items: (d.items || []).map((it) => ({ name: it.name, qty: Number(it.quantity) || 1, rawQty: Number(it.quantity) || 1, id: it.publicLinkID })),
            coin: tradeCoin(d),
          });
          break;
      }
    }
  }
  out.trades = pairTrades(out.tradeEvents, character);
  delete out.tradeEvents;
  return out;
}

/** A completed trade logs act_16 (your side) and act_20 (their side) within a moment of each other. */
function pairTrades(events, character) {
  const gave = events.filter((e) => e.type === 'gave').sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const got = events.filter((e) => e.type === 'got');
  const used = new Set();
  const trades = [];
  const push = (g, r) => {
    const gaveSide = g || { items: [], coin: 0 };
    const gotSide = r || { items: [], coin: 0 };
    let kind = 'other';
    if (gaveSide.items.length && gotSide.coin > 0 && !gotSide.items.length) kind = 'sale';
    else if (gotSide.items.length && gaveSide.coin > 0 && !gaveSide.items.length) kind = 'purchase';
    else if (gaveSide.items.length && gotSide.items.length) kind = 'swap';
    else if (gaveSide.items.length || gaveSide.coin) kind = 'gave';
    else if (gotSide.items.length || gotSide.coin) kind = 'received';
    const at = (g || r).at;
    trades.push({
      key: `${character}|${at}`,
      character,
      partner: (g || r).partner,
      at,
      kind,
      gave: { items: gaveSide.items, coin: gaveSide.coin },
      got: { items: gotSide.items, coin: gotSide.coin },
    });
  };
  for (const g of gave) {
    const t = Date.parse(g.at);
    const i = got.findIndex((r, j) => !used.has(j) && r.partner === g.partner && Math.abs(Date.parse(r.at) - t) < 5000);
    if (i >= 0) used.add(i);
    push(g, i >= 0 ? got[i] : null);
  }
  got.forEach((r, j) => {
    if (!used.has(j)) push(null, r);
  });
  return trades;
}

export class LedgerReader {
  constructor(getSettings) {
    this.getSettings = getSettings;
    this.files = new Map(); // path -> {mtimeMs, character, parsed}
    this.status = { ok: false, root: null, server: null, characters: [], files: 0, lastScan: null, error: null };
  }

  root() {
    return this.getSettings().logRoot?.trim() || defaultLogRoot();
  }

  /** Server folders that contain character ledgers. */
  servers() {
    const root = this.root();
    try {
      return fs
        .readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && this.charactersIn(path.join(root, d.name)).length)
        .map((d) => d.name);
    } catch {
      return [];
    }
  }

  charactersIn(serverDir) {
    try {
      return fs
        .readdirSync(serverDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && fs.existsSync(path.join(serverDir, d.name, 'Ledger')))
        .map((d) => d.name);
    } catch {
      return [];
    }
  }

  serverDir() {
    const root = this.root();
    const want = String(this.getSettings().server || '').toLowerCase();
    const match = this.servers().find((s) => s.toLowerCase() === want);
    return match ? path.join(root, match) : null;
  }

  /** Re-parse ledger files that changed since the last scan. Returns true if anything changed. */
  scan() {
    const dir = this.serverDir();
    this.status.root = this.root();
    this.status.server = this.getSettings().server;
    this.status.lastScan = new Date().toISOString();
    if (!dir) {
      this.status.ok = false;
      this.status.error = fs.existsSync(this.root())
        ? `No ledger folder for server "${this.getSettings().server}" under the log folder.`
        : 'Game log folder not found. Set it in Settings.';
      this.status.characters = [];
      return false;
    }
    let changed = false;
    const seen = new Set();
    const all = this.charactersIn(dir);
    const skip = new Set((this.getSettings().ignoredCharacters || []).map((c) => String(c).toLowerCase()));
    const characters = all.filter((c) => !skip.has(c.toLowerCase()));
    this.status.allCharacters = all;
    for (const ch of characters) {
      const ldir = path.join(dir, ch, 'Ledger');
      const names = [];
      for (const sub of ['', 'Archive']) {
        try {
          for (const ent of fs.readdirSync(path.join(ldir, sub), { withFileTypes: true }))
            if (ent.isFile() && ent.name.toLowerCase().endsWith('.json')) names.push(path.join(sub, ent.name));
        } catch {
          /* folder may not exist */
        }
      }
      for (const f of names) {
        const p = path.join(ldir, f);
        seen.add(p);
        let st;
        try {
          st = fs.statSync(p);
        } catch {
          continue;
        }
        const prev = this.files.get(p);
        if (prev && prev.mtimeMs === st.mtimeMs) continue;
        try {
          this.files.set(p, { mtimeMs: st.mtimeMs, character: ch, parsed: parseLedgerFile(p, ch) });
          changed = true;
        } catch (e) {
          // The game may be mid-write; try again next scan.
          if (!prev) this.status.error = `Could not read ${f}: ${e.message}`;
        }
      }
    }
    for (const p of [...this.files.keys()]) if (!seen.has(p)) this.files.delete(p);
    this.status.ok = true;
    if (changed) this.status.error = null;
    this.status.characters = characters;
    this.status.files = this.files.size;
    return changed;
  }

  *each(field) {
    for (const f of this.files.values()) for (const x of f.parsed[field] || []) yield x;
  }

  /** Names (lower case) of items the logs show in stacks outside trades, across all characters. */
  stackable() {
    if (this._stackFiles !== this.files.size || this._stackScan !== this.status.lastScan) {
      this._stackable = new Set(this.each('stacks'));
      this._stackFiles = this.files.size;
      this._stackScan = this.status.lastScan;
    }
    return this._stackable;
  }

  trades() {
    const byKey = new Map();
    for (const t of this.each('trades')) byKey.set(t.key, t); // archived copies share keys
    const st = this.stackable();
    const fix = (side) => ({ ...side, items: side.items.map((it) => ({ ...it, qty: tradeItemQty(it.name, it.rawQty ?? it.qty, st) })) });
    return [...byKey.values()].map((t) => ({ ...t, gave: fix(t.gave), got: fix(t.got) })).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  }

  links() {
    return [...this.each('links')];
  }

  vendorSales() {
    return [...this.each('vendor')];
  }

  /**
   * Estimate what each character still carries: picked up (loot, harvest, trades received)
   * minus sold to vendors, traded away, dropped or destroyed. Items used up (food, crafting)
   * are not in the logs, so this is a best guess.
   */
  holdings({ trustTradeQty = false } = {}) {
    const seen = new Set();
    const events = [];
    for (const e of this.each('inv')) {
      const k = `${e.character}|${e.at}|${e.code}|${e.name}|${e.delta}`;
      if (seen.has(k)) continue; // archived copies repeat events
      seen.add(k);
      events.push(e);
    }
    events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    // trustTradeQty: count every logged trade quantity as is (how v0.1 to v0.3 counted; used to repair old lists).
    const st = trustTradeQty ? { has: () => true } : this.stackable();
    const agg = new Map();
    for (const e of events) {
      const k = e.character + '|' + e.name.toLowerCase();
      const a = agg.get(k) || { name: e.name, character: e.character, qty: 0, last: e.at };
      const delta = e.code === 'act_16' || e.code === 'act_20' ? Math.sign(e.delta) * tradeItemQty(e.name, Math.abs(e.delta), st) : e.delta;
      a.qty = Math.max(0, a.qty + delta);
      if (delta > 0) a.last = e.at;
      agg.set(k, a);
    }
    return [...agg.values()].filter((a) => a.qty > 0);
  }

  recentLoot(hours) {
    const cut = Date.now() - hours * 3600 * 1000;
    const agg = new Map();
    for (const l of this.each('loot')) {
      if (Date.parse(l.at) < cut) continue;
      const k = l.character + '|' + l.name.toLowerCase();
      const a = agg.get(k) || { name: l.name, character: l.character, qty: 0, last: l.at, kind: l.kind };
      a.qty += l.qty;
      if (Date.parse(l.at) > Date.parse(a.last)) a.last = l.at;
      agg.set(k, a);
    }
    return [...agg.values()].sort((a, b) => Date.parse(b.last) - Date.parse(a.last));
  }
}

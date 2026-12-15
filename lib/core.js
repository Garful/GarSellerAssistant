// Gar Seller Assistant core: all app logic, called in-process by the desktop window (no web server).
import fs from 'node:fs';
import path from 'node:path';
import { JsonStore, newId, readJson } from './store.js';
import { parseCoin, formatCoin } from './coin.js';
import { LinkDb, norm } from './links.js';
import { Prices } from './prices.js';
import { LedgerReader, defaultLogRoot } from './ledger.js';
import { buildMessages, DEFAULT_LINK_TEMPLATE } from './messages.js';

const DAY = 24 * 3600 * 1000;

const DEFAULT_BUILDER = { mode: 'all', prices: false, qty: true, pst: false, macro: false, hideEach: false };

/** Display version: "0.4.0" in package.json shows as 0.4, and "0.4.0-a" (letter branch) as 0.4a. */
export const displayVersion = (v) => {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([a-z]+))?/.exec(String(v || '0.0.0'));
  if (!m) return String(v);
  return `${m[1]}.${m[2]}${m[3] !== '0' ? '.' + m[3] : ''}${m[4] || ''}`;
};

export function createCore({ root, dataDir }) {
  const DATA = dataDir;
  const VERSION = displayVersion(readJson(path.join(root, 'package.json'), {})?.version);

  const db = new JsonStore(path.join(DATA, 'db.json'), {
    settings: {
      server: 'Trem',
      logRoot: '',
      linkTemplate: DEFAULT_LINK_TEMPLATE,
      maxMessageLength: 250,
      macroMaxLines: 5,
      priceWindowDays: 30,
      includeCommand: true,
      listSeparator: ' ',
      autoConfirmSales: false,
      lootHours: 72,
      repost: { enabled: false, minutes: 10 },
      alts: [],
      ignoredCharacters: [],
      hiddenItems: [],
      wikiPartnerKey: '',
      ai: { apiKey: '', model: 'claude-opus-5-5' },
      ui: { setupDone: false, activeList: 'WTS', builder: { ...DEFAULT_BUILDER } },
    },
    listings: [],
    wtb: [],
    sales: [],
    pending: [],
    ledger: { initialized: false, trades: {} },
    vendor: {},
  });
  const S = () => db.data.settings;
  S().ui = { setupDone: false, activeList: 'WTS', ...(S().ui || {}) };
  S().ui.builder = { ...DEFAULT_BUILDER, ...(S().ui.builder || {}) };

  // First run: copy the data snapshot shipped in seed/cache (prices, item list) so the tool works right away.
  const SEED = path.join(root, 'seed');
  // Older versions saved the item name list as cache/wiki-items.json: rename it before copying the snapshot.
  try {
    const oldNames = path.join(DATA, 'cache', 'wiki-items.json');
    const newNames = path.join(DATA, 'cache', 'item-names.json');
    if (fs.existsSync(oldNames) && !fs.existsSync(newNames)) fs.renameSync(oldNames, newNames);
  } catch {}
  for (const f of ['auctions.json', 'trades.json', 'data-ea.json', 'item-names.json', 'prices-meta.json']) {
    const src = path.join(SEED, 'cache', f);
    const dst = path.join(DATA, 'cache', f);
    if (!fs.existsSync(dst) && fs.existsSync(src)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
  }
  const links = new LinkDb(DATA, S);
  const prices = new Prices(DATA, S);
  const reader = new LedgerReader(S);

  // The link list that ships with the tool.
  {
    const seeded = links.loadSeed(readJson(path.join(SEED, 'item-links.json'), null));
    if (seeded) console.log(`Loaded ${seeded} item links from the shipped link database.`);
  }

  // ---------- helpers ----------
  const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
  const priceIn = (v) => (v === '' || v == null ? null : parseCoin(v));
  const httpError = (status, message) => Object.assign(new Error(message), { status });

  const vendorUnit = (name) => db.data.vendor[norm(name)]?.unit ?? null;
  const mySalesOf = (name) => db.data.sales.filter((s) => norm(s.name) === norm(name)).sort((a, b) => Date.parse(b.soldAt) - Date.parse(a.soldAt));

  function enrich(l, kind = 'WTS') {
    const market = prices.summary(l.name);
    const vu = vendorUnit(l.name);
    const def = kind === 'WTB' ? market?.wtbMedian ?? market?.median ?? null : market?.median ?? null;
    const unit = l.price ?? def;
    const warnings = [];
    if (kind === 'WTS' && unit != null) {
      if (vu && unit < vu) warnings.push(`Below what a vendor pays (${formatCoin(vu)})`);
      if (market?.median && market.n >= 3) {
        if (unit < market.median * 0.6) warnings.push(`Well under the market median (${formatCoin(market.median)})`);
        else if (unit > market.median * 1.6) warnings.push(`Well over the market median (${formatCoin(market.median)})`);
      }
      if (market?.lowestNow && market.lowestNow.unit < unit) warnings.push(`Undercut: ${market.lowestNow.player || 'someone'} is selling at ${formatCoin(market.lowestNow.unit)}`);
    }
    const past = mySalesOf(l.name);
    return {
      ...l,
      terms: l.terms ?? (l.obo ? 'obo' : ''),
      include: l.include !== false,
      linkId: links.get(l.name)?.id || null,
      market,
      vendorUnit: vu,
      defaultUnit: def,
      unit,
      priceSource: l.price != null ? 'mine' : def != null ? 'market' : 'none',
      warnings,
      mySales: past.slice(0, 5).map((s) => ({ unit: s.unit, soldAt: s.soldAt })),
    };
  }

  function cleanListing(body, prev = {}) {
    const terms = body.terms !== undefined ? (['obo', 'firm'].includes(body.terms) ? body.terms : '') : body.obo !== undefined ? (body.obo ? 'obo' : '') : prev.terms ?? (prev.obo ? 'obo' : '');
    const out = {
      ...prev,
      name: body.name !== undefined ? str(body.name, 120) : prev.name,
      qty: body.qty !== undefined ? Math.max(1, Math.round(num(body.qty, 1))) : prev.qty ?? 1,
      price: body.price !== undefined ? priceIn(body.price) : prev.price ?? null,
      terms,
      wtt: body.wtt !== undefined ? !!body.wtt : !!prev.wtt,
      wttFor: body.wttFor !== undefined ? str(body.wttFor, 60) : prev.wttFor || '',
      include: body.include !== undefined ? !!body.include : prev.include !== false,
      note: body.note !== undefined ? str(body.note, 300) : prev.note || '',
      character: body.character !== undefined ? str(body.character, 40) : prev.character || '',
    };
    delete out.obo;
    if (body.price !== undefined && body.price !== '' && body.price != null && out.price == null) throw httpError(400, 'Could not read that price. Try 1p 50g, 75s or 3g 20s.');
    return out;
  }

  function recordSale({ name, qty, total, buyer, character, soldAt, asking, source, tradeKey, listedAt }) {
    const sale = {
      id: newId(),
      name,
      qty,
      total,
      unit: qty ? Math.round(total / qty) : total,
      buyer: buyer || '',
      character: character || '',
      soldAt: soldAt || new Date().toISOString(),
      asking: asking ?? null,
      source: source || 'manual',
      tradeKey: tradeKey || null,
      listedAt: listedAt || null,
    };
    db.data.sales.push(sale);
    return sale;
  }

  /** Take qty off a listing (removing it when it reaches 0). */
  function consumeListing(listingId, qty) {
    const i = db.data.listings.findIndex((l) => l.id === listingId);
    if (i < 0) return null;
    const l = db.data.listings[i];
    l.qty -= qty;
    if (l.qty <= 0) db.data.listings.splice(i, 1);
    return l;
  }

  function findListing(name, character) {
    const c = db.data.listings.filter((l) => norm(l.name) === norm(name));
    return c.find((l) => !character || !l.character || l.character === character) || c[0] || null;
  }

  // ---------- game ledger processing ----------
  function processLedger() {
    let changed = false;
    try {
      changed = reader.scan();
    } catch (e) {
      reader.status.error = e.message;
    }
    if (!changed && db.data.ledger.initialized) return;

    for (const l of reader.links()) links.set(l.name, l.id, 'ledger');
    for (const v of reader.vendorSales()) {
      const k = norm(v.name);
      const cur = db.data.vendor[k];
      if (!cur || Date.parse(v.at) > Date.parse(cur.at)) db.data.vendor[k] = { name: v.name, unit: v.unit, at: v.at };
    }

    const seen = db.data.ledger.trades;
    const first = !db.data.ledger.initialized;
    for (const t of reader.trades()) {
      if (seen[t.key]) continue;
      if (t.kind !== 'sale') {
        seen[t.key] = 'seen';
        continue;
      }
      if (first && Date.now() - Date.parse(t.at) > DAY) {
        seen[t.key] = 'historical';
        continue;
      }
      const pending = {
        key: t.key,
        character: t.character,
        partner: t.partner,
        at: t.at,
        coin: t.got.coin,
        items: t.gave.items.map((it) => ({ name: it.name, qty: it.qty, listingId: findListing(it.name, t.character)?.id || null })),
      };
      if (S().autoConfirmSales && pending.items.every((it) => it.listingId)) {
        confirmPending(pending, {});
        seen[t.key] = 'confirmed';
      } else {
        db.data.pending.push(pending);
        seen[t.key] = 'pending';
      }
    }
    db.data.ledger.initialized = true;
    if (!db.data.ledger.tradeQtyFixed && reader.status.ok) fixTradeQuantities();
    db.save();
  }

  /**
   * Once: repair data saved before trade quantities were checked (v0.3 and earlier counted a traded
   * Whalebone Spear as 20 and so on). Fixes sales recorded from trades, sales waiting for confirmation,
   * and list items whose quantity is still exactly the old wrong estimate (anything edited by hand stays).
   */
  function fixTradeQuantities() {
    const byKey = new Map(reader.trades().map((t) => [t.key, t]));
    const fixedQty = (key, name, qty) => {
      const it = byKey.get(key)?.gave.items.find((x) => norm(x.name) === norm(name));
      return it && it.rawQty !== it.qty && qty === it.rawQty ? it.qty : null;
    };
    let n = 0;
    for (const s of db.data.sales) {
      const q = s.tradeKey && fixedQty(s.tradeKey, s.name, s.qty);
      if (!q) continue;
      s.qty = q;
      s.unit = Math.round(s.total / q);
      n++;
    }
    for (const p of db.data.pending)
      for (const it of p.items) {
        const q = fixedQty(p.key, it.name, it.qty);
        if (q) (it.qty = q), n++;
      }
    const key = (h) => (h.character || '') + '|' + norm(h.name);
    const oldEst = new Map(reader.holdings({ trustTradeQty: true }).map((h) => [key(h), h.qty]));
    const newEst = new Map(reader.holdings().map((h) => [key(h), h.qty]));
    for (const l of db.data.listings) {
      const k = key(l);
      if (oldEst.has(k) && l.qty === oldEst.get(k) && newEst.get(k) !== oldEst.get(k)) (l.qty = Math.max(1, newEst.get(k) || 1)), n++;
    }
    db.data.ledger.tradeQtyFixed = new Date().toISOString();
    if (n) console.log(`Fixed ${n} quantities from traded single items.`);
  }

  /** Turn a detected trade into sales. The coin is split across items by asking price (or evenly). */
  function confirmPending(p, overrides) {
    const items = (overrides.items || p.items).map((it, i) => ({ ...p.items[i], ...it }));
    const total = overrides.coin != null ? priceIn(overrides.coin) : p.coin;
    const weights = items.map((it) => {
      const l = it.listingId && db.data.listings.find((x) => x.id === it.listingId);
      const u = l ? l.price ?? prices.summary(l.name)?.median : prices.summary(it.name)?.median;
      return (u || 1) * it.qty;
    });
    const wsum = weights.reduce((a, b) => a + b, 0) || 1;
    let left = total;
    const out = [];
    items.forEach((it, i) => {
      const share = i === items.length - 1 ? left : Math.round((total * weights[i]) / wsum);
      left -= share;
      const l = it.listingId && db.data.listings.find((x) => x.id === it.listingId);
      out.push(
        recordSale({
          name: it.name,
          qty: it.qty,
          total: share,
          buyer: p.partner,
          character: p.character,
          soldAt: p.at,
          asking: l ? l.price ?? prices.summary(l.name)?.median ?? null : null,
          source: 'game log',
          tradeKey: p.key,
          listedAt: l?.addedAt,
        }),
      );
      if (l) consumeListing(l.id, it.qty);
    });
    return out;
  }

  function importHistory() {
    const st = db.data.ledger.trades;
    let n = 0;
    for (const t of reader.trades()) {
      if (st[t.key] !== 'historical') continue;
      confirmPending({ key: t.key, character: t.character, partner: t.partner, at: t.at, coin: t.got.coin, items: t.gave.items.map((it) => ({ name: it.name, qty: it.qty, listingId: null })) }, {});
      st[t.key] = 'imported';
      n++;
    }
    db.save();
    return n;
  }

  /** What each character probably still carries, with market value. */
  function holdings() {
    const hidden = new Set((S().hiddenItems || []).map(norm));
    const listed = new Set(db.data.listings.map((l) => norm(l.name) + '|' + (l.character || '')));
    const listedAny = new Set(db.data.listings.map((l) => norm(l.name)));
    return reader
      .holdings()
      .filter((h) => !hidden.has(norm(h.name)))
      .map((h) => {
        const m = prices.summary(h.name);
        const median = m?.median ?? null;
        return {
          ...h,
          hasLink: !!links.get(h.name),
          median,
          vendorUnit: vendorUnit(h.name),
          value: median ? median * h.qty : 0,
          listed: listed.has(norm(h.name) + '|' + h.character) || listedAny.has(norm(h.name)),
        };
      })
      .sort((a, b) => b.value - a.value || (b.vendorUnit || 0) - (a.vendorUnit || 0) || a.name.localeCompare(b.name));
  }

  // ---------- reports ----------
  function weekStart(d) {
    const x = new Date(d);
    x.setHours(0, 0, 0, 0);
    x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
    return x;
  }

  const RANKS = [
    [0, 'Peddler'],
    [10 * 1e4, 'Street Hawker'],
    [1e6, 'Trader'],
    [10 * 1e6, 'Merchant'],
    [50 * 1e6, 'Master Merchant'],
    [200 * 1e6, 'Merchant Prince'],
    [1000 * 1e6, 'Trade Baron'],
  ];

  function report() {
    const sales = db.data.sales;
    const now = Date.now();
    const sum = (arr) => arr.reduce((a, s) => a + s.total, 0);
    const since = (days) => sales.filter((s) => now - Date.parse(s.soldAt) <= days * DAY);
    const weeks = [];
    const w0 = weekStart(new Date());
    for (let i = 11; i >= 0; i--) {
      const start = new Date(w0);
      start.setDate(start.getDate() - 7 * i);
      const end = new Date(start);
      end.setDate(end.getDate() + 7);
      const ws = sales.filter((s) => Date.parse(s.soldAt) >= start && Date.parse(s.soldAt) < end);
      weeks.push({ week: start.toISOString().slice(0, 10), total: sum(ws), count: ws.length });
    }
    const group = (keyFn) => {
      const m = new Map();
      for (const s of sales) {
        const k = keyFn(s) || '(unknown)';
        const g = m.get(k) || { key: k, total: 0, qty: 0, count: 0 };
        g.total += s.total;
        g.qty += s.qty;
        g.count++;
        m.set(k, g);
      }
      return [...m.values()].sort((a, b) => b.total - a.total);
    };
    const withAsk = sales.filter((s) => s.asking > 0 && s.unit > 0);
    const weekday = Array.from({ length: 7 }, () => ({ total: 0, count: 0 }));
    const hours = Array.from({ length: 24 }, () => 0);
    const days = new Set();
    for (const s of sales) {
      const d = new Date(s.soldAt);
      weekday[d.getDay()].total += s.total;
      weekday[d.getDay()].count++;
      hours[d.getHours()]++;
      days.add(d.toDateString());
    }
    // Streaks: consecutive days with at least one sale.
    let best = 0;
    let run = 0;
    let prev = null;
    for (const t of [...days].map((x) => Date.parse(x)).sort((a, b) => a - b)) {
      run = prev != null && Math.round((t - prev) / DAY) === 1 ? run + 1 : 1;
      best = Math.max(best, run);
      prev = t;
    }
    let current = 0;
    for (let d = new Date(new Date().toDateString()); days.has(d.toDateString()); d.setDate(d.getDate() - 1)) current++;
    if (!current) {
      const y = new Date(new Date().toDateString());
      y.setDate(y.getDate() - 1);
      for (; days.has(y.toDateString()); y.setDate(y.getDate() - 1)) current++;
    }
    const timed = sales.filter((s) => s.listedAt && Date.parse(s.soldAt) >= Date.parse(s.listedAt));
    const total = sum(sales);
    let rank = RANKS[0];
    let next = null;
    for (let i = 0; i < RANKS.length; i++) if (total >= RANKS[i][0]) (rank = RANKS[i]), (next = RANKS[i + 1] || null);
    const buyers = group((s) => s.buyer).filter((g) => g.key !== '(unknown)');
    const biggest = sales.reduce((a, s) => (!a || s.total > a.total ? s : a), null);
    return {
      count: sales.length,
      total,
      last7: { total: sum(since(7)), count: since(7).length },
      last30: { total: sum(since(30)), count: since(30).length },
      weeks,
      topItems: group((s) => s.name).slice(0, 10).map((g) => ({ ...g, avgUnit: g.qty ? Math.round(g.total / g.qty) : 0 })),
      byCharacter: group((s) => s.character),
      topBuyers: buyers.slice(0, 5),
      uniqueBuyers: buyers.length,
      repeatBuyers: buyers.filter((g) => g.count > 1).length,
      uniqueItems: new Set(sales.map((s) => norm(s.name))).size,
      vsAsking: withAsk.length ? Math.round((100 * withAsk.reduce((a, s) => a + s.unit / s.asking, 0)) / withAsk.length) : null,
      biggest: biggest && { name: biggest.name, total: biggest.total, qty: biggest.qty, buyer: biggest.buyer, soldAt: biggest.soldAt },
      weekday,
      hours,
      streak: { current, best },
      avgDaysToSell: timed.length ? Math.round((10 * timed.reduce((a, s) => a + (Date.parse(s.soldAt) - Date.parse(s.listedAt)) / DAY, 0)) / timed.length) / 10 : null,
      bySource: group((s) => s.source),
      rank: { name: rank[1], at: rank[0], next: next && { name: next[1], at: next[0] } },
      activeListings: db.data.listings.length,
      listedValue: db.data.listings.reduce((a, l) => a + (l.price ?? prices.summary(l.name)?.median ?? 0) * l.qty, 0),
    };
  }

  // ---------- routes ----------
  const routes = [];
  const route = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

  function publicSettings() {
    const s = structuredClone(S());
    s.ai = { model: s.ai.model, hasKey: !!s.ai.apiKey };
    s.hasPartnerKey = !!s.wikiPartnerKey;
    delete s.wikiPartnerKey;
    s.defaultLogRoot = defaultLogRoot();
    return s;
  }

  /** Every character name the tool knows: from the logs plus alts added by hand. */
  const characters = () => [...new Set([...(reader.status.characters || []), ...(S().alts || [])])];

  route('GET', '/api/state', () => ({
    version: VERSION,
    dataDir: DATA,
    settings: publicSettings(),
    listings: db.data.listings.map((l) => enrich(l)),
    wtb: db.data.wtb.map((l) => enrich(l, 'WTB')),
    pending: db.data.pending,
    linkStats: links.stats(),
    priceMeta: prices.meta(),
    characters: characters(),
    log: { ...reader.status, servers: reader.servers(), historicalTrades: Object.values(db.data.ledger.trades).filter((v) => v === 'historical').length },
    salesCount: db.data.sales.length,
  }));

  route('GET', '/api/search', (q) => {
    const term = norm(q.get('q'));
    if (!term) return [];
    const names = links.allNames();
    for (const n of prices.names()) names.set(norm(n), n);
    const starts = [];
    const contains = [];
    for (const [k, n] of names) {
      if (k.startsWith(term)) starts.push(n);
      else if (k.includes(term)) contains.push(n);
      if (starts.length > 40) break;
    }
    return [...starts.sort((a, b) => a.length - b.length), ...contains.sort((a, b) => a.length - b.length)]
      .slice(0, 15)
      .map((name) => ({ name, hasLink: !!links.get(name), median: prices.summary(name)?.median ?? null }));
  });

  route('GET', '/api/item', (q) => {
    const name = str(q.get('name'), 120);
    if (!name) throw httpError(400, 'name required');
    const kind = q.get('kind') === 'WTB' ? 'WTB' : 'WTS';
    return { ...enrich({ name, qty: 1, price: null }, kind), allSales: mySalesOf(name).slice(0, 20) };
  });

  // Setup wizard: what the game folder holds.
  route('GET', '/api/setup/scan', () => {
    reader.files.clear();
    processLedger();
    const rootDir = reader.root();
    const servers = reader.servers().map((name) => ({ name, characters: reader.charactersIn(path.join(rootDir, name)) }));
    return {
      root: rootDir,
      rootExists: fs.existsSync(rootDir),
      servers,
      server: S().server,
      status: reader.status,
      linksFromLog: new Set(reader.links().map((l) => norm(l.name))).size,
      historicalTrades: Object.values(db.data.ledger.trades).filter((v) => v === 'historical').length,
      holdings: holdings().length,
    };
  });
  route('GET', '/api/holdings', () => holdings());
  route('POST', '/api/holdings/hide', (_q, body) => {
    const names = (Array.isArray(body.names) ? body.names : [body.name]).map((n) => str(n, 120)).filter(Boolean);
    S().hiddenItems = [...new Set([...(S().hiddenItems || []), ...names])];
    db.save();
    return { hidden: S().hiddenItems.length };
  });
  route('POST', '/api/holdings/unhide-all', () => {
    S().hiddenItems = [];
    db.save();
    return { ok: true };
  });

  // Sell list
  route('POST', '/api/listings', (_q, body) => {
    const l = { id: newId(), addedAt: new Date().toISOString(), ...cleanListing(body) };
    if (!l.name) throw httpError(400, 'Item name is required');
    db.data.listings.push(l);
    db.save();
    return enrich(l);
  });
  route('POST', '/api/listings/bulk', (_q, body) => {
    let n = 0;
    for (const it of Array.isArray(body.items) ? body.items : []) {
      const l = { id: newId(), addedAt: new Date().toISOString(), ...cleanListing(it) };
      if (!l.name) continue;
      const dup = db.data.listings.find((x) => norm(x.name) === norm(l.name) && (x.character || '') === (l.character || ''));
      if (dup) continue;
      db.data.listings.push(l);
      n++;
    }
    db.save();
    return { added: n };
  });
  route('PUT', '/api/listings/:id', (_q, body, p) => {
    const i = db.data.listings.findIndex((l) => l.id === p.id);
    if (i < 0) throw httpError(404, 'Listing not found');
    db.data.listings[i] = cleanListing(body, db.data.listings[i]);
    db.save();
    return enrich(db.data.listings[i]);
  });
  route('POST', '/api/listings/include-all', (_q, body) => {
    const list = body.kind === 'WTB' ? db.data.wtb : db.data.listings;
    for (const l of list) l.include = !!body.include;
    db.save();
    return { ok: true };
  });
  route('DELETE', '/api/listings/:id', (_q, _b, p) => {
    db.data.listings = db.data.listings.filter((l) => l.id !== p.id);
    db.save();
    return { ok: true };
  });
  route('POST', '/api/listings/:id/sold', (_q, body, p) => {
    const l = db.data.listings.find((x) => x.id === p.id);
    if (!l) throw httpError(404, 'Listing not found');
    const qty = Math.min(l.qty, Math.max(1, Math.round(num(body.qty, l.qty))));
    const asking = l.price ?? prices.summary(l.name)?.median ?? null;
    const total = body.total !== undefined && body.total !== '' ? parseCoin(body.total) : (asking || 0) * qty;
    if (total == null) throw httpError(400, 'Could not read the sale price. Use a format like 1p 50g or 75s.');
    const sale = recordSale({ name: l.name, qty, total, buyer: str(body.buyer, 40), character: l.character, soldAt: body.soldAt ? new Date(body.soldAt).toISOString() : undefined, asking, listedAt: l.addedAt });
    consumeListing(l.id, qty);
    db.save();
    return sale;
  });

  // Want to buy
  route('POST', '/api/wtb', (_q, body) => {
    const w = { id: newId(), addedAt: new Date().toISOString(), ...cleanListing(body) };
    if (!w.name) throw httpError(400, 'Item name is required');
    db.data.wtb.push(w);
    db.save();
    return enrich(w, 'WTB');
  });
  route('PUT', '/api/wtb/:id', (_q, body, p) => {
    const i = db.data.wtb.findIndex((l) => l.id === p.id);
    if (i < 0) throw httpError(404, 'Not found');
    db.data.wtb[i] = cleanListing(body, db.data.wtb[i]);
    db.save();
    return enrich(db.data.wtb[i], 'WTB');
  });
  route('DELETE', '/api/wtb/:id', (_q, _b, p) => {
    db.data.wtb = db.data.wtb.filter((l) => l.id !== p.id);
    db.save();
    return { ok: true };
  });

  // Messages: built from the ticked items of the WTS or WTB list.
  route('POST', '/api/messages', (_q, body) => {
    const kind = body.kind === 'WTB' ? 'WTB' : 'WTS';
    const src = (kind === 'WTB' ? db.data.wtb : db.data.listings).map((l) => enrich(l, kind));
    const ids = Array.isArray(body.ids) ? new Set(body.ids) : null;
    const entries = src
      .filter((l) => (ids ? ids.has(l.id) : l.include) && (!body.character || !l.character || l.character === body.character))
      .map((l) => ({ name: l.name, qty: l.qty, unit: l.unit, terms: l.terms, wtt: l.wtt, wttFor: l.wttFor, linkId: l.linkId }));
    return buildMessages({ entries, kind, mode: body.mode === 'each' ? 'each' : 'all', settings: S(), includePrices: !!body.includePrices, includeQty: !!body.includeQty, pst: !!body.pst, hideEach: !!body.hideEach });
  });

  // Sales history
  route('GET', '/api/sales', (q) => {
    const term = norm(q.get('q'));
    const from = q.get('from') ? Date.parse(q.get('from')) : -Infinity;
    const to = q.get('to') ? Date.parse(q.get('to')) + DAY : Infinity;
    const ch = q.get('character') || '';
    const rows = db.data.sales
      .filter((s) => {
        const t = Date.parse(s.soldAt);
        if (t < from || t >= to) return false;
        if (ch && s.character !== ch) return false;
        return !term || norm(s.name).includes(term) || norm(s.buyer).includes(term) || norm(s.character).includes(term);
      })
      .sort((a, b) => Date.parse(b.soldAt) - Date.parse(a.soldAt));
    const per = new Map();
    for (const s of rows) {
      const k = norm(s.name);
      const g = per.get(k) || { name: s.name, count: 0, qty: 0, total: 0, min: Infinity, max: 0, last: s.soldAt, lastUnit: s.unit };
      g.count++;
      g.qty += s.qty;
      g.total += s.total;
      g.min = Math.min(g.min, s.unit);
      g.max = Math.max(g.max, s.unit);
      per.set(k, g);
    }
    const total = rows.reduce((a, s) => a + s.total, 0);
    return { rows, total, characters: [...new Set(db.data.sales.map((s) => s.character).filter(Boolean))], items: [...per.values()].map((g) => ({ ...g, avgUnit: Math.round(g.total / g.qty) })).sort((a, b) => b.total - a.total) };
  });
  route('PUT', '/api/sales/:id', (_q, body, p) => {
    const s = db.data.sales.find((x) => x.id === p.id);
    if (!s) throw httpError(404, 'Sale not found');
    if (body.qty !== undefined) s.qty = Math.max(1, Math.round(num(body.qty, s.qty)));
    if (body.total !== undefined) {
      const t = parseCoin(body.total);
      if (t == null) throw httpError(400, 'Could not read that price');
      s.total = t;
    }
    if (body.buyer !== undefined) s.buyer = str(body.buyer, 40);
    if (body.soldAt) s.soldAt = new Date(body.soldAt).toISOString();
    s.unit = Math.round(s.total / s.qty);
    db.save();
    return s;
  });
  route('DELETE', '/api/sales/:id', (_q, _b, p) => {
    db.data.sales = db.data.sales.filter((s) => s.id !== p.id);
    db.save();
    return { ok: true };
  });
  route('POST', '/api/sales/:id/relist', (_q, _b, p) => {
    const s = db.data.sales.find((x) => x.id === p.id);
    if (!s) throw httpError(404, 'Sale not found');
    const l = { id: newId(), addedAt: s.listedAt || new Date().toISOString(), name: s.name, qty: s.qty, price: s.unit, terms: '', wtt: false, wttFor: '', include: true, note: '', character: s.character };
    db.data.listings.push(l);
    db.data.sales = db.data.sales.filter((x) => x.id !== p.id);
    db.save();
    return enrich(l);
  });
  route('GET', '/api/report', () => report());

  // Game log: detected sales
  route('POST', '/api/pending/:key/confirm', (_q, body, p) => {
    const key = decodeURIComponent(p.key);
    const pend = db.data.pending.find((x) => x.key === key);
    if (!pend) throw httpError(404, 'Already handled');
    const sales = confirmPending(pend, body || {});
    db.data.pending = db.data.pending.filter((x) => x.key !== key);
    db.data.ledger.trades[key] = 'confirmed';
    db.save();
    return sales;
  });
  route('POST', '/api/pending/:key/ignore', (_q, _b, p) => {
    const key = decodeURIComponent(p.key);
    db.data.pending = db.data.pending.filter((x) => x.key !== key);
    db.data.ledger.trades[key] = 'ignored';
    db.save();
    return { ok: true };
  });
  route('GET', '/api/trades', () => {
    const st = db.data.ledger.trades;
    return reader.trades().slice(0, 200).map((t) => ({ ...t, status: st[t.key] || 'new' }));
  });
  route('POST', '/api/trades/import-history', () => ({ imported: importHistory() }));
  route('GET', '/api/loot', () => {
    const listed = new Set(db.data.listings.map((l) => norm(l.name)));
    return reader.recentLoot(num(S().lootHours, 72)).map((l) => ({ ...l, listed: listed.has(norm(l.name)), hasLink: !!links.get(l.name), median: prices.summary(l.name)?.median ?? null }));
  });
  route('POST', '/api/rescan', () => {
    reader.files.clear();
    processLedger();
    return reader.status;
  });

  // Links
  route('POST', '/api/links/paste', (_q, body) => {
    const text = String(body.text || '');
    const found = links.learnFromText(text);
    let template = null;
    const m = /<a\s+href\s*=\s*["']item\|([0-9a-fA-F]{24})["']\s*>\s*\[([^\]]+)\]\s*<\/a>/.exec(text);
    if (m) template = m[0].replace(m[1], '{id}').replace(m[2], '{name}');
    return { found, template, current: S().linkTemplate };
  });
  route('POST', '/api/links/set', (_q, body) => {
    if (!links.set(str(body.name, 120), str(body.id, 40), 'manual') && !links.get(body.name)) throw httpError(400, 'A link id is 24 hexadecimal characters.');
    return links.get(body.name);
  });
  /**
   * Item Link Lookup: 1) re-read the player's own game ledgers, 2) if still unknown,
   * look up this ONE item on the wiki. There is intentionally no route that looks up many items.
   */
  route('POST', '/api/links/check', async (_q, body) => {
    const name = str(body.name, 120);
    if (!name) throw httpError(400, 'name required');
    reader.files.clear();
    processLedger();
    const fromLog = links.get(name);
    const SRC = { ledger: 'your game log', seed: 'the saved links', lookup: 'your earlier lookups', 'mnm-db': 'mnm-db data', paste: 'your pasted links', manual: 'your saved links' };
    if (fromLog) return { found: true, source: SRC[fromLog.source] || 'your saved links', id: fromLog.id };
    const r = await links.lookupWikiOnce(name);
    if (r.status === 'found') return { found: true, source: 'the wiki', id: r.entry.id };
    const why = {
      'no-link': 'The wiki has this item but no game link recorded for it yet.',
      'not-on-wiki': 'This item is not on the wiki yet.',
      busy: `The wiki is busy${r.retryAt ? ' until ' + new Date(r.retryAt).toLocaleTimeString() : ''}. Try again later.`,
      error: `Could not reach the wiki (${r.error || 'error'}).`,
    }[r.status];
    return { found: false, checked: ['your game log', 'the wiki'], status: r.status, message: `Not in your game log. ${why}` };
  });

  // Settings
  const SETTING_KEYS = ['server', 'logRoot', 'linkTemplate', 'maxMessageLength', 'macroMaxLines', 'priceWindowDays', 'includeCommand', 'listSeparator', 'autoConfirmSales', 'lootHours', 'repost', 'alts', 'ignoredCharacters'];
  route('PUT', '/api/settings', (_q, body) => {
    const s = S();
    const oldServer = s.server;
    const oldIgnored = JSON.stringify(s.ignoredCharacters || []);
    for (const k of SETTING_KEYS) if (body[k] !== undefined) s[k] = body[k];
    if (body.ui) s.ui = { ...s.ui, ...body.ui, builder: { ...s.ui.builder, ...(body.ui.builder || {}) } };
    if (body.wikiPartnerKey !== undefined) s.wikiPartnerKey = str(body.wikiPartnerKey, 200);
    if (body.ai) {
      if (body.ai.apiKey !== undefined) s.ai.apiKey = str(body.ai.apiKey, 300);
      if (body.ai.model !== undefined) s.ai.model = str(body.ai.model, 80) || 'claude-opus-5-5';
    }
    if (!s.linkTemplate?.includes('{id}')) s.linkTemplate = DEFAULT_LINK_TEMPLATE;
    for (const k of ['alts', 'ignoredCharacters']) {
      if (!Array.isArray(s[k])) s[k] = [];
      s[k] = [...new Set(s[k].map((a) => str(a, 40)).filter(Boolean))];
    }
    db.save();
    if (s.server !== oldServer || body.logRoot !== undefined || JSON.stringify(s.ignoredCharacters) !== oldIgnored) {
      prices.build();
      reader.files.clear();
      processLedger();
    }
    if (body.priceWindowDays !== undefined) prices.build();
    return publicSettings();
  });
  route('POST', '/api/prices/refresh', async () => {
    await prices.refresh(true);
    if (prices.dataEa) links.seedFromMnmdb(prices.dataEa);
    return prices.meta();
  });

  // Backup
  route('GET', '/api/export', () => ({ exportedAt: new Date().toISOString(), app: 'Gar Seller Assistant', version: VERSION, listings: db.data.listings, wtb: db.data.wtb, sales: db.data.sales }));
  route('POST', '/api/import', (_q, body) => {
    for (const k of ['listings', 'wtb', 'sales']) if (Array.isArray(body[k])) db.data[k] = body[k];
    db.save();
    return { ok: true };
  });

  // AI (optional)
  route('POST', '/api/ai/test', async () => (await import('./ai.js')).testKey(S()));
  route('POST', '/api/ai/polish', async (_q, body) => ({ lines: await (await import('./ai.js')).polishMessages(S(), body.lines || [], str(body.style, 200)) }));
  route('POST', '/api/ai/advice', async (_q, body) => {
    const l = db.data.listings.find((x) => x.id === body.id);
    if (!l) throw httpError(404, 'Listing not found');
    const e = enrich(l);
    return { advice: await (await import('./ai.js')).priceAdvice(S(), { ...e, price: e.unit, mySales: mySalesOf(l.name).slice(0, 10) }) };
  });

  /** Call a route in-process. Returns { ok, status, data } or { ok:false, status, error }. */
  async function call(method, url, body) {
    const u = new URL(url, 'app://local');
    const r = routes.find((x) => x.method === method && x.re.test(u.pathname));
    if (!r) return { ok: false, status: 404, error: 'Not found' };
    try {
      const data = await r.fn(u.searchParams, body || {}, u.pathname.match(r.re).groups || {});
      return { ok: true, status: 200, data };
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) console.error(e);
      return { ok: false, status, error: e.message };
    }
  }

  // ---------- background jobs ----------
  const timers = [];
  function start() {
    processLedger();
    timers.push(setInterval(processLedger, 8000));
    const refreshData = async () => {
      await prices.refresh();
      if (prices.dataEa) links.seedFromMnmdb(prices.dataEa);
    };
    refreshData();
    timers.push(setInterval(refreshData, 10 * 60 * 1000));
  }
  function stop() {
    timers.forEach(clearInterval);
    db.flush();
    links.store.flush();
  }

  return { VERSION, DATA, call, start, stop };
}

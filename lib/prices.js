import path from 'node:path';
import { readJson, writeJson } from './store.js';
import { norm, UA } from './links.js';
import { roundSilver } from './coin.js';

const MNMDB = 'https://mnm-db.com';
const TEN_MIN = 10 * 60 * 1000;
const DAY = 24 * 3600 * 1000;

const median = (arr) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/**
 * Market prices from mnm-db.com's open data (auctions.json = /auction chat it has parsed, per server;
 * trades.json = reported player trades). Prices are per single item, in copper.
 */
export class Prices {
  constructor(dataDir, getSettings) {
    this.cacheDir = path.join(dataDir, 'cache');
    this.getSettings = getSettings;
    this.auctions = readJson(path.join(this.cacheDir, 'auctions.json'), null);
    this.trades = readJson(path.join(this.cacheDir, 'trades.json'), null);
    this.dataEa = readJson(path.join(this.cacheDir, 'data-ea.json'), null);
    this.fetchedAt = readJson(path.join(this.cacheDir, 'prices-meta.json'), {})?.fetchedAt || null;
    this.lastError = null;
    this.index = new Map();
    this.build();
  }

  async refresh(force = false) {
    if (!force && this.fetchedAt && Date.now() - Date.parse(this.fetchedAt) < TEN_MIN) return false;
    try {
      const get = async (f) => {
        const r = await fetch(`${MNMDB}/${f}`, { headers: { 'User-Agent': UA } });
        if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`);
        return r.json();
      };
      const [auctions, trades] = await Promise.all([get('auctions.json'), get('trades.json').catch(() => this.trades)]);
      this.auctions = auctions;
      this.trades = trades;
      writeJson(path.join(this.cacheDir, 'auctions.json'), auctions);
      if (trades) writeJson(path.join(this.cacheDir, 'trades.json'), trades);
      if (!this.dataEa || Date.now() - Date.parse(this.dataEa.generatedAt || 0) > DAY) {
        this.dataEa = await get('data-ea.json').catch(() => this.dataEa);
        if (this.dataEa) writeJson(path.join(this.cacheDir, 'data-ea.json'), this.dataEa);
      }
      this.fetchedAt = new Date().toISOString();
      writeJson(path.join(this.cacheDir, 'prices-meta.json'), { fetchedAt: this.fetchedAt });
      this.lastError = null;
      this.build();
      return true;
    } catch (e) {
      this.lastError = e.message;
      console.warn('Price refresh failed:', e.message);
      return false;
    }
  }

  build() {
    const idx = new Map();
    const server = norm(this.getSettings().server || 'Trem');
    const entry = (name) => {
      const k = norm(name);
      if (!idx.has(k)) idx.set(k, { name, sells: [], buys: [] });
      return idx.get(k);
    };
    for (const l of this.auctions?.listings || []) {
      if (!l.matched || !l.item || norm(l.server) !== server) continue;
      const unit = Number(l.unit ?? l.price);
      if (!(unit > 0)) continue;
      const row = { unit, player: l.player || '', seen: l.seen, src: 'auction' };
      if (l.intent === 'sell') entry(l.item).sells.push(row);
      else if (l.intent === 'buy') entry(l.item).buys.push(row);
    }
    // trades.json has no server field; it is a small supplement.
    for (const t of this.trades?.trades || []) {
      if (!t.item || !(t.price > 0)) continue;
      const row = { unit: t.price, player: t.who || '', seen: t.date, src: 'trade' };
      if (t.side === 'sell') entry(t.item).sells.push(row);
      else if (t.side === 'buy') entry(t.item).buys.push(row);
    }
    this.index = idx;
  }

  names() {
    return [...this.index.values()].map((e) => e.name);
  }

  meta() {
    return {
      server: this.getSettings().server,
      fetchedAt: this.fetchedAt,
      dataGeneratedAt: this.auctions?.generatedAt || null,
      itemsWithPrices: this.index.size,
      lastError: this.lastError,
    };
  }

  /** Market summary for one item over the configured window. */
  summary(name) {
    const e = this.index.get(norm(name));
    if (!e) return null;
    const days = Number(this.getSettings().priceWindowDays) || 30;
    const cutoff = Date.now() - days * DAY;
    const recent = (rows) => rows.filter((r) => Date.parse(r.seen) >= cutoff);
    const sells = recent(e.sells);
    const buys = recent(e.buys);
    const units = sells.map((r) => r.unit);
    const nowCut = Date.now() - 3 * DAY;
    const current = new Map();
    for (const r of sells.filter((r) => r.src === 'auction' && Date.parse(r.seen) >= nowCut)) {
      const prev = current.get(r.player);
      if (!prev || Date.parse(r.seen) > Date.parse(prev.seen)) current.set(r.player, r);
    }
    const sellersNow = [...current.values()].sort((a, b) => a.unit - b.unit).slice(0, 5);
    const last = sells.reduce((a, r) => (!a || Date.parse(r.seen) > Date.parse(a.seen) ? r : a), null);
    return {
      name: e.name,
      windowDays: days,
      n: sells.length,
      median: roundSilver(median(units)), // a suggested price: whole silver
      min: units.length ? Math.min(...units) : null,
      max: units.length ? Math.max(...units) : null,
      lastSeen: last?.seen || null,
      sellersNow,
      lowestNow: sellersNow[0] || null,
      wtbN: buys.length,
      wtbMedian: roundSilver(median(buys.map((r) => r.unit))),
      rough: sells.length > 0 && sells.length < 3,
    };
  }
}

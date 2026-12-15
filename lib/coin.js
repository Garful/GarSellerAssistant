// Monsters & Memories coin is base-100: 100c = 1s, 100s = 1g, 100g = 1p. All values are stored in copper.
export const UNIT = { p: 1_000_000, g: 10_000, s: 100, c: 1 };

/** Parse "1p 50g", "150g", "2.5p", "75s", "0 platinum 0 gold 16 silver 60 copper", or a bare number (copper). */
export function parseCoin(input) {
  if (input == null) return null;
  if (typeof input === 'number') return Number.isFinite(input) ? Math.round(input) : null;
  let s = String(input).trim().toLowerCase().replace(/,/g, '');
  if (!s) return null;
  s = s
    .replace(/platinum|plat|pp/g, 'p')
    .replace(/gold|gp/g, 'g')
    .replace(/silver|sp/g, 's')
    .replace(/copper|cp/g, 'c');
  const re = /(\d+(?:\.\d+)?)\s*([pgsc])/g;
  let m;
  let total = 0;
  let found = false;
  while ((m = re.exec(s))) {
    found = true;
    total += parseFloat(m[1]) * UNIT[m[2]];
  }
  if (!found) {
    if (/^\d+(\.\d+)?$/.test(s)) return Math.round(parseFloat(s));
    return null;
  }
  return Math.round(total);
}

/** Ledger currency strings look like "0,1,40,0" = platinum,gold,silver,copper. */
export function parseLedgerCurrency(str) {
  if (!str) return 0;
  const parts = String(str).split(',').map((x) => parseInt(x, 10) || 0);
  if (parts.length !== 4) return 0;
  const [p, g, s, c] = parts;
  return p * UNIT.p + g * UNIT.g + s * UNIT.s + c;
}

/** Suggested prices are rounded to the nearest silver (100c), never below 1s. */
export function roundSilver(cp) {
  if (cp == null || !Number.isFinite(cp)) return cp;
  return Math.max(UNIT.s, Math.round(cp / UNIT.s) * UNIT.s);
}

/** 1500000 -> "1p 50g". Small leftovers are kept so totals stay exact. */
export function formatCoin(cp) {
  if (cp == null || !Number.isFinite(cp)) return '';
  cp = Math.round(cp);
  if (cp === 0) return '0c';
  const neg = cp < 0;
  let rest = Math.abs(cp);
  const out = [];
  for (const k of ['p', 'g', 's', 'c']) {
    const v = Math.floor(rest / UNIT[k]);
    if (v) out.push(v + k);
    rest -= v * UNIT[k];
  }
  return (neg ? '-' : '') + out.join(' ');
}

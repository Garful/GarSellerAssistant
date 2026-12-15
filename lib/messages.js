import { formatCoin } from './coin.js';

export const DEFAULT_LINK_TEMPLATE = '<a href="item|{id}">[{name}]</a>';

export function linkText(name, id, template) {
  if (!id) return name;
  return (template || DEFAULT_LINK_TEMPLATE).replace(/\{id\}/g, id).replace(/\{name\}/g, name);
}

/** Price terms as players write them in chat. */
const termWord = (e) => (e.terms === 'obo' ? 'OBO' : e.terms === 'firm' ? 'firm' : '');
const wttWord = (e) => (e.wtt ? (e.wttFor ? `or WTT for ${e.wttFor}` : 'or WTT') : '');

/**
 * Build /auction chat lines.
 * entries: [{ name, qty, unit (copper|null), terms ('obo'|'firm'|''), wtt, wttFor, linkId }]
 * mode "all": one "WTS <link> <link> ..." message, split into several if it gets too long.
 * mode "each": one message per item, with the price after the link.
 * opts: includePrices, includeQty (all mode), pst (end each message with "PST"),
 * hideEach (leave out "ea" after prices and the "xN" count in one-per-item messages, so buyers can't tell you have several).
 */
export function buildMessages({ entries, kind = 'WTS', mode = 'all', settings, includePrices = false, includeQty = false, pst = false, hideEach = false }) {
  const maxLen = Math.max(40, Number(settings.maxMessageLength) || 250);
  const tpl = settings.linkTemplate || DEFAULT_LINK_TEMPLATE;
  const prefix = settings.includeCommand === false ? '' : '/auction ';
  const sep = settings.listSeparator ?? ' ';
  const tail = pst ? ' PST' : '';
  const priceWord = (e) => {
    if (!(e.unit > 0)) return '';
    const p = formatCoin(e.unit) + (e.qty > 1 && !hideEach ? ' ea' : '');
    return kind === 'WTB' ? `paying ${p}` : p;
  };
  const lines = [];
  const warnings = [];
  const add = (msg, items) =>
    lines.push({
      text: msg,
      full: prefix + msg,
      length: msg.length,
      tooLong: msg.length > maxLen,
      items: items.map((e) => e.name),
      missingLinks: items.filter((e) => !e.linkId).map((e) => e.name),
    });

  if (mode === 'each') {
    for (const e of entries) {
      const parts = [kind, linkText(e.name, e.linkId, tpl)];
      if (e.qty > 1 && !hideEach) parts.push(`x${e.qty}`);
      const pw = priceWord(e);
      if (pw) parts.push(pw);
      if (kind === 'WTS') {
        if (termWord(e)) parts.push(termWord(e));
        if (wttWord(e)) parts.push(wttWord(e));
      }
      add(parts.join(' ') + tail, [e]);
    }
  } else {
    const head = kind === 'WTS' && entries.some((e) => e.wtt) ? 'WTS/WTT' : kind;
    let cur = [];
    let curText = head;
    for (const e of entries) {
      let tok = linkText(e.name, e.linkId, tpl);
      if (includeQty && e.qty > 1) tok += ` x${e.qty}`;
      if (includePrices) {
        const pw = priceWord(e);
        if (pw) tok += ` ${pw}`;
        if (kind === 'WTS' && pw && termWord(e)) tok += ` ${termWord(e)}`;
      }
      const candidate = cur.length ? curText + sep + tok : `${head} ${tok}`;
      if (cur.length && (candidate + tail).length > maxLen) {
        add(curText + tail, cur);
        cur = [e];
        curText = `${head} ${tok}`;
      } else {
        cur.push(e);
        curText = candidate;
      }
    }
    if (cur.length) add(curText + tail, cur);
  }
  if (lines.some((l) => l.tooLong)) warnings.push(`Some messages are longer than ${maxLen} characters. Shorten them or post fewer items.`);
  const missing = [...new Set(lines.flatMap((l) => l.missingLinks))];
  if (missing.length) warnings.push(`No game link yet for: ${missing.join(', ')}. These show as plain text.`);

  const per = Math.max(1, Number(settings.macroMaxLines) || 5);
  const macros = [];
  for (let i = 0; i < lines.length; i += per) macros.push(lines.slice(i, i + per).map((l) => l.full));
  return { lines, macros, warnings };
}

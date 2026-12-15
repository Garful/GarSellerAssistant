// Optional "Advanced AI Features". Nothing else in the tool depends on this file.
// Uses the official Anthropic SDK. In the no-Node branch it runs inside the app window: the key is the user's
// own and stays on their PC, and requests go out through GarSellerAssistant.exe (see ui/bridge.js).
import { formatCoin } from './coin.js';

export const DEFAULT_MODEL = 'claude-opus-5-5';

async function client(settings) {
  const key = settings.ai?.apiKey?.trim();
  if (!key) throw new Error('Enter your Anthropic API key in the Advanced AI Features tab first.');
  let Anthropic;
  try {
    ({ default: Anthropic } = await import('@anthropic-ai/sdk'));
  } catch {
    throw new Error('The AI component is not installed. Open a terminal in the tool folder and run: npm install');
  }
  // dangerouslyAllowBrowser: the SDK refuses to run in a browser by default, to protect keys on public web
  // pages. This is a local desktop app and the key is the user's own, so it is allowed here.
  return new Anthropic({ apiKey: key, ...(typeof window !== 'undefined' ? { dangerouslyAllowBrowser: true } : {}) });
}

async function ask(settings, system, user, maxTokens = 16000) {
  const c = await client(settings);
  const res = await c.beta.messages.create({
    model: settings.ai?.model?.trim() || DEFAULT_MODEL,
    max_tokens: maxTokens,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low' },
    system,
    messages: [{ role: 'user', content: user }],
  });
  if (res.stop_reason === 'refusal') throw new Error('The model declined this request.');
  return res.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim();
}

export async function testKey(settings) {
  const text = await ask(settings, 'Reply with the single word OK.', 'Say OK.', 64);
  return { ok: true, reply: text.slice(0, 40) };
}

/** Rewrite auction lines. Item links are swapped for placeholders so the model cannot damage them. */
export async function polishMessages(settings, lines, style) {
  const links = [];
  const masked = lines.map((l) =>
    l.replace(/^\/auction\s+/i, '').replace(/<a\s+href="item\|[^"]+">\[[^\]]+\]<\/a>/g, (m) => {
      links.push(m);
      return `{{L${links.length}}}`;
    }),
  );
  const maxLen = Number(settings.maxMessageLength) || 250;
  const system =
    'You write short trade messages for the /auction chat channel of an old-school fantasy MMORPG (Monsters & Memories). ' +
    'Keep the classic MMO chat style: WTS/WTB, terse, prices like 1p 50g 3s. ' +
    `Placeholders like {{L1}} are clickable item links: keep every placeholder exactly once, unchanged. Do not invent items or prices. ` +
    `Each output line must be at most ${maxLen} characters, counting each placeholder as about 45 characters. ` +
    'Output only the messages, one per line, with no command prefix, numbering, or commentary.';
  const user = `Style wanted: ${style || 'clear and catchy, still short'}\n\nMessages:\n${masked.join('\n')}`;
  const out = await ask(settings, system, user);
  const outLines = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const joined = outLines.join('\n');
  for (let i = 1; i <= links.length; i++) {
    if (!joined.includes(`{{L${i}}}`)) throw new Error('The AI dropped an item link, so its version was discarded. Try again.');
  }
  const restore = (s) => s.replace(/\{\{L(\d+)\}\}/g, (_, n) => links[Number(n) - 1] || '');
  const prefix = settings.includeCommand === false ? '' : '/auction ';
  return outLines.map((s) => prefix + restore(s));
}

/** Short pricing advice from the market numbers the tool already has. */
export async function priceAdvice(settings, item) {
  const fmt = (v) => (v == null ? 'n/a' : formatCoin(v));
  const m = item.market;
  const facts = [
    `Item: ${item.name} (quantity ${item.qty})`,
    `My asking price: ${fmt(item.price)} each`,
    m ? `Server ${settings.server}, last ${m.windowDays} days of /auction WTS: ${m.n} listings, median ${fmt(m.median)}, low ${fmt(m.min)}, high ${fmt(m.max)}` : 'No market listings found.',
    m?.sellersNow?.length ? `Selling right now: ${m.sellersNow.map((s) => `${fmt(s.unit)} (${s.player})`).join(', ')}` : '',
    m?.wtbN ? `Buyers (WTB) median ${fmt(m.wtbMedian)} from ${m.wtbN} posts` : '',
    item.vendorUnit ? `A vendor pays ${fmt(item.vendorUnit)} each` : '',
    item.mySales?.length ? `My past sales: ${item.mySales.map((s) => fmt(s.unit)).join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  const system =
    'You help a player price items for player-to-player sale in an MMORPG. Give a recommended asking price and a floor price, ' +
    'rounded to the nearest silver (no copper), ' +
    'in the game format (e.g. 1p 50g, 75s), then two or three short reasons. Under 90 words. Use only the numbers given.';
  return ask(settings, system, facts, 4000);
}

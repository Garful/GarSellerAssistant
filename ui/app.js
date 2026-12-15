// Gar Seller Assistant: window UI. Talks to the app through window.gsa (see bridge.js).
'use strict';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const icon = (id, cls = '') => `<svg class="ic ${cls}"><use href="#i-${id}"/></svg>`;

// ---------- coin (base 100: 100c = 1s, 100s = 1g, 100g = 1p) ----------
const UNIT = { p: 1e6, g: 1e4, s: 100, c: 1 };
function fmt(cp) {
  if (cp == null || !isFinite(cp)) return '';
  cp = Math.round(cp);
  if (cp === 0) return '0c';
  let rest = Math.abs(cp);
  const out = [];
  for (const k of ['p', 'g', 's', 'c']) {
    const v = Math.floor(rest / UNIT[k]);
    if (v) out.push(v + k);
    rest -= v * UNIT[k];
  }
  return (cp < 0 ? '-' : '') + out.join(' ');
}
/** Short form for chart axes: 1.2p, 35g, 80s. */
// Suggested prices are rounded to the nearest silver (100c), never below 1s.
const roundSilver = (cp) => (cp == null || !Number.isFinite(cp) ? cp : Math.max(100, Math.round(cp / 100) * 100));
function fmtShort(cp) {
  if (!cp) return '0';
  for (const k of ['p', 'g', 's']) if (cp >= UNIT[k]) return +(cp / UNIT[k]).toFixed(cp >= UNIT[k] * 10 ? 0 : 1) + k;
  return Math.round(cp) + 'c';
}
function parseCoin(input) {
  let s = String(input ?? '').trim().toLowerCase().replace(/,/g, '');
  if (!s) return null;
  s = s.replace(/platinum|plat|pp/g, 'p').replace(/gold|gp/g, 'g').replace(/silver|sp/g, 's').replace(/copper|cp/g, 'c');
  let total = 0;
  let found = false;
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)\s*([pgsc])/g)) {
    found = true;
    total += parseFloat(m[1]) * UNIT[m[2]];
  }
  if (!found) return /^\d+(\.\d+)?$/.test(s) ? Math.round(parseFloat(s)) : null;
  return Math.round(total);
}
const ago = (iso) => {
  if (!iso) return '';
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
};
const dt = (iso) => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const localInput = (t = Date.now()) => new Date(t - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// ---------- bridge ----------
async function api(path, opts = {}) {
  const method = opts.method || (opts.body ? 'POST' : 'GET');
  const r = await window.gsa.api(method, path, opts.body);
  if (!r.ok) throw new Error(r.error || 'Something went wrong');
  return r.data;
}
function toast(msg, err = false, action) {
  const t = $('#toast');
  t.innerHTML = esc(msg);
  if (action) {
    const b = document.createElement('button');
    b.className = 'btn small';
    b.textContent = action.label;
    b.onclick = guard(async () => {
      t.classList.add('hidden');
      await action.run();
    });
    t.append(b);
  }
  t.className = 'toast' + (err ? ' err' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.add('hidden'), err ? 6500 : action ? 6000 : 2600);
}
const guard = (fn) => async (...a) => {
  try {
    await fn(...a);
  } catch (e) {
    toast(e.message, true);
  }
};
async function copy(text, label = 'Copied. Paste it in game with Ctrl+V.') {
  await window.gsa.copy(text);
  toast(label);
}

// ---------- state ----------
let state = null;
let lastMsg = null;
const ui = () => state.settings.ui;
const active = () => (ui().activeList === 'WTB' ? 'WTB' : 'WTS');
const listOf = (kind) => (kind === 'WTB' ? state.wtb : state.listings);
const apiBase = (kind) => (kind === 'WTB' ? '/api/wtb' : '/api/listings');

async function load() {
  state = await api('/api/state');
  renderAll();
}
async function saveUi(patch) {
  state.settings = await api('/api/settings', { method: 'PUT', body: { ui: patch } });
}

function renderAll() {
  $('#appVersion').textContent = state.version ? 'v' + state.version : '';
  renderChips();
  const n = state.pending.length;
  $('#pendingBadge').textContent = n;
  $('#pendingBadge').classList.toggle('hidden', !n);
  renderPendingBanner();
  renderLists();
  renderBuilderControls();
  buildMsgs();
  if (activeTab === 'log') renderLog();
  if (activeTab === 'settings') fillSettings();
  if (activeTab === 'ai') fillAi();
  setupRepost();
}

function renderChips() {
  const s = state.settings;
  const pm = state.priceMeta;
  const L = state.log;
  $('#statusChips').innerHTML = [
    `<span class="chip" title="Prices and your characters come from this server. Change it in Settings.">${icon('crown')} ${esc(s.server)}</span>`,
    `<span class="chip" title="Market prices from mnm-db.com. They update by themselves every 10 minutes.${pm.lastError ? ' Last update failed: ' + esc(pm.lastError) : ''}"><span class="dot ${pm.fetchedAt && !pm.lastError ? 'ok' : 'no'}"></span>Prices ${pm.fetchedAt ? ago(pm.fetchedAt) : 'not loaded'}</span>`,
    `<span class="chip" title="Items the tool can turn into clickable game links. It learns more each time you loot or trade.">${icon('link')} ${state.linkStats.total.toLocaleString()} links</span>`,
    L.ok
      ? `<span class="chip" title="The tool is reading the game's log files for these characters."><span class="dot ok"></span>Watching ${esc((L.characters || []).join(', ') || 'no characters')}</span>`
      : `<span class="chip" title="${esc(L.error || 'Game log folder not found')}. Fix it in Settings."><span class="dot no"></span>Game log not found</span>`,
  ].join('');
}

// ---------- tabs ----------
let activeTab = 'auction';
function showTab(name) {
  activeTab = name;
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  $$('.panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + name));
  if (name === 'history') loadHistory();
  if (name === 'log') renderLog();
  if (name === 'settings') fillSettings();
  if (name === 'ai') fillAi();
}
$$('.tab').forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));
document.addEventListener('click', (e) => {
  const g = e.target.closest('[data-goto]');
  if (g) {
    e.preventDefault();
    showTab(g.dataset.goto);
  }
});

// ---------- market text ----------
function marketBits(m, kind = 'WTS') {
  if (!m || !m.n) return ['<span class="dim" title="No /auction posts for this item on your server in the price window.">No recent market price</span>'];
  const out = [`<span title="Middle price of ${m.n} recent /auction posts on your server${m.rough ? '. Few posts, so treat it as rough' : ''}. Range ${fmt(m.min)} to ${fmt(m.max)}.">Market <b>${fmt(m.median)}</b>${m.rough ? ' (rough)' : ''}</span>`];
  if (m.lowestNow) out.push(`<span title="Cheapest seller posting in the last 3 days: ${esc(m.lowestNow.player)}, ${ago(m.lowestNow.seen)}.">Lowest now ${fmt(m.lowestNow.unit)}</span>`);
  if (kind === 'WTB' && m.wtbN) out.push(`<span title="What other buyers have offered recently.">Buyers pay ~${fmt(m.wtbMedian)}</span>`);
  return out;
}

// ---------- WTS / WTB managers ----------
function renderLists() {
  const act = active();
  for (const kind of ['WTS', 'WTB']) {
    const rows = listOf(kind);
    const card = $('#card-' + kind);
    card.classList.toggle('collapsed', kind !== act);
    const on = rows.filter((l) => l.include).length;
    $('#count-' + kind).textContent = rows.length ? `· ${plural(rows.length, 'item')}` : '';
    if (kind !== act) continue;
    $('#tools-' + kind).innerHTML = rows.length
      ? `<label class="check" title="Tick or untick every item at once. Ticked items go into your messages."><input type="checkbox" id="incAll" ${on === rows.length ? 'checked' : ''}> ${on} of ${rows.length} ticked for messages</label><span class="spacer"></span>
         <span class="muted small" title="A green dot means the item becomes a clickable link in chat. A red dot means it will show as plain text until you find its link.">${icon('link')} <span class="dot ok"></span> link ready <span class="dot no"></span> no link yet</span>`
      : '';
    const listEl = $('#list-' + kind);
    listEl.innerHTML = rows.length ? rows.map((l) => itemRow(l, kind)).join('') : emptyList(kind);
    listEl.insertAdjacentHTML(
      'beforeend',
      `<button class="btn add-item" data-add="${kind}" title="${kind === 'WTS' ? 'Add something you want to sell. Search any item, or pick from what your characters carry.' : 'Add something you want to buy. Search any item by name.'}">${icon('plus')} Add Item</button>`,
    );
  }
}

function emptyList(kind) {
  return kind === 'WTS'
    ? `<div class="empty"><img src="art/chest.svg" alt=""><p>Your sell list is empty. Click <b>Add Item</b> to add something to sell.</p></div>`
    : `<div class="empty"><img src="art/chest.svg" alt=""><p>Nothing on your buy list yet. Click <b>Add Item</b> to add something you're looking for.</p></div>`;
}

function itemRow(l, kind) {
  const termTag = l.terms === 'obo' ? '<span class="tag" title="Or best offer: buyers can offer less.">OBO</span>' : l.terms === 'firm' ? '<span class="tag firm" title="Firm: the price is not up for haggling.">FIRM</span>' : '';
  const wttTag = l.wtt ? `<span class="tag wtt" title="You'd also take a trade${l.wttFor ? ' for ' + esc(l.wttFor) : ''}.">WTT${l.wttFor ? ': ' + esc(l.wttFor) : ''}</span>` : '';
  const charTag = l.character ? `<span class="tag char" title="${kind === 'WTS' ? 'Held by' : 'For'} ${esc(l.character)}">${esc(l.character)}</span>` : '';
  const srcText = l.priceSource === 'mine' ? 'your price' : l.priceSource === 'market' ? (kind === 'WTB' ? 'typical offer' : 'market price') : '';
  const srcTip = l.priceSource === 'mine' ? 'You set this price. Change it with Modify.' : l.priceSource === 'market' ? (kind === 'WTB' ? 'No price set, so this uses what other buyers usually offer. Set your own with Modify.' : 'No price set, so this uses the market median. Set your own with Modify.') : 'No price yet. Set one with Modify.';
  const bits = marketBits(l.market, kind);
  if (kind === 'WTS' && l.vendorUnit) bits.push(`<span title="What an NPC vendor paid you for one, from your own logs.">Vendor ${fmt(l.vendorUnit)}</span>`);
  if (l.mySales?.length) bits.push(`<span title="Your last sales of this item.">You sold at ${l.mySales.slice(0, 3).map((s) => fmt(s.unit)).join(', ')}</span>`);
  if (!l.linkId) bits.push(`<button type="button" class="btn small ghost" data-lookup="${esc(l.name)}" title="${LOOKUP_TIP}">${icon('link')} Item Link Lookup</button>`);
  const warn = (l.warnings || []).map((w) => `<span class="warn" title="A pricing heads-up. You can ignore it.">⚠ ${esc(w)}</span>`).join('');
  return `<div class="item ${l.include ? '' : 'off'}" data-id="${l.id}" data-kind="${kind}">
    <input type="checkbox" class="inc" ${l.include ? 'checked' : ''} title="Tick to include this item in your messages. Untick to leave it out for now without removing it.">
    <div class="name-line"><span class="dot ${l.linkId ? 'ok' : 'no'}" title="${l.linkId ? 'Game link ready: shows as a clickable item in chat.' : 'No game link yet: shows as plain text. Try Item Link Lookup.'}"></span>
      <span class="item-name ${l.linkId ? 'linked' : ''}">${esc(l.name)}</span>${termTag}${wttTag}${charTag}${l.note ? `<span class="dim small" title="Your private note (not shown in messages)">✎ ${esc(l.note)}</span>` : ''}</div>
    <div class="qtyprice" title="${srcTip}"><span class="q">x${l.qty}</span><span class="p">${l.unit != null ? fmt(l.unit) : '<span class="dim">no price</span>'}</span>${l.qty > 1 && l.unit ? '<span class="src">each · ' + srcText + '</span>' : `<span class="src">${srcText}</span>`}</div>
    <div class="acts">
      ${kind === 'WTS' ? `<button class="btn small primary" data-act="sold" title="You sold it: record the price and buyer. It moves to Sales History. Sell part of a stack to keep the rest listed.">${icon('check')} Sold</button>` : `<button class="btn small primary" data-act="got" title="You bought it: take it off your buy list.">${icon('check')} Got it</button>`}
      <button class="btn small" data-act="modify" title="Change the price, quantity, OBO/firm, trade wishes, character or note.">${icon('edit')} Modify</button>
      <button class="btn small ghost danger icon" data-act="remove" title="Remove from the list without recording a sale.">${icon('trash')}</button>
    </div>
    <div class="meta">${bits.join('<span class="dim">·</span>')}${warn}</div>
  </div>`;
}

$('#tab-auction').addEventListener(
  'change',
  guard(async (e) => {
    if (e.target.id === 'incAll') {
      await api('/api/listings/include-all', { body: { kind: active(), include: e.target.checked } });
      return load();
    }
    if (!e.target.classList.contains('inc')) return;
    const row = e.target.closest('.item');
    await api(`${apiBase(row.dataset.kind)}/${row.dataset.id}`, { method: 'PUT', body: { include: e.target.checked } });
    await load();
  }),
);

$('#tab-auction').addEventListener(
  'click',
  guard(async (e) => {
    const add = e.target.closest('[data-add]');
    if (add) return itemDialog(add.dataset.add);
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const row = b.closest('.item');
    const kind = row.dataset.kind;
    const l = listOf(kind).find((x) => x.id === row.dataset.id);
    if (!l) return;
    const act = b.dataset.act;
    if (act === 'modify') return itemDialog(kind, l);
    if (act === 'sold') return soldDialog(l);
    if (act === 'remove' || act === 'got') {
      if (act === 'remove' && !(await confirmDlg(`Remove ${l.name}?`, kind === 'WTS' ? 'If you sold it, use <b>Sold</b> instead so it shows up in your sales history.' : 'It comes off your buy list.', 'Remove'))) return;
      await api(`${apiBase(kind)}/${l.id}`, { method: 'DELETE' });
      await load();
      toast(act === 'got' ? `Got ${l.name}. Removed from your buy list.` : `${l.name} removed.`, false, {
        label: 'Undo',
        run: async () => {
          await api(apiBase(kind), { body: { name: l.name, qty: l.qty, price: l.price != null ? fmt(l.price) : '', terms: l.terms, wtt: l.wtt, wttFor: l.wttFor, note: l.note, character: l.character, include: l.include } });
          await load();
        },
      });
    }
  }),
);

for (const kind of ['WTS', 'WTB'])
  $('#switch-' + kind).addEventListener(
    'click',
    guard(async () => {
      await saveUi({ activeList: kind });
      renderLists();
      renderBuilderControls();
      buildMsgs();
    }),
  );

// ---------- dialogs ----------
function openDialog(html, onSubmit, { wide = false } = {}) {
  const d = $('#dlg');
  const f = $('#dlgForm');
  d.classList.toggle('wide', wide);
  f.innerHTML = html;
  f.onclick = null;
  f.oninput = null;
  f.onsubmit = async (e) => {
    const v = e.submitter?.value;
    if (v === 'cancel' || !onSubmit) return;
    e.preventDefault();
    try {
      const keepOpen = await onSubmit(new FormData(f), v);
      if (keepOpen !== true) d.close();
    } catch (err) {
      toast(err.message, true);
    }
  };
  for (const b of $$('.dlg-actions button', f)) {
    if (b.title || b.dataset.tip) continue;
    const t = b.textContent.trim();
    b.title = b.value === 'cancel' ? (t === 'Close' ? 'Close this window' : 'Close without saving anything') : `${t}, then close this window`;
  }
  d.showModal();
  ($('[autofocus]', f) || $('input:not([type=hidden]):not([type=checkbox])', f))?.focus();
  return f;
}
function confirmDlg(title, html, okLabel = 'OK') {
  return new Promise((resolve) => {
    const d = $('#dlg');
    openDialog(`<h2>${esc(title)}</h2><p>${html}</p><div class="dlg-actions"><button class="btn ghost" value="cancel" formnovalidate>Cancel</button><button class="btn primary" value="ok">${esc(okLabel)}</button></div>`, async () => resolve(true));
    d.addEventListener('close', () => resolve(false), { once: true });
  });
}

// Autocomplete for item names.
function autocomplete(input, list, onPick) {
  let items = [];
  let on = -1;
  let timer;
  const close = () => list.classList.add('hidden');
  const draw = () => {
    list.innerHTML = items
      .map((it, i) => `<div class="ac-item ${i === on ? 'on' : ''}" data-i="${i}"><span><span class="dot ${it.hasLink ? 'ok' : 'no'}"></span>${esc(it.name)}</span><span class="muted small">${it.median ? fmt(it.median) : ''}</span></div>`)
      .join('');
    list.classList.toggle('hidden', !items.length);
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = input.value.trim();
      if (q.length < 2) {
        items = [];
        return draw();
      }
      items = await api('/api/search?q=' + encodeURIComponent(q)).catch(() => []);
      on = -1;
      draw();
    }, 140);
  });
  input.addEventListener('keydown', (e) => {
    if (list.classList.contains('hidden')) {
      if (e.key === 'Enter' && input.value.trim()) {
        e.preventDefault();
        onPick?.(input.value.trim());
      }
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      on = (on + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      draw();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (on >= 0) pick(on);
      else if (items.length) pick(0);
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      close();
    }
  });
  const pick = (i) => {
    input.value = items[i].name;
    close();
    onPick?.(items[i].name);
  };
  list.addEventListener('mousedown', (e) => {
    const el = e.target.closest('.ac-item');
    if (el) {
      e.preventDefault();
      pick(+el.dataset.i);
    }
  });
  input.addEventListener('blur', () =>
    setTimeout(() => {
      close();
      if (input.value.trim()) onPick?.(input.value.trim(), true);
    }, 150),
  );
}

let holdingsCache = null;
async function getHoldings(force) {
  if (!holdingsCache || force) holdingsCache = await api('/api/holdings').catch(() => []);
  return holdingsCache;
}

/** Add or modify an item on the WTS or WTB list. */
function itemDialog(kind, item) {
  const isWts = kind === 'WTS';
  const editing = !!item;
  const chars = state.characters || [];
  const l = item || { name: '', qty: 1, price: null, terms: '', wtt: false, wttFor: '', note: '', character: '', include: true };
  let info = null; // /api/item result for the chosen name
  let terms = l.terms || '';
  const f = openDialog(
    `<h2>${icon(isWts ? 'coins' : 'scroll', 'big')} ${editing ? 'Modify ' + esc(l.name) : isWts ? 'Add an item to sell' : 'Add an item to buy'}</h2>
    <div class="dlg-sub">${editing ? 'Change how this item is listed. Changes show in your messages right away.' : isWts ? 'Type an item name, or pick one your characters carry.' : 'Type the name of the item you want.'}</div>
    ${
      editing
        ? `<input type="hidden" name="name" value="${esc(l.name)}">`
        : `<div class="dlg-field ac"><span>Item name</span><input name="name" id="dName" autocomplete="off" autofocus placeholder="Start typing, e.g. bone chips" title="Type 2 or more letters to search every known item. A green dot means its game link is ready."><div class="ac-list hidden" id="dNameList"></div></div>
          ${isWts ? `<details id="bagBox" ${chars.length ? '' : 'class="hidden"'}><summary class="small" style="cursor:pointer;margin:10px 0 6px;color:var(--gold)" title="Items your characters picked up and haven't sold, dropped or destroyed, according to your game logs.">Or pick from your bags</summary>
            <input id="bagFilter" placeholder="Filter, e.g. spear" title="Type to narrow the list" style="width:100%;margin-bottom:6px"><div class="bag-list" id="bagList"><div class="muted small" style="padding:8px">Loading…</div></div></details>` : ''}`
    }
    <div class="item-preview ${editing ? '' : 'hidden'}" id="dPreview" style="margin-top:12px"></div>
    <div class="dlg-grid">
      <label title="How many you have to ${isWts ? 'sell' : 'buy'}.">Quantity<input name="qty" type="number" min="1" value="${l.qty}"></label>
      <label title="${isWts ? 'Your asking price for ONE. Leave blank to use the market price.' : 'What you will pay for ONE. Leave blank to use what other buyers pay.'} Examples: 1p 50g, 75s, 3g20s.">${isWts ? 'Price each' : 'Paying each'} <span class="dim" id="dPriceEcho"></span>
        <input name="price" id="dPrice" value="${l.price != null ? esc(fmt(l.price)) : ''}" placeholder="blank = market price" ${editing ? 'autofocus' : ''}></label>
      <div class="full chips-row" id="dChips"></div>
      ${
        isWts
          ? `<div class="dlg-field"><span>Price terms</span><div class="seg small-seg" id="dTerms">
              <button type="button" data-t="" title="Just the price.">None</button>
              <button type="button" data-t="obo" title="Or best offer: invites buyers to offer less. Adds &quot;OBO&quot; after the price.">OBO</button>
              <button type="button" data-t="firm" title="The price is final. Adds &quot;firm&quot; after the price.">Firm</button></div></div>
            <div class="dlg-field"><label class="check" title="You'd also accept a trade. Adds &quot;or WTT&quot; to the message."><input type="checkbox" name="wtt" id="dWtt" ${l.wtt ? 'checked' : ''}> Open to trades (WTT)</label>
              <input name="wttFor" id="dWttFor" value="${esc(l.wttFor || '')}" placeholder="Trade for… (optional), e.g. Bone Chips" title="What you'd trade for. Shows as &quot;or WTT for …&quot;." ${l.wtt ? '' : 'disabled'}></div>`
          : ''
      }
      <label title="${isWts ? 'Which character holds this item, so you know who to log in when it sells.' : 'Which character the item is for.'}">${isWts ? 'Held by' : 'For character'}<select name="character"><option value="">(any)</option>${[...new Set([...chars, l.character].filter(Boolean))].map((c) => `<option ${c === l.character ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label title="A private reminder. It is not shown in your messages.">Note (private)<input name="note" value="${esc(l.note || '')}" placeholder="e.g. in bank, 2nd bag"></label>
      ${editing ? `<label class="check full" title="Ticked items go into your messages."><input type="checkbox" name="include" ${l.include ? 'checked' : ''}> Include in my messages</label>` : ''}
    </div>
    <div id="dAi"></div>
    <div class="dlg-actions">
      ${editing && isWts && state.settings.ai.hasKey ? '<button type="button" class="btn ghost" id="dAskAi" title="Ask Claude for a price suggestion using market data and your sales (needs your API key).">' + icon('orb') + ' Ask AI</button><span class="spacer"></span>' : ''}
      <button class="btn ghost" value="cancel" formnovalidate>Cancel</button>
      ${editing ? '' : `<button class="btn" value="another" title="Add this item and keep the window open for the next one.">Add &amp; add another</button>`}
      <button class="btn primary" value="ok">${editing ? 'Save changes' : 'Add to list'}</button>
    </div>`,
    async (fd, v) => {
      const name = String(fd.get('name') || '').trim();
      if (!name) throw new Error('Type an item name first.');
      const price = String(fd.get('price') || '').trim();
      if (price && parseCoin(price) == null) throw new Error('Price examples: 1p 50g, 75s, 3g 20s');
      const body = { name, qty: fd.get('qty'), price, character: fd.get('character'), note: fd.get('note') };
      if (isWts) Object.assign(body, { terms, wtt: fd.get('wtt') === 'on', wttFor: fd.get('wttFor') || '' });
      if (editing) body.include = fd.get('include') === 'on';
      if (editing) await api(`${apiBase(kind)}/${l.id}`, { method: 'PUT', body });
      else await api(apiBase(kind), { body });
      await load();
      toast(editing ? 'Saved.' : `${name} added to your ${kind} list.`);
      if (v === 'another') {
        f.reset();
        if (isWts) setTerms('');
        info = null;
        $('#dPreview').classList.add('hidden');
        $('#dChips').innerHTML = '';
        $('#dPriceEcho').textContent = '';
        $('#dName').focus();
        return true;
      }
    },
  );

  const setTerms = (t) => {
    terms = t;
    $$('#dTerms button').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
  };
  if (isWts) setTerms(terms);
  const echo = () => {
    const v = $('#dPrice').value.trim();
    const c = parseCoin(v);
    $('#dPriceEcho').textContent = !v ? '' : c == null ? '(not a price yet)' : `= ${fmt(c)}`;
  };
  echo();

  async function preview(name) {
    if (!name) return;
    if (info && info.name.toLowerCase() === name.toLowerCase()) return;
    const box = $('#dPreview');
    box.classList.remove('hidden');
    box.innerHTML = '<span class="muted">Looking up…</span>';
    info = await api(`/api/item?kind=${kind}&name=${encodeURIComponent(name)}`).catch(() => null);
    if (!info) return (box.innerHTML = '');
    const m = info.market;
    box.innerHTML = `<div class="t"><span class="dot ${info.linkId ? 'ok' : 'no'}"></span>${esc(info.name)}</div>
      <div>${info.linkId ? '<span class="good">Game link ready.</span> It will be clickable in chat.' : `<span class="bad">No game link yet.</span> It will show as plain text. <button type="button" class="btn small ghost" data-lookup="${esc(info.name)}" title="${LOOKUP_TIP}">${icon('link')} Item Link Lookup</button>`}</div>
      <div>${marketBits(m, kind).join(' · ')}${info.vendorUnit ? ` · Vendor ${fmt(info.vendorUnit)}` : ''}</div>
      ${info.allSales?.length ? `<div>You sold it ${plural(info.allSales.length, 'time')}, last for ${fmt(info.allSales[0].unit)} each.</div>` : ''}`;
    const chips = [];
    const def = kind === 'WTB' ? m?.wtbMedian ?? m?.median : m?.median;
    if (def) chips.push([`Market ${fmt(def)}`, def, 'Use the market price']);
    if (isWts && m?.lowestNow) {
      // 5% under the cheapest seller, to the nearest silver; one silver lower if rounding lands on their price.
      let under = roundSilver(m.lowestNow.unit * 0.95);
      if (under >= m.lowestNow.unit) under = Math.max(100, under - 100);
      chips.push([`Undercut ${fmt(under)}`, under, `5% under the cheapest seller right now (${m.lowestNow.player})`]);
    }
    if (info.allSales?.length) {
      const last = roundSilver(info.allSales[0].unit);
      chips.push([`Your last sale ${fmt(last)}`, last, `What you got last time (${fmt(info.allSales[0].unit)}), to the nearest silver`]);
    }
    if (isWts && info.vendorUnit) {
      const v2 = roundSilver(info.vendorUnit * 2);
      chips.push([`Vendor ×2 ${fmt(v2)}`, v2, 'Twice what a vendor pays, to the nearest silver: a floor for quick sales']);
    }
    $('#dChips').innerHTML = chips.length ? `<span class="small muted" style="align-self:center">Quick prices:</span>` + chips.map(([t, v, tip]) => `<button type="button" class="pchip" data-price="${v}" title="${esc(tip)}. Click to use it.">${esc(t)}</button>`).join('') + `<button type="button" class="pchip" data-price="" title="Clear your price and follow the market median.">Use market</button>` : '';
    if (!editing && !$('#dPrice').value) $('#dPrice').placeholder = def ? `blank = ${fmt(def)} (market)` : 'no market price: set one';
  }

  if (editing) preview(l.name);
  else {
    autocomplete($('#dName'), $('#dNameList'), (n) => preview(n));
    if (isWts && chars.length) fillBags();
  }

  async function fillBags() {
    const listed = new Set(state.listings.map((x) => x.name.toLowerCase()));
    const h = (await getHoldings(true)).filter((x) => !listed.has(x.name.toLowerCase()));
    const draw = () => {
      const q = ($('#bagFilter')?.value || '').toLowerCase();
      const rows = h.filter((x) => !q || x.name.toLowerCase().includes(q)).slice(0, 120);
      $('#bagList').innerHTML = rows.length
        ? rows
            .map(
              (x, i) => `<div class="bag-row" data-bag="${i}" title="Click to fill in this item">
          <span><span class="dot ${x.hasLink ? 'ok' : 'no'}"></span> ${esc(x.name)} <span class="who">· ${esc(x.character)}</span></span>
          <span class="muted small">x${x.qty}</span><span class="small">${x.median ? fmt(x.median) : '<span class="dim">—</span>'}</span><button type="button" class="btn small" data-bagpick="${esc(x.name)}" data-qty="${x.qty}" data-char="${esc(x.character)}">Pick</button></div>`,
            )
            .join('')
        : '<div class="muted small" style="padding:8px">Nothing found.</div>';
    };
    draw();
    $('#bagFilter').oninput = draw;
  }

  f.onclick = guard(async (e) => {
    const t = e.target.closest('[data-t]');
    if (t) return setTerms(t.dataset.t);
    const p = e.target.closest('[data-price]');
    if (p) {
      $('#dPrice').value = p.dataset.price ? fmt(+p.dataset.price) : '';
      return echo();
    }
    const bag = e.target.closest('[data-bagpick], .bag-row');
    if (bag) {
      const b = bag.dataset.bagpick ? bag : $('[data-bagpick]', bag);
      $('#dName').value = b.dataset.bagpick;
      f.elements.qty.value = b.dataset.qty;
      if ([...f.elements.character.options].some((o) => o.value === b.dataset.char)) f.elements.character.value = b.dataset.char;
      $('#bagBox').open = false;
      return preview(b.dataset.bagpick);
    }
    if (e.target.id === 'dAskAi') {
      e.target.disabled = true;
      $('#dAi').innerHTML = '<p class="muted small">Asking…</p>';
      try {
        const r = await api('/api/ai/advice', { body: { id: l.id } });
        $('#dAi').innerHTML = `<div class="notice info" style="white-space:pre-wrap">${esc(r.advice)}</div>`;
      } finally {
        e.target.disabled = false;
      }
    }
  });
  f.oninput = (e) => {
    if (e.target.id === 'dPrice') echo();
    if (e.target.id === 'dWtt') $('#dWttFor').disabled = !e.target.checked;
  };
}

function soldDialog(l) {
  const asking = l.unit;
  openDialog(
    `<h2>${icon('check', 'big')} Sold: ${esc(l.name)}</h2>
    <div class="dlg-sub">Record the sale. It moves to Sales History.${l.qty > 1 ? ' Selling fewer than all keeps the rest listed.' : ''}</div>
    <div class="dlg-grid">
      <label title="How many you sold">Quantity sold (of ${l.qty})<input name="qty" id="sQty" type="number" min="1" max="${l.qty}" value="${l.qty}"></label>
      <label title="Total coin you received for all of them. Examples: 1p 50g, 75s.">Total received <span class="dim" id="sEcho"></span><input name="total" id="sTotal" value="${asking ? esc(fmt(asking * l.qty)) : ''}" placeholder="e.g. 1p 50g" required></label>
      <label title="Who bought it (optional). Shows in your best-customer stats.">Buyer (optional)<input name="buyer" placeholder="e.g. Torlok"></label>
      <label title="When the sale happened">When<input name="soldAt" type="datetime-local" value="${localInput()}"></label>
    </div>
    ${asking ? `<p class="muted small">You were asking ${fmt(asking)} each.</p>` : ''}
    <div class="dlg-actions"><button class="btn ghost" value="cancel" formnovalidate>Cancel</button><button class="btn primary" value="ok">Save sale</button></div>`,
    async (fd) => {
      if (parseCoin(fd.get('total')) == null) throw new Error('Price examples: 1p 50g, 75s');
      await api(`/api/listings/${l.id}/sold`, { body: Object.fromEntries(fd) });
      toast(`Sale saved. Nice work!`);
      await load();
    },
  );
  const f = $('#dlgForm');
  const echo = () => {
    const c = parseCoin($('#sTotal').value);
    $('#sEcho').textContent = c == null ? '' : `= ${fmt(c)}`;
  };
  echo();
  f.oninput = (e) => {
    if (e.target.id === 'sQty' && asking) $('#sTotal').value = fmt(asking * Math.max(1, +e.target.value || 1));
    echo();
  };
}

// ---------- Item Link Lookup ----------
const LOOKUP_TIP = 'Click to check your item log and the official game wiki for item links';
async function itemLinkLookup(name, btn) {
  const label = btn?.innerHTML;
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Checking…';
  }
  try {
    const r = await api('/api/links/check', { body: { name } });
    if (r.found) {
      toast(`Link found in ${r.source}.`);
      await load();
      if ($('#dlg').open && $('#dPreview')) {
        $('#dPreview').querySelector('.dot')?.classList.replace('no', 'ok');
        const row = btn?.closest('div');
        if (row) row.innerHTML = '<span class="good">Game link ready.</span> It will be clickable in chat.';
      }
    } else pasteDialog(name, r.message);
  } finally {
    if (btn?.isConnected) {
      btn.disabled = false;
      btn.innerHTML = label;
    }
  }
}
document.addEventListener(
  'click',
  guard(async (e) => {
    const b = e.target.closest('[data-lookup]');
    if (b) await itemLinkLookup(b.dataset.lookup, b);
  }),
);
function pasteDialog(name, message) {
  openDialog(
    `<h2>${icon('link', 'big')} No link yet: ${esc(name)}</h2>
    <p class="small">${esc(message || '')}</p>
    <p class="muted small">If you have the link (from a friend, for example), paste it below. Otherwise the item shows as plain text until you loot or trade one, which adds its link by itself.</p>
    <textarea name="paste" rows="3" placeholder='<a href="item|…">[${esc(name)}]</a>' title="Paste text that contains the item's game link"></textarea>
    <div class="dlg-actions"><button class="btn ghost" value="cancel" formnovalidate>Close</button><button class="btn primary" value="paste">Save pasted link</button></div>`,
    async (fd) => {
      const r = await api('/api/links/paste', { body: { text: fd.get('paste') } });
      if (!r.found.length) throw new Error('No game link found in what you pasted.');
      toast(`Saved ${plural(r.found.length, 'link')}.`);
      await load();
    },
  );
}

// ---------- detected sales ----------
function pendingHtml(p) {
  const items = p.items.map((it) => `${esc(it.name)}${it.qty > 1 ? ` ×${it.qty}` : ''}${it.listingId ? ' <span class="tag" title="This item is on your sell list. Recording the sale takes it off.">on your list</span>' : ''}`).join(', ');
  return `<div class="pending" data-key="${esc(p.key)}">${icon('coins', 'big')}
    <div class="grow"><b>Sale spotted!</b> ${esc(p.character)} gave ${items} to <b>${esc(p.partner)}</b> for <b>${fmt(p.coin)}</b> <span class="muted small">(${dt(p.at)})</span></div>
    <div class="acts"><button class="btn small primary" data-pact="confirm" title="Save this as a sale in your history. Listed items come off your sell list.">Record sale</button><button class="btn small ghost" data-pact="ignore" title="It wasn't a sale (a gift, a refund, or a mistake). Hide it.">Not a sale</button></div></div>`;
}
function renderPendingBanner() {
  $('#pendingBanner').innerHTML = state.pending.slice(0, 3).map(pendingHtml).join('') + (state.pending.length > 3 ? `<p class="small"><a href="#" data-goto="log">${state.pending.length - 3} more on the Game Log tab</a></p>` : '');
}
document.addEventListener(
  'click',
  guard(async (e) => {
    const b = e.target.closest('[data-pact]');
    if (!b) return;
    const key = b.closest('[data-key]').dataset.key;
    await api(`/api/pending/${encodeURIComponent(key)}/${b.dataset.pact}`, { body: {} });
    toast(b.dataset.pact === 'confirm' ? 'Sale recorded.' : 'Hidden.');
    await load();
  }),
);

// ---------- message builder ----------
const B = () => ui().builder;
function renderBuilderControls() {
  const kind = active();
  const b = B();
  $('#builderKind').textContent = kind;
  $('#builderKind').classList.toggle('wtb', kind === 'WTB');
  const rows = listOf(kind);
  const on = rows.filter((l) => l.include).length;
  $('#builderSub').innerHTML = rows.length ? `Building ${kind === 'WTS' ? 'sell' : 'buy'} messages from ${plural(on, 'ticked item')} on your ${kind} list.` : `Add items to your ${kind} list to build messages.`;
  $$('#modeSeg button').forEach((x) => x.classList.toggle('on', x.dataset.mode === b.mode));
  const eg = kind === 'WTB' ? { all: 'WTB [A] [B] [C]', each: 'WTB [A] paying 2g' } : { all: 'WTS [A] [B] [C]', each: 'WTS [A] 2g OBO' };
  $('#modeSeg [data-mode=all] span').textContent = eg.all;
  $('#modeSeg [data-mode=each] span').textContent = eg.each;
  for (const x of $$('#modeSeg button')) x.removeAttribute('title');
  $('#modeSeg [data-mode=all]').dataset.tip = esc(`Every ticked item in one message, e.g. "${kind} [Sword] [Shield] [Ring]". Long lists split into extra messages automatically.`);
  $('#modeSeg [data-mode=each]').dataset.tip = esc(`One message per item with its price, e.g. "${eg.each.replace('[A]', '[Sword]')}". Best when prices matter.`);
  $('#optPrices').checked = !!b.prices;
  $('#optQty').checked = !!b.qty;
  $('#optPst').checked = !!b.pst;
  $('#optMacro').checked = !!b.macro;
  $('#optHideEach').checked = !!b.hideEach;
  $$('.opt-all').forEach((x) => x.classList.toggle('hidden', b.mode === 'each'));
  $('#pasteHow').textContent = b.macro ? '(paste each block into a new macro)' : '(in game: press Enter, then Ctrl+V)';
}
$('#modeSeg').addEventListener(
  'click',
  guard(async (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    await saveUi({ builder: { mode: b.dataset.mode } });
    renderBuilderControls();
    buildMsgs();
  }),
);
for (const [id, key] of [['optPrices', 'prices'], ['optQty', 'qty'], ['optPst', 'pst'], ['optMacro', 'macro'], ['optHideEach', 'hideEach']])
  $('#' + id).addEventListener(
    'change',
    guard(async (e) => {
      await saveUi({ builder: { [key]: e.target.checked } });
      renderBuilderControls();
      buildMsgs();
    }),
  );

let buildSeq = 0;
async function buildMsgs() {
  if (!state) return;
  const kind = active();
  const b = B();
  const seq = ++buildSeq;
  const rows = listOf(kind).filter((l) => l.include);
  if (!rows.length) {
    lastMsg = null;
    $('#msgOut').innerHTML = `<div class="empty" style="padding:8px"><p>${listOf(kind).length ? 'Tick at least one item to build messages.' : `Your messages appear here once your ${kind} list has items.`}</p></div>`;
    $('#msgWarnings').innerHTML = '';
    $('#btnCopyAll').disabled = true;
    return;
  }
  const r = await api('/api/messages', { body: { kind, mode: b.mode, includePrices: b.prices, includeQty: b.qty, pst: b.pst, hideEach: b.hideEach } });
  if (seq !== buildSeq) return;
  lastMsg = r;
  $('#btnCopyAll').disabled = false;
  renderMsgs($('#msgOut'), r, b.macro);
  $('#msgWarnings').innerHTML = r.warnings.map((w) => `<div class="notice warn">⚠ ${esc(w)}</div>`).join('');
  highlightNext();
}

const LINK_RE = /<a\s+href\s*=\s*["']item\|[0-9a-fA-F]{24}["']\s*>\s*\[([^\]]+)\]\s*<\/a>/g;
/** Show a chat line the way it will look in game: links as gold [Item Name]. */
function chatHtml(line) {
  let out = '';
  let last = 0;
  const text = line.full;
  for (const m of text.matchAll(LINK_RE)) {
    out += esc(text.slice(last, m.index));
    out += `<span class="lnk" title="Pastes as a clickable game link">[${esc(m[1])}]</span>`;
    last = m.index + m[0].length;
  }
  out += esc(text.slice(last));
  for (const name of line.missingLinks || []) out = out.replace(esc(name), `<span class="lnk missing" title="No game link yet, so this shows as plain text. Use Item Link Lookup on the item.">${esc(name)}</span>`);
  return out.replace(/^\/auction/, '<span class="cmd" title="Sends the message to the auction channel">/auction</span>');
}
function renderMsgs(el, r, asMacro) {
  const max = state.settings.maxMessageLength;
  if (asMacro) {
    el.innerHTML = r.macros
      .map(
        (m, i) => `<div class="macro-title">Macro block ${i + 1} of ${r.macros.length} · ${plural(m.length, 'line')}</div>
      <div class="msg" data-batch="${i}"><pre>${esc(m.join('\n'))}</pre><button class="btn small" data-copy="${esc(m.join('\n'))}" title="Copy this block, then paste it into a new in-game macro.">${icon('copy')} Copy</button></div>`,
      )
      .join('');
  } else {
    el.innerHTML = r.lines
      .map((l, i) => {
        const pct = Math.min(100, Math.round((100 * l.length) / max));
        return `<div class="msg" data-batch="${i}"><div class="chat">${chatHtml(l)}</div>
        <button class="btn small ${i === 0 ? 'primary' : ''}" data-copy="${esc(l.full)}" title="Copy this message. In game, press Enter, then Ctrl+V and Enter.">${icon('copy')} Copy</button>
        <div class="len ${l.tooLong ? 'over' : ''}" title="Message length: ${l.length} of the ${max}-character limit."><span class="bar"><i style="width:${pct}%"></i></span>${l.length}/${max}${l.tooLong ? ' · too long' : ''}</div></div>`;
      })
      .join('');
  }
}
document.addEventListener(
  'click',
  guard(async (e) => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    await copy(b.dataset.copy);
    const m = b.closest('.msg');
    if (m) {
      m.classList.add('copied');
      setTimeout(() => m.classList.remove('copied'), 1500);
    }
  }),
);
$('#btnCopyAll').addEventListener(
  'click',
  guard(async () => lastMsg && copy(lastMsg.lines.map((l) => l.full).join('\n'), `Copied ${plural(lastMsg.lines.length, 'message')}.`)),
);

// ---------- repost reminder ----------
let repostTimer = null;
let repostNextAt = 0;
let batchIdx = 0;
function setupRepost() {
  const r = state.settings.repost || {};
  $('#repostOn').checked = !!r.enabled;
  $('#repostMin').value = r.minutes || 10;
  clearInterval(repostTimer);
  repostTimer = null;
  if (!r.enabled) {
    $('#repostStatus').textContent = '';
    $$('#msgOut .msg.next').forEach((x) => x.classList.remove('next'));
    return;
  }
  if (!repostNextAt) repostNextAt = Date.now() + r.minutes * 60000;
  const tick = () => {
    if (repostNextAt - Date.now() <= 0) {
      fireRepost();
      repostNextAt = Date.now() + (state.settings.repost.minutes || 10) * 60000;
    }
    const s = Math.max(0, Math.round((repostNextAt - Date.now()) / 1000));
    $('#repostStatus').textContent = `Next in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} · gold outline = post next`;
  };
  tick();
  repostTimer = setInterval(tick, 1000);
  highlightNext();
}
const batches = () => (!lastMsg ? 0 : B().macro ? lastMsg.macros.length : lastMsg.lines.length);
function highlightNext() {
  const on = !!state?.settings.repost?.enabled;
  $$('#msgOut .msg').forEach((x) => x.classList.toggle('next', on && +x.dataset.batch === batchIdx % Math.max(1, batches())));
}
function fireRepost() {
  const n = batches();
  if (!n) return;
  batchIdx = (batchIdx + 1) % n;
  highlightNext();
  try {
    const ctx = new AudioContext();
    [660, 880].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      g.gain.value = 0.07;
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + i * 0.18);
      o.stop(ctx.currentTime + i * 0.18 + 0.2);
    });
  } catch {}
  window.gsa.notify('Time to repost your auction', `Message ${batchIdx + 1} of ${n} is ready to copy.`);
}
async function saveRepost() {
  const enabled = $('#repostOn').checked;
  const minutes = Math.max(1, Math.min(120, +$('#repostMin').value || 10));
  repostNextAt = enabled ? Date.now() + minutes * 60000 : 0;
  state.settings = await api('/api/settings', { method: 'PUT', body: { repost: { enabled, minutes } } });
  setupRepost();
  if (enabled) toast(`Reminder set: every ${minutes} minutes.`);
}
$('#repostOn').addEventListener('change', guard(saveRepost));
$('#repostMin').addEventListener('change', guard(saveRepost));

// ---------- sales history ----------
let histView = 'lookup';
let histDays = '';
$('#histSeg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-view]');
  if (!b) return;
  histView = b.dataset.view;
  $$('#histSeg button').forEach((x) => x.classList.toggle('on', x === b));
  $('#view-lookup').classList.toggle('hidden', histView !== 'lookup');
  $('#view-report').classList.toggle('hidden', histView !== 'report');
  loadHistory();
});
$('#histRange').addEventListener('click', (e) => {
  const b = e.target.closest('[data-days]');
  if (!b) return;
  histDays = b.dataset.days;
  $$('#histRange button').forEach((x) => x.classList.toggle('on', x === b));
  $('#histFrom').value = histDays ? new Date(Date.now() - histDays * 864e5).toISOString().slice(0, 10) : '';
  $('#histTo').value = '';
  loadHistory();
});
let histTimer;
['#histQ', '#histFrom', '#histTo', '#histChar'].forEach((s) =>
  $(s).addEventListener('input', () => {
    clearTimeout(histTimer);
    histTimer = setTimeout(loadHistory, 200);
  }),
);

async function loadHistory() {
  const rep = await api('/api/report');
  renderHeroTiles(rep);
  if (histView === 'report') return renderReport(rep);
  const p = new URLSearchParams({ q: $('#histQ').value, from: $('#histFrom').value, to: $('#histTo').value, character: $('#histChar').value });
  const r = await api('/api/sales?' + p);
  const keep = $('#histChar').value;
  $('#histChar').innerHTML = '<option value="">All characters</option>' + r.characters.map((c) => `<option ${c === keep ? 'selected' : ''}>${esc(c)}</option>`).join('');
  $('#histSummary').innerHTML = r.rows.length ? `Showing <b>${plural(r.rows.length, 'sale')}</b> worth <b>${fmt(r.total)}</b>.` : '';
  $('#histEmpty').classList.toggle('hidden', !!r.rows.length);
  $('#histItems').innerHTML = r.items.length
    ? `<thead><tr><th>Item</th><th class="num" title="How many separate sales">Sales</th><th class="num" title="Total quantity sold">Qty</th><th class="num" title="Average price for one">Avg each</th><th class="num" title="Lowest price for one">Low</th><th class="num" title="Highest price for one">High</th><th class="num" title="Total coin from this item">Total</th><th title="When you last sold one">Last sold</th></tr></thead><tbody>${r.items
        .map((g) => `<tr><td class="item-name linked">${esc(g.name)}</td><td class="num">${g.count}</td><td class="num">${g.qty}</td><td class="num"><b>${fmt(g.avgUnit)}</b></td><td class="num">${fmt(g.min)}</td><td class="num">${fmt(g.max)}</td><td class="num">${fmt(g.total)}</td><td class="small muted">${ago(g.last)}</td></tr>`)
        .join('')}</tbody>`
    : '';
  $('#histRows').innerHTML = r.rows.length
    ? `<thead><tr><th>When</th><th>Item</th><th class="num">Qty</th><th class="num">Each</th><th class="num">Total</th><th class="num" title="Price you got compared with your asking price">vs asking</th><th>Buyer</th><th>Character</th><th title="How the sale was recorded">From</th><th></th></tr></thead><tbody>${r.rows
        .map((s) => {
          const vs = s.asking ? Math.round((100 * s.unit) / s.asking) : null;
          return `<tr data-id="${s.id}"><td class="small">${dt(s.soldAt)}</td><td class="item-name linked">${esc(s.name)}</td><td class="num">${s.qty}</td><td class="num">${fmt(s.unit)}</td><td class="num"><b>${fmt(s.total)}</b></td>
          <td class="num small ${vs == null ? '' : vs >= 100 ? 'vs-good' : 'vs-bad'}" title="${vs == null ? 'No asking price recorded' : vs >= 100 ? 'At or above your asking price' : 'Below your asking price'}">${vs == null ? '—' : vs + '%'}</td><td>${esc(s.buyer)}</td><td class="small">${esc(s.character)}</td><td class="small muted">${esc(s.source)}</td>
          <td><div class="acts"><button class="btn small ghost" data-hact="edit" title="Fix the quantity, price, buyer or date.">${icon('edit')} Edit</button><button class="btn small ghost" data-hact="relist" title="Undo the sale: put the item back on your sell list.">Relist</button><button class="btn small ghost danger icon" data-hact="del" title="Delete this sale record.">${icon('trash')}</button></div></td></tr>`;
        })
        .join('')}</tbody>`
    : '';
  loadHistory.rows = r.rows;
}
$('#histRows').addEventListener(
  'click',
  guard(async (e) => {
    const b = e.target.closest('[data-hact]');
    if (!b) return;
    const id = b.closest('tr').dataset.id;
    const s = loadHistory.rows.find((x) => x.id === id);
    if (b.dataset.hact === 'del') {
      if (!(await confirmDlg('Delete this sale?', `${esc(s.name)} for ${fmt(s.total)}. This can't be undone.`, 'Delete'))) return;
      await api('/api/sales/' + id, { method: 'DELETE' });
    } else if (b.dataset.hact === 'relist') {
      await api(`/api/sales/${id}/relist`, { body: {} });
      toast(`${s.name} is back on your sell list.`);
      await load();
    } else {
      return openDialog(
        `<h2>${icon('edit', 'big')} Edit sale: ${esc(s.name)}</h2><div class="dlg-grid">
        <label>Quantity<input name="qty" type="number" min="1" value="${s.qty}"></label>
        <label title="Examples: 1p 50g, 75s">Total price<input name="total" value="${esc(fmt(s.total))}"></label>
        <label>Buyer<input name="buyer" value="${esc(s.buyer)}"></label>
        <label>When<input name="soldAt" type="datetime-local" value="${localInput(Date.parse(s.soldAt))}"></label></div>
        <div class="dlg-actions"><button class="btn ghost" value="cancel" formnovalidate>Cancel</button><button class="btn primary" value="ok">Save</button></div>`,
        async (fd) => {
          await api('/api/sales/' + id, { method: 'PUT', body: Object.fromEntries(fd) });
          await loadHistory();
        },
      );
    }
    await loadHistory();
  }),
);

function renderHeroTiles(r) {
  const pct = r.rank.next ? Math.min(100, Math.round((100 * (r.total - r.rank.at)) / (r.rank.next.at - r.rank.at))) : 100;
  $('#heroTiles').innerHTML = `
    <div class="tile" title="Every sale you've recorded, added up.">${icon('coins')}<div class="v">${fmt(r.total) || '0c'}</div><div class="l">All-time income · ${plural(r.count, 'sale')}</div></div>
    <div class="tile" title="Income from the last 30 days.">${icon('chart')}<div class="v">${fmt(r.last30.total) || '0c'}</div><div class="l">Last 30 days · ${plural(r.last30.count, 'sale')}</div></div>
    <div class="tile" title="Income from the last 7 days.">${icon('book')}<div class="v">${fmt(r.last7.total) || '0c'}</div><div class="l">Last 7 days · ${plural(r.last7.count, 'sale')}</div></div>
    <div class="tile rank" title="Your merchant title grows with your all-time income.${r.rank.next ? ` Reach ${fmt(r.rank.next.at)} to become a ${r.rank.next.name}.` : ' You reached the top title!'}">${icon('crown')}<div class="v">${esc(r.rank.name)}</div>
      <div class="l">${r.rank.next ? `${fmt(r.rank.next.at - r.total)} to ${esc(r.rank.next.name)}` : 'Highest merchant title'}</div><div class="progress"><i style="width:${pct}%"></i></div></div>`;
}

// ---------- charts (SVG, single gold series unless identity is encoded) ----------
const SERIES = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)', 'var(--series-6)'];
const GOLD = 'var(--series-4)';
function niceMax(v) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
/** Vertical bars anchored to a baseline, 4px rounded tops, 3 recessive grid lines. */
function barChart(data, { h = 190, fmtV = fmtShort, labelEvery = 1, W = 600 } = {}) {
  const padL = 44;
  const padB = 24;
  const padT = 12;
  const max = niceMax(Math.max(...data.map((d) => d.value)));
  const cw = (W - padL - 6) / data.length;
  const bw = Math.max(6, Math.min(44, cw - 6));
  const y = (v) => padT + (h - padT - padB) * (1 - v / max);
  let s = `<svg class="chart" viewBox="0 0 ${W} ${h}" role="img">`;
  for (let i = 0; i <= 4; i++) {
    const v = (max * i) / 4;
    s += `<line class="grid-line" x1="${padL}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text x="${padL - 6}" y="${y(v) + 4}" text-anchor="end">${fmtV(v)}</text>`;
  }
  data.forEach((d, i) => {
    const x = padL + i * cw + (cw - bw) / 2;
    const top = y(d.value);
    const bh = h - padB - top;
    if (d.value > 0) {
      const r = Math.min(4, bh);
      s += `<path class="mark" fill="${d.color || GOLD}" d="M${x} ${h - padB} V${top + r} Q${x} ${top} ${x + r} ${top} H${x + bw - r} Q${x + bw} ${top} ${x + bw} ${top + r} V${h - padB} Z"/>`;
    }
    s += `<rect class="hit" x="${padL + i * cw}" y="${padT}" width="${cw}" height="${h - padT - padB}" data-tip="${esc(d.tip)}"/>`;
    if (i % labelEvery === 0) s += `<text x="${x + bw / 2}" y="${h - 7}" text-anchor="middle">${esc(d.label)}</text>`;
  });
  s += `<line class="axis" x1="${padL}" x2="${W}" y1="${h - padB}" y2="${h - padB}"/></svg>`;
  return s;
}
/** Ranked horizontal bars with direct value labels. */
function hBarChart(data, W = 600) {
  const row = 26;
  const padL = 190;
  const padR = 90;
  const h = data.length * row + 6;
  const max = Math.max(...data.map((d) => d.value), 1);
  let s = `<svg class="chart" viewBox="0 0 ${W} ${h}" role="img">`;
  data.forEach((d, i) => {
    const y = 3 + i * row;
    const w = Math.max(3, ((W - padL - padR) * d.value) / max);
    const name = d.label.length > 26 ? d.label.slice(0, 25) + '…' : d.label;
    s += `<text x="${padL - 8}" y="${y + 16}" text-anchor="end" style="fill:var(--text)">${esc(name)}</text>`;
    s += `<path class="mark" fill="${GOLD}" d="M${padL} ${y + 4} H${padL + w - 4} Q${padL + w} ${y + 4} ${padL + w} ${y + 8} V${y + row - 8} Q${padL + w} ${y + row - 4} ${padL + w - 4} ${y + row - 4} H${padL} Z"/>`;
    s += `<text class="val" x="${padL + w + 6}" y="${y + 16}">${esc(d.valueLabel)}</text>`;
    s += `<rect class="hit" x="0" y="${y}" width="${W}" height="${row}" data-tip="${esc(d.tip)}"/>`;
  });
  return s + '</svg>';
}
/** Donut for part-to-whole (6 slices max; the rest fold into "Other"). 2px surface gaps between slices. */
function donut(data, centerTop, centerBottom) {
  let items = data.filter((d) => d.value > 0);
  if (items.length > 6) {
    const rest = items.slice(5).reduce((a, d) => a + d.value, 0);
    items = [...items.slice(0, 5), { label: 'Other', value: rest }];
  }
  const total = items.reduce((a, d) => a + d.value, 0) || 1;
  const R = 80;
  const r = 52;
  const cx = 100;
  const cy = 100;
  let a0 = -Math.PI / 2;
  let s = `<svg class="chart" viewBox="0 0 200 200" style="max-width:220px" role="img">`;
  items.forEach((d, i) => {
    const frac = d.value / total;
    const a1 = a0 + frac * Math.PI * 2;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const p = (rad, ang) => `${cx + rad * Math.cos(ang)} ${cy + rad * Math.sin(ang)}`;
    const path = frac >= 0.9999 ? `M${p(R, 0)} A${R} ${R} 0 1 1 ${p(R, Math.PI)} A${R} ${R} 0 1 1 ${p(R, 0)} M${p(r, 0)} A${r} ${r} 0 1 0 ${p(r, Math.PI)} A${r} ${r} 0 1 0 ${p(r, 0)}Z` : `M${p(R, a0)} A${R} ${R} 0 ${large} 1 ${p(R, a1)} L${p(r, a1)} A${r} ${r} 0 ${large} 0 ${p(r, a0)} Z`;
    s += `<path class="mark" fill="${SERIES[i]}" stroke="var(--panel)" stroke-width="2" fill-rule="evenodd" d="${path}" data-tip="<b>${esc(d.label)}</b>: ${esc(fmt(d.value))} (${Math.round(frac * 100)}%)"/>`;
    a0 = a1;
  });
  s += `<text x="100" y="96" text-anchor="middle" style="fill:var(--gold-2);font:700 16px var(--display)">${esc(centerTop)}</text><text x="100" y="116" text-anchor="middle">${esc(centerBottom)}</text></svg>`;
  const legend = `<div class="legend">${items.map((d, i) => `<span><i style="background:${SERIES[i]}"></i>${esc(d.label)} · ${fmt(d.value)} (${Math.round((100 * d.value) / total)}%)</span>`).join('')}</div>`;
  return `<div class="row gap wrap" style="align-items:center">${s}<div class="grow">${legend}</div></div>`;
}

function renderReport(r) {
  const el = $('#view-report');
  if (!r.count) {
    el.innerHTML = `<section class="card"><div class="card-body empty"><img src="art/chest.svg" alt=""><p>No sales yet, so no report. Record sales with <b>Sold</b>, or import past trades on the Game Log tab, and your charts appear here.</p></div></section>`;
    return;
  }
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const bestDay = r.weekday.reduce((b, d, i) => (d.total > r.weekday[b].total ? i : b), 0);
  const busyHour = r.hours.reduce((b, v, i) => (v > r.hours[b] ? i : b), 0);
  const hr = (h) => new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' });
  const maxH = Math.max(...r.hours, 1);
  const medal = (i) => `<span class="medal ${['m1', 'm2', 'm3'][i] || 'mx'}">${i + 1}</span>`;
  const slots = [];
  const slot = (fn) => (slots.push(fn), `<div class="chart-slot" data-slot="${slots.length - 1}"></div>`);
  const wk = (w) => new Date(w.week + 'T00:00').toLocaleDateString([], { month: 'short', day: 'numeric' });
  const share = r.topItems.slice(0, 5).map((g) => ({ label: g.key, value: g.total }));
  const rest = r.total - share.reduce((a, d) => a + d.value, 0);
  if (rest > 0) share.push({ label: 'Everything else', value: rest });
  el.innerHTML = `
  <div class="report-grid">
    <section class="card"><header class="card-head">${icon('chart', 'big')}<div class="grow"><h2>Income per week</h2><div class="sub">The last 12 weeks. Hover a bar for details.</div></div></header>
      <div class="card-body">${slot((W) => barChart(r.weeks.map((w) => ({ label: wk(w), value: w.total, tip: `<b>Week of ${wk(w)}</b><br>${fmt(w.total) || '0c'} from ${plural(w.count, 'sale')}` })), { labelEvery: W < 520 ? 3 : 2, W }))}</div></section>
    <section class="card"><header class="card-head">${icon('coins', 'big')}<div class="grow"><h2>Where your coin came from</h2><div class="sub">Your five biggest earners as a share of all income.</div></div></header>
      <div class="card-body">${donut(share, fmtShort(r.total), 'all time')}</div></section>
    <section class="card"><header class="card-head">${icon('crown', 'big')}<div class="grow"><h2>Top earners</h2><div class="sub">Items that brought in the most coin.</div></div></header>
      <div class="card-body">${slot((W) => hBarChart(r.topItems.slice(0, 8).map((g) => ({ label: g.key, value: g.total, valueLabel: fmt(g.total), tip: `<b>${esc(g.key)}</b><br>${g.qty} sold, avg ${fmt(g.avgUnit)} each` })), W))}</div></section>
    <section class="card"><header class="card-head">${icon('book', 'big')}<div class="grow"><h2>Best days to sell</h2><div class="sub">Total income by day of the week. Your best: <b>${DAYS[bestDay]}</b>.</div></div></header>
      <div class="card-body">${slot((W) => barChart(r.weekday.map((d, i) => ({ label: DAYS[i], value: d.total, tip: `<b>${DAYS[i]}</b><br>${fmt(d.total) || '0c'} from ${plural(d.count, 'sale')}` })), { h: 160, W }))}
        <h3>When your sales happen</h3>
        <div class="heat">${r.hours.map((v, i) => `<div data-tip="<b>${hr(i)}</b>: ${plural(v, 'sale')}" style="background:color-mix(in srgb, var(--series-4) ${v ? 18 + Math.round((82 * v) / maxH) : 0}%, #1a1610)"></div>`).join('')}</div>
        <div class="heat-labels">${[0, 6, 12, 18].map((i) => `<span>${hr(i)}</span>`).join('')}</div>
        <p class="small muted">Busiest hour: <b class="warnc">${hr(busyHour)}</b>. Darker gold means more sales.</p></div></section>
    ${
      r.byCharacter.length > 1
        ? `<section class="card"><header class="card-head">${icon('crown', 'big')}<div class="grow"><h2>Income by character</h2><div class="sub">Who's pulling their weight?</div></div></header>
      <div class="card-body">${donut(r.byCharacter.map((g) => ({ label: g.key, value: g.total })), fmtShort(r.total), 'all time')}</div></section>`
        : ''
    }
  </div>
  <section class="card" style="margin-top:16px"><header class="card-head">${icon('crown', 'big')}<div class="grow"><h2>Merchant's ledger: fun facts</h2></div></header>
    <div class="card-body facts">
      ${fact('Biggest single sale', r.biggest ? fmt(r.biggest.total) : '—', r.biggest ? `${esc(r.biggest.name)}${r.biggest.qty > 1 ? ' ×' + r.biggest.qty : ''}${r.biggest.buyer ? ' to ' + esc(r.biggest.buyer) : ''}, ${new Date(r.biggest.soldAt).toLocaleDateString()}` : '', 'Your largest payday from one trade.')}
      ${fact('Sales streak', `${r.streak.current} day${r.streak.current === 1 ? '' : 's'}`, `Best ever: ${r.streak.best} days in a row`, 'Days in a row with at least one sale.')}
      ${fact('Price vs asking', r.vsAsking == null ? '—' : r.vsAsking + '%', r.vsAsking == null ? 'Set prices to track this' : r.vsAsking >= 100 ? 'You hold your prices. Nice!' : 'Buyers talk you down a little', 'On average, what you got compared with your asking price.')}
      ${fact('Average time to sell', r.avgDaysToSell == null ? '—' : r.avgDaysToSell < 1 ? 'Under a day' : `${r.avgDaysToSell} days`, r.avgDaysToSell == null ? 'Tracked for items sold from your list' : 'From listing to sold', 'How long items sit on your list before they sell.')}
      ${fact('Different items sold', r.uniqueItems, `Across ${plural(r.count, 'sale')}`, 'How varied your stock is.')}
      ${fact('Customers', r.uniqueBuyers, `${r.repeatBuyers} came back for more`, 'Different buyers, and how many bought more than once.')}
      ${fact('Value still listed', fmt(r.listedValue) || '0c', `${plural(r.activeListings, 'item')} on your sell list`, 'What your current sell list is worth at your asking prices.')}
      ${fact('Best day', DAYS[bestDay], `${fmt(r.weekday[bestDay].total)} all time`, 'The weekday that earned you the most.')}
    </div></section>
  <section class="card"><header class="card-head">${icon('coins', 'big')}<div class="grow"><h2>Best customers</h2><div class="sub">The players who spent the most with you.</div></div></header>
    <div class="card-body"><table class="grid"><thead><tr><th>Buyer</th><th class="num">Purchases</th><th class="num">Spent</th></tr></thead><tbody>${
      r.topBuyers.length ? r.topBuyers.map((g, i) => `<tr><td>${medal(i)}${esc(g.key)}</td><td class="num">${g.count}</td><td class="num"><b>${fmt(g.total)}</b></td></tr>`).join('') : '<tr><td class="muted" colspan="3">No buyer names recorded yet.</td></tr>'
    }</tbody></table></div></section>`;
  fillSlots(slots);
}
function fillSlots(slots) {
  for (const el of $$('.chart-slot')) el.innerHTML = slots[+el.dataset.slot](Math.max(300, Math.floor(el.clientWidth)));
}
const fact = (k, v, s, tip) => `<div class="fact" title="${esc(tip)}"><div class="k">${esc(k)}</div><div class="v">${typeof v === 'number' ? v : esc(v)}</div><div class="s">${s}</div></div>`;

// ---------- game log tab ----------
async function renderLog() {
  const L = state.log;
  $('#logStatus').innerHTML = `
    <span class="k">Status</span><span>${L.ok ? '<span class="good">● Watching</span>' : `<span class="bad">● ${esc(L.error || 'Not found')}</span>`}</span>
    <span class="k">Folder</span><span class="small">${esc(L.root || '')}</span>
    <span class="k">Server</span><span>${esc(L.server || '')}</span>
    <span class="k">Characters</span><span>${esc((L.characters || []).join(', ') || '—')}</span>
    <span class="k">Log files</span><span>${L.files || 0}${L.lastScan ? ` · checked ${ago(L.lastScan)}` : ''}</span>`;
  $('#pendingList').innerHTML = state.pending.length ? state.pending.map(pendingHtml).join('') : '<p class="muted small">No sales waiting. When you hand items to a player for coin, the sale shows up here within a few seconds.</p>';
  $('#historyImport').innerHTML = L.historicalTrades
    ? `<div class="notice info row gap wrap">Found ${plural(L.historicalTrades, 'older sale')} from before you started using the tool. <button class="btn small" id="btnImportHist" title="Add these past trades to your sales history so your report includes them.">Import into sales history</button></div>`
    : '';
  $('#btnImportHist')?.addEventListener(
    'click',
    guard(async () => {
      const r = await api('/api/trades/import-history', { body: {} });
      toast(`Imported ${plural(r.imported, 'sale')}.`);
      await load();
    }),
  );
  const ls = state.linkStats;
  const SRCN = { seed: 'shipped with the tool', lookup: 'looked up', ledger: 'your logs', 'mnm-db': 'mnm-db', paste: 'pasted', manual: 'added by hand' };
  $('#linkStats').innerHTML = `<span class="k">Links saved</span><span><b>${ls.total.toLocaleString()}</b></span>
    <span class="k">Where from</span><span class="small">${Object.entries(ls.bySource).map(([k, v]) => `${v.toLocaleString()} ${esc(SRCN[k] || k)}`).join(' · ')}</span>
    <span class="k">Item names</span><span class="small">${ls.knownNames.toLocaleString()} known for search</span>`;
  $('#lootHoursLbl').textContent = `(last ${state.settings.lootHours} hours)`;
  const [loot, trades] = await Promise.all([api('/api/loot'), api('/api/trades')]);
  $('#lootTable').innerHTML = loot.length
    ? `<thead><tr><th>Item</th><th class="num">Qty</th><th>Character</th><th>When</th><th class="num">Market</th><th></th></tr></thead><tbody>${loot
        .slice(0, 150)
        .map(
          (l) => `<tr><td><span class="dot ${l.hasLink ? 'ok' : 'no'}"></span> <span class="item-name ${l.hasLink ? 'linked' : ''}">${esc(l.name)}</span>${l.kind === 'harvest' ? ' <span class="tag" title="Gathered, not looted">harvest</span>' : ''}</td><td class="num">${l.qty}</td><td class="small">${esc(l.character)}</td><td class="small">${ago(l.last)}</td>
        <td class="num small">${l.median ? fmt(l.median) : '—'}</td><td>${l.listed ? '<span class="muted small">on your list</span>' : `<button class="btn small" title="Put this on your sell list" data-loot="${esc(l.name)}" data-qty="${l.qty}" data-char="${esc(l.character)}">${icon('plus')} Sell</button>`}</td></tr>`,
        )
        .join('')}</tbody>`
    : '<tbody><tr><td class="muted">No loot in this window.</td></tr></tbody>';
  const side = (s) => [...s.items.map((i) => `${esc(i.name)}${i.qty > 1 ? ' ×' + i.qty : ''}`), s.coin ? fmt(s.coin) : ''].filter(Boolean).join(', ') || '—';
  const KIND = { sale: 'Sale', purchase: 'Purchase', swap: 'Swap', gave: 'Gave', received: 'Received', other: 'Other' };
  $('#tradeTable').innerHTML = trades.length
    ? `<thead><tr><th>When</th><th>Character</th><th>With</th><th>Type</th><th>You gave</th><th>You got</th><th>Status</th></tr></thead><tbody>${trades
        .slice(0, 60)
        .map((t) => `<tr><td class="small">${dt(t.at)}</td><td class="small">${esc(t.character)}</td><td>${esc(t.partner)}</td><td class="small">${esc(KIND[t.kind] || t.kind)}</td><td class="small">${side(t.gave)}</td><td class="small">${side(t.got)}</td><td class="small muted">${esc(t.status)}</td></tr>`)
        .join('')}</tbody>`
    : '<tbody><tr><td class="muted">No trades found.</td></tr></tbody>';
}
$('#lootTable').addEventListener(
  'click',
  guard(async (e) => {
    const b = e.target.closest('[data-loot]');
    if (!b) return;
    await api('/api/listings', { body: { name: b.dataset.loot, qty: b.dataset.qty, character: b.dataset.char } });
    toast(`${b.dataset.loot} added to your sell list.`);
    await load();
  }),
);
$('#btnRescan').addEventListener(
  'click',
  guard(async () => {
    await api('/api/rescan', { body: {} });
    await load();
    toast('Logs read again.');
  }),
);
$('#btnPasteLinks').addEventListener(
  'click',
  guard(async () => {
    const r = await api('/api/links/paste', { body: { text: $('#pasteLinks').value } });
    let msg = r.found.length ? `Saved ${plural(r.found.length, 'link')}: ${r.found.map((f) => f.name).join(', ')}` : 'No game links found in that text.';
    if (r.template && r.template !== r.current && (await confirmDlg('Use this link format?', `The pasted link is written differently from your setting:<br><code>${esc(r.template)}</code><br>Use it for all messages?`, 'Use it'))) {
      await api('/api/settings', { method: 'PUT', body: { linkTemplate: r.template } });
      msg += ' Link format updated.';
    }
    $('#pasteResult').textContent = msg;
    $('#pasteLinks').value = '';
    await load();
  }),
);

// ---------- settings ----------
const SERVERS = ['Trem', 'Tilustra', 'Estaire', 'Vespyra', 'Kravvin', 'Nunavoth'];
const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);
const serverOptions = (cur) => [...new Set([...(state.log.servers || []).map(cap), ...SERVERS, cur])].map((x) => `<option ${x.toLowerCase() === String(cur).toLowerCase() ? 'selected' : ''}>${esc(x)}</option>`).join('');
// True while the settings form has edits that are not saved yet, so the 15-second refresh never overwrites them.
let settingsDirty = false;
function fillSettings() {
  if (settingsDirty) return;
  const s = state.settings;
  const f = $('#settingsForm');
  $('#setServer').innerHTML = serverOptions(s.server);
  for (const k of ['priceWindowDays', 'logRoot', 'maxMessageLength', 'macroMaxLines', 'lootHours', 'linkTemplate']) f.elements[k].value = s[k] ?? '';
  f.elements.logRoot.placeholder = s.defaultLogRoot;
  f.elements.listSeparator.value = s.listSeparator ?? ' ';
  f.elements.includeCommand.checked = s.includeCommand !== false;
  f.elements.autoConfirmSales.checked = !!s.autoConfirmSales;
  f.elements.wikiPartnerKey.value = '';
  f.elements.wikiPartnerKey.placeholder = s.hasPartnerKey ? '•••••• (saved)' : 'mnmp_… (optional)';
  const pm = state.priceMeta;
  $('#priceMeta').textContent = pm.lastError ? `Last update failed: ${pm.lastError}` : pm.dataGeneratedAt ? `mnm-db data from ${ago(pm.dataGeneratedAt)} · ${pm.itemsWithPrices.toLocaleString()} items priced` : '';
  $('#dataDirLine').textContent = `Saved in ${state.dataDir}`;
  renderChars();
}
function renderChars() {
  const s = state.settings;
  const found = state.log.allCharacters || state.log.characters || [];
  const ignored = new Set((s.ignoredCharacters || []).map((x) => x.toLowerCase()));
  const alts = (s.alts || []).filter((a) => !found.includes(a));
  $('#charList').innerHTML =
    found.map((c) => `<label class="char-chip" title="Found in your game logs. Untick to stop reading this character."><input type="checkbox" data-char="${esc(c)}" ${ignored.has(c.toLowerCase()) ? '' : 'checked'}> ${esc(c)}</label>`).join('') +
      alts.map((a) => `<span class="char-chip manual" title="Added by hand">${esc(a)} <button type="button" class="btn small ghost icon" data-rmalt="${esc(a)}" title="Remove this alt">${icon('trash')}</button></span>`).join('') || '<span class="muted">No characters found yet.</span>';
}
$('#charList').addEventListener(
  'change',
  guard(async (e) => {
    const c = e.target.dataset.char;
    if (!c) return;
    const set = new Set(state.settings.ignoredCharacters || []);
    e.target.checked ? set.delete(c) : set.add(c);
    await api('/api/settings', { method: 'PUT', body: { ignoredCharacters: [...set] } });
    await load();
    toast(e.target.checked ? `Reading ${c} again.` : `No longer reading ${c}.`);
  }),
);
$('#charList').addEventListener(
  'click',
  guard(async (e) => {
    const b = e.target.closest('[data-rmalt]');
    if (!b) return;
    await api('/api/settings', { method: 'PUT', body: { alts: (state.settings.alts || []).filter((a) => a !== b.dataset.rmalt) } });
    await load();
  }),
);
$('#btnAddAlt').addEventListener(
  'click',
  guard(async () => {
    const a = $('#altName').value.trim();
    if (!a) throw new Error('Type a character name first.');
    await api('/api/settings', { method: 'PUT', body: { alts: [...(state.settings.alts || []), a] } });
    $('#altName').value = '';
    await load();
    toast(`${a} added.`);
  }),
);
$('#btnBrowseLog').addEventListener(
  'click',
  guard(async () => {
    const p = await window.gsa.pickFolder($('#setLogRoot').value || state.settings.defaultLogRoot);
    if (p) {
      $('#setLogRoot').value = p;
      settingsDirty = true;
      $('#settingsForm').requestSubmit();
    }
  }),
);
// Save each setting as soon as it changes (text boxes: when you click out of them).
$('#settingsForm').addEventListener('input', (e) => {
  if (e.target.closest('#charList') || e.target.id === 'altName') return;
  settingsDirty = true;
});
$('#settingsForm').addEventListener('change', (e) => {
  if (e.target.closest('#charList') || e.target.id === 'altName') return;
  settingsDirty = true;
  $('#settingsForm').requestSubmit();
});
$('#settingsForm').addEventListener(
  'submit',
  guard(async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const body = {
      server: f.server.value,
      priceWindowDays: +f.priceWindowDays.value || 30,
      logRoot: f.logRoot.value.trim(),
      maxMessageLength: +f.maxMessageLength.value || 250,
      macroMaxLines: +f.macroMaxLines.value || 5,
      lootHours: +f.lootHours.value || 72,
      linkTemplate: f.linkTemplate.value.trim(),
      listSeparator: f.listSeparator.value,
      includeCommand: f.includeCommand.checked,
      autoConfirmSales: f.autoConfirmSales.checked,
    };
    if (f.wikiPartnerKey.value.trim()) body.wikiPartnerKey = f.wikiPartnerKey.value.trim();
    await api('/api/settings', { method: 'PUT', body });
    settingsDirty = false;
    $('#setSaved').textContent = '✓ Saved';
    setTimeout(() => ($('#setSaved').textContent = ''), 2500);
    await load();
  }),
);
$('#btnRefreshPrices').addEventListener(
  'click',
  guard(async (e) => {
    e.target.disabled = true;
    try {
      await api('/api/prices/refresh', { body: {} });
      await load();
      toast('Prices updated.');
    } finally {
      e.target.disabled = false;
    }
  }),
);
$('#btnBackup').addEventListener(
  'click',
  guard(async () => {
    const r = await window.gsa.saveBackup();
    if (r.saved) toast('Backup saved.');
  }),
);
$('#btnRestore').addEventListener(
  'click',
  guard(async () => {
    const data = await window.gsa.openBackup();
    if (!data) return;
    if (!(await confirmDlg('Restore this backup?', `It has ${plural(data.listings?.length || 0, 'sell item')}, ${plural(data.wtb?.length || 0, 'buy item')} and ${plural(data.sales?.length || 0, 'sale')}. It replaces what's in the tool now.`, 'Restore'))) return;
    await api('/api/import', { body: data });
    toast('Backup restored.');
    await load();
  }),
);
$('#btnOpenData').addEventListener('click', () => window.gsa.openDataFolder());
$('#btnRerunSetup').addEventListener('click', guard(() => startWizard()));
$('#btnUnhide').addEventListener(
  'click',
  guard(async () => {
    await api('/api/holdings/unhide-all', { body: {} });
    holdingsCache = null;
    toast('Hidden items are back.');
  }),
);

// ---------- AI ----------
function fillAi() {
  const a = state.settings.ai;
  const f = $('#aiForm');
  f.elements.model.value = a.model || 'claude-opus-5-5';
  f.elements.apiKey.value = '';
  f.elements.apiKey.placeholder = a.hasKey ? '•••••• (saved; type a new one to replace it)' : 'sk-ant-…';
  $('#aiStatus').innerHTML = a.hasKey ? '<span class="good">● Key saved. AI features are on.</span>' : '<span class="muted">● No key. AI features are off.</span>';
  $$('.ai-feature').forEach((el) => el.classList.toggle('locked', !a.hasKey));
  $('#btnAiPolish').disabled = !a.hasKey;
  $('#aiStyle').disabled = !a.hasKey;
  $$('.lock-note').forEach((el) => el.classList.toggle('hidden', !!a.hasKey));
}
$('#aiForm').addEventListener(
  'submit',
  guard(async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const ai = { model: f.model.value.trim() };
    if (f.apiKey.value.trim()) ai.apiKey = f.apiKey.value.trim();
    await api('/api/settings', { method: 'PUT', body: { ai } });
    toast('Saved.');
    await load();
  }),
);
$('#btnAiClear').addEventListener(
  'click',
  guard(async () => {
    if (!(await confirmDlg('Remove the saved API key?', 'AI features turn off until you add a key again.', 'Remove'))) return;
    await api('/api/settings', { method: 'PUT', body: { ai: { apiKey: '' } } });
    await load();
  }),
);
$('#btnAiTest').addEventListener(
  'click',
  guard(async () => {
    $('#aiStatus').textContent = 'Testing…';
    try {
      const r = await api('/api/ai/test', { body: {} });
      $('#aiStatus').innerHTML = `<span class="good">● Key works (reply: ${esc(r.reply)})</span>`;
    } catch (e) {
      $('#aiStatus').innerHTML = `<span class="bad">● ${esc(e.message)}</span>`;
    }
  }),
);
$('#btnAiPolish').addEventListener(
  'click',
  guard(async () => {
    if (!lastMsg?.lines.length) throw new Error('Build some messages on the Auction House tab first.');
    $('#aiPolishOut').innerHTML = '<p class="muted">Working…</p>';
    try {
      const r = await api('/api/ai/polish', { body: { lines: lastMsg.lines.map((l) => l.full), style: $('#aiStyle').value } });
      const max = state.settings.maxMessageLength;
      $('#aiPolishOut').innerHTML = r.lines
        .map((l) => {
          const len = l.replace(/^\/auction\s+/i, '').length;
          return `<div class="msg"><pre>${esc(l)}</pre><button class="btn small" data-copy="${esc(l)}">${icon('copy')} Copy</button><div class="len ${len > max ? 'over' : ''}">${len}/${max}</div></div>`;
        })
        .join('');
    } catch (e) {
      $('#aiPolishOut').innerHTML = '';
      throw e;
    }
  }),
);

// ================= FIRST-TIME SETUP =================
const WIZ = ['Welcome', 'Read your game logs', 'Pick items to auction', 'Choose a message style', 'All set!'];
let wiz = null;
async function startWizard() {
  wiz = { step: 0, scan: null, holdings: null, picks: new Map(), importPast: true, filter: '', charFilter: '' };
  $('#wizard').classList.remove('hidden');
  await wizRender();
}
function wizSteps() {
  const last = WIZ.length - 1;
  $('#wizSteps').innerHTML = WIZ.map((t, i) => `<li class="${i === wiz.step ? 'on' : i < wiz.step ? 'done' : ''}"><span class="n">${i < wiz.step ? '✓' : i === 0 ? '✦' : i === last ? '★' : i}</span>${esc(t)}</li>`).join('');
  $('#wizBack').classList.toggle('hidden', wiz.step === 0 || wiz.step === WIZ.length - 1);
  $('#wizSkip').classList.toggle('hidden', wiz.step === WIZ.length - 1);
}
async function wizRender() {
  wizSteps();
  const c = $('#wizContent');
  const next = $('#wizNext');
  $('#wizHint').textContent = '';
  next.disabled = false;
  if (wiz.step === 0) {
    next.textContent = 'Begin';
    next.title = 'Start the setup';
    c.innerHTML = `<img src="art/merchant.svg" alt="" class="wiz-hero">
      <h2 class="wiz-title">Welcome, merchant!</h2>
      <p class="wiz-lead">Gar Seller Assistant helps you sell (and buy) in the <b>/auction</b> channel: it keeps your lists, suggests prices from the market, writes messages with clickable item links, and records every sale.</p>
      <div class="wiz-box"><h3>Which server do you play on?</h3>
        <div class="row gap wrap"><select id="wServer" title="Prices and characters come from this server.">${serverOptions(state.settings.server)}</select>
        <span class="muted small">Market prices follow this server. You can change it later in Settings.</span></div></div>
      <p class="muted small">Setup takes about a minute. Nothing here is permanent: you can change it all later, or run setup again from Settings.</p>`;
  } else if (wiz.step === 1) {
    next.textContent = 'Next';
    c.innerHTML = `<h2 class="wiz-title">Step 1 of 3 · Read your game logs</h2><p class="wiz-lead">Monsters &amp; Memories keeps a log of what each character loots, sells and trades. The tool reads it (it never changes it) to learn item links, spot your sales, and see what your characters carry.</p><div id="wScan"><p class="muted">Reading your logs…</p></div>`;
    wiz.scan = await api('/api/setup/scan');
    wizScanView();
  } else if (wiz.step === 2) {
    next.textContent = 'Next';
    c.innerHTML = `<h2 class="wiz-title">Step 2 of 3 · Pick items to auction now</h2><p class="wiz-lead">Here's what your characters probably still carry, most valuable first. Tick what you want to sell now. You can add more anytime with <b>Add Item</b>.</p><div id="wPick"><p class="muted">Gathering items from all characters…</p></div>`;
    wiz.holdings = await getHoldings(true);
    wizPickView();
  } else if (wiz.step === 3) {
    next.textContent = 'Next';
    const b = B();
    c.innerHTML = `<h2 class="wiz-title">Step 3 of 3 · Choose a message style</h2><p class="wiz-lead">How do you like to post in /auction? Pick one; you can switch anytime in the Message Builder.</p>
      <div class="style-cards">
        <button class="style-card ${b.mode === 'all' ? 'on' : ''}" data-wmode="all" title="Fits many items into few messages. Great for clearing out bags."><b>All in one</b><p>Every item in one message. Long lists split automatically.</p><code class="small">WTS [Sword] [Shield] [Ring]</code></button>
        <button class="style-card ${b.mode === 'each' ? 'on' : ''}" data-wmode="each" title="One message per item with its price. Great for valuable items."><b>One per item</b><p>Each item gets its own message with its price.</p><code class="small">WTS [Sword] 2g OBO</code></button>
      </div>
      <div class="wiz-box" style="margin-top:14px"><div class="opts">
        <label class="check" title="Add each item's price after its link in all-in-one messages."><input type="checkbox" id="wPrices" ${b.prices ? 'checked' : ''}> Show prices in all-in-one messages</label>
        <label class="check" title="End each message with PST (please send tell)."><input type="checkbox" id="wPst" ${b.pst ? 'checked' : ''}> End with PST</label></div></div>
      <h3>Preview with your items</h3><div id="wPreview" class="msg-out"></div>`;
    wizPreview();
  } else {
    next.textContent = 'Open the Auction House';
    next.title = 'Finish setup and go to the main screen';
    c.innerHTML = `<img src="art/merchant.svg" alt="" class="wiz-hero" style="max-height:170px">
      <h2 class="wiz-title">All set! Here's how it works</h2>
      <div class="tips">
        <div class="tipc"><b>${icon('coins')} WTS Item Manager</b><p>Your sell list. Use <b>Add Item</b>, <b>Modify</b> (price, OBO/firm, trades) and the bin to remove. Untick an item to leave it out of messages.</p></div>
        <div class="tipc"><b>${icon('quill')} Message Builder</b><p>Click <b>Copy</b>, then in game press Enter, Ctrl+V and Enter. Turn on the repost reminder for a chime every few minutes.</p></div>
        <div class="tipc"><b>${icon('check')} Sold it?</b><p>Click <b>Sold</b>, or just trade it: the tool spots trades in your log and asks you to record them.</p></div>
        <div class="tipc"><b>${icon('scroll')} Buying?</b><p>Click <b>Switch to WTB</b> to manage a buy list and build WTB messages.</p></div>
        <div class="tipc"><b>${icon('book')} Sales History</b><p>Look up past prices and see charts in the <b>Sales Report Summary</b>.</p></div>
        <div class="tipc"><b>${icon('eye')} Tip</b><p>Hover over anything for a short explanation.</p></div>
      </div>`;
  }
}
function wizScanView() {
  const s = wiz.scan;
  const el = $('#wScan');
  if (!s.rootExists || !s.servers.length) {
    el.innerHTML = `<div class="notice warn">We couldn't find your Monsters &amp; Memories log folder${s.rootExists ? ' (no characters in it yet)' : ''}.</div>
      <div class="wiz-box"><p class="small">It's usually here: <code>${esc(state.settings.defaultLogRoot)}</code>. If you play on this PC, log in once and come back, or point to the folder:</p>
      <button class="btn" id="wBrowse" title="Pick the Monsters and Memories folder">${icon('folder')} Find the folder</button></div>
      <p class="muted small">No logs? No problem: click Next and add items by name.</p>`;
    $('#wBrowse').onclick = guard(async () => {
      const p = await window.gsa.pickFolder(state.settings.defaultLogRoot);
      if (!p) return;
      await api('/api/settings', { method: 'PUT', body: { logRoot: p } });
      wiz.scan = await api('/api/setup/scan');
      wizScanView();
    });
    return;
  }
  const srv = s.servers.find((x) => x.name.toLowerCase() === String(s.server).toLowerCase());
  const chars = srv?.characters || [];
  const ignored = new Set((state.settings.ignoredCharacters || []).map((x) => x.toLowerCase()));
  el.innerHTML = `
    ${srv ? '' : `<div class="notice warn">No characters found on ${esc(s.server)}. Found: ${s.servers.map((x) => esc(cap(x.name))).join(', ')}. Go Back to change the server.</div>`}
    <div class="wiz-box"><h3>Characters on ${esc(s.server)}</h3><p class="small muted">All characters are included. Untick any you don't trade with.</p>
      <div class="char-list" id="wChars">${chars.map((c) => `<label class="char-chip" title="Read this character's logs"><input type="checkbox" data-wchar="${esc(c)}" ${ignored.has(c.toLowerCase()) ? '' : 'checked'}> ${esc(c)}</label>`).join('')}</div></div>
    <div class="stat-row">
      <div class="stat" title="Items your characters probably still carry"><div class="v">${s.holdings}</div><div class="l">items in your bags</div></div>
      <div class="stat" title="Different items with game links found in your logs. Any the tool did not know yet are saved automatically."><div class="v">${s.linksFromLog}</div><div class="l">item links in your logs</div></div>
      <div class="stat" title="Player trades where you got coin for items"><div class="v">${s.historicalTrades}</div><div class="l">past sales found</div></div>
    </div>
    ${s.historicalTrades ? `<label class="check" style="margin-top:14px" title="Add your past sales to Sales History so your report starts with real numbers."><input type="checkbox" id="wImport" ${wiz.importPast ? 'checked' : ''}> Add the ${plural(s.historicalTrades, 'past sale')} to my Sales History</label>` : ''}`;
  $('#wChars').onchange = guard(async (e) => {
    const c = e.target.dataset.wchar;
    const set = new Set(state.settings.ignoredCharacters || []);
    e.target.checked ? set.delete(c) : set.add(c);
    state.settings = await api('/api/settings', { method: 'PUT', body: { ignoredCharacters: [...set] } });
    wiz.scan = await api('/api/setup/scan');
    wizScanView();
  });
  const imp = $('#wImport');
  if (imp) imp.onchange = () => (wiz.importPast = imp.checked);
}
function wizPickView() {
  const el = $('#wPick');
  const h = wiz.holdings || [];
  const chars = [...new Set(h.map((x) => x.character))];
  const key = (x) => x.character + '|' + x.name;
  const q = wiz.filter.toLowerCase();
  const rows = h.filter((x) => (!q || x.name.toLowerCase().includes(q)) && (!wiz.charFilter || x.character === wiz.charFilter) && !x.listed).slice(0, 200);
  el.innerHTML = `
    <div class="pick-head">
      <div class="search-box grow" title="Narrow the list by name"><svg class="ic"><use href="#i-search"/></svg><input id="wFilter" placeholder="Filter, e.g. spear" value="${esc(wiz.filter)}"></div>
      ${chars.length > 1 ? `<select id="wCharF" title="Show one character's items"><option value="">All characters</option>${chars.map((c) => `<option ${c === wiz.charFilter ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>` : ''}
      <button class="btn" id="wAddOther" title="Add an item that isn't in this list by searching its name">${icon('plus')} Add another item by name</button>
    </div>
    ${
      h.length
        ? `<div class="table-wrap" style="max-height:52vh;overflow:auto"><table class="grid pick-table"><thead><tr><th></th><th>Item</th><th>Character</th><th class="num" title="How many your logs say you have">In bags</th><th title="How many to sell">Sell qty</th><th title="Your price for one. Blank uses the market price.">Price each</th><th class="num" title="Market median on your server">Market</th><th></th></tr></thead><tbody>${rows
            .map((x) => {
              const p = wiz.picks.get(key(x));
              return `<tr class="${p ? 'sel' : ''}" data-k="${esc(key(x))}"><td><input type="checkbox" class="wpick" ${p ? 'checked' : ''} title="Tick to sell this now"></td>
                <td><span class="dot ${x.hasLink ? 'ok' : 'no'}"></span> <span class="item-name ${x.hasLink ? 'linked' : ''}">${esc(x.name)}</span></td><td class="small">${esc(x.character)}</td><td class="num">${x.qty}</td>
                <td><input class="qty" type="number" min="1" max="${x.qty}" value="${p?.qty ?? x.qty}" data-f="qty" title="How many to sell"></td>
                <td><input class="price" data-f="price" value="${esc(p?.price ?? '')}" placeholder="${x.median ? fmt(x.median) : 'set price'}" title="Examples: 1p 50g, 75s. Blank uses the market price."></td>
                <td class="num small">${x.median ? fmt(x.median) : '<span class="dim">—</span>'}</td>
                <td><button class="btn small ghost icon" data-hide="${esc(x.name)}" title="Hide this item from these lists (e.g. food or junk you never sell). Undo in Settings.">${icon('trash')}</button></td></tr>`;
            })
            .join('')}</tbody></table></div>`
        : `<div class="empty"><img src="art/chest.svg" alt=""><p>No items found in your logs. Use <b>Add another item by name</b>, or click Next and add items later.</p></div>`
    }
    ${wiz.extra?.length ? `<p class="small">Also adding: ${wiz.extra.map((x) => `<span class="tag">${esc(x.name)}</span>`).join(' ')}</p>` : ''}
    <p class="muted small">Counts are a best guess: food you ate or items used in crafting aren't in the logs.</p>`;
  const sel = wiz.picks.size + (wiz.extra?.length || 0);
  $('#wizHint').textContent = sel ? `${plural(sel, 'item')} selected` : 'Tick items to sell, or click Next to skip';
  $('#wFilter').oninput = (e) => {
    wiz.filter = e.target.value;
    const pos = e.target.selectionStart;
    wizPickView();
    const f = $('#wFilter');
    f.focus();
    f.setSelectionRange(pos, pos);
  };
  if ($('#wCharF')) $('#wCharF').onchange = (e) => ((wiz.charFilter = e.target.value), wizPickView());
  $('#wAddOther').onclick = () => wizAddOther();
  el.onchange = (e) => {
    const tr = e.target.closest('tr[data-k]');
    if (!tr) return;
    const k = tr.dataset.k;
    const x = h.find((y) => key(y) === k);
    if (e.target.classList.contains('wpick')) {
      if (e.target.checked) wiz.picks.set(k, { name: x.name, character: x.character, qty: +$('[data-f=qty]', tr).value || x.qty, price: $('[data-f=price]', tr).value.trim() });
      else wiz.picks.delete(k);
      tr.classList.toggle('sel', e.target.checked);
    } else if (e.target.dataset.f) {
      const p = wiz.picks.get(k) || { name: x.name, character: x.character, qty: x.qty, price: '' };
      p[e.target.dataset.f] = e.target.dataset.f === 'qty' ? +e.target.value || 1 : e.target.value.trim();
      wiz.picks.set(k, p);
      tr.classList.add('sel');
      $('.wpick', tr).checked = true;
    }
    const n = wiz.picks.size + (wiz.extra?.length || 0);
    $('#wizHint').textContent = n ? `${plural(n, 'item')} selected` : 'Tick items to sell, or click Next to skip';
  };
  el.onclick = guard(async (e) => {
    const b = e.target.closest('[data-hide]');
    if (!b) return;
    await api('/api/holdings/hide', { body: { name: b.dataset.hide } });
    wiz.holdings = wiz.holdings.filter((x) => x.name !== b.dataset.hide);
    for (const k of [...wiz.picks.keys()]) if (k.endsWith('|' + b.dataset.hide)) wiz.picks.delete(k);
    toast(`${b.dataset.hide} hidden.`);
    wizPickView();
  });
}
function wizAddOther() {
  openDialog(
    `<h2>${icon('plus', 'big')} Add an item by name</h2><div class="dlg-sub">For items not in your logs, e.g. on another PC or in your bank.</div>
    <div class="dlg-field ac"><span>Item name</span><input name="name" id="wName" autocomplete="off" autofocus placeholder="Start typing, e.g. bone chips"><div class="ac-list hidden" id="wNameList"></div></div>
    <div class="dlg-grid"><label>Quantity<input name="qty" type="number" min="1" value="1"></label><label title="Blank uses the market price. Examples: 1p 50g, 75s">Price each<input name="price" placeholder="blank = market price"></label></div>
    <div class="dlg-actions"><button class="btn ghost" value="cancel" formnovalidate>Cancel</button><button class="btn primary" value="ok">Add</button></div>`,
    async (fd) => {
      const name = String(fd.get('name') || '').trim();
      if (!name) throw new Error('Type an item name first.');
      if (fd.get('price') && parseCoin(fd.get('price')) == null) throw new Error('Price examples: 1p 50g, 75s');
      wiz.extra = [...(wiz.extra || []), { name, qty: +fd.get('qty') || 1, price: String(fd.get('price') || '') }];
      wizPickView();
    },
  );
  autocomplete($('#wName'), $('#wNameList'));
}
async function wizPreview() {
  const el = $('#wPreview');
  if (!state.listings.length) {
    el.innerHTML = '<p class="muted small">Add items in Step 2 to see a preview. Here is an example instead:</p><div class="msg"><div class="chat"><span class="cmd">/auction</span> WTS <span class="lnk">[Whalebone Spear]</span> <span class="lnk">[Cloak of Shame]</span></div></div>';
    return;
  }
  const b = B();
  const r = await api('/api/messages', { body: { kind: 'WTS', mode: b.mode, includePrices: b.prices, includeQty: b.qty, pst: b.pst, hideEach: b.hideEach } });
  renderMsgs(el, { ...r, lines: r.lines.slice(0, 4) }, false);
  if (r.lines.length > 4) el.insertAdjacentHTML('beforeend', `<p class="muted small">…and ${plural(r.lines.length - 4, 'more message')}.</p>`);
}
$('#wizContent').addEventListener(
  'click',
  guard(async (e) => {
    const m = e.target.closest('[data-wmode]');
    if (m) {
      await saveUi({ builder: { mode: m.dataset.wmode } });
      $$('[data-wmode]').forEach((x) => x.classList.toggle('on', x === m));
      return wizPreview();
    }
  }),
);
$('#wizContent').addEventListener(
  'change',
  guard(async (e) => {
    if (e.target.id === 'wPrices' || e.target.id === 'wPst') {
      await saveUi({ builder: { [e.target.id === 'wPrices' ? 'prices' : 'pst']: e.target.checked } });
      wizPreview();
    }
  }),
);
$('#wizNext').addEventListener(
  'click',
  guard(async () => {
    if (!wiz) return;
    const btn = $('#wizNext');
    btn.disabled = true;
    try {
      if (wiz.step === 0) {
        const server = $('#wServer').value;
        if (server !== state.settings.server) state.settings = await api('/api/settings', { method: 'PUT', body: { server } });
      } else if (wiz.step === 1) {
        if (wiz.scan?.historicalTrades && wiz.importPast) {
          const r = await api('/api/trades/import-history', { body: {} });
          toast(`Added ${plural(r.imported, 'past sale')} to your history.`);
        }
      } else if (wiz.step === 2) {
        const items = [...wiz.picks.values(), ...(wiz.extra || [])].map((p) => ({ name: p.name, qty: p.qty, price: p.price || '', character: p.character || '' }));
        for (const it of items) if (it.price && parseCoin(it.price) == null) throw new Error(`Check the price for ${it.name}. Examples: 1p 50g, 75s`);
        if (items.length) {
          const r = await api('/api/listings/bulk', { body: { items } });
          toast(`${plural(r.added, 'item')} added to your sell list.`);
        }
        wiz.picks.clear();
        wiz.extra = [];
        await load();
      } else if (wiz.step === WIZ.length - 1) {
        return finishWizard();
      }
      wiz.step++;
      await wizRender();
    } finally {
      btn.disabled = false;
    }
  }),
);
$('#wizBack').addEventListener(
  'click',
  guard(async () => {
    if (wiz.step > 0) wiz.step--;
    await wizRender();
  }),
);
$('#wizSkip').addEventListener(
  'click',
  guard(async () => {
    if (!(await confirmDlg('Skip setup?', 'You can run it again anytime from <b>Settings</b>.', 'Skip setup'))) return;
    await finishWizard();
  }),
);
async function finishWizard() {
  await saveUi({ setupDone: true, activeList: 'WTS' });
  $('#wizard').classList.add('hidden');
  wiz = null;
  showTab('auction');
  await load();
}

// ---------- boot ----------
(async () => {
  try {
    await load();
    if (!state.settings.ui.setupDone) await startWizard();
  } catch (e) {
    toast('Could not start: ' + e.message, true);
  }
})();
setInterval(() => {
  if (document.hidden || $('#dlg').open || wiz || document.activeElement?.matches('input, select, textarea')) return;
  load().catch(() => {});
}, 15000);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#dlg').open) return; // dialog handles it
});

// ---------- hover tooltips ----------
// Any element with data-tip (trusted HTML built here) or title (plain text) gets a parchment popup.
const tipEl = $('#tipPop');
let tipTimer = null;
let tipTarget = null;
function hideTip() {
  clearTimeout(tipTimer);
  tipTarget = null;
  tipEl.classList.remove('show');
}
function showTip(t) {
  if (!t.isConnected) return;
  const host = $('#dlg').open ? $('#dlg') : document.body;
  if (tipEl.parentElement !== host) host.append(tipEl);
  tipEl.innerHTML = t.dataset.tip;
  tipEl.style.left = '0px';
  tipEl.style.top = '0px';
  const r = t.getBoundingClientRect();
  const w = tipEl.offsetWidth;
  const h = tipEl.offsetHeight;
  let top = r.bottom + 8;
  if (top + h > innerHeight - 8) top = r.top - h - 8;
  const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8);
  tipEl.style.left = left + 'px';
  tipEl.style.top = Math.max(8, top) + 'px';
  tipEl.classList.add('show');
}
document.addEventListener('mouseover', (e) => {
  const t = e.target.closest('[data-tip], [title]');
  if (!t || t === tipTarget) return;
  if (t.hasAttribute('title')) {
    const v = t.getAttribute('title');
    t.removeAttribute('title');
    if (v && !t.dataset.tip) t.dataset.tip = esc(v);
  }
  if (!t.dataset.tip) return;
  hideTip();
  tipTarget = t;
  tipTimer = setTimeout(() => showTip(t), 350);
});
document.addEventListener('mouseout', (e) => {
  if (tipTarget && !tipTarget.contains(e.relatedTarget)) hideTip();
});
['scroll', 'mousedown', 'keydown'].forEach((ev) => document.addEventListener(ev, hideTip, true));

// ---------- info ----------
$('#btnInfo').addEventListener('click', () =>
  openDialog(
    `<h2>${icon('info', 'big')} About Gar Seller Assistant</h2>
    <p>This tool was created by Gar Baenre on Trem.  Feel free to contact in game if you have any questions.</p>
    <div class="dlg-actions"><button class="btn primary" value="cancel" formnovalidate>Close</button></div>`,
  ),
);

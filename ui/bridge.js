// The bridge between the window and GarSellerAssistant.exe, and the start of the app logic (ui/core.js).
// - Files and folders: a host object the exe provides (see web/shim-fs.js).
// - Internet requests: fetch() is replaced so requests go out through the exe. The page itself has no network
//   access (connect-src 'none' in index.html), and the exe only allows mnm-db.com, the wiki and the Anthropic API.
// - Everything else (copy, notifications, dialogs): a fixed list of messages to the exe.
(() => {
  const wv = window.chrome && window.chrome.webview;
  if (!wv) return;
  let next = 0;
  const waiting = new Map();
  wv.addEventListener('message', (e) => {
    const m = e.data;
    const w = m && waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.error != null) w.reject(new Error(m.error));
    else w.resolve(m.result);
  });
  const call = (type, args = {}) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      waiting.set(id, { resolve, reject });
      wv.postMessage({ id, type, ...args });
    });

  window.fetch = async (input, init = {}) => {
    const req = input instanceof Request ? input : null;
    const url = req ? req.url : String(input);
    const headers = {};
    new Headers(init.headers || req?.headers || undefined).forEach((v, k) => (headers[k] = v));
    let body = init.body ?? (req && !/^(GET|HEAD)$/i.test(req.method) ? await req.text() : null);
    if (body != null && typeof body !== 'string') body = await new Response(body).text();
    const signal = init.signal || req?.signal;
    if (signal?.aborted) throw new DOMException('The request was cancelled.', 'AbortError');
    const r = await call('fetch', { url, method: String(init.method || req?.method || 'GET').toUpperCase(), headers, body });
    const empty = r.status === 204 || r.status === 304 || r.status < 200;
    return new Response(empty ? null : r.body, { status: r.status < 200 ? 200 : r.status, statusText: r.statusText || '', headers: r.headers || {} });
  };

  // Start the app logic once, before app.js asks for anything.
  let core = null;
  let bootError = null;
  try {
    core = window.GsaCore.boot();
    document.title = 'Gar Seller Assistant v' + core.VERSION; // the exe uses this as the window title
  } catch (e) {
    bootError = e;
    console.error(e);
  }
  window.__gsaStop = () => {
    try {
      core?.stop();
    } catch (e) {
      console.error(e);
    }
    return true;
  };

  window.gsa = Object.freeze({
    api: async (method, url, body) => {
      if (!core) throw new Error('The app could not start: ' + (bootError?.message || 'unknown error'));
      // Copy both ways so the app logic and the page never share objects (as when they were separate processes).
      const r = await core.call(String(method), String(url), body === undefined ? undefined : JSON.parse(JSON.stringify(body)));
      return JSON.parse(JSON.stringify(r));
    },
    copy: (text) => call('copy', { text: String(text ?? '') }),
    notify: (title, body) => call('notify', { title: String(title ?? ''), body: String(body ?? '') }),
    saveBackup: async () => {
      const r = await core.call('GET', '/api/export');
      if (!r.ok) throw new Error(r.error);
      return call('saveBackup', { text: JSON.stringify(r.data, null, 2) });
    },
    openBackup: async () => {
      const text = await call('openBackup');
      if (text == null) return null;
      try {
        return JSON.parse(text);
      } catch {
        throw new Error('That file is not a Gar Seller Assistant backup.');
      }
    },
    pickFolder: (start) => call('pickFolder', { start: start || '' }),
    openDataFolder: () => call('openData'),
    openExternal: (url) => call('openExternal', { url: String(url ?? '') }),
  });
})();

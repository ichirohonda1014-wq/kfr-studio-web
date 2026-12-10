'use strict';
/*
 * 試作: 動画の読み込みを受け取り、Google ドライブのログインの合言葉（アクセストークン）を付けて取りに行く。
 * Safari の <video> は合言葉を付けられないため、このページの裏の Service Worker が代わりに付ける。
 * 動画の「必要な部分だけ」（Range）をそのまま Google ドライブへ渡すので、長い試合でも途中から再生できる。
 *
 *  ./media/<ファイルID>  → <DRIVE>/drive/v3/files/<ファイルID>?alt=media（Authorization: Bearer <合言葉>）
 */
const S = { token: '', drive: 'https://www.googleapis.com', log: [] };

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// ページから合言葉と取りに行く先を受け取る
self.addEventListener('message', (e) => {
  const d = e.data || {};
  if (d.type === 'token') { S.token = d.token || ''; if (d.drive) S.drive = d.drive; }
  if (d.type === 'log' && e.source) e.source.postMessage({ type: 'log', log: S.log.slice(-40) });
});

/** 合言葉がない・切れたときは、開いているページに頼んで受け取る */
async function askToken() {
  const cs = await self.clients.matchAll({ type: 'window' });
  if (!cs.length) return '';
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    const to = setTimeout(() => resolve(''), 4000);
    ch.port1.onmessage = (ev) => { clearTimeout(to); resolve((ev.data && ev.data.token) || ''); };
    cs[0].postMessage({ type: 'needToken' }, [ch.port2]);
  });
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  const m = /\/media\/([\w-]+)$/.exec(url.pathname);
  if (!m || url.origin !== self.location.origin) return; // それ以外はいつも通り
  e.respondWith(proxy(e.request, m[1]));
});

async function proxy(req, id) {
  const range = req.headers.get('range');
  const t0 = Date.now();
  const go = async (token) => {
    const h = new Headers();
    if (token) h.set('Authorization', 'Bearer ' + token);
    if (range) h.set('Range', range);
    return fetch(`${S.drive}/drive/v3/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, { headers: h });
  };
  if (!S.token) S.token = await askToken();
  let r = await go(S.token);
  if (r.status === 401) { S.token = await askToken(); r = await go(S.token); }
  S.log.push(`${new Date().toLocaleTimeString()} ${range || '(全体)'} → ${r.status} ${r.headers.get('content-range') || ''} ${Date.now() - t0}ms`);
  // Safari が必要とする見出しだけを付け直して返す（206 と Content-Range をそのまま渡す）
  const out = new Headers();
  for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
    const v = r.headers.get(k); if (v) out.set(k, v);
  }
  if (!out.has('accept-ranges')) out.set('accept-ranges', 'bytes');
  if (!out.has('content-type') || out.get('content-type') === 'application/octet-stream') out.set('content-type', 'video/mp4');
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: out });
}

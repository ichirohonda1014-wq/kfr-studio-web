'use strict';
/*
 * Web 版（iPad）: 映像・画像の読み込みを受け取り、Google ドライブのログインの合言葉（アクセストークン）を付けて取りに行く。
 * Safari の <video> は合言葉を付けられないため、このページの裏の Service Worker が代わりに付ける。
 * 動画の「必要な部分だけ」（Range）を Google ドライブへ渡すので、長い試合でも途中から再生できる。
 *
 *  ./media/<ファイルID>  → <DRIVE>/drive/v3/files/<ファイルID>?alt=media（Authorization: Bearer <合言葉>）
 *
 * 注意: Google ドライブは Content-Range などの見出しをページ側に見せない（CORS で公開していない）。
 * Safari は「どの部分か」（Content-Range）がないと動画を再生しないので、ファイルの大きさを先に聞いて、
 * この係が自分で Content-Range・Content-Length を付け直す。
 */
const S = { token: '', drive: 'https://www.googleapis.com', log: [], meta: new Map() };

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

/*
 * 取り置き（v2.1。2回目からの読み込みを速くする）
 *  - 画面のファイル（src/・webapp/ の ?v=<版> つき）: 版ごとに取り置く。中にその版の印があるものだけを置くので、
 *    公開の切り替わりの途中で古いファイルが届いても、新しい版として覚えてしまうことはない
 *  - 画像（サムネイル）: 中身の印（stamp）ごとに取り置く。映像は大きいので取り置かない
 */
const APP = 'kfr-app-', IMG = 'kfr-img-1', IMG_MAX = 400;
async function appFile(req, v) {
  const name = APP + v;
  const c = await caches.open(name);
  const hit = await c.match(req.url); if (hit) return hit;
  const r = await fetch(req);
  if (r.ok) {
    const copy = r.clone();
    (async () => {
      const t = await copy.clone().text();
      if (!t.includes(`kfr-build:${v}`)) return;
      await c.put(req.url, copy);
      for (const k of await caches.keys()) if (k.startsWith(APP) && k !== name) await caches.delete(k);
    })().catch(() => {});
  }
  return r;
}
async function image(id, m, get) {
  const c = await caches.open(IMG);
  const key = new URL(`img/${id}?${encodeURIComponent(m.stamp)}`, self.registration.scope).href;
  const hit = await c.match(key); if (hit) return hit;
  const r = await get();
  if (r.status === 200) {
    const copy = r.clone();
    (async () => { await c.put(key, copy); const ks = await c.keys(); for (const k of ks.slice(0, Math.max(0, ks.length - IMG_MAX))) await c.delete(k); })().catch(() => {});
  }
  return r;
}

self.addEventListener('message', (e) => {
  const d = e.data || {};
  if (d.type === 'token') { S.token = d.token || ''; if (d.drive) S.drive = d.drive; }
  if (d.type === 'meta') setMeta(d.meta);
  if (d.type === 'forget') { S.token = ''; S.meta.clear(); e.waitUntil(caches.delete(IMG)); }
  if (d.type === 'log' && e.source) e.source.postMessage({ type: 'log', log: S.log.slice(-40) });
});

const note = (s) => { S.log.push(`${new Date().toLocaleTimeString()} ${s}`); if (S.log.length > 200) S.log.shift(); };

/** 聞く相手のページ: 映像を頼んできたページ → 見えているページ → そのほか（別のタブがサインイン前のことがある。v2.1） */
async function askPage(type, ms, clientId) {
  const cs = await self.clients.matchAll({ type: 'window' });
  const rank = (c) => (c.id === clientId ? 0 : c.focused ? 1 : c.visibilityState === 'visible' ? 2 : 3);
  const c = cs.sort((a, b) => rank(a) - rank(b))[0];
  if (!c) return {};
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    const to = setTimeout(() => resolve({}), ms);
    ch.port1.onmessage = (ev) => { clearTimeout(to); resolve(ev.data || {}); };
    c.postMessage({ type }, [ch.port2]);
  });
}
/** 合言葉がない・切れたときは、開いているページに頼んで受け取る */
async function askToken(clientId) {
  const d = await askPage('needToken', 4000, clientId);
  if (d.drive) S.drive = d.drive;
  return d.token || '';
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  const v = url.searchParams.get('v');
  if (v && e.request.method === 'GET' && /\/(src|webapp)\/[\w.-]+\.(js|css)$/.test(url.pathname)) { e.respondWith(appFile(e.request, v).catch(() => fetch(e.request))); return; }
  const m = /\/media\/([\w-]+)$/.exec(url.pathname);
  if (!m) return; // それ以外はいつも通り
  e.respondWith(proxy(e.request, m[1], e.clientId).catch((err) => { note('失敗: ' + err.message); return new Response('', { status: 502 }); }));
});

/** 合言葉を付けて Google ドライブへ。401 なら合言葉をもらい直して1回だけやり直す */
async function driveFetch(pathname, headers = {}, clientId = '') {
  if (!S.token) S.token = await askToken(clientId);
  const go = (t) => fetch(S.drive + pathname, { headers: { ...headers, ...(t ? { Authorization: 'Bearer ' + t } : {}) } });
  let r = await go(S.token);
  if (r.status === 401) { S.token = await askToken(clientId); r = await go(S.token); }
  return r;
}

/** ファイルの大きさと種類（最初の1回だけ聞く） */
async function metaOf(id, clientId) {
  if (S.meta.has(id)) return S.meta.get(id);
  setMeta((await askPage('needMeta', 500, clientId)).meta); // 画面が知っていればもらう（この係は、しばらく使わないとブラウザに止められて忘れるため）
  if (S.meta.has(id)) return S.meta.get(id);
  const r = await driveFetch(`/drive/v3/files/${encodeURIComponent(id)}?fields=size,mimeType,name&supportsAllDrives=true`, {}, clientId);
  if (!r.ok) throw new Error(`ファイルの情報を取れません (${r.status})`);
  const m = metaFrom(await r.json());
  S.meta.set(id, m);
  return m;
}
function setMeta(meta) { for (const [id, j] of Object.entries(meta || {})) if (j.size) S.meta.set(id, metaFrom(j)); }
function metaFrom(j) {
  const n = String(j.name || '').toLowerCase();
  const guess = /\.jpe?g$/.test(n) ? 'image/jpeg' : /\.png$/.test(n) ? 'image/png' : /\.webp$/.test(n) ? 'image/webp' : /\.mov$/.test(n) ? 'video/quicktime' : 'video/mp4';
  let type = /^(video|image)\//.test(j.mimeType || '') ? j.mimeType : guess;
  // .mov（video/quicktime）は Chrome が再生しないので mp4 として渡す（中の形は同じで、Safari・Chrome とも再生できる）
  if (type === 'video/quicktime') type = 'video/mp4';
  return { size: +j.size || 0, type, stamp: j.stamp || '' };
}

async function proxy(req, id, clientId) {
  const m = await metaOf(id, clientId);
  if (m.stamp && /^image\//.test(m.type) && !req.headers.get('range')) return image(id, m, () => media(req, id, m, clientId));
  return media(req, id, m, clientId);
}
async function media(req, id, { size, type }, clientId) {
  const t0 = Date.now();
  const rh = req.headers.get('range') || '';
  const mm = /bytes=(\d*)-(\d*)/.exec(rh);
  let start = 0, end = size - 1;
  if (mm) {
    if (mm[1] === '' && mm[2] !== '') { start = Math.max(0, size - +mm[2]); }       // 末尾の N バイト
    else { start = +mm[1] || 0; if (mm[2] !== '') end = Math.min(+mm[2], size - 1); }
  }
  if (size && start >= size) {
    note(`${rh} → 416`);
    return new Response('', { status: 416, headers: { 'content-range': `bytes */${size}` } });
  }
  const url = `/drive/v3/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`;
  const r = await driveFetch(url, { Range: `bytes=${start}-${end}` }, clientId);
  note(`${rh || '(全体)'} → Google ${r.status} ${start}-${end}/${size} ${Date.now() - t0}ms`);
  if (!r.ok) return new Response(await r.text(), { status: r.status });
  if (r.status === 200 && start > 0) note('注意: Google が部分読み込みに応じませんでした');
  const headers = { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': String(end - start + 1) };
  if (!mm) return new Response(r.body, { status: 200, headers });
  headers['content-range'] = `bytes ${start}-${end}/${size}`;
  return new Response(r.body, { status: 206, headers });
}

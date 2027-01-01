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
 *  - 画像（サムネイル）: 中身の印（stamp）ごとに取り置く
 *  - 最初のページ（index.html）: いつもインターネットから読み、つながらないときだけ取り置きを出す（オフライン。2026-12-22）。
 *    開き終わった画面から keep が届いたら、その版のファイルが全部そろったのを確かめて page の印を置き、そこで古い版を消す
 *  - 見た映像: 2MB ずつ取り置く（3GB まで。古いものから消す）。もう一度見るとき・戻したときに速い
 */
const VID = 'kfr-vid-1', BLOCK = 2 * 1024 * 1024, VID_MAX = 1536; // 2MB × 1536 = 3GB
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
    })().catch(() => {});
  }
  return r;
}
/** 開き終わった版のファイルを全部取り置く。そろったら古い版を消す */
async function keep({ v, urls, page, more = [] }) {
  const name = APP + v, c = await caches.open(name);
  if (await c.match(page)) return;
  const text = async (u) => { const r = await fetch(u, { cache: 'no-cache' }); if (!r.ok) throw new Error(u); return [r.clone(), await r.text()]; };
  for (const u of urls) if (!(await c.match(u))) { const [r, t] = await text(u); if (!t.includes(`kfr-build:${v}`)) return; await c.put(u, r); }
  for (const u of more) if (!(await c.match(u))) await c.put(u, (await text(u))[0]);
  const [r, t] = await text(page);
  if (!t.includes(`?v=${v}`)) return; // もう次の版が公開されている
  await c.put(page, r);
  for (const k of await caches.keys()) if (k.startsWith(APP) && k !== name) await caches.delete(k);
}
/** 取り置きの中から探す（どの版でもよい） */
async function kept(url) {
  for (const k of await caches.keys()) if (k.startsWith(APP)) { const r = await (await caches.open(k)).match(url); if (r) return r; }
  return null;
}
/** 最初のページ: インターネットから。つながらない・長く返事がないときは取り置き */
async function firstPage(req, url) {
  const key = url.origin + url.pathname, have = await kept(key);
  if (!have) return fetch(req);
  try { return await Promise.race([fetch(req), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 8000))]); } catch (_) { return have; }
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
  if (d.type === 'forget') { S.token = ''; S.meta.clear(); e.waitUntil(Promise.all([caches.delete(IMG), caches.delete(VID)])); }
  if (d.type === 'keep') e.waitUntil(keep(d).catch((err) => note('取り置き: ' + err.message)));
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
  if (e.request.mode === 'navigate' && e.request.method === 'GET' && /\/(index\.html)?$/.test(url.pathname)) { e.respondWith(firstPage(e.request, url)); return; }
  if (/\/webapp\/vendor\/mediabunny\.js$/.test(url.pathname)) { e.respondWith(fetch(e.request).catch(async (err) => { const r = await kept(url.href); if (r) return r; throw err; })); return; }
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
  return { size: +j.size || 0, type, stamp: j.stamp || '', savedName: j.savedName || '' };
}

async function proxy(req, id, clientId) {
  if (id.startsWith('saved-')) return savedMedia(req, id.slice(6)); // この端末に保存した映像（情報の受け渡しに頼らない）
  const m = await metaOf(id, clientId);
  if (m.stamp && /^image\//.test(m.type) && !req.headers.get('range')) return image(id, m, () => media(req, id, m, clientId));
  return media(req, id, m, clientId);
}
async function media(req, id, { size, type, stamp }, clientId) {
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
  if (stamp && size && /^video\//.test(type)) {
    const s = await videoStream(id, stamp, size, start, end, (from) => driveFetch(url, { Range: `bytes=${from}-${end}` }, clientId));
    if (s.bad) { note(`${rh} → Google ${s.bad.status}`); return new Response(await s.bad.text(), { status: s.bad.status }); }
    note(`${rh || '(全体)'} → ${s.from} ${start}-${end}/${size} ${Date.now() - t0}ms`);
    const h = { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': String(end - start + 1) };
    return new Response(s.body, mm ? { status: 206, headers: { ...h, 'content-range': `bytes ${start}-${end}/${size}` } } : { status: 200, headers: h });
  }
  const r = await driveFetch(url, { Range: `bytes=${start}-${end}` }, clientId);
  note(`${rh || '(全体)'} → Google ${r.status} ${start}-${end}/${size} ${Date.now() - t0}ms`);
  if (!r.ok) return new Response(await r.text(), { status: r.status });
  if (r.status === 200 && start > 0) note('注意: Google が部分読み込みに応じませんでした');
  const headers = { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': String(end - start + 1) };
  if (!mm) return new Response(r.body, { status: 200, headers });
  headers['content-range'] = `bytes ${start}-${end}/${size}`;
  return new Response(r.body, { status: 206, headers });
}

// ---------------------------------------------------------------- 見た映像の取り置き
const blockKey = (id, stamp, n) => new URL(`vid/${id}/${encodeURIComponent(stamp)}/${n}`, self.registration.scope).href;
let puts = 0;
async function putBlock(key, bytes) {
  const c = await caches.open(VID);
  const trim = async (n) => { const ks = await c.keys(); for (const k of ks.slice(0, n(ks.length))) await c.delete(k); };
  try { await c.put(key, new Response(bytes)); } catch (_) { await trim((len) => Math.min(len, 50)); return; } // 空きがない: 古いものを消す（今回は置かない）
  if (++puts % 20 === 0) await trim((len) => Math.max(0, len - VID_MAX));
}
/**
 * start〜end を順に渡す。取り置きのある所は取り置きから、なくなった所から先は Google ドライブから続けて読み、
 * 通ったついでに（1かたまり全部がそろったものだけ）取り置く。読む側が止めたら Google への通信も止める
 */
async function videoStream(id, stamp, size, start, end, open) {
  const c = await caches.open(VID);
  let pos = start, net = null, buf = null, fill = 0;
  const cached = async () => { const n = Math.floor(pos / BLOCK), r = await c.match(blockKey(id, stamp, n)); return r ? new Uint8Array(await r.arrayBuffer()).subarray(pos - n * BLOCK, Math.min(BLOCK, end + 1 - n * BLOCK)) : null; };
  const connect = async () => { const r = await open(pos); if (!r.ok || (r.status === 200 && pos > 0)) return r.ok ? new Response('', { status: 502 }) : r; net = r.body.getReader(); return null; };
  const keepBytes = (b) => {
    for (let at = 0; at < b.length;) {
      const abs = pos + at, n = Math.floor(abs / BLOCK), off = abs - n * BLOCK, len = Math.min(BLOCK, size - n * BLOCK), take = Math.min(b.length - at, len - off);
      if (off === 0) { buf = new Uint8Array(len); fill = 0; }
      if (buf && fill === off) { buf.set(b.subarray(at, at + take), off); fill += take; if (fill === len) { putBlock(blockKey(id, stamp, n), buf); buf = null; } }
      at += take;
    }
  };
  let first = await cached();
  const from = first ? '取り置き' : 'Google';
  if (!first) { const bad = await connect(); if (bad) return { bad }; }
  const body = new ReadableStream({
    async pull(ctl) {
      if (pos > end) return ctl.close();
      if (!net) {
        const b = first || await cached(); first = null;
        if (b && b.length) { pos += b.length; ctl.enqueue(b); if (pos > end) ctl.close(); return; }
        const bad = await connect(); if (bad) throw new Error('映像を読めません（' + bad.status + '）');
      }
      const { done, value } = await net.read();
      if (done) { if (pos <= end) throw new Error('映像が途中で切れました'); return ctl.close(); }
      keepBytes(value); pos += value.length; ctl.enqueue(value);
      if (pos > end) ctl.close();
    },
    cancel() { if (net) net.cancel().catch(() => {}); },
  }, { highWaterMark: 0 });
  return { body, from };
}

/** この端末に保存した映像（OPFSのkfr-saved）を、Rangeで必要な部分だけ渡す */
async function savedMedia(req, gameId) {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('kfr-saved');
  let f = null;
  for await (const [name, h] of dir.entries()) {
    if (h.kind === 'file' && name.startsWith(gameId + '-')) { f = await h.getFile(); break; }
  }
  if (!f) return new Response('', { status: 404 });
  const size = f.size;
  const rh = req.headers.get('range') || '';
  const mm = /bytes=(\d*)-(\d*)/.exec(rh);
  let start = 0, end = size - 1;
  if (mm) {
    if (mm[1] === '' && mm[2] !== '') start = Math.max(0, size - +mm[2]);
    else { start = +mm[1] || 0; if (mm[2] !== '') end = Math.min(+mm[2], size - 1); }
  }
  if (size && start >= size) return new Response('', { status: 416, headers: { 'content-range': `bytes */${size}` } });
  const part = f.slice(start, end + 1);
  const headers = { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': String(end - start + 1) };
  if (mm) headers['content-range'] = `bytes ${start}-${end}/${size}`;
  return new Response(part.stream ? part.stream() : part, { status: mm ? 206 : 200, headers });
}

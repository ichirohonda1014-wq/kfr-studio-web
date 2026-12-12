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

self.addEventListener('message', (e) => {
  const d = e.data || {};
  if (d.type === 'token') { S.token = d.token || ''; if (d.drive) S.drive = d.drive; }
  if (d.type === 'log' && e.source) e.source.postMessage({ type: 'log', log: S.log.slice(-40) });
});

const note = (s) => { S.log.push(`${new Date().toLocaleTimeString()} ${s}`); if (S.log.length > 200) S.log.shift(); };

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
  e.respondWith(proxy(e.request, m[1]).catch((err) => { note('失敗: ' + err.message); return new Response('', { status: 502 }); }));
});

/** 合言葉を付けて Google ドライブへ。401 なら合言葉をもらい直して1回だけやり直す */
async function driveFetch(url, headers = {}) {
  if (!S.token) S.token = await askToken();
  const go = (t) => fetch(url, { headers: { ...headers, ...(t ? { Authorization: 'Bearer ' + t } : {}) } });
  let r = await go(S.token);
  if (r.status === 401) { S.token = await askToken(); r = await go(S.token); }
  return r;
}

/** ファイルの大きさと種類（最初の1回だけ聞く） */
async function metaOf(id) {
  if (S.meta.has(id)) return S.meta.get(id);
  const r = await driveFetch(`${S.drive}/drive/v3/files/${encodeURIComponent(id)}?fields=size,mimeType,name&supportsAllDrives=true`);
  if (!r.ok) throw new Error(`ファイルの情報を取れません (${r.status})`);
  const j = await r.json();
  const n = String(j.name || '').toLowerCase();
  const guess = /\.jpe?g$/.test(n) ? 'image/jpeg' : /\.png$/.test(n) ? 'image/png' : /\.webp$/.test(n) ? 'image/webp' : /\.mov$/.test(n) ? 'video/quicktime' : 'video/mp4';
  let type = /^(video|image)\//.test(j.mimeType || '') ? j.mimeType : guess;
  // .mov（video/quicktime）は Chrome が再生しないので mp4 として渡す（中の形は同じで、Safari・Chrome とも再生できる）
  if (type === 'video/quicktime') type = 'video/mp4';
  const m = { size: +j.size || 0, type };
  S.meta.set(id, m);
  note(`ファイル ${j.name || id}: ${(m.size / 1e9).toFixed(2)}GB ${m.type}`);
  return m;
}

async function proxy(req, id) {
  const t0 = Date.now();
  const { size, type } = await metaOf(id);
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
  const url = `${S.drive}/drive/v3/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`;
  const r = await driveFetch(url, { Range: `bytes=${start}-${end}` });
  note(`${rh || '(全体)'} → Google ${r.status} ${start}-${end}/${size} ${Date.now() - t0}ms`);
  if (!r.ok) return new Response(await r.text(), { status: r.status });
  if (r.status === 200 && start > 0) note('注意: Google が部分読み込みに応じませんでした');
  const headers = { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': String(end - start + 1) };
  if (!mm) return new Response(r.body, { status: 200, headers });
  headers['content-range'] = `bytes ${start}-${end}/${size}`;
  return new Response(r.body, { status: 206, headers });
}

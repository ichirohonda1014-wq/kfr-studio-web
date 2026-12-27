'use strict';
/**
 * 大きなファイルを Google ドライブへ少しずつ送る（途切れても、ページを閉じても、続きから送る）。
 * https://developers.google.com/drive/api/guides/manage-uploads#resumable
 *
 * 送り先の住所（loc）は Google が1週間ほど覚えている。これと「どのファイルを・どこまで送ったか」を端末に覚えておき
 * （kfr.up.<試合の番号>。host.js）、同じファイルなら続きから送る。サインインの合言葉は入れない。
 */
const KFRUpload = (() => {
  const CH = 8 * 1024 * 1024; // 1回に送る大きさ（256KB の倍数）
  const KEEP_MS = 6 * 864e5;  // Google が忘れる（約1週間）より少し前まで
  const stopped = () => Object.assign(new Error('中止しました'), { cancelled: true });
  const range = (r) => { const m = /(\d+)-(\d+)/.exec(r.headers.get('Range') || ''); return m ? +m[2] + 1 : 0; };

  /** 同じファイルかを見分ける印: 大きさと、最初と最後の 1MB の中身（全部読むと、大きい映像では時間がかかるため） */
  async function sigOf(blob) {
    const M = 1024 * 1024, ends = new Blob([blob.slice(0, M), blob.slice(Math.max(0, blob.size - M))]);
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', await ends.arrayBuffer()));
    return blob.size + '-' + [...h.slice(0, 12)].map((x) => x.toString(16).padStart(2, '0')).join('');
  }
  /** 覚えていた分がまだ使えるか（同じ人・同じチーム・期限の内） */
  const fresh = (rec, { email, folderId, now = Date.now() }) => !!rec && rec.email === email && rec.folderId === folderId && now - (rec.at || 0) < KEEP_MS;

  /**
   * o: { drive, token()（合言葉。切れていたら待つ）, expired(), fetchFn, blob, name, parentId, replaceId, onProgress, cancelled, wait, keep }
   * keep: { get, set(値), clear }。値は { loc, off, size, name, target }。なければ覚えない
   * 送り終えたファイルの番号を返す
   */
  async function send(o) {
    const { blob, name, replaceId = '', keep = null } = o;
    const fetchFn = o.fetchFn || ((u, x) => fetch(u, x)), wait = o.wait || ((ms) => new Promise((r) => setTimeout(r, ms)));
    const onProgress = o.onProgress || (() => {}), cancelled = o.cancelled || (() => false);
    const target = replaceId || o.parentId;
    const finish = (id) => { if (keep) keep.clear(); onProgress(1); return id; };
    /** どこまで届いたかを聞く: { id }（全部届いていた）・{ off }・null（送り先がもう使えない） */
    const ask = async (loc) => {
      const q = await fetchFn(loc, { method: 'PUT', headers: { 'Content-Range': `bytes */${blob.size}` } });
      if (q.status === 200 || q.status === 201) return { id: (await q.json()).id };
      if (q.status === 308) return { off: range(q) };
      if (q.status >= 500 || q.status === 429) throw new Error(String(q.status));
      return null;
    };
    const start = async () => {
      let r = null;
      for (let tries = 0; ; tries++) {
        try {
          r = await fetchFn(`${o.drive}/upload/drive/v3/files${replaceId ? '/' + replaceId : ''}?uploadType=resumable&supportsAllDrives=true&fields=id`, {
            method: replaceId ? 'PATCH' : 'POST',
            headers: { Authorization: 'Bearer ' + await o.token(), 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': blob.type || 'application/octet-stream', 'X-Upload-Content-Length': String(blob.size) },
            body: JSON.stringify(replaceId ? {} : { name, parents: [o.parentId] }),
          });
        } catch (_) { r = null; }
        if (r && r.status === 401 && tries < 2) { o.expired(); continue; }
        if (r && r.status < 500 && r.status !== 429) break;
        if (tries >= 3) { if (!r) throw new Error('インターネットにつながらないため、アップロードを始められませんでした'); break; }
        if (cancelled()) throw stopped();
        await wait(1500 * (tries + 1));
      }
      if (!r.ok) throw new Error(r.status === 403 ? 'Google ドライブで許可されていません（フォルダが「編集者」で共有されているか確かめてください）' : `アップロードを始められませんでした（${r.status}）`);
      const loc = r.headers.get('Location');
      if (!loc) throw new Error('アップロードを始められませんでした（Google ドライブから送り先が返ってきませんでした）');
      return loc;
    };

    let loc = '', off = 0;
    const save = () => { if (keep) keep.set({ loc, off, size: blob.size, name, target }); };
    const k = keep && keep.get();
    if (k && k.loc && k.size === blob.size && k.name === name && k.target === target) {
      let a = null;
      for (let tries = 0; ; tries++) {
        try { a = await ask(k.loc); break; } catch (_) {
          if (cancelled()) throw stopped();
          if (tries >= 3) throw new Error('インターネットにつながらないため、続きを送れませんでした。つながってから、もう一度やり直してください');
          await wait(1500 * (tries + 1));
        }
      }
      if (a && a.id) return finish(a.id);
      if (a) { loc = k.loc; off = Math.min(blob.size, Math.max(a.off, k.off || 0)); onProgress(blob.size ? off / blob.size : 0); }
    }
    if (!loc) { loc = await start(); save(); }

    while (off < blob.size || blob.size === 0) {
      if (cancelled()) { if (keep) keep.clear(); fetchFn(loc, { method: 'DELETE' }).catch(() => {}); throw stopped(); }
      let end = Math.min(off + CH, blob.size), r = null;
      for (let tries = 0; ; tries++) {
        try {
          r = await fetchFn(loc, { method: 'PUT', headers: { 'Content-Range': blob.size ? `bytes ${off}-${end - 1}/${blob.size}` : 'bytes */0' }, body: blob.slice(off, end) });
          if (r.status >= 500 || r.status === 429) throw new Error(String(r.status));
          break;
        } catch (e) {
          if (tries >= 6) throw new Error('通信が切れて、アップロードを続けられませんでした' + (keep ? '。「編集 ▾」から、続きを送れます' : '。もう一度追加してください'));
          await wait(1500 * (tries + 1));
          if (cancelled()) break;
          // どこまで届いたかを聞いてから続ける
          try { const a = await ask(loc); if (a && a.id) return finish(a.id); if (a && a.off > off) { off = a.off; end = Math.min(off + CH, blob.size); } } catch (_) {}
        }
      }
      if (cancelled()) continue;
      if (r.status === 200 || r.status === 201) return finish((await r.json()).id);
      if (r.status !== 308) { if (keep) keep.set(null); throw new Error(`アップロードに失敗しました（${r.status}）`); }
      off = range(r) || end;
      save();
      onProgress(blob.size ? off / blob.size : 1);
    }
    // 全部届いているのに終わりの返事がなかった: もう一度聞く
    const a = await ask(loc).catch(() => null);
    if (a && a.id) return finish(a.id);
    if (keep) keep.set(null);
    throw new Error('アップロードが終わりませんでした');
  }
  return { send, sigOf, fresh, KEEP_MS, CH };
})();
if (typeof module !== 'undefined') module.exports = KFRUpload;

/* kfr-build:2.17.0-web-20261228-020606 */

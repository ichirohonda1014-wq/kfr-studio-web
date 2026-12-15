'use strict';
/*
 * 選手への共有（サインインなしで見る選手ページ）の、画面に関係しない部分。
 * 画面（src/sharepages.js）・Mac 版（main.js）・Web 版（webapp/host.js）・自動テスト（test/share.test.js）で同じものを使う。
 *
 * しくみ（詳しくは docs/データ仕様書.md の第8節）
 *   - コーチが「まとめ」（shares: 題名・ひとこと・クリップ/試合の並び）を作り、「選手ページ」（sharePages）に入れる
 *   - 選手ページごとに「公開用のファイル」（チームのフォルダの 選手ページ/<名前>.json）を書き出す。
 *     中身は、そのページに入っているまとめと、映像の場所（Google ドライブのファイルの番号）と範囲だけ。
 *     分類・ラベル・ほかのクリップ・メンバーの情報は入れない
 *   - 公開用のファイルと映像は「リンクを知っている全員が見られる」にする。選手は p.html#k=<鍵>&p=<公開用ファイルの番号> を開く
 *     （ファイルの番号は推測できない長さなので、これがそのまま選手ページの合言葉になる）
 */
(function (root) {
  const FOLDER = '選手ページ';             // 公開用のファイルを置くフォルダ（チームのフォルダの直下）
  const SHARE_DIR = '共有用';              // 送るために作った映像（クリップだけ切り出したもの・軽い版）
  const DEFAULT_VIEWER = 'https://ichirohonda1014-wq.github.io/kfr-studio-web/p.html';
  const SPEEDS = [0.25, 0.5, 0.75, 1, 1.5, 2];

  // 止める印（src/marks.js）。Mac のメインの処理・テストは require、画面は先に読み込んだもの
  const KM = (typeof module === 'object' && module.exports) ? require('./marks.js') : root.KFRMarks;
  const byId = (list) => new Map((list || []).map((o) => [o.id, o]));
  const num = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
  const readyRel = (v) => (v && v.state === 'ready' && v.rel ? v.rel : '');

  /** 試合の映像（送るときに使うもの）。軽い版を使う設定で、軽い版ができていればそちら */
  function gameMediaRel(g, useLite) {
    if (!g) return '';
    if (useLite) { const l = readyRel(g.shareLite); if (l) return l; }
    return readyRel(g.video);
  }

  /** 切り出したクリップのファイル名。同じクリップ・同じ範囲なら、別のまとめでも同じファイルを使い回す */
  const cutRel = (c) => `${SHARE_DIR}/clip-${c.id}-${Math.round(num(c.start) * 1000)}-${Math.round(num(c.end) * 1000)}.mp4`;

  /**
   * まとめの中身を、再生できる形にする。
   * 返す: [{ key, kind, title, note, rel, s, e, skip, problem }]
   *   problem があるものは送れない（消えたクリップ・映像がまだない・切り出し中）。画面で知らせる
   *   cut のまとめ（Mac 版）は、クリップを送る分だけ切り出したファイルで送る。切り出す前は 'preparing'（元の試合映像では送らない）
   */
  function resolveItems(share, db, { clipTitle = (c) => c.title || 'クリップ' } = {}) {
    const games = byId(db.games); const clips = byId(db.clips);
    const out = [];
    (share.items || []).forEach((it, i) => {
      const key = `${share.id}:${i}`;
      if (it.k === 'game') {
        const g = games.get(it.id);
        if (!g) return out.push({ key, kind: 'game', title: '（消えた試合）', problem: 'gone' });
        const rel = gameMediaRel(g, !!share.lite);
        const dur = num(g.duration, 0);
        out.push({
          key, kind: 'game', title: it.title || g.title || '試合', note: it.note || '', rel, s: 0, e: dur || null,
          skip: (Array.isArray(g.cuts) ? g.cuts : []).filter((c) => c && c.e > c.s).map((c) => ({ s: +c.s, e: +c.e })),
          ...(rel ? {} : { problem: 'video' }),
        });
        return;
      }
      const c = clips.get(it.id);
      if (!c) return out.push({ key, kind: 'clip', title: '（消えたクリップ）', problem: 'gone' });
      const g = games.get(c.gameId);
      const title = it.title || clipTitle(c);
      const note = it.note != null ? it.note : (c.note || '');
      const mk = (cut) => { const m = KM ? KM.forShare(c, cut) : []; return m.length ? { marks: m } : {}; };
      if (it.rel) { // 送るために切り出したファイル（範囲はそのファイルの全体）
        out.push({ key, kind: 'clip', title, note, rel: it.rel, s: 0, e: Math.max(0.1, num(c.end) - num(c.start)), skip: [], ...mk(true) });
        return;
      }
      if (share.cut) return out.push({ key, kind: 'clip', title, note, rel: '', s: 0, e: Math.max(0.1, num(c.end) - num(c.start)), skip: [], problem: g ? 'preparing' : 'gone' });
      const rel = gameMediaRel(g, !!share.lite);
      const s = num(c.start); const e = Math.max(s + 0.1, num(c.end, s + 0.1));
      out.push({ key, kind: 'clip', title, note, rel, s, e, skip: [], ...mk(false), ...(rel ? {} : { problem: g ? 'video' : 'gone' }) });
    });
    return out;
  }

  /** 選手ページに入っているまとめ（新しい順） */
  function pageShares(db, pageId) {
    return (db.shares || []).filter((s) => s.pageId === pageId && !s.draft)
      .sort((a, b) => num(b.sentAt || b.createdAt) - num(a.sentAt || a.createdAt));
  }

  /**
   * 公開用のファイルの中身。src はまだ「チームのフォルダからの相対パス」（書き出すときに Google ドライブの番号に置き換える）。
   * 送れないもの（problem）は入れない。
   */
  function buildPayload(db, pageId, opts = {}) {
    const page = byId(db.sharePages).get(pageId);
    if (!page) throw new Error('選手ページが見つかりません');
    const bundles = pageShares(db, pageId).map((sh) => ({
      id: sh.id,
      title: sh.title || '',
      message: sh.message || '',
      at: num(sh.sentAt || sh.createdAt),
      items: resolveItems(sh, db, opts).filter((x) => !x.problem).map((x) => ({
        key: x.key, kind: x.kind, title: x.title, note: x.note, src: x.rel, s: x.s, e: x.e, ...(x.skip && x.skip.length ? { skip: x.skip } : {}),
        ...(x.marks && x.marks.length ? { marks: x.marks } : {}),
      })),
    })).filter((b) => b.items.length);
    return { app: 'kfr-share', v: 1, name: page.name || '', updatedAt: opts.now || Date.now(), bundles };
  }

  /** 公開用のファイルが使う映像（相対パス）の一覧 */
  const payloadRels = (p) => [...new Set((p.bundles || []).flatMap((b) => b.items.map((i) => i.src)).filter(Boolean))];

  /**
   * 相対パス → Google ドライブの番号 に置き換えたもの。見つからないもの（まだ Google ドライブに届いていない映像）は missing に入れ、
   * dropMissing のときはその項目を外して公開できる形にする（届いたものから先に選手ページに出す）
   */
  function withIds(p, ids, { dropMissing = false } = {}) {
    const missing = [];
    const out = JSON.parse(JSON.stringify(p));
    for (const b of out.bundles) {
      b.items = b.items.filter((i) => {
        const id = ids[i.src];
        if (!id) { missing.push(i.src); return !dropMissing; }
        i.src = id; return true;
      });
    }
    if (dropMissing) out.bundles = out.bundles.filter((b) => b.items.length);
    return { payload: out, missing: [...new Set(missing)], waiting: p.bundles.reduce((n, b) => n + b.items.filter((i) => !ids[i.src]).length, 0) };
  }

  /** 公開用のファイルの名前（URL を作り直すたびに変える） */
  const pageFileName = (page) => `${page.id}${page.gen ? '-' + page.gen : ''}.json`;
  const pageFileRel = (page) => `${FOLDER}/${pageFileName(page)}`;

  function viewerBase(cfg) {
    const u = String((cfg && cfg.viewerUrl) || DEFAULT_VIEWER).trim();
    return u.split('#')[0];
  }
  /** 選手に送るリンク。bundleId を付けると、開いたらそのまとめをすぐ再生する */
  function viewerLink(cfg, fileId, bundleId) {
    if (!fileId || !cfg || !cfg.apiKey) return '';
    return `${viewerBase(cfg)}#k=${encodeURIComponent(cfg.apiKey)}&p=${encodeURIComponent(fileId)}${bundleId ? `&b=${encodeURIComponent(bundleId)}` : ''}`;
  }

  /** LINE に送る文 */
  function lineText({ share, url }) {
    const lines = [];
    if (share && share.title) lines.push(`【${share.title}】`);
    if (share && share.message) lines.push(share.message);
    if (url) lines.push(url);
    return lines.join('\n');
  }

  /**
   * 選手がこの選手ページを開けるか、選手と同じ形（鍵だけ・サインインなし）で確かめる。
   * 公開用のファイルを読み、中の映像も先頭の1バイトだけ読んでみる。
   * fetchFn: fetch。base: Google ドライブの場所（開発用のまねのとき替える）。referer: Mac 版だけ渡す（鍵の「ウェブサイトの制限」に合わせて、選手ページの場所から来た形にする）
   * 返す: { ok, reason, bad }  reason は accessReason のどれか
   */
  async function checkAccess({ apiKey, fileId, fetchFn, referer = '', base = 'https://www.googleapis.com' }) {
    if (!apiKey || !fileId) return { ok: false, reason: 'nokey', bad: 0 };
    const url = (id) => `${String(base).replace(/\/$/, '')}/drive/v3/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true&key=${encodeURIComponent(apiKey)}`;
    const get = async (id, range) => {
      const headers = {};
      if (range) headers.Range = 'bytes=0-0';
      if (referer) headers.Referer = referer;
      let r;
      try { r = await fetchFn(url(id), { headers, cache: 'no-store' }); } catch (_) { return { reason: 'net' }; }
      if (r.ok) return { r };
      let why = '';
      try { why = ((await r.json()).error.errors || [])[0].reason || ''; } catch (_) {}
      return { reason: accessReason(r.status, why) };
    };
    const page = await get(fileId, false);
    if (page.reason) return { ok: false, reason: page.reason, bad: 1 };
    let json;
    try { json = await page.r.json(); } catch (_) { return { ok: false, reason: 'other', bad: 1 }; }
    let bad = 0; let reason = '';
    for (const id of payloadRels(json)) {
      const m = await get(id, true);
      if (m.reason) { bad++; reason = reason || m.reason; }
    }
    return { ok: !bad, reason, bad };
  }
  /** Google の答え → 理由（download: 共有ドライブのダウンロード禁止／private: 公開されていない・まだ届いていない／key: 鍵／net／other） */
  function accessReason(status, why) {
    if (why === 'cannotDownloadFile') return 'download';
    if (status === 404 || why === 'notFound') return 'private';
    if (status === 400 || /key|referer|forbidden|blocked/i.test(why)) return 'key';
    return 'other';
  }
  /** 理由ごとの、コーチに見せる文 */
  const ACCESS_TEXT = {
    download: '選手が映像を開けません。共有ドライブの設定で、閲覧者のダウンロードが禁止されています（管理者が Google ドライブで「共有ドライブの設定」→「閲覧者と閲覧者（コメント可）にダウンロード、印刷、コピーを許可」をオンにしてください）',
    private: '選手がまだ開けません。Google ドライブへのアップロードが終わっていないか、「選手ページ」「試合映像」「共有用」のフォルダが「リンクを知っている全員」になっていません（Mac 版から送るときは、管理者がこの3つのフォルダを公開しておきます）',
    key: '選手が開けません。Google の鍵が正しくないか、鍵の使える場所の制限が合っていません（管理者が「⚙ 選手への共有の設定」を確かめてください）',
    net: 'インターネットにつながらないため、選手が開けるか確かめられませんでした',
    other: '選手が開けるか確かめられませんでした（Google ドライブの答えがいつもと違います）',
    nokey: '',
  };

  const fmtLen = (sec) => { sec = Math.max(0, Math.round(sec)); const m = Math.floor(sec / 60); const s = sec % 60; return m >= 60 ? `${Math.floor(m / 60)}時間${m % 60}分` : m ? `${m}分${s ? s + '秒' : ''}` : `${s}秒`; };
  /** まとめの合計の長さ（秒。飛ばす部分は除く） */
  function totalSec(items) {
    let t = 0;
    for (const x of items) {
      if ((x.problem && x.problem !== 'preparing') || x.e == null) continue;
      t += Math.max(0, x.e - x.s) - (x.skip || []).reduce((a, c) => a + Math.max(0, Math.min(c.e, x.e) - Math.max(c.s, x.s)), 0);
    }
    return t;
  }

  const KFRShare = { cutRel, FOLDER, SHARE_DIR, DEFAULT_VIEWER, SPEEDS, resolveItems, pageShares, buildPayload, payloadRels, withIds, pageFileName, pageFileRel, viewerBase, viewerLink, lineText, checkAccess, accessReason, ACCESS_TEXT, totalSec, fmtLen, gameMediaRel };
  if (typeof module === 'object' && module.exports) module.exports = KFRShare;
  else root.KFRShare = KFRShare;
})(typeof window !== 'undefined' ? window : globalThis);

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

  // 止める印（src/marks.js）。pbcore.js は index.html では後に読むため、呼ぶときに参照する
  const KM = (typeof module === 'object' && module.exports) ? require('./marks.js') : root.KFRMarks;
  const KT = (typeof module === 'object' && module.exports) ? require('./trimplan.js') : root.KFRTrim;
  const PB = () => ((typeof module === 'object' && module.exports) ? require('./pbcore.js') : root.KFRPlaybook);
  const byId = (list) => new Map((list || []).map((o) => [o.id, o]));
  const num = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
  const readyRel = (v) => (v && v.state === 'ready' && v.rel ? v.rel : '');

  /** リンクの伏せ字表示。鍵やファイルの番号が入る ? と # の後ろを隠す（画面共有・スクリーンショット対策）。コピー等は元のリンクを使う */
  function maskLink(url) {
    const s = String(url || '');
    const i = s.search(/[?#]/);
    return i < 0 ? s : s.slice(0, i + 1) + '…';
  }

  /** 試合の映像（送るときに使うもの）。軽い版を使う設定で、軽い版ができていればそちら */
  function gameMediaRel(g, useLite) {
    if (!g) return '';
    if (useLite) { const l = readyRel(g.shareLite); if (l) return l; }
    return readyRel(g.video);
  }

  /** 試合まるごとで飛ばす部分: トリミングと、映像のファイルから消してある部分 */
  function skipOf(g) {
    const ok = (l) => (Array.isArray(l) ? l : []).filter((c) => c && c.e > c.s).map((c) => ({ s: +c.s, e: +c.e }));
    const gone = ok(g.video && g.video.removed);
    return gone.length && KT ? KT.union(ok(g.cuts), gone) : ok(g.cuts);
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
          skip: skipOf(g),
          ...(rel ? {} : { problem: 'video' }),
        });
        return;
      }
      const c = clips.get(it.id);
      if (!c) return out.push({ key, kind: 'clip', title: '（消えたクリップ）', problem: 'gone' });
      const title = it.title || clipTitle(c);
      const note = it.note != null ? it.note : (c.note || '');
      const pb = PB();
      const reel = c.reelUrl && pb && pb.parseReelUrl ? pb.parseReelUrl(c.reelUrl) : null;
      if (reel) {
        out.push({ key, kind: 'reel', title, note, rel: '', url: reel.url, embed: reel.embed, s: 0, e: null, skip: [] });
        return;
      }
      const g = games.get(c.gameId);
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
      items: resolveItems(sh, db, opts).filter((x) => !x.problem).map((x) => (x.kind === 'reel'
        ? { key: x.key, kind: 'reel', title: x.title, note: x.note, url: x.url, embed: x.embed }
        : {
          key: x.key, kind: x.kind, title: x.title, note: x.note, src: x.rel, s: x.s, e: x.e, ...(x.skip && x.skip.length ? { skip: x.skip } : {}),
          ...(x.marks && x.marks.length ? { marks: x.marks } : {}),
        })),
    })).filter((b) => b.items.length);
    const roster = cleanRoster(page.roster);
    const track = opts.track && opts.track.form && roster.length ? { u: opts.track.form, f: opts.track.f, p: page.id } : null;
    return { app: 'kfr-share', v: 1, name: page.name || '', updatedAt: opts.now || Date.now(), bundles, ...(track ? { roster, track } : {}) };
  }

  // ------------------------------------------------------------ 視聴状況（v1.20.0）
  // 選手ページで選手が名前を選ぶ → 開いた・クリップを見たことを Google フォームに送る（サインイン・サーバーなし）。
  // フォームの回答のスプレッドシートを、鍵で CSV として読み、まとめごとに「誰が見たか・何回開いたか」を出す。
  const TRACK_FIELDS = ['name', 'page', 'bundle', 'ev', 'clip', 'dev'];
  /** 名前の一覧を整える（空・重なりを除く。順番はそのまま） */
  function cleanRoster(list) {
    const seen = new Set(); const out = [];
    for (const n of Array.isArray(list) ? list : String(list || '').split(/[\n,、]/)) {
      const t = String(n || '').replace(/\s+/g, ' ').trim().slice(0, 40);
      if (t && !seen.has(t)) { seen.add(t); out.push(t); }
    }
    return out;
  }
  /** 入力中の名前の一覧を数える（人数と重複件数。名簿の編集画面でリアルタイムに出す） */
  function rosterStats(list) {
    const seen = new Set(); const names = []; let dups = 0;
    for (const n of Array.isArray(list) ? list : String(list || '').split(/[\n,、]/)) {
      const t = String(n || '').replace(/\s+/g, ' ').trim().slice(0, 40);
      if (!t) continue;
      if (seen.has(t)) dups++;
      else { seen.add(t); names.push(t); }
    }
    return { names, count: names.length, dups };
  }
  /**
   * フォームの「事前入力したリンク」（各質問に、その質問の名前 name・page・bundle・ev・clip・dev を入れて作ったもの）から、
   * 回答を送る先と、質問ごとの entry 番号を読む
   */
  function parseFormPrefill(url) {
    let u;
    try { u = new URL(String(url || '').trim()); } catch (_) { return null; }
    const m = /^\/forms\/(?:u\/\d+\/)?d\/e\/([^/]+)\//.exec(u.pathname);
    if (!/(^|\.)docs\.google\.com$/.test(u.hostname) || !m) return null;
    const f = {};
    for (const [k, v] of u.searchParams) if (/^entry\.\d+$/.test(k) && TRACK_FIELDS.includes(String(v).trim().toLowerCase())) f[String(v).trim().toLowerCase()] = k;
    if (TRACK_FIELDS.some((k) => !f[k])) return null;
    return { form: `https://docs.google.com/forms/d/e/${m[1]}/formResponse`, f };
  }
  /** スプレッドシートの URL（または番号）から番号を読む */
  function sheetIdOf(s) {
    const t = String(s || '').trim();
    const m = /\/spreadsheets\/d\/([\w-]{20,})/.exec(t);
    return m ? m[1] : /^[\w-]{20,}$/.test(t) ? t : '';
  }
  /** CSV を行の配列にする（"…" の中の , と改行に対応） */
  function parseCsv(text) {
    const rows = []; let row = []; let cell = ''; let q = false;
    const s = String(text || '').replace(/^\uFEFF/, '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((x) => x !== ''));
  }
  /** 回答の CSV → [{ at, name, page, bundle, ev, clip, dev }]（1列目はフォームが付ける時刻） */
  function viewRecords(csv) {
    const rows = parseCsv(csv);
    if (!rows.length) return [];
    const head = rows[0].map((h) => String(h).trim().toLowerCase());
    const col = {}; TRACK_FIELDS.forEach((k) => { col[k] = head.indexOf(k); });
    return rows.slice(1).map((r) => {
      const o = { at: parseSheetTime(r[0]) };
      TRACK_FIELDS.forEach((k) => { o[k] = col[k] >= 0 ? String(r[col[k]] || '').trim() : ''; });
      return o;
    }).filter((o) => o.name && o.bundle);
  }
  /** スプレッドシートの時刻（例 2026/12/16 18:30:05）→ ms。読めなければ 0 */
  function parseSheetTime(t) {
    const m = /(\d{4})\D(\d{1,2})\D(\d{1,2})\D+(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(t || ''));
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime() : 0;
  }
  /**
   * まとめごとの視聴状況。名前の一覧の順に、開いた回数・見たクリップの数・最後に開いた時刻。
   * 視聴済み（done）= まとめの中のクリップを全部、最後近くまで再生した（川野辺の指定）。
   * 一覧にない名前で記録されたもの（名前を変えた・一覧から外した）は extra に入れる
   */
  function viewStats(records, { pageId, bundleId, clipKeys, roster }) {
    const keys = new Set(clipKeys || []);
    const by = new Map();
    for (const r of records || []) {
      if (r.bundle !== bundleId || (pageId && r.page && r.page !== pageId)) continue;
      const o = by.get(r.name) || { opens: 0, clips: new Set(), last: 0 };
      if (r.ev === 'open') { o.opens++; o.last = Math.max(o.last, r.at || 0); }
      if (r.ev === 'clip' && keys.has(r.clip)) o.clips.add(r.clip);
      by.set(r.name, o);
    }
    const row = (name) => {
      const o = by.get(name) || { opens: 0, clips: new Set(), last: 0 };
      return { name, opens: o.opens, seen: o.clips.size, total: keys.size, last: o.last, done: keys.size > 0 && o.clips.size >= keys.size,
        unseen: [...keys].filter((k) => !o.clips.has(k)) };
    };
    const names = cleanRoster(roster);
    const rows = names.map(row);
    const extra = [...by.keys()].filter((n) => !names.includes(n)).map(row);
    return { rows, extra, done: rows.filter((x) => x.done).length, opened: rows.filter((x) => x.opens).length, total: rows.length };
  }
  /** 回答のスプレッドシートを、鍵で CSV として読む（「リンクを知っている全員」にしてあること） */
  async function fetchViews({ apiKey, sheetId, fetchFn, referer = '', base = 'https://www.googleapis.com' }) {
    if (!apiKey || !sheetId) throw new Error('視聴状況の設定がありません');
    const url = `${String(base).replace(/\/$/, '')}/drive/v3/files/${encodeURIComponent(sheetId)}/export?mimeType=text%2Fcsv&supportsAllDrives=true&key=${encodeURIComponent(apiKey)}`;
    let r;
    try { r = await fetchFn(url, { headers: referer ? { Referer: referer } : {}, cache: 'no-store' }); } catch (_) { throw new Error('インターネットにつながっていないため、視聴状況を読めませんでした'); }
    if (!r.ok) {
      let why = ''; try { why = ((await r.json()).error.errors || [])[0].reason || ''; } catch (_) {}
      throw new Error(r.status === 404 ? '視聴の記録のスプレッドシートが見つかりません（「リンクを知っている全員」になっているか確かめてください）' : `視聴状況を読めませんでした（${r.status}${why ? ' ' + why : ''}）`);
    }
    return r.text();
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
        if (i.kind === 'reel') return true;
        const id = ids[i.src];
        if (!id) { missing.push(i.src); return !dropMissing; }
        i.src = id; return true;
      });
    }
    if (dropMissing) out.bundles = out.bundles.filter((b) => b.items.length || b.doc); // プレーブック（doc）は、映像がなくても文章を見せる
    return { payload: out, missing: [...new Set(missing)], waiting: p.bundles.reduce((n, b) => n + b.items.filter((i) => i.kind !== 'reel' && !ids[i.src]).length, 0) };
  }

  /** list を、同時に n 個までずつ fn にかける（1つでも失敗したら、残りは始めずに失敗にする） */
  async function pooled(list, n, fn) {
    const rest = [...list]; let bad = null;
    await Promise.all(Array.from({ length: Math.min(n, rest.length) }, async () => {
      while (rest.length && !bad) { try { await fn(rest.shift()); } catch (e) { bad = bad || e; } }
    }));
    if (bad) throw bad;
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
    await pooled(payloadRels(json), 6, async (id) => {
      const m = await get(id, true);
      if (m.reason) { bad++; reason = reason || m.reason; }
    });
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

  const KFRShare = { TRACK_FIELDS, cleanRoster, rosterStats, parseFormPrefill, sheetIdOf, parseCsv, viewRecords, parseSheetTime, viewStats, fetchViews, cutRel, FOLDER, SHARE_DIR, DEFAULT_VIEWER, SPEEDS, resolveItems, pageShares, buildPayload, payloadRels, withIds, pageFileName, pageFileRel, viewerBase, viewerLink, maskLink, lineText, checkAccess, accessReason, ACCESS_TEXT, totalSec, fmtLen, gameMediaRel, skipOf, pooled };
  if (typeof module === 'object' && module.exports) module.exports = KFRShare;
  else root.KFRShare = KFRShare;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.35.0-web-20261231-164329 */

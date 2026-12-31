'use strict';
/*
 * 選手サイト（1つのリンクで、見せるものを全部ならべる選手向けの画面）の、画面に関係しない部分。
 * 画面（src/siteadmin.js）と自動テスト（test/playersite.test.js）で同じものを使う。決まりは docs/データ仕様書.md 11.5
 *
 *   playerSite/main: { name, roster, fileId, gen, publishedAt, pubHash, pubWait, pubFmt, pubApp } … サイトは1つだけ
 *     pubFmt = 最後に公開した中身の形式の版（FORMAT）、pubApp = 公開したアプリの版
 *   siteItems/<種類>:<ID>: { on, order }  … 見せるもの1つに1件（book:<冊のID>・playlist:<ID>・game:<ID>）
 *
 * 公開用のファイル（app: 'kfr-site'）の中身を作る。入れるのは on のものだけ。
 *   - 「自分だけ」のプレイリスト・クリップは入れない（作った人が更新を押しても。だれが押しても同じ中身になるように）
 *   - 映像は、切り出したクリップと試合の軽い版だけ。元の試合映像は、準備ができていなくても使わない
 *   - プレーブックの「コーチだけ」の行と、見られない映像の題名は入れない（画面で隠すのではなく、ファイルに入れない）
 *   - bundles[].items[].src の形は今の選手ページ（src/share.js）と同じ。番号への置き換え・壊れた映像の確認をそのまま使う
 */
(function (root) {
  const node = typeof module === 'object' && module.exports;
  const SH = node ? require('./share.js') : root.KFRShare;
  const KM = node ? require('./marks.js') : root.KFRMarks;
  const PB = node ? require('./pbcore.js') : root.KFRPlaybook;
  const PC = node ? require('./playcore.js') : root.KFRPlayCore;
  const PAGE = 'site';                                     // 視聴記録の page と、公開用のファイルの名前
  /**
   * 公開する中身の形式の版。古い版の build では作れない中身（新しい種類の行・図など）を足すときは、必ず上げる。
   * 公開のたびに記録（playerSite.pubFmt）と公開用ファイル（fmt）に残し、自分より新しい形式で公開されていたら
   * 古い版では「選手に反映する」を止める（中身が消える事故を防ぐ。src/siteadmin.js）。項目を足すだけの記録の変更とは別
   */
  const FORMAT = 4;
  const KINDS = ['book', 'playlist', 'game'];
  const num = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
  const isPrivate = (x) => !!x && x.visibility === 'private';
  const itemId = (kind, id) => `${kind}:${id}`;
  const parseId = (s) => { const i = String(s).indexOf(':'); return { kind: String(s).slice(0, i), id: String(s).slice(i + 1) }; };
  const siteOf = (db) => (db.playerSite || []).find((x) => x.id === 'main') || {};
  /**
   * 今の版で「選手に反映する」をしてよいか。最後に公開した形式（pubFmt）が自分の FORMAT より新しければ止める。
   * pubFmt がない記録（この仕組みより前に公開したもの）は止めない。→ { ok, published }（published = 記録にある形式の版）
   */
  function publishGuard(site, format = FORMAT) {
    const published = num(site && site.pubFmt);
    return { ok: !(published > num(format)), published };
  }
  /** 公開用のファイルの場所（選手ページ/site[-<作り直した回数>].json） */
  const fileRel = (site) => SH.pageFileRel({ id: PAGE, gen: site && site.gen });

  /** プレイリストの行（中のクリップの重なり・行にないクリップを整えたもの） */
  function rowsOf(pl, newId = () => '') {
    if (!pl) return [];
    const items = (pl.items || []).filter((id, i, a) => a.indexOf(id) === i);
    const inItems = new Set(items);
    const seen = new Set();
    const rows = (Array.isArray(pl.rows) && pl.rows.length ? pl.rows : [{ id: 'r0', name: 'クリップ' }]).map((r) => ({
      id: r.id || newId(), name: r.name || '', color: r.color || '', showTitle: !!r.showTitle,
      items: (r.items || []).filter((id) => inItems.has(id) && !seen.has(id) && seen.add(id)),
    }));
    const rest = items.filter((id) => !seen.has(id));
    if (rest.length) rows[rows.length - 1].items.push(...rest);
    return rows;
  }

  /** 見せる設定のもの（並び順）。obj がないもの（消えた・この人には見えない）は出さない */
  function shown(db, kind) {
    const list = kind === 'book' ? db.playbooks : kind === 'game' ? db.games : db.playlists;
    const by = new Map((list || []).map((x) => [x.id, x]));
    return (db.siteItems || []).filter((x) => x.on && parseId(x.id).kind === kind)
      .map((x) => ({ id: x.id, order: num(x.order), at: num(x.createdAt), obj: by.get(parseId(x.id).id) }))
      .filter((x) => x.obj).sort((a, b) => a.order - b.order || a.at - b.at || (a.id < b.id ? -1 : 1));
  }
  /**
   * ids のうち、選手に見せているもの（まだ反映していない「見せる設定」も含む）。coll は clips・playlists・playbooks。
   * 選手サイト（見せるプレイリスト・冊と、その中で使っているもの）と、選手ページのまとめ（下書きを除く）を見る
   */
  function shownToPlayers(db, coll, ids) {
    const books = shown(db, 'book').map((x) => x.obj.id);
    if (coll === 'playbooks') return ids.filter((id) => books.includes(id));
    const media = books.flatMap((id) => mediaIn(PB.forPlayers(bookRows(db, id))));
    const pls = new Set([...shown(db, 'playlist').map((x) => x.obj.id), ...media.filter((m) => m.k === 'playlist').map((m) => m.id)]);
    if (coll === 'playlists') return ids.filter((id) => pls.has(id));
    const site = new Set(media.filter((m) => m.k === 'clip').map((m) => m.id));
    for (const p of db.playlists || []) if (pls.has(p.id) && !isPrivate(p)) for (const id of p.items || []) site.add(id);
    const sent = new Set((db.shares || []).filter((s) => !s.draft).flatMap((s) => s.items || []).filter((i) => i.k === 'clip').map((i) => i.id));
    const clips = new Map((db.clips || []).map((c) => [c.id, c]));
    return ids.filter((id) => sent.has(id) || (site.has(id) && !isPrivate(clips.get(id)))); // 「自分だけ」のクリップは選手サイトに出ない
  }
  /** 並べ替え: ids の i 番目を to 番目へ動かしたときに、書き直す { id, order } */
  function reorder(list, i, to) {
    if (i < 0 || to < 0 || i >= list.length || to >= list.length) return [];
    const ids = list.map((x) => x.id); ids.splice(to, 0, ids.splice(i, 1)[0]);
    const was = new Map(list.map((x) => [x.id, x.order]));
    return ids.map((id, n) => ({ id, order: n })).filter((x) => was.get(x.id) !== x.order);
  }

  // ------------------------------------------------------------ プレーブック
  const TOP = 'top'; // 最初の見出しより前の行
  const UNDECIDED = /[（(]未定[）)]/g;
  /** 選手に出す行が指している映像（行と、文字に付けたもの） */
  const mediaIn = (rows) => rows.flatMap((b) => (PB.isMedia(b) ? [PB.mediaOf(b)] : PB.linksOf(b)));
  const bookRows = (db, id) => PB.blocksOf(db.pbBlocks, id);
  /**
   * 冊を、選手に出す形にする → { doc, items, out }。itemOf(クリップID, 見出しのID): 選手に出せるなら items の1件（なければ null）
   *   doc:   [{ t: 'h', id, lv, text } | { t: 'p', text, li?, i? } | { t: 'v', k, title, m }]。文字の映像は links: [{ s, e, title, m }]、付いていた文字がないものは more
   *   m:     items の key の並び（まだ準備中の映像は items にないので、画面で外す）。n: プレイリストの行の名前（2行以上のとき）
   *   key:   book:<冊>:<見出し>:<クリップ>。見出しごとに「見た」を数えるので、同じクリップでも見出しが違えば別の1件（映像のファイルは1つ）。最初の見出しより前は top
   *   out:   出せない映像の数（消えた・「自分だけ」・映像がない）
   */
  function bookDoc(db, id, itemOf, prefix, clipTitle = (c) => c.title || 'クリップ') {
    const plays = new Map((db.plays || []).map((p) => [p.id, p]));
    const clips = new Map((db.clips || []).map((c) => [c.id, c]));
    const pls = new Map((db.playlists || []).map((p) => [p.id, p])), items = new Map(); let out = 0, head = TOP;
    const add = (cid) => { const it = itemOf(cid, head); if (!it) { out++; return ''; } items.set(it.key, it); return it.key; };
    const ref = (m) => {
      if (m.k === 'reel') { const p = PB.parseReelUrl(m.url); return p ? { k: 'reel', title: m.title || 'Instagram リール', url: p.url, embed: p.embed } : null; }
      if (m.k === 'play') { // プレーボードの図。出す冊に置いた分だけ、図の中身を公開用のファイルに入れる。m は「見た」を数える印
        const rec = plays.get(m.id); if (!rec) { out++; return null; }
        const board = PC.toBoard(rec);
        return { k: 'play', title: rec.title || m.title || 'プレーの図', m: [`${prefix}:${head}:play:${m.id}`], board: { settings: board.settings, data: board.data } };
      }
      if (m.k === 'clip') {
        const c = clips.get(m.id);
        const r = c && PB.clipReel(c);
        if (r && !isPrivate(c)) return { k: 'reel', title: clipTitle(c), ...(c.note ? { note: c.note } : {}), url: r.url, embed: r.embed };
        const key = add(m.id); return key ? { k: 'clip', title: items.get(key).title, m: [key] } : null;
      }
      const pl = pls.get(m.id); if (!pl || isPrivate(pl)) { out++; return null; }
      const got = rowsOf(pl).flatMap((r) => r.items.map((cid) => ({ key: add(cid), n: r.name }))).filter((x) => x.key);
      if (!got.length) return null;
      return { k: 'playlist', title: pl.name || '', m: got.map((x) => x.key), ...(new Set(got.map((x) => x.n)).size > 1 ? { n: got.map((x) => x.n) } : {}) };
    };
    const doc = [], rows = PB.forPlayers(bookRows(db, id)), markers = PB.listMarkers(rows);
    for (const b of rows) {
      if (PB.isHead(b)) head = b.id;
      if (PB.isMedia(b)) { const r = ref(PB.mediaOf(b)); if (r) doc.push({ t: 'v', ...r, ...(PB.indentOf(b) ? { i: PB.indentOf(b) } : {}) }); continue; }
      const text = b.text || '', at = PB.locate(text, PB.linksOf(b));
      const links = at.on.map(({ l, s, e }) => { const r = ref(l); return r && { s, e, ...r }; }).filter(Boolean), more = at.lost.map(ref).filter(Boolean);
      const lk = PB.listOf(b), lm = markers.get(b.id) || '', st = PB.stylesOf(b);
      doc.push({ ...(PB.isHead(b) ? { t: 'h', id: b.id, lv: PB.lvOf(b), ...(lm ? { lm } : {}) } : { t: 'p', ...(lk ? { li: lk === 'ol' ? 2 : 1 } : {}), ...(lm ? { lm } : {}), ...(PB.indentOf(b) ? { i: PB.indentOf(b) } : {}) }), text, ...(st.length ? { st } : {}), ...(links.length ? { links } : {}), ...(more.length ? { more } : {}) });
    }
    return { doc, items: [...items.values()], out };
  }
  /**
   * 冊の中の、「見た」を数える見出し → [{ id, i, title, keys, video }]。webapp/p.js の sections と同じ決まり（直すときは両方。test で同じ結果か確かめる）
   *   - 見出しのすぐ下（次の見出しまで）に映像があれば、keys はその映像の全部。なければ「表示した」の印 book:<冊>:<見出し>:read
   *   - 中に見出しがあるだけの見出し（本文も映像もない）と、何も書いていない見出しは数えない
   *   - 見出しに番号がない形（v2.15.0 で公開したもの）は数えられないので []
   */
  function sections(bid, doc) {
    const out = [], uniq = (l) => l.filter((x, n) => l.indexOf(x) === n);
    let cur = { id: TOP, i: -1, lv: 0, title: '', m: [], body: false, sub: true };
    const push = () => { if (cur.m.length || cur.body || (!cur.sub && cur.title)) { const m = uniq(cur.m); out.push({ id: cur.id, i: cur.i, title: cur.title, video: m.length > 0, keys: m.length ? m : [`${bid}:${cur.id}:read`] }); } };
    for (let i = 0; i < doc.length; i++) {
      const r = doc[i];
      if (r.t === 'h') {
        if (!r.id) return [];
        if (r.lv > cur.lv) cur.sub = true;
        push(); cur = { id: r.id, i, lv: r.lv, title: (r.text || '').trim(), m: [], body: false, sub: false };
      } else if ((r.t === 'p' && (r.text || '').trim()) || (r.t === 'v' && r.k === 'reel')) cur.body = true;
      cur.m.push(...(r.m || []), ...(r.links || []).flatMap((l) => l.m || []), ...(r.more || []).flatMap((l) => l.m || []));
    }
    push();
    return out;
  }
  /** コーチの画面に出す数: 選手に出す行・「コーチだけ」の行・「（未定）」の所 */
  function bookInfo(db, id) {
    const all = bookRows(db, id), rows = PB.forPlayers(all);
    return { rows: rows.length, coach: PB.hiddenIds(all).size, undecided: rows.reduce((n, b) => n + ((b.text || '').match(UNDECIDED) || []).length, 0) };
  }

  /**
   * 公開用のファイルの中身と、そこで使う映像の作り方。
   * only: この冊だけを作る（「選手の見え方」。見せる設定でなくてもよい）→ { bundle, out }
   * media: { <src>: { type: 'cut'|'lite', id, gameId, rel, start, end, duration, title } }（src がまだなければ、これで作る）
   */
  function build(db, { clipTitle = (c) => c.title || 'クリップ', track = null, now = Date.now(), only = null } = {}) {
    const site = siteOf(db);
    const games = new Map((db.games || []).map((g) => [g.id, g]));
    const clips = new Map((db.clips || []).map((c) => [c.id, c]));
    const videoOf = (g) => SH.gameMediaRel(g, false);
    const media = {};
    const bundles = [];
    const clipItem = (c, key, extra) => {
      const r = PB.clipReel(c);
      if (r) return { key, kind: 'reel', title: clipTitle(c), note: c.note || '', url: r.url, embed: r.embed, ...extra };
      const src = SH.cutRel(c); const title = clipTitle(c); const marks = KM ? KM.forShare(c, true) : [];
      media[src] = { type: 'cut', id: c.id, gameId: c.gameId, rel: videoOf(games.get(c.gameId)), start: num(c.start), end: num(c.end), title };
      return { key, kind: 'clip', title, note: c.note || '', src, s: 0, e: Math.max(0.1, num(c.end) - num(c.start)), ...extra, ...(marks.length ? { marks } : {}) };
    };
    const usable = (c) => c && !isPrivate(c) && (!!PB.clipReel(c) || !!videoOf(games.get(c.gameId)));
    const outs = {};
    for (const { id, obj: bk } of only ? [{ id: itemId('book', only.id), obj: only }] : shown(db, 'book')) {
      const { doc, items, out } = bookDoc(db, bk.id, (cid, head) => { const c = clips.get(cid); return usable(c) ? clipItem(c, `${id}:${head}:${cid}`) : null; }, id, clipTitle);
      outs[id] = out;
      if (doc.length) bundles.push({ id, kind: 'book', cat: bk.kind === 'stock' ? 'stock' : 'base', title: bk.name || '', items, doc });
    }
    if (only) return { bundle: bundles[0] || null, out: outs[itemId('book', only.id)] };
    for (const { id, obj: pl } of shown(db, 'playlist')) {
      if (isPrivate(pl)) continue;
      const rows = []; const items = [];
      for (const r of rowsOf(pl)) {
        const got = r.items.map((cid) => clips.get(cid)).filter(usable);
        if (!got.length) continue;
        rows.push({ name: r.name });
        for (const c of got) items.push(clipItem(c, `${id}:${c.id}`, { r: rows.length - 1 }));
      }
      if (items.length) bundles.push({ id, kind: 'playlist', title: pl.name || '', rows, items });
    }
    for (const { id, obj: g } of shown(db, 'game')) {
      const rel = videoOf(g); const lite = g.shareLite && g.shareLite.state === 'ready' && g.shareLite.rel;
      if (!rel && !lite) continue;
      const src = lite || `${SH.SHARE_DIR}/${g.id}-720p.mp4`; const title = g.title || '試合'; const skip = SH.skipOf(g);
      media[src] = { type: 'lite', id: g.id, gameId: g.id, rel, duration: num(g.duration), title };
      bundles.push({ id, kind: 'game', title, date: g.date || '', items: [{ key: id, kind: 'game', title, note: '', src, s: 0, e: num(g.duration) || null, ...(skip.length ? { skip } : {}) }] });
    }
    const roster = SH.cleanRoster(site.roster);
    const tr = track && track.form && roster.length ? { u: track.form, f: track.f, p: PAGE } : null;
    return { payload: { app: 'kfr-site', v: 1, fmt: FORMAT, name: site.name || '', updatedAt: now, bundles, ...(tr ? { roster, track: tr } : {}) }, media, outs };
  }

  /** 見せるプレイリスト・プレーブックの中の、自分の「自分だけ」のもの（db には自分のものしか入っていない）。only・books: 調べるもの（なければ見せる設定のもの全部） */
  function privates(db, only, books) {
    const clips = new Map((db.clips || []).map((c) => [c.id, c])), by = new Map((db.playlists || []).map((p) => [p.id, p]));
    const refs = (books || (only ? [] : shown(db, 'book').map((x) => x.obj))).flatMap((b) => mediaIn(PB.forPlayers(bookRows(db, b.id))));
    const pls = [...new Set([...(only || (books ? [] : shown(db, 'playlist').map((x) => x.obj))), ...refs.filter((m) => m.k === 'playlist').map((m) => by.get(m.id)).filter(Boolean)])];
    return { playlists: pls.filter(isPrivate), clips: [...new Set([...pls.flatMap((p) => p.items || []), ...refs.filter((m) => m.k === 'clip').map((m) => m.id)])].map((id) => clips.get(id)).filter(isPrivate) };
  }

  /** 視聴状況の表: 名前 × プレーブック・プレイリスト。記録の page は 'site'、bundle は playlist:<ID> など、clip は playlist:<ID>:<クリップID> など。
   *  プレーブックは見出しで数える: 列に secs（sections）、マスに secs（見出しごとに見たか）が付き、seen・total は見出しの数。数える見出しがない冊は、開いたら「見た」 */
  function table(records, payload, roster) {
    const cols = payload.bundles.filter((b) => b.kind === 'playlist' || b.kind === 'book').map((b) => {
      const secs = b.kind === 'book' ? sections(b.id, b.doc) : null;
      const rows = SH.viewStats(records, { pageId: PAGE, bundleId: b.id, clipKeys: secs ? secs.flatMap((s) => s.keys) : b.items.map((x) => x.key), roster }).rows;
      return { id: b.id, kind: b.kind, title: b.title, items: b.items, secs, rows: !secs ? rows : rows.map((r) => {
        const un = new Set(r.unseen), got = secs.map((s) => s.keys.every((k) => !un.has(k)));
        return { ...r, clips: r.seen, secs: got, seen: got.filter(Boolean).length, total: secs.length, done: secs.length ? got.every(Boolean) : r.opens > 0 };
      }) };
    });
    return { cols, names: SH.cleanRoster(roster).map((name, i) => ({ name, cells: cols.map((c) => c.rows[i]), done: cols.every((c) => c.rows[i].done) })) };
  }

  /** 選手1人の状態区分（0: 未開封 / 1: 途中 / 2: 全部見た）。colIdx < 0 は全対象 */
  function statusRank(n, colIdx) {
    if (colIdx >= 0) {
      const c = n.cells[colIdx];
      if (!c) return 0;
      return c.done ? 2 : (c.opens > 0 || c.seen > 0 || c.clips > 0) ? 1 : 0;
    }
    if (n.done) return 2;
    return n.cells.some((c) => c.done || c.opens > 0 || c.seen > 0 || c.clips > 0) ? 1 : 0;
  }
  /** 視聴状況の表の全体サマリー（選択中の列または全体） */
  function tableSummary(t, colIdx = -1) {
    const names = (t && t.names) || [];
    let done = 0; let mid = 0; let unopened = 0;
    for (const n of names) {
      const r = statusRank(n, colIdx);
      if (r === 2) done++; else if (r === 1) mid++; else unopened++;
    }
    const total = names.length;
    return { total, done, mid, unopened, pct: total ? Math.round((done / total) * 100) : 0 };
  }
  /** 視聴状況の表の並べ替え（'roster': 名簿の順 / 'unseen': 未開封→途中→全部見た。同区分内は名簿の順） */
  function sortTableNames(names, colIdx = -1, mode = 'roster') {
    const list = (names || []).slice();
    if (mode !== 'unseen') return list;
    return list.map((n, idx) => ({ n, idx, r: statusRank(n, colIdx) }))
      .sort((a, b) => a.r - b.r || a.idx - b.idx)
      .map((x) => x.n);
  }
  /** 「選手に反映する」前のチェック要約（選手に出る件数と、反映前に確認したい注意点） */
  function publishChecklist(db, opts = {}) {
    const { payload, outs } = build(db, opts);
    const bundles = payload.bundles || [];
    const counts = {
      book: bundles.filter((b) => b.kind === 'book').length,
      playlist: bundles.filter((b) => b.kind === 'playlist').length,
      game: bundles.filter((b) => b.kind === 'game').length,
      total: bundles.length,
    };
    const books = shown(db, 'book');
    const playlists = shown(db, 'playlist');
    const games = shown(db, 'game');
    const selected = { book: books.length, playlist: playlists.length, game: games.length, total: books.length + playlists.length + games.length };
    const issues = [];
    const p = privates(db);
    if (p.playlists.length || p.clips.length) {
      const parts = [p.playlists.length ? `プレイリスト ${p.playlists.length}件` : '', p.clips.length ? `クリップ ${p.clips.length}本` : ''].filter(Boolean).join('・');
      issues.push({ kind: 'private', text: `「自分だけ」の${parts}が入っています（反映のときに「全員に公開」に変えるか聞きます）` });
    }
    const und = books.reduce((a, x) => a + bookInfo(db, x.obj.id).undecided, 0);
    if (und) issues.push({ kind: 'undecided', text: `プレーブックに「（未定）」が ${und}か所 あります` });
    const emptyBooks = books.filter((x) => !bookInfo(db, x.obj.id).rows).length;
    if (emptyBooks) issues.push({ kind: 'emptyBook', text: `選手に出る行がないプレーブックが ${emptyBooks}冊 あります（選手には出ません）` });
    const missingMedia = Object.values(outs || {}).reduce((a, n) => a + (n || 0), 0);
    if (missingMedia) issues.push({ kind: 'missingBookMedia', text: `プレーブック内に見られない映像が ${missingMedia}本 あります（選手には出ません）` });
    const pubIds = new Set(bundles.map((b) => b.id));
    const emptyPls = playlists.filter((x) => !pubIds.has(x.id)).length;
    if (emptyPls) issues.push({ kind: 'emptyPlaylist', text: `選手に出せるクリップがないプレイリストが ${emptyPls}件 あります` });
    let needLite = 0; let noVideo = 0;
    for (const x of games) {
      const g = x.obj;
      const hasLite = !!(g.shareLite && g.shareLite.state === 'ready' && g.shareLite.rel);
      const hasOrig = !!SH.gameMediaRel(g, false);
      if (!hasLite && hasOrig) needLite++;
      else if (!hasLite && !hasOrig) noVideo++;
    }
    if (needLite) issues.push({ kind: 'needLite', text: `軽い版をこれから作る試合が ${needLite}本 あります（できるまで選手には出ません）` });
    if (noVideo) issues.push({ kind: 'noVideo', text: `映像がまだない試合が ${noVideo}本 あります（選手には出ません）` });
    return { counts, selected, issues };
  }

  const KFRSite = { PAGE, KINDS, FORMAT, itemId, parseId, siteOf, publishGuard, fileRel, rowsOf, shown, shownToPlayers, reorder, build, bookInfo, sections, privates, table, tableSummary, sortTableNames, publishChecklist };
  if (node) module.exports = KFRSite; else root.KFRSite = KFRSite;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.38.0-web-20261231-233854 */

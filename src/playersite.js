'use strict';
/*
 * 選手サイト（1つのリンクで、見せるものを全部ならべる選手向けの画面）の、画面に関係しない部分。
 * 画面（src/siteadmin.js）と自動テスト（test/playersite.test.js）で同じものを使う。決まりは docs/データ仕様書.md 11.5
 *
 *   playerSite/main: { name, roster, fileId, gen, publishedAt, pubHash, pubWait } … サイトは1つだけ
 *   siteItems/<種類>:<ID>: { on, order }  … 見せるもの1つに1件（playlist:<ID>・game:<ID>）
 *
 * 公開用のファイル（app: 'kfr-site'）の中身を作る。入れるのは on のものだけ。
 *   - 「自分だけ」のプレイリスト・クリップは入れない（作った人が更新を押しても。だれが押しても同じ中身になるように）
 *   - 映像は、切り出したクリップと試合の軽い版だけ。元の試合映像は、準備ができていなくても使わない
 *   - bundles[].items[].src の形は今の選手ページ（src/share.js）と同じ。番号への置き換え・壊れた映像の確認をそのまま使う
 */
(function (root) {
  const node = typeof module === 'object' && module.exports;
  const SH = node ? require('./share.js') : root.KFRShare;
  const KM = node ? require('./marks.js') : root.KFRMarks;
  const PAGE = 'site';                                     // 視聴記録の page と、公開用のファイルの名前
  const KINDS = ['playlist', 'game'];
  const num = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
  const isPrivate = (x) => !!x && x.visibility === 'private';
  const itemId = (kind, id) => `${kind}:${id}`;
  const parseId = (s) => { const i = String(s).indexOf(':'); return { kind: String(s).slice(0, i), id: String(s).slice(i + 1) }; };
  const siteOf = (db) => (db.playerSite || []).find((x) => x.id === 'main') || {};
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
    const list = kind === 'game' ? db.games : db.playlists;
    const by = new Map((list || []).map((x) => [x.id, x]));
    return (db.siteItems || []).filter((x) => x.on && parseId(x.id).kind === kind)
      .map((x) => ({ id: x.id, order: num(x.order), at: num(x.createdAt), obj: by.get(parseId(x.id).id) }))
      .filter((x) => x.obj).sort((a, b) => a.order - b.order || a.at - b.at || (a.id < b.id ? -1 : 1));
  }
  /** 並べ替え: ids の i 番目を to 番目へ動かしたときに、書き直す { id, order } */
  function reorder(list, i, to) {
    if (i < 0 || to < 0 || i >= list.length || to >= list.length) return [];
    const ids = list.map((x) => x.id); ids.splice(to, 0, ids.splice(i, 1)[0]);
    const was = new Map(list.map((x) => [x.id, x.order]));
    return ids.map((id, n) => ({ id, order: n })).filter((x) => was.get(x.id) !== x.order);
  }

  /**
   * 公開用のファイルの中身と、そこで使う映像の作り方。
   * media: { <src>: { type: 'cut'|'lite', id, gameId, rel, start, end, duration, title } }（src がまだなければ、これで作る）
   */
  function build(db, { clipTitle = (c) => c.title || 'クリップ', track = null, now = Date.now() } = {}) {
    const site = siteOf(db);
    const games = new Map((db.games || []).map((g) => [g.id, g]));
    const clips = new Map((db.clips || []).map((c) => [c.id, c]));
    const videoOf = (g) => SH.gameMediaRel(g, false);
    const media = {};
    const bundles = [];
    for (const { id, obj: pl } of shown(db, 'playlist')) {
      if (isPrivate(pl)) continue;
      const rows = []; const items = [];
      for (const r of rowsOf(pl)) {
        const got = r.items.map((cid) => clips.get(cid)).filter((c) => c && !isPrivate(c) && videoOf(games.get(c.gameId)));
        if (!got.length) continue;
        rows.push({ name: r.name });
        for (const c of got) {
          const src = SH.cutRel(c); const title = clipTitle(c); const marks = KM ? KM.forShare(c, true) : [];
          media[src] = { type: 'cut', id: c.id, gameId: c.gameId, rel: videoOf(games.get(c.gameId)), start: num(c.start), end: num(c.end), title };
          items.push({ key: `${id}:${c.id}`, kind: 'clip', title, note: c.note || '', src, s: 0, e: Math.max(0.1, num(c.end) - num(c.start)), r: rows.length - 1, ...(marks.length ? { marks } : {}) });
        }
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
    return { payload: { app: 'kfr-site', v: 1, name: site.name || '', updatedAt: now, bundles, ...(tr ? { roster, track: tr } : {}) }, media };
  }

  /** 見せるプレイリストの中の、自分の「自分だけ」のもの（db には自分のものしか入っていない）。only: 調べるプレイリスト（なければ見せる設定のもの全部） */
  function privates(db, only) {
    const clips = new Map((db.clips || []).map((c) => [c.id, c]));
    const pls = only || shown(db, 'playlist').map((x) => x.obj);
    return { playlists: pls.filter(isPrivate), clips: [...new Set(pls.flatMap((p) => p.items || []))].map((id) => clips.get(id)).filter(isPrivate) };
  }

  /** 視聴状況の表: 名前 × プレイリスト。記録の page は 'site'、bundle は playlist:<ID>、clip は playlist:<ID>:<クリップID> */
  function table(records, payload, roster) {
    const cols = payload.bundles.filter((b) => b.kind === 'playlist').map((b) => ({ id: b.id, title: b.title, items: b.items,
      rows: SH.viewStats(records, { pageId: PAGE, bundleId: b.id, clipKeys: b.items.map((x) => x.key), roster }).rows }));
    return { cols, names: SH.cleanRoster(roster).map((name, i) => ({ name, cells: cols.map((c) => c.rows[i]), done: cols.every((c) => c.rows[i].done) })) };
  }

  const KFRSite = { PAGE, KINDS, itemId, parseId, siteOf, fileRel, rowsOf, shown, reorder, build, privates, table };
  if (node) module.exports = KFRSite; else root.KFRSite = KFRSite;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.12.0-web-20261227-213625 */

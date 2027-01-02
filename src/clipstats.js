'use strict';
/*
 * クリップの集計表（画面に関係しない部分。src/clips.js とテストで共有）
 * 記録は何も書かず、今見えているクリップから毎回数える。決まりはデータ仕様書 5.10
 *  - コード・ラベルは「名前」でまとめる（リストやセットが違っても、同じ名前なら同じ行・列）
 *  - 1本に同じグループのラベルがいくつもあれば、それぞれの行・列に数える。合計では1本
 *  - 成功・失敗の名前は、ライブコーディングの集計（src/livecore.js SHOT_NAMES）と同じ
 */
(function (root) {
  const MADE = '成功'; const MISSED = '失敗';
  const PERIODS = ['1Q', '2Q', '3Q', '4Q', 'OT'];
  const NONE = '';      // その軸の値がないクリップの行・列
  const TOTAL = null;   // 合計の行・列
  const uniq = (a) => [...new Set(a)];
  const nm = (x) => String((x && x.name) || '').trim();
  const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0) || nm(a).localeCompare(nm(b), 'ja');

  /** 複製されたクリップの、一番もとの ID */
  function rootOf(c, byId) {
    const seen = new Set([c.id]);
    let id = c.id; let cur = c;
    while (cur && cur.copiedFrom && !seen.has(cur.copiedFrom)) { id = cur.copiedFrom; seen.add(id); cur = byId.get(id); }
    return id;
  }
  /** 同じクリップの複製を1本にまとめる。もとのクリップがあればそれ、なければ一番早く作ったもの。all はたどるための全クリップ */
  function withoutCopies(clips, all = clips) {
    const byId = new Map(all.map((c) => [c.id, c]));
    const keep = new Map();
    for (const c of clips) {
      const r = rootOf(c, byId); const k = keep.get(r);
      if (!k || c.id === r || (k.id !== r && (c.createdAt || 0) < (k.createdAt || 0))) keep.set(r, c);
    }
    const ok = new Set([...keep.values()].map((c) => c.id));
    return clips.filter((c) => ok.has(c.id));
  }
  /** 2人以上が記録した試合の数（同じプレーを2回数えているかもしれない） */
  function sharedGames(clips) {
    const who = new Map();
    for (const c of clips) {
      if (!c.gameId) continue;
      if (!who.has(c.gameId)) who.set(c.gameId, new Set());
      who.get(c.gameId).add(c.createdBy || '');
    }
    return [...who.values()].filter((s) => s.size > 1).length;
  }

  /**
   * 縦・横に選べるもの。of(クリップ) は値の一覧（空なら「なし」）、sort は行・列の並び、name は見出し
   * db: { codes, labels, labelGroups, games }、teamOf: クリップのチーム名、gameName: 試合の見出し
   */
  function axes(db, { teamOf, gameName }) {
    const codes = new Map(db.codes.map((c) => [c.id, c]));
    const labels = new Map(db.labels.map((l) => [l.id, l]));
    const games = new Map(db.games.map((g) => [g.id, g]));
    const rank = (names) => { const m = new Map(); names.forEach((n, i) => { if (!m.has(n)) m.set(n, i); }); return (a, b) => (m.get(a) ?? 1e9) - (m.get(b) ?? 1e9) || a.localeCompare(b, 'ja'); };
    const same = (v) => v;
    const out = [
      { id: 'code', label: 'コード', of: (c) => [nm(codes.get(c.codeId))], sort: rank([...db.codes].sort(byOrder).map(nm)), name: same },
      { id: 'team', label: 'チーム', of: (c) => [teamOf(c) || ''], sort: (a, b) => a.localeCompare(b, 'ja'), name: same },
      { id: 'period', label: '期', of: (c) => [c.period || ''], sort: rank(PERIODS), name: same },
      { id: 'game', label: '試合', of: (c) => [games.has(c.gameId) ? c.gameId : ''], name: (id) => gameName(games.get(id)),
        sort: (a, b) => String(games.get(b).date || '').localeCompare(String(games.get(a).date || '')) || gameName(games.get(a)).localeCompare(gameName(games.get(b)), 'ja') },
    ];
    const groupName = new Map(db.labelGroups.map((g) => [g.id, nm(g)]));
    for (const g of uniq([...db.labelGroups].sort(byOrder).map(nm).filter(Boolean))) {
      const mine = [...db.labels].sort(byOrder).filter((l) => groupName.get(l.groupId) === g);
      const ids = new Set(mine.map((l) => l.id));
      const names = mine.map(nm);
      out.push({ id: 'lg:' + g, label: g, result: names.includes(MADE) || names.includes(MISSED),
        of: (c) => (c.labels || []).filter((id) => ids.has(id)).map((id) => nm(labels.get(id))), sort: rank(names), name: same });
    }
    return out.map((a) => ({ ...a, of: (c) => uniq(a.of(c).filter(Boolean)) }));
  }

  /** 縦 row・横 col（axes の1つ。null なら合計だけ）で数える */
  function pivot(clips, row, col, labels) {
    const madeIds = new Set(labels.filter((l) => nm(l) === MADE).map((l) => l.id));
    const missIds = new Set(labels.filter((l) => nm(l) === MISSED).map((l) => l.id));
    const cells = new Map();
    const key = (r, c) => JSON.stringify([r, c]);
    const used = [new Set(), new Set()];
    for (const c of clips) {
      const has = (set) => (c.labels || []).some((id) => set.has(id));
      const made = has(madeIds); const missed = !made && has(missIds);
      const at = [row, col].map((a, i) => { if (!a) return [TOTAL]; const v = a.of(c); const l = v.length ? v : [NONE]; l.forEach((x) => used[i].add(x)); return [...l, TOTAL]; });
      for (const r of at[0]) for (const k of at[1]) {
        const id = key(r, k);
        if (!cells.has(id)) cells.set(id, { n: 0, made: 0, missed: 0, ids: [] });
        const x = cells.get(id);
        x.n += 1; if (made) x.made += 1; if (missed) x.missed += 1; x.ids.push(c.id);
      }
    }
    const heads = (a, s) => [...[...s].filter((v) => v !== NONE).sort(a ? a.sort : undefined), ...(s.has(NONE) ? [NONE] : [])];
    return {
      rows: heads(row, used[0]), cols: heads(col, used[1]),
      cell: (r, c) => cells.get(key(r, c)) || { n: 0, made: 0, missed: 0, ids: [] },
      /** 成功率を出す意味があるか（「成功」の列の中の成功率は、いつも100%なので出さない） */
      rated: (r, c) => !((row && row.result && r !== TOTAL) || (col && col.result && c !== TOTAL)),
    };
  }
  const rate = (x) => (x.made + x.missed ? Math.round((x.made / (x.made + x.missed)) * 100) : null);

  /** 絞り込みの欄に出す本数を、全部のクリップを1回見るだけで数える。teamOf: クリップのチーム名、singles: アップロードしたクリップの入れ物（試合）の番号 */
  function tally(clips, { teamOf, singles = new Set() }) {
    const t = { vis: new Map(), owner: new Map(), game: new Map(), code: new Map(), team: new Map(), label: new Map(), single: 0, instagram: 0 };
    const add = (m, k) => m.set(k, (m.get(k) || 0) + 1);
    for (const c of clips) {
      add(t.vis, c.visibility || 'all'); add(t.owner, c.createdBy || ''); add(t.game, c.gameId); add(t.code, c.codeId || '');
      if (singles.has(c.gameId)) t.single += 1;
      if (c && c.reelUrl) t.instagram += 1;
      const team = teamOf(c); if (team) add(t.team, team);
      for (const id of new Set(c.labels || [])) add(t.label, id);
    }
    return t;
  }

  /** 集計表のマス1つの説明文（ツールチップ・読み上げ用） */
  function cellSummary(rowName, colName, x, pct) {
    const head = [rowName, colName].filter(Boolean).join(' × ') || '合計';
    const rateTxt = pct === null || pct === undefined ? '' : `・成功率 ${pct}%（${x.made}/${x.made + x.missed}）`;
    return `${head}: ${x.n}本${rateTxt}。押すと続けて再生`;
  }

  const KFRClipStats = { tally, NONE, TOTAL, withoutCopies, sharedGames, axes, pivot, rate, cellSummary };
  if (typeof module === 'object' && module.exports) module.exports = KFRClipStats;
  else root.KFRClipStats = KFRClipStats;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.41.0-web-20270103-004446 */

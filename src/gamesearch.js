'use strict';
/*
 * 試合映像の一覧の、キーワード検索と並べ替えと、追加する映像の日付（画面に関係しない部分。src/library.js・main.js・webapp/host.js とテストで共有）
 */
(function (root) {
  /** 全角・半角、大文字・小文字、ひらがな・カタカナの違いをなくす */
  const norm = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  const words = (q) => norm(q).split(/\s+/).filter(Boolean);
  /** 入れた言葉がすべて入っているかを見る関数を作る（クリップ・プレイリストの一覧でも使う。言葉がなければ null）。parts は探す文字の一覧 */
  function finder(q) {
    const ws = words(q);
    if (!ws.length) return null;
    return (parts) => { const hay = norm(parts.filter(Boolean).join('\n')); return ws.every((w) => hay.includes(w)); };
  }
  /** 日付は「2026-12-22」「2026/12/22」「12/22」「12月22日」「05月03日」のどれでも探せるように */
  function dateWords(date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || '');
    if (!m) return [String(date || '')];
    return [date, `${m[1]}/${m[2]}/${m[3]}`, `${+m[1]}/${+m[2]}/${+m[3]}`, `${+m[1]}年${+m[2]}月${+m[3]}日`, `${m[1]}年${m[2]}月${m[3]}日`];
  }
  const ymd = (ms) => { const d = new Date(ms), z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; };
  /** 追加する映像の日付。ファイル名に日付（2026-12-20・20261220・2026年12月20日 など）があればそれ、なければファイルの日時（この端末の時刻の日付）。ない日・先の日付は使わない */
  function fileDate(name, ms, now = Date.now()) {
    const re = /(?:^|\D)(?:(20\d\d)([-_.])(\d{1,2})\2(\d{1,2})(?!\d)|(20\d\d)年(\d{1,2})月(\d{1,2})日|(20\d\d)(\d\d)(\d\d)(?:\d{6})?(?!\d))/g;
    for (const m of String(name || '').normalize('NFKC').matchAll(re)) {
      const y = +(m[1] || m[5] || m[8]), mo = +(m[3] || m[6] || m[9]), d = +(m[4] || m[7] || m[10]);
      const t = new Date(y, mo - 1, d);
      if (t.getMonth() === mo - 1 && t.getDate() === d && t.getTime() <= now) return ymd(t);
    }
    return ymd(ms || now);
  }
  /** この試合に、入れた言葉がすべて入っているか。extra は画面側で足す言葉（モード・チーム・追加した人の名前など） */
  function matches(g, q, extra = []) {
    const has = finder(q);
    return !has || has([g.title, g.opponent, g.series, g.memo, ...dateWords(g.date), ...(g.parts || []).map((p) => p && p.name), ...extra]);
  }

  const str = (a, b) => String(a || '').localeCompare(String(b || ''), 'ja', { numeric: true });
  /** 今の映像の大きさ（トリミングした部分を削除した後は、小さくなった大きさ） */
  const sizeOf = (g) => { const v = g.video || {}; return (Array.isArray(v.removed) && v.removed.length && v.size) || g.originalSize || v.size || 0; };
  /**
   * Google ドライブの映像が、記録より小さい（送り損ねて途中で切れている）か。st は teamSyncState の1つ分。
   * 送っている途中（uploaded でない）や、大きさが分からないときは言わない
   */
  const brokenVideo = (g, st) => {
    const v = (g && g.video) || {};
    return v.state === 'ready' && !!st && !!st.exists && !!st.uploaded && st.size > 0 && v.size > 0 && st.size < v.size;
  };
  // 列の見出しを押したときは [最初の向き, 反対の向き] を行き来する
  const SORTS = [
    ['date-desc', '日付（新しい順）'], ['date-asc', '日付（古い順）'],
    ['title', '名前（あいうえお順）'], ['title-desc', '名前（逆の順）'],
    ['added-desc', '追加した順（新しい順）'], ['added-asc', '追加した順（古い順）'],
    ['clips-desc', 'クリップの多い順'], ['clips-asc', 'クリップの少ない順'],
    ['dur-desc', '長い順'], ['dur-asc', '短い順'],
    ['size-desc', 'サイズの大きい順'], ['size-asc', 'サイズの小さい順'],
  ];
  const HEADS = { title: ['title', 'title-desc'], date: ['date-desc', 'date-asc'], dur: ['dur-desc', 'dur-asc'], size: ['size-desc', 'size-asc'], added: ['added-desc', 'added-asc'], clips: ['clips-desc', 'clips-asc'] };
  const nextSort = (col, cur) => (HEADS[col] ? (cur === HEADS[col][0] ? HEADS[col][1] : HEADS[col][0]) : cur);
  const sortLabel = (key) => (SORTS.find(([v]) => v === key) || SORTS[0])[1];
  /** 一覧で確認を促すべき試合（追加失敗・映像の途中切れ・元ファイルがなく再生不可） */
  function needsAttention(g, opts = {}) {
    if (!g) return false;
    const v = g.video || {};
    return v.state === 'failed' || !!opts.broken || (!!opts.hasLocalMissing && !opts.playable);
  }
  /** 試合の情報モーダルで変更があった項目だけを返す（変化がなければ null） */
  function gameEditPatch(g, vals) {
    if (!g || !vals) return null;
    const title = String(vals.title ?? '').trim() || g.title || '';
    const date = String(vals.date ?? '');
    const opponent = String(vals.opponent ?? '').trim();
    const memo = String(vals.memo ?? '');
    if (title === (g.title || '') && date === (g.date || '') && opponent === (g.opponent || '') && memo === (g.memo || '')) return null;
    return { id: g.id, title, date, opponent, memo };
  }
  function sort(games, key, counts = {}) {
    const byDate = (a, b) => String(b.date || '').localeCompare(String(a.date || '')) || (b.createdAt || 0) - (a.createdAt || 0);
    const num = (f) => (a, b) => f(b) - f(a) || 0;
    const added = num((g) => g.createdAt || 0), clips = num((g) => counts[g.id] || 0), dur = num((g) => g.duration || 0), size = num(sizeOf);
    const flip = (f) => (a, b) => -f(a, b);
    const then = (f) => (a, b) => f(a, b) || byDate(a, b);
    const title = (a, b) => str(a.title, b.title);
    const cmp = {
      'date-desc': byDate, 'date-asc': flip(byDate), title: then(title), 'title-desc': then(flip(title)), 'added-desc': added, 'added-asc': flip(added),
      'clips-desc': then(clips), 'clips-asc': then(flip(clips)), 'dur-desc': then(dur), 'dur-asc': then(flip(dur)), 'size-desc': then(size), 'size-asc': then(flip(size)),
    }[key] || byDate;
    return [...games].sort(cmp);
  }

  // 試合映像の一覧に出す項目（試合名・状態・ボタンはいつも出す）。[鍵, 名前, 列の幅px]。並びはこの順
  const LIB_COLS = [['date', '日付', 92], ['dur', '長さ', 64], ['added', '追加日', 92], ['clips', 'クリップの数', 88], ['size', 'サイズ', 80]];
  const LIB_COLS_DEFAULT = ['date', 'dur'];
  const libColOrder = (keys) => LIB_COLS.map(([k]) => k).filter((k) => keys.includes(k));
  /** 覚えた値（文字）から出す項目。ないときや壊れた値は既定 */
  function parseCols(raw) {
    let v = null;
    try { v = JSON.parse(raw); } catch (_) {}
    const ok = Array.isArray(v) && v.every((k) => LIB_COLS.some(([c]) => c === k));
    return ok ? libColOrder(v) : [...LIB_COLS_DEFAULT];
  }
  const toggleCol = (cols, key) => libColOrder(cols.includes(key) ? cols.filter((k) => k !== key) : [...cols, key]);
  /** 一覧の列の幅。mid は選んだ項目の分（grid-template-columns に入る）、min は全部が入る行の幅（狭いときは横にスクロール） */
  function colTracks(cols) {
    const w = libColOrder(cols).map((k) => LIB_COLS.find(([c]) => c === k)[2]);
    // サムネイル96・試合180・状態120・分析のモード124・アップロード者96・ボタン214（指の端末の幅）・すき間8・左右の余白22
    const sum = w.reduce((a, b) => a + b, 0), gaps = (w.length + 5) * 8 + 22;
    // narrow は iPad の縦（サムネイル72・試合140・状態120・分析のモード116・アップロード者84・ボタン214）
    return { mid: w.map((x) => `${x}px`).join(' '), min: 96 + 180 + 120 + 124 + 96 + 214 + sum + gaps, narrow: 72 + 140 + 120 + 116 + 84 + 214 + sum + gaps };
  }

  /**
   * クリップをラベル順に並べ替える（元の配列は変えない）。
   * groupId を指定すると、そのグループのラベルだけを並べ替えの基準にする。
   * 対象ラベルがないクリップは後ろに置き、同じラベル同士は新しい順にする。
   */
  function sortClipsByLabel(clips, labels = [], groups = [], groupId = '') {
    const lmap = new Map((labels || []).map((l) => [l.id, l]));
    const gmap = new Map((groups || []).map((g) => [g.id, g]));
    const ord = (x) => (x && typeof x.order === 'number' && Number.isFinite(x.order) ? x.order : 999999);
    const cmpItem = (a, b) => (a.go - b.go) || str(a.gn, b.gn) || (a.lo - b.lo) || str(a.ln, b.ln);
    const keys = new Map();
    for (const c of clips) {
      const items = [];
      for (const id of (c && c.labels) || []) {
        const l = lmap.get(id);
        if (!l || (groupId && l.groupId !== groupId)) continue;
        const g = gmap.get(l.groupId);
        items.push({ go: ord(g), gn: (g && g.name) || '', lo: ord(l), ln: l.name || '' });
      }
      items.sort(cmpItem);
      keys.set(c, items);
    }
    return [...clips].sort((a, b) => {
      const ka = keys.get(a), kb = keys.get(b);
      if (!ka.length && !kb.length) return (b.createdAt || 0) - (a.createdAt || 0);
      if (!ka.length) return 1;
      if (!kb.length) return -1;
      const n = Math.min(ka.length, kb.length);
      for (let i = 0; i < n; i++) {
        const d = cmpItem(ka[i], kb[i]);
        if (d) return d;
      }
      return (ka.length - kb.length) || ((b.createdAt || 0) - (a.createdAt || 0));
    });
  }

  // プレイリストの一覧の並べ替え。counts は { プレイリストの番号: 本数 }
  const PL_SORTS = [['updated', '更新が新しい順'], ['name', '名前順'], ['count', '本数が多い順']];
  function sortPlaylists(pls, key, counts = {}) {
    const byUpdate = (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0);
    const cmp = { name: (a, b) => str(a.name, b.name) || byUpdate(a, b), count: (a, b) => (counts[b.id] || 0) - (counts[a.id] || 0) || byUpdate(a, b) }[key] || byUpdate;
    return [...pls].sort(cmp);
  }

  const KFRGameSearch = { norm, finder, dateWords, fileDate, PL_SORTS, sortPlaylists, matches, SORTS, HEADS, nextSort, sortLabel, sort, sortClipsByLabel, sizeOf, brokenVideo, needsAttention, gameEditPatch, LIB_COLS, LIB_COLS_DEFAULT, parseCols, toggleCol, colTracks };
  if (typeof module === 'object' && module.exports) module.exports = KFRGameSearch;
  else root.KFRGameSearch = KFRGameSearch;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.41.0-web-20270103-004446 */

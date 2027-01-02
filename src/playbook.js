'use strict';
/*
 * プレーブック（書く画面）。コーチ・管理者の Mac 版と iPad・パソコンのウェブ版だけに出す（src/app.js）。
 * 階層・並び順・貼り付けの決まりは src/pbcore.js、記録の形は docs/データ仕様書.md 5.13
 *
 * 文書は1行ずつの箱（.pb-row）。書いている行の .pb-t を contenteditable にして直接編集する:
 *   - 太字・下線・文字色・ハイライト・映像リンクをそのまま描くので、カーソル位置がずれない
 *   - 書いている行に別端末の変更が届いたとき、未保存の変更がなければ中身を最新に合わせ、入力中なら壊さず残す
 *
 * 映像（クリップ・プレイリスト）は、1行として置くか、行の中の文字に付ける。押すとその行の下に開く（.pb-vid。1つだけ）
 */
(() => {
  const PB = window.KFRPlaybook;
  const SAVE_MS = 1000; // 打つのを止めてから保存するまで
  const sameJson = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []);
  const TEXT_COLORS = [['', '既定'], ['red', '赤'], ['orange', 'オレンジ'], ['gold', '黄'], ['green', '緑'], ['blue', '青'], ['purple', '紫'], ['muted', 'グレー']];
  const BG_COLORS = [['', 'なし'], ['yellow', '黄'], ['green', '緑'], ['blue', '青'], ['pink', 'ピンク'], ['orange', 'オレンジ'], ['purple', '紫']];
  const BOOK_KINDS = [
    ['base', '基本のプレーブック', 'シーズンを通して使う基本・網羅的なプレーブック'],
    ['stock', 'スペシャル・ストック', 'スペシャルプレーやストックしたい案をまとめるプレーブック'],
  ];
  const bookKind = (b) => (b && b.kind === 'stock' ? 'stock' : 'base');
  const kindLabel = (k) => (k === 'stock' ? 'スペシャル・ストック' : '基本のプレーブック');
  const V = {
    mode: 'list',      // 'list'（冊の一覧）| 'edit'（編集画面）
    filter: 'all',     // 一覧の絞り込み: 'all' | 'base' | 'stock'
    listView: 'card',  // 一覧の見せ方: 'card' | 'list'
    listQ: '',         // 一覧の検索文字
    book: '',          // 開いている冊
    now: '',           // 今の行（ボタンの操作が効く行）
    sel: new Set(),    // まとめて選んだ行
    anchor: '',        // まとめて選ぶときの始まり
    picking: false,    // 「選ぶ」を押している間（指では ⇧ を押せないため）
    ed: null, base: '', baseLinks: [], baseStyles: [], keep: null, composing: false, timer: 0, // 編集中の contenteditable・最後に保存した状態・その行の写し
    links: [], linkText: '', // 書いている行の文字に付けた映像と、それが合っている文字
    styles: [], styleText: '', // 書いている行の文字書式と、それが合っている文字
    nextFmt: null,     // カーソル位置（未選択）で次に打つ文字の書式
    lastSel: { id: '', s: 0, e: 0 }, // ツールバー操作時でも失わない選択範囲
    localUndo: [], localRedo: [], // 未保存の入力・書式を戻すための行内スタック
    vid: null,         // 開いている映像 { row, m, q: クリップの並び, i }
    drag: null, justDragged: false, rows: new Map(),
    find: { q: '', id: '', s: -1 }, // 冊の中を探す文字と、今見ている所
    here: '', scrollRaf: 0, // スクロールで見えている先頭の見出し ID
  };
  let el, doc, toc;

  // ------------------------------------------------------------------ 冊・端末に覚えるもの
  const books = () => [...S.db.playbooks].sort(PB.byOrder);
  const blocks = () => PB.blocksOf(S.db.pbBlocks, V.book);
  const block = (id) => get('pbBlocks', id);
  const store = (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} };
  const stored = (k) => { try { return localStorage.getItem(k) || ''; } catch (_) { return ''; } };
  /** 畳んだ見出しは、この端末に冊ごとに覚える（記録には書かない） */
  let look = { folded: new Set(), mopen: new Set() };
  function loadLook() {
    let o = {}; try { o = JSON.parse(stored('kfr.pb.' + V.book) || '{}'); } catch (_) {}
    look = { folded: new Set(Array.isArray(o.folded) ? o.folded : []), mopen: new Set(Array.isArray(o.mopen) ? o.mopen : []) };
  }
  // mopen: 開いた「続けて入れた映像・図のまとまり」（最初の行の ID。まとまりは最初はたたむ）
  const saveLook = () => store('kfr.pb.' + V.book, JSON.stringify({ folded: [...look.folded].filter(block), mopen: [...look.mopen].filter(block) }));

  let keys = null; // 一覧のキー操作（build で作る）
  function openBook(id) {
    close(); closeVideo();
    if (keys) keys.select(id, false);
    V.mode = 'edit'; V.book = id; V.now = ''; V.sel = new Set(); V.anchor = ''; V.find = { q: '', id: '', s: -1 }; V.here = '';
    const q = $('#pbQ'); if (q) q.value = '';
    store('kfr.pb.book', id);
    loadLook(); render();
    if (doc) doc.scrollTop = 0;
  }
  function openList() {
    close(true); closeVideo();
    V.mode = 'list'; V.picking = false; V.sel = new Set();
    render(); if (keys) keys.select(keys.current());
  }

  // ------------------------------------------------------------------ 記録に書く
  /** 並べ替えや行の追加で、「コーチだけ」だった行が選手に見えるようにならないよう、印を付け足す（PB.keepHidden） */
  function withHidden(before, patches, gone = []) {
    const by = new Map(before.map((b) => [b.id, b])), out = new Set(gone);
    for (const p of patches) by.set(p.id, { ...by.get(p.id), ...p });
    const add = PB.keepHidden(before, [...by.values()].filter((b) => !out.has(b.id)).sort(PB.byOrder));
    if (!add.length) return patches;
    const all = new Map(patches.map((p) => [p.id, p]));
    for (const id of add) all.set(id, { id, ...all.get(id), coachOnly: true });
    return [...all.values()];
  }
  /** 変更を1回の操作として書く。patches: 直す項目・新しい行 / gone: 消す行 */
  function save(patches, gone = []) {
    patches = withHidden(blocks(), patches, gone);
    return saveAs(patches, gone);
  }
  function saveAs(patches, gone = []) {
    HISTORY.commit(); // その前に打った文字とは別の1回にする
    together(() => {
      if (patches.length) put('pbBlocks', patches);
      if (gone.length) del('pbBlocks', gone);
    });
    return HISTORY.commit();
  }
  /** contenteditable のプレーン文字と選択位置（UTF-16 オフセット） */
  function plainOf(ed) {
    if (!ed) return '';
    let out = '';
    const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let n;
    while ((n = w.nextNode())) {
      if (n.nodeType === 3) out += n.nodeValue || '';
      else if (n.tagName === 'BR' && n !== ed.lastChild) out += '\n';
      else if ((n.tagName === 'DIV' || n.tagName === 'P') && out && !out.endsWith('\n')) out += '\n';
    }
    return out;
  }
  function getSelOffsets(ed) {
    const sel = getSelection();
    if (!ed || !sel || !sel.rangeCount) return null;
    const rg = sel.getRangeAt(0);
    if (!ed.contains(rg.startContainer) || !ed.contains(rg.endContainer)) return null;
    const lenOf = (node, off) => {
      const r = document.createRange();
      r.setStart(ed, 0);
      try { r.setEnd(node, off); } catch (_) { return 0; }
      return r.toString().length;
    };
    const a = lenOf(rg.startContainer, rg.startOffset);
    const b = rg.collapsed ? a : lenOf(rg.endContainer, rg.endOffset);
    return a <= b ? [a, b] : [b, a];
  }
  function setSelOffsets(ed, s, e = s) {
    if (!ed) return;
    const total = plainOf(ed).length;
    s = clamp(s, 0, total); e = clamp(e, s, total);
    const point = (at) => {
      const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
      let n, left = at, last = null;
      while ((n = w.nextNode())) {
        last = n;
        if (left <= n.nodeValue.length) return [n, left];
        left -= n.nodeValue.length;
      }
      return last ? [last, last.nodeValue.length] : [ed, 0];
    };
    const [sn, so] = point(s), [en, eo] = s === e ? [sn, so] : point(e);
    const sel = getSelection();
    if (!sel) return;
    const rg = document.createRange();
    try { rg.setStart(sn, so); rg.setEnd(en, eo); sel.removeAllRanges(); sel.addRange(rg); } catch (_) {}
  }
  const isDirty = () => !!(V.ed && (plainOf(V.ed) !== V.base || !sameJson(liveLinks(), V.baseLinks) || !sameJson(liveStyles(), V.baseStyles)));
  function pushLocalUndo() {
    if (!V.ed) return;
    const text = plainOf(V.ed), sel = getSelOffsets(V.ed) || [text.length, text.length];
    const snap = { text, links: JSON.parse(JSON.stringify(liveLinks())), styles: JSON.parse(JSON.stringify(liveStyles())), s: sel[0], e: sel[1] };
    const top = V.localUndo[V.localUndo.length - 1];
    if (top && top.text === snap.text && sameJson(top.links, snap.links) && sameJson(top.styles, snap.styles)) return;
    V.localUndo.push(snap);
    if (V.localUndo.length > 80) V.localUndo.shift();
    V.localRedo = [];
  }
  function applyLocalSnap(snap) {
    if (!V.ed || !snap) return;
    V.links = JSON.parse(JSON.stringify(snap.links)); V.linkText = snap.text;
    V.styles = JSON.parse(JSON.stringify(snap.styles)); V.styleText = snap.text;
    V.nextFmt = null;
    paint(V.now, snap.text);
    setSelOffsets(V.ed, snap.s, snap.e);
    V.lastSel = { id: V.now, s: snap.s, e: snap.e };
    clearTimeout(V.timer); V.timer = setTimeout(flush, SAVE_MS);
    renderTools();
  }
  /** 打った文字・書式・リンクを保存する（変わった項目だけ書くので、別端末で同じ行の別項目を直しても両方残る） */
  function flush() {
    clearTimeout(V.timer); V.timer = 0;
    if (!V.ed || V.composing || !isDirty()) return;
    const id = V.now, text = plainOf(V.ed), links = liveLinks(), styles = liveStyles();
    const cur = block(id);
    const patch = { id };
    let changed = false;
    if (!cur || text !== V.base) { patch.text = text; changed = true; }
    if (!sameJson(links, V.baseLinks) || (!cur && links.length)) { patch.links = links; changed = true; }
    if (!sameJson(styles, V.baseStyles) || (!cur && styles.length)) { patch.styles = styles; changed = true; }
    V.base = V.linkText = V.styleText = text;
    V.links = V.baseLinks = JSON.parse(JSON.stringify(links));
    V.styles = V.baseStyles = JSON.parse(JSON.stringify(styles));
    V.localUndo = []; V.localRedo = [];
    if (!changed) return;
    if (cur) put('pbBlocks', patch);
    else put('pbBlocks', { ...V.keep, ...patch }); // 書いている間にほかの人が行を消した: 書いた文字を残す
    V.keep = { ...block(id) };
    HISTORY.commit();
  }
  const undone = (msg, step) => undoToast(msg, step || null, () => undo(true, step)); // 書いている途中の行を閉じてから戻す
  function undo(back, step) {
    if (V.ed && !step && (back ? V.localUndo.length : V.localRedo.length)) {
      const from = back ? V.localUndo : V.localRedo, to = back ? V.localRedo : V.localUndo;
      const text = plainOf(V.ed), sel = getSelOffsets(V.ed) || [text.length, text.length];
      to.push({ text, links: JSON.parse(JSON.stringify(liveLinks())), styles: JSON.parse(JSON.stringify(liveStyles())), s: sel[0], e: sel[1] });
      return applyLocalSnap(from.pop());
    }
    const i = blocks().findIndex((b) => b.id === V.now), was = V.ed;
    runHistory(back, step);
    if (!was) return;
    const b = block(V.now);
    if (b && V.ed) { // 戻した文字・書式を入力欄にも出す
      const pos = getSelOffsets(V.ed) || [(b.text || '').length, (b.text || '').length];
      V.base = V.linkText = V.styleText = b.text || '';
      syncLinks(b); syncStyles(b);
      V.baseLinks = JSON.parse(JSON.stringify(V.links));
      V.baseStyles = JSON.parse(JSON.stringify(V.styles));
      V.localUndo = []; V.localRedo = []; V.nextFmt = null;
      paint(V.now, V.base);
      setSelOffsets(V.ed, Math.min(pos[0], V.base.length), Math.min(pos[1], V.base.length));
    } else if (!b) { // 足した行が消えた: その前の行で続ける
      const p = blocks()[Math.max(0, i - 1)];
      if (p && PB.isText(p) && shown().some((x) => x.id === p.id)) edit(p.id, (p.text || '').length); else { close(true); V.now = ''; }
    }
  }

  // ------------------------------------------------------------------ 描く
  /** 見える行。続けて入れた映像・図（2つ以上）は、たたんでいれば最初の行だけにして、その行にまとまりを付ける（PB.mediaRuns） */
  const vis = () => {
    const all = blocks(), out = PB.visible(all, 0, look.folded);
    const runs = new Map(PB.mediaRuns(all).map((r) => [r.ids[0], r]));
    if (!runs.size) return out;
    const drop = new Set();
    for (const v of out) {
      const r = runs.get(v.b.id); if (!r) continue;
      const open = look.mopen.has(v.b.id);
      v.mrun = r; v.inside = true; v.folded = !open;
      if (!open) for (const id of r.ids.slice(1)) drop.add(id);
    }
    return drop.size ? out.filter((v) => !drop.has(v.b.id)) : out;
  };
  const shown = () => vis().map((v) => v.b);
  const mark = (text) => esc(text).replace(/[（(]未定[）)]/g, '<mark>$&</mark>');
  /** ranges の所だけ wrap で包む。包む・包まないどちらの文字も inner で描く（下線・「（未定）」・探した文字を重ねる） */
  const layer = (ranges, wrap, inner) => (s, e) => {
    let h = '', i = s;
    for (const r of ranges) { const a = Math.max(r.s, i), b = Math.min(r.e, e); if (b > a) { h += inner(i, a) + wrap(inner(a, b), r); i = b; } }
    return h + inner(i, e);
  };
  /** 探した文字に印を付ける描き方。id: その行 */
  const styleCls = (r, pre = 'pb') => [`${pre}-s`, r.b && `${pre}-b`, r.u && `${pre}-u`, r.c && `${pre}-tc-${r.c}`, r.bg && `${pre}-bg-${r.bg}`].filter(Boolean).join(' ');
  const hitInk = (text, id) => layer(V.find.q ? PB.findIn(text, V.find.q) : [], (h, r) => `<span class="pb-hit${id === V.find.id && r.s === V.find.s ? ' on' : ''}">${h}</span>`, (s, e) => esc(text.slice(s, e)));
  const inkOf = (text, links, styles, id) => layer(PB.locate(text, links).on, (h, r) => `<span class="pb-link" data-u="${esc(r.l.u)}">${h}</span>`,
    layer(styles || [], (h, r) => `<span class="${styleCls(r)}">${h}</span>`,
      layer(PB.undecidedIn(text), (h) => `<mark>${h}</mark>`, hitInk(text, id))))(0, text.length) || '<br>';
  /** 書いている行の links・styles を、打った文字に合わせたもの */
  const liveLinks = () => (V.ed ? PB.moveLinks(V.links, V.linkText, plainOf(V.ed)) : V.links);
  const liveStyles = () => (V.ed ? PB.moveStyles(V.styles, V.styleText, plainOf(V.ed), null) : V.styles);
  const syncLinks = (b) => { V.links = PB.linksOf(b); V.linkText = b.text || ''; };
  const syncStyles = (b) => { V.styles = PB.stylesOf(b); V.styleText = b.text || ''; };
  const linksNow = (b) => (V.ed && V.now === b.id ? liveLinks() : PB.linksOf(b));
  const stylesNow = (b) => (V.ed && V.now === b.id ? liveStyles() : PB.stylesOf(b));

  function build() {
    el = $('#tab-playbook');
    keys = KFRListKeys.create({ box: el, search: '#pbListQ', items: '#pbIndex [data-open-book]', id: (n) => n.dataset.openBook, open: openBook });
    const ic = (d) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
    const IC = {
      undo: ic('<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-2"/>'),
      redo: ic('<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h2"/>'),
      ul: ic('<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1.2" fill="currentColor" stroke="none"/>'),
      ol: ic('<path d="M10 6h10M10 12h10M10 18h10"/><text x="3" y="8" font-size="7" font-weight="700" fill="currentColor" stroke="none">1</text><text x="3" y="14" font-size="7" font-weight="700" fill="currentColor" stroke="none">2</text><text x="3" y="20" font-size="7" font-weight="700" fill="currentColor" stroke="none">3</text>'),
      outdent: ic('<path d="M21 6H11M21 12H11M21 18H11"/><path d="M7 8l-4 4 4 4"/>'),
      indent: ic('<path d="M21 6H11M21 12H11M21 18H11"/><path d="M3 8l4 4-4 4"/>'),
      bg: ic('<path d="M9 11l-6 6v3h9l3-3"/><path d="M22 12l-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>'),
      clear: ic('<path d="M4 7V4h16v3M9 20h6M12 4L8 20"/><path d="M17 15l4 4m0-4l-4 4"/>'),
    };
    el.innerHTML = `
      <div class="pb-page">
        <div class="pb-index" id="pbIndex"></div>
        <div class="pb-bar">
          <button class="btn sm sec" data-pb="list" title="プレーブックの一覧に戻る">← 一覧</button>
          <button class="btn sm sec" data-pb="toc" id="pbTocBtn" title="見出しの一覧を出す・隠す">目次</button>
          <button type="button" class="pb-title-btn" id="pbBookBtn" data-pb="book-pick" aria-haspopup="menu" aria-expanded="false" title="クリックして別の冊に切り替え"><span id="pbTitleText"></span><i class="pb-caret" aria-hidden="true">▾</i></button>
          <button class="btn sm sec" data-pb="edit">編集 ▾</button>
          <span class="muted small" id="pbSite"></span>
          <div class="hspacer"></div>
          <button class="btn sm sec hidden" data-pb="und" id="pbUnd" title="押すたびに、次の「（未定）」の行へ移ります（「コーチだけ」の行も数えます）"></button>
          <span class="pb-find" id="pbFind"><input type="search" class="inp" id="pbQ" autocomplete="off" spellcheck="false" enterkeyhint="search" placeholder="冊の中を探す" aria-label="冊の中を探す" title="${esc(comboLabel('Enter'))} で次へ、${esc(comboLabel('Shift+Enter'))} で前へ"><span class="muted small" id="pbHits" aria-live="polite"></span></span>
        </div>
        <div class="pb-tools" id="pbTools" role="toolbar" aria-label="書式ツールバー">
          <button class="btn sm sec pb-tbtn" data-pb="undo" title="元に戻す (${esc(comboLabel('Meta+z'))})" aria-label="元に戻す">${IC.undo}</button>
          <button class="btn sm sec pb-tbtn" data-pb="redo" title="やり直す (${esc(comboLabel('Meta+Shift+z'))})" aria-label="やり直す">${IC.redo}</button>
          <span class="pb-tsep" aria-hidden="true"></span>
          <button class="btn sm sec pb-style-btn" data-pb="style-menu" id="pbStyleBtn" aria-haspopup="menu" aria-expanded="false" title="テキストスタイルを選ぶ（${esc(comboLabel('Meta+Alt+0'))}〜4）"><span id="pbStyleLbl">標準テキスト</span><i class="pb-caret" aria-hidden="true">▾</i></button>
          <span class="pb-tsep" aria-hidden="true"></span>
          <button class="btn sm sec pb-tbtn" data-pb="fmt:b" title="太字 (${esc(comboLabel('Meta+b'))})" aria-label="太字" aria-pressed="false"><b>B</b></button>
          <button class="btn sm sec pb-tbtn" data-pb="fmt:u" title="下線 (${esc(comboLabel('Meta+u'))})" aria-label="下線" aria-pressed="false"><u>U</u></button>
          <button class="btn sm sec pb-tbtn pb-ic-color" data-pb="fmt-color" id="pbColorBtn" title="文字の色 (${esc(comboLabel('Meta+Shift+c'))})" aria-label="文字の色" aria-haspopup="menu"><span class="pb-ic-tc">A<i id="pbTcBar"></i></span></button>
          <button class="btn sm sec pb-tbtn pb-ic-color" data-pb="fmt-bg" id="pbBgBtn" title="ハイライト (${esc(comboLabel('Meta+Shift+h'))})" aria-label="ハイライト" aria-haspopup="menu"><span class="pb-ic-bg">${IC.bg}<i id="pbBgBar"></i></span></button>
          <button class="btn sm sec pb-tbtn" data-pb="fmt:clear" title="書式をクリア (${esc(comboLabel('Meta+\\'))})" aria-label="書式をクリア">${IC.clear}</button>
          <span class="pb-tsep" aria-hidden="true"></span>
          <span class="pb-lgrp"><button class="btn sm sec pb-tbtn" data-pb="list:ul" title="箇条書き (${esc(comboLabel('Meta+Shift+8'))})" aria-label="箇条書き" aria-pressed="false">${IC.ul}</button><button class="btn sm sec pb-ldd" data-pb="lstyle:ul" aria-label="箇条書きの記号を選ぶ" title="箇条書きの記号を選ぶ">▾</button></span>
          <span class="pb-lgrp"><button class="btn sm sec pb-tbtn" data-pb="list:ol" title="番号付きリスト (${esc(comboLabel('Meta+Shift+7'))})" aria-label="番号付きリスト" aria-pressed="false">${IC.ol}</button><button class="btn sm sec pb-ldd" data-pb="lstyle:ol" aria-label="番号の形式を選ぶ" title="番号の形式を選ぶ">▾</button></span>
          <button class="btn sm sec pb-tbtn" data-pb="up" title="インデントを減らす・見出しを上げる (${esc(comboLabel('Shift+Tab'))})" aria-label="インデントを減らす・見出しを上げる">${IC.outdent}</button>
          <button class="btn sm sec pb-tbtn" data-pb="down" title="インデントを増やす・見出しを下げる (Tab)" aria-label="インデントを増やす・見出しを下げる">${IC.indent}</button>
          <span class="pb-tsep" aria-hidden="true"></span>
          <button class="btn sm sec" data-pb="video" title="クリップ・プレイリスト・Instagram・プレーの図を入れる">＋ 映像・図</button>
          <button class="btn sm sec" data-pb="coach" aria-pressed="false" title="選手サイトに出さない行にする（見出しに付けると、中身も全部出ません）">🔒 コーチだけ</button>
          <span class="pb-tsep" aria-hidden="true"></span>
          <button class="btn sm sec" data-pb="pick"></button>
          <button class="btn sm sec" data-pb="more" title="行を上下に動かす・消す" aria-label="その他の操作">⋯</button>
          <span class="muted small" id="pbSel"></span>
        </div>
        <div class="pb-body"><nav class="pb-toc" id="pbToc" aria-label="見出しの一覧"></nav><div class="vsplit" id="pbSplit" title="ドラッグで幅を変える・ダブルクリックで元に戻す"></div><div class="pb-doc" id="pbDoc"></div></div>
      </div>`;
    doc = $('#pbDoc'); toc = $('#pbToc');
    attachSplitter($('#pbSplit'), toc, { key: 'kfr.split.pbToc', min: 150, max: () => Math.min(480, innerWidth * 0.45) });
    applyTocVis();
    // ボタンを押しても、書いている入力欄から離れない
    for (const t of ['mousedown', 'pointerdown']) for (const q of ['#pbTools', '#pbFind', '#pbUnd', '.pb-bar']) $(q).addEventListener(t, (e) => { if (e.target.closest('button')) e.preventDefault(); });
    const box = $('#pbQ');
    box.addEventListener('input', (e) => { if (!e.isComposing) setFind(box.value); });
    box.addEventListener('compositionend', () => setFind(box.value));
    box.addEventListener('keydown', (e) => {
      if (inIME(e)) return; // 変換を決める Return では動かさない
      const c = comboOf(e);
      if (c === 'Enter' || c === 'Shift+Enter') { e.preventDefault(); e.stopPropagation(); goFind(c === 'Enter' ? 1 : -1); }
      if (c === 'Escape') { e.preventDefault(); e.stopPropagation(); box.value = ''; setFind(''); box.blur(); }
    });
    el.addEventListener('click', onClick);
    toc.addEventListener('pointerdown', dragStart);
    doc.addEventListener('scroll', scheduleActiveToc, { passive: true });
    document.addEventListener('selectionchange', onSelChange);
  }
  function applyTocVis() {
    if (!toc) return;
    const off = stored('kfr.pb.tocOff') === '1';
    toc.classList.toggle('hidden', off);
    $('#pbSplit').classList.toggle('hidden', off);
    const btn = $('#pbTocBtn'); if (btn) btn.classList.toggle('on', !off);
  }

  /** 冊の統計（一覧カード用） */
  function bookStats(b, all) {
    all = all || PB.blocksOf(S.db.pbBlocks, b.id);
    let heads = 0, vids = 0, und = 0, updated = b.updatedAt || b.createdAt || 0;
    for (const x of all) {
      if (PB.isHead(x)) heads++;
      if (PB.isMedia(x)) vids++;
      if (PB.isText(x)) {
        vids += PB.linksOf(x).length;
        und += PB.undecidedIn(x.text || '').length;
      }
      const u = x.updatedAt || x.createdAt || 0;
      if (u > updated) updated = u;
    }
    const coach = PB.hiddenIds(all).size;
    const pub = S.views.share.site.menuItem('book', b.id).checked;
    return { heads, vids, und, coach, rows: all.length, updated, pub };
  }
  const readBookRow = (x) => (PB.isText(x) ? x.text || '' : PB.isMedia(x) ? ((infoOf(PB.mediaOf(x)) || {}).title || PB.mediaOf(x).title || '') : '');
  function fmtDateShort(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
  }
  function renderList() {
    const wrap = $('#pbIndex'); if (!wrap) return;
    const bs = books();
    const byBook = new Map(bs.map((b) => [b.id, PB.blocksOf(S.db.pbBlocks, b.id)]));
    const hits = new Map();
    const qRaw = V.listQ.trim();
    const filtered = bs.filter((b) => {
      if (V.filter !== 'all' && bookKind(b) !== V.filter) return false;
      const m = PB.matchBook(b, byBook.get(b.id), qRaw, readBookRow);
      hits.set(b.id, m);
      return m.matched;
    });
    const counts = {
      all: bs.length,
      base: bs.filter((b) => bookKind(b) === 'base').length,
      stock: bs.filter((b) => bookKind(b) === 'stock').length,
    };
    const metaBadges = (b, st) => {
      const m = hits.get(b.id);
      return [
        st.rows ? `<span>見出し ${st.heads}</span>` : '<span class="pb-card-empty">まだ中身がありません</span>',
        st.vids ? `<span>映像 ${st.vids}</span>` : '',
        st.coach ? `<span class="pb-card-co" title="選手サイトに出さない行">🔒 コーチだけ ${st.coach}</span>` : '',
        st.und ? `<span class="pb-card-und">未定 ${st.und}</span>` : '',
        qRaw && m && m.inBody ? `<span class="pb-card-hit">本文で ${m.hitCount}件一致</span>` : '',
      ].filter(Boolean);
    };
    const card = (b) => {
      const st = bookStats(b, byBook.get(b.id)), k = bookKind(b);
      return `<div class="pb-card" data-open-book="${esc(b.id)}">
        <div class="pb-card-top">
          <span class="bdg${k === 'stock' ? ' sub' : ''}">${k === 'stock' ? 'スペシャル・ストック' : '基本'}</span>
          ${pubBadge('book', b)}
          <div class="hspacer"></div>
          <button class="ib pb-card-more" data-pb="card-menu" data-book="${esc(b.id)}" title="操作" aria-label="この冊の操作">⋯</button>
        </div>
        <div class="pb-card-name">${esc(b.name || '名前のない冊')}</div>
        <div class="pb-card-meta">
          ${metaBadges(b, st).join('')}
          ${st.updated ? `<span class="pb-card-date">更新 ${fmtDateShort(st.updated)}</span>` : ''}
        </div>
      </div>`;
    };
    const listRow = (b) => {
      const st = bookStats(b, byBook.get(b.id)), k = bookKind(b);
      return `<div class="pb-lrow" data-open-book="${esc(b.id)}">
        <span class="bdg${k === 'stock' ? ' sub' : ''}">${k === 'stock' ? 'スペシャル・ストック' : '基本'}</span>
        <b class="pb-lrow-name">${esc(b.name || '名前のない冊')}</b>
        ${pubBadge('book', b)}
        <span class="muted small pb-lrow-meta">${metaBadges(b, st).join(' ・ ')}</span>
        <span class="muted small pb-lrow-date">${st.updated ? fmtDateShort(st.updated) : ''}</span>
        <button class="ib pb-card-more" data-pb="card-menu" data-book="${esc(b.id)}" title="操作" aria-label="この冊の操作">⋯</button>
      </div>`;
    };
    const isList = V.listView === 'list';
    const section = (k, title, desc) => {
      if (V.filter !== 'all' && V.filter !== k) return '';
      const list = filtered.filter((b) => bookKind(b) === k);
      if (!list.length && qRaw) return '';
      return `<section class="pb-sec">
        <div class="pb-sec-h"><h3>${esc(title)}</h3><small class="muted">${esc(desc)}</small><span class="bdg sub">${list.length}冊</span></div>
        ${list.length ? (isList ? `<div class="pb-list-rows">${list.map(listRow).join('')}</div>` : `<div class="pb-grid">${list.map(card).join('')}</div>`) : `<div class="pb-sec-empty muted small">まだ冊がありません。上の「＋ 新しい冊」から作れます（種類を選べます）。</div>`}
      </section>`;
    };
    const focusQ = document.activeElement && document.activeElement.id === 'pbListQ';
    const selPos = focusQ ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
    wrap.innerHTML = `
      <div class="pagebar">
        <h2>プレーブック</h2>
        ${sitePendingHtml()}
        <div class="hspacer"></div>
        <div class="seg sm" id="pbCatFilter">
          <button data-pb="cat:all" class="${V.filter === 'all' ? 'on' : ''}">すべて (${counts.all})</button>
          <button data-pb="cat:base" class="${V.filter === 'base' ? 'on' : ''}">基本のプレーブック (${counts.base})</button>
          <button data-pb="cat:stock" class="${V.filter === 'stock' ? 'on' : ''}">スペシャル・ストック (${counts.stock})</button>
        </div>
        <input type="search" class="inp pb-list-q" id="pbListQ" value="${esc(V.listQ)}" placeholder="冊の名前・中身で探す" aria-label="冊の名前・中身で探す" title="冊の名前だけでなく、見出し・本文・映像の題名も探せます（Esc で消去）">
        <div class="seg sm" aria-label="表示形式">
          <button data-pb="view:card" class="${!isList ? 'on' : ''}">カード</button>
          <button data-pb="view:list" class="${isList ? 'on' : ''}">リスト</button>
        </div>
        <button class="btn" data-pb="new">＋ 新しい冊</button>
      </div>
      ${bs.length
        ? `<div class="pb-index-body">${BOOK_KINDS.map(([k, t, d]) => section(k, t, d)).join('') || '<div class="empty"><h3>条件に合う冊がありません</h3><p>検索の言葉を変えるか、絞り込みを「すべて」に戻してください。</p><button class="btn sm sec" data-pb="clearq">検索を消す</button></div>'}</div>`
        : `<div class="empty big"><h3>プレーブックがありません</h3><p>シーズンの「基本のプレーブック」や「スペシャル・ストック」に分けて、見出し・本文・映像でチームの決まりごとをまとめられます。上の「＋ 新しい冊」から作ってください。</p></div>`}`;
    const qIn = $('#pbListQ', wrap);
    if (qIn) {
      qIn.addEventListener('input', (e) => { if (!e.isComposing) { V.listQ = e.target.value; renderList(); } });
      qIn.addEventListener('compositionend', (e) => { V.listQ = e.target.value; renderList(); });
      qIn.addEventListener('keydown', (e) => {
        if (inIME(e)) return;
        if (e.key === 'Escape' && V.listQ) { e.preventDefault(); e.stopPropagation(); V.listQ = ''; renderList(); }
      });
      if (focusQ) { qIn.focus(); if (selPos) qIn.setSelectionRange(selPos[0], selPos[1]); }
    }
    if (keys) keys.mark();
  }

  function render() {
    if (!el || S.tab !== 'playbook' || window.KFR_PHONE) return;
    const bs = books();
    if (V.mode === 'edit' && !bs.some((b) => b.id === V.book)) {
      close(); V.book = ''; V.mode = 'list';
    }
    const editing = V.mode === 'edit' && !!V.book;
    $('#pbIndex', el).classList.toggle('hidden', editing);
    for (const q of ['.pb-bar', '#pbTools', '.pb-body']) $(q, el).classList.toggle('hidden', !editing);
    if (!editing) { closeVideo(); doc.innerHTML = ''; V.rows.clear(); renderList(); return; }
    const curBook = get('playbooks', V.book);
    const titleText = $('#pbTitleText');
    if (titleText) titleText.textContent = (curBook && curBook.name) || '名前のない冊';
    const pendingHtml = sitePendingHtml();
    const siteOn = S.views.share.site.menuItem('book', V.book).checked;
    $('#pbSite').innerHTML = pendingHtml || (siteOn ? pubBadge('book', curBook) : '');
    renderDoc(); renderToc(); renderTools(); renderFind();
  }

  function rowClass(v, hid) {
    const { b, under } = v;
    const lk = PB.listOf(b);
    const kind = PB.isHead(b) ? `pb-h pb-h${PB.lvOf(b)}` : `pb-p pb-u${under}${PB.isBody(b) ? ` pb-i${PB.indentOf(b)}` : PB.isMedia(b) ? ` pb-media pb-i${PB.indentOf(b)}` : ' pb-other'}`;
    return `pb-row ${kind}${v.mrun && v.folded ? ' pb-mgrp' : ''}${lk ? ` pb-list pb-list-${lk}` : ''}${hid.has(b.id) ? ' pb-co' : ''}${b.coachOnly ? ' pb-co1' : ''}${V.sel.has(b.id) ? ' pb-sel' : b.id === V.now ? ' pb-now' : ''}`;
  }
  function newRow(id) {
    const r = { el: document.createElement('div'), cls: '', html: undefined, lost: '', fold: null, mk: '' };
    r.el.dataset.id = id;
    r.el.innerHTML = '<button class="pb-fold" data-pb="fold"></button><span class="pb-mk"></span><div class="pb-cell"><div class="pb-t"></div></div>';
    r.f = r.el.firstChild; r.m = r.f.nextSibling; r.t = r.el.querySelector('.pb-t');
    return r;
  }
  function renderDoc() {
    // 書いている行をほかの人（または別端末）が消した: 書きかけがあれば残し、なければ閉じる
    if (V.ed && !block(V.now)) {
      if (V.composing) return; // 変換が終わって保存するときに描き直す
      if (isDirty()) return flush();
      close();
    }
    const now = V.ed && block(V.now);
    if (now && !V.composing && !isDirty()) {
      // 未保存の編集がない間に別端末から更新が届いたら、カーソル位置を保って即時反映する
      const rLinks = PB.linksOf(now), rStyles = PB.stylesOf(now), rText = now.text || '';
      if (rText !== V.base || !sameJson(rLinks, V.baseLinks) || !sameJson(rStyles, V.baseStyles)) {
        const pos = getSelOffsets(V.ed);
        V.base = V.linkText = V.styleText = rText;
        V.links = V.baseLinks = JSON.parse(JSON.stringify(rLinks));
        V.styles = V.baseStyles = JSON.parse(JSON.stringify(rStyles));
        V.keep = { ...now };
        V.nextFmt = null;
        paint(V.now, rText);
        if (pos) setSelOffsets(V.ed, Math.min(pos[0], rText.length), Math.min(pos[1], rText.length));
      }
    }
    const all = blocks(), list = vis(), hold = holdPlace(), ids = new Set(list.map((v) => v.b.id)), hid = PB.hiddenIds(all), markers = PB.listMarkers(all);
    for (const [id, r] of V.rows) if (!ids.has(id)) { if (V.now === id && V.ed) close(true); r.el.remove(); V.rows.delete(id); }
    for (const v of list) {
      let r = V.rows.get(v.b.id);
      if (!r) V.rows.set(v.b.id, r = newRow(v.b.id));
      const cls = rowClass(v, hid); if (cls !== r.cls) r.el.className = r.cls = cls;
      const mk = markers.get(v.b.id) || ''; if (mk !== r.mk) r.m.textContent = r.mk = mk;
      const links = PB.isText(v.b) ? linksNow(v.b) : [];
      const styles = PB.isText(v.b) ? stylesNow(v.b) : [];
      if (!(V.ed && V.now === v.b.id)) {
        const html = v.mrun && v.folded ? runHtml(v.mrun, all) : PB.isText(v.b) ? inkOf(v.b.text || '', links, styles, v.b.id) : PB.isMedia(v.b) ? stripHtml(PB.mediaOf(v.b), v.b.id) : 'この版では表示できない行です';
        if (html !== r.html) r.t.innerHTML = r.html = html;
      }
      renderLost(r, PB.locate(V.ed && V.now === v.b.id ? plainOf(V.ed) : v.b.text || '', links).lost);
      const fold = !v.inside ? '' : v.folded ? '▸' : '▾';
      if (fold !== r.fold) {
        r.f.textContent = r.fold = fold; r.f.setAttribute('aria-label', v.folded ? '開く' : '畳む'); r.f.classList.toggle('pb-none', !fold);
        if (fold) r.f.setAttribute('aria-expanded', String(!v.folded)); else r.f.removeAttribute('aria-expanded'); // 読み上げに開閉を伝える
      }
    }
    // 並べる。書いている行は動かさず（動かすとカーソルが外れる）、そこから上下へ順に合わせる
    const els = list.map((v) => V.rows.get(v.b.id).el);
    const keep = V.ed ? V.now : V.vid ? V.vid.row : ''; // 映像を開いている行も動かさない（動かすと再生が止まる）
    const k = Math.max(0, list.findIndex((v) => v.b.id === keep));
    let tail = $('.pb-start', doc);
    if (!tail) { tail = document.createElement('button'); tail.className = 'pb-start'; tail.dataset.pb = 'start'; tail.setAttribute('aria-label', '最後に行を足す'); doc.append(tail); }
    const none = !blocks().length;
    tail.textContent = none ? 'ここを押して書き始めます' : ''; tail.classList.toggle('pb-first', none);
    if (els.length) {
      if (els[k].parentNode !== doc) doc.prepend(els[k]);
      for (let i = k - 1; i >= 0; i--) if (els[i].nextSibling !== els[i + 1]) doc.insertBefore(els[i], els[i + 1]);
      for (let i = k + 1; i < els.length; i++) if (els[i].previousSibling !== els[i - 1]) els[i - 1].after(els[i]);
      if (els[els.length - 1].nextSibling !== tail) els[els.length - 1].after(tail);
    }
    renderVideo();
    if (hold) hold();
  }
  /** 見ている位置を保つ（ほかの人が上に行を足しても飛ばない）。書いている行があればその行、なければ一番上に見えている行で合わせる */
  function holdPlace() {
    if (!doc.scrollTop && !V.ed) return null;
    const kids = [...doc.children].filter((x) => x.dataset.id), top = doc.getBoundingClientRect().top;
    let from = V.ta ? kids.findIndex((x) => x.dataset.id === V.now) : -1;
    if (from < 0) from = kids.findIndex((x) => x.getBoundingClientRect().bottom > top);
    if (from < 0) return null;
    const spots = kids.slice(from, from + 40).map((x) => [x, x.getBoundingClientRect().top]); // その行が消えたら、次の行で合わせる
    return () => { const s = spots.find(([x]) => x.isConnected); if (s) doc.scrollTop += s[0].getBoundingClientRect().top - s[1]; };
  }

  function scheduleActiveToc() {
    if (V.scrollRaf) return;
    V.scrollRaf = requestAnimationFrame(() => { V.scrollRaf = 0; syncActiveToc(); });
  }
  function syncActiveToc() {
    if (!doc || !toc || V.mode !== 'edit' || V.drag) return;
    const top = doc.getBoundingClientRect().top + 18;
    const kids = [...doc.children];
    let topId = '';
    for (const k of kids) {
      if (!k.dataset || !k.dataset.id) continue;
      if (k.getBoundingClientRect().bottom > top) { topId = k.dataset.id; break; }
    }
    const hid = PB.activeHeadingId(blocks(), topId);
    if (hid === V.here) return;
    V.here = hid;
    $$('.pb-ti', toc).forEach((x) => {
      const on = !!hid && x.dataset.id === hid;
      x.classList.toggle('pb-here', on);
      if (on && !toc.classList.contains('hidden')) {
        const tb = toc.getBoundingClientRect(), xr = x.getBoundingClientRect();
        if (xr.top < tb.top + 32 || xr.bottom > tb.bottom - 8) x.scrollIntoView({ block: 'nearest' });
      }
    });
  }
  function foldableHeadIds(all) {
    return all.filter((b, i) => PB.isHead(b) && PB.endOf(all, i) > i + 1).map((b) => b.id);
  }
  function toggleFoldAll() {
    flush();
    const ids = foldableHeadIds(blocks());
    if (!ids.length) return;
    const allShut = ids.every((id) => look.folded.has(id));
    if (allShut) for (const id of ids) look.folded.delete(id);
    else for (const id of ids) look.folded.add(id);
    saveLook(); render();
  }
  function renderToc() {
    if (V.drag) return;
    const all = blocks(), list = PB.visible(all, PB.MAX_LV, look.folded), markers = PB.listMarkers(all);
    const hiddenCounts = new Map();
    const foldIds = foldableHeadIds(all), has = new Set(foldIds);
    all.forEach((b, i) => { if (has.has(b.id)) hiddenCounts.set(b.id, PB.endOf(all, i) - i - 1); });
    const hid = PB.hiddenIds(all);
    const allHeads = all.filter(PB.isHead).length;
    const allShut = foldIds.length > 0 && foldIds.every((id) => look.folded.has(id));
    const headBar = allHeads
      ? `<div class="pb-toc-head"><b>見出し ${allHeads}</b><button class="btn xs sec" data-pb="fold-all"${foldIds.length ? '' : ' disabled'}>${allShut ? 'すべて開く' : 'すべて畳む'}</button></div>`
      : '';
    toc.innerHTML = headBar + (list.map(({ b }) => {
      const shut = look.folded.has(b.id), mk = markers.get(b.id), cnt = shut ? (hiddenCounts.get(b.id) || 0) : 0;
      return `<div class="pb-ti pb-t${PB.lvOf(b)}${hid.has(b.id) ? ' pb-co' : ''}${V.sel.has(b.id) || b.id === V.now ? ' pb-now' : ''}${b.id === V.here ? ' pb-here' : ''}" data-id="${esc(b.id)}"><i class="pb-grip" title="つかんで動かす（中身ごと移ります）">⠿</i>`
        + `<button class="pb-fold${has.has(b.id) ? '' : ' pb-none'}" data-pb="fold" aria-label="${shut ? '開く' : '畳む'}">${shut ? '▸' : '▾'}</button><span>${mk ? `<b class="pb-tmk">${esc(mk)}</b> ` : ''}${esc(b.text || '（名前のない見出し）')}</span>${cnt ? `<em class="pb-fcnt" title="畳んでいる行 ${cnt}行">+${cnt}</em>` : ''}${hid.has(b.id) ? '<small title="選手サイトに出しません">コーチ</small>' : ''}</div>`;
    }).join('') || '<p class="muted small pad">見出しを書くと、ここに一覧が出ます。</p>');
  }
  function targets() {
    const ids = V.sel.size ? blocks().filter((b) => V.sel.has(b.id)).map((b) => b.id) : V.now && block(V.now) ? [V.now] : [];
    // たたんだ映像・図のまとまりを選んだときは、中の全部を選んだ扱い（消す・動かすが最初の1つだけに効かないように）
    const runs = PB.mediaRuns(blocks()).filter((r) => r.ids.length > 1 && !look.mopen.has(r.ids[0]) && ids.includes(r.ids[0]));
    if (!runs.length) return ids;
    const set = new Set(ids); for (const r of runs) for (const id of r.ids) set.add(id);
    return blocks().filter((b) => set.has(b.id)).map((b) => b.id);
  }
  /** ids の行を含む映像・図のまとまりを開く（入れた直後・動かした直後・探して当たったとき。隠れて分からなくならないように） */
  function openRuns(ids) {
    let n = 0;
    for (const r of PB.mediaRuns(blocks())) if (!look.mopen.has(r.ids[0]) && r.ids.some((id) => ids.includes(id))) { look.mopen.add(r.ids[0]); n++; }
    if (n) saveLook();
    return n;
  }
  function renderTools() {
    const all = blocks(), ids = targets(), one = ids.length === 1 ? block(ids[0]) : null, hid = PB.hiddenIds(all);
    const lv = !one ? -1 : PB.isHead(one) ? PB.lvOf(one) : PB.isBody(one) ? 0 : -1;
    const textIds = ids.filter((id) => PB.isText(block(id)));
    const cs = PB.coachStateOf(all, ids);
    const styleName = (x) => (PB.isHead(x) ? `見出し ${PB.lvOf(x)}` : PB.isBody(x) ? '標準テキスト' : '映像・図');
    const styleLbl = $('#pbStyleLbl');
    if (styleLbl) {
      if (!textIds.length) styleLbl.textContent = one && PB.isMedia(one) ? '映像・図' : '標準テキスト';
      else {
        const names = new Set(textIds.map((id) => styleName(block(id))));
        styleLbl.textContent = names.size === 1 ? [...names][0] : '複数スタイル';
      }
    }
    const canUndoNow = (typeof HISTORY !== 'undefined' && HISTORY.canUndo && HISTORY.canUndo(historyHere)) || isDirty() || V.localUndo.length > 0;
    const canRedoNow = (typeof HISTORY !== 'undefined' && HISTORY.canRedo && HISTORY.canRedo(historyHere)) || V.localRedo.length > 0;
    const curFmt = currentFmt();
    const tcBar = $('#pbTcBar'), bgBar = $('#pbBgBar');
    if (tcBar) tcBar.className = curFmt.c ? `pb-bar-tc-${curFmt.c}` : '';
    if (bgBar) bgBar.className = curFmt.bg ? `pb-bar-bg-${curFmt.bg}` : '';
    $$('#pbTools [data-pb]').forEach((b) => {
      const a = b.dataset.pb;
      if (a === 'undo') { b.disabled = !canUndoNow; return; }
      if (a === 'redo') { b.disabled = !canRedoNow; return; }
      if (a !== 'pick' && a !== 'video') {
        const isFmt = a.startsWith('fmt');
        b.disabled = !ids.length || (a === 'style-menu' && !textIds.length) || (isFmt && !textIds.length) || ((a === 'list:ul' || a === 'list:ol' || a === 'lstyle:ul' || a === 'lstyle:ol') && !textIds.length);
      }
      if (a === 'fmt:b') { b.classList.toggle('on', !!curFmt.b); b.setAttribute('aria-pressed', String(!!curFmt.b)); }
      if (a === 'fmt:u') { b.classList.toggle('on', !!curFmt.u); b.setAttribute('aria-pressed', String(!!curFmt.u)); }
      if (a === 'fmt-color') b.classList.toggle('on', !!curFmt.c);
      if (a === 'fmt-bg') b.classList.toggle('on', !!curFmt.bg);
      if (a === 'list:ul' || a === 'list:ol') {
        const on = textIds.length > 0 && textIds.every((id) => PB.listOf(block(id)) === a.slice(5));
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      }
      if (a === 'coach') {
        const on = ids.length > 0 && ids.every((id) => hid.has(id));
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      }
      if (a === 'pick') { b.textContent = V.picking ? '選択をやめる' : '複数選択'; b.classList.toggle('on', V.picking); b.setAttribute('aria-pressed', String(V.picking)); }
    });
    const selEl = $('#pbSel');
    let msg = '', warn = false;
    if (V.sel.size) {
      msg = `${V.sel.size}行を選んでいます` + (cs.hiddenCount ? `（うち ${cs.hiddenCount}行は「コーチだけ」）` : '');
      warn = cs.hiddenCount > 0;
    } else if (V.picking) {
      msg = '最初の行と最後の行を押すと、続いた行をまとめて選べます';
    } else if (one) {
      if (cs.state === 'inherited' && cs.parent) { msg = `🔒 上の見出し「${cs.parent.text}」が「コーチだけ」のため選手に出ません`; warn = true; }
      else if (cs.state === 'direct') { msg = '🔒 この行は「コーチだけ」（選手に出ません）'; warn = true; }
    }
    selEl.textContent = msg;
    selEl.classList.toggle('pb-sel-co', warn);
  }
  function currentFmt() {
    if (V.ed) {
      const sel = getSelOffsets(V.ed) || (V.lastSel.id === V.now ? [V.lastSel.s, V.lastSel.e] : [0, 0]);
      if (sel[0] === sel[1] && V.nextFmt) return V.nextFmt;
      return PB.styleAt(liveStyles(), sel[0], sel[1]);
    }
    const ids = targets().filter((id) => PB.isText(block(id)));
    if (ids.length === 1) {
      const b = block(ids[0]), len = (b.text || '').length;
      return len ? PB.styleAt(PB.stylesOf(b), 0, len) : { b: false, u: false, c: '', bg: '' };
    }
    return { b: false, u: false, c: '', bg: '' };
  }
  function onSelChange() {
    if (S.tab !== 'playbook' || !V.ed || V.composing) return;
    const sel = getSelOffsets(V.ed);
    if (!sel) return;
    if (V.lastSel.id !== V.now || V.lastSel.s !== sel[0] || V.lastSel.e !== sel[1]) V.nextFmt = null;
    V.lastSel = { id: V.now, s: sel[0], e: sel[1] };
    renderTools();
  }
  /** 選んだ行・今の行の印だけを描き直す */
  function renderMarks() {
    const hid = PB.hiddenIds(blocks());
    for (const v of vis()) { const r = V.rows.get(v.b.id); if (r) { const cls = rowClass(v, hid); if (cls !== r.cls) r.el.className = r.cls = cls; } }
    $$('.pb-ti', toc).forEach((x) => {
      x.classList.toggle('pb-now', x.dataset.id === V.now || V.sel.has(x.dataset.id));
      x.classList.toggle('pb-here', !!V.here && x.dataset.id === V.here);
    });
    renderTools();
  }

  // ------------------------------------------------------------------ 冊の中を探す・「（未定）」へ移る
  /** 探す文字: 書いている行は入力欄の文字、映像の行は画面に出ている題名 */
  const readRow = (b) => {
    if (PB.isMedia(b)) { const m = PB.mediaOf(b); return (infoOf(m) || m).title; }
    return !PB.isText(b) ? '' : V.ed && V.now === b.id ? plainOf(V.ed) : b.text || '';
  };
  const readText = (b) => (PB.isText(b) ? readRow(b) : '');
  const findHits = () => (V.find.q ? PB.findAll(blocks(), V.find.q, readRow) : []);
  function setFind(q) {
    q = q.trim(); if (q === V.find.q) return;
    V.find = { q, id: '', s: -1 };
    render();
  }
  /** 件数とボタンだけを描く。探す欄の文字には触らない（日本語の変換を守る） */
  function renderFind() {
    const f = V.find, hits = findHits(), i = hits.findIndex((h) => h.id === f.id && h.s === f.s), n = PB.undecided(blocks(), readText).length;
    $('#pbHits').textContent = !f.q ? '' : !hits.length ? '見つかりません' : i < 0 ? `${hits.length}件` : `${i + 1} / ${hits.length}件`;
    $$('#pbFind button').forEach((b) => { b.disabled = !hits.length; });
    $('#pbUnd').textContent = `未定 ${n}か所`; $('#pbUnd').classList.toggle('hidden', !n);
  }
  function goFind(d) {
    const q = $('#pbQ').value.trim(); if (q !== V.find.q) setFind(q);
    const f = V.find, hits = findHits(), h = hits[PB.stepHit(blocks(), hits, { id: V.now, s: f.id === V.now ? f.s : -1 }, d)];
    if (!h) return;
    f.id = h.id; f.s = h.s;
    goRow(h.id);
  }
  function goUndecided() {
    const hits = PB.undecided(blocks(), readText), h = hits[PB.stepHit(blocks(), hits, { id: V.now, s: Infinity }, 1)]; // 同じ行の2つ目は飛ばし、次の行へ
    if (h) goRow(h.id);
  }
  /** その行を今の行にして、畳んだ中なら開いて見せる。入力欄は開かない（探す欄のカーソルを残す。書くときは押すか Return） */
  function goRow(id) {
    close(true);
    V.sel = new Set(); V.now = V.anchor = id;
    reveal(id); render();
    const r = V.rows.get(id); if (!r) return;
    const a = doc.getBoundingClientRect(), x = ($('.pb-hit.on', r.t) || r.t).getBoundingClientRect(), vv = window.visualViewport;
    const bottom = Math.min(a.bottom, vv ? vv.offsetTop + vv.height : a.bottom);
    if (x.top < a.top + 8 || x.bottom > bottom - 40) doc.scrollTop += x.top - a.top - (bottom - a.top) / 3;
    const t = $('.pb-ti.pb-now', toc); if (t) t.scrollIntoView({ block: 'nearest' });
  }

  // ------------------------------------------------------------------ 書いている行
  function paint(id, text) {
    const r = V.rows.get(id), b = block(id); if (!r) return;
    const links = V.ed && V.now === id ? V.links : PB.linksOf(b);
    const styles = V.ed && V.now === id ? V.styles : PB.stylesOf(b);
    const html = inkOf(text, links, styles, id);
    if (html !== r.html) r.t.innerHTML = r.html = html;
  }
  /** この行が隠れていたら、出るように開く */
  function reveal(id) {
    const b = block(id); if (!b) return;
    const ran = openRuns([id]); // たたんだまとまりの中なら開く
    if (!ran && shown().some((x) => x.id === id)) return;
    for (const p of PB.parentsOf(blocks(), id)) look.folded.delete(p);
    saveLook(); render();
  }
  function onEdBlur() {
    const ed = V.ed; if (!ed) return;
    V.composing = false; flush();
    // ほかのアプリへ移っただけ・ツールバーのメニューを開いた間は、入力欄を開いたままにする
    setTimeout(() => { if (V.ed === ed && document.activeElement !== ed && document.hasFocus() && !$('.ov, .pb-gmenu, .pb-lgrid, .pb-cpal')) close(); }, 0);
  }
  function edit(id, at = 0) {
    if (V.ed && V.now === id) { V.ed.focus({ preventScroll: true }); setSelOffsets(V.ed, at, at); V.lastSel = { id, s: at, e: at }; return; }
    close(true);
    const b = block(id); if (!b) return;
    reveal(id);
    V.now = id; V.sel = new Set(); V.anchor = id; V.nextFmt = null; V.localUndo = []; V.localRedo = [];
    const r = V.rows.get(id);
    if (!r || !PB.isText(b)) return renderMarks();
    const ed = r.t;
    ed.contentEditable = 'true';
    ed.spellcheck = false;
    ed.setAttribute('role', 'textbox');
    ed.setAttribute('aria-label', PB.isHead(b) ? '見出し' : '本文');
    ed.classList.add('pb-ed');
    V.base = b.text || ''; V.keep = { ...b }; V.ed = ed; V.composing = false;
    syncLinks(b); syncStyles(b);
    V.baseLinks = JSON.parse(JSON.stringify(V.links));
    V.baseStyles = JSON.parse(JSON.stringify(V.styles));
    paint(id, V.base);
    ed.addEventListener('compositionstart', onCompStart);
    ed.addEventListener('compositionend', onCompEnd);
    ed.addEventListener('beforeinput', onBeforeIn);
    ed.addEventListener('input', onEdInput);
    ed.addEventListener('keydown', onType);
    ed.addEventListener('paste', onPaste);
    ed.addEventListener('blur', onEdBlur);
    ed.focus({ preventScroll: true });
    setSelOffsets(ed, at, at);
    V.lastSel = { id, s: at, e: at };
    renderMarks();
    keepInView(r.el);
  }
  function onCompStart() { V.composing = true; clearTimeout(V.timer); }
  function onCompEnd() { V.composing = false; if (V.ed) typed(); }
  function onBeforeIn(e) {
    if (V.composing || e.isComposing) return;
    if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') { e.preventDefault(); newLine(e.inputType === 'insertLineBreak'); return; }
    if (e.inputType === 'historyUndo') { e.preventDefault(); undo(true); return; }
    if (e.inputType === 'historyRedo') { e.preventDefault(); undo(false); return; }
    pushLocalUndo();
  }
  function onEdInput() { if (V.ed) typed(); }
  function typed() {
    const ed = V.ed; if (!ed) return;
    if (V.composing) return; // 変換の途中では DOM を書き換えない・保存しない
    const text = plainOf(ed);
    const sel = getSelOffsets(ed) || [text.length, text.length];
    if (/[\r\n]/.test(text)) { // 改行が入ったときは、そこで行を分ける
      const at = text.search(/[\r\n]/), clean = text.replace(/[\r\n]+/g, ' ');
      V.links = PB.moveLinks(V.links, V.linkText, clean); V.linkText = clean;
      V.styles = PB.moveStyles(V.styles, V.styleText, clean, V.nextFmt); V.styleText = clean; V.nextFmt = null;
      paint(V.now, clean);
      setSelOffsets(ed, at, at);
      return newLine();
    }
    V.links = PB.moveLinks(V.links, V.linkText, text); V.linkText = text;
    V.styles = PB.moveStyles(V.styles, V.styleText, text, V.nextFmt); V.styleText = text;
    if (text !== V.base) V.nextFmt = null;
    if (!V.pasted && sel[0] === sel[1]) {
      const sc = PB.detectShortcut(text, sel[0]);
      if (sc) {
        const b = block(V.now);
        if (b && PB.isText(b)) {
          clearTimeout(V.timer); V.timer = 0;
          const patch = sc.kind === 'heading' ? { id: b.id, t: 'h', lv: sc.lv, indent: 0, text: sc.rest } : { id: b.id, list: sc.list, listStyle: '', text: sc.rest };
          V.links = PB.moveLinks(V.links, text, sc.rest); V.linkText = sc.rest;
          V.styles = PB.moveStyles(V.styles, text, sc.rest, null); V.styleText = sc.rest;
          if (V.links.length || PB.linksOf(b).length) patch.links = V.links;
          if (V.styles.length || PB.stylesOf(b).length) patch.styles = V.styles;
          V.base = sc.rest; V.baseLinks = JSON.parse(JSON.stringify(V.links)); V.baseStyles = JSON.parse(JSON.stringify(V.styles));
          V.localUndo = []; V.localRedo = [];
          save([patch]);
          V.keep = { ...block(b.id) };
          paint(b.id, sc.rest);
          setSelOffsets(ed, 0, 0);
          V.lastSel = { id: b.id, s: 0, e: 0 };
          return renderMarks();
        }
      }
    }
    V.pasted = false;
    paint(V.now, text);
    setSelOffsets(ed, sel[0], sel[1]);
    V.lastSel = { id: V.now, s: sel[0], e: sel[1] };
    clearTimeout(V.timer); V.timer = setTimeout(flush, SAVE_MS);
    renderTools();
  }
  /** 書くのをやめる（書きかけは保存）。quiet: 印を描き直さない（すぐ別の行を開くとき） */
  function close(quiet) {
    const ed = V.ed; if (!ed) return;
    V.composing = false; flush();
    if (V.ed !== ed) return;
    V.ed = null; V.nextFmt = null; V.localUndo = []; V.localRedo = [];
    ed.removeEventListener('compositionstart', onCompStart);
    ed.removeEventListener('compositionend', onCompEnd);
    ed.removeEventListener('beforeinput', onBeforeIn);
    ed.removeEventListener('input', onEdInput);
    ed.removeEventListener('keydown', onType);
    ed.removeEventListener('paste', onPaste);
    ed.removeEventListener('blur', onEdBlur);
    ed.contentEditable = 'false';
    ed.classList.remove('pb-ed');
    ed.removeAttribute('role');
    ed.removeAttribute('aria-label');
    const b = block(V.now); if (b) paint(V.now, b.text || '');
    if (!quiet) renderMarks();
  }
  function keepInView(x) {
    const a = doc.getBoundingClientRect(), r = x.getBoundingClientRect(), vv = window.visualViewport;
    const bottom = Math.min(a.bottom, vv ? vv.offsetTop + vv.height : a.bottom); // iPad では、画面のキーボードに隠れない所まで
    if (r.top < a.top + 8) doc.scrollTop -= a.top + 8 - r.top;
    else if (r.bottom > bottom - 40) doc.scrollTop += Math.min(r.bottom - bottom + 40, r.top - a.top - 8);
  }
  if (window.visualViewport) window.visualViewport.addEventListener('resize', () => { const r = V.ed && V.rows.get(V.now); if (r) keepInView(r.el); });

  /** 行 id の、画面の (x, y) に一番近い文字の位置 */
  function offsetAt(id, x, y) {
    const t = (V.rows.get(id) || {}).t, len = ((block(id) || {}).text || '').length;
    if (!t) return len;
    const box = t.getBoundingClientRect();
    y = clamp(y, box.top + 2, box.bottom - 2);
    let n, o;
    if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); if (p) [n, o] = [p.offsetNode, p.offset]; }
    else if (document.caretRangeFromPoint) { const p = document.caretRangeFromPoint(x, y); if (p) [n, o] = [p.startContainer, p.startOffset]; }
    if (!n || !t.contains(n)) return x < box.left + 4 ? 0 : len;
    const r = document.createRange(); r.setStart(t, 0); r.setEnd(n, o);
    return Math.min(len, r.toString().length);
  }
  /** 書いている行の at 文字目の、画面での位置 */
  function caretRect(at) {
    const t = V.rows.get(V.now).t, w = document.createTreeWalker(t, NodeFilter.SHOW_TEXT);
    let n, left = at, last = null;
    while ((n = w.nextNode())) { last = n; if (left <= n.length) break; left -= n.length; }
    if (!last) return t.getBoundingClientRect();
    const r = document.createRange(); r.setStart(last, Math.min(left, last.length)); r.collapse(true);
    const c = r.getClientRects();
    return c.length ? c[c.length - 1] : t.getBoundingClientRect();
  }

  // ------------------------------------------------------------------ キー
  /** 日本語の変換を決めた Return など。Safari では isComposing が付かず、keyCode が 229 になる */
  const inIME = (e) => e.isComposing || e.keyCode === 229 || V.composing;

  /** 入力欄の中でも外でも同じ操作。したら true */
  function command(e) {
    const c = comboOf(e), m = /^Meta\+Alt\+([0-4])$/.exec(c);
    if (m) { e.preventDefault(); act('lv:' + m[1]); return true; }
    if (c === 'Meta+b') { e.preventDefault(); applyFormat({ toggle: 'b' }); return true; }
    if (c === 'Meta+u') { e.preventDefault(); applyFormat({ toggle: 'u' }); return true; }
    if (c === 'Meta+Shift+c') { e.preventDefault(); const btn = $('#pbColorBtn'); if (btn) colorMenu('c', btn); return true; }
    if (c === 'Meta+Shift+h') { e.preventDefault(); const btn = $('#pbBgBtn'); if (btn) colorMenu('bg', btn); return true; }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.code === 'Backslash' || e.code === 'IntlYen' || e.key === '\\' || e.key === '¥')) { e.preventDefault(); applyFormat(null); return true; }
    if (c === 'Meta+Shift+7') { e.preventDefault(); act('list:ol'); return true; }
    if (c === 'Meta+Shift+8') { e.preventDefault(); act('list:ul'); return true; }
    if (c === 'Tab' || c === 'Shift+Tab') { e.preventDefault(); act(c === 'Tab' ? 'down' : 'up'); return true; }
    return false;
  }
  function onType(e) {
    if (inIME(e)) return;
    if (command(e)) return e.stopPropagation();
    const ed = V.ed, c = comboOf(e), text = plainOf(ed), [s, t] = getSelOffsets(ed) || [0, 0];
    const done = () => { e.preventDefault(); e.stopPropagation(); }; // 画面のほかのキー操作には渡さない
    if (c === 'Meta+z' || c === 'Meta+Shift+z') {
      done(); return undo(c === 'Meta+z');
    }
    if (c === 'Enter' || c === 'Shift+Enter') { done(); return newLine(c === 'Shift+Enter'); }
    if (c === 'Escape') { done(); return close(); }
    if (c === 'Backspace' && !s && !t) { done(); return joinBack(); }
    if (s !== t || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
    if (c === 'ArrowUp' || c === 'ArrowDown') {
      const up = c === 'ArrowUp', box = V.rows.get(V.now).t.getBoundingClientRect(), r = caretRect(s);
      if (up ? r.top - box.top > r.height * 0.9 : box.bottom - r.bottom > r.height * 0.9) return; // 折り返した行の中
      const n = beside(up ? -1 : 1); if (!n) return;
      done();
      keepInView(V.rows.get(n).el);
      const nb = V.rows.get(n).t.getBoundingClientRect();
      return edit(n, offsetAt(n, r.left, up ? nb.bottom - 3 : nb.top + 3));
    }
    if (c === 'ArrowLeft' && !s) { const n = beside(-1); if (n) { done(); edit(n, (block(n).text || '').length); } }
    if (c === 'ArrowRight' && s === text.length) { const n = beside(1); if (n) { done(); edit(n, 0); } }
  }
  /** 今の行の前（-1）・次（1）の、書ける行 */
  function beside(d) {
    const l = shown(); let i = l.findIndex((b) => b.id === V.now);
    if (i < 0) return '';
    do i += d; while (l[i] && !PB.isText(l[i]));
    return l[i] ? l[i].id : '';
  }

  /** toBody: 見出しの行で ⇧Return。次を本文にする */
  function newLine(toBody = false) {
    const ed = V.ed; if (!ed) return;
    let text = plainOf(ed), [from, to] = getSelOffsets(ed) || [text.length, text.length];
    if (from !== to) {
      const nextText = text.slice(0, from) + text.slice(to);
      V.links = PB.moveLinks(V.links, V.linkText, nextText); V.linkText = nextText;
      V.styles = PB.moveStyles(V.styles, V.styleText, nextText, null); V.styleText = nextText;
      text = nextText; paint(V.now, text); setSelOffsets(ed, from, from);
    }
    flush();
    const list = blocks(), i = list.findIndex((b) => b.id === V.now), b = list[i];
    if (!b) return;
    const head = PB.isHead(b), lk = PB.listOf(b), ls = PB.listStyleOf(b);
    if (!text && !toBody) {
      if (head) {
        const lv = PB.lvOf(b);
        save([lv < PB.MAX_LV ? { id: b.id, lv: lv + 1 } : { id: b.id, t: 'p', indent: 0, list: false, listStyle: '' }]);
        V.keep = { ...block(b.id) };
        ed.focus({ preventScroll: true }); setSelOffsets(ed, 0, 0);
        const r = V.rows.get(b.id); if (r) keepInView(r.el);
        return renderMarks();
      }
      const ind = PB.indentOf(b);
      if (ind > 0 || lk) {
        save([ind > 0 ? { id: b.id, indent: ind - 1 } : { id: b.id, list: false, listStyle: '' }]);
        V.keep = { ...block(b.id) };
        ed.focus({ preventScroll: true }); setSelOffsets(ed, 0, 0);
        const r = V.rows.get(b.id); if (r) keepInView(r.el);
        return renderMarks();
      }
    }
    const top = !from && !!text && !(toBody && head), id = rid();
    const { orders: [order], patches } = PB.place(list, top ? i : i + 1, 1);
    const body = toBody && head;
    const listProps = lk && !body ? { list: lk, ...(ls ? { listStyle: ls } : {}) } : {};
    const row = { id, bookId: V.book, order, text: '', ...(body ? { t: 'p', indent: 0 } : head ? { t: 'h', lv: PB.lvOf(b) } : { t: 'p', indent: PB.indentOf(b) }), ...listProps };
    if (!top && from < text.length) {
      const [mine, next] = PB.splitLinks(PB.linksOf(b), text, from);
      const [sMine, sNext] = PB.splitStyles(PB.stylesOf(b), from);
      Object.assign(row, { text: text.slice(from) }, next.length ? { links: next } : {}, sNext.length ? { styles: sNext } : {});
      patches.push({ id: b.id, text: text.slice(0, from), ...(next.length ? { links: mine } : {}), ...(sNext.length ? { styles: sMine } : {}) });
      V.base = V.linkText = V.styleText = text.slice(0, from);
      V.links = V.baseLinks = JSON.parse(JSON.stringify(mine));
      V.styles = V.baseStyles = JSON.parse(JSON.stringify(sMine));
      paint(b.id, V.base);
    }
    save([...patches, row]);
    if (top) { setSelOffsets(ed, 0, 0); return keepInView(V.rows.get(b.id).el); }
    edit(id, 0);
  }
  /** 行の頭で ⌫: リストを外す → 見出しは本文に・字下げを1段戻す → 前の行とつなげる */
  function joinBack() {
    flush();
    const list = blocks(), i = list.findIndex((b) => b.id === V.now), b = list[i];
    if (!b) return;
    if (PB.listOf(b)) { save([{ id: b.id, list: false, listStyle: '' }]); V.keep = { ...block(b.id) }; return renderMarks(); }
    if (PB.isHead(b)) return act('lv:0');
    if (PB.isBody(b) && PB.indentOf(b) > 0) { save([{ id: b.id, indent: PB.indentOf(b) - 1 }]); V.keep = { ...block(b.id) }; return renderMarks(); }
    const p = list[i - 1], text = b.text || ''; if (!p) return;
    const hid = PB.hiddenIds(list);
    if (text && hid.has(b.id) && !hid.has(p.id)) return toast('「コーチだけ」の行は、選手に見せる行とつなげられません', '', 5000);
    if (!PB.isText(p)) { // 前が、つなげられない行: 空の行なら消すだけ
      const n = beside(-1); if (text) return;
      close(true); save([], [b.id]); if (n) edit(n, (block(n).text || '').length);
      return;
    }
    const pText = p.text || '', at = pText.length;
    reveal(p.id);
    close(true);
    const more = PB.linksOf(b), sMore = PB.stylesOf(b);
    save(text ? [{ id: p.id, text: pText + text, ...(more.length ? { links: PB.joinLinks(PB.linksOf(p), pText, more) } : {}), ...(sMore.length ? { styles: PB.joinStyles(PB.stylesOf(p), at, sMore) } : {}) }] : [], [b.id]);
    edit(p.id, at);
  }

  // ------------------------------------------------------------------ 操作（ボタンとキーで共通）
  function apply(r) {
    if (r.error) return toast(r.error);
    if (r.patches.length) save(r.patches);
  }
  const LIST_MENUS = {
    ul: [['', '自動', ['•', '◦', '▪']], ['disc', '黒丸', ['•', '•', '•']], ['circle', '白丸', ['◦', '◦', '◦']], ['square', '四角', ['▪', '▪', '▪']], ['dash', 'ハイフン', ['–', '–', '–']]],
    ol: [['', '自動', ['1.', 'a.', 'i.']], ['dec', '数字', ['1.', '2.', '3.']], ['alpha', '英字', ['a.', 'b.', 'c.']], ['roman', 'ローマ', ['i.', 'ii.', 'iii.']], ['paren', 'かっこ', ['(1)', '(2)', '(3)']], ['circle', '丸数字', ['①', '②', '③']]],
  };
  const STYLE_ITEMS = [
    { lv: 0, label: '標準テキスト', cls: 'p', key: 'Meta+Alt+0' },
    { lv: 1, label: '見出し 1', cls: 'h1', key: 'Meta+Alt+1' },
    { lv: 2, label: '見出し 2', cls: 'h2', key: 'Meta+Alt+2' },
    { lv: 3, label: '見出し 3', cls: 'h3', key: 'Meta+Alt+3' },
    { lv: 4, label: '見出し 4', cls: 'h4', key: 'Meta+Alt+4' },
  ];
  function openPbPopover(anchor, cls, html, onPick) {
    const had = V.ed;
    const layer = $('#layer') || document.body;
    $$('.pb-gmenu, .pb-lgrid, .pb-cpal').forEach((x) => x.remove());
    const pop = document.createElement('div');
    pop.className = cls;
    pop.setAttribute('role', 'menu');
    pop.innerHTML = html;
    layer.appendChild(pop);
    const ar = anchor.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    const left = Math.max(8, Math.min(ar.left, innerWidth - pr.width - 8));
    const top = ar.bottom + 4 + pr.height > innerHeight - 8 ? Math.max(8, ar.top - pr.height - 4) : ar.bottom + 4;
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    const styleBtn = $('#pbStyleBtn'), bookBtn = $('#pbBookBtn');
    if (anchor === styleBtn) styleBtn.setAttribute('aria-expanded', 'true');
    if (anchor === bookBtn) bookBtn.setAttribute('aria-expanded', 'true');
    let closed = false;
    const closePop = () => {
      if (closed) return; closed = true;
      pop.remove();
      if (anchor === styleBtn) styleBtn.setAttribute('aria-expanded', 'false');
      if (anchor === bookBtn) bookBtn.setAttribute('aria-expanded', 'false');
      document.removeEventListener('mousedown', onOut, true);
      document.removeEventListener('keydown', onKey, true);
      if (had && had.isConnected) had.focus({ preventScroll: true });
    };
    const onOut = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) closePop(); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return closePop(); }
      const btns = [...pop.querySelectorAll('button')];
      const i = btns.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); btns[(i + 1) % btns.length].focus(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); btns[(i - 1 + btns.length) % btns.length].focus(); }
      if (e.key === 'Enter' && i >= 0) { e.preventDefault(); e.stopPropagation(); btns[i].click(); }
    };
    pop.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
    pop.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
    pop.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      const val = b.dataset.v;
      closePop();
      onPick(val);
    });
    document.addEventListener('mousedown', onOut, true);
    document.addEventListener('keydown', onKey, true);
  }
  function bookPickMenu(anchor) {
    const bs = books();
    const html = BOOK_KINDS.map(([k, lbl]) => {
      const list = bs.filter((b) => bookKind(b) === k);
      if (!list.length) return '';
      return `<div class="pb-lgrid-h">${esc(lbl)}</div>` + list.map((b) => `<button type="button" class="pb-gm-item${b.id === V.book ? ' on' : ''}" data-v="${esc(b.id)}" role="menuitem"><i class="pb-gm-ck">${b.id === V.book ? '✓' : ''}</i><span>${esc(b.name || '名前のない冊')}</span></button>`).join('');
    }).join('');
    if (!html) return;
    openPbPopover(anchor, 'pb-gmenu', html, (id) => { if (id && id !== V.book) openBook(id); });
  }
  function colorMenu(prop, anchor) {
    const isBg = prop === 'bg';
    const list = isBg ? BG_COLORS : TEXT_COLORS;
    const cur = currentFmt()[prop] || '';
    const html = `<div class="pb-lgrid-h">${isBg ? 'ハイライトの色' : '文字の色'}</div><div class="pb-cpal-grid">`
      + list.map(([v, label]) => `<button type="button" class="pb-csw${!v ? ' is-none' : ''}${cur === v ? ' on' : ''}" data-v="${esc(v)}" role="menuitem" title="${esc(label)}"><i class="${v ? (isBg ? `pb-sw-bg-${v}` : `pb-sw-tc-${v}`) : 'pb-sw-none'}">${v ? '' : '×'}</i><span>${esc(label)}</span></button>`).join('') + '</div>';
    openPbPopover(anchor, 'pb-cpal', html, (v) => { applyFormat({ [prop]: v }); });
  }
  function applyFormat(patch) {
    if (V.composing) return;
    if (V.ed) {
      const text = plainOf(V.ed);
      const sel = getSelOffsets(V.ed) || (V.lastSel.id === V.now ? [V.lastSel.s, V.lastSel.e] : [0, 0]);
      if (sel[0] === sel[1]) {
        if (patch === null) V.nextFmt = { b: false, u: false, c: '', bg: '' };
        else {
          const cur = V.nextFmt ? { ...V.nextFmt } : PB.styleAt(liveStyles(), sel[0], sel[1]);
          if (patch.toggle === 'b') cur.b = !cur.b;
          else if (patch.toggle === 'u') cur.u = !cur.u;
          else Object.assign(cur, patch);
          V.nextFmt = cur;
        }
        renderTools();
        if (V.ed) V.ed.focus({ preventScroll: true });
        return;
      }
      pushLocalUndo();
      V.styles = PB.applyStyle(liveStyles(), text.length, sel[0], sel[1], patch);
      V.styleText = text;
      V.nextFmt = null;
      paint(V.now, text);
      setSelOffsets(V.ed, sel[0], sel[1]);
      V.lastSel = { id: V.now, s: sel[0], e: sel[1] };
      flush();
      renderTools();
      if (V.ed) V.ed.focus({ preventScroll: true });
      return;
    }
    const ids = targets().filter((id) => PB.isText(block(id)));
    if (!ids.length) return;
    const patches = ids.map((id) => {
      const b = block(id), len = (b.text || '').length;
      return { id, styles: PB.applyStyle(PB.stylesOf(b), len, 0, len, patch) };
    });
    save(patches);
    renderMarks();
  }
  function styleMenu(anchor) {
    flush();
    const ids = targets().filter((id) => PB.isText(block(id)));
    if (!ids.length) return;
    const one = ids.length === 1 ? block(ids[0]) : null;
    const cur = !one ? -1 : PB.isHead(one) ? PB.lvOf(one) : 0;
    const html = STYLE_ITEMS.map((it) => `<button type="button" class="pb-gm-item pb-gm-${it.cls}${cur === it.lv ? ' on' : ''}" data-v="${it.lv}" role="menuitem"><i class="pb-gm-ck">${cur === it.lv ? '✓' : ''}</i><span>${it.label}</span><small>${esc(comboLabel(it.key))}</small></button>`).join('');
    openPbPopover(anchor, 'pb-gmenu', html, (val) => { act('lv:' + val); });
  }
  function listStyleMenu(kind, anchor) {
    flush();
    const ids = targets();
    if (!ids.length) return;
    const one = ids.length === 1 ? block(ids[0]) : null;
    const cur = one && PB.listOf(one) === kind ? PB.listStyleOf(one) : null;
    const html = `<div class="pb-lgrid-h">${kind === 'ol' ? '番号付きリストの形式' : '箇条書きの記号'}</div><div class="pb-lgrid-items">`
      + LIST_MENUS[kind].map(([value, label, marks]) => `<button type="button" class="pb-lcard${cur === value ? ' on' : ''}" data-v="${esc(value)}" role="menuitem" title="${esc(label)}">
          <div class="pb-lprev">${marks.map((mk, idx) => `<div class="pb-lprow d${idx}"><span>${esc(mk)}</span><i></i></div>`).join('')}</div>
          <small>${esc(label)}</small>
        </button>`).join('') + '</div>';
    openPbPopover(anchor, 'pb-lgrid', html, (v) => {
      apply(PB.setList(blocks(), ids, kind, v));
      renderMarks();
    });
  }
  async function moreMenu(anchor) {
    const had = V.ed;
    const v = await popMenu(anchor, [{ value: 'back', label: '↑ 上へ動かす' }, { value: 'fwd', label: '↓ 下へ動かす' }, { sep: true }, { value: 'del', label: '行を消す' }]);
    if (had) had.focus({ preventScroll: true });
    if (v) act(v);
  }
  function act(a) {
    if (a === 'video') return addVideo();
    if (a === 'undo') return undo(true);
    if (a === 'redo') return undo(false);
    if (a === 'fmt:b') return applyFormat({ toggle: 'b' });
    if (a === 'fmt:u') return applyFormat({ toggle: 'u' });
    if (a === 'fmt:clear') return applyFormat(null);
    flush();
    const list = blocks(), ids = targets();
    if (a === 'pick') { V.picking = !V.picking; if (V.picking) { close(); V.anchor = ''; } else V.sel = new Set(); return renderMarks(); }
    if (!ids.length) return;
    if (a === 'del') return removeRows(ids);
    if (a === 'coach') return setCoach(list, ids);
    if (a.startsWith('lv:')) apply(PB.setLevel(list, ids, +a.slice(3)));
    else if (a === 'list:ul' || a === 'list:ol') apply(PB.setList(list, ids, a.slice(5)));
    else if (a === 'up' || a === 'down') apply(PB.shift(list, ids, a === 'up' ? -1 : 1));
    else if (a === 'back' || a === 'fwd') {
      const t = PB.stepTarget(list, ids, a === 'back' ? -1 : 1), p = t && PB.move(list, ids, t.before);
      if (!p) return toast(a === 'back' ? 'これより上には動かせません' : 'これより下には動かせません');
      save(p);
    }
    if ((a === 'up' || a === 'down' || a === 'back' || a === 'fwd') && ids.some((id) => PB.isMedia(block(id))) && openRuns(ids)) render();
    const had = V.ed;
    if (!V.sel.size) reveal(ids[0]);
    if (had) had.focus({ preventScroll: true });
    const r = V.rows.get(ids[0]); if (r) keepInView(r.el);
    renderMarks();
  }
  /** 「コーチだけ」を付ける・外す。外すときは、上の見出しで隠れている行は変わらない */
  function setCoach(list, ids) {
    const hid = PB.hiddenIds(list), off = ids.every((id) => hid.has(id));
    if (!off) {
      const toOn = ids.filter((id) => !hid.has(id));
      if (!toOn.length) return;
      const step = saveAs(toOn.map((id) => ({ id, coachOnly: true })));
      return undone(`${toOn.length}行を「コーチだけ」にしました（選手サイトに出ません）`, step);
    }
    const inside = new Set(PB.withInside(list, ids)); // 見出しを外したら、その中の「コーチだけ」はそのまま残す
    const on = ids.filter((id) => block(id).coachOnly), after = list.map((b) => (on.includes(b.id) ? { ...b, coachOnly: false } : b));
    const step = on.length ? saveAs(on.map((id) => ({ id, coachOnly: false }))) : null;
    const left = PB.hiddenIds(after);
    if (ids.some((id) => left.has(id))) return toast('上の見出しが「コーチだけ」なので、この行も選手には出ません。出すには、上の見出しの「コーチだけ」を外してください', '', 8000);
    const n = [...inside].filter((id) => left.has(id)).length;
    if (n) return undone(`「コーチだけ」を外しました（中に「コーチだけ」の行が、あと${n}行あります）`, step);
    if (on.length) undone(`${on.length}行の「コーチだけ」を外しました`, step);
  }
  /** 選手サイトでの見え方（見せる設定でない冊も）。公開用のファイルと同じ中身から作る */
  function preview(bookId) {
    close(); closeVideo();
    const b = get('playbooks', bookId || V.book); if (!b) return;
    const { bundle, out } = KFRSite.build(S.db, { clipTitle, only: b }), info = KFRSite.bookInfo(S.db, b.id);
    const rows = bundle ? bundle.doc : [];
    const foldEnd = (i) => {
      const r = rows[i];
      if (r.t === 'h') { let j = i + 1; while (j < rows.length && !(rows[j].t === 'h' && rows[j].lv <= r.lv)) j++; return j; }
      if (r.t === 'p') {
        const ind = r.i || 0; let j = i + 1, last = i + 1;
        while (j < rows.length && rows[j].t !== 'h') {
          if (rows[j].t === 'p') { if ((rows[j].i || 0) <= ind) break; last = j + 1; }
          else if (last > i + 1) last = j + 1; else break;
          j++;
        }
        return last;
      }
      return i + 1;
    };
    const foldable = rows.map((_, i) => i).filter((i) => foldEnd(i) > i + 1);
    const vid = (r) => { const rl = r.k === 'reel' ? reelLabel(PB.parseReelUrl(r.url)) : ''; return `<div class="pbv-v">▶ ${esc(r.title || rl || KIND[r.k])}${r.k === 'playlist' ? `<small>プレイリスト ・ ${r.m.length}本</small>` : r.k === 'reel' ? `<small>${esc(rl)}</small>` : r.k === 'play' ? '<small>プレーの図</small>' : ''}</div>`; };
    const body = (r) => {
      const text = r.text || '';
      const lnks = (r.links || []).map((l) => ({ s: l.s, e: l.e, l }));
      return layer(lnks, (h) => `<u>${h}</u>`, layer(r.st || [], (h, st) => `<span class="${styleCls(st, 'pbv')}">${h}</span>`, (s, e) => mark(text.slice(s, e))))(0, text.length);
    };
    const mk = (r) => { const m = r.lm || (r.li ? '•' : ''); return m ? `<span class="pbv-lm">${esc(m)}</span>` : ''; };
    let curLv = 0;
    const row = (r, i) => {
      if (r.t === 'h') curLv = r.lv || 1;
      const u = r.t === 'h' ? 0 : curLv;
      const has = foldEnd(i) > i + 1;
      const btn = has ? `<button class="pbv-f" type="button" data-f="${i}" aria-label="開く・畳む">▾</button>` : '<span class="pbv-f pbv-fn"></span>';
      const inner = r.t === 'v' ? `<div class="${[u >= 2 && `pbv-u${u}`, r.i && `pbv-i${r.i}`].filter(Boolean).join(' ')}">${vid(r)}</div>` : r.t === 'h'
        ? `<div class="pbv-h pbv-h${r.lv}"${has ? ` data-fh="${i}"` : ''}>${btn}${mk(r)}<span class="pbv-tx">${body(r) || '<br>'}</span></div>`
        : `<div class="pbv-p${u >= 2 ? ` pbv-u${u}` : ''} pbv-i${r.i || 0}">${btn}${mk(r)}<span class="pbv-tx">${body(r) || '<br>'}</span></div>`;
      return `<div class="pbv-r" data-ri="${i}">${inner}${(r.more || []).map(vid).join('')}</div>`;
    };
    const chips = [
      `<span class="pbv-chip">選手に出る行 ${info.rows}行</span>`,
      info.coach ? `<span class="pbv-chip">🔒 コーチだけ ${info.coach}行は出ません</span>` : '',
      info.undecided ? `<span class="pbv-chip warn">（未定）が ${info.undecided}か所</span>` : '',
      out ? `<span class="pbv-chip warn">見られない映像 ${out}本は出ません</span>` : '',
    ].filter(Boolean).join('');
    const emptyMsg = info.coach
      ? 'すべての行が「コーチだけ」に設定されているため、選手には表示されません。'
      : 'まだ中身が書かれていないため、選手に出る行はありません。';
    modal('プレビュー', `<div class="pbv-stats">${pubBadge('book', b)}${chips}</div>
      <div class="pbv-bar"><button type="button" class="btn sec xs" data-pbv="wide">広く表示</button>${foldable.length ? '<button type="button" class="btn sec xs" data-pbv="fold-all">すべて畳む</button>' : ''}</div>
      <div class="pbv"><div class="pbv-n">${esc(b.name || '')}</div>${rows.length ? rows.map(row).join('') : `<p class="pbv-empty muted small">${emptyMsg}</p>`}</div>
      <p class="muted small">三角ボタンや見出しを押して開いたり畳んだりできます。選手の画面では ▶ や下線の文字を押すと映像が流れます（ここでは流れません）。</p>`, [['ok', '閉じる', '']], {
      width: 460, onOpen: (ov) => {
        const box = $('.pbv', ov), shut = new Set();
        const wide = $('[data-pbv="wide"]', ov), foldAll = $('[data-pbv="fold-all"]', ov);
        wide.addEventListener('click', () => { const on = ov.classList.toggle('pbv-wide'); wide.textContent = on ? 'スマホの幅にする' : '広く表示'; });
        const draw = () => {
          let hide = 0;
          rows.forEach((r, i) => {
            const el = $(`[data-ri="${i}"]`, box), off = i < hide;
            el.style.display = off ? 'none' : '';
            const f = $(`[data-f="${i}"]`, el);
            if (f) { f.textContent = shut.has(i) ? '▸' : '▾'; if (!off && shut.has(i)) hide = Math.max(hide, foldEnd(i)); }
          });
          if (foldAll) foldAll.textContent = foldable.every((i) => shut.has(i)) ? 'すべて開く' : 'すべて畳む';
        };
        if (foldAll) foldAll.addEventListener('click', () => {
          const allShut = foldable.every((i) => shut.has(i));
          shut.clear();
          if (!allShut) for (const i of foldable) shut.add(i);
          draw();
        });
        box.addEventListener('click', (e) => {
          const t = e.target.closest('[data-f], [data-fh]'); if (!t) return;
          const i = +(t.dataset.f ?? t.dataset.fh);
          if (shut.has(i)) shut.delete(i); else shut.add(i);
          draw();
        });
      },
    });
  }
  async function removeRows(ids) {
    const list = blocks(), all = PB.withInside(list, ids);
    let gone = ids;
    if (all.length > ids.length) {
      const heads = ids.filter((id) => PB.isHead(block(id))).length;
      const r = await modal(heads > 1 ? `見出し${heads}つを消します` : '見出しを消します', `<p class="muted">選んでいない行が、中に ${all.length - ids.length}行あります。「見出しだけ」を選ぶと、その行は残り、すぐ上の見出しの中身になります。</p>`,
        [['cancel', 'キャンセル', 'sec'], ['only', '見出しだけ', 'sec'], ['all', '中身ごと', 'danger']]);
      if (r.act !== 'only' && r.act !== 'all') return;
      if (r.act === 'all') gone = all;
      gone = gone.filter(block);
      if (!gone.length) return;
    }
    const set = new Set(gone), i = list.findIndex((b) => set.has(b.id));
    close(true); V.now = ''; V.sel = new Set(); V.anchor = '';
    const step = save([], gone);
    const next = blocks()[Math.max(0, i - 1)];
    V.now = next ? next.id : '';
    renderMarks();
    undone(`${gone.length}行を消しました`, step);
  }

  function removeMedia(id) {
    const b = block(id); if (!b || !PB.isMedia(b)) return;
    const list = blocks(), i = list.findIndex((x) => x.id === id);
    if (V.vid && V.vid.row === id) closeVideo();
    if (V.now === id) V.now = '';
    V.sel.delete(id);
    const step = save([], [id]);
    const next = blocks()[Math.max(0, i - 1)];
    if (!V.now && next) V.now = next.id;
    renderMarks();
    undone('映像・図を消しました', step);
  }
  async function bookMenu(anchor, bookId) {
    const b = get('playbooks', bookId || V.book); if (!b) return;
    const k = bookKind(b), otherKind = k === 'stock' ? 'base' : 'stock';
    const v = await popMenu(anchor, [
      { label: 'プレビュー', value: 'preview' },
      { label: 'PDF出力…', value: 'pdf' },
      { sep: true },
      S.views.share.site.menuItem('book', b.id),
      { label: '名前を変える…', value: 'name' },
      { label: `「${kindLabel(otherKind)}」へ移す`, value: 'kind' },
      { sep: true },
      { label: 'この冊を消す…', value: 'del' },
    ]);
    if (v === 'preview') return preview(b.id);
    if (v === 'site') { await S.views.share.site.toggle('book', b.id); return render(); }
    if (v === 'pdf') return exportPdf(b.id);
    if (v === 'name') {
      const name = await promptBox('冊の名前を変える', '名前', b.name || '');
      if (name) { put('playbooks', { id: b.id, name }); HISTORY.commit(); }
    }
    if (v === 'kind') {
      put('playbooks', { id: b.id, kind: otherKind }); HISTORY.commit();
      toast(`「${kindLabel(otherKind)}」へ移しました`);
      render();
    }
    if (v === 'del') {
      const rows = PB.blocksOf(S.db.pbBlocks, b.id).map((x) => x.id);
      if (!await okToDelete('playbooks', [b.id], `「${b.name}」を消しますか？`, `中の ${rows.length}行も一緒に消えます。`)) return;
      if (V.book === b.id) close();
      HISTORY.commit();
      together(() => { if (rows.length) del('pbBlocks', rows); del('playbooks', [b.id]); });
      undone(`「${b.name}」を消しました${rows.length ? `。中の${rows.length}行も消えました` : ''}`, HISTORY.commit());
    }
  }
  async function newBook(defaultKind) {
    const initKind = defaultKind === 'stock' ? 'stock' : (V.filter === 'stock' ? 'stock' : 'base');
    const r = await modal('新しい冊', `
      <label class="fld"><span>名前（あとで変えられます）</span><input type="text" name="name" maxlength="80" placeholder="例：2026シーズン 基本プレーブック"></label>
      <div class="fld"><span>種類</span>
        ${BOOK_KINDS.map(([k, title, desc]) => `<label class="ck"><input type="radio" name="kind" value="${k}"${k === initKind ? ' checked' : ''}><span><b>${esc(title)}</b><br><small class="muted">${esc(desc)}</small></span></label>`).join('')}
      </div>`, [['cancel', 'キャンセル', 'sec'], ['ok', '作成', '']]);
    if (r.act !== 'ok') return;
    const name = String(r.vals.name || '').trim();
    if (!name) return toast('名前を入力してください');
    const kind = r.vals.kind === 'stock' ? 'stock' : 'base';
    const last = books().pop();
    HISTORY.commit();
    const [b] = [].concat(put('playbooks', { name, kind, order: last ? (last.order || 0) + PB.STEP : PB.STEP, show: false }) || []);
    HISTORY.commit();
    if (b) openBook(b.id);
  }
  /**
   * PDF の HTML（Mac は printToPDF、ウェブは印刷画面）。2027-01-02 川野辺の指定で、部の Play Book（Google ドキュメント）の形に合わせる:
   * 表紙（題名だけ）→ 目次（ページ数つき）→ 本文は見出しごとに改ページせず続けて流す。各ページの上に「冊の名前  日付 更新」、下にページ番号。
   * プレーの図は小さいフレームを横に並べて真ん中に置き、下に題名。映像の行は入れない
   */
  function buildPdfHtml(b, { includeCoach = false, includeToc = true, landscape = false, fontSize = 'normal', picked = null, pageOf = null } = {}) {
    const all = PB.blocksOf(S.db.pbBlocks, b.id);
    const hid = PB.hiddenIds(all);
    const shown = includeCoach ? all.filter((x) => PB.isText(x) || PB.isMedia(x)) : PB.forPlayers(all);
    // 選んだ見出し1・2の中だけ。映像（クリップ・プレイリスト・Instagram）の行は紙では見られないので入れない。プレーの図だけ残す
    // 中身のなくなった見出しは外す（PB.pruneEmptyHeads）
    const list = PB.pruneEmptyHeads((picked ? PB.pdfPick(shown, picked) : shown).filter((x) => !PB.isMedia(x) || x.t === 'play'));
    const markers = PB.listMarkers(list);
    const fs = fontSize === 'small' ? '9.5pt' : fontSize === 'large' ? '12pt' : '10.5pt';
    const heads = list.filter((x) => PB.isHead(x) && PB.lvOf(x) <= 3);
    const upd = new Date(Math.max(b.updatedAt || 0, ...all.map((x) => x.updatedAt || 0)) || Date.now()); // 最後に書き換えた日
    const dateStr = `${upd.getFullYear()}/${String(upd.getMonth() + 1).padStart(2, '0')}/${String(upd.getDate()).padStart(2, '0')}`;
    const cssStr = (t) => `"${String(t).replace(/["\\\n]/g, ' ')}"`;
    const fmtText = (x) => {
      const text = x.text || '';
      const links = PB.locate(text, PB.linksOf(x)).on;
      const styles = PB.stylesOf(x);
      const renderPlain = (s) => esc(s).replace(/[（(]未定[）)]/g, '<mark>$&</mark>');
      return layer(links, (h) => h, // 文字に付けた映像の印も出さない
        layer(styles, (h, st) => `<span class="${styleCls(st, 's')}">${h}</span>`,
          (s, e) => renderPlain(text.slice(s, e))))(0, text.length);
    };
    const figure = (x) => {
      const m = PB.mediaOf(x), info = infoOf(m) || m;
      if (!info.play) return `<div class="fig"><div class="cap muted">${esc(GONE_PLAY)}</div></div>`;
      const steps = info.play.data.steps;
      const frames = steps.map((st, i) => `<figure><figcaption>${steps.length > 1 ? `Frame ${i + 1}` : ''}${st.notes ? `${steps.length > 1 ? ' ' : ''}${esc(st.notes)}` : ''}</figcaption><img src="${courtImg(info.play, i, 360)}" alt=""></figure>`).join('');
      return `<div class="fig n${Math.min(steps.length, 5)}"><div class="frames">${frames}</div>${info.title ? `<div class="cap">${esc(info.title)}</div>` : ''}</div>`;
    };
    let curLv = 0, first = true;
    const bodyHtml = list.map((x) => {
      const co = includeCoach && hid.has(x.id);
      const mk = markers.get(x.id) || '';
      const mkHtml = mk ? `<span class="mk">${esc(mk)}</span>` : '';
      const coTag = includeCoach && x.coachOnly ? '<span class="cotag">コーチだけ</span>' : '';
      if (PB.isHead(x)) {
        const lv = PB.lvOf(x); curLv = lv;
        const rule = lv === 1 && !first; first = false;
        return `<div class="row h h${lv}${rule ? ' rule' : ''}${co ? ' co' : ''}" data-id="${esc(x.id)}">${mkHtml}<span class="tx">${fmtText(x) || '&nbsp;'}</span>${coTag}</div>`;
      }
      first = false;
      if (PB.isMedia(x)) return `<div class="row media${co ? ' co' : ''}">${figure(x)}${coTag}</div>`;
      return `<div class="row p u${curLv} i${PB.indentOf(x)}${co ? ' co' : ''}">${mkHtml}<span class="tx">${fmtText(x) || '&nbsp;'}</span>${coTag}</div>`;
    }).join('');
    const tocHtml = includeToc && heads.length ? `
      <section class="toc">
        <div class="toc-t">${esc(b.name || 'プレーブック')}</div>
        <ul>${heads.map((x) => {
          const mk = markers.get(x.id), pn = pageOf && pageOf.get(x.id);
          return `<li class="tl${PB.lvOf(x)}${includeCoach && hid.has(x.id) ? ' co' : ''}"><span class="tt">${mk ? `${esc(mk)} ` : ''}${esc(x.text || '（名前のない見出し）')}</span><span class="dots"></span><span class="pn">${pn || ''}</span></li>`;
        }).join('')}</ul>
      </section>` : '';
    return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${esc(b.name || 'プレーブック')}</title>
<style>
@page { size: A4 ${landscape ? 'landscape' : 'portrait'}; margin: 18mm 16mm 16mm;
  @top-right { content: ${cssStr(`${b.name || 'プレーブック'}  ${dateStr} 更新`)}; font-size: 8pt; color: #444; }
  @bottom-center { content: counter(page); font-size: 9pt; color: #444; } }
@page cover { @top-right { content: none; } @bottom-center { content: none; } }
* { box-sizing: border-box; }
body { margin: 0; color: #111; background: #fff; font: ${fs}/1.6 -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.cover { page: cover; min-height: ${landscape ? '160mm' : '245mm'}; display: flex; flex-direction: column; justify-content: center; align-items: center; text-align: center; gap: 28px; break-after: page; page-break-after: always; }
.cover h1 { margin: 0; font-size: 1.7em; font-weight: 500; line-height: 1.4; }
.cover .sub { font-size: 1.15em; }
.cover .note { font-size: 0.85em; color: #555; }
.toc { break-after: page; page-break-after: always; font-size: 0.92em; }
.toc-t { font-weight: 700; margin-bottom: 8px; }
.toc ul { list-style: none; margin: 0; padding: 0; }
.toc li { display: flex; align-items: baseline; gap: 4px; padding: 1px 0; break-inside: avoid; }
.toc li .tt { flex: none; max-width: 80%; }
.toc li .dots { flex: 1; border-bottom: 1px dotted #777; transform: translateY(-3px); min-width: 12px; }
.toc li .pn { flex: none; min-width: 1.6em; text-align: right; font-variant-numeric: tabular-nums; }
.toc li.tl2 { padding-left: 1.2em; } .toc li.tl3 { padding-left: 2.4em; }
.toc li.co .tt { color: #7A6220; }
.row { display: flex; align-items: flex-start; gap: 4px; padding: 1px 0; position: relative; }
.row.h { font-weight: 700; break-after: avoid; page-break-after: avoid; break-inside: avoid; }
.row.h1 { font-size: 1.3em; line-height: 1.4; margin: 14px 0 8px; }
.row.h1.rule { border-top: 1px solid #999; padding-top: 18px; margin-top: 20px; }
.row.h2 { font-size: 1.12em; line-height: 1.45; margin: 14px 0 4px; }
.row.h3 { font-size: 1.02em; line-height: 1.45; margin: 10px 0 2px; }
.row.h4 { font-size: 0.98em; margin: 6px 0 2px; }
.row.p { orphans: 2; widows: 2; }
.row.i1 { margin-left: 1.6em; } .row.i2 { margin-left: 3.2em; }
.mk { flex: none; min-width: 1.3em; text-align: right; }
.tx { flex: 1; min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.s-b { font-weight: 700; } .s-u { text-decoration: underline; text-underline-offset: 2px; }
.s-tc-red { color: #c0282f; } .s-tc-orange { color: #b85814; } .s-tc-gold { color: #8c6b00; } .s-tc-green { color: #1d7a42; } .s-tc-blue { color: #1a5bb8; } .s-tc-purple { color: #6e3fb3; } .s-tc-muted { color: #5f6b83; }
.s-bg-yellow { background: #fff0a8; } .s-bg-green { background: #ccf2da; } .s-bg-blue { background: #cce2ff; } .s-bg-pink { background: #ffd6e6; } .s-bg-orange { background: #ffe0c2; } .s-bg-purple { background: #e6d6ff; }
mark { background: #FFF099; color: #1B1B1B; padding: 0 2px; }
.row.co { background: #FFFDF2; box-shadow: inset 3px 0 0 #D4A100; padding-left: 6px; }
.cotag { flex: none; font-size: 0.72em; font-weight: 700; color: #8A6500; border: 1px solid #D4A100; border-radius: 99px; padding: 0 6px; margin-left: 6px; }
.row.media { justify-content: center; margin: 8px 0 10px; break-inside: avoid; page-break-inside: avoid; }
.fig { width: 100%; text-align: center; }
.frames { display: flex; flex-wrap: wrap; justify-content: center; gap: 6px 8px; }
.frames figure { margin: 0; width: 18.5%; break-inside: avoid; }
.fig.n1 figure { width: 36%; } .fig.n2 figure { width: 30%; } .fig.n3 figure { width: 25%; } .fig.n4 figure { width: 22%; }
.frames figcaption { font-size: 0.62em; line-height: 1.3; min-height: 1.3em; color: #333; overflow-wrap: anywhere; }
.frames img { width: 100%; display: block; border: 0.5px solid #999; }
.fig .cap { margin-top: 4px; font-size: 0.9em; }
.muted { color: #777; }
</style></head><body>
<section class="cover">
  <h1>${esc(b.name || '名前のない冊')}</h1>
  <div class="sub">${esc(dateStr)} 更新</div>
  ${includeCoach || picked ? `<div class="note">${[includeCoach ? 'コーチ用メモ含む' : '', picked ? '一部の見出しだけ' : ''].filter(Boolean).join('・')}</div>` : ''}
</section>
${tocHtml}
<main>${bodyHtml || '<p class="muted">出力する行がありません。</p>'}</main>
</body></html>`;
  }
  /**
   * PDF のページ割りを見積もる。PDF と同じ HTML を、印刷の幅の見えない枠に並べ、上から行を詰めていく
   * （図・見出し・文章の行は途中で切らない。見出しは次の行と離さない）。→ { pageOf: Map(見出しID→ページ), total } か null。
   * ページ番号は表紙を1として数える（PDF の下の番号と同じ）
   */
  function measurePages(html, landscape) {
    const MM = 96 / 25.4, w = Math.round((landscape ? 297 : 210) * MM - 32 * MM), ph = Math.floor((landscape ? 210 : 297) * MM - 34 * MM);
    return new Promise((resolve) => {
      const fr = document.createElement('iframe');
      fr.style.cssText = `position:fixed;left:-10000px;top:0;width:${w}px;height:${ph}px;border:0;visibility:hidden`;
      const finish = (m) => { try { fr.remove(); } catch (_) {} resolve(m); };
      const t = setTimeout(() => finish(null), 8000);
      fr.onload = async () => {
        try {
          const d = fr.contentDocument;
          await Promise.all([...d.images].map((im) => (im.complete ? 0 : new Promise((r) => { im.onload = im.onerror = r; }))));
          const main = d.querySelector('main'), toc = d.querySelector('.toc');
          const rows = [...main.children];
          const tops = rows.map((el) => el.getBoundingClientRect().top), end = main.getBoundingClientRect().bottom;
          let page = 1 + (toc ? Math.max(1, Math.ceil(toc.scrollHeight / ph)) : 0) + 1, used = 0; // 表紙・目次の次から
          const out = new Map();
          rows.forEach((el, k) => {
            const h = (k + 1 < rows.length ? tops[k + 1] : end) - tops[k];
            const nextH = k + 1 < rows.length ? ((k + 2 < rows.length ? tops[k + 2] : end) - tops[k + 1]) : 0;
            const need = el.classList.contains('h') ? h + Math.min(nextH, ph / 3) : h; // 見出しは次の行と一緒に
            if (used > 0 && used + need > ph) { page++; used = 0; }
            if (el.dataset.id) out.set(el.dataset.id, page);
            used += h;
            while (used > ph) { page++; used -= ph; } // 1ページより長い行
          });
          clearTimeout(t); finish({ pageOf: out, total: page });
        } catch (_) { clearTimeout(t); finish(null); }
      };
      fr.srcdoc = html;
      document.body.appendChild(fr);
    });
  }
  async function exportPdf(bookId) {
    flush();
    const b = get('playbooks', bookId || V.book); if (!b) return;
    const all = PB.blocksOf(S.db.pbBlocks, b.id);
    const coachN = PB.hiddenIds(all).size;
    // 出す見出し（見出し1・2）。最初は全部選んだ状態。「コーチだけ」の見出しも並べ、含めないときは PDF で自然に抜ける
    const outline = PB.pdfOutline(all.filter((x) => PB.isText(x) || PB.isMedia(x)));
    const hidAll = PB.hiddenIds(all);
    const secHtml = outline.length ? `
      <div class="pdf-secs">
        <div class="pdf-secs-h"><b>出す見出し</b><span class="muted small" id="pdfSecN"></span><span class="hspacer"></span>
          <button type="button" class="btn xs sec" data-pdfall="1">すべて選ぶ</button><button type="button" class="btn xs sec" data-pdfall="0">すべて外す</button></div>
        <div class="pdf-secs-list">${outline.map((o) => `<label class="ck pdf-sec l${o.lv}"${o.parent ? ` data-parent="${esc(o.parent)}"` : ''}><input type="checkbox" name="sec_${esc(o.id)}" data-sec="${esc(o.id)}" checked><span>${o.id === PB.PDF_PRE ? '（最初の見出しより前の文章）' : esc(o.text || '（名前のない見出し）')}${hidAll.has(o.id) ? ' <span class="muted small">コーチだけ</span>' : ''}</span></label>`).join('')}</div>
      </div>` : '';
    const r = await modal('PDF で書き出し', `
      <p class="muted small" style="margin-bottom:10px">「${esc(b.name || '名前のない冊')}」を、表紙・目次付きの PDF にまとめます。本文は見出しで改ページせずに続けて並べます（映像は入りません。プレーの図は入ります）。</p>
      ${secHtml}
      <label class="ck"><input type="checkbox" name="toc" checked><span>先頭に目次ページを付ける</span></label>
      <label class="ck"><input type="checkbox" name="coach"><span>「コーチだけ」の行も含める${coachN ? `（${coachN}行）` : ''}</span></label>
      <div class="row2" style="margin-top:10px">
        <label class="fld"><span>用紙の向き</span><select name="dir"><option value="portrait" selected>A4 縦</option><option value="landscape">A4 横</option></select></label>
        <label class="fld"><span>文字の大きさ</span><select name="size"><option value="small">小さめ</option><option value="normal" selected>標準</option><option value="large">大きめ</option></select></label>
      </div>
      ${window.KFR_WEB ? '<p class="muted small">ウェブ版では印刷画面が開きます。送信先で「PDFに保存」を選んでください。</p>' : ''}`,
      [['cancel', 'キャンセル', 'sec'], ['ok', window.KFR_WEB ? '印刷・PDF画面を開く' : 'PDF を保存…', '']], {
        width: 560,
        onOpen: (dlg) => {
          const boxes = () => [...dlg.querySelectorAll('[data-sec]')];
          let seq = 0, tm = 0;
          const count = () => {
            const n = dlg.querySelector('#pdfSecN'); if (!n) return;
            const onIds = boxes().filter((c) => c.checked).map((c) => c.dataset.sec), all = onIds.length === boxes().length;
            const v = (q) => dlg.querySelector(`[name="${q}"]`) || {};
            const label = all ? '（すべて）' : `（${onIds.length} / ${boxes().length}）`;
            n.textContent = label;
            if (!onIds.length && boxes().length) return;
            // 実際に並べてページ数を数える（少し待ってから。続けて押したときは最後の1回だけ）
            clearTimeout(tm);
            const my = ++seq;
            tm = setTimeout(async () => {
              const land = v('dir').value === 'landscape';
              const o = { includeCoach: !!v('coach').checked, includeToc: !!v('toc').checked, landscape: land, fontSize: v('size').value || 'normal', picked: all ? null : new Set(onIds) };
              const m = await measurePages(buildPdfHtml(b, o), land);
              if (my === seq && m) n.textContent = `${label} ・ およそ ${m.total} ページ`;
            }, 250);
          };
          dlg.addEventListener('change', (e) => {
            const c = e.target.closest('[data-sec]'); if (!c) { count(); return; } // 目次・コーチだけを変えたときもページ数を出し直す
            const id = c.dataset.sec;
            // 見出し1を外す・選ぶと中の見出し2も同じに。見出し2を選んだら上の見出し1も選ぶ
            for (const k of dlg.querySelectorAll(`.pdf-sec[data-parent="${CSS.escape(id)}"] input`)) k.checked = c.checked;
            const par = c.closest('.pdf-sec').dataset.parent;
            if (c.checked && par) { const p = dlg.querySelector(`[data-sec="${CSS.escape(par)}"]`); if (p) p.checked = true; }
            count();
          });
          dlg.addEventListener('click', (e) => { const a = e.target.closest('[data-pdfall]'); if (!a) return; for (const c of boxes()) c.checked = a.dataset.pdfall === '1'; count(); });
          count();
        },
      });
    if (r.act !== 'ok') return;
    const picks = outline.filter((o) => r.vals['sec_' + o.id]).map((o) => o.id);
    if (outline.length && !picks.length) return toast('出す見出しを1つ以上選んでください', 'err');
    const picked = picks.length === outline.length ? null : new Set(picks);
    const landscape = r.vals.dir === 'landscape';
    const opt = { includeCoach: !!r.vals.coach, includeToc: !!r.vals.toc, landscape, fontSize: r.vals.size || 'normal', picked };
    // 1回並べて見出しのページを数え、目次にページ番号を入れてから書き出す
    const meas = opt.includeToc ? await measurePages(buildPdfHtml(b, opt), landscape) : null, pageOf = meas && meas.pageOf;
    const html = buildPdfHtml(b, { ...opt, pageOf });
    try {
      const saved = await api.exportPlaybookPdf({ title: b.name || 'playbook', html, landscape });
      if (!saved) return;
      if (!window.KFR_WEB) toast('PDF を書き出しました', '', 6000, ['Finder で見る', () => api.reveal(saved)]);
    } catch (e) {
      toast('PDF の書き出しに失敗しました: ' + (e.message || e), 'err', 7000);
    }
  }
  function startAtEnd() {
    close();
    const list = blocks(), last = list[list.length - 1];
    if (last && PB.isBody(last) && !(last.text || '')) return edit(last.id, 0);
    const { orders: [order], patches } = PB.place(list, list.length, 1), id = rid();
    save([...patches, { id, bookId: V.book, order, text: '', ...(last ? { t: 'p' } : { t: 'h', lv: 1 }) }]);
    edit(id, 0);
  }

  // ------------------------------------------------------------------ 押す・選ぶ
  function toggleFold(id) {
    flush();
    if (PB.mediaRuns(blocks()).some((r) => r.ids[0] === id)) { // 続けて入れた映像・図のまとまり
      const opening = !look.mopen.has(id);
      if (opening) look.mopen.add(id); else look.mopen.delete(id);
      closeVideo(); saveLook(); render();
      // 1つだけのまとまりは、開くと同時に再生する（押す回数を増やさない。図はそのまま見える）
      const one = block(id);
      if (opening && one && PB.mediaRuns(blocks()).some((r) => r.ids[0] === id && r.ids.length === 1) && one.t !== 'play') openVideo(id, PB.mediaOf(one));
      return;
    }
    if (look.folded.has(id)) look.folded.delete(id); else look.folded.add(id);
    saveLook(); render();
  }
  /** 始まりの行から id の行までを選ぶ（畳んだ中の行も入る） */
  function selectTo(id) {
    close(true);
    const list = blocks(), a = list.findIndex((b) => b.id === V.anchor), b = list.findIndex((x) => x.id === id);
    if (a < 0) { V.anchor = id; V.sel = new Set([id]); } else V.sel = new Set(list.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.id));
    V.now = '';
    const s = getSelection(); if (s) s.removeAllRanges();
    renderMarks();
  }
  function onClick(e) {
    const b = e.target.closest('[data-pb]'), row = e.target.closest('.pb-row, .pb-ti');
    if (b) {
      const a = b.dataset.pb;
      if (a === 'list') return openList();
      if (a === 'cat:all' || a === 'cat:base' || a === 'cat:stock') { V.filter = a.slice(4); return renderList(); }
      if (a === 'clearq') { V.listQ = ''; return renderList(); }
      if (a === 'view:card' || a === 'view:list') { V.listView = a.slice(5); store('kfr.pb.view', V.listView); return renderList(); }
      if (a === 'card-menu') { e.stopPropagation(); return bookMenu(b, b.dataset.book); }
      if (a === 'new:base' || a === 'new:stock') return newBook(a.slice(4));
      if (a === 'toc') { store('kfr.pb.tocOff', stored('kfr.pb.tocOff') === '1' ? '' : '1'); return applyTocVis(); }
      if (a === 'book-pick') return bookPickMenu(b);
      if (a === 'fold-all') return toggleFoldAll();
      if (a === 'style-menu') return styleMenu(b);
      if (a === 'fmt-color') return colorMenu('c', b);
      if (a === 'fmt-bg') return colorMenu('bg', b);
      if (a === 'mdel') { e.stopPropagation(); return removeMedia(b.dataset.rowId); }
      if (a === 'lost-del') {
        e.stopPropagation();
        const rId = row && row.dataset.id, b2 = block(rId); if (!b2) return;
        if (V.vid && V.vid.row === rId && V.vid.m.u === b.dataset.u) closeVideo();
        const nextLinks = PB.linksOf(b2).filter((x) => x.u !== b.dataset.u);
        const step = save([{ id: rId, links: nextLinks }]);
        return undone('リンクを消しました', step);
      }
      if (a === 'lstyle:ul' || a === 'lstyle:ol') return listStyleMenu(a.slice(7), b);
      if (a === 'fold' && row && (e.shiftKey || V.picking) && b.matches('.pb-mgrp-b')) return selectTo(row.dataset.id); // 複数選択中は、たたんだまとまりも選ぶ（中の全部が入る）
      if (a === 'fold') return toggleFold(row.dataset.id);
      if (a === 'new') return newBook();
      if (a === 'edit') return bookMenu(b);
      if (a === 'more') return moreMenu(b);
      if (a === 'start') return startAtEnd();
      if (a === 'und') return goUndecided();
      if (a.startsWith('v-')) return videoAct(a.slice(2));
      if (a === 'lost') { const l = PB.linksOf(block(row.dataset.id)).find((x) => x.u === b.dataset.u); return l && openVideo(row.dataset.id, l); }
      return act(a);
    }
    const card = e.target.closest('[data-open-book]');
    if (card) return openBook(card.dataset.openBook);
    if (!row || e.target.closest('.pb-vid')) return;
    const id = row.dataset.id;
    if (V.ed && V.now === id && row.contains(e.target) && !e.shiftKey) { // 書いている行でも、映像を付けた文字を押したら開く
      const sel = getSelOffsets(V.ed), hit = sel && sel[0] === sel[1] && PB.locate(plainOf(V.ed), liveLinks()).on.find((x) => sel[0] > x.s && sel[0] < x.e);
      if (hit && !(V.vid && V.vid.m.u === hit.l.u)) openVideo(V.now, hit.l);
      return;
    }
    if (row.matches('.pb-ti')) { // 一覧の見出しを押す: その見出しへ移る
      if (V.justDragged) return;
      close(true); V.sel = new Set(); V.now = V.anchor = V.here = id;
      const r = V.rows.get(id); if (r) doc.scrollTop += r.el.getBoundingClientRect().top - doc.getBoundingClientRect().top - 8;
      return renderMarks();
    }
    if (e.shiftKey || V.picking) return selectTo(id);
    const s = getSelection(); if (s && !s.isCollapsed && doc.contains(s.anchorNode)) return; // なぞって文字を写すとき
    const b2 = block(id), ln = e.target.closest('.pb-link');
    if (PB.isMedia(b2)) { edit(id); return e.target.closest('.pb-play') ? openVideo(id, PB.mediaOf(b2)) : renderMarks(); }
    const l = ln && PB.linksOf(b2).find((x) => x.u === ln.dataset.u);
    if (l && !(V.vid && V.vid.m.u === l.u)) return openVideo(id, l); // もう開いている文字をもう一度押すと、書ける
    edit(id, offsetAt(id, e.clientX, e.clientY));
  }

  // ------------------------------------------------------------------ 一覧の見出しをつかんで動かす（中身ごと）
  function dragStart(e) {
    const it = e.target.closest('.pb-ti'); V.justDragged = false;
    if (!it || e.button || e.target.closest('.pb-fold')) return;
    if (e.pointerType === 'touch' && !e.target.closest('.pb-grip')) return; // 指では、なぞると一覧が動く。つまみだけで動かす
    const d = { id: it.dataset.id, y: e.clientY, on: false, before: undefined };
    const line = Object.assign(document.createElement('div'), { className: 'pb-line' });
    const mv = (ev) => {
      if (!d.on) {
        if (Math.abs(ev.clientY - d.y) < 5) return;
        close(true); d.on = true; V.drag = d; it.classList.add('pb-drag'); toc.append(line);
      }
      ev.preventDefault();
      const box = toc.getBoundingClientRect();
      if (ev.clientY < box.top + 24) toc.scrollTop -= 10; else if (ev.clientY > box.bottom - 24) toc.scrollTop += 10;
      const items = $$('.pb-ti', toc);
      const at = items.find((x) => { const r = x.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2; });
      d.before = at ? at.dataset.id : null;
      line.style.top = `${(at ? at.getBoundingClientRect().top : items[items.length - 1].getBoundingClientRect().bottom) - box.top + toc.scrollTop - 1}px`;
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
      line.remove(); it.classList.remove('pb-drag'); V.drag = null;
      if (!d.on) return;
      V.justDragged = true; setTimeout(() => { V.justDragged = false; }, 50);
      if (ev.type === 'pointerup' && d.before !== undefined) {
        const p = PB.move(blocks(), [d.id], d.before);
        V.sel = new Set(); V.now = V.anchor = d.id;
        if (p) save(p);
      }
      render();
    };
    window.addEventListener('pointermove', mv, { passive: false }); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
  }

  // ------------------------------------------------------------------ 貼り付け
  function readClip(e) {
    const cd = e.clipboardData; if (!cd) return null;
    const text = cd.getData('text/plain') || '', html = cd.getData('text/html') || '';
    const plain = PB.linesFromText(text);
    if (html) {
      const rich = PB.linesFromHtml(new DOMParser().parseFromString(html, 'text/html').body);
      if (rich.length >= plain.length || rich.some((l) => l.heading || l.list)) return { lines: rich, text };
    }
    return { lines: plain, text };
  }
  function onPaste(e) {
    const c = readClip(e); if (!c) return;
    e.preventDefault();
    if (c.lines.length > 1) return pasteRows(c.lines);
    const one = c.text.replace(/[\r\n]+/g, ' ').trim();
    if (!one || !V.ed) return;
    pushLocalUndo();
    V.pasted = true;
    const text = plainOf(V.ed), [s, t] = getSelOffsets(V.ed) || [text.length, text.length];
    const next = text.slice(0, s) + one + text.slice(t);
    V.links = PB.moveLinks(V.links, V.linkText, next); V.linkText = next;
    V.styles = PB.moveStyles(V.styles, V.styleText, next, V.nextFmt); V.styleText = next; V.nextFmt = null;
    paint(V.now, next);
    setSelOffsets(V.ed, s + one.length, s + one.length);
    V.lastSel = { id: V.now, s: s + one.length, e: s + one.length };
    clearTimeout(V.timer); V.timer = setTimeout(flush, SAVE_MS);
    renderTools();
  }
  /** 入れる前に一覧を見せ、行ごとに段を直してもらう */
  async function pasteRows(lines) {
    flush();
    let rows = PB.propose(lines).map((r, i) => ({ id: String(i), order: i, ...r }));
    const kinds = [[1, '見出し1'], [2, '見出し2'], [3, '見出し3'], [4, '見出し4'], [0, '本文']];
    const line = (r) => `<div class="pb-pr ${PB.isHead(r) ? `pb-h pb-h${PB.lvOf(r)}` : `pb-p pb-i${PB.indentOf(r)}`}" data-i="${r.id}">
      <select class="sel sm" aria-label="段">${kinds.map(([v, n]) => `<option value="${v}"${(PB.isHead(r) ? PB.lvOf(r) : 0) === v ? ' selected' : ''}>${n}</option>`).join('')}</select>
      <button class="btn xs sec" data-d="-1" aria-label="段を上げる">←</button><button class="btn xs sec" data-d="1" aria-label="段を下げる">→</button><span>${r.list === 'ol' ? '1. ' : r.list ? '• ' : ''}${esc(r.text)}</span></div>`;
    const book = V.book, now = V.now;
    const res = await modal(`貼り付ける行の段を確かめてください（${rows.length}行）`, `<p class="muted small">左の欄は、その行だけを変えます。← → は、中の見出しも一緒に動かします。文字はそのまま入ります。</p><div class="pb-paste">${rows.map(line).join('')}</div>`,
      [['cancel', 'キャンセル', 'sec'], ['ok', 'この形で入れる', '']], {
        width: 760, onOpen: (ov) => {
          const box = $('.pb-paste', ov);
          const redo = (patches) => {
            const by = new Map(patches.map((p) => [p.id, p]));
            rows = rows.map((r) => (by.has(r.id) ? { ...r, ...by.get(r.id) } : r));
            for (const id of by.keys()) box.children[+id].outerHTML = line(rows[+id]);
          };
          box.addEventListener('change', (e) => {
            const id = e.target.closest('.pb-pr').dataset.i, lv = +e.target.value;
            redo([lv ? { id, t: 'h', lv, list: false, indent: 0 } : { id, t: 'p' }]);
          });
          box.addEventListener('click', (e) => {
            const b = e.target.closest('[data-d]'); if (!b) return;
            const r = PB.shift(rows, [b.closest('.pb-pr').dataset.i], +b.dataset.d);
            if (r.error) toast(r.error); else redo(r.patches);
          });
        },
      });
    if (res.act !== 'ok' || V.book !== book) return;
    close(true);
    const list = blocks(), i = list.findIndex((b) => b.id === now), cur = list[i];
    const swap = cur && PB.isBody(cur) && !(cur.text || ''); // 空の行に貼ったら、その行と入れ替える
    const rest = swap ? list.filter((b) => b !== cur) : list, at = i < 0 ? rest.length : swap ? i : i + 1;
    const { orders, patches } = PB.place(rest, at, rows.length);
    const made = rows.map((r, n) => ({ id: rid(), bookId: V.book, order: orders[n], t: r.t, text: r.text, ...(swap && cur.coachOnly ? { coachOnly: true } : {}), ...(PB.isHead(r) ? { lv: PB.lvOf(r) } : { list: r.list || false, indent: PB.indentOf(r) }) }));
    const step = save([...patches, ...made], swap ? [cur.id] : []);
    const last = made[made.length - 1];
    edit(last.id, last.text.length);
    undone(`${made.length}行を入れました`, step);
  }
  document.addEventListener('paste', (e) => { // 行を開いていないときの貼り付け: 選んだ行の次（なければ最後）へ
    if (S.tab !== 'playbook' || V.mode !== 'edit' || !V.book || $('.ov') || isTextField(document.activeElement)) return;
    const c = readClip(e); if (!c || !c.lines.length) return;
    e.preventDefault();
    if (V.sel.size) { V.now = targets().pop(); V.sel = new Set(); }
    pasteRows(c.lines);
  });

  // ------------------------------------------------------------------ 映像（クリップ・プレイリスト・Instagram リール）
  const infoOf = (m) => {
    if (m.k === 'reel') {
      const p = PB.parseReelUrl(m.url); if (!p) return null;
      return { title: m.title || reelLabel(p), sub: [reelLabel(p)], q: [], hidden: 0, reel: p };
    }
    if (m.k === 'clip') {
      const c = get('clips', m.id); if (!c) return null;
      const rl = PB.clipReel(c);
      if (rl) return { title: clipTitle(c), sub: [reelLabel(rl)], q: [{ c }], hidden: 0, reel: rl };
      return { title: clipTitle(c), sub: [gameLabel(game(c.gameId)), fmtDur(c.end - c.start)], q: [{ c }], hidden: 0 };
    }
    if (m.k === 'play') {
      const rec = get('plays', m.id); if (!rec) return null;
      const board = KFRPlayCore.toBoard(rec);
      return { title: rec.title || m.title || 'プレーの図', sub: ['プレーの図', `${board.data.steps.length}コマ`], q: [], hidden: 0, play: board, rec };
    }
    const pl = get('playlists', m.id); if (!pl) return null;
    const rows = plRows(pl), ids = rows.flatMap((r) => r.items);
    const q = rows.flatMap((r, i) => r.items.map((id) => ({ c: get('clips', id), row: rows.length > 1 ? `#${i + 1} ${r.name || ''}` : '' }))).filter((x) => x.c);
    const vidDur = q.reduce((n, x) => n + (PB.isReelClip(x.c) ? 0 : (x.c.end - x.c.start)), 0);
    return { title: pl.name || '名前のないプレイリスト', sub: [`${q.length}本`, ...(vidDur ? [fmtTime(vidDur)] : [])], q, hidden: ids.length - q.length };
  };
  const KIND = { clip: 'クリップ', playlist: 'プレイリスト', reel: 'Instagram リール', play: 'プレーの図' };
  const GONE_PLAY = '消したプレーです';
  const THUMBS = new Map(); // プレーの図の小さい絵（描き直しを減らす）
  const courtImg = (board, step, w) => KFRPlayDraw.renderToCanvas(KFRPlayCore.sceneFromStep(board.data, step), board.settings, w).toDataURL();
  const playThumb = (o) => {
    const key = `${o.rec.id}:${o.rec.updatedAt || 0}`;
    if (!THUMBS.has(key)) THUMBS.set(key, courtImg(o.play, 0, 160));
    return THUMBS.get(key);
  };
  const GONE = '見られません（消されたか、「自分だけ」に変わりました）';
  const stripHtml = (m, id) => {
    const o = infoOf(m), ink = (t) => hitInk(t, id)(0, t.length);
    const delBtn = `<button type="button" class="ib pb-mdel" data-pb="mdel" data-row-id="${esc(id)}" title="この映像・図を消す" aria-label="この映像・図を消す">×</button>`;
    if (o && o.play) return `<i class="pb-play pb-courtic"><img src="${playThumb(o)}" alt=""></i><b>${ink(o.title)}</b><small>${o.sub.map(esc).join(' ・ ')}</small>${delBtn}`;
    return (o ? `<i class="pb-play${m.k === 'reel' || o.reel ? ' pb-reel-ic' : ''}">▶</i><b>${ink(o.title)}</b><small>${m.k === 'playlist' ? 'プレイリスト ・ ' : ''}${o.sub.filter(Boolean).map(esc).join(' ・ ')}${o.hidden ? ` ・ <em>見られないクリップ ${o.hidden}本</em>` : ''}</small>`
      : `<i class="pb-play pb-gone">–</i><b class="muted">${m.title ? ink(m.title) : KIND[m.k]}</b><small>${m.k === 'play' ? GONE_PLAY : GONE}</small>`) + delBtn;
  };
  /** たたんだ「映像・図のまとまり」の1行。押すと開く（data-pb="fold"） */
  const runHtml = (r, all) => {
    const titles = r.ids.map((id) => { const b = all.find((x) => x.id === id); const o = b && infoOf(PB.mediaOf(b)); return (o && o.title) || ''; }).filter(Boolean);
    return `<button type="button" class="pb-mgrp-b" data-pb="fold" aria-expanded="false"><i class="pb-play">▶</i><b>${esc(PB.runLabel(r))}</b><small>${esc(titles.slice(0, 3).join(' ・ '))}${titles.length > 3 ? ` ほか${titles.length - 3}` : ''}</small></button>`;
  };
  /** 付けた文字がなくなった映像は、行の下に題名で出す（消えたことにしない） */
  function renderLost(r, lost) {
    const html = lost.map((l) => `<span class="pb-lost-wrap"><button class="pb-lost" data-pb="lost" data-u="${esc(l.u)}">▶ ${esc((infoOf(l) || l).title || KIND[l.k])}</button><button type="button" class="ib pb-lost-x" data-pb="lost-del" data-u="${esc(l.u)}" title="このリンクを消す" aria-label="このリンクを消す">×</button></span>`).join('');
    if (html === r.lost) return;
    r.lost = html;
    if (!r.more) { r.more = document.createElement('div'); r.more.className = 'pb-more'; r.el.querySelector('.pb-cell').after(r.more); }
    r.more.innerHTML = html;
  }

  /** 映像の欄は1つだけ作り、開いた行の下へ移して使う */
  const VP = { el: null, player: null, reelSrc: '' };
  function buildVideo() {
    const x = VP.el = document.createElement('div');
    x.className = 'pb-vid';
    x.innerHTML = `<div class="pb-vh"><b></b><span class="muted small"></span><div class="hspacer"></div><button class="btn xs sec" data-pb="v-ext" hidden>Instagram で開く ↗</button><button class="btn xs sec" data-pb="v-off">リンクを外す</button><button class="btn xs sec" data-pb="v-close" aria-label="映像を閉じる">× 閉じる</button></div>
      <div class="pb-playbox hidden"></div>
      <div class="pb-reel hidden"><iframe allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen loading="lazy" title="Instagram リール"></iframe></div>
      <div class="vwrap"><video preload="auto"></video><div class="vmsg hidden"></div></div>
      <div class="plseek"><div class="fill"></div><div class="head"></div></div>
      <div class="pctl"><button data-pb="v-prev">◀ 前</button><button data-pb="v-toggle">再生・停止</button><button data-pb="v-next">次 ▶</button><span class="small muted pb-vn"></span></div>
      <p class="pb-vnote small"></p>`;
    const wrap = $('.vwrap', x), v = $('video', x), msg = $('.vmsg', x), bar = $('.plseek', x);
    const P = VP.player = new Player(v, { onError: (g) => { msg.innerHTML = playErrorHtml(g); msg.classList.remove('hidden'); } });
    v.addEventListener('loadeddata', () => msg.classList.add('hidden'));
    v.addEventListener('click', () => P.toggle());
    v.addEventListener('timeupdate', () => {
      const c = nowClip(); if (!c) return;
      const p = clamp((P.time - c.start) / Math.max(0.01, c.end - c.start), 0, 1) * 100 + '%';
      $('.fill', bar).style.width = $('.head', bar).style.left = p;
    });
    bar.addEventListener('pointerdown', (e) => {
      const go = (ev) => { const c = nowClip(), r = bar.getBoundingClientRect(); if (c) P.seek(c.start + clamp((ev.clientX - r.left) / r.width, 0, 1) * (c.end - c.start)); };
      const up = () => { removeEventListener('pointermove', go); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); };
      e.preventDefault(); go(e);
      addEventListener('pointermove', go); addEventListener('pointerup', up); addEventListener('pointercancel', up);
    });
    x.addEventListener('mousedown', (e) => { if (e.target.closest('button, .vwrap')) e.preventDefault(); }); // 書いている入力欄から離れない
    attachScrub(wrap, { getPlayer: () => P, clampToRange: true });
    KFRMarks.attachMarks(P, wrap, () => KFRMarks.marksIn(nowClip()));
  }
  const nowClip = () => (V.vid && V.vid.q[V.vid.i] ? get('clips', V.vid.q[V.vid.i].c.id) : null);
  /** 押した映像を開く。同じものをもう一度押すと閉じる */
  function openVideo(row, m) {
    if (V.vid && V.vid.row === row && V.vid.m.u === m.u && V.vid.m.id === m.id && V.vid.m.k === m.k) return closeVideo();
    const o = infoOf(m);
    if (!o) return toast(m.k === 'play' ? GONE_PLAY : `「${m.title || KIND[m.k]}」は${GONE}`, '', 6000);
    if (!o.reel && !o.play && !o.q.length) return toast('見られるクリップがありません');
    if (!VP.el) buildVideo();
    if (V.vid) { VP.player.unload(); dropPlay(V.vid); }
    V.vid = { row, m, q: o.q, i: 0, reel: o.reel || null, play: o.play || null };
    renderVideo();
    if (o.play) { if (V.vid && V.vid.pv) V.vid.pv.play(); } else if (!o.reel) playVideo();
    const r = V.rows.get(row); if (r) keepInView(r.el);
  }
  function closeVideo() {
    if (!V.vid) return;
    dropPlay(V.vid);
    V.vid = null; VP.player.unload();
    const ifr = VP.el && $('.pb-reel iframe', VP.el);
    if (ifr) ifr.removeAttribute('src');
    VP.reelSrc = '';
    VP.el.remove();
  }
  /** プレーの図の再生を止めて、片付ける */
  function dropPlay(v) { if (v.pv) { v.pv.stop(); v.pv.el.remove(); v.pv = null; } }
  async function playVideo() {
    const v = V.vid, c = nowClip(); if (!c) return;
    renderVideo();
    if (PB.isReelClip(c)) { VP.player.unload(); return; }
    await VP.player.playRange(c.gameId, c.start, c.end, { loop: false, onEnd: () => { if (V.vid === v && v.i < v.q.length - 1) { v.i++; playVideo(); } } });
  }
  function videoAct(a) {
    const v = V.vid; if (!v) return;
    if (a === 'close') return closeVideo();
    if (a === 'ext') { const rl = v.reel || PB.clipReel(nowClip()); if (rl) return api.openExternal(rl.url); }
    if (a === 'toggle') return VP.player.toggle();
    if (a === 'prev' || a === 'next') { const i = v.i + (a === 'next' ? 1 : -1); if (v.q[i]) { v.i = i; playVideo(); } return; }
    if (a === 'off') {
      flush();
      const b = block(v.row), links = PB.linksOf(b); if (!b) return;
      closeVideo();
      const step = save([{ id: b.id, links: links.filter((l) => l.u !== v.m.u) }]);
      undone('文字から映像を外しました。文字は残ります', step);
    }
  }
  /** 開いている映像の欄を、今の記録に合わせる */
  function renderVideo() {
    const v = V.vid; if (!v) return;
    const r = V.rows.get(v.row), b = block(v.row), o = infoOf(v.m);
    const still = b && (PB.isMedia(b) ? PB.mediaOf(b).id === v.m.id && PB.mediaOf(b).k === v.m.k : PB.linksOf(b).some((l) => l.u === v.m.u) || (V.ed && V.now === b.id && V.links.some((l) => l.u === v.m.u)));
    if (!r || !still || !o) return closeVideo();
    const x = VP.el;
    if (VP.el.parentNode !== r.el) r.el.append(VP.el);
    const isReel = !!o.reel;
    const isPlay = !!o.play;
    $('.pb-reel', x).classList.toggle('hidden', !isReel);
    $('.pb-playbox', x).classList.toggle('hidden', !isPlay);
    for (const sel of ['.vwrap', '.plseek', '.pctl', '.pb-vnote']) $(sel, x).classList.toggle('hidden', isReel || isPlay);
    $('[data-pb="v-ext"]', x).hidden = !isReel;
    $('[data-pb="v-off"]', x).hidden = !v.m.u;
    if (isReel) {
      $('.pb-vh b', x).textContent = o.title;
      $('.pb-vh span', x).textContent = reelLabel(o.reel);
      const ifr = $('.pb-reel iframe', x);
      if (VP.reelSrc !== o.reel.embed) { ifr.src = VP.reelSrc = o.reel.embed; }
      return;
    }
    const ifr = $('.pb-reel iframe', x);
    if (VP.reelSrc) { ifr.removeAttribute('src'); VP.reelSrc = ''; }
    if (isPlay) {
      $('.pb-vh b', x).textContent = o.title;
      $('.pb-vh span', x).textContent = 'プレーの図';
      const stamp = o.rec.updatedAt || 0;
      if (!v.pv || v.stamp !== stamp) { // 開いた直後と、図が直されたとき
        dropPlay(v);
        v.stamp = stamp; v.play = o.play; v.pv = KFRPlayView.make(KFRPlayCore, KFRPlayDraw, o.play);
      }
      if (v.pv.el.parentNode !== $('.pb-playbox', x)) $('.pb-playbox', x).replaceChildren(v.pv.el);
      return;
    }
    const cur = v.q[v.i] && v.q[v.i].c.id, at = o.q.findIndex((y) => y.c.id === cur);
    if (at < 0) { // 見ていたクリップが消えた
      if (!o.q.length) return closeVideo();
      v.q = o.q; v.i = Math.min(v.i, o.q.length - 1); return void playVideo();
    }
    v.q = o.q; if (o.q[v.i] === undefined || o.q[v.i].c.id !== cur) v.i = at;
    const c = nowClip(), many = v.m.k === 'playlist', cReel = PB.clipReel(c);
    if (cReel) {
      VP.player.unload();
      $('.pb-reel', x).classList.remove('hidden');
      $('.pb-playbox', x).classList.add('hidden');
      $('.vwrap', x).classList.add('hidden');
      $('.plseek', x).classList.add('hidden');
      $('.pctl', x).classList.toggle('hidden', !many);
      $('.pb-vnote', x).classList.remove('hidden');
      $('[data-pb="v-ext"]', x).hidden = false;
      $('[data-pb="v-toggle"]', x).hidden = true;
      const ifr = $('.pb-reel iframe', x);
      if (VP.reelSrc !== cReel.embed) { ifr.src = VP.reelSrc = cReel.embed; }
      $('.pb-vh b', x).textContent = o.title;
      $('.pb-vh span', x).textContent = many ? `${v.i + 1} / ${o.q.length} ${[v.q[v.i].row, clipTitle(c)].filter(Boolean).join(' ・ ')}` : reelLabel(cReel);
      for (const [k, off] of [['prev', !v.i], ['next', v.i >= o.q.length - 1]]) { const y = $(`[data-pb="v-${k}"]`, x); y.hidden = !many; y.disabled = off; }
      $('.pb-vn', x).textContent = o.hidden ? `見られないクリップが ${o.hidden}本あります` : '';
      $('.pb-vnote', x).textContent = c.note || '';
      return;
    }
    $('[data-pb="v-toggle"]', x).hidden = false;
    $('.pb-vh b', x).textContent = o.title;
    $('.pb-vh span', x).textContent = many ? `${v.i + 1} / ${o.q.length} ${[v.q[v.i].row, clipTitle(c)].filter(Boolean).join(' ・ ')}` : gameLabel(game(c.gameId));
    for (const [k, off] of [['prev', !v.i], ['next', v.i >= o.q.length - 1]]) { const y = $(`[data-pb="v-${k}"]`, x); y.hidden = !many; y.disabled = off; }
    $('.pb-vn', x).textContent = o.hidden ? `見られないクリップが ${o.hidden}本あります` : '';
    $('.pb-vnote', x).textContent = c.note || '';
  }

  /** 選ぶ画面。one: 1つだけ選ぶ（選択文字に付けるとき） / canInline: カーソル位置への文中リンク挿入も選べる → { items, place: 'row'|'inline' } */
  async function pickMedia(title, hint, one, { canInline = false } = {}) {
    const LIMIT = 200, q = { k: 'clip', text: '', reelUrl: '', reelTitle: '', place: 'row' }, on = new Map();
    const all = {
      play: [...(S.db.plays || [])].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).map((p) => ({ k: 'play', id: p.id, title: p.title || '名前のないプレー', sub: `${KFRPlayCore.frameIds(p).length || 1}コマ`, lock: '', hay: [p.title, p.series, ...[].concat(p.tags || [])] })),
      clip: [...S.db.clips].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map((c) => { const g = game(c.gameId), rl = PB.clipReel(c); return { k: 'clip', id: c.id, title: clipTitle(c), sub: rl ? reelLabel(rl) : [gameLabel(g), fmtDur(c.end - c.start)].filter(Boolean).join(' ・ '), lock: pubBadge('clip', c, { compact: true }), hay: [clipTitle(c), gameLabel(g), g && g.opponent, c.note, c.team, rl ? `${reelLabel(rl)} ${c.reelUrl}` : '', ...(c.labels || []).map((id) => (label(id) || {}).name)] }; }),
      playlist: [...S.db.playlists].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).map((p) => ({ k: 'playlist', id: p.id, title: p.name || '名前のないプレイリスト', sub: `${(p.items || []).length}本`, lock: pubBadge('playlist', p, { compact: true }), hay: [p.name] })),
    };
    for (const l of Object.values(all)) for (const x of l) x.hay = KFRGameSearch.norm(x.hay.filter(Boolean).join('\n'));
    const PLACEHOLDER = {
      clip: 'クリップ名・試合・ラベルで探す',
      playlist: 'プレイリスト名で探す',
      play: 'プレー名・シリーズ・タグで探す',
    };
    const placeHtml = canInline ? `<div class="seg sm pb-place-seg" aria-label="入れ方"><button type="button" data-place="row" class="on">独立した行として入れる</button><button type="button" data-place="inline">文章中にリンクで入れる</button></div>` : '';
    const r = await modal(title, `<p class="muted small">${esc(hint)}</p>${placeHtml}
      <div class="pb-pk"><div class="seg sm"><button data-k="clip">クリップ (${all.clip.length})</button><button data-k="playlist">プレイリスト (${all.playlist.length})</button><button data-k="reel">Instagram リール</button><button data-k="play">プレー (${all.play.length})</button></div><input type="text" class="inp pb-pkq" autocomplete="off" placeholder="${PLACEHOLDER.clip}" aria-label="${PLACEHOLDER.clip}"></div>
      <div class="pb-pl"></div>
      <div class="pb-reel-in hidden">
        <label class="fld"><span>Instagram リールのリンク（URL）</span><input type="url" class="inp" id="pbReelUrl" autocomplete="off" placeholder="https://www.instagram.com/reel/..."></label>
        <label class="fld"><span>題名（省略可）</span><input type="text" class="inp" id="pbReelTitle" maxlength="80" autocomplete="off" placeholder="例：見本の動き（空なら「Instagram リール」）"></label>
        <p class="small pb-reel-msg muted"></p>
        <p class="muted small">公開アカウントのリール動画は、プレーブックと選手サイトの中でそのまま再生できます（再生できないときは「Instagram で開く」から見られます）。</p>
      </div>
      <p class="muted small pb-pn"></p>`, [['cancel', 'キャンセル', 'sec'], ['ok', one ? '付ける' : '入れる', '']], {
      width: 680, onOpen: (ov) => {
        const box = $('.pb-pl', ov), reelBox = $('.pb-reel-in', ov), qIn = $('.pb-pkq', ov), ok = $('[data-act="ok"]', ov);
        const urlIn = $('#pbReelUrl', ov), ttlIn = $('#pbReelTitle', ov), rMsg = $('.pb-reel-msg', ov);
        const draw = () => {
          $$('.pb-place-seg [data-place]', ov).forEach((b) => b.classList.toggle('on', b.dataset.place === q.place));
          $$('.pb-pk [data-k]', ov).forEach((b) => b.classList.toggle('on', b.dataset.k === q.k));
          const isReel = q.k === 'reel';
          qIn.classList.toggle('hidden', isReel);
          if (!isReel) { qIn.placeholder = PLACEHOLDER[q.k] || '探す'; qIn.setAttribute('aria-label', qIn.placeholder); }
          box.classList.toggle('hidden', isReel);
          reelBox.classList.toggle('hidden', !isReel);
          if (isReel) {
            const parsed = PB.parseReelUrl(q.reelUrl);
            rMsg.textContent = !q.reelUrl.trim() ? '' : parsed ? `✓ ${reelLabel(parsed)}のリンクを読み取りました` : 'Instagram のリール（または投稿）のリンクを貼ってください（例: https://www.instagram.com/reel/...）';
            rMsg.className = 'small pb-reel-msg ' + (!q.reelUrl.trim() ? 'muted' : parsed ? 'ok' : 'sp-warn');
            $('.pb-pn', ov).textContent = '';
            ok.disabled = !parsed;
            return;
          }
          const ws = KFRGameSearch.norm(q.text).split(/\s+/).filter(Boolean), hit = all[q.k].filter((x) => ws.every((w) => x.hay.includes(w)));
          box.innerHTML = hit.slice(0, LIMIT).map((x) => `<button class="pb-pi${on.has(x.k + x.id) ? ' on' : ''}" data-i="${esc(x.id)}"><i>${on.has(x.k + x.id) ? '✓' : ''}</i><b>${x.lock}${esc(x.title)}</b><small>${esc(x.sub)}</small></button>`).join('') || `<p class="muted small pad">${all[q.k].length ? '見つかりません' : `${KIND[q.k]}がまだありません`}</p>`;
          const hintPick = on.size ? `${on.size}件を選んでいます` : one ? 'リストから1つ選んでください' : '複数選ぶとまとめて入ります';
          $('.pb-pn', ov).textContent = [hintPick, hit.length > LIMIT ? `${hit.length}件のうち ${LIMIT}件を出しています。文字を入れて絞り込めます` : ''].filter(Boolean).join(' ・ ');
          ok.disabled = !on.size;
        };
        ov.addEventListener('click', (e) => {
          const pl = e.target.closest('.pb-place-seg [data-place]');
          if (pl) { q.place = pl.dataset.place; return draw(); }
          const k = e.target.closest('.pb-pk [data-k]'), it = e.target.closest('.pb-pi');
          if (k) { q.k = k.dataset.k; draw(); if (q.k === 'reel') urlIn.focus(); else box.scrollTop = 0; }
          if (!it) return;
          const x = all[q.k].find((y) => y.id === it.dataset.i), key = x.k + x.id, had = on.has(key), top = box.scrollTop;
          if (one) on.clear();
          if (had) on.delete(key); else on.set(key, x);
          draw(); box.scrollTop = top;
        });
        qIn.addEventListener('input', (e) => { q.text = e.target.value; draw(); });
        urlIn.addEventListener('input', (e) => { q.reelUrl = e.target.value; draw(); });
        ttlIn.addEventListener('input', (e) => { q.reelTitle = e.target.value; });
        draw();
      },
    });
    if (r.act !== 'ok') return { items: [], place: 'row' };
    if (q.k === 'reel') {
      const p = PB.parseReelUrl(q.reelUrl);
      return { items: p ? [{ k: 'reel', id: p.code, url: p.url, title: q.reelTitle.trim() || reelLabel(p) }] : [], place: q.place };
    }
    return { items: [...on.values()].map(({ k, id, title: t }) => ({ k, id, title: t })), place: q.place };
  }
  /**
   * 入れる前に、コーチ全員が見られるようにする。やめたら false
   *   自分の「自分だけ」: 先に聞いてから「全員に公開」に変える
   *   プレイリストの中の、ほかの人の「自分だけ」: 聞かずに「全員に公開」に変え、変えた本数を知らせる（本多の指定。データ仕様書 5.4）
   */
  async function openUp(list) {
    const pls = list.filter((m) => m.k === 'playlist').map((m) => get('playlists', m.id)).filter(Boolean);
    const p = KFRSite.privates(S.db, pls);
    const clips = [...new Set([...p.clips, ...list.filter((m) => m.k === 'clip').map((m) => get('clips', m.id)).filter(isPrivate)])];
    if (p.playlists.length || clips.length) {
      const what = [p.playlists.length ? `プレイリスト ${p.playlists.length}件` : '', clips.length ? `クリップ ${clips.length}本` : ''].filter(Boolean).join('と、');
      if (!await confirmBox('「全員に公開」に変わります', `プレーブックに入れると、あなたの「自分だけ」の${what}が「全員に公開」に変わり、チームのメンバー全員の画面にも出ます。`, '全員に公開して入れる', '')) return false;
      together(() => { // ⌘Z では戻さない（プレーブックに入れたまま「自分だけ」に戻らないように）
        if (p.playlists.length) put('playlists', p.playlists.map((x) => ({ id: x.id, visibility: 'all' })), { history: false });
        if (clips.length) put('clips', clips.map((x) => ({ id: x.id, visibility: 'all' })), { history: false });
      });
    }
    const out = new Set(pls.flatMap((x) => x.items || []).filter((id) => !get('clips', id)));
    if (out.size) {
      const ids = KFRMerge.mergeTeam(TEAM.team, TEAM.files, S.me, { withPrivate: true }).db.clips.filter((c) => out.has(c.id) && isPrivate(c)).map((c) => c.id);
      if (ids.length) {
        teamWrite(ids.map((id) => ({ coll: 'clips', id, data: { opened: true } })));
        applyMerge();
        toast(`ほかの人の「自分だけ」のクリップ ${ids.length}本を「全員に公開」に変えました`, '', 8000);
      }
    }
    return true;
  }
  const rowsFor = (list, orders, indent = 0) => list.map((m, n) => ({ id: rid(), bookId: V.book, order: orders[n], text: '', ...(indent ? { indent } : {}), ...PB.mediaRow(m) }));

  /** 「＋ 映像・図」: 3パターン対応（選択文字へリンク付与 / 文章中カーソルに挿入 / 独立した行としてインデントを引き継いで挿入） */
  async function addVideo() {
    if (V.composing) return;
    flush();
    let s = 0, e = 0, inText = false;
    if (V.ed) {
      const sel = getSelOffsets(V.ed) || (V.lastSel.id === V.now ? [V.lastSel.s, V.lastSel.e] : [0, 0]);
      [s, e] = sel;
      inText = true;
    } else { // 行を開かずに、文字をなぞって選んでいるとき
      const g = getSelection(), rg = g && g.rangeCount && !g.isCollapsed ? g.getRangeAt(0) : null;
      const box = (n) => (n && (n.nodeType === 1 ? n : n.parentElement).closest('.pb-t')), t = rg && box(rg.startContainer);
      const id = t && doc.contains(t) && t === box(rg.endContainer) ? t.closest('.pb-row').dataset.id : '';
      if (id && PB.isText(block(id))) {
        const pre = document.createRange(); pre.setStart(t, 0); pre.setEnd(rg.startContainer, rg.startOffset);
        s = pre.toString().length; e = s + rg.toString().length; V.now = id; V.sel = new Set();
        inText = true;
      } else if (V.now && PB.isText(block(V.now)) && !V.sel.size) {
        s = e = (block(V.now).text || '').length;
        inText = true;
      }
    }
    const book = V.book, now = V.now, b = block(now), text = b ? b.text || '' : '';
    while (s < e && /\s/.test(text[s])) s++;
    while (e > s && /\s/.test(text[e - 1])) e--;
    const words = text.slice(s, e), sel = V.sel.size ? targets().pop() : '';
    close(true); renderMarks();
    const { items: list, place } = await pickMedia(
      words ? '文字に映像・図を付ける' : '映像・図を入れる',
      words ? `「${words}」を押すと、選んだものが開きます。` : '「プレー」はプレーボードで描いた図です。',
      !!words,
      { canInline: inText && !words }
    );
    if (!list.length || V.book !== book || !await openUp(list)) return;
    if (words) {
      const cur = block(now), t = cur && (cur.text || '');
      if (!cur || t.slice(s, e) !== words) return toast('その間に文字が変わったので、付けませんでした。もう一度選んでください', '', 6000);
      const step = save([{ id: now, links: PB.addLink(PB.linksOf(cur), t, s, e, { u: rid(), ...list[0] }) }]);
      return undone(`「${words}」に${list[0].k === 'play' ? '図' : '映像'}を付けました`, step);
    }
    if (place === 'inline' && inText && b) {
      const cur = block(now), t = (cur && cur.text) || '';
      const at = clamp(s, 0, t.length);
      const labels = list.map((m) => m.title || KIND[m.k] || '映像');
      const ins = labels.join('・');
      const nextText = t.slice(0, at) + ins + t.slice(at);
      let nextLinks = PB.moveLinks(PB.linksOf(cur), t, nextText);
      const nextStyles = PB.moveStyles(PB.stylesOf(cur), t, nextText, null);
      let pos = at;
      list.forEach((m, idx) => {
        const w = labels[idx];
        nextLinks = PB.addLink(nextLinks, nextText, pos, pos + w.length, { u: rid(), ...m });
        pos += w.length + 1;
      });
      const step = save([{ id: now, text: nextText, links: nextLinks, ...(nextStyles.length || PB.stylesOf(cur).length ? { styles: nextStyles } : {}) }]);
      edit(now, at + ins.length);
      return undone(`文章中に${list.every((m) => m.k === 'play') ? '図' : '映像'}リンクを${list.length}件入れました`, step);
    }
    const all = blocks(), i = all.findIndex((x) => x.id === (sel || now)), refRow = i >= 0 ? all[i] : null, at = i < 0 ? all.length : i + 1;
    const indent = refRow && (PB.isBody(refRow) || PB.isMedia(refRow)) ? PB.indentOf(refRow) : 0;
    const { orders, patches } = PB.place(all, at, list.length), made = rowsFor(list, orders, indent);
    const step = save([...patches, ...made]);
    if (openRuns(made.map((x) => x.id))) render(); // 入れたばかりの映像・図は、たたまずに見せる
    edit(made[made.length - 1].id);
    keepInView(V.rows.get(V.now).el);
    undone(`${list.every((m) => m.k === 'play') ? 'プレーの図' : '映像'}を${made.length}行入れました`, step);
  }
  /** 映像の行で Return: その下に同じ字下げの本文の行を作る */
  function addBelow(id) {
    const all = blocks(), ref = all.find((b) => b.id === id), ind = ref ? PB.indentOf(ref) : 0;
    const { orders: [order], patches } = PB.place(all, all.findIndex((b) => b.id === id) + 1, 1), n = rid();
    save([...patches, { id: n, bookId: V.book, order, t: 'p', text: '', ...(ind ? { indent: ind } : {}) }]);
    edit(n, 0);
  }

  /** ほかの画面の「プレーブックへ」。list: [{ k, id }] */
  async function addFrom(list) {
    list = list.map((m) => ({ ...m, title: (infoOf(m) || {}).title || '' })).filter((m) => m.title);
    if (!list.length) return;
    const bs = books();
    if (!bs.length) return toast('先に「プレーブック」で、新しい冊を作ってください', '', 5000);
    const first = (bs.find((b) => b.id === (V.book || stored('kfr.pb.book'))) || bs[0]).id;
    const heads = (id) => `<option value="">最後に入れる</option>${PB.blocksOf(S.db.pbBlocks, id).filter(PB.isHead).map((b) => `<option value="${esc(b.id)}">${'　'.repeat(PB.lvOf(b) - 1)}${esc(b.text || '（名前のない見出し）')}</option>`).join('')}`;
    const r = await modal('プレーブックへ', `<label class="fld"><span>冊</span><select name="book" class="sel">${bs.map((b) => `<option value="${esc(b.id)}"${b.id === first ? ' selected' : ''}>${esc(b.name || '名前のない冊')}</option>`).join('')}</select></label>
      <label class="fld"><span>見出し（その見出しのすぐ下の、最後に入ります）</span><select name="head" class="sel">${heads(first)}</select></label>`, [['cancel', 'キャンセル', 'sec'], ['ok', '入れる', '']], {
      onOpen: (ov) => $('[name="book"]', ov).addEventListener('change', (e) => { $('[name="head"]', ov).innerHTML = heads(e.target.value); }),
    });
    if (r.act !== 'ok' || !await openUp(list)) return;
    const all = PB.blocksOf(S.db.pbBlocks, r.vals.book), i = all.findIndex((b) => b.id === r.vals.head);
    const { orders, patches } = PB.place(all, i < 0 ? all.length : PB.bodyEnd(all, i), list.length);
    const made = rowsFor(list, orders).map((x) => ({ ...x, bookId: r.vals.book }));
    put('pbBlocks', withHidden(all, [...patches, ...made]));
    toast(`プレーブックに ${made.length}行入れました`, '', 6000, ['開く', () => { setTab('playbook'); openBook(r.vals.book); const id = made[0].id; edit(id); const x = V.rows.get(id); if (x) keepInView(x.el); }]);
  }

  // ------------------------------------------------------------------ 画面の出入り
  S.views.playbook = {
    addFrom,
    /** 「プレーブックへ」を出してよいか（書けるのと同じ人・同じ端末） */
    canAdd: () => isCoach() && !window.KFR_PHONE,
    show() { if (window.KFR_PHONE) return KFRPhone.showBooks(); if (!el) { const lv = stored('kfr.pb.view'); if (lv === 'card' || lv === 'list') V.listView = lv; build(); } render(); },
    hide() { if (!el) return; close(true); closeVideo(); V.picking = false; V.sel = new Set(); },
    /** ⌘F: 一覧では冊の検索、冊の中では中身の検索へ */
    find() {
      if (!el) return false;
      if (V.mode !== 'edit') return keys.find();
      const q = $('#pbQ'); if (!q || !q.getClientRects().length) return false;
      q.focus(); q.select(); return true;
    },
    /** 入力欄の外でのキー（src/app.js から） */
    onKey(e) {
      if (V.mode !== 'edit' && keys) { keys.onKey(e); return; }
      if (V.mode !== 'edit' || !V.book || command(e)) return;
      const c = comboOf(e);
      if (c === 'Escape' && V.vid) { e.preventDefault(); return closeVideo(); }
      if (V.vid && V.vid.pv) {
        if (e.code === 'Space') { e.preventDefault(); return V.vid.pv.toggle(); }
        if (c === 'ArrowLeft' || c === 'ArrowRight') { e.preventDefault(); return V.vid.pv.step(c === 'ArrowLeft' ? -1 : 1); }
      }
      if (V.vid && !V.vid.reel && !V.vid.play && !PB.isReelClip(nowClip()) && c !== 'Enter' && handlePlayerKey(e, VP.player, { keepRange: true })) return;
      if ((c === 'Backspace' || c === 'Delete') && V.sel.size) { e.preventDefault(); act('del'); }
      if ((c === 'Backspace' || c === 'Delete') && !V.sel.size && PB.isMedia(block(V.now))) { e.preventDefault(); return removeMedia(V.now); }
      if (c === 'Escape' && $('.pop')) return;
      if (c === 'Escape' && !V.sel.size && !V.picking) { e.preventDefault(); return openList(); } // 閉じるものがなければ一覧へ
      if (c === 'Escape') { V.sel = new Set(); V.picking = false; renderMarks(); }
      if (c === 'Enter' && !V.sel.size && PB.isMedia(block(V.now))) { e.preventDefault(); addBelow(V.now); }
      else if (c === 'Enter' && !V.sel.size && V.now && block(V.now)) { e.preventDefault(); edit(V.now, (block(V.now).text || '').length); }
    },
  };
  onChange((w) => { if (!w || ['playbooks', 'pbBlocks', 'siteItems', 'playerSite', 'clips', 'playlists', 'plays', 'games', 'codes', 'labels'].includes(w)) render(); });
  // アプリを閉じる・ページを離れるとき: 書きかけを保存する（ウェブ版の送る処理より先に動くよう、先に受け取る）
  const keep = () => { V.composing = false; flush(); };
  for (const t of ['pagehide', 'beforeunload']) window.addEventListener(t, keep, true);
  window.KFR_KEEP = async () => { keep(); await api.teamFlush(); }; // Mac 版を閉じるとき（main.js）
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); }, true);
})();

/* kfr-build:2.39.0-web-20270102-195546 */

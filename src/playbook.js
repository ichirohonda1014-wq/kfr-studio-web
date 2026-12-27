'use strict';
/*
 * プレーブック（書く画面）。コーチ・管理者の Mac 版と iPad・パソコンのウェブ版だけに出す（src/app.js）。
 * 階層・並び順・貼り付けの決まりは src/pbcore.js、記録の形は docs/データ仕様書.md 5.13
 *
 * 文書は1行ずつの箱（.pb-row）。書いている行だけに、文字の上へ透明な入力欄（textarea）を重ねる:
 *   - 行の高さと「（未定）」の黄色は、下の文字（.pb-t）が作る。入力欄を開いても行の大きさは変わらない
 *   - 書いている行の入力欄は、ほかの人の変更が届いても作り直さない（日本語の変換とカーソルを守る）
 */
(() => {
  const PB = window.KFRPlaybook;
  const SAVE_MS = 1000; // 打つのを止めてから保存するまで
  const DEPTHS = [[1, '見出し1'], [2, '2まで'], [3, '3まで'], [4, '4まで'], [0, 'すべて']];
  const V = {
    book: '',          // 開いている冊
    now: '',           // 今の行（ボタンの操作が効く行）
    sel: new Set(),    // まとめて選んだ行
    anchor: '',        // まとめて選ぶときの始まり
    picking: false,    // 「選ぶ」を押している間（指では ⇧ を押せないため）
    ta: null, base: '', keep: null, composing: false, timer: 0, // 書いている入力欄・最後に保存した文字・その行の写し
    drag: null, justDragged: false, rows: new Map(),
  };
  let el, doc, toc;

  // ------------------------------------------------------------------ 冊・端末に覚えるもの
  const books = () => [...S.db.playbooks].sort(PB.byOrder);
  const blocks = () => PB.blocksOf(S.db.pbBlocks, V.book);
  const block = (id) => get('pbBlocks', id);
  const store = (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} };
  const stored = (k) => { try { return localStorage.getItem(k) || ''; } catch (_) { return ''; } };
  /** 深さと畳んだ見出しは、この端末に冊ごとに覚える（記録には書かない） */
  let look = { depth: 0, folded: new Set() };
  function loadLook() {
    let o = {}; try { o = JSON.parse(stored('kfr.pb.' + V.book) || '{}'); } catch (_) {}
    look = { depth: DEPTHS.some(([d]) => d === o.depth) ? o.depth : 0, folded: new Set(Array.isArray(o.folded) ? o.folded : []) };
  }
  const saveLook = () => store('kfr.pb.' + V.book, JSON.stringify({ depth: look.depth, folded: [...look.folded].filter(block) }));

  function openBook(id) {
    close();
    V.book = id; V.now = ''; V.sel = new Set(); V.anchor = '';
    store('kfr.pb.book', id);
    loadLook(); render();
    if (doc) doc.scrollTop = 0;
  }

  // ------------------------------------------------------------------ 記録に書く
  /** 変更を1回の操作として書く。patches: 直す項目・新しい行 / gone: 消す行 */
  function save(patches, gone = []) {
    HISTORY.commit(); // その前に打った文字とは別の1回にする
    together(() => {
      if (patches.length) put('pbBlocks', patches);
      if (gone.length) del('pbBlocks', gone);
    });
    return HISTORY.commit();
  }
  /** 打った文字を保存する */
  function flush() {
    clearTimeout(V.timer); V.timer = 0;
    if (!V.ta || V.composing || V.ta.value === V.base) return;
    const id = V.now, text = V.ta.value;
    V.base = text;
    if (block(id)) put('pbBlocks', { id, text });
    else put('pbBlocks', { ...V.keep, text }); // 書いている間にほかの人が行を消した: 書いた文字を残す
    V.keep = { ...block(id) };
    HISTORY.commit();
  }
  const undoToast = (msg, step) => toast(msg, '', 6000, step ? ['元に戻す', () => undo(true, step)] : null);
  function undo(back, step) {
    const i = blocks().findIndex((b) => b.id === V.now), was = V.ta;
    runHistory(back, step);
    if (!was) return;
    const b = block(V.now);
    if (b && V.ta) { // 戻した文字を入力欄にも出す
      const at = V.ta.selectionStart;
      if (V.ta.value !== (b.text || '')) {
        V.ta.value = V.base = b.text || ''; paint(V.now, V.base);
        V.ta.setSelectionRange(Math.min(at, V.base.length), Math.min(at, V.base.length));
      }
    } else if (!b) { // 足した行が消えた: その前の行で続ける
      const p = blocks()[Math.max(0, i - 1)];
      if (p && PB.isText(p) && shown().some((x) => x.id === p.id)) edit(p.id, (p.text || '').length); else V.now = '';
    }
  }

  // ------------------------------------------------------------------ 描く
  const vis = () => PB.visible(blocks(), look.depth, look.folded);
  const shown = () => vis().map((v) => v.b);
  const inkOf = (text) => esc(text).replace(/[（(]未定[）)]/g, '<mark>$&</mark>') || '<br>';

  function build() {
    el = $('#tab-playbook');
    const lvBtn = (n, name) => `<button data-pb="lv:${n}" title="${esc(comboLabel('Meta+Alt+' + n))}">${name}</button>`;
    el.innerHTML = `
      <div class="pb-page">
        <div class="pb-bar">
          <select class="sel" id="pbBook" aria-label="冊を選ぶ"></select>
          <button class="btn sm sec" data-pb="edit">編集 ▾</button>
          <button class="btn sm" data-pb="new">＋ 新しい冊</button>
          <div class="hspacer"></div>
          <div class="seg sm" id="pbDepth" title="どの段まで出すか">${DEPTHS.map(([d, n]) => `<button data-depth="${d}">${n}</button>`).join('')}</div>
        </div>
        <div class="pb-tools" id="pbTools">
          <div class="seg sm">${[1, 2, 3, 4].map((n) => lvBtn(n, '見出し' + n)).join('')}${lvBtn(0, '本文')}</div>
          <button class="btn sm sec" data-pb="list">・ 箇条書き</button>
          <button class="btn sm sec" data-pb="up" title="${esc(comboLabel('Shift+Tab'))}">← 上げる</button><button class="btn sm sec" data-pb="down" title="Tab">下げる →</button>
          <button class="btn sm sec" data-pb="back" aria-label="上へ動かす" title="上へ動かす">↑</button><button class="btn sm sec" data-pb="fwd" aria-label="下へ動かす" title="下へ動かす">↓</button>
          <button class="btn sm sec" data-pb="pick"></button>
          <button class="btn sm danger" data-pb="del">消す</button>
          <span class="muted small" id="pbSel"></span>
        </div>
        <div class="pb-body"><nav class="pb-toc" id="pbToc" aria-label="見出しの一覧"></nav><div class="pb-doc" id="pbDoc"></div></div>
        <div class="empty big hidden" id="pbEmpty"><h3>プレーブックがありません</h3><p>見出しと本文で、チームの決まりごとをまとめられます。書けるのはコーチ・管理者だけです。</p><button class="btn" data-pb="new">＋ 新しい冊</button></div>
      </div>`;
    doc = $('#pbDoc'); toc = $('#pbToc');
    // ボタンを押しても、書いている入力欄から離れない
    for (const t of ['mousedown', 'pointerdown']) $('#pbTools').addEventListener(t, (e) => { if (e.target.closest('button')) e.preventDefault(); });
    el.addEventListener('click', onClick);
    $('#pbBook').addEventListener('change', (e) => openBook(e.target.value));
    toc.addEventListener('pointerdown', dragStart);
  }

  function render() {
    if (!el || S.tab !== 'playbook') return;
    const bs = books();
    if (!bs.some((b) => b.id === V.book)) {
      const last = stored('kfr.pb.book');
      close(); V.book = (bs.find((b) => b.id === last) || bs[0] || { id: '' }).id; V.now = ''; V.sel = new Set(); loadLook();
    }
    for (const q of ['.pb-bar', '#pbTools', '.pb-body']) $(q, el).classList.toggle('hidden', !V.book);
    $('#pbEmpty').classList.toggle('hidden', !!V.book);
    if (!V.book) { doc.innerHTML = ''; V.rows.clear(); return; }
    $('#pbBook').innerHTML = bs.map((b) => `<option value="${esc(b.id)}"${b.id === V.book ? ' selected' : ''}>${esc(b.name || '名前のない冊')}</option>`).join('');
    $$('#pbDepth button').forEach((b) => b.classList.toggle('on', +b.dataset.depth === look.depth));
    renderDoc(); renderToc(); renderTools();
  }

  function rowClass({ b, under }) {
    const kind = PB.isHead(b) ? `pb-h pb-h${PB.lvOf(b)}` : `pb-p pb-u${under}${PB.isBody(b) ? ` pb-i${PB.indentOf(b)}${b.list ? ' pb-li' : ''}` : ' pb-other'}`;
    return `pb-row ${kind}${V.sel.has(b.id) ? ' pb-sel' : b.id === V.now ? ' pb-now' : ''}`;
  }
  function newRow(id) {
    const r = { el: document.createElement('div'), cls: '', text: undefined, fold: null };
    r.el.dataset.id = id;
    r.el.innerHTML = '<button class="pb-fold" data-pb="fold"></button><div class="pb-cell"><div class="pb-t"></div></div>';
    r.t = r.el.querySelector('.pb-t'); r.f = r.el.firstChild;
    return r;
  }
  function renderDoc() {
    // 書いている行をほかの人が消した: 書きかけがあれば残し、なければ閉じる
    if (V.ta && !block(V.now)) {
      if (V.composing) return; // 変換が終わって保存するときに描き直す
      if (V.ta.value !== V.base) return flush();
      close();
    }
    const list = vis(), mark = holdPlace(), ids = new Set(list.map((v) => v.b.id));
    for (const [id, r] of V.rows) if (!ids.has(id)) { if (V.now === id && V.ta) close(true); r.el.remove(); V.rows.delete(id); }
    for (const v of list) {
      let r = V.rows.get(v.b.id);
      if (!r) V.rows.set(v.b.id, r = newRow(v.b.id));
      const cls = rowClass(v); if (cls !== r.cls) r.el.className = r.cls = cls;
      const text = PB.isText(v.b) ? v.b.text || '' : null;
      if (!(V.ta && V.now === v.b.id) && text !== r.text) { r.t.innerHTML = text === null ? 'この版では表示できない行です' : inkOf(text); r.text = text; }
      const fold = !v.inside ? '' : v.folded ? '▸' : '▾';
      if (fold !== r.fold) { r.f.textContent = r.fold = fold; r.f.setAttribute('aria-label', v.folded ? '開く' : '畳む'); r.f.classList.toggle('pb-none', !fold); }
    }
    // 並べる。書いている行は動かさず（動かすとカーソルが外れる）、そこから上下へ順に合わせる
    const els = list.map((v) => V.rows.get(v.b.id).el);
    const k = Math.max(0, V.ta ? list.findIndex((v) => v.b.id === V.now) : 0);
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
    if (mark) mark();
  }
  /** 見ている位置を保つ（ほかの人が上に行を足しても飛ばない）。書いている行があればその行、なければ一番上に見えている行で合わせる */
  function holdPlace() {
    if (!doc.scrollTop && !V.ta) return null;
    const kids = [...doc.children].filter((x) => x.dataset.id), top = doc.getBoundingClientRect().top;
    let from = V.ta ? kids.findIndex((x) => x.dataset.id === V.now) : -1;
    if (from < 0) from = kids.findIndex((x) => x.getBoundingClientRect().bottom > top);
    if (from < 0) return null;
    const spots = kids.slice(from, from + 40).map((x) => [x, x.getBoundingClientRect().top]); // その行が消えたら、次の行で合わせる
    return () => { const s = spots.find(([x]) => x.isConnected); if (s) doc.scrollTop += s[0].getBoundingClientRect().top - s[1]; };
  }

  function renderToc() {
    if (V.drag) return;
    const all = blocks(), list = PB.visible(all, look.depth || PB.MAX_LV, look.folded);
    const has = new Set(all.filter((b, i) => PB.endOf(all, i) > i + 1).map((b) => b.id));
    toc.innerHTML = list.map(({ b }) => {
      const shut = look.folded.has(b.id);
      return `<div class="pb-ti pb-t${PB.lvOf(b)}${V.sel.has(b.id) || b.id === V.now ? ' pb-now' : ''}" data-id="${esc(b.id)}"><i class="pb-grip" title="つかんで動かす（中身ごと移ります）">⠿</i>`
        + `<button class="pb-fold${has.has(b.id) ? '' : ' pb-none'}" data-pb="fold" aria-label="${shut ? '開く' : '畳む'}">${shut ? '▸' : '▾'}</button><span>${esc(b.text || '（名前のない見出し）')}</span></div>`;
    }).join('') || '<p class="muted small pad">見出しを書くと、ここに一覧が出ます。</p>';
  }
  function targets() { return V.sel.size ? blocks().filter((b) => V.sel.has(b.id)).map((b) => b.id) : V.now && block(V.now) ? [V.now] : []; }
  function renderTools() {
    const ids = targets(), one = ids.length === 1 ? block(ids[0]) : null;
    const lv = !one ? -1 : PB.isHead(one) ? PB.lvOf(one) : PB.isBody(one) ? 0 : -1;
    $$('#pbTools [data-pb]').forEach((b) => {
      const a = b.dataset.pb;
      if (a !== 'pick') b.disabled = !ids.length;
      if (a.startsWith('lv:')) b.classList.toggle('on', lv === +a.slice(3));
      if (a === 'list') b.classList.toggle('on', lv === 0 && !!one.list);
      if (a === 'pick') { b.textContent = V.picking ? '選ぶのをやめる' : '選ぶ'; b.classList.toggle('on', V.picking); }
    });
    $('#pbSel').textContent = V.sel.size ? `${V.sel.size}行を選んでいます` : V.picking ? '最初の行と最後の行を押すと、続いた行をまとめて選べます' : '';
  }
  /** 選んだ行・今の行の印だけを描き直す */
  function renderMarks() {
    for (const v of vis()) { const r = V.rows.get(v.b.id); if (r) { const cls = rowClass(v); if (cls !== r.cls) r.el.className = r.cls = cls; } }
    $$('.pb-ti', toc).forEach((x) => x.classList.toggle('pb-now', x.dataset.id === V.now || V.sel.has(x.dataset.id)));
    renderTools();
  }

  // ------------------------------------------------------------------ 書いている行
  function paint(id, text) { const r = V.rows.get(id); if (r) { r.t.innerHTML = inkOf(text); r.text = text; } }
  /** この行が隠れていたら、出るように開く */
  function reveal(id) {
    const b = block(id); if (!b || shown().some((x) => x.id === id)) return;
    for (const p of PB.parentsOf(blocks(), id)) look.folded.delete(p);
    if (look.depth && !(PB.isHead(b) && PB.lvOf(b) <= look.depth)) look.depth = PB.isHead(b) ? PB.lvOf(b) : 0;
    saveLook(); render();
  }
  function edit(id, at = 0) {
    if (V.ta && V.now === id) { V.ta.focus({ preventScroll: true }); V.ta.setSelectionRange(at, at); return; }
    close(true);
    const b = block(id); if (!b) return;
    reveal(id);
    V.now = id; V.sel = new Set(); V.anchor = id;
    const r = V.rows.get(id);
    if (!r || !PB.isText(b)) return renderMarks();
    const ta = document.createElement('textarea');
    ta.className = 'pb-in'; ta.rows = 1; ta.spellcheck = false; ta.setAttribute('aria-label', PB.isHead(b) ? '見出し' : '本文');
    ta.value = V.base = b.text || ''; V.keep = { ...b }; V.ta = ta; V.composing = false;
    paint(id, ta.value);
    r.t.parentNode.append(ta);
    ta.addEventListener('compositionstart', () => { V.composing = true; clearTimeout(V.timer); });
    ta.addEventListener('compositionend', () => { V.composing = false; if (V.ta === ta) typed(); });
    ta.addEventListener('input', () => { if (V.ta === ta) typed(); });
    ta.addEventListener('keydown', onType);
    ta.addEventListener('paste', onPaste);
    ta.addEventListener('blur', () => {
      if (V.ta !== ta) return;
      V.composing = false; flush();
      // ほかのアプリへ移っただけなら、入力欄は開いたままにする
      setTimeout(() => { if (V.ta === ta && document.activeElement !== ta && document.hasFocus() && !$('.ov')) close(); }, 0);
    });
    ta.focus({ preventScroll: true }); ta.setSelectionRange(at, at);
    renderMarks();
    keepInView(r.el);
  }
  function typed() {
    const ta = V.ta;
    paint(V.now, ta.value);
    if (V.composing) return; // 変換の途中では保存しない・行を分けない
    if (/[\r\n]/.test(ta.value)) { // Return が改行として入ったとき（音声入力など）は、そこで行を分ける
      const at = ta.value.search(/[\r\n]/), rest = ta.value.slice(at).replace(/^(?:\r\n|\r|\n)/, '').replace(/[\r\n]+/g, ' ');
      ta.value = ta.value.slice(0, at) + rest; ta.setSelectionRange(at, at);
      return newLine();
    }
    clearTimeout(V.timer); V.timer = setTimeout(flush, SAVE_MS);
  }
  /** 書くのをやめる（書きかけは保存）。quiet: 印を描き直さない（すぐ別の行を開くとき） */
  function close(quiet) {
    const ta = V.ta; if (!ta) return;
    V.composing = false; flush();
    if (V.ta !== ta) return;
    V.ta = null; ta.remove();
    const b = block(V.now); if (b) paint(V.now, b.text || '');
    if (!quiet) renderMarks();
  }
  function keepInView(x) {
    const a = doc.getBoundingClientRect(), r = x.getBoundingClientRect(), vv = window.visualViewport;
    const bottom = Math.min(a.bottom, vv ? vv.offsetTop + vv.height : a.bottom); // iPad では、画面のキーボードに隠れない所まで
    if (r.top < a.top + 8) doc.scrollTop -= a.top + 8 - r.top;
    else if (r.bottom > bottom - 40) doc.scrollTop += Math.min(r.bottom - bottom + 40, r.top - a.top - 8);
  }
  if (window.visualViewport) window.visualViewport.addEventListener('resize', () => { const r = V.ta && V.rows.get(V.now); if (r) keepInView(r.el); });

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
    if (c === 'Tab' || c === 'Shift+Tab') { e.preventDefault(); act(c === 'Tab' ? 'down' : 'up'); return true; }
    return false;
  }
  function onType(e) {
    if (inIME(e)) return;
    if (command(e)) return e.stopPropagation();
    const ta = V.ta, c = comboOf(e), s = ta.selectionStart, t = ta.selectionEnd;
    const done = () => { e.preventDefault(); e.stopPropagation(); }; // 画面のほかのキー操作には渡さない
    if (c === 'Meta+z' || c === 'Meta+Shift+z') {
      if (ta.value !== V.base) return e.stopPropagation(); // まだ保存していない文字は、入力欄の中の取り消し
      done(); return undo(c === 'Meta+z');
    }
    if (c === 'Enter' || c === 'Shift+Enter') { done(); return newLine(); }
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
    if (c === 'ArrowRight' && s === ta.value.length) { const n = beside(1); if (n) { done(); edit(n, 0); } }
  }
  /** 今の行の前（-1）・次（1）の、書ける行 */
  function beside(d) {
    const l = shown(); let i = l.findIndex((b) => b.id === V.now);
    if (i < 0) return '';
    do i += d; while (l[i] && !PB.isText(l[i]));
    return l[i] ? l[i].id : '';
  }

  /** Return: 次の行を作る。見出しの終わりなら本文、行の途中ならそこで分ける、行の頭なら上に空の行 */
  function newLine() {
    const ta = V.ta, from = ta.selectionStart, to = ta.selectionEnd;
    if (from !== to) { ta.setRangeText('', from, to, 'start'); paint(V.now, ta.value); }
    flush();
    const list = blocks(), i = list.findIndex((b) => b.id === V.now), b = list[i];
    if (!b) return;
    const text = ta.value, head = PB.isHead(b), top = !from && !!text, id = rid();
    const { orders: [order], patches } = PB.place(list, top ? i : i + 1, 1);
    const row = { id, bookId: V.book, order, text: '', ...(head ? { t: 'p' } : { t: 'p', list: !!b.list, indent: PB.indentOf(b) }) };
    if (!top && from < text.length) {
      Object.assign(row, { text: text.slice(from) }, head ? { t: 'h', lv: PB.lvOf(b) } : {});
      patches.push({ id: b.id, text: text.slice(0, from) });
      V.base = ta.value = text.slice(0, from); // 今の行は、分けた後の文字になる
      paint(b.id, V.base);
    }
    save([...patches, row]);
    if (top) { ta.setSelectionRange(0, 0); return keepInView(V.rows.get(b.id).el); }
    edit(id, 0);
  }
  /** 行の頭で ⌫: 見出しは本文に、本文は前の行とつなげる */
  function joinBack() {
    flush();
    const list = blocks(), i = list.findIndex((b) => b.id === V.now), b = list[i];
    if (!b) return;
    if (PB.isHead(b)) return act('lv:0');
    const p = list[i - 1], text = b.text || ''; if (!p) return;
    if (!PB.isText(p)) { // 前が、つなげられない行: 空の行なら消すだけ
      const n = beside(-1); if (text) return;
      close(true); save([], [b.id]); if (n) edit(n, (block(n).text || '').length);
      return;
    }
    const at = (p.text || '').length;
    reveal(p.id);
    close(true);
    save(text ? [{ id: p.id, text: (p.text || '') + text }] : [], [b.id]);
    edit(p.id, at);
  }

  // ------------------------------------------------------------------ 操作（ボタンとキーで共通）
  function apply(r) {
    if (r.error) return toast(r.error);
    if (r.patches.length) save(r.patches);
  }
  function act(a) {
    flush();
    const list = blocks(), ids = targets();
    if (a === 'pick') { V.picking = !V.picking; if (V.picking) { close(); V.anchor = ''; } else V.sel = new Set(); return renderMarks(); }
    if (!ids.length) return;
    if (a === 'del') return removeRows(ids);
    if (a.startsWith('lv:')) apply(PB.setLevel(list, ids, +a.slice(3)));
    else if (a === 'list') apply(PB.toggleList(list, ids));
    else if (a === 'up' || a === 'down') apply(PB.shift(list, ids, a === 'up' ? -1 : 1));
    else if (a === 'back' || a === 'fwd') {
      const t = PB.stepTarget(list, ids, a === 'back' ? -1 : 1), p = t && PB.move(list, ids, t.before);
      if (!p) return toast(a === 'back' ? 'これより上には動かせません' : 'これより下には動かせません');
      save(p);
    }
    const had = V.ta;
    if (!V.sel.size) reveal(ids[0]);
    if (had) had.focus({ preventScroll: true });
    const r = V.rows.get(ids[0]); if (r) keepInView(r.el);
    renderMarks();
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
    undoToast(`${gone.length}行を消しました`, step);
  }

  async function bookMenu(anchor) {
    const b = get('playbooks', V.book); if (!b) return;
    const v = await popMenu(anchor, [{ label: '名前を変える…', value: 'name' }, { sep: true }, { label: 'この冊を消す…', value: 'del' }]);
    if (v === 'name') {
      const name = await promptBox('冊の名前を変える', '名前', b.name || '');
      if (name) { put('playbooks', { id: b.id, name }); HISTORY.commit(); }
    }
    if (v === 'del') {
      const n = blocks().length;
      if (!await confirmBox(`「${b.name}」を消しますか？`, `中の ${n}行も一緒に、全員の画面から消えます。すぐ後なら「元に戻す」で戻せます。`, '消す')) return;
      close(); HISTORY.commit();
      const rows = PB.blocksOf(S.db.pbBlocks, b.id).map((x) => x.id);
      together(() => { if (rows.length) del('pbBlocks', rows); del('playbooks', [b.id]); });
      undoToast(`「${b.name}」を消しました`, HISTORY.commit());
    }
  }
  async function newBook() {
    const name = await promptBox('新しい冊', '名前（あとで変えられます）', '');
    if (!name) return;
    const last = books().pop();
    HISTORY.commit();
    const [b] = [].concat(put('playbooks', { name, order: last ? (last.order || 0) + PB.STEP : PB.STEP, show: false }) || []);
    HISTORY.commit();
    if (b) openBook(b.id);
  }
  /** 冊の最後に行を足して書き始める（最後の行が空の本文なら、その行） */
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
    const d = e.target.closest('[data-depth]');
    if (d) { close(); look.depth = +d.dataset.depth; saveLook(); return render(); }
    const b = e.target.closest('[data-pb]'), row = e.target.closest('.pb-row, .pb-ti');
    if (b) {
      const a = b.dataset.pb;
      if (a === 'fold') return toggleFold(row.dataset.id);
      if (a === 'new') return newBook();
      if (a === 'edit') return bookMenu(b);
      if (a === 'start') return startAtEnd();
      return act(a);
    }
    if (!row || e.target === V.ta && !e.shiftKey) return;
    const id = row.dataset.id;
    if (row.matches('.pb-ti')) { // 一覧の見出しを押す: その見出しへ移る
      if (V.justDragged) return;
      close(true); V.sel = new Set(); V.now = V.anchor = id;
      const r = V.rows.get(id); if (r) doc.scrollTop += r.el.getBoundingClientRect().top - doc.getBoundingClientRect().top - 8;
      return renderMarks();
    }
    if (e.target === V.ta) return; // 書いている行の中の ⇧ は、文字を選ぶ
    if (e.shiftKey || V.picking) return selectTo(id);
    const s = getSelection(); if (s && !s.isCollapsed && doc.contains(s.anchorNode)) return; // なぞって文字を写すとき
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
    if (c.lines.length > 1) { e.preventDefault(); return pasteRows(c.lines); }
    if (/[\r\n]/.test(c.text)) { // 1行だけ: 改行を除いて、カーソルの所に入れる
      e.preventDefault();
      const one = c.text.replace(/[\r\n]+/g, ' ').trim();
      if (!document.execCommand('insertText', false, one)) { V.ta.setRangeText(one, V.ta.selectionStart, V.ta.selectionEnd, 'end'); typed(); }
    }
  }
  /** 入れる前に一覧を見せ、行ごとに段を直してもらう */
  async function pasteRows(lines) {
    flush();
    let rows = PB.propose(lines).map((r, i) => ({ id: String(i), order: i, ...r }));
    const kinds = [[1, '見出し1'], [2, '見出し2'], [3, '見出し3'], [4, '見出し4'], [0, '本文']];
    const line = (r) => `<div class="pb-pr ${PB.isHead(r) ? `pb-h pb-h${PB.lvOf(r)}` : `pb-p pb-i${PB.indentOf(r)}`}" data-i="${r.id}">
      <select class="sel sm" aria-label="段">${kinds.map(([v, n]) => `<option value="${v}"${(PB.isHead(r) ? PB.lvOf(r) : 0) === v ? ' selected' : ''}>${n}</option>`).join('')}</select>
      <button class="btn xs sec" data-d="-1" aria-label="段を上げる">←</button><button class="btn xs sec" data-d="1" aria-label="段を下げる">→</button><span>${r.list ? '• ' : ''}${esc(r.text)}</span></div>`;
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
    const made = rows.map((r, n) => ({ id: rid(), bookId: V.book, order: orders[n], t: r.t, text: r.text, ...(PB.isHead(r) ? { lv: PB.lvOf(r) } : { list: !!r.list, indent: PB.indentOf(r) }) }));
    const step = save([...patches, ...made], swap ? [cur.id] : []);
    const last = made[made.length - 1];
    edit(last.id, last.text.length);
    undoToast(`${made.length}行を入れました`, step);
  }
  document.addEventListener('paste', (e) => { // 行を開いていないときの貼り付け: 選んだ行の次（なければ最後）へ
    if (S.tab !== 'playbook' || !V.book || $('.ov') || isTextField(document.activeElement)) return;
    const c = readClip(e); if (!c || !c.lines.length) return;
    e.preventDefault();
    if (V.sel.size) { V.now = targets().pop(); V.sel = new Set(); }
    pasteRows(c.lines);
  });

  // ------------------------------------------------------------------ 画面の出入り
  S.views.playbook = {
    show() { if (!el) build(); if (!V.book) { V.book = stored('kfr.pb.book'); loadLook(); } render(); },
    hide() { close(true); V.picking = false; V.sel = new Set(); },
    /** 入力欄の外でのキー（src/app.js から） */
    onKey(e) {
      if (!V.book || command(e)) return;
      const c = comboOf(e);
      if ((c === 'Backspace' || c === 'Delete') && V.sel.size) { e.preventDefault(); act('del'); }
      if (c === 'Escape') { V.sel = new Set(); V.picking = false; renderMarks(); }
      if (c === 'Enter' && !V.sel.size && V.now && block(V.now)) { e.preventDefault(); edit(V.now, (block(V.now).text || '').length); }
    },
  };
  onChange((w) => { if (!w || ['playbooks', 'pbBlocks'].includes(w)) render(); });
  // アプリを閉じる・ページを離れるとき: 書きかけを保存する（ウェブ版の送る処理より先に動くよう、先に受け取る）
  const keep = () => { V.composing = false; flush(); };
  for (const t of ['pagehide', 'beforeunload']) window.addEventListener(t, keep, true);
  window.KFR_KEEP = async () => { keep(); await api.teamFlush(); }; // Mac 版を閉じるとき（main.js）
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); }, true);
})();

/* kfr-build:2.13.0-web-20261227-222143 */

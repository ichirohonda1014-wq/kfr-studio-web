'use strict';
/*
 * プレーボード（コート図を描いて動かす画面）。コーチ・管理者の Mac 版と iPad・パソコンのウェブ版だけに出す（src/app.js）。
 * 計算は src/playcore.js、絵は src/playdraw.js、記録の形は docs/データ仕様書.md 5.15
 *
 *   - 触っている間は下書き（V.draft）だけを動かし、指を離したときに1回だけ書く。1回の操作＝⌘Z 1回分
 *   - 書くのはフレーム1枚の項目（f_○○）だけ。別の人が別のフレームを直していても、両方残る
 *   - コートに居ない選手は、下の点線の外に並べる。引っぱってコートに置く・戻す
 */
(() => {
  const C = window.KFRPlayCore, D = window.KFRPlayDraw;
  const STRIP = 1.5;       // コートの下の、選手を置いておく所の高さ（m）
  const HOLD = 0.35;       // 再生でフレームごとに止まる長さ（秒）
  const MIN_ZONE = 0.6;    // エリアのいちばん小さい辺（m）
  const TYPE_MS = 800;     // 打つのを止めてから保存するまで
  const TOOLS = [
    ['select', '選択・移動', '選手を引っぱって動かします。線・文字・エリアは押すと選べます'],
    ['draw', '矢印を描く', '選手からなぞると線が引けます。種類は「自動」で決まり、描いた後や右クリック（指は長押し）で変えられます'],
    ['erase', '消しゴム', '消したい線・文字・エリアを押します。選手を押すとコートの外に出ます'],
    ['ball', 'ボール所有権', 'ボールを持たせる選手を押します。もう一度押すと外れます'],
    ['text', '文字', '文字を置きたい所を押します'],
    ['zone', 'エリア', 'なぞった範囲に色を付けます'],
  ];
  // 自動: なぞった線の種類を決める（ボールを持つ選手 → 選手へならパス・空いた所ならドリブル、持たない選手 → カット。playcore.js autoType）
  const ACTIONS = [['auto', '自動'], ['cut', 'カット（移動）'], ['pass', 'パス'], ['dribble', 'ドリブル'], ['screen', 'スクリーン'], ['handoff', 'ハンドオフ'], ['shot', 'シュート']];
  const LINE = [['', '黒', D.COLORS.line], ['red', '赤', D.LINE_COLORS.red], ['blue', '青', D.LINE_COLORS.blue], ['gray', '灰', D.LINE_COLORS.gray]];
  const ZONE = [['amber', '黄'], ['cyan', '水色'], ['red', '赤'], ['green', '緑']];
  const COLS = [['title', 'プレー'], ['series', 'シリーズ'], ['tags', 'タグ'], ['author', '作成者'], ['at', '更新']];

  const V = {
    id: '', fid: '',                      // 開いているプレー・フレーム（id が空なら一覧）
    q: '', tag: '', sort: 'at', desc: true, // 一覧
    tool: 'select', act: 'auto', color: '', shape: 'ellipse', zcolor: 'amber',
    lines: true, order: true,             // 表示
    sel: null,                            // 選んでいるもの { kind: 'token'|'arrow'|'text'|'zone', id }
    draft: null,                          // 触っている間のフレーム
    drag: null,
    play: null,                           // 再生中 { data, p, hold, last, raf }
    typed: null,                          // 書きかけの文字 { id, fid, key, value, timer }
  };
  let el, cv, tf = null, board = null;

  const store = (k, v) => { try { localStorage.setItem('kfr.bo.' + k, v); } catch (_) {} };
  const stored = (k) => { try { return localStorage.getItem('kfr.bo.' + k) || ''; } catch (_) { return ''; } };
  const rec = () => get('plays', V.id);
  const idx = () => Math.max(0, board.ids.indexOf(V.fid));
  const cur = () => V.draft || board.data.steps[idx()];
  const authorOf = (r) => r.author || userName(r.createdBy);
  const titleOf = (r) => r.title || '名前のないプレー';
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // ------------------------------------------------------------------ 書く
  const save = (fields) => put('plays', { id: V.id, ...fields, updatedAt: Date.now() });

  /** 今のフレームを書く。変わっていなければ何もしない */
  function saveStep(step, more = {}) {
    const r = rec(); if (!r) return;
    const v = C.pack(step);
    if (eq(v, C.pack(board.data.steps[idx()])) && !Object.keys(more).length) return;
    if (!C.frameIds(r).includes(V.fid)) more = { ...more, order: board.ids }; // 中身が空だったプレーの1枚目
    save({ [C.frameKey(V.fid)]: v, ...more });
  }
  /** 今のフレームを1回だけ直す。fn が false を返したら何もしない */
  function edit(fn) {
    stop(); flush();
    const s = C.clone(board.data.steps[idx()]);
    if (fn(s) !== false) saveStep(s);
  }

  /** 打っている文字は、少し待ってから書く（1文字ごとに記録を増やさない）。欄を離れる・画面を変えるときはすぐ */
  function type(key, value) {
    const t = V.typed;
    if (t && (t.id !== V.id || t.fid !== V.fid || t.key !== key)) flush();
    if (V.typed) clearTimeout(V.typed.timer);
    V.typed = { id: V.id, fid: V.fid, key, value, timer: setTimeout(flush, TYPE_MS) };
  }
  function flush() {
    const t = V.typed; if (!t) return;
    V.typed = null; clearTimeout(t.timer);
    const r = get('plays', t.id); if (!r) return;
    if (t.key === 'title') {
      if ((r.title || '') !== t.value) put('plays', { id: t.id, title: t.value, updatedAt: Date.now() });
      return;
    }
    const k = C.frameKey(t.fid), was = r[k];
    if (!was && C.frameIds(r).length) return; // ほかの人が消したフレーム
    const s = was ? C.clone(was) : C.emptyStep();
    if (t.key === 'notes') {
      if ((s.notes || '') === t.value) return;
      if (t.value) s.notes = t.value; else delete s.notes;
    } else {
      const x = (s.texts || []).find((m) => m.id === t.key);
      if (!x || x.text === t.value || !t.value.trim()) return;
      x.text = t.value;
    }
    put('plays', { id: t.id, [k]: C.pack(s), ...(was ? {} : { order: [t.fid] }), updatedAt: Date.now() });
  }

  // ------------------------------------------------------------------ 画面の枠
  const ICON = {
    select: '<path d="M5 3l13 8-5.6 1.4L9.5 18z"/>',
    draw: '<path d="M4 19C7 9 12 7 19 6M14.5 2.8L19.4 6l-3 5"/>',
    erase: '<path d="M8.5 19.5L3.8 14.8a1.5 1.5 0 0 1 0-2.1l8-8a1.5 1.5 0 0 1 2.1 0l5.4 5.4a1.5 1.5 0 0 1 0 2.1l-7.3 7.3zM8 8.6l7.6 7.6M12 19.5h8"/>',
    ball: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17M3.5 12h17M6 6c3.4 3.3 3.4 8.7 0 12M18 6c-3.4 3.3-3.4 8.7 0 12"/>',
    text: '<path d="M5 7V5h14v2M12 5v14M9 19h6"/>',
    zone: '<ellipse cx="12" cy="12" rx="9" ry="6.5" stroke-dasharray="3.2 2.6"/>',
    auto: '<path d="M4 18L13 9M9.5 8.5L13 9l-.5 3.5"/><path d="M16 3l1.1 2.4L19.5 6.5l-2.4 1.1L16 10l-1.1-2.4L12.5 6.5l2.4-1.1z"/>',
    cut: '<path d="M3 17L20 7M14.5 6.5L20 7l-2.3 5"/>',
    pass: '<path d="M3 17L20 7" stroke-dasharray="3.5 3"/><path d="M14.5 6.5L20 7l-2.3 5"/>',
    dribble: '<path d="M3 17c1-4 3-4 4-1s3 1 4-2 3-3 4 0l5-6"/><path d="M15.5 7.5L20 8l-.5 4.5"/>',
    screen: '<path d="M4 18L16 8M12.5 4l7 8"/>',
    handoff: '<path d="M3 18L16 8.5"/><circle cx="18.2" cy="6.8" r="2.6"/>',
    shot: '<path d="M4 19C6 9 11 5 16 9" stroke-dasharray="3.5 3"/><ellipse cx="17" cy="12" rx="4" ry="1.6"/><path d="M14 13.5l1 4.5h4l1-4.5"/>',
    coach: '<circle cx="12" cy="12" r="8.5"/><path d="M15 9.2a4 4 0 1 0 0 5.6"/>',
    cone: '<path d="M12 3.5l6 15H6zM8.6 12h6.8M3.5 19.5h17"/>',
  };
  const icon = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>`;
  const toolBtn = (act, k, l) => `<button class="bo-t" data-bo="${act}:${k}">${icon(k)}<span>${l}</span></button>`;

  function build() {
    el = $('#tab-playboard');
    const s = stored('sort').split(':');
    if (COLS.some(([k]) => k === s[0])) { V.sort = s[0]; V.desc = s[1] === 'desc'; }
    V.lines = stored('lines') !== '0'; V.order = stored('order') !== '0';
    el.innerHTML = `
      <div class="bo-index" id="boIndex">
        <div class="pagebar">
          <h2>プレーボード</h2>
          <span id="boSitePending"></span>
          <div class="hspacer"></div>
          <input class="inp" id="boQ" type="search" placeholder="名前・シリーズ・タグ・メモで探す" aria-label="プレーを探す">
          <span class="muted small" id="boCount"></span>
          <button class="btn sec" data-bo="import">Play Board から読み込む</button>
          <button class="btn" data-bo="new">＋ 新しいプレー</button>
          <input type="file" id="boFile" accept=".json,application/json" hidden>
        </div>
        <div class="bo-filter" id="boFilter" hidden></div>
        <div id="boList"></div>
      </div>
      <div class="bo-ed hidden" id="boEd">
        <div class="bo-top">
          <button class="btn sm sec" data-bo="list">‹ 一覧</button>
          <input class="inp" id="boTitle" type="text" placeholder="プレーの名前（先に付けると一覧で見つけやすい）" aria-label="プレーの名前" autocomplete="off">
          <span id="boSitePendingEdit"></span>
          <button class="btn sm sec" data-bo="undo" title="元に戻す（${comboLabel('Meta+z')}）">元に戻す</button>
          <button class="btn sm sec" data-bo="redo" title="やり直す（${comboLabel('Meta+Shift+z')}）">やり直す</button>
          <div class="hspacer"></div>
          <button type="button" class="link kguide-link" data-keyguide title="この画面のキーボード操作（?）">⌨ キー操作 (?)</button>
          <button class="btn sm" data-bo="new">＋ 新しいプレー</button>
          <button class="ib" data-bo="menu" title="このプレーの操作" aria-label="このプレーの操作">⋯</button>
        </div>
        <div class="bo-body">
          <aside class="bo-side" id="boSide">
            <div class="seg sm bo-half"><button data-bo="region:forecourt">ハーフ</button><button data-bo="region:full">フル</button></div>
            <h4>コートの外（アウトオブバウンズ）</h4>
            <div class="seg sm bo-half bo-oob" role="group" aria-label="コートの外を出す">${C.OOB_SIDES.map(([k, l, t]) => `<button data-bo="oob:${k}" title="${t}" aria-pressed="false">${l}</button>`).join('')}</div>
            <h4>ツール</h4>
            <div class="bo-tools">${TOOLS.map(([k, l]) => toolBtn('tool', k, l)).join('')}</div>
            <h4>コーチ・コーン</h4>
            <div class="bo-tools">${toolBtn('addcoach', 'coach', 'コーチを置く')}${toolBtn('addcone', 'cone', 'コーンを置く')}</div>
            <h4>アクション</h4>
            <div class="bo-acts">${ACTIONS.map(([k, l]) => toolBtn('act', k, l)).join('')}</div>
            <h4>線の色 <span class="bo-sub" id="boColName"></span></h4>
            <div class="bo-cols">${LINE.map(([k, l, c]) => `<button class="bo-c" data-bo="color:${k}" title="${l}" aria-label="${l}" aria-pressed="false"><i style="background:${c}"></i></button>`).join('')}</div>
            <h4>表示</h4>
            <label class="bo-ck"><input type="checkbox" id="boLines"> 動きの線</label>
            <label class="bo-ck"><input type="checkbox" id="boOrder"> 順番の番号</label>
          </aside>
          <button class="bo-tab" data-bo="side" id="boTab" title="ツールを隠す・出す" aria-label="ツールを隠す・出す" aria-expanded="true"></button>
          <div class="bo-main">
            <div class="bo-ctx" id="boCtx"></div>
            <div class="bo-court" id="boCourt"><canvas id="boCv" aria-label="コート図"></canvas></div>
            <div class="bo-memowrap">
              <label class="bo-memolbl" for="boMemo" id="boMemoLbl">フレーム1の解説メモ</label>
              <textarea class="inp bo-memo" id="boMemo" rows="1" placeholder="このフレームの解説メモ（Enter で改行できます）" aria-label="このフレームの解説メモ" autocomplete="off"></textarea>
            </div>
          </div>
        </div>
        <div class="bo-foot">
          <button class="btn sm" data-bo="add" title="動いた後の形で、次のフレームを足す">＋ フレームを追加</button>
          <button class="btn sm sec" data-bo="copyframe" title="今のフレームをそのまま複製して後ろに足す">複製</button>
          <div class="bo-pl">
            <button class="ib" data-bo="prev" id="boPrev" title="前のフレーム（←）" aria-label="前のフレーム">‹</button>
            <button class="btn sm bo-play" data-bo="play" id="boPlay" title="再生・停止（Space）" aria-pressed="false">▶ 再生</button>
            <button class="ib" data-bo="next" id="boNext" title="次のフレーム（→）" aria-label="次のフレーム">›</button>
          </div>
          <div class="bo-strip" id="boStrip"></div>
          <span class="bo-n" id="boN"></span>
          <button class="ib" data-bo="fmenu" title="このフレームの操作" aria-label="このフレームの操作">⋯</button>
        </div>
      </div>`;
    cv = $('#boCv');
    applySide();
    el.addEventListener('click', onClick);
    el.addEventListener('contextmenu', onContext);
    const q = $('#boQ');
    q.addEventListener('input', (e) => { if (!e.isComposing) { V.q = q.value; renderList(); } });
    q.addEventListener('compositionend', () => { V.q = q.value; renderList(); });
    $('#boFile').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importFile(f); });
    const blurOnReturn = (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) e.target.blur(); };
    const titleEl = $('#boTitle');
    titleEl.addEventListener('input', () => type('title', titleEl.value));
    titleEl.addEventListener('blur', flush);
    titleEl.addEventListener('keydown', blurOnReturn);
    const memoEl = $('#boMemo');
    memoEl.addEventListener('input', () => { type('notes', memoEl.value); fitMemo(); });
    memoEl.addEventListener('blur', flush);
    memoEl.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.isComposing) memoEl.blur(); });
    for (const [id, key] of [['#boLines', 'lines'], ['#boOrder', 'order']]) {
      $(id).addEventListener('change', (e) => { V[key] = e.target.checked; store(key, V[key] ? '1' : '0'); draw(); renderFoot(true); });
    }
    const ctx = $('#boCtx');
    ctx.addEventListener('input', (e) => { if (e.target.id === 'boText' && V.sel) { type(V.sel.id, e.target.value); draw(); } });
    ctx.addEventListener('focusout', (e) => { if (e.target.id === 'boText') flush(); });
    ctx.addEventListener('keydown', (e) => { if (e.target.id === 'boText') blurOnReturn(e); });
    ctx.addEventListener('change', (e) => { if (e.target.id === 'boCoachName' && V.sel) coachSet(V.sel.id, { label: e.target.value }); });
    ctx.addEventListener('keydown', (e) => { if (e.target.id === 'boCoachName') blurOnReturn(e); });
    ctx.addEventListener('change', (e) => { if (e.target.id === 'boType') { const t = e.target.value; editArrow((a, st) => changeType(st, a, t)); } });
    cv.addEventListener('pointerdown', onDown);
    // 線の種類の欄は、外を押したら閉じる
    document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#boPick')) hidePick(); }, true);
    cv.addEventListener('contextmenu', onMenu);
    cv.addEventListener('pointermove', onMove);
    cv.addEventListener('pointerup', onUp);
    cv.addEventListener('pointercancel', () => { V.drag = V.draft = null; draw(); });
    new ResizeObserver(() => draw()).observe($('#boCourt'));
  }

  function fitMemo() {
    const m = $('#boMemo'); if (!m) return;
    m.style.height = 'auto';
    m.style.height = Math.min(96, Math.max(36, m.scrollHeight)) + 'px';
  }
  function applySide() {
    const off = stored('sideOff') === '1';
    $('#boSide').classList.toggle('hidden', off);
    const t = $('#boTab');
    t.textContent = off ? '▶' : '◀';
    t.setAttribute('aria-expanded', off ? 'false' : 'true');
  }

  // ------------------------------------------------------------------ 一覧
  const sortVal = (r) => ({ at: r.updatedAt || 0, author: authorOf(r), tags: (r.tags || []).join(' '), title: titleOf(r) }[V.sort] ?? (r[V.sort] || ''));
  function compare(a, b) {
    const x = sortVal(a), y = sortVal(b), tie = a.id < b.id ? -1 : 1;
    if (typeof x === 'number') return (V.desc ? y - x : x - y) || tie;
    if (!x || !y) return (x ? -1 : y ? 1 : 0) || tie; // 空の欄は、どちら向きでも下
    const d = x.localeCompare(y, 'ja', { numeric: true });
    return (V.desc ? -d : d) || tie;
  }
  function allTags() {
    const counts = new Map();
    for (const r of S.db.plays) for (const t of r.tags || []) if (t) counts.set(t, (counts.get(t) || 0) + 1);
    return [...counts.entries()].sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0], 'ja', { numeric: true }));
  }
  function listed() {
    const norm = window.KFRGameSearch.norm;
    const words = V.q.split(/[\s　]+/).map(norm).filter(Boolean);
    const hay = (r) => norm([r.title, r.series, r.team, r.season, authorOf(r), ...(r.tags || []), ...C.frameIds(r).map((fid) => (r['f_' + fid] || {}).notes)].filter(Boolean).join('\n'));
    return S.db.plays.filter((r) => {
      if (V.tag && !(r.tags || []).includes(V.tag)) return false;
      const h = words.length ? hay(r) : '';
      return words.every((w) => h.includes(w));
    }).sort(compare);
  }
  function rowMeta(r) {
    const b = C.toBoard(r);
    const dur = C.playDuration(b.data, HOLD);
    const notes = C.frameNoteCount(r);
    const parts = [`${dur.frames}フレーム`, dur.animated ? `約${dur.seconds.toFixed(1)}秒` : '静止図'];
    if (b.settings.region === 'full') parts.push('フル');
    const oob = C.oobLabel(b.settings); if (oob) parts.push(oob);
    if (notes) parts.push(`メモ${notes}`);
    return parts.join(' · ');
  }

  let seen = null; // 見えた行だけ図を描く
  function renderList() {
    const tags = allTags();
    if (V.tag && !tags.some(([t]) => t === V.tag)) V.tag = '';
    const rows = listed(), all = S.db.plays.length, list = $('#boList');
    const filtering = !!(V.q.trim() || V.tag);
    $('#boCount').textContent = all ? (filtering ? `${rows.length} / ${all}件` : `${all}件`) : '';
    const qEl = $('#boQ'); if (qEl) qEl.hidden = !all;
    const topNew = $('#boIndex .pagebar [data-bo="new"]'); if (topNew) topNew.hidden = !all;
    const topImp = $('#boIndex .pagebar [data-bo="import"]'); if (topImp) topImp.hidden = !all;
    const fEl = $('#boFilter');
    if (fEl) {
      fEl.hidden = !all || !tags.length;
      fEl.innerHTML = tags.length ? `<span class="bo-flbl">タグ</span><button type="button" class="bo-chip${!V.tag ? ' on' : ''}" data-bo="tag:" aria-pressed="${!V.tag}">すべて</button>${tags.map(([t, n]) => `<button type="button" class="bo-chip${V.tag === t ? ' on' : ''}" data-bo="tag:${esc(t)}" aria-pressed="${V.tag === t}">${esc(t)}<small>${n}</small></button>`).join('')}` : '';
    }
    if (seen) seen.disconnect();
    if (!all) {
      list.innerHTML = '<div class="empty big"><h3>プレーがまだありません</h3><p>白紙からコート図を描くか、Play Board 3D の書き出し（JSON）を読み込んでチームで共有できます。</p><div class="addrow" style="justify-content:center"><button class="btn" data-bo="new">＋ 新しいプレー</button><button class="btn sec" data-bo="import">Play Board から読み込む</button></div></div>';
      return;
    }
    const head = COLS.map(([k, l]) => `<button data-bo="sort:${k}" class="${V.sort === k ? 'on' : ''}">${l}${V.sort === k ? (V.desc ? ' ▼' : ' ▲') : ''}</button>`).join('');
    list.innerHTML = `<div class="bo-tbl">
      <div class="bo-tr bo-th"><span></span>${head}<span></span></div>
      ${rows.map((r) => `<div class="bo-tr" data-id="${esc(r.id)}">
        <span class="bo-pic"><canvas></canvas></span>
        <b>${esc(titleOf(r))}<small>${esc(rowMeta(r))}</small></b>
        <span>${esc(r.series || '')}</span>
        <span class="bo-tags">${(r.tags || []).map((t) => `<button type="button" class="bdg sub bo-tagbtn${V.tag === t ? ' on' : ''}" data-bo="tag:${esc(t)}" title="「${esc(t)}」で絞り込む" aria-pressed="${V.tag === t}">${esc(t)}</button>`).join('')}</span>
        <span>${esc(authorOf(r))}</span>
        <span class="muted">${esc(fmtWhen(r.updatedAt))}</span>
        <button class="ib" data-bo="item" title="操作" aria-label="操作">⋯</button>
      </div>`).join('') || `<div class="empty"><h3>条件に合うプレーがありません</h3><p>${V.tag && !V.q.trim() ? '別のタグを選ぶか、絞り込みを解除してください。' : '検索の言葉やタグを変えてください。'}</p><button class="btn sm sec" data-bo="clearq">${V.tag ? '絞り込みを解除' : '検索を消す'}</button></div>`}
    </div>`;
    seen = new IntersectionObserver((es) => {
      for (const e of es) {
        if (!e.isIntersecting) continue;
        seen.unobserve(e.target);
        const r = get('plays', e.target.dataset.id); if (!r) continue;
        const b = C.toBoard(r);
        D.renderToCanvas(C.sceneFromStep(b.data, 0), b.settings, b.settings.region === 'full' ? 110 : 160, {}, $('canvas', e.target));
      }
    }, { root: el, rootMargin: '300px' });
    $$('.bo-tr[data-id]', list).forEach((x) => seen.observe(x));
  }

  // ------------------------------------------------------------------ プレーを開く・作る
  function open(id, focusTitle = false) {
    flush(); stop();
    Object.assign(V, { id, fid: '', sel: null, draft: null, drag: null, tool: 'select' });
    render();
    if (focusTitle) $('#boTitle').focus();
  }
  function close() { flush(); stop(); V.id = ''; V.sel = V.draft = V.drag = null; render(); }
  function create() {
    flush();
    const oob = Object.fromEntries(stored('oob').split(',').filter(Boolean).map((k) => [k, true])); // 前に作ったプレーと同じ外の出し方（BOB を続けて描くとき）
    const [r] = put('plays', { title: '', ...C.newPlay({ region: stored('region') === 'full' ? 'full' : 'forecourt', oob }), updatedAt: Date.now() });
    if (r) open(r.id, true);
  }
  function copy(id) {
    flush();
    const r = get('plays', id); if (!r) return;
    const [n] = put('plays', { ...C.copyPlay(r), title: titleOf(r) + ' のコピー', updatedAt: Date.now() });
    if (!n) return;
    undoToast(`「${titleOf(r)}」を複製しました`);
    if (V.id) open(n.id);
  }
  function remove(id) {
    flush();
    const r = get('plays', id); if (!r) return;
    if (V.id === id) close();
    del('plays', [id]);
    undoToast(`「${titleOf(r)}」を消しました（⌘Z で元に戻せます）`);
  }
  async function settings(id) {
    flush();
    const r = get('plays', id); if (!r) return;
    const court = C.toBoard(r).settings;
    const f = (k, l, v, ph = '') => `<label class="fld"><span>${l}</span><input type="text" name="${k}" value="${esc(v || '')}" placeholder="${esc(ph)}"></label>`;
    const { act, vals } = await modal('プレーの設定', `
      ${f('title', '名前', r.title)}${f('series', 'シリーズ', r.series)}${f('tags', 'タグ（「、」か空白で区切る）', (r.tags || []).join('、'))}
      ${f('author', '作成者', r.author, userName(r.createdBy))}${f('team', 'チーム', r.team)}${f('season', 'シーズン', r.season)}
      <label class="fld"><span>コートの規格</span><select name="courtType" class="sel">${Object.entries(C.COURT_LABEL).map(([k, l]) => `<option value="${k}"${k === court.courtType ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`,
    [['cancel', 'キャンセル', 'sec'], ['ok', '保存', '']]);
    const now = get('plays', id);
    if (act !== 'ok' || !now) return;
    const out = {};
    for (const k of ['title', 'series', 'author', 'team', 'season']) { const v = String(vals[k] || '').trim(); if (v !== (r[k] || '')) out[k] = v; }
    const tags = [...new Set(String(vals.tags || '').split(/[、,，\s　]+/).filter(Boolean))];
    if (!eq(tags, r.tags || [])) out.tags = tags;
    if (vals.courtType && vals.courtType !== court.courtType) out.court = { ...now.court, courtType: vals.courtType };
    if (Object.keys(out).length) put('plays', { id, ...out, updatedAt: Date.now() });
  }
  async function itemMenu(anchor, id) {
    const v = await popMenu(anchor, [...(V.id ? [] : [{ label: '開く', value: 'open' }]), { label: 'プレーの設定…', value: 'set' }, ...(S.views.playbook && S.views.playbook.canAdd() ? [{ label: 'プレーブックへ', value: 'book' }] : []), { label: '複製', value: 'copy' }, { sep: true }, { label: '削除', value: 'del' }]);
    if (v === 'open') open(id); else if (v === 'set') settings(id); else if (v === 'book') { flush(); S.views.playbook.addFrom([{ k: 'play', id }]); } else if (v === 'copy') copy(id); else if (v === 'del') remove(id);
  }

  /** Play Board 3D の「JSON書出」を読み込む。前に読み込んだプレーは飛ばす */
  async function importFile(file) {
    let items;
    try { items = C.parseBoardFile(await file.text()); } catch (e) { return toast(`読み込めませんでした。${e.message}`, 'err', 7000); }
    const have = new Set(S.db.plays.map((r) => r.src).filter(Boolean));
    const add = items.filter((r) => !have.has(r.src) && have.add(r.src));
    const skip = items.length - add.length;
    if (!add.length) return toast(items.length ? 'すべて読み込み済みです' : 'プレーが入っていないファイルです');
    if (!await confirmBox('Play Board から読み込む', `${add.length}件を読み込みます。${skip ? `読み込み済みの${skip}件は飛ばします。` : ''}コーチ・管理者の全員に見えるようになります。`, '読み込む', '')) return;
    const now = Date.now();
    const made = put('plays', add.map((r) => ({ ...r, updatedAt: now })));
    if (made.length) undoToast(`${made.length}件を読み込みました`);
  }

  // ------------------------------------------------------------------ フレーム
  function goFrame(i) {
    flush(); stop();
    V.fid = board.ids[clamp(i, 0, board.ids.length - 1)]; V.sel = null;
    renderEditor();
  }
  function insertFrame(step, at) {
    const id = C.newFrameId(), order = board.ids.slice();
    order.splice(at, 0, id);
    const first = C.frameIds(rec()).length ? {} : { [C.frameKey(board.ids[0])]: C.pack(board.data.steps[0]) }; // 中身が空だったプレー
    V.fid = id; V.sel = null;
    save({ ...first, order, [C.frameKey(id)]: C.pack(step) });
  }
  async function frameAct(a) {
    flush(); stop();
    const i = idx(), s = board.data.steps[i], n = board.ids.length, name = `フレーム${n + 1}`;
    if (a === 'add') return insertFrame(C.advanceStep(s, name), i + 1);
    if (a === 'copy') return insertFrame(C.duplicateStep(s, name), i + 1);
    if (a === 'mirror') return saveStep(C.mirrorStep(s));
    if (a === 'left' || a === 'right') {
      const j = i + (a === 'left' ? -1 : 1), order = board.ids.slice();
      if (j < 0 || j >= n) return;
      [order[i], order[j]] = [order[j], order[i]];
      return save({ order });
    }
    if (a !== 'del' || n < 2) return;
    const playId = V.id, gone = V.fid;
    if (C.stepHasContent(s)) {
      const ok = await confirmBox(`フレーム${i + 1}を削除しますか？`, `このフレームの図や解説メモも消えます。消したあとでも「元に戻す（${comboLabel('Meta+z')}）」で戻せます。`, '削除する');
      if (!ok || V.id !== playId || !board || !board.ids.includes(gone)) return;
    }
    const curIdx = board.ids.indexOf(gone);
    if (board.ids.length < 2 || curIdx < 0) return;
    V.fid = board.ids[curIdx + 1] || board.ids[curIdx - 1]; V.sel = null;
    save({ order: board.ids.filter((x) => x !== gone), [C.frameKey(gone)]: null });
    undoToast(`フレーム${curIdx + 1}を消しました（${comboLabel('Meta+z')} で元に戻せます）`);
  }
  async function frameMenu(anchor) {
    const i = idx(), n = board.ids.length;
    const v = await popMenu(anchor, [
      { label: '複製', value: 'copy' }, { label: '左右を反転', value: 'mirror' },
      ...(i ? [{ label: '前へ移す', value: 'left' }] : []), ...(i < n - 1 ? [{ label: '後ろへ移す', value: 'right' }] : []),
      ...(n > 1 ? [{ sep: true }, { label: '削除', value: 'del' }] : []),
    ]);
    if (v && board) frameAct(v);
  }

  // ------------------------------------------------------------------ 再生
  function start() {
    hidePick();
    flush(); V.sel = V.draft = V.drag = null;
    const d = board.data, last = d.steps[d.steps.length - 1];
    // 最後のフレームに線があれば、その動きも見せる（次のフレームを足していなくても動く）
    const data = last.arrows.length ? { ...d, steps: [...d.steps, C.advanceStep(last, '')] } : d;
    if (data.steps.length < 2) return toast('線を引くか、フレームを足すと再生できます');
    const i = idx();
    V.play = { data, p: i >= data.steps.length - 1 ? 0 : i, hold: 0, last: performance.now(), raf: requestAnimationFrame(tick) };
    renderCtx(); renderPlay();
  }
  function tick(now) {
    const P = V.play; if (!P) return;
    const end = P.data.steps.length - 1, dt = clamp((now - P.last) / 1000, 0, 0.1);
    P.last = now;
    if (P.hold > 0) {
      P.hold -= dt;
      if (P.hold <= 0 && P.p >= end) return stop();
    } else {
      const i = Math.floor(P.p), np = P.p + dt / C.transitionSeconds(P.data.steps[i]);
      if (np >= i + 1) { P.p = i + 1; P.hold = P.p >= end ? HOLD * 2 : HOLD; } else P.p = np;
    }
    draw(); renderPlay();
    P.raf = requestAnimationFrame(tick);
  }
  /** 止める。そのとき見えていたフレームを開く */
  function stop() {
    const P = V.play; if (!P) return;
    cancelAnimationFrame(P.raf); V.play = null;
    V.fid = board.ids[Math.min(board.ids.length - 1, Math.floor(P.p))];
    if (V.id && S.tab === 'playboard' && rec()) renderEditor();
  }
  function renderPlay() {
    const b = $('#boPlay'), on = !!V.play, t = on ? '■ 停止' : '▶ 再生';
    if (b.textContent !== t) b.textContent = t;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    const n = board.ids.length, i = on ? Math.min(n - 1, Math.floor(V.play.p)) : idx();
    const dur = C.playDuration(board.data, HOLD);
    $('#boN').textContent = `${i + 1} / ${n}${dur.animated ? ` · 約${dur.seconds.toFixed(1)}秒` : '（静止図）'}`;
    const prevBtn = $('#boPrev'), nextBtn = $('#boNext');
    if (prevBtn) prevBtn.disabled = !on && i <= 0;
    if (nextBtn) nextBtn.disabled = !on && i >= n - 1;
    $$('#boStrip .bo-f').forEach((x, k) => x.classList.toggle('on', k === i));
  }

  // ------------------------------------------------------------------ 描く
  /** コートの外に並べる選手。攻撃・守備の5人ずつは、一度も使っていなくても出す */
  function parked(step) {
    const toks = board.data.tokens, seats = [];
    for (const kind of ['O', 'X']) for (let n = 1; n <= 5; n++) seats.push(toks.find((t) => t.kind === kind && t.num === n) || { id: kind + n, kind, num: n });
    for (const t of toks) if (!seats.includes(t)) seats.push(t);
    const y = C.viewBounds(board.settings).y1 + 0.82, gap = Math.min(1.45, 14.4 / seats.length);
    return seats.map((tok, i) => ({ tok, pos: { x: C.COURT_W / 2 + (i - (seats.length - 1) / 2) * gap, y } })).filter((s) => !step.positions[s.tok.id]);
  }

  function draw() {
    if (!cv || !V.id || !board || S.tab !== 'playboard') return;
    const box = $('#boCourt'), W = box.clientWidth, H = box.clientHeight;
    if (W < 20 || H < 20) return;
    const dpr = window.devicePixelRatio || 1, pw = Math.round(W * dpr), ph = Math.round(H * dpr);
    if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; cv.style.width = W + 'px'; cv.style.height = H + 'px'; }
    const st = board.settings, b = C.viewBounds(st), g = cv.getContext('2d');
    tf = D.fitTransform(W, H, { ...b, y1: b.y1 + STRIP });
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, pw, ph);
    g.setTransform(tf.scale * dpr, 0, 0, tf.scale * dpr, tf.ox * dpr, tf.oy * dpr);

    const P = V.play, d = V.drag, sel = P ? null : V.sel;
    const step = P ? P.data.steps[Math.floor(P.p)] : cur();
    const scene = P ? C.sceneAt(P.data, P.p) : C.sceneFromStep({ ...board.data, steps: [step] }, 0);
    if (V.typed && scene.texts.some((t) => t.id === V.typed.key)) scene.texts = scene.texts.map((t) => (t.id === V.typed.key ? { ...t, text: V.typed.value } : t));
    D.renderScene(g, scene, st, {
      hideArrows: !V.lines, showOrder: V.order, arrowAlpha: P && P.p % 1 ? 0.35 : 1,
      highlightArrow: sel && sel.kind === 'arrow' ? sel.id : '', highlightToken: sel && sel.kind === 'token' ? sel.id : '', highlightCone: sel && sel.kind === 'cone' ? sel.i : -1,
    });

    // 点線の外（コートに居ない選手）
    g.fillStyle = D.THEME.outside; g.fillRect(b.x0, b.y1 - 0.02, b.x1 - b.x0, STRIP + 0.02);
    g.save();
    g.strokeStyle = D.THEME.line; g.globalAlpha = 0.55; g.lineWidth = 0.04; g.setLineDash([0.2, 0.16]);
    g.beginPath(); g.moveTo(b.x0 + 0.2, b.y1 + 0.08); g.lineTo(b.x1 - 0.2, b.y1 + 0.08); g.stroke();
    g.restore();
    const held = d && d.t === 'token' ? d.tok.id : '';
    for (const s of parked(step)) if (s.tok.id !== held) D.drawToken(g, { ...s, alpha: 0.7 });
    if (held && !step.positions[held]) D.drawToken(g, { tok: d.tok, pos: d.at });
    if (P) return;
    drawSelection(g, step);
    if (d && d.t === 'line') {
      g.save();
      g.strokeStyle = D.COLORS.select; g.lineWidth = 0.08; g.lineCap = g.lineJoin = 'round'; g.setLineDash([0.18, 0.14]);
      g.beginPath(); d.pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.stroke();
      g.restore();
    }
    if (d && d.t === 'zone-new' && d.moved) D.drawZone(g, { ...zoneOf(d.from, d.at), shape: V.shape, color: V.zcolor });
  }

  const zoneOf = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });
  /** 四隅。i 番目の向かいは 3 - i 番目 */
  const cornersOf = (z) => [-1, 1].flatMap((sx) => [-1, 1].map((sy) => ({ x: z.x + (sx * z.w) / 2, y: z.y + (sy * z.h) / 2 })));
  const geomOf = (step, id) => C.arrowGeoms(step.arrows, step.positions).find((g) => g.arrow.id === id);
  const markOf = (step, s) => (s.kind === 'text' ? step.texts || [] : s.kind === 'zone' ? step.zones || [] : []).find((x) => x.id === s.id);

  /** 選んだ線の、つまむ所。シュートはゴールへ決まっているので無し */
  function handlesOf(g) {
    const a = g.arrow;
    if (a.type === 'shot') return [];
    const out = [{ h: 'to', pos: a.to, color: D.COLORS.select }, { h: 'bend', pos: a.bend || C.pointAt(g.poly, g.poly.length / 2), color: '#d39b00' }];
    if (a.ctrl2) out.push({ h: 'ctrl2', pos: a.ctrl2, color: '#d39b00' });
    if (a.type === 'screen') out.push({ h: 'angle', pos: C.add(a.to, C.mul(C.perp(D.screenDir(g)), 0.72)), color: '#e67e22' });
    return out;
  }
  function dot(g, p, color, r) {
    g.save();
    g.fillStyle = color; g.strokeStyle = '#fff'; g.lineWidth = 0.05;
    g.beginPath(); g.arc(p.x, p.y, r, 0, Math.PI * 2); g.fill(); g.stroke();
    g.restore();
  }
  function drawSelection(g, step) {
    const s = V.sel; if (!s || s.kind === 'token') return;
    if (s.kind === 'arrow') {
      const gm = V.lines && geomOf(step, s.id);
      if (gm) for (const h of handlesOf(gm)) dot(g, h.pos, h.color, 0.17);
      return;
    }
    const m = markOf(step, s); if (!m) return;
    const { w, h } = s.kind === 'text' ? D.textBox(V.typed && V.typed.key === m.id ? { ...m, text: V.typed.value } : m) : m;
    g.save();
    g.strokeStyle = D.COLORS.select; g.lineWidth = 0.05; g.setLineDash([0.16, 0.1]);
    g.strokeRect(m.x - w / 2, m.y - h / 2, w, h);
    g.restore();
    if (s.kind === 'zone') for (const c of cornersOf(m)) dot(g, c, D.COLORS.select, 0.15);
  }

  // ------------------------------------------------------------------ 触った所に何があるか
  function world(e) {
    const r = cv.getBoundingClientRect();
    return { x: (e.clientX - r.left - tf.ox) / tf.scale, y: (e.clientY - r.top - tf.oy) / tf.scale };
  }
  function inCourt(p) {
    const b = C.viewBounds(board.settings);
    return { x: clamp(p.x, b.x0 + 0.2, b.x1 - 0.2), y: clamp(p.y, b.y0 + 0.2, b.y1 - 0.2) };
  }
  /** 指でも触れるよう、図が小さいときは当たりを広げる（m と px の大きい方） */
  const reach = (m, px) => Math.max(m, px / tf.scale);
  function hitToken(step, p) {
    let best = null, bd = reach(C.TOKEN_HIT_R, 18);
    const on = board.data.tokens.filter((t) => step.positions[t.id]).map((tok) => ({ tok, pos: step.positions[tok.id], off: false }));
    for (const s of [...on, ...parked(step).map((x) => ({ ...x, off: true }))]) {
      const d = C.dist(s.pos, p);
      if (d <= bd) { bd = d; best = { ...s, d }; }
    }
    return best;
  }
  function hitArrow(step, p) {
    if (!V.lines) return null;
    let best = null, bd = reach(0.28, 12);
    for (const g of C.arrowGeoms(step.arrows, step.positions)) { const d = C.distToPoly(g.poly, p); if (d <= bd) { bd = d; best = g.arrow; } }
    return best;
  }
  const hitText = (step, p) => (step.texts || []).slice().reverse().find((t) => { const b = D.textBox(t); return Math.abs(p.x - t.x) <= b.w / 2 + 0.1 && Math.abs(p.y - t.y) <= b.h / 2 + 0.05; });
  const hitZone = (step, p) => (step.zones || []).slice().reverse().find((z) => {
    const x = (p.x - z.x) / (z.w / 2 || 1), y = (p.y - z.y) / (z.h / 2 || 1);
    return z.shape === 'ellipse' ? x * x + y * y <= 1 : Math.abs(x) <= 1 && Math.abs(y) <= 1;
  });

  /** 押した所のもの。選手の真ん中 → 線 → 選手のふち → コーン → 文字 → エリア の順 */
  function hit(step, p) {
    const t = hitToken(step, p);
    if (t && t.d <= C.TOKEN_R) return { kind: 'token', ...t };
    const a = hitArrow(step, p); if (a) return { kind: 'arrow', id: a.id };
    if (t) return { kind: 'token', ...t };
    const c = (step.cones || []).findIndex((x) => C.dist(x, p) < reach(0.35, 16)); if (c >= 0) return { kind: 'cone', i: c };
    const x = hitText(step, p); if (x) return { kind: 'text', id: x.id, m: x };
    const z = hitZone(step, p); if (z) return { kind: 'zone', id: z.id, m: z };
    return null;
  }

  // ------------------------------------------------------------------ 触る
  function onDown(e) {
    if (e.button || V.drag || !tf) return;
    e.preventDefault();
    const act = document.activeElement;
    if (act && act !== document.body) act.blur(); // 書きかけの文字を先に保存する
    if (V.play) return stop();
    flush();
    hidePick();
    const p = world(e), step = board.data.steps[idx()];
    if (e.pointerType === 'touch') { // 指: 線を長押しすると種類のメニュー（パソコンの右クリックと同じ）
      const a = hitArrow(step, p);
      clearTimeout(V.press);
      if (a) V.press = setTimeout(() => { if (V.drag && V.drag.moved) return; V.drag = V.draft = null; pickFor(a.id, e.clientX, e.clientY); }, 550);
    }
    const begin = (d) => { V.drag = { x0: e.clientX, y0: e.clientY, p0: p, base: step, moved: false, ...d }; try { cv.setPointerCapture(e.pointerId); } catch (_) {} };
    if (V.tool === 'draw') return downDraw(step, p, begin);
    if (V.tool === 'zone') return begin({ t: 'zone-new', from: inCourt(p), at: inCourt(p) });
    if (V.tool !== 'select') return begin({ t: V.tool });

    const near = (list) => list.map((h) => ({ ...h, d: C.dist(h.pos, p) })).filter((h) => h.d < reach(0.32, 18)).sort((a, b) => a.d - b.d)[0];
    if (V.sel && V.sel.kind === 'arrow' && V.lines) {
      const g = geomOf(step, V.sel.id), h = g && near(handlesOf(g));
      if (h) return begin({ t: 'handle', h: h.h, id: V.sel.id });
    }
    if (V.sel && V.sel.kind === 'zone') {
      const z = markOf(step, V.sel), cs = z ? cornersOf(z) : [], c = near(cs.map((pos, i) => ({ pos, i })));
      if (c) return begin({ t: 'zone-size', id: z.id, anchor: cs[3 - c.i] });
    }
    const h = hit(step, p);
    if (!h) select(null);
    else if (h.kind === 'cone') select({ kind: 'cone', i: h.i });
    else if (h.kind === 'token') select(h.off ? null : { kind: 'token', id: h.tok.id });
    else select({ kind: h.kind, id: h.id });
    if (!h || h.kind === 'arrow') return begin({ t: 'none' });
    if (h.kind === 'cone') return begin({ t: 'cone', i: h.i });
    if (h.kind === 'token') return begin({ t: 'token', tok: h.tok, was: h.off ? null : h.pos, at: h.pos, grab: C.sub(h.pos, p) });
    begin({ t: 'mark', kind: h.kind, id: h.id, grab: C.sub(h.m, p) });
  }

  /** 線は、選手か、その選手の動いた先から描き始める（近い方） */
  function downDraw(step, p, begin) {
    const t = hitToken(step, p);
    if (t && t.off) return toast('先に「選択・移動」で、選手をコートに置いてください');
    let from = t && { id: t.tok.id, d: t.d, after: false };
    if (V.lines) for (const id of Object.keys(step.positions)) {
      const m = C.moveEnd(step, id), d = m ? C.dist(m, p) : Infinity;
      if (d < reach(0.45, 18) && (!from || d < from.d)) from = { id, d, after: true };
    }
    if (!from) return;
    const moves = V.act === 'auto' ? !C.holdsAtEnd(step, from.id) : C.movesPlayer({ type: V.act });
    const at = (moves || from.after ? C.moveEnd(step, from.id) : null) || step.positions[from.id];
    begin({ t: 'line', id: from.id, after: from.after && (V.act === 'auto' || !moves), pts: [at] });
  }

  function onMove(e) {
    const d = V.drag;
    if (!d) return cursor(e);
    if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 4) return; // 押しただけで動かないように
    d.moved = true;
    clearTimeout(V.press);
    const p = world(e), q = inCourt(p);
    if (d.t === 'line') { if (C.dist(d.pts[d.pts.length - 1], q) > 0.06) d.pts.push(q); return draw(); }
    if (d.t === 'zone-new') { d.at = q; return draw(); }
    if (!['token', 'cone', 'mark', 'zone-size', 'handle'].includes(d.t)) return;
    const s = C.clone(d.base); // 毎回はじめの形から作り直す（コートの外へ出してから戻しても、線は元のまま）
    if (d.t === 'token') {
      d.at = C.add(p, d.grab);
      if (p.y > C.viewBounds(board.settings).y1 + 0.1) C.takeOff(s, d.tok.id);
      else {
        const to = inCourt(d.at);
        if (d.was) C.follow(s, d.tok.id, d.was, to);
        s.positions[d.tok.id] = to;
      }
    } else if (d.t === 'cone') s.cones[d.i] = q;
    else if (d.t === 'mark') Object.assign(markOf(s, d), inCourt(C.add(p, d.grab)));
    else if (d.t === 'zone-size') {
      const z = zoneOf(d.anchor, q);
      Object.assign(markOf(s, { kind: 'zone', id: d.id }), { ...z, w: Math.max(MIN_ZONE, z.w), h: Math.max(MIN_ZONE, z.h) });
    } else {
      const a = s.arrows.find((x) => x.id === d.id);
      if (d.h === 'angle') a.angle = C.vecToAngle({ x: q.y - a.to.y, y: a.to.x - q.x });
      else if (d.h === 'to') { if (C.movesPlayer(a)) C.follow(s, a.tokenId, a.to, q); a.to = q; } else a[d.h] = q;
    }
    V.draft = s; draw();
  }

  function onUp(e) {
    clearTimeout(V.press);
    const d = V.drag, s = V.draft; if (!d) return;
    V.drag = V.draft = null;
    const p = inCourt(world(e));
    if (d.t === 'erase') return erase(d.p0);
    if (d.t === 'ball') {
      const t = hitToken(d.base, d.p0);
      if (t && !t.off) edit((x) => { C.toggleBall(x, board.data.tokens, t.tok.id); });
      return;
    }
    if (d.t === 'text') {
      addMark('text', 'texts', { ...p, text: '文字', size: 'm' });
      const i = $('#boText'); if (i) { i.focus(); i.select(); }
      return;
    }
    if (d.t === 'zone-new') {
      const z = zoneOf(d.from, p);
      const ok = z.w >= MIN_ZONE && z.h >= MIN_ZONE; // 押しただけなら、決まった大きさで置く
      return addMark('zone', 'zones', { shape: V.shape, ...(ok ? z : { ...p, w: 3, h: 3 }), color: V.zcolor });
    }
    if (d.t === 'line') {
      const fit = V.act === 'shot' ? {} : d.moved ? C.fitFreehand(d.pts) : null;
      if (!fit) return draw();
      let made = null;
      edit((x) => {
        const type = V.act === 'auto' ? C.autoType(x, d.id, fit.to) : V.act;
        made = C.addLine(x, d.id, type, fit, { color: V.color, afterMove: d.after && !C.movesPlayer({ type }) });
        return made ? undefined : false;
      });
      if (made) showPick(made.id, e.clientX, e.clientY, true); // 種類が違えば、ここで選び直す（選ばずに次を描けばそのまま）
      return;
    }
    if (!s) return draw();
    if (d.t === 'handle' && d.h === 'to') C.snapReceiver(s, s.arrows.find((x) => x.id === d.id));
    if (d.t !== 'token') { saveStep(s); return draw(); }
    const on = !!s.positions[d.tok.id];
    saveStep(s, on && !board.data.tokens.some((t) => t.id === d.tok.id) ? { tokens: [...board.data.tokens, d.tok] } : {});
    select(on ? { kind: 'token', id: d.tok.id } : null);
    draw();
  }

  // ------------------------------------------------------------------ コートの外（BOB・SOB）
  /**
   * エンドライン・左右のサイドラインの外を、1つずつ出し入れする（court.oob）。
   * 消すとき、外に置いてあるものがあれば、確かめてからコートの内側の端へ寄せる（見えなくならないように）
   */
  async function toggleOob(side) {
    flush(); stop(); hidePick();
    const r = rec(); if (!r) return;
    const next = { ...board.settings.oob, [side]: !board.settings.oob[side] };
    const fields = { court: { ...r.court, oob: next } };
    if (!next[side]) {
      const b = C.viewBounds({ ...board.settings, oob: next });
      const ids = C.frameIds(r);
      const bad = ids.filter((fid, i) => C.outsideOf(board.data.steps[i], b));
      if (bad.length) {
        const name = C.OOB_SIDES.find(([k]) => k === side)[1];
        if (!(await confirmBox(`${name} の外を消しますか？`, `コートの外に置いてある選手・コーン・線などが${bad.length}つのフレームにあります。消すと、コートの内側の端へ寄せます（元に戻す（⌘Z）で戻せます）。`, '消して寄せる', ''))) return;
        ids.forEach((fid, i) => { if (bad.includes(fid)) fields[C.frameKey(fid)] = C.pack(C.pullInside(C.clone(board.data.steps[i]), b)); });
      }
    }
    store('oob', Object.keys(next).filter((k) => next[k]).join(','));
    save(fields);
  }

  // ------------------------------------------------------------------ コーチとコーン（2026-12-30 川野辺の指定）
  /** コーチを空いている所に置いて選び、名前の欄にカーソルを置く */
  function addcoach() {
    flush(); stop(); setTool('select');
    const data = C.clone(board.data), t = C.addCoach(data), s = C.clone(board.data.steps[idx()]);
    s.positions[t.id] = C.freeSpot(s, board.settings);
    saveStep(s, { tokens: data.tokens });
    select({ kind: 'token', id: t.id });
    const n = $('#boCoachName'); if (n) n.focus();
  }
  /** コーンを空いている所に置いて選ぶ（このフレームから。次に足すフレームにも残る） */
  function addcone() {
    flush(); stop(); setTool('select');
    const s = C.clone(board.data.steps[idx()]);
    s.cones = [...(s.cones || []), C.freeSpot(s, board.settings)];
    saveStep(s);
    select({ kind: 'cone', i: s.cones.length - 1 });
  }
  /** コーチの名前・持ち物（プレー全体で同じ。どのフレームでも） */
  function coachSet(id, patch) {
    const tokens = C.setCoach(board.data.tokens, id, patch);
    if (!eq(tokens, board.data.tokens)) save({ tokens });
  }
  /** コーチをこのプレーから消す（どのフレームからも） */
  async function rmcoach() {
    const id = V.sel.id, t = board.data.tokens.find((x) => x.id === id);
    if (!(await confirmBox('コーチをこのプレーから消しますか？', `${t ? C.tokenLabel(t) + (t.label ? `（${t.label}）` : '') : 'コーチ'}を、すべてのフレームから消します。元に戻す（⌘Z）で戻せます。`, '消す'))) return;
    flush(); stop();
    const data = C.clone(board.data);
    C.removeToken(data, id);
    const fields = { tokens: data.tokens };
    board.ids.forEach((fid, i) => { if (!eq(C.pack(data.steps[i]), C.pack(board.data.steps[i]))) fields[C.frameKey(fid)] = C.pack(data.steps[i]); });
    V.sel = null;
    save(fields);
  }

  /** 文字・エリアを置いて、そのまま選ぶ */
  function addMark(kind, field, m) {
    const id = C.uid(kind[0]);
    edit((x) => { (x[field] = x[field] || []).push({ id, ...m }); });
    setTool('select'); select({ kind, id });
  }
  function erase(p) {
    const h = hit(board.data.steps[idx()], p);
    if (!h || h.off) return;
    if (h.kind === 'cone') return edit((s) => { s.cones.splice(h.i, 1); });
    drop(h.kind === 'token' ? { kind: 'token', id: h.tok.id } : h);
  }
  /** 消す（選手はコートの外へ） */
  function drop(x) {
    V.sel = null;
    edit((s) => {
      if (x.kind === 'token') C.takeOff(s, x.id);
      else if (x.kind === 'cone') s.cones.splice(x.i, 1);
      else if (x.kind === 'arrow') s.arrows = s.arrows.filter((a) => a.id !== x.id);
      else if (x.kind === 'text') s.texts = s.texts.filter((t) => t.id !== x.id);
      else s.zones = s.zones.filter((z) => z.id !== x.id);
    });
  }

  function cursor(e) {
    if (e.pointerType === 'touch' || !tf || V.play) return;
    const p = world(e), s = cur();
    let c = 'default';
    if (V.tool === 'draw') c = hitToken(s, p) ? 'crosshair' : 'default';
    else if (V.tool === 'zone') c = 'crosshair';
    else if (V.tool === 'text') c = 'text';
    else { const h = hit(s, p); if (h) c = V.tool === 'select' && h.kind !== 'arrow' ? 'move' : 'pointer'; }
    if (cv.style.cursor !== c) cv.style.cursor = c;
  }

  // ------------------------------------------------------------------ ツールと、選んだものの操作
  function select(s) { if (!eq(s, V.sel)) { V.sel = s; renderCtx(); draw(); } }
  function setTool(t) { stop(); hidePick(); V.tool = t; if (t !== 'select') V.sel = null; renderCtx(); draw(); }

  function renderSide() {
    const on = (k, v) => $$(`#boSide [data-bo^="${k}:"]`).forEach((b) => { const x = b.dataset.bo === `${k}:${v}`; b.classList.toggle('on', x); b.setAttribute('aria-pressed', x); });
    const a = V.sel && V.sel.kind === 'arrow' ? cur().arrows.find((x) => x.id === V.sel.id) : null;
    const colKey = a ? a.color || '' : V.color;
    on('region', board.settings.region === 'full' ? 'full' : 'forecourt');
    $$('#boSide [data-bo^="oob:"]').forEach((b) => { const x = !!board.settings.oob[b.dataset.bo.slice(4)]; b.classList.toggle('on', x); b.setAttribute('aria-pressed', x); });
    on('tool', V.tool); on('act', V.tool === 'draw' ? V.act : '-'); on('color', colKey);
    const colEl = $('#boColName');
    if (colEl) {
      const cInfo = LINE.find(([k]) => k === colKey) || LINE[0];
      colEl.textContent = a ? `選択中：${cInfo[1]}` : cInfo[1];
    }
    $('#boLines').checked = V.lines; $('#boOrder').checked = V.order;
  }

  const seg = (key, items, now) => `<div class="seg sm">${items.map(([v, l]) => `<button data-bo="${key}:${v}" class="${String(v) === String(now) ? 'on' : ''}" aria-pressed="${String(v) === String(now)}">${l}</button>`).join('')}</div>`;
  const SHAPES = [['ellipse', '丸'], ['rect', '四角']];
  function ctxHtml() {
    const s = V.sel, step = cur();
    const del = (l = '削除') => `<button class="btn sm sec" data-bo="drop">${l}</button>`;
    if (V.play) return '<span class="muted small">再生中（コートを押すか Space で停止）</span>';
    if (!s) {
      if (V.tool === 'draw') {
        const actLabel = (ACTIONS.find(([k]) => k === V.act) || ACTIONS[0])[1];
        const colLabel = (LINE.find(([k]) => k === V.color) || LINE[0])[1];
        return `<span class="bdg sub bo-curpill">描く線：${esc(actLabel)}・${esc(colLabel)}</span><span class="muted small">${TOOLS.find(([k]) => k === V.tool)[2]}</span>`;
      }
      if (V.tool === 'zone') {
        return `${seg('shape', SHAPES, V.shape)}<div class="bo-cols">${ZONE.map(([k, l]) => `<button class="bo-c${V.zcolor === k ? ' on' : ''}" data-bo="nzcol:${k}" title="${l}" aria-label="エリアの色：${l}" aria-pressed="${V.zcolor === k}"><i style="background:${D.ZONE_COLORS[k]}"></i></button>`).join('')}</div><span class="muted small">なぞるか押すとエリアを置けます</span>`;
      }
      return `<span class="muted small">${TOOLS.find(([k]) => k === V.tool)[2]}</span>`;
    }
    if (s.kind === 'cone') return `<b>コーン</b>${del()}<span class="muted small">引っぱると動かせます。次のフレームにも残ります</span>`;
    if (s.kind === 'token') {
      const t = board.data.tokens.find((x) => x.id === s.id);
      const give = `<button class="btn sm sec" data-bo="give">${C.hasBall(step, t) ? 'ボールを外す' : 'ボールを持たせる'}</button>`;
      if (t && t.kind === 'C') { // コーチ: 名前と持ち物（2026-12-30 川野辺の指定）
        return `<b>${esc(C.tokenLabel(t))}</b><input class="inp bo-cname" id="boCoachName" type="text" value="${esc(t.label || '')}" maxlength="12" placeholder="名前" aria-label="コーチの名前" autocomplete="off">
          <span class="small muted">道具</span>${seg('gear', C.GEARS, t.gear === 'bag' || t.gear === 'stick' ? t.gear : 'none')}${give}${del('コートの外へ')}<button class="btn sm sec" data-bo="rmcoach">このプレーから消す</button>
          ${(step.held || []).includes(t.id) ? '<span class="muted small">2個目のボールです。パス・ドリブル・シュートの線で、このボールが動きます</span>' : ''}`;
      }
      return `<b>${esc(t ? C.tokenLabel(t) : '')}</b>${give}${del('コートの外へ')}`;
    }
    if (s.kind === 'arrow') {
      const a = step.arrows.find((x) => x.id === s.id); if (!a) return '';
      return `<select class="sel" id="boType" aria-label="線の種類">${ACTIONS.filter(([k]) => k !== 'auto').map(([k, l]) => `<option value="${k}"${k === a.type ? ' selected' : ''}>${l}</option>`).join('')}</select>
        <span class="small muted">順番</span>${seg('ord', [[0, 'なし'], [1, 1], [2, 2], [3, 3], [4, 4], [5, 5]], a.order || 0)}${del()}<span class="muted small">${a.type === 'shot' ? 'ゴールへ自動で向きます' : '丸い点を動かすと向き・曲げ方を変えられます'}</span>`;
    }
    const m = markOf(step, s); if (!m) return '';
    if (s.kind === 'text') return `<input class="inp" id="boText" type="text" value="${esc(m.text)}" aria-label="文字" autocomplete="off">${seg('size', [['s', '小'], ['m', '中'], ['l', '大']], m.size || 'm')}${del()}`;
    return `${seg('zshape', SHAPES, m.shape)}<div class="bo-cols">${ZONE.map(([k, l]) => `<button class="bo-c${m.color === k ? ' on' : ''}" data-bo="zcol:${k}" title="${l}" aria-label="${l}" aria-pressed="${m.color === k}"><i style="background:${D.ZONE_COLORS[k]}"></i></button>`).join('')}</div>${del()}`;
  }
  /** コートの上の帯。何も選んでいなければ使い方、選んでいればその操作 */
  let ctxWas = null;
  function renderCtx() {
    const i = $('#boText'), writing = i && i === document.activeElement && V.sel && i.dataset.id === V.sel.id;
    const cn = $('#boCoachName');
    if (cn && cn === document.activeElement && V.sel && V.sel.kind === 'token') return renderSide(); // 名前を書いている間は作り直さない
    const html = ctxHtml();
    if (!writing && html !== ctxWas) { // 書いている欄は作り直さない
      $('#boCtx').innerHTML = ctxWas = html;
      const n = $('#boText'); if (n) n.dataset.id = V.sel.id;
    }
    renderSide();
  }
  function editArrow(fn) { const id = V.sel.id; edit((s) => { const a = s.arrows.find((x) => x.id === id); return a ? fn(a, s) : false; }); }
  function editMark(fn) { const s = V.sel; edit((st) => { const m = markOf(st, s); return m ? fn(m) : false; }); }
  /** 種類を変える（合わない印は playcore.js retype が付け直す） */
  function changeType(step, a, type) { C.retype(step, a.id, type); }

  // ------------------------------------------------------------------ 線の種類のメニュー（描いた後・右クリック・長押し）
  /**
   * 線の近くに、種類のボタンを並べる。fresh（描いた直後）なら「取り消す」、そうでなければ「削除」。
   * 選ばずに次の操作をすれば閉じる（描いた直後なら、自動で決めた種類のまま）
   */
  function showPick(id, cx, cy, fresh) {
    hidePick();
    const a = cur().arrows.find((x) => x.id === id), box = $('#boCourt');
    if (!a || !box) return;
    const r = box.getBoundingClientRect();
    const m = document.createElement('div');
    m.className = 'bo-pick'; m.id = 'boPick'; m.dataset.id = id;
    m.setAttribute('role', 'group'); m.setAttribute('aria-label', '線の種類'); // ふつうのボタンにする（読み上げ・操作の道具がボタンとして押せるように）
    m.innerHTML = ACTIONS.filter(([k]) => k !== 'auto').map(([k, l]) => `<button type="button" class="btn sm${k === a.type ? '' : ' sec'}" data-pk="${k}" aria-pressed="${k === a.type}">${l.replace('（移動）', '')}</button>`).join('')
      + `<button class="btn sm sec" data-pk="${fresh ? 'undo' : 'del'}">${fresh ? '取り消す' : '削除'}</button>`;
    box.appendChild(m);
    const w = m.offsetWidth, h = m.offsetHeight;
    m.style.left = Math.max(4, Math.min(r.width - w - 4, cx - r.left + 12)) + 'px';
    m.style.top = Math.max(4, Math.min(r.height - h - 4, cy - r.top + 12)) + 'px';
    m.addEventListener('pointerdown', (e) => e.stopPropagation());
    m.addEventListener('click', (e) => {
      const b = e.target.closest('[data-pk]'); if (!b) return;
      const k = b.dataset.pk; hidePick();
      if (k === 'undo' || k === 'del') { V.sel = null; return edit((st) => { st.arrows = st.arrows.filter((x) => x.id !== id); }); }
      edit((st) => (C.retype(st, id, k) ? undefined : false));
    });
  }
  function hidePick() { const m = $('#boPick'); if (m) m.remove(); }
  /** 右クリック・長押し: その線を選んでメニュー */
  function pickFor(id, cx, cy) { select({ kind: 'arrow', id }); showPick(id, cx, cy, false); }
  function onMenu(e) {
    if (!tf || V.play || !board) return;
    const a = hitArrow(cur(), world(e));
    if (!a) return;
    e.preventDefault();
    if (V.drag) { V.drag = V.draft = null; draw(); }
    pickFor(a.id, e.clientX, e.clientY);
  }

  // ------------------------------------------------------------------ フレームの帯
  let shown = [];
  function renderFoot(all = false) {
    const box = $('#boStrip'), ids = board.ids;
    if (box.children.length !== ids.length || $$('.bo-f', box).some((x, i) => x.dataset.f !== ids[i])) {
      box.innerHTML = ids.map((id, i) => `<button class="bo-f" data-bo="frame" data-f="${esc(id)}" aria-label="フレーム${i + 1}"><canvas></canvas><i>${i + 1}</i><em class="bo-mnote" hidden aria-hidden="true"></em></button>`).join('');
      shown = [];
    }
    const court = JSON.stringify(board.settings);
    $$('.bo-f', box).forEach((x, i) => {
      const s = board.data.steps[i];
      const note = (s.notes || '').trim();
      const label = `フレーム${i + 1}${note ? '：' + note.replace(/\s+/g, ' ').slice(0, 40) : ''}`;
      if (x.title !== label) { x.title = label; x.setAttribute('aria-label', label); }
      const dot = $('.bo-mnote', x);
      if (dot) dot.hidden = !note;
      if (!all && shown[i] && shown[i].s === s && shown[i].court === court) return;
      shown[i] = { s, court };
      D.renderToCanvas(C.sceneFromStep(board.data, i), board.settings, board.settings.region === 'full' ? 100 : 160, { hideArrows: !V.lines }, $('canvas', x));
    });
    renderPlay();
    const on = $('.bo-f.on', box);
    if (on && (on.offsetLeft < box.scrollLeft || on.offsetLeft + on.offsetWidth > box.scrollLeft + box.clientWidth)) box.scrollLeft = on.offsetLeft - 20;
  }

  const setVal = (i, v) => { if (document.activeElement !== i && i.value !== v) i.value = v; }; // 書いている欄は、ほかの人の変更で書き換えない
  function renderEditor() {
    const r = rec(); if (!r) return;
    board = C.toBoard(r);
    if (!board.ids.includes(V.fid)) { V.fid = board.ids[0]; V.sel = V.draft = V.drag = null; }
    const step = cur(), s = V.sel;
    if (s && !(s.kind === 'token' ? step.positions[s.id] : s.kind === 'cone' ? step.cones[s.i] : s.kind === 'arrow' ? step.arrows.some((a) => a.id === s.id) : markOf(step, s))) V.sel = null;
    setVal($('#boTitle'), r.title || '');
    setVal($('#boMemo'), step.notes || '');
    const ml = $('#boMemoLbl');
    if (ml) ml.textContent = `フレーム${idx() + 1} / ${board.ids.length} の解説メモ`;
    fitMemo();
    const pk = $('#boPick'); if (pk && !step.arrows.some((a) => a.id === pk.dataset.id)) hidePick();
    renderCtx(); renderFoot(); draw();
  }

  function render() {
    if (!el || S.tab !== 'playboard') return;
    if (V.id && !rec()) { // ほかの人が消した
      if (V.play) cancelAnimationFrame(V.play.raf);
      V.id = ''; V.play = V.typed = V.draft = V.drag = V.sel = null;
    }
    $('#boIndex').classList.toggle('hidden', !!V.id);
    $('#boEd').classList.toggle('hidden', !V.id);
    $('#boSitePending').innerHTML = sitePendingHtml();
    $('#boSitePendingEdit').innerHTML = sitePendingHtml();
    if (V.id) renderEditor(); else renderList();
  }

  // ------------------------------------------------------------------ 操作
  const LIST_ACT = {
    new: create,
    clearq() { V.q = ''; V.tag = ''; const q = $('#boQ'); if (q) q.value = ''; renderList(); },
    tag(v) { V.tag = V.tag === v ? '' : v; renderList(); },
    import: () => $('#boFile').click(),
    item: (v, b) => itemMenu(b, b.closest('[data-id]').dataset.id),
    sort(v) { V.desc = V.sort === v ? !V.desc : v === 'at'; V.sort = v; store('sort', `${v}:${V.desc ? 'desc' : 'asc'}`); renderList(); },
  };
  const back = (undo) => { flush(); stop(); HISTORY.commit(); runHistory(undo); };
  const EDIT_ACT = {
    list: close,
    undo: () => back(true),
    redo: () => back(false),
    menu: (v, b) => itemMenu(b, V.id),
    side() { store('sideOff', stored('sideOff') === '1' ? '' : '1'); applySide(); draw(); },
    oob: toggleOob,
    region(v) { flush(); stop(); store('region', v); if (board.settings.region !== v) save({ court: { ...rec().court, region: v } }); },
    tool: setTool,
    act(v) { V.act = v; setTool('draw'); },
    color(v) {
      V.color = v;
      if (V.sel && V.sel.kind === 'arrow') editArrow((x) => { if (v) x.color = v; else delete x.color; });
      renderCtx();
    },
    shape(v) { V.shape = v; renderCtx(); },
    nzcol(v) { V.zcolor = v; renderCtx(); },
    give() {
      const id = V.sel.id, t = board.data.tokens.find((x) => x.id === id);
      if (t && t.kind === 'C' && t.gear === 'ball') return coachSet(id, { gear: 'none' }); // 前の形（読み込んだプレー）のボールは、どのフレームからも外す
      edit((s) => { C.toggleBall(s, board.data.tokens, id); });
    },
    addcoach,
    addcone,
    gear: (v) => coachSet(V.sel.id, { gear: v }),
    rmcoach,
    drop: () => drop(V.sel),
    ord: (v) => editArrow((x) => { if (+v) x.order = +v; else delete x.order; }),
    size: (v) => editMark((m) => { m.size = v; }),
    zshape: (v) => editMark((m) => { m.shape = v; }),
    zcol: (v) => editMark((m) => { m.color = v; }),
    add: () => frameAct('add'),
    copyframe: () => frameAct('copy'),
    prev: () => goFrame(idx() - 1),
    next: () => goFrame(idx() + 1),
    play: () => (V.play ? stop() : start()),
    frame: (v, b) => goFrame(board.ids.indexOf(b.dataset.f)),
    fmenu(v, b) { flush(); stop(); frameMenu(b); },
  };
  function onClick(e) {
    const b = e.target.closest('[data-bo]');
    if (!b) { const r = e.target.closest('.bo-tr[data-id]'); if (r) open(r.dataset.id); return; }
    const raw = b.dataset.bo, colon = raw.indexOf(':');
    const a = colon < 0 ? raw : raw.slice(0, colon), v = colon < 0 ? '' : raw.slice(colon + 1);
    const fn = LIST_ACT[a] || (V.id && EDIT_ACT[a]);
    if (fn) fn(v, b);
  }
  function onContext(e) {
    const f = e.target.closest('.bo-f'), r = e.target.closest('.bo-tr[data-id]');
    if (f) { e.preventDefault(); goFrame(board.ids.indexOf(f.dataset.f)); frameMenu(f); }
    if (r) { e.preventDefault(); itemMenu($('.ib', r), r.dataset.id); }
  }

  S.views.playboard = {
    show() { if (window.KFR_PHONE) return KFRPhone.showPlays(); if (!el) build(); render(); },
    hide() {
      if (!el) return;
      const n = document.activeElement; if (n && n.id === 'boCoachName') n.blur(); // 書いている途中のコーチの名前も残す
      flush(); hidePick(); V.draft = V.drag = null; stop();
    },
    /** 入力欄の外でのキー（src/app.js から） */
    onKey(e) {
      if (!V.id || !board || $('.pop')) return;
      const c = comboOf(e);
      if (c === ' ') { e.preventDefault(); if (!e.repeat) EDIT_ACT.play(); }
      else if (c === 'ArrowLeft' || c === 'ArrowRight') { e.preventDefault(); goFrame(idx() + (c === 'ArrowLeft' ? -1 : 1)); }
      else if ((c === 'Backspace' || c === 'Delete') && V.sel) { e.preventDefault(); drop(V.sel); }
      else if (c === 'Escape') { e.preventDefault(); if ($('#boPick')) hidePick(); else if (V.play) stop(); else if (V.sel) select(null); else if (V.tool !== 'select') setTool('select'); }
    },
  };
  onChange((w) => { if (!w || ['plays', 'members', 'siteItems', 'playerSite', 'pbBlocks', 'playbooks'].includes(w)) render(); });
  // アプリを閉じる・ページを離れるとき: 書きかけの文字を保存する
  for (const t of ['pagehide', 'beforeunload']) window.addEventListener(t, flush, true);
  const keep = window.KFR_KEEP; // Mac 版を閉じるとき（main.js）。プレーブックの分（src/playbook.js）の前に、こちらの書きかけを渡す
  window.KFR_KEEP = async () => { flush(); if (keep) await keep(); };
})();

/* kfr-build:2.34.0-web-20261231-013348 */

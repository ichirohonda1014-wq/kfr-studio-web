'use strict';
/*
 * 分析タブの「ボタンの配置」: 選ぶ・描く・編集する・別ウィンドウに出す。
 * 押したときの動き（クリップを作る・ラベルを付ける）は analyze.js のまま。ここは見た目と置き場所だけ。
 */
const KFRPads = (() => {
  const K = window.KFRPadCore;
  const PICK = 'kfr.padPick', GEO = 'kfr.padWin';
  const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch (_) { return {}; } };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };

  // ---------------------------------------------------------------- どの配置を使うか
  /** 配置は「コードリスト（フィルムスタディはチーム）＋ラベルセット」ごと */
  const baseOf = (g) => (gameMode(g) === 'study' ? 'study' : gameList(g));
  const keyOf = (g) => `${baseOf(g)}|${gameLabelSet(g)}`;
  const listFor = (g) => (S.db.panels || []).filter((p) => p.base === baseOf(g) && p.setId === gameLabelSet(g)).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  /** 今使っている配置（標準の並びなら null）。どれを使うかは端末ごとに覚える */
  const current = (g) => { if (!g) return null; const id = read(PICK)[keyOf(g)]; return (id && listFor(g).find((p) => p.id === id)) || null; };
  const pick = (g, id) => write(PICK, { ...read(PICK), [keyOf(g)]: id || '' });

  const codeRefs = (g) => (gameMode(g) === 'study' ? ['team:A', 'team:B'] : listCodes(gameList(g)).map((c) => c.id));
  function groupsOf(g) {
    const sid = gameLabelSet(g);
    const out = setGroups(sid).map((x) => ({ name: x.name, labels: S.db.labels.filter((l) => l.groupId === x.id).sort(byOrder).map((l) => l.id) }));
    const loose = sid === DEFAULT_LSET ? S.db.labels.filter((l) => !get('labelGroups', l.groupId)).sort(byOrder).map((l) => l.id) : [];
    if (loose.length) out.push({ name: 'その他', labels: loose });
    return out;
  }
  function hasOf(g) {
    const cs = new Set(codeRefs(g)), ls = new Set(groupsOf(g).flatMap((x) => x.labels));
    return (t, ref) => (t === 'code' ? cs.has(ref) : ls.has(ref));
  }
  const itemsOf = (g, p) => K.clean(p.items, hasOf(g));
  /** まだ置いていないボタン（後から足したコード・ラベルなど） */
  function missing(g, items) {
    const on = new Set(items.map((i) => i.t + ':' + i.ref));
    return {
      codes: codeRefs(g).filter((r) => !on.has('code:' + r)),
      groups: groupsOf(g).map((x) => ({ ...x, labels: x.labels.filter((r) => !on.has('label:' + r)) })).filter((x) => x.labels.length),
    };
  }
  const missingCount = (g, items) => { const m = missing(g, items); return m.codes.length + m.groups.reduce((n, x) => n + x.labels.length, 0); };
  /** ref のボタンで記録を始めるときに終わらせる記録。標準の並びでは、いつも同時に記録する */
  const stops = (g, ref, active) => { const p = current(g); return p ? K.stopsFor(itemsOf(g, p), ref, active) : []; };

  /** ボタンの名前・元の色・キー */
  function info(g, it) {
    if (it.t === 'text') return { name: it.name, color: '#6E7891', key: '' };
    if (it.t === 'label') { const l = label(it.ref) || {}; return { name: l.name || '', color: (get('labelGroups', l.groupId) || {}).color || '#6E7891', key: l.key || '' }; }
    if (it.ref.startsWith('team:')) { const s = it.ref.slice(5); return { name: studyTeams(g)[s], color: sideColor(g, s), key: s === 'A' ? '1' : '2' }; }
    const c = code(it.ref) || {};
    return { name: c.name || '', color: c.color || '#6E7891', key: c.key || '' };
  }

  // ---------------------------------------------------------------- 描く
  const boxStyle = (it, n) => `left:${it.x}px;top:${it.y}px;width:${it.w}px;height:${it.h}px;--c:${esc(it.color || n.color)};--fs:${it.fs || (it.t === 'text' ? 11 : 12)}px;${it.fg ? `color:${esc(it.fg)};` : it.fill ? `color:${textOn(it.color || n.color) || '#fff'};` : ''}`;
  const face = (n, tail = '') => `<span class="pn">${esc(n.name)}</span>${n.key || tail ? `<span class="pm">${n.key ? `<kbd>${esc(n.key.toUpperCase())}</kbd>` : ''}${tail}</span>` : ''}`;
  /** st: { rec: 記録中の ref の Set, on: 付いているラベルの Set, counts, can: ラベルを付けられるか } */
  function gridHTML(g, p, st) {
    const items = itemsOf(g, p);
    if (!items.length) return '<p class="muted small">この配置にはボタンがありません。「今の配置を編集」で置いてください。</p>';
    const n = missingCount(g, items);
    const one = (it) => {
      const i = info(g, it), fill = it.fill ? ' fill' : '', css = boxStyle(it, i);
      if (it.t === 'text') return `<div class="pb text${fill}" style="${css}"><span class="pn">${esc(i.name)}</span></div>`;
      if (it.t === 'label') {
        const K1 = esc(i.key.toUpperCase()), clash = i.key && playerKeyUse(i.key);
        return `<button class="pb label${fill}${st.on.has(it.ref) ? ' on' : ''}" data-label="${esc(it.ref)}" aria-pressed="${st.on.has(it.ref)}" style="${css}" title="${esc(i.name)}${clash ? `（キー ${K1} は映像の操作に使われているので、キーでは付けられません）` : ''}" ${st.can ? '' : 'disabled'}>${clash ? face({ ...i, key: '' }, `<kbd class="clash">${K1}!</kbd>`) : face(i)}</button>`;
      }
      const rec = st.rec.has(it.ref);
      const attr = it.ref.startsWith('team:') ? `data-team="${esc(it.ref.slice(5))}"` : `data-code="${esc(it.ref)}"`;
      return `<button class="pb pcode${fill}${rec ? ' rec' : ''}" ${attr} aria-pressed="${rec}" style="${css}" title="${esc(i.name)}${it.stop ? '（押すと、記録中のほかのボタンが終わります）' : ''}">${face(i, `<b>${rec ? '●' : st.counts[it.ref] || ''}</b>`)}</button>`;
    };
    const z = K.sizeOf(items);
    return `<div class="padfit"><div class="padsize"><div class="padgrid" data-w="${z.w}" data-h="${z.h}" style="width:${z.w}px;height:${z.h}px">${items.map(one).join('')}</div></div></div>${n ? `<p class="muted small padmiss">この配置に置いていないボタンが${n}個あります${isCoach() ? '（「今の配置を編集」で置けます）' : ''}。キーでは使えます。</p>` : ''}`;
  }
  /** 欄に入る大きさに縮める・広げる。右の欄は幅に合わせ（小さくなりすぎる分は横にスクロール）、別ウィンドウは全体が入るように */
  function fit(el) {
    const f = el.querySelector('.padfit'), p = f && f.querySelector('.padgrid'); if (!p) return;
    const w = +p.dataset.w || 1, h = +p.dataset.h || 1;
    const out = OUT.win && el.ownerDocument === OUT.win.document;
    const byW = (f.clientWidth || el.clientWidth) / w;
    const z = out ? clamp(Math.min(byW, (OUT.win.innerHeight - f.getBoundingClientRect().top - OUT.rest(f)) / h), 0.5, 3) : clamp(byW, 0.62, 1.4);
    p.style.transform = `scale(${z})`;
    Object.assign(p.parentElement.style, { width: Math.floor(w * z) + 'px', height: Math.ceil(h * z) + 'px' });
  }
  /** 描き直しても、横にスクロールした位置は変えない */
  function paint(el, html) {
    const a = el.querySelector('.padfit'), x = a ? a.scrollLeft : 0;
    el.innerHTML = html; fit(el);
    const b = el.querySelector('.padfit'); if (b && x) b.scrollLeft = x;
  }
  // iPad では別ウィンドウが別のタブになり、映像が止まるので出さない
  const canOut = () => !window.KFR_PHONE && (!window.KFR_WEB || matchMedia('(pointer: fine)').matches);
  /** 分析の画面の「⋯」に並べる、ボタンの並びの項目 */
  function menuItems(g) {
    const cur = current(g);
    return [{ head: 'ボタンの並び' }, { label: '標準の並び', value: 'pick:', checked: !cur },
      ...listFor(g).map((p) => ({ label: p.name || '（名前なし）', value: 'pick:' + p.id, checked: !!cur && cur.id === p.id })),
      ...(isCoach() ? [{ label: '新しい配置を作る…', value: 'new' }, ...(cur ? [{ label: '今の配置を編集…', value: 'edit' }] : [])] : [])];
  }
  /** 別ウィンドウに出している間の、配置を選ぶ欄（別ウィンドウの中ではメニューが出せないので、そのまま並べる）。出していないときは何もない */
  function barHTML(g) {
    if (!OUT.win) return '';
    const cur = current(g);
    return `<select class="sel sm" data-padpick title="ボタンの配置（どれを使うかは、${HERE}に覚えます）">
        <option value="">標準の並び</option>${listFor(g).map((p) => `<option value="${esc(p.id)}"${cur && cur.id === p.id ? ' selected' : ''}>${esc(p.name || '（名前なし）')}</option>`).join('')}
        ${isCoach() ? '<option value="__new">＋ 新しい配置を作る…</option>' : ''}</select>
      ${cur && isCoach() ? '<button class="btn xs sec" data-padedit title="この配置を編集">✎ 配置を編集</button>' : ''}
      <div class="hspacer"></div><button class="btn xs sec" data-padfront title="別ウィンドウをいちばん手前に出す">前面に出す</button><button class="btn xs sec" data-padin title="ボタンを分析の画面に戻す">元の画面に戻す</button>`;
  }

  // ---------------------------------------------------------------- 別ウィンドウ
  // 同じ画面のプログラムのまま、ボタンの欄だけを小さいウィンドウへ移す（記録の状態は1つなので、食い違わない）
  const OUT = { win: null, marks: [], obs: null, onDock: null, zoom: () => {}, rest: () => 0 };
  function popOut(cards, g, { onClick, onChange: onCh, onKey, onDock }) {
    if (OUT.win) { OUT.win.focus(); return true; }
    // はじめて開くときは、配置の大きさに合わせる
    const cur = current(g), need = cur ? K.sizeOf(itemsOf(g, cur)) : { w: 420, h: 520 };
    const o = { w: Math.round(clamp(need.w + 50, 460, screen.availWidth * 0.8)), h: Math.round(clamp(need.h + 180, 480, screen.availHeight * 0.85)), x: 80, y: 80, ...read(GEO) };
    const w = window.open('', 'kfr-panel-' + Date.now(), // 名前を毎回変える（閉じている途中の前のウィンドウを使い回さないように）
      `popup,width=${o.w},height=${o.h},left=${o.x},top=${o.y}`);
    if (!w) { toast('別ウィンドウを開けませんでした。ブラウザのポップアップの設定を確かめてください', 'err', 6000); return false; }
    const d = w.document;
    d.title = 'ボタン — Keio Film Studio';
    d.head.querySelectorAll('link').forEach((x) => x.remove());
    d.body.innerHTML = '';
    for (const l of document.querySelectorAll('link[rel="stylesheet"]')) { const x = d.createElement('link'); x.rel = 'stylesheet'; x.href = l.href; d.head.appendChild(x); }
    const look = () => {
      const a = document.documentElement, b = d.documentElement;
      b.className = a.className; b.lang = 'ja';
      for (const k of ['data-theme', 'data-accent']) { if (a.hasAttribute(k)) b.setAttribute(k, a.getAttribute(k)); else b.removeAttribute(k); }
    };
    look();
    OUT.obs = new MutationObserver(look);
    OUT.obs.observe(document.documentElement, { attributes: true });
    d.body.className = 'padwin';
    const box = d.createElement('div'); box.className = 'padwin-in'; d.body.appendChild(box);
    const head = OUT.head = d.createElement('div'); head.className = 'padwin-head'; box.appendChild(head);
    const cover = d.createElement('div'); cover.className = 'padwin-off'; cover.textContent = '「分析」で試合を開くと使えます'; d.body.appendChild(cover);
    OUT.marks = cards.map((c) => { const m = document.createComment('pad'); c.replaceWith(m); box.appendChild(c); return [m, c]; });
    OUT.win = w; OUT.onDock = onDock;
    // 配置より下にある物（知らせの文・ラベルの見出しの欄など）の高さ。残りの高さいっぱいに配置を出す
    OUT.rest = (f) => Math.max(...[...box.children].map((c) => c.getBoundingClientRect().bottom)) - f.getBoundingClientRect().bottom + 10;
    OUT.zoom = () => fit(box);
    OUT.zoom();
    w.addEventListener('load', OUT.zoom);
    d.head.querySelectorAll('link').forEach((x) => x.addEventListener('load', () => { if (OUT.win === w) OUT.zoom(); }));
    w.addEventListener('resize', OUT.zoom);
    d.addEventListener('click', (e) => {
      const go = e.target.closest('[data-goto]');
      if (go) { window.focus(); return setTab(go.dataset.goto); }
      onClick(e);
    });
    d.addEventListener('change', onCh);
    // キーは分析の画面と同じ（Space はいつでも再生・停止で、ボタンは押さない）
    d.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      const a = d.activeElement, onPart = a && a !== d.body;
      if (e.key === ' ' || e.key === 'Tab' || (onPart && !cmdKey(e))) e.preventDefault();
      if (onPart && a.blur) a.blur();
      if (S.tab !== 'analyze' || $('.ov') || $('.pop')) return;
      onKey(e);
    }, true);
    d.addEventListener('keyup', shuttleKeyUp);
    w.addEventListener('blur', () => stopShuttle());
    for (const ev of ['dragover', 'drop']) d.addEventListener(ev, (e) => e.preventDefault());
    w.addEventListener('pagehide', dock);
    return true;
  }
  /** ボタンの欄を元の画面に戻す（ウィンドウを閉じたときも） */
  function dock() {
    const w = OUT.win; if (!w) return;
    OUT.win = null; OUT.head = null;
    try { if (w.innerWidth > 100) write(GEO, { w: w.innerWidth, h: w.innerHeight, x: w.screenX, y: w.screenY }); } catch (_) {}
    if (OUT.obs) OUT.obs.disconnect();
    for (const [m, c] of OUT.marks) m.replaceWith(c);
    OUT.marks = [];
    stopShuttle();
    try { w.close(); } catch (_) {}
    if (OUT.onDock) OUT.onDock();
  }
  window.addEventListener('pagehide', dock);
  /** 分析の画面でないとき・試合を開いていないときは、押せないようにする */
  const setUsable = (on) => { if (OUT.win) { OUT.win.document.body.classList.toggle('off', !on); OUT.zoom(); } };

  // ---------------------------------------------------------------- 編集
  /** id がなければ新しく作る。保存したら使う配置にする。保存・削除したら true */
  function edit(g, id) {
    if (!isCoach()) return Promise.resolve(!!toast('ボタンの配置はコーチ・管理者だけが変えられます', 'err'));
    if (OUT.win) window.focus();
    const src = id ? get('panels', id) : null;
    const std = () => K.autoLayout({ codes: codeRefs(g), groups: groupsOf(g) }, rid);
    const E = { name: src ? src.name : `配置${listFor(g).length + 1}`, items: src ? itemsOf(g, src) : std(), sel: new Set(), hist: [], fut: [], z: 1, snap: true };
    const first = JSON.stringify([E.name, E.items]);
    const opened = { name: E.name, items: JSON.parse(JSON.stringify(E.items)) }; // 開いたときの形（保存するとき、自分が変えた分だけを今の配置に入れる）
    return new Promise((resolve) => {
      const ov = document.createElement('div');
      ov.className = 'ov';
      ov.innerHTML = `<div class="dlg paded" role="dialog" aria-modal="true" aria-label="ボタンの配置">
        <div class="dlg-h"><h3>ボタンの配置</h3><input type="text" class="inp" data-pe="name" maxlength="40" placeholder="配置の名前" value="${esc(E.name)}">
          <div class="hspacer"></div><label class="ck sm" title="動かすとき、近くのボタンの端にぴったりそろえます（⌘ を押しながら動かすと、その間だけそろえません）"><input type="checkbox" data-pe="snap" checked> 端にそろえる</label>
          <span class="pe-zoom"><button class="btn xs sec" data-pa="z-">−</button><b></b><button class="btn xs sec" data-pa="z+">＋</button><button class="btn xs sec" data-pa="zfit">全体</button></span>
          <button class="btn xs sec" data-pa="undo" title="元に戻す（⌘Z）">↶ 戻す</button><button class="btn xs sec" data-pa="redo" title="やり直す（⌘⇧Z）">↷ やり直す</button><button class="btn xs sec" data-pa="auto">標準の並びにそろえる</button></div>
        <div class="dlg-b"><div class="pe-l"></div><div class="pe-c"><div class="pe-size"><div class="pe-grid"></div></div></div><div class="pe-r"></div></div>
        <div class="dlg-f"><small class="muted">チームで共有します。保存すると、この配置を使っている全員に反映されます</small><span class="pe-warn hidden" data-pe-warn></span><div class="hspacer"></div>
          ${src ? '<button class="btn danger" data-pa="del">削除…</button><button class="btn sec" data-pa="copy">別の配置として保存</button>' : ''}
          <button class="btn sec" data-pa="cancel">キャンセル</button><button class="btn" data-pa="save">保存</button></div></div>`;
      $('#layer').appendChild(ov);
      const L = $('.pe-l', ov), C = $('.pe-c', ov), G = $('.pe-grid', ov), R = $('.pe-r', ov);
      const sel = () => E.items.filter((i) => E.sel.has(i.id));
      const snap = () => { E.hist.push(JSON.stringify(E.items)); if (E.hist.length > 100) E.hist.shift(); E.fut = []; };
      const travel = (from, to) => {
        if (!from.length) return;
        to.push(JSON.stringify(E.items)); E.items = JSON.parse(from.pop());
        E.sel = new Set([...E.sel].filter((x) => E.items.some((i) => i.id === x)));
        draw();
      };

      function updateWarn(bad) {
        const w = $('[data-pe-warn]', ov); if (!w) return;
        w.classList.toggle('hidden', !bad.size);
        w.textContent = bad.size ? `⚠ 重なっているボタンが ${bad.size}個あります` : '';
      }
      function drawGrid() {
        const bad = K.overlaps(E.items);
        updateWarn(bad);
        // 面は、ボタンの右と下にいつも余りを出して、広げていけるようにする
        const s = K.sizeOf(E.items), w = Math.min(K.MAX_W, Math.max(s.w + 400, Math.ceil(C.clientWidth / E.z))), h = Math.min(K.MAX_H, Math.max(s.h + 300, Math.ceil(C.clientHeight / E.z)));
        Object.assign(G.style, { width: w + 'px', height: h + 'px', transform: `scale(${E.z})` });
        Object.assign(G.parentElement.style, { width: Math.floor(w * E.z) + 'px', height: Math.ceil(h * E.z) + 'px' });
        $('.pe-zoom b', ov).textContent = Math.round(E.z * 100) + '%';
        G.innerHTML = E.items.map((it) => {
          const n = info(g, it);
          return `<div class="pb ${it.t === 'code' ? 'pcode' : it.t}${it.fill ? ' fill' : ''}${E.sel.has(it.id) ? ' sel' : ''}${bad.has(it.id) ? ' bad' : ''}" data-it="${esc(it.id)}" style="${boxStyle(it, n)}">${face(n, it.stop ? '<b title="押すと、記録中のほかのボタンが終わります">⏹</b>' : '')}<i class="rz"></i></div>`;
        }).join('');
      }
      /** 動かしている間: 全部は作り直さず、選んだボタンの位置と大きさ、重なりの印だけを直す */
      function moveEls(base) {
        const els = new Map($$('[data-it]', G).map((x) => [x.dataset.it, x]));
        for (const { i } of base) { const x = els.get(i.id); if (x) Object.assign(x.style, { left: i.x + 'px', top: i.y + 'px', width: i.w + 'px', height: i.h + 'px' }); }
        const bad = K.overlaps(E.items);
        updateWarn(bad);
        for (const [id, x] of els) x.classList.toggle('bad', bad.has(id));
        $$('.pe-line', G).forEach((x) => x.remove());
      }
      function drawLeft() {
        const m = missing(g, E.items);
        const b = (t, r) => { const n = info(g, { t, ref: r }); return `<button class="btn xs sec" data-add="${t}" data-ref="${esc(r)}"><i class="dot" style="background:${esc(n.color)}"></i> ${esc(n.name)}</button>`; };
        L.innerHTML = `<button class="btn sm sec" data-add="text">＋ 見出し</button>
          <h4>置いていないボタン</h4>${m.codes.map((r) => b('code', r)).join('')}${m.groups.map((x) => `<small class="muted">${esc(x.name)}</small>${x.labels.map((r) => b('label', r)).join('')}`).join('')}
          ${m.codes.length || m.groups.length ? '<p class="muted small">ドラッグして好きな所に置きます。押すだけなら、空いている所に置きます。</p>' : '<p class="muted small">全部置いてあります。</p>'}
          <p class="muted small">コード・ラベルを新しく作る、名前やキーを変えるのは、「設定」の「コード設定」で行います。</p>`;
      }
      function drawRight() {
        const xs = sel();
        if (!xs.length) {
          R.innerHTML = `<p class="muted small">ボタンを押して選びます。ドラッグで動かし、右下の角で大きさを変えます。</p>
            <p class="muted small">何もない所からドラッグするか、⇧ を押しながら選ぶと、いくつもまとめて変えられます。</p>
            <p class="muted small">矢印キーで少しずつ（⇧ を押しながらで10ずつ）動き、Delete で配置から外します（コード・ラベルは消えません）。</p>`;
          return;
        }
        const a = xs[0], n = info(g, a), one = xs.length === 1;
        const codes = xs.filter((i) => i.t === 'code'), c0 = codes[0];
        const stop = !c0 || !c0.stop ? '' : c0.stop === 'all' ? 'all' : 'some';
        const others = one && c0 ? codeRefs(g).filter((r) => r !== c0.ref) : [];
        R.innerHTML = `<h4>${one ? esc(n.name || '見出し') : `${xs.length}個を選択中`}</h4>
          ${one && a.t === 'text' ? `<label class="fld"><span>文字</span><input type="text" data-pe="text" maxlength="60" value="${esc(a.name)}"></label>` : ''}
          <div class="pe-pos">${[['x', '左から', a.x], ['y', '上から', a.y], ['w', '幅', a.w], ['h', '高さ', a.h]].filter(([k]) => one || k === 'w' || k === 'h').map(([k, t, v]) => `<label class="fld"><span>${t}</span><input type="number" class="inp num" data-pe="${k}" min="0" value="${v}"></label>`).join('')}</div>
          <div class="fld"><span>色</span><span class="pe-row"><input type="color" data-pe="color" value="${esc(a.color || n.color)}"><button class="btn xs sec" data-pa="nocolor">元の色</button></span></div>
          <label class="ck sm"><input type="checkbox" data-pe="fill" ${a.fill ? 'checked' : ''}> 全体を塗る</label>
          <div class="fld"><span>文字の色</span><span class="pe-row"><input type="color" data-pe="fg" value="${esc(a.fg || (a.fill ? '#ffffff' : '#8a93a8'))}"><button class="btn xs sec" data-pa="nofg">元の色</button></span></div>
          <label class="fld"><span>文字の大きさ</span><input type="number" class="inp num" data-pe="fs" min="${K.FS[0]}" max="${K.FS[1]}" value="${a.fs || (a.t === 'text' ? 11 : 12)}"></label>
          ${c0 ? `<label class="fld"><span>押したとき、記録中のほかのボタンは</span><select class="sel" data-pe="stop">
              <option value="">そのまま（同時に記録する）</option><option value="all"${stop === 'all' ? ' selected' : ''}>全部終わらせる</option><option value="some"${stop === 'some' ? ' selected' : ''}>選んだものを終わらせる</option></select></label>
            ${stop === 'some' && one ? `<div class="pe-stops">${others.map((r) => `<label class="ck sm"><input type="checkbox" data-stop="${esc(r)}" ${c0.stop.includes(r) ? 'checked' : ''}> ${esc(info(g, { t: 'code', ref: r }).name)}</label>`).join('')}
              <button class="btn xs sec" data-pa="mutual" title="選んだボタンを押したときも、このボタンの記録が終わるようにします">おたがいに終わらせる</button></div>` : ''}
            <p class="muted small">終わらせた記録は、そこまでのクリップになります。</p>` : ''}
          ${one ? '' : `<div class="fld"><span>そろえる</span><span class="pe-row pe-arr"><button class="btn xs sec" data-pa="ar-left">左端</button><button class="btn xs sec" data-pa="ar-right">右端</button><button class="btn xs sec" data-pa="ar-top">上端</button><button class="btn xs sec" data-pa="ar-bottom">下端</button><button class="btn xs sec" data-pa="ar-hgap" ${xs.length > 2 ? '' : 'disabled'}>横の間隔</button><button class="btn xs sec" data-pa="ar-vgap" ${xs.length > 2 ? '' : 'disabled'}>縦の間隔</button><button class="btn xs sec" data-pa="ar-size" title="最初に選んだボタンの大きさにします">大きさ</button></span></div>`}
          <button class="btn sm sec" data-pa="out">配置から外す</button>`;
      }
      const draw = () => {
        drawGrid(); drawLeft(); drawRight();
        const u = $('[data-pa="undo"]', ov), r = $('[data-pa="redo"]', ov);
        if (u) u.disabled = !E.hist.length;
        if (r) r.disabled = !E.fut.length;
      };
      const setAll = (f, xs = sel()) => { snap(); for (const i of xs) f(i); draw(); };

      const close = (r) => { document.removeEventListener('keydown', key, true); ov.remove(); resolve(r); };
      const save = (nid) => {
        const now = get('panels', nid), isNew = !now;
        let items = K.clean(E.items, hasOf(g)), name = E.name.trim() || '配置', other = '';
        if (now) { // 編集している間に、ほかの人が同じ配置を保存していたら、両方の変更を残す
          const latest = itemsOf(g, now);
          if (JSON.stringify([now.name, latest]) !== JSON.stringify([opened.name, opened.items])) {
            items = K.mergeItems(opened.items, items, latest); other = userName(now.updatedBy);
            if (E.name === opened.name) name = now.name;
          }
        }
        const [p] = put('panels', { id: nid, name, base: baseOf(g), setId: gameLabelSet(g), items, ...(isNew ? { createdAt: Date.now() } : {}) }, { silent: true });
        if (!p) return;
        pick(g, p.id); close(true); changed('panels');
        toast(`配置「${p.name}」を保存しました${other ? `（編集している間に${other === '自分' ? '別の画面で' : `${other}さんが`}変えた分も残しました）` : ''}`, '', other ? 7000 : 3200);
      };
      async function cancel() {
        if (JSON.stringify([E.name, E.items]) !== first && !(await confirmBox('変更を捨てますか？', '保存していない配置の変更は消えます。', '捨てる'))) return;
        close(false);
      }
      const zoomTo = (z) => {
        const cx = (C.scrollLeft + C.clientWidth / 2) / E.z, cy = (C.scrollTop + C.clientHeight / 2) / E.z;
        E.z = clamp(z, 0.3, 2); drawGrid();
        C.scrollLeft = cx * E.z - C.clientWidth / 2; C.scrollTop = cy * E.z - C.clientHeight / 2;
      };
      const zoomFit = () => { const s = K.sizeOf(E.items); E.z = clamp(Math.min((C.clientWidth - 20) / Math.max(s.w, 1), (C.clientHeight - 20) / Math.max(s.h, 1)), 0.3, 1.25); drawGrid(); C.scrollLeft = C.scrollTop = 0; };
      async function act(a) {
        if (a === 'z-') return zoomTo(E.z - 0.1);
        if (a === 'z+') return zoomTo(E.z + 0.1);
        if (a === 'zfit') return zoomFit();
        if (a === 'undo') return travel(E.hist, E.fut);
        if (a === 'redo') return travel(E.fut, E.hist);
        if (a === 'auto') { snap(); E.items = std(); E.sel.clear(); draw(); return toast('標準の並びにそろえました（元に戻すには「↶ 戻す」または ⌘Z）'); }
        if (a.startsWith('ar-')) { snap(); E.items = K.arrange(E.items, [...E.sel], a.slice(3)); return draw(); }
        if (a === 'nocolor') return setAll((i) => { delete i.color; });
        if (a === 'nofg') return setAll((i) => { delete i.fg; });
        if (a === 'out') { if (!E.sel.size) return; snap(); E.items = E.items.filter((i) => !E.sel.has(i.id)); E.sel.clear(); return draw(); }
        if (a === 'mutual') {
          const me = sel()[0];
          setAll((i) => { if (i.stop !== 'all') i.stop = [...new Set([...(i.stop || []), me.ref])]; }, E.items.filter((i) => i.t === 'code' && (me.stop || []).includes(i.ref)));
          return toast('選んだボタンの側にも設定しました');
        }
        if (a === 'cancel') return cancel();
        if (a === 'save') return save(id || rid());
        if (a === 'copy') { if (E.name === src.name) E.name += ' のコピー'; return save(rid()); }
        if (a === 'del' && await confirmBox(`配置「${src.name}」を削除しますか？`, '使っている人の画面は、標準の並びに戻ります。コード・ラベル・クリップは消えません。')) { del('panels', [id]); close(true); changed('panels'); }
      }
      ov.addEventListener('click', (e) => {
        const b = e.target.closest('[data-pa]'); if (b) { b.blur(); return act(b.dataset.pa); }
      });
      /** t のボタンを置く。at がなければ、見えている所の空いている場所へ */
      function add(t, ref, at) {
        const [w, h] = K.SIZE[t];
        const x0 = Math.ceil(C.scrollLeft / E.z / 10) * 10, y0 = Math.ceil(C.scrollTop / E.z / 10) * 10;
        const pos = at ? { x: clamp(Math.round(at.x - w / 2), 0, K.MAX_W - w), y: clamp(Math.round(at.y - h / 2), 0, K.MAX_H - h) } : K.freeSpot(E.items, w, h, x0, y0, x0 + C.clientWidth / E.z);
        const it = { id: rid(), t, ...(t === 'text' ? { name: '見出し' } : { ref }), ...pos, w, h };
        snap(); E.items.push(it); E.sel = new Set([it.id]); draw();
        G.querySelector('.sel').scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      // 左の一覧から: 押すと空いている所へ、ドラッグすると放した所へ
      L.addEventListener('pointerdown', (e) => {
        const b = e.target.closest('[data-add]'); if (!b || e.button) return;
        e.preventDefault();
        if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); // 入力中の値を先に決める
        const { add: t, ref } = b.dataset;
        let ghost = null;
        const mv = (ev) => {
          if (!ghost && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 6) return;
          if (!ghost) { ghost = b.cloneNode(true); ghost.classList.add('pe-ghost'); ov.appendChild(ghost); }
          Object.assign(ghost.style, { left: ev.clientX + 'px', top: ev.clientY + 'px' });
        };
        const end = (ev) => {
          removeEventListener('pointermove', mv); removeEventListener('pointerup', end); removeEventListener('pointercancel', end);
          if (ghost) ghost.remove();
          if (ev.type === 'pointercancel') return;
          if (!ghost) return add(t, ref);
          const c = C.getBoundingClientRect(), r = G.getBoundingClientRect();
          if (ev.clientX < c.left || ev.clientX > c.right || ev.clientY < c.top || ev.clientY > c.bottom) return;
          add(t, ref, { x: (ev.clientX - r.left) / E.z, y: (ev.clientY - r.top) / E.z });
        };
        addEventListener('pointermove', mv); addEventListener('pointerup', end); addEventListener('pointercancel', end);
      });
      ov.addEventListener('input', (e) => { if (e.target.dataset.pe === 'name') E.name = e.target.value; });
      ov.addEventListener('change', (e) => {
        const f = e.target.dataset.pe, v = e.target.value, on = e.target.checked, st = e.target.dataset.stop;
        if (f === 'snap') { E.snap = on; e.target.blur(); return; }
        if (['x', 'y', 'w', 'h'].includes(f)) return setAll((i) => { Object.assign(i, K.clean([{ ...i, [f]: Math.round(+v) || 0 }])[0]); });
        if (st) return setAll((i) => { const s = new Set(i.stop || []); if (on) s.add(st); else s.delete(st); i.stop = [...s]; });
        if (f === 'text') return setAll((i) => { i.name = v; });
        if (f === 'color' || f === 'fg') return setAll((i) => { i[f] = v; });
        if (f === 'fill') return setAll((i) => { i.fill = on; });
        if (f === 'fs') return setAll((i) => { i.fs = clamp(Math.round(+v) || 12, ...K.FS); });
        if (f === 'stop') return setAll((i) => { if (v === 'all') i.stop = 'all'; else if (v === 'some') i.stop = Array.isArray(i.stop) ? i.stop : []; else delete i.stop; }, sel().filter((i) => i.t === 'code'));
      });
      // 動かす・大きさを変える・囲んで選ぶ
      G.addEventListener('pointerdown', (e) => {
        if (e.button) return;
        e.preventDefault();
        if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
        const r0 = G.getBoundingClientRect(), x0 = (e.clientX - r0.left) / E.z, y0 = (e.clientY - r0.top) / E.z;
        const at = (ev) => { const r = G.getBoundingClientRect(); return [(ev.clientX - r.left) / E.z, (ev.clientY - r.top) / E.z]; }; // スクロールしても合うよう、面の上の位置で数える
        const click = [e.clientX, e.clientY];
        const hitEl = e.target.closest('[data-it]'), add = e.shiftKey || cmdKey(e), rz = e.target.classList.contains('rz');
        const before = JSON.stringify(E.items);
        let base = [], box = null;
        if (hitEl) {
          const iid = hitEl.dataset.it;
          if (add) { if (E.sel.has(iid)) E.sel.delete(iid); else E.sel.add(iid); } else if (!E.sel.has(iid)) E.sel = new Set([iid]);
          base = sel().map((i) => ({ i, x: i.x, y: i.y, w: i.w, h: i.h }));
        } else if (!add) E.sel.clear();
        drawGrid(); drawRight();
        if (!hitEl) { box = document.createElement('div'); box.className = 'pe-box'; G.appendChild(box); }
        const main = base.find((b) => hitEl && b.i.id === hitEl.dataset.it) || base[0];
        const rest = E.items.filter((i) => !E.sel.has(i.id));
        const xs = rest.flatMap((i) => [i.x, i.x + i.w]), ys = rest.flatMap((i) => [i.y, i.y + i.h]);
        let moved = false;
        const mv = (ev) => {
          if (!moved && Math.hypot(ev.clientX - click[0], ev.clientY - click[1]) < 3) return; // 選ぶだけのつもりの小さなずれでは動かさない
          moved = true;
          const [px, py] = at(ev);
          if (box) { Object.assign(box.style, { left: Math.min(x0, px) + 'px', top: Math.min(y0, py) + 'px', width: Math.abs(px - x0) + 'px', height: Math.abs(py - y0) + 'px' }); return; }
          if (!main) return;
          let dx = Math.round(px - x0), dy = Math.round(py - y0), gx = null, gy = null;
          if (E.snap && !cmdKey(ev)) {
            const tol = 6 / E.z, m = main;
            const sx = K.snap(rz ? [m.x + m.w + dx] : [m.x + dx, m.x + m.w + dx], rz ? xs : [0, ...xs], tol), sy = K.snap(rz ? [m.y + m.h + dy] : [m.y + dy, m.y + m.h + dy], rz ? ys : [0, ...ys], tol);
            dx += sx.d; dy += sy.d; gx = sx.at; gy = sy.at;
          }
          if (rz) for (const b of base) { b.i.w = clamp(b.w + dx, K.MIN_W, K.MAX_W - b.x); b.i.h = clamp(b.h + dy, K.MIN_H, K.MAX_H - b.y); }
          else { // まとめて動かすときは、並びがくずれないように全体で止める
            const mx = clamp(dx, -Math.min(...base.map((b) => b.x)), Math.min(...base.map((b) => K.MAX_W - b.x - b.w)));
            const my = clamp(dy, -Math.min(...base.map((b) => b.y)), Math.min(...base.map((b) => K.MAX_H - b.y - b.h)));
            for (const b of base) { b.i.x = b.x + mx; b.i.y = b.y + my; }
          }
          moveEls(base);
          // そろった端に線を出す
          for (const [v, k] of [[gx, 'gx'], [gy, 'gy']]) if (v !== null) { const l = document.createElement('div'); l.className = 'pe-line ' + k; l.style[k === 'gx' ? 'left' : 'top'] = v + 'px'; G.appendChild(l); }
        };
        const up = (ev) => {
          removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
          if (box) {
            const [px, py] = at(ev), x1 = Math.min(x0, px), x2 = Math.max(x0, px), y1 = Math.min(y0, py), y2 = Math.max(y0, py);
            if (moved) for (const i of E.items) if (i.x < x2 && i.x + i.w > x1 && i.y < y2 && i.y + i.h > y1) E.sel.add(i.id);
          } else if (before !== JSON.stringify(E.items)) { E.hist.push(before); E.fut = []; }
          draw();
        };
        addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up);
      });
      const inside = (i, dx, dy) => i.x + dx >= 0 && i.x + i.w + dx <= K.MAX_W && i.y + dy >= 0 && i.y + i.h + dy <= K.MAX_H;
      function key(e) {
        if (ov !== $$('.ov').pop() || e.isComposing) return; // 確認の画面が上に出ている間は、そちらに任せる
        const c = comboOf(e);
        if (isTextField(document.activeElement)) { if (c === 'Enter' || c === 'Escape') { e.preventDefault(); e.stopPropagation(); document.activeElement.blur(); } return; }
        const ar = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1], 'Shift+ArrowLeft': [-10, 0], 'Shift+ArrowRight': [10, 0], 'Shift+ArrowUp': [0, -10], 'Shift+ArrowDown': [0, 10] }[c];
        if (ar && E.sel.size) { if (sel().every((i) => inside(i, ...ar))) setAll((i) => { i.x += ar[0]; i.y += ar[1]; }); }
        else if (c === 'Delete' || c === 'Backspace') act('out');
        else if (c === 'Meta+z') act('undo');
        else if (c === 'Meta+Shift+z') act('redo');
        else if (c === 'Meta+a') { E.sel = new Set(E.items.map((i) => i.id)); draw(); }
        else if (c === 'Escape') { if (E.sel.size) { E.sel.clear(); draw(); } else cancel(); }
        else return;
        e.preventDefault(); e.stopPropagation();
      }
      document.addEventListener('keydown', key, true);
      if (src) zoomFit(); else E.z = 1.25;
      draw();
    });
  }

  /** 別ウィンドウの上の帯（試合の名前・記録中の内容・選択中のクリップ） */
  function status(name, recording, ctx = {}) {
    if (!OUT.head) return;
    const recText = recording ? `● 記録中${ctx.recNames && ctx.recNames.length ? `（${ctx.recNames.slice(0, 2).join('・')}${ctx.recNames.length > 2 ? '…' : ''}）` : ` ${recording}本`}` : '';
    const target = !recording && ctx.selText ? `<span class="padwin-sub" title="ラベルを押すとこのクリップに付きます">${esc(ctx.selText)}</span>` : '';
    const html = `<b>${esc(name)}</b>${recText ? `<span class="rec">${esc(recText)}</span>` : target}`;
    if (OUT.head.innerHTML !== html) OUT.head.innerHTML = html;
  }
  const front = () => { if (OUT.win) OUT.win.focus(); };

  return { current, pick, stops, gridHTML, barHTML, menuItems, canOut, fit, paint, edit, popOut, dock, setUsable, status, front, isOut: () => !!OUT.win };
})();

/* kfr-build:2.32.0-web-20261230-192439 */

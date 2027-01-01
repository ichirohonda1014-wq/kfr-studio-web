'use strict';
/*
 * 止める印・描画の編集（クリップタブ「編集 ▾」→「止める印・描画」。コーチ・管理者だけ）。
 * 映像を止めた場面に「＋ ここに印を置く」→ コメントを書く・矢印/丸/スポットライトを描く → 保存。
 * 記録は clips.marks（形は src/marks.js）。選手ページとアプリの再生で、その場面で止まって出る。
 */
async function openMarkEditor(cid) {
  const c0 = get('clips', cid);
  if (!c0) return;
  if (!isCoach()) { toast('止める印・描画はコーチ・管理者だけが編集できます', 'err'); return; }
  const M = KFRMarks;
  document.dispatchEvent(new CustomEvent('kfr:solo', { detail: null })); // 後ろの映像は止める
  const st = {
    marks: (Array.isArray(c0.marks) ? c0.marks : []).map((m) => ({ ...m, shapes: (m.shapes || []).map((s) => ({ ...s })) })),
    sel: null, tool: 'arrow', color: M.COLORS[0], draw: null, P: null, onKey: null, onUp: null, ro: null, dirty: false,
    past: [], future: [], // この画面の中の ⌘Z・⌘⇧Z（印と描画）
  };
  const snapshot = () => JSON.stringify(st.marks);
  const remember = () => { st.past.push(snapshot()); st.future = []; };
  const S0 = +c0.start || 0, E0 = +c0.end || S0;
  const inRange = (t) => t > S0 + 0.05 && t < E0 - 0.05;
  const selMark = () => st.marks.find((m) => m.id === st.sel) || null;
  const fmtT = (t) => fmtTime(Math.max(0, t - S0), true);

  const isBlank = (m) => !String(m.text || '').trim() && !(m.shapes || []).length;
  const listHtml = () => {
    const ms = [...st.marks].sort((a, b) => a.t - b.t);
    if (!ms.length) return '<div class="empty sm">まだ印がありません。映像を止めたい場面で止めて、「＋ ここに印を置く」を押してください。</div>';
    return ms.map((m) => `<div class="mke-row${m.id === st.sel ? ' on' : ''}" data-mid="${esc(m.id)}">
      <div class="mke-rh">
        <button type="button" class="btn sec xs mono" data-mk="go" title="この場面へ（描画を直せます）">⏸ ${fmtT(m.t)}</button>
        ${inRange(m.t) ? '' : '<span class="bdg warn" title="クリップの範囲の外です。再生では止まりません">範囲外</span>'}
        <small class="muted">${m.shapes.length ? `描画 ${m.shapes.length}` : '描画なし'}</small>
        <div class="hspacer"></div>
        <button type="button" class="x" data-mk="del" title="この印を消す" aria-label="この印を消す">×</button>
      </div>
      <textarea class="inp" rows="2" maxlength="${M.MAX_TEXT}" data-mtext placeholder="止める印のコメント（なくてもよい）">${esc(m.text || '')}</textarea>
      <div class="small mke-empty-note${isBlank(m) ? '' : ' hidden'}">コメントか描画を入れると保存されます</div>
      ${m.id === st.sel ? '<div class="mke-nudge">止める時刻 <button type="button" class="btn sec xs" data-mk="earlier">−0.1秒</button><button type="button" class="btn sec xs" data-mk="later">＋0.1秒</button></div>' : ''}
    </div>`).join('');
  };
  const toolsHtml = () => {
    const m = selMark();
    const hasShapes = !!(m && m.shapes.length);
    const hint = m ? `${fmtT(m.t)} に描画中（${(M.TOOL_HINTS && M.TOOL_HINTS[st.tool]) || '映像の上をドラッグして描きます'}）` : '「＋ ここに印を置く」か右の印を選ぶと描けます';
    return `
    <div class="seg mke-kind">${Object.entries(M.KINDS).map(([k, n]) => `<button type="button" data-tool="${k}" class="${st.tool === k ? 'on' : ''}" aria-pressed="${st.tool === k}">${n}</button>`).join('')}</div>
    <div class="mke-colors">${M.COLORS.map((c) => { const cn = (M.COLOR_NAMES && M.COLOR_NAMES[c]) || '色'; return `<button type="button" data-color="${c}" class="${st.color === c ? 'on' : ''}" aria-pressed="${st.color === c}" aria-label="色: ${cn}" style="background:${c}" title="色: ${cn}"></button>`; }).join('')}</div>
    <button type="button" class="btn sec xs" data-mk="undo" title="最後に描いた1つを取り消す"${hasShapes ? '' : ' disabled'}>1つ戻す</button>
    <button type="button" class="btn sec xs" data-mk="clear" title="この印の描画をすべて消す"${hasShapes ? '' : ' disabled'}>全部消す</button>
    <span class="small muted mke-hint">${esc(hint)}</span>`;
  };

  const r = await modal(`止める印・描画: ${clipTitle(c0)}`, `
    <p class="muted small" style="margin-top:0">止めたい場面で映像を止めて「＋ ここに印を置く」。コメントを書いたり、映像の上に矢印・丸・スポットライトを描けます。選手が見るとき（「⏸ 止める」がオン）は、その場面で止まって、押すまで止まったままになります。</p>
    <div class="mke">
      <div class="mke-l">
        <div class="vwrap mke-video"><video preload="auto"></video><svg class="mke-svg" aria-hidden="true"></svg><div class="mke-preview"></div><div class="vmsg hidden"></div></div>
        <div class="tr-ctl">
          <button type="button" class="btn sec sm" data-mk="b1" title="1秒戻る（←）">‹1</button>
          <button type="button" class="btn sec sm" data-mk="bf" title="1コマ戻る（,）">‹</button>
          <button type="button" class="btn sm" data-mk="play" title="再生・停止（Space）" aria-label="再生">▶</button>
          <button type="button" class="btn sec sm" data-mk="ff" title="1コマ進む（.）">›</button>
          <button type="button" class="btn sec sm" data-mk="f1" title="1秒進む（→）">1›</button>
          <span class="mke-barwrap"><input type="range" class="tr-bar mke-bar" min="0" max="1000" step="1" value="0" aria-label="再生位置"><span class="mke-marks" aria-hidden="true"></span></span>
          <span class="mono tr-time mke-time">0:00</span>
        </div>
        <div class="mke-tools${st.sel ? '' : ' idle'}">${toolsHtml()}</div>
      </div>
      <div class="mke-r">
        <button type="button" class="btn" data-mk="add" style="width:100%">＋ ここに印を置く</button>
        <div class="mke-list">${listHtml()}</div>
      </div>
    </div>`,
  [['cancel', 'キャンセル', 'sec'], ['ok', '保存', '']], {
    width: 1080,
    beforeClose: async (act) => act === 'ok' || !st.dirty || confirmBox('変更を保存せずに閉じますか？', '編集した止める印・コメント・描画は保存されません。', '保存せずに閉じる'),
    onOpen: (ov) => {
      const v = ov.querySelector('video'), svg = ov.querySelector('.mke-svg'), bar = ov.querySelector('.mke-bar'), time = ov.querySelector('.mke-time');
      const list = ov.querySelector('.mke-list'), tools = ov.querySelector('.mke-tools'), playBtn = ov.querySelector('[data-mk="play"]');
      const syncPlay = () => { if (!playBtn) return; playBtn.textContent = v.paused ? '▶' : '❚❚'; playBtn.setAttribute('aria-label', v.paused ? '再生' : '停止'); };
      const P = new Player(v, { onError: (g) => { const m = ov.querySelector('.vmsg'); m.innerHTML = playErrorHtml(g); m.classList.remove('hidden'); } });
      st.P = P;
      v.addEventListener('click', () => P.toggle());
      attachScrub(ov.querySelector('.mke-video'), { getPlayer: () => P, clampToRange: true });
      const W = () => v.videoWidth || 1600, H = () => v.videoHeight || 900;
      const drawSvg = () => {
        const m = selMark();
        svg.setAttribute('viewBox', `0 0 ${W()} ${H()}`);
        svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
        const shapes = m ? [...m.shapes, ...(st.draw ? [st.draw] : [])] : [];
        svg.innerHTML = M.shapesSvg(shapes.filter((s) => Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > 0.002), W(), H(), 'ed');
        svg.classList.toggle('on', !!m);
        ov.querySelector('.mke-preview').textContent = m ? m.text || '' : '';
        ov.querySelector('.mke-marks').innerHTML = st.marks.map((x) => `<i${x.id === st.sel ? ' class="mke-mark-on"' : ''} style="left:${clamp((x.t - S0) / Math.max(0.1, E0 - S0), 0, 1) * 100}%"></i>`).join('');
      };
      let restoring = false;
      const redraw = () => {
        // コメントを書いている途中で作り直しても、カーソルを同じ所に戻す
        const a = document.activeElement;
        const keep = a && list.contains(a) && a.matches('[data-mtext]') ? { id: a.closest('[data-mid]').dataset.mid, s: a.selectionStart, e: a.selectionEnd } : null;
        list.innerHTML = listHtml();
        const ta = keep && [...list.querySelectorAll('[data-mid]')].find((x) => x.dataset.mid === keep.id);
        if (ta) { restoring = true; const t = ta.querySelector('[data-mtext]'); t.focus({ preventScroll: true }); t.setSelectionRange(keep.s, keep.e); restoring = false; }
        tools.innerHTML = toolsHtml(); tools.classList.toggle('idle', !selMark()); drawSvg(); };
      const tick = () => {
        const t = P.time; time.textContent = `${fmtT(t)} / ${fmtTime(E0 - S0, true)}`;
        if (!st.dragBar) bar.value = Math.round(((t - S0) / Math.max(0.1, E0 - S0)) * 1000);
      };
      const leaveSel = () => { // 印の場面から動いたら、描画の選択を外す（違う場面に描かないように）
        const m = selMark();
        if (m && !v.seeking && (!v.paused || Math.abs(P.time - m.t) > 0.12)) { st.sel = null; redraw(); }
      };
      v.addEventListener('timeupdate', () => { tick(); leaveSel(); });
      v.addEventListener('seeked', () => { tick(); leaveSel(); });
      v.addEventListener('play', () => { syncPlay(); leaveSel(); });
      v.addEventListener('pause', syncPlay);
      v.addEventListener('emptied', syncPlay);
      v.addEventListener('loadedmetadata', () => { tick(); syncPlay(); drawSvg(); });
      bar.addEventListener('pointerdown', () => { st.dragBar = true; });
      const onUp = () => { st.dragBar = false; };
      addEventListener('pointerup', onUp);
      st.onUp = onUp;
      bar.addEventListener('input', () => { P.pause(); v.currentTime = S0 + (bar.value / 1000) * (E0 - S0); });
      setTimeout(() => bar.blur(), 60);
      P.playRange(c0.gameId, S0, E0, { loop: false, autoplay: false });

      const select = async (id) => {
        const m = st.marks.find((x) => x.id === id); if (!m) return;
        P.pause(); await P.seek(m.t); st.sel = id; redraw();
      };
      const travel = (from, to) => {
        if (!ov.isConnected) return;
        if (!from.length) return toast(from === st.past ? '元に戻す操作はありません' : 'やり直す操作はありません');
        to.push(snapshot()); st.marks = JSON.parse(from.pop()); st.dirty = true;
        if (!selMark()) st.sel = null;
        redraw();
      };
      const act = async (a, el) => {
        const row = el && el.closest('[data-mid]');
        const m = row ? st.marks.find((x) => x.id === row.dataset.mid) : selMark();
        if (a === 'play') return P.toggle();
        if (a === 'b1' || a === 'f1') { P.pause(); v.currentTime = clamp(P.time + (a === 'b1' ? -1 : 1), S0, E0); return; }
        if (a === 'bf' || a === 'ff') return P.step(a === 'bf' ? -1 : 1);
        if (a === 'add') {
          P.pause();
          const t = Math.round(P.time * 1000) / 1000;
          if (!inRange(t)) return toast('クリップの始まり・終わりのすぐ近くには置けません。少し動かしてから押してください');
          const near = st.marks.find((x) => Math.abs(x.t - t) < 0.1);
          if (near) { st.sel = near.id; redraw(); return toast('この場面にはもう印があります'); }
          const nm = { id: rid(), t, text: '', shapes: [] };
          remember();
          st.marks.push(nm); st.sel = nm.id; st.dirty = true; redraw();
          const ta = list.querySelector(`[data-mid="${nm.id}"] textarea`); if (ta) ta.focus();
          return;
        }
        if (a === 'go' && m) return select(m.id);
        if ((a === 'earlier' || a === 'later') && m) {
          const t = Math.round((m.t + (a === 'earlier' ? -0.1 : 0.1)) * 1000) / 1000;
          if (!inRange(t)) return toast('クリップの始まり・終わりのすぐ近くには置けません');
          if (st.marks.some((x) => x !== m && Math.abs(x.t - t) < 0.05)) return toast('そこにはもう印があります');
          remember(); m.t = t; st.dirty = true; redraw(); P.pause(); return P.seek(t);
        }
        if (a === 'del' && m) { remember(); st.marks = st.marks.filter((x) => x !== m); if (st.sel === m.id) st.sel = null; st.dirty = true; redraw(); return toast('止める印を消しました', '', 6000, ['元に戻す', () => travel(st.past, st.future)]); }
        if (a === 'undo') { const s = selMark(); if (!s) return toast('先に印を選んでください'); if (!s.shapes.length) return; remember(); s.shapes.pop(); st.dirty = true; return redraw(); }
        if (a === 'clear') { const s = selMark(); if (!s) return toast('先に印を選んでください'); if (!s.shapes.length) return; remember(); s.shapes = []; st.dirty = true; redraw(); return toast('描画をすべて消しました', '', 6000, ['元に戻す', () => travel(st.past, st.future)]); }
      };
      ov.addEventListener('click', (e) => {
        const t = e.target.closest('[data-tool]'); if (t) { st.tool = t.dataset.tool; t.blur(); return redraw(); }
        const c = e.target.closest('[data-color]'); if (c) { st.color = c.dataset.color; c.blur(); return redraw(); }
        const b = e.target.closest('[data-mk]'); if (b) { b.blur(); return act(b.dataset.mk, b); }
        const row = e.target.closest('.mke-row'); if (row && !e.target.closest('[data-mtext]') && row.dataset.mid !== st.sel) select(row.dataset.mid);
      });
      list.addEventListener('input', (e) => {
        const ta = e.target.closest('[data-mtext]'); if (!ta) return;
        const row = ta.closest('[data-mid]');
        const m = st.marks.find((x) => x.id === row.dataset.mid);
        if (m) {
          m.text = ta.value; st.dirty = true;
          const note = row.querySelector('.mke-empty-note'); if (note) note.classList.toggle('hidden', !isBlank(m));
          if (m.id === st.sel) ov.querySelector('.mke-preview').textContent = m.text;
        }
      });
      list.addEventListener('focusin', (e) => { // コメントを書き始めたら、その印を選ぶ
        if (restoring) return;
        const row = e.target.closest('[data-mid]'); if (row && e.target.matches('[data-mtext]') && row.dataset.mid !== st.sel) { st.sel = row.dataset.mid; const m = selMark(); P.pause(); P.seek(m.t).then(drawSvg); list.querySelectorAll('.mke-row').forEach((x) => x.classList.toggle('on', x === row)); tools.innerHTML = toolsHtml(); tools.classList.toggle('idle', !m); drawSvg(); }
      });
      // 描く: 映像の上をドラッグ。座標は映像に対する割合（黒い帯の分を引く）
      const pos = (e) => {
        const rc = svg.getBoundingClientRect(); const sc = Math.min(rc.width / W(), rc.height / H());
        const ox = rc.left + (rc.width - W() * sc) / 2, oy = rc.top + (rc.height - H() * sc) / 2;
        return { x: (e.clientX - ox) / (W() * sc), y: (e.clientY - oy) / (H() * sc) };
      };
      svg.addEventListener('pointerdown', (e) => {
        if (!selMark()) return;
        e.preventDefault(); e.stopPropagation(); svg.setPointerCapture(e.pointerId);
        const p = pos(e); st.draw = { k: st.tool, c: st.color, x1: p.x, y1: p.y, x2: p.x, y2: p.y }; drawSvg();
      });
      svg.addEventListener('pointermove', (e) => { if (!st.draw) return; const p = pos(e); st.draw.x2 = p.x; st.draw.y2 = p.y; drawSvg(); });
      const end = () => {
        if (!st.draw) return;
        const s = M.cleanShape(st.draw); st.draw = null;
        const m = selMark(); if (s && m) { remember(); m.shapes.push(s); st.dirty = true; }
        redraw();
      };
      svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end);
      st.ro = new ResizeObserver(drawSvg);
      st.ro.observe(svg);
      // Space は再生・停止、← → は1秒、, . は1コマ（文字を書いているときは文字の入力）
      const onKey = (e) => {
        if (!ov.isConnected) { document.removeEventListener('keydown', onKey, true); P.unload(); return; }
        if (typing()) return; // コメントの欄では、文字の取り消し
        const cb = comboOf(e);
        if (cb === 'Meta+z' || cb === 'Meta+Shift+z') { e.preventDefault(); e.stopPropagation(); return cb === 'Meta+z' ? travel(st.past, st.future) : travel(st.future, st.past); }
        const k = e.key;
        if (k === ' ') { e.preventDefault(); e.stopPropagation(); P.toggle(); }
        else if ((k === 'ArrowLeft' || k === 'ArrowRight') && document.activeElement !== bar) { e.preventDefault(); e.stopPropagation(); act(k === 'ArrowLeft' ? 'b1' : 'f1'); }
        else if (k === ',' || k === '.') { e.preventDefault(); e.stopPropagation(); act(k === ',' ? 'bf' : 'ff'); }
      };
      document.addEventListener('keydown', onKey, true);
      st.onKey = onKey;
    },
  });
  if (st.onKey) document.removeEventListener('keydown', st.onKey, true);
  if (st.onUp) removeEventListener('pointerup', st.onUp);
  if (st.ro) st.ro.disconnect();
  if (st.P) st.P.unload();
  if (r.act !== 'ok') return;
  const marks = M.cleanMarks(st.marks);
  const empty = st.marks.length - marks.length;
  put('clips', { id: cid, marks });
  toast(`止める印を保存しました（${marks.length}か所）${empty ? `。コメントも描画もない印 ${empty}か所は外しました` : ''}`);
}

/* kfr-build:2.38.2-web-20270101-142044 */

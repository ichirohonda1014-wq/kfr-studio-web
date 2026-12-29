'use strict';
/**
 * スマホ（iPhone など）の画面（v2.1。本多の指定: 分析は使わず、試合映像・クリップ・プレイリストを見やすく）
 *  - 幅がせまいときだけ <html class="phone"> と window.KFR_PHONE を付ける（見た目は web.css の「スマホ」の所）。iPad・Mac は変わらない
 *  - 分析タブの代わりに、試合を見るだけの画面（上に映像、下にその試合のクリップ）を出す
 */
(() => {
  const MQ = matchMedia('(max-width: 640px), (max-height: 500px) and (max-width: 960px)');
  const sync = () => {
    window.KFR_PHONE = MQ.matches;
    document.documentElement.classList.toggle('phone', MQ.matches);
    if (!MQ.matches) close();
    if (window.S_READY) { applyRoleModes(); const v = S.views[S.tab]; if (v && v.show) v.show(); }
  };
  MQ.addEventListener('change', () => sync());

  let V = null; // { ov, P, gameId, cid }
  function build() {
    const ov = document.createElement('div');
    ov.className = 'phv hidden';
    ov.innerHTML = `
      <div class="phv-h"><button class="btn sm sec" data-v="close">← 戻る</button><b class="phv-t"></b></div>
      <div class="vwrap phv-v"><video preload="auto" playsinline></video><div class="vmsg hidden"></div></div>
      <div class="phv-seek"><input type="range" min="0" max="1000" value="0" aria-label="再生位置"><span class="mono phv-time"></span></div>
      <div class="phv-c">
        <button data-v="b10" aria-label="10秒戻る">«10</button><button data-v="b5" aria-label="5秒戻る">‹5</button>
        <button data-v="play" class="play" aria-label="再生・停止">▶</button>
        <button data-v="f5" aria-label="5秒進む">5›</button><button data-v="f10" aria-label="10秒進む">10»</button>
        <button data-v="rate" aria-label="再生の速さ">1x</button>
      </div>
      <div class="phv-l"></div>`;
    document.body.appendChild(ov);
    const v = ov.querySelector('video'), range = ov.querySelector('input');
    const P = new Player(v, { getCuts: () => (V && V.cid ? null : gameCuts(game(V && V.gameId))), onError: (g) => { const m = ov.querySelector('.vmsg'); m.innerHTML = playErrorHtml(g); m.classList.remove('hidden'); } });
    attachScrub(ov.querySelector('.phv-v'), { getPlayer: () => P });
    V = { ov, P, gameId: '', cid: '', saved: 0 };
    KFRMarks.attachMarks(P, ov.querySelector('.phv-v'), () => (V.cid ? KFRMarks.marksIn(get('clips', V.cid)) : []));
    const bar = () => {
      const d = P.duration || 1;
      if (document.activeElement !== range || !V.drag) range.value = String(Math.round(P.time / d * 1000));
      ov.querySelector('.phv-time').textContent = `${fmtTime(P.time)} / ${fmtTime(d)}`;
      ov.querySelector('[data-v=play]').textContent = P.paused ? '▶' : '❚❚';
      if (!V.cid && Math.abs(P.time - V.saved) > 10) keep();
    };
    for (const e of ['timeupdate', 'play', 'pause', 'loadedmetadata', 'seeked']) v.addEventListener(e, bar);
    v.addEventListener('loadeddata', () => ov.querySelector('.vmsg').classList.add('hidden'));
    v.addEventListener('click', () => P.toggle());
    range.addEventListener('input', () => { V.drag = true; whole(); v.currentTime = range.value / 1000 * (P.duration || 0); });
    range.addEventListener('change', () => { V.drag = false; range.blur(); });
    ov.addEventListener('click', (e) => {
      const c = e.target.closest('[data-pc]'); if (c) return playClip(c.dataset.pc);
      const b = e.target.closest('[data-v]'); if (!b) return;
      const a = b.dataset.v;
      if (a === 'close') return close();
      if (a === 'play') return P.toggle();
      if (a === 'whole') { whole(); return P.play(); }
      if (a === 'rate') { const rs = [1, 1.5, 2, 0.5]; const r = rs[(rs.indexOf(v.playbackRate) + 1) % rs.length]; P.rate(r); b.textContent = r + 'x'; return; }
      const s = { b10: -10, b5: -5, f5: 5, f10: 10 }[a];
      if (s) { if (V.cid) P.scrubBy(s, { clampToRange: true }); else P.skip(s); }
    });
  }
  /** 見ていた位置を覚える（分析タブと同じもの） */
  function keep() { if (V && V.gameId && !V.cid && V.P.time > 1) { V.saved = V.P.time; setGamePref(V.gameId, { lastPos: V.P.time }); } }
  /** クリップだけの再生をやめて、試合を通しで見る */
  function whole() { if (!V.cid) return; V.cid = ''; V.P.clearRange(); list(); }
  async function playClip(id) {
    const c = get('clips', id); if (!c) return;
    keep(); V.cid = id; list();
    await V.P.playRange(c.gameId, c.start, c.end);
  }
  function list() {
    const cs = S.db.clips.filter((c) => c.gameId === V.gameId).sort((a, b) => a.start - b.start);
    V.ov.querySelector('.phv-l').innerHTML = `<div class="ph">この試合のクリップ <small>${cs.length}本</small><div class="hspacer"></div>${V.cid ? '<button class="btn xs sec" data-v="whole">続きから試合を見る</button>' : ''}</div>`
      + (cs.map((c) => `<button class="phv-i${c.id === V.cid ? ' on' : ''}" data-pc="${c.id}"><i class="dot" style="background:${esc(clipColor(c))}"></i><span><b>${esc(clipTitle(c))} ${pubBadge('clip', c, { compact: true })}</b>${c.note ? `<small>${esc(c.note)}</small>` : ''}</span><em class="mono">${fmtTime(c.start)}</em></button>`).join('')
        || '<p class="muted small">この試合のクリップはまだありません。</p>');
  }
  async function openGame(id, t) {
    const g = game(id); if (!g) return;
    if (!V) build();
    V.gameId = id; V.cid = ''; V.P.clearRange();
    V.ov.classList.remove('hidden');
    V.ov.querySelector('.phv-t').textContent = g.title || '';
    list();
    let at = t != null ? t : gamePref(id).lastPos || 0;
    const cut = V.P.cutAt(at); if (cut && cut.e < g.duration - 0.2) at = cut.e;
    V.saved = at;
    const auto = Player.autoplayOk();
    if (!(await V.P.load(id, at, auto))) { const m = V.ov.querySelector('.vmsg'); m.innerHTML = playErrorHtml(g); m.classList.remove('hidden'); } else if (!auto) V.P.offerPlay();
  }
  function close() { if (!V || V.ov.classList.contains('hidden')) return; keep(); V.ov.classList.add('hidden'); V.P.unload(); V.gameId = ''; V.cid = ''; }

  window.KFRPhone = { openGame, close };
  window.KFR_PHONE = MQ.matches;
  document.documentElement.classList.toggle('phone', MQ.matches);
})();

/* kfr-build:2.27.0-web-20261229-114353 */

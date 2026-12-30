/*
 * プレーボードの図を「見るだけ」で動かす部品（再生・コマ送り・速さ・フレームのメモ）。
 * プレーブックと選手サイト（webapp/p.js。必要なときだけ読む）で同じものを使う。
 * 古いスマホでも読めるように ES5 で書く。C: KFRPlayCore、D: KFRPlayDraw、board: C.toBoard の { settings, data }
 */
(function (root) {
  'use strict';
  var HOLD = 0.35; // フレームごとに止まる長さ（秒）。src/playboard.js と同じ

  function make(C, D, board, opt) {
    opt = opt || {};
    var settings = board.settings, steps = board.data.steps, last = steps[steps.length - 1], n = steps.length;
    // 最後のフレームに線があれば、その動きも見せる（プレーボードと同じ）
    var data = last.arrows && last.arrows.length ? Object.assign({}, board.data, { steps: steps.concat([C.advanceStep(last, '')]) }) : board.data;
    var end = data.steps.length - 1, p = 0, hold = 0, raf = 0, prev = 0, speed = 1, told = false;
    var el = document.createElement('div');
    el.className = 'pv';
    if (!end) el.setAttribute('data-pv-static', '1');
    el.innerHTML = '<canvas class="pv-cv" aria-label="プレーの図"></canvas>' +
      '<input type="range" class="pv-seek" min="0" max="' + (end || 1) + '" step="0.01" value="0" aria-label="再生位置">' +
      '<div class="pv-ctl"><button type="button" data-pv="back" title="前のフレーム">◀ コマ</button><button type="button" data-pv="play" title="再生・停止" aria-pressed="false">▶ 再生</button><button type="button" data-pv="next" title="次のフレーム">コマ ▶</button>' +
      '<select data-pv="speed" aria-label="速さ"><option value="0.5">0.5x</option><option value="1" selected>1x</option><option value="2">2x</option></select><span class="pv-n"></span></div>' +
      '<p class="pv-memo"></p>';
    var q = function (s) { return el.querySelector(s); };
    var cv = q('canvas'), seek = q('.pv-seek'), btn = q('[data-pv="play"]'), memo = q('.pv-memo'), count = q('.pv-n');
    function draw() {
      var i = Math.min(n - 1, Math.floor(p));
      D.renderToCanvas(C.sceneAt(data, p), settings, settings.region === 'full' ? 700 : 1100, {}, cv);
      count.textContent = (i + 1) + ' / ' + n;
      memo.textContent = steps[i].notes || '';
      memo.setAttribute('data-frame', String(i + 1));
      btn.textContent = raf ? '■ 停止' : '▶ 再生';
      btn.setAttribute('aria-pressed', raf ? 'true' : 'false');
      if (btn.classList) btn.classList.toggle('on', !!raf);
      if (seek && end) seek.value = String(p);
      q('[data-pv="back"]').disabled = p <= 0;
      q('[data-pv="next"]').disabled = p >= end;
    }
    function done() { if (!told) { told = true; if (opt.onEnd) opt.onEnd(); } }
    function stop() { if (raf) { cancelAnimationFrame(raf); raf = 0; } draw(); }
    function tick(now) {
      if (!document.documentElement.contains(el)) { raf = 0; return; } // 画面からなくなったら止める（「見た」にしない）
      var dt = Math.max(0, Math.min(0.1, (now - prev) / 1000)) * speed; prev = now;
      if (hold > 0) {
        hold -= dt;
        if (hold <= 0 && p >= end) { stop(); return done(); }
      } else {
        var i = Math.floor(p), np = p + dt / C.transitionSeconds(data.steps[i]);
        if (np >= i + 1) { p = i + 1; hold = p >= end ? HOLD * 2 : HOLD; } else p = np;
      }
      raf = requestAnimationFrame(tick);
      draw();
    }
    function play() {
      if (!end) return;
      if (p >= end) p = 0;
      hold = 0; prev = performance.now(); raf = requestAnimationFrame(tick); draw();
    }
    function toggle() { if (!end) return; if (raf) stop(); else play(); }
    function step(d) { p = Math.max(0, Math.min(end, d > 0 ? Math.floor(p) + 1 : Math.ceil(p) - 1)); stop(); }
    function onSeek() {
      if (!end) return;
      var v = parseFloat(seek.value);
      if (isNaN(v)) return;
      p = Math.max(0, Math.min(end, v));
      stop();
    }
    el.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-pv]') : null;
      if (e.target === cv) return toggle();
      if (!b) return;
      var a = b.getAttribute('data-pv');
      if (a === 'play') toggle(); else if (a === 'back') step(-1); else if (a === 'next') step(1);
    });
    seek.addEventListener('input', onSeek);
    seek.addEventListener('change', onSeek);
    q('select').addEventListener('change', function (e) { speed = +e.target.value || 1; e.target.blur(); });
    if (!end) { seek.style.display = 'none'; q('.pv-ctl').style.display = 'none'; }
    draw();
    if (!end) setTimeout(done, 0); // 動きのない図は、開いたら「見た」
    return { el: el, play: play, stop: stop, toggle: toggle, step: step };
  }

  var KFRPlayView = { make: make };
  if (typeof module === 'object' && module.exports) module.exports = KFRPlayView; else root.KFRPlayView = KFRPlayView;
})(typeof window !== 'undefined' ? window : this);

/* kfr-build:2.33.0-web-20261230-210344 */

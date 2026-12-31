'use strict';
/**
 * Web 版（iPad）の指の操作。Mac 版のトラックパッド操作（ホイール）に置き換えて、同じ処理を使う。
 *  - 映像の上を 1 本指で左右になぞる → 前後に動く（Mac の 2 本指の横移動と同じ）
 *  - タイムラインを 1 本指で左右になぞる → 表示を左右に動かす。2 本指でつまむ → 拡大・縮小
 *  - 軽く触る（タップ）は今まで通り（映像は再生/停止、タイムラインは移動・選択）
 */
(() => {
  const SLOP = 8; // これより小さい動きはタップとみなす
  let g = null;

  const wheel = (target, x, y, init) => target.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: x, clientY: y, deltaMode: 0, ...init }));
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);

  document.addEventListener('touchstart', (e) => {
    if (e.target.closest('.mke-svg.on')) { g = null; return; } // 止める印の描画中は映像スクラブにしない
    const area = e.target.closest('.vwrap, .tl-scroll, .zv-video');
    if (!area) { g = null; return; }
    const t = e.touches;
    g = { area, target: area.matches('.tl-scroll') ? area.querySelector('canvas') || area : area, x: t[0].clientX, y: t[0].clientY, lx: t[0].clientX, moved: false, pinch: t.length === 2 ? dist(t) : 0 };
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!g) return;
    const t = e.touches;
    if (t.length === 2 && g.area.matches('.tl-scroll')) {
      const d = dist(t);
      if (!g.pinch) { g.pinch = d; return; }
      const cx = (t[0].clientX + t[1].clientX) / 2, cy = (t[0].clientY + t[1].clientY) / 2;
      wheel(g.target, cx, cy, { deltaY: (g.pinch - d) * 2, ctrlKey: true }); // 広げる = 拡大
      g.pinch = d; g.moved = true;
      e.preventDefault();
      return;
    }
    if (t.length !== 1) return;
    const dx = t[0].clientX - g.lx;
    if (!g.moved && Math.abs(t[0].clientX - g.x) < SLOP) return;
    if (!g.moved && Math.abs(t[0].clientY - g.y) > Math.abs(t[0].clientX - g.x)) { g = null; return; } // 縦の動きは画面のスクロール
    g.moved = true;
    g.lx = t[0].clientX;
    // ナチュラルなスクロールと同じ向き: 指を右へ → 進む（タイムラインは表示が右へ流れる）
    wheel(g.target, t[0].clientX, t[0].clientY, { deltaX: -dx * (g.area.matches('.tl-scroll') ? 1 : 1.6) });
    e.preventDefault();
  }, { passive: false });

  // ---- 長押し: 指では右クリックと ⌘ クリックができないので、置き換える（押したまま0.5秒、動かさずに離す）
  //   プレイリストのブロック・行の名前 → 右クリックのメニュー（行の色・別の行へ移す）
  //   クリップの一覧・「この試合のクリップ」 → 選択を足す・外す（⌘ クリックと同じ）
  let h = null;
  document.addEventListener('touchstart', (e) => {
    const t = e.touches[0], el = e.target;
    h = e.touches.length === 1 && el.closest('.blk, .prow .c-name, .prow .c-num, #clGrid .ccard, .crow') ? { el, x: t.clientX, y: t.clientY, at: Date.now() } : null;
    // 押している間に「長押し中」と分かる手応え（0.5秒たつと印が付く）
    if (h) { const pe = h.el.closest('.blk, .ccard, .crow, .prow .c-name, .prow .c-num'); h.mark = pe; h.timer = setTimeout(() => { if (h && h.mark === pe && pe) pe.classList.add('longpress'); }, 480); }
  }, { passive: true });
  const clearLP = () => { if (h && h.timer) clearTimeout(h.timer); if (h && h.mark) h.mark.classList.remove('longpress'); };
  document.addEventListener('touchmove', (e) => { const t = e.touches[0]; if (h && Math.hypot(t.clientX - h.x, t.clientY - h.y) > SLOP) { clearLP(); h = null; } }, { passive: true });
  document.addEventListener('touchcancel', () => { clearLP(); h = null; }, { passive: true }); // ドラッグが始まったとき
  document.addEventListener('dragstart', () => { clearLP(); h = null; });
  document.addEventListener('touchend', (e) => {
    clearLP();
    const p = h; h = null;
    if (!p || Date.now() - p.at < 500 || window.KFR_PHONE) return;
    e.preventDefault(); // 離したときの「タップ」にしない
    const init = { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y };
    if (p.el.closest('.blk, .prow')) p.el.dispatchEvent(new MouseEvent('contextmenu', { ...init, button: 2 }));
    else p.el.dispatchEvent(new MouseEvent('click', { ...init, metaKey: true }));
  }, { passive: false });

  // ---- パソコンの Safari: トラックパッドのピンチは gesturechange で届く。タイムラインの拡大・縮小に置き換え、ページは拡大しない
  if ('GestureEvent' in window && !('ontouchstart' in window)) {
    let last = 1;
    document.addEventListener('gesturestart', (e) => { last = 1; e.preventDefault(); }, { passive: false });
    document.addEventListener('gesturechange', (e) => {
      e.preventDefault();
      const a = e.target.closest && e.target.closest('.tl-scroll');
      if (a) wheel(a.querySelector('canvas') || a, e.clientX, e.clientY, { deltaY: -Math.log(e.scale / last) * 180, ctrlKey: true });
      last = e.scale;
    }, { passive: false });
  }

  document.addEventListener('touchend', (e) => {
    if (g && g.moved) {
      // なぞった後の「タップ」扱い（再生/停止など）を止める
      const stop = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
      document.addEventListener('click', stop, { capture: true, once: true });
      setTimeout(() => document.removeEventListener('click', stop, { capture: true }), 400);
    }
    if (!e.touches.length) g = null;
  }, { passive: true });
})();

/* kfr-build:2.37.0-web-20261231-225931 */

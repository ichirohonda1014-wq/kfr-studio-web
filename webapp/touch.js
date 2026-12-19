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

/* kfr-build:2.3.0-web-20261219-1025 */

'use strict';
/*
 * 止める印（クリップの好きな時刻に置く「コーチのコメント・描画」）。
 *   clips.marks = [{ id, t, text, shapes: [{ k: 'arrow'|'circle'|'spot', c: 色, x1, y1, x2, y2 }] }]
 *     t は clips.start・end と同じ物差し（試合映像の秒。アップロードしたクリップはそのファイルの秒）
 *     図形の座標は映像に対する割合（0〜1）。画面の大きさ・スマホの向きが変わってもずれない
 *   決まり: 書けるのはコーチ・管理者だけ（src/merge.js COACH_FIELDS）。
 *   再生: 「⏸ 止める」がオンなら、再生中にその時刻を通ったときに止まり、押すまで止まったまま（コメントは小さく、描画は映像の上に）。
 *         オフなら止まらない（コメントだけ一瞬小さく出す。描画は出さない）。最初はオン。端末ごとに覚える。
 *         止まるのは「再生中に通ったとき」だけ。シークで飛び越えたときは止まらない。巻き戻して再生し直すとまた止まる。
 * 選手ページ（webapp/p.js）はほかのファイルを読まないので、同じ描き方・止め方を p.js にも書いてある（直すときは両方）。
 * このファイルの前半（データの整え方・SVG）は自動テストでも使う。後半（attachMarks）は画面だけ。
 */
(function (root) {
  const COLORS = ['#ffd400', '#ff4d4d', '#4dd2ff', '#ffffff'];
  const COLOR_NAMES = { '#ffd400': '黄', '#ff4d4d': '赤', '#4dd2ff': '水色', '#ffffff': '白' };
  const KINDS = { arrow: '矢印', circle: '丸', spot: 'スポットライト' };
  const TOOL_HINTS = {
    arrow: '映像の上をドラッグして矢印を引きます',
    circle: '中心から外側へドラッグして丸を描きます',
    spot: '中心から外側へドラッグして周りを暗くします',
  };
  const MAX_TEXT = 300;
  const num = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
  const r4 = (x) => Math.round(Math.min(1.5, Math.max(-0.5, num(x))) * 10000) / 10000;

  /** 図形を整える（形・色・座標が正しいものだけ） */
  function cleanShape(s) {
    if (!s || !KINDS[s.k]) return null;
    const o = { k: s.k, c: COLORS.includes(s.c) ? s.c : COLORS[0], x1: r4(s.x1), y1: r4(s.y1), x2: r4(s.x2), y2: r4(s.y2) };
    if (Math.hypot(o.x2 - o.x1, o.y2 - o.y1) < 0.005) return null; // 点だけ（押しただけ）は図形にしない
    return o;
  }
  /** 印を整える（時刻順。コメントも図形もない印は捨てる） */
  function cleanMarks(marks) {
    return (Array.isArray(marks) ? marks : []).map((m) => {
      if (!m || !Number.isFinite(+m.t)) return null;
      const shapes = (Array.isArray(m.shapes) ? m.shapes : []).map(cleanShape).filter(Boolean);
      const text = String(m.text || '').trim().slice(0, MAX_TEXT);
      if (!text && !shapes.length) return null;
      return { id: String(m.id || '') || `m${Math.round(+m.t * 1000)}`, t: Math.round(+m.t * 1000) / 1000, text, shapes };
    }).filter(Boolean).sort((a, b) => a.t - b.t);
  }
  /** クリップの範囲の中の印だけ（端は少し外す。範囲を縮めて外に出た印は消さずに残すが、再生では使わない） */
  function marksIn(clip, { base = 0 } = {}) {
    if (!clip) return [];
    const s = num(clip.start), e = num(clip.end, s);
    return cleanMarks(clip.marks).filter((m) => m.t > s + 0.05 && m.t < e - 0.05).map((m) => ({ ...m, t: Math.round((m.t - base) * 1000) / 1000 }));
  }
  /** 選手ページに載せる形（id は要らない）。cut（切り出したファイル）なら、ファイルの0秒＝クリップの開始 */
  function forShare(clip, cut) {
    return marksIn(clip, { base: cut ? num(clip.start) : 0 }).map((m) => ({ t: m.t, ...(m.text ? { text: m.text } : {}), ...(m.shapes.length ? { shapes: m.shapes } : {}) }));
  }
  /** 再生中に prev → cur と進んだときに通った印（飛び越え・巻き戻しは数えない） */
  function crossed(marks, prev, cur) {
    if (!(cur > prev) || cur - prev > 0.75) return null;
    return (marks || []).find((m) => m.t > prev && m.t <= cur) || null;
  }

  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
  const attr = (s) => String(s).replace(/[&<>"]/g, (c) => ESC[c]);
  /** 図形を SVG の中身にする（w×h は映像の実寸。viewBox を同じにして preserveAspectRatio="xMidYMid meet" で重ねる） */
  function shapesSvg(shapes, w, h, uid = 'm') {
    const sw = Math.max(2, w * 0.007);
    const P = (s) => ({ x1: s.x1 * w, y1: s.y1 * h, x2: s.x2 * w, y2: s.y2 * h });
    const R = (p) => Math.hypot(p.x2 - p.x1, p.y2 - p.y1);
    const f = (n) => Math.round(n * 10) / 10;
    let out = '';
    const spots = (shapes || []).filter((s) => s.k === 'spot');
    if (spots.length) {
      const id = `kfr-spot-${uid}`;
      out += `<defs><mask id="${id}"><rect x="0" y="0" width="${w}" height="${h}" fill="#fff"/>${spots.map((s) => { const p = P(s); return `<circle cx="${f(p.x1)}" cy="${f(p.y1)}" r="${f(R(p))}" fill="#000"/>`; }).join('')}</mask></defs>`
        + `<rect x="0" y="0" width="${w}" height="${h}" fill="#000" opacity="0.6" mask="url(#${id})"/>`;
    }
    for (const s of shapes || []) {
      const p = P(s), c = attr(s.c || COLORS[0]);
      if (s.k === 'spot') { out += `<circle cx="${f(p.x1)}" cy="${f(p.y1)}" r="${f(R(p))}" fill="none" stroke="${c}" stroke-width="${f(sw * 0.5)}"/>`; continue; }
      if (s.k === 'circle') { out += `<circle cx="${f(p.x1)}" cy="${f(p.y1)}" r="${f(R(p))}" fill="none" stroke="${c}" stroke-width="${f(sw)}"/>`; continue; }
      const ang = Math.atan2(p.y2 - p.y1, p.x2 - p.x1);
      const head = Math.max(sw * 3.2, w * 0.025);
      const bx = p.x2 - Math.cos(ang) * head * 0.8, by = p.y2 - Math.sin(ang) * head * 0.8;
      const lx = p.x2 - Math.cos(ang - 0.45) * head, ly = p.y2 - Math.sin(ang - 0.45) * head;
      const rx = p.x2 - Math.cos(ang + 0.45) * head, ry = p.y2 - Math.sin(ang + 0.45) * head;
      out += `<line x1="${f(p.x1)}" y1="${f(p.y1)}" x2="${f(bx)}" y2="${f(by)}" stroke="${c}" stroke-width="${f(sw)}" stroke-linecap="round"/>`
        + `<polygon points="${f(p.x2)},${f(p.y2)} ${f(lx)},${f(ly)} ${f(rx)},${f(ry)}" fill="${c}"/>`;
    }
    return out;
  }

  // ------------------------------------------------------------ 画面: 再生中に止める（アプリの中のプレイヤー用）
  const STOP_KEY = 'kfr.markStop';
  function stopOn() { try { return localStorage.getItem(STOP_KEY) !== '0'; } catch (_) { return true; } }
  function setStopOn(on) { try { localStorage.setItem(STOP_KEY, on ? '1' : '0'); } catch (_) {} document.querySelectorAll('.mk-stop').forEach((b) => { b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }); }

  /**
   * プレイヤー（src/player.js の Player）に止める印を付ける。
   *   wrap: 映像を包む要素（.vwrap）。getMarks: () => 今のクリップの印（Player と同じ物差しの秒）
   */
  function attachMarks(player, wrap, getMarks) {
    const v = player.v;
    let prev = v.currentTime || 0, hideT = 0, n = 0;
    const ov = document.createElement('div'); ov.className = 'mk-ov hidden';
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'mk-stop'; btn.title = 'オン: コーチの印のところで止まる（押すと再開）／オフ: 止まらない';
    btn.innerHTML = '⏸ 止める'; btn.classList.toggle('on', stopOn()); btn.setAttribute('aria-pressed', String(stopOn()));
    btn.addEventListener('click', (e) => { e.stopPropagation(); setStopOn(!stopOn()); btn.blur(); if (!stopOn() && !v.paused) hide(); });
    wrap.appendChild(ov); wrap.appendChild(btn);
    const hide = () => { clearTimeout(hideT); ov.classList.add('hidden'); ov.innerHTML = ''; };
    const show = (m, stopped) => {
      const w = v.videoWidth || 1600, h = v.videoHeight || 900;
      ov.innerHTML = (stopped && m.shapes.length ? `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet" aria-hidden="true">${shapesSvg(m.shapes, w, h, `a${++n}`)}</svg>` : '')
        + (m.text ? `<div class="mk-text">${attr(m.text)}</div>` : '')
        + (stopped ? '<button type="button" class="mk-go">▶ 続ける</button>' : '');
      ov.classList.remove('hidden');
      const go = ov.querySelector('.mk-go'); if (go) go.addEventListener('click', (e) => { e.stopPropagation(); player.play(); });
      clearTimeout(hideT); if (!stopped) hideT = setTimeout(hide, 2500);
    };
    const check = () => {
      const t = v.currentTime;
      if (!v.paused && !v.seeking && !v.webkitDisplayingFullscreen) {
        const m = crossed(getMarks() || [], prev, t);
        if (m) {
          if (stopOn()) { player.pause(); show(m, true); } else if (m.text) show(m, false);
        }
      }
      prev = t;
    };
    const frame = () => { check(); if (!v.paused && v.requestVideoFrameCallback) v.requestVideoFrameCallback(frame); };
    v.addEventListener('play', () => { hide(); prev = v.currentTime; if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(frame); });
    v.addEventListener('timeupdate', check);
    v.addEventListener('seeking', hide); // 別の場面へ動かしたら消す
    v.addEventListener('seeked', () => { prev = v.currentTime; });
    v.addEventListener('emptied', hide);
    const sync = () => btn.classList.toggle('hidden', !(getMarks() || []).length); // 印のないクリップでは出さない
    v.addEventListener('loadedmetadata', sync); v.addEventListener('play', sync); v.addEventListener('seeked', sync);
    sync();
    return { hide, sync };
  }

  const KFRMarks = { COLORS, COLOR_NAMES, KINDS, TOOL_HINTS, MAX_TEXT, cleanShape, cleanMarks, marksIn, forShare, crossed, shapesSvg, stopOn, setStopOn, attachMarks };
  if (typeof module === 'object' && module.exports) module.exports = KFRMarks;
  else root.KFRMarks = KFRMarks;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.39.0-web-20270102-195546 */

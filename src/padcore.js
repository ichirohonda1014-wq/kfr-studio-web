'use strict';
/*
 * 分析タブの「ボタンの配置」の、画面に関係しない部分（画面と自動テストで共有）。
 * 配置（コレクション panels）は、コード・チーム・ラベルのボタンをどこにどう置くかだけを持つ。
 * コード・ラベルそのもの（名前・キー・作り方）は今までどおり codes / labels にあり、ここでは番号（ref）で指すだけ。
 *   items: [{ id, t: 'code'|'label'|'text', ref, x, y, w, h, color?, fg?, fs?, fill?, name?, stop? }]
 *   x, y, w, h … 広い面の上の位置と大きさ（1 = 表示 100% での1ピクセル）。マス目はなく、どこにでも置ける
 *   ref   … コードの番号・'team:A'/'team:B'・ラベルの番号
 *   stop  … 押したとき、記録中のほかのボタンを終わらせるか（なし = 同時に記録する／'all' = 全部／[ref…] = 選んだものだけ）
 */
(function (root) {
  const MAX_W = 3000, MAX_H = 2000; // 面の大きさ
  const MIN_W = 20, MIN_H = 14;     // ボタンの一番小さい大きさ
  const BASE_W = 360;               // はじめの配置の幅（分析の右の欄に合わせる）
  const MAX_ITEMS = 500;
  /** 新しく置くときの大きさ */
  const SIZE = { code: [120, 54], label: [90, 36], text: [120, 22] };
  const FS = [9, 40];
  const int = (v, a, b, d) => { const n = Math.round(+v); return Number.isFinite(n) ? Math.min(b, Math.max(a, n)) : d; };
  const color = (v) => (/^#[0-9a-f]{6}$/i.test(v || '') ? v : '');

  /** 形を整える（範囲の外・おかしな色・同じボタンの2つ目を直す）。has(t, ref): 今もあるボタンか */
  function clean(items, has = () => true) {
    const seen = new Set(), out = [];
    for (const it of Array.isArray(items) ? items : []) {
      if (!it || out.length >= MAX_ITEMS || !['code', 'label', 'text'].includes(it.t)) continue;
      if (it.t !== 'text') {
        const k = it.t + ':' + it.ref;
        if (typeof it.ref !== 'string' || !it.ref || seen.has(k) || !has(it.t, it.ref)) continue;
        seen.add(k);
      }
      const w = int(it.w, MIN_W, MAX_W, SIZE[it.t][0]), h = int(it.h, MIN_H, MAX_H, SIZE[it.t][1]);
      const o = { id: String(it.id || ''), t: it.t, x: int(it.x, 0, MAX_W - w, 0), y: int(it.y, 0, MAX_H - h, 0), w, h };
      if (it.t === 'text') o.name = String(it.name || '').slice(0, 60); else o.ref = it.ref;
      if (color(it.color)) o.color = it.color;
      if (color(it.fg)) o.fg = it.fg;
      if (it.fs) o.fs = int(it.fs, FS[0], FS[1], 12);
      if (it.fill) o.fill = true;
      if (it.t === 'code') {
        if (it.stop === 'all') o.stop = 'all';
        else if (Array.isArray(it.stop)) {
          const s = [...new Set(it.stop.filter((r) => typeof r === 'string' && r !== it.ref && has('code', r)))];
          if (s.length) o.stop = s;
        }
      }
      out.push(o);
    }
    return out;
  }

  /**
   * 2人が同じ配置を直したとき: base（自分が開いたときの配置）から自分が変えた分だけを、latest（今の配置）に入れる。
   * ボタンごと・項目ごと（位置は横と縦、大きさは幅と高さで1つ）。同じ所を両方が変えていたら自分の方。自分が変えたボタンは、相手が外していても残す
   */
  function mergeItems(base, mine, latest) {
    const key = (i) => (i.t === 'text' ? 'text:' + i.id : i.t + ':' + i.ref);
    const map = (xs) => new Map(xs.map((i) => [key(i), i]));
    const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const PARTS = [['x', 'y'], ['w', 'h'], ['color'], ['fg'], ['fs'], ['fill'], ['name'], ['stop']];
    const at = (i, p) => p.map((f) => (i && i[f] !== undefined ? i[f] : null));
    const B = map(base), M = map(mine), T = map(latest);
    const out = [];
    for (const [k, m] of M) {
      const b = B.get(k), t = T.get(k);
      const touched = !b || PARTS.some((p) => !eq(at(m, p), at(b, p)));
      if (!t) { if (touched) out.push({ ...m }); continue; }
      const o = { ...t };
      for (const p of PARTS) {
        if (b && eq(at(m, p), at(b, p))) continue;
        for (const f of p) if (m[f] === undefined) delete o[f]; else o[f] = m[f];
      }
      out.push(o);
    }
    for (const [k, t] of T) if (!M.has(k) && !B.has(k)) out.push({ ...t }); // 相手が足したもの（自分が外したものは戻さない）
    return clean(out);
  }

  /**
   * 今の配置 latest に、自分の変更（base → mine）が全部残っているか。残っていれば、latest から自分の変更だけを除いた形、なければ null。
   * （同じ所を2人で直したときの知らせで使う。ボタンの並び順の違いは数えない）
   */
  function withoutMine(base, mine, latest) {
    const flat = (xs) => JSON.stringify(clean(xs).map((i) => JSON.stringify(i)).sort());
    return flat(mergeItems(base, mine, latest)) === flat(latest) ? mergeItems(mine, base, latest) : null;
  }

  /** 全部のボタンが入る大きさ */
  const sizeOf = (items) => ({ w: items.reduce((m, i) => Math.max(m, i.x + i.w), 0), h: items.reduce((m, i) => Math.max(m, i.y + i.h), 0) });
  const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  /** 重なっているボタンの id（編集の画面で知らせる） */
  function overlaps(items) {
    const s = new Set();
    items.forEach((a, i) => items.slice(i + 1).forEach((b) => { if (hit(a, b)) { s.add(a.id); s.add(b.id); } }));
    return s;
  }
  /** (x0, y0) から右・下へ順に探した、空いている場所 */
  function freeSpot(items, w, h, x0 = 0, y0 = 0, maxX = BASE_W) {
    for (let y = y0; y <= MAX_H - h; y += 10) {
      for (let x = x0; x + w <= Math.max(maxX, x0 + w); x += 10) if (x + w <= MAX_W && !items.some((i) => hit(i, { x, y, w, h }))) return { x, y };
    }
    if (maxX < MAX_W) return freeSpot(items, w, h, 0, 0, MAX_W); // 見えている幅に空きがなければ、面全体から探す
    return { x: Math.min(x0, MAX_W - w), y: Math.min(y0, MAX_H - h) };
  }
  /**
   * 近くのボタンの端にそろえる。edges: 動かしている端の位置 [..]、targets: ほかのボタンの端の位置 [..]
   * tol より近い端があれば、そこまでのずれと位置 { d, at } を返す（なければ d = 0）
   */
  function snap(edges, targets, tol) {
    let best = { d: 0, at: null }, near = tol + 1e-6;
    for (const e of edges) for (const t of targets) if (Math.abs(t - e) < near) { near = Math.abs(t - e); best = { d: t - e, at: t }; }
    return best;
  }

  /**
   * 選んだボタンをそろえる（渡した配列は変えず、変えたあとの全部を返す）。
   * how: 'left'・'right'・'top'・'bottom' 端をそろえる／'hgap'・'vgap' 横・縦の間を等しく（両端は動かさない。3個から）／'size' 1つ目の大きさにする
   */
  function arrange(items, ids, how) {
    const out = items.map((i) => ({ ...i }));
    const set = new Set(ids);
    const xs = out.filter((i) => set.has(i.id));
    if (xs.length < 2) return out;
    if (how === 'left' || how === 'top') {
      const k = how === 'left' ? 'x' : 'y', v = Math.min(...xs.map((i) => i[k]));
      for (const i of xs) i[k] = v;
    } else if (how === 'right' || how === 'bottom') {
      const [k, len] = how === 'right' ? ['x', 'w'] : ['y', 'h'];
      const end = Math.max(...xs.map((i) => i[k] + i[len]));
      for (const i of xs) i[k] = int(end - i[len], 0, (k === 'x' ? MAX_W : MAX_H) - i[len], 0);
    } else if (how === 'size') {
      const first = out.find((i) => i.id === [...set][0]) || xs[0];
      for (const i of xs) { i.w = first.w; i.h = first.h; i.x = Math.min(i.x, MAX_W - i.w); i.y = Math.min(i.y, MAX_H - i.h); }
    } else if ((how === 'hgap' || how === 'vgap') && xs.length > 2) {
      const [k, len] = how === 'hgap' ? ['x', 'w'] : ['y', 'h'];
      xs.sort((a, b) => a[k] - b[k]);
      const end = Math.max(...xs.map((i) => i[k] + i[len]));
      const gap = (end - xs[0][k] - xs.reduce((n, i) => n + i[len], 0)) / (xs.length - 1);
      let at = xs[0][k];
      for (const i of xs) { i[k] = int(at, 0, (k === 'x' ? MAX_W : MAX_H) - i[len], 0); at += i[len] + gap; }
    }
    return out;
  }

  /** はじめの配置: 標準の並びと同じ順（コード → ラベルのグループごとに見出し）。newId: 番号を作る関数 */
  function autoLayout({ codes = [], groups = [] }, newId) {
    // ボタンがとても多いと面の下からはみ出して重なるので、入りきるまで横に広げる
    let items, y;
    for (let width = BASE_W; ; width += BASE_W) {
    items = [];
    y = 0;
    const flow = (refs, t, w, h) => {
      const n = Math.floor(width / w);
      refs.forEach((ref, i) => items.push({ id: newId(), t, ref, x: (i % n) * w, y: y + Math.floor(i / n) * h, w, h }));
      y += Math.ceil(refs.length / n) * h;
    };
    flow(codes, 'code', codes.length <= 2 ? BASE_W / 2 : SIZE.code[0], SIZE.code[1]);
    for (const g of groups) {
      if (!g.labels.length) continue;
      items.push({ id: newId(), t: 'text', name: g.name, x: 0, y, w: width, h: SIZE.text[1] });
      y += SIZE.text[1];
      flow(g.labels, 'label', SIZE.label[0], SIZE.label[1]);
    }
      if (y <= MAX_H || width + BASE_W > MAX_W) return items;
    }
  }

  /** ref のボタンで記録を始めるとき、終わらせる記録（active: 記録中の ref の一覧）。決めていなければ何も終わらせない */
  function stopsFor(items, ref, active) {
    const it = (items || []).find((i) => i.t === 'code' && i.ref === ref);
    if (!it || !it.stop) return [];
    return active.filter((r) => r !== ref && (it.stop === 'all' || it.stop.includes(r)));
  }

  const KFRPadCore = { MAX_W, MAX_H, MIN_W, MIN_H, SIZE, FS, clean, mergeItems, withoutMine, sizeOf, overlaps, freeSpot, snap, arrange, autoLayout, stopsFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = KFRPadCore; else root.KFRPadCore = KFRPadCore;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.40.0-web-20270103-002049 */

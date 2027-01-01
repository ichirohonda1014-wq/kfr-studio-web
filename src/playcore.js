// プレーボードの計算（画面にもファイルにも触らない）。
// Play Board 3D の計算部分を移したもの。記録の読み書き・コマの操作・線の形・再生の位置をここで決める。
// 位置はメートル。x は 0〜15、y は 0〜28（y=0 が手前のゴールのエンドライン）。
// コマ（step）は書き換えずに新しく作り直す。再生の計算が、コマの実体ごとに結果を覚えているため。
(function (root) {
  'use strict';

  // ---- 定義 ----

  const ARROW_TYPES = ['screen', 'cut', 'dribble', 'pass', 'shot', 'handoff'];
  const ARROW_LABEL = {
    screen: 'スクリーン',
    cut: 'カット',
    dribble: 'ドリブル',
    pass: 'パス',
    shot: 'シュート',
    handoff: 'ハンドオフ',
  };

  /** 選手自身が終点へ動く種類 */
  const MOVE_TYPES = ['cut', 'dribble', 'screen'];

  /** ボールだけが動く種類 */
  const BALL_TYPES = ['pass', 'handoff', 'shot'];

  /** 選手を動かす線か（別案の線は動かさない） */
  const movesPlayer = (a) => MOVE_TYPES.includes(a.type) && !a.branch;
  const COURT_LABEL = { FIBA: 'FIBA', NBA: 'NBA', NCAA: 'NCAA', NFHS: '高校（NFHS）' };
  const REGION_LABEL = { forecourt: 'フロントコート', backcourt: 'バックコート', full: 'フルコート' };

  function defaultSettings() {
    return {
      team: '',
      season: '',
      series: '',
      author: '',
      courtType: 'FIBA',
      region: 'forecourt',
      oob: { end: false, left: false, right: false },
      contents: {
        goal: true,
        noCharge: true,
        lanes: true,
        laneMarkings: true,
        threePoint: true,
        additional: true,
        midCircle: true,
      },
      tags: [],
    };
  }

  function emptyStep(name = 'フレーム1') {
    return { name, ball: null, positions: {}, arrows: [], cones: [] };
  }

  function emptyData(mode) {
    return { mode, tokens: [], steps: [emptyStep()] };
  }
  let uidCounter = 0;

  function uid(prefix = 'a') {
    uidCounter = (uidCounter + 1) % 1000;
    return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + uidCounter;
  }

  function tokenLabel(t) {
    if (t.kind === 'O') return String(t.num);
    if (t.kind === 'X') return 'X' + t.num;
    return 'C' + (t.num > 1 ? t.num : '');
  }

  function clone(v) {
    return structuredClone(v);
  }

  // ---- 形の計算 ----

  const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
  const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
  const mul = (a, k) => ({ x: a.x * k, y: a.y * k });
  const len = (a) => Math.hypot(a.x, a.y);
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const norm = (a) => {
    const l = len(a);
    return l < 1e-9 ? { x: 1, y: 0 } : { x: a.x / l, y: a.y / l };
  };
  const perp = (a) => ({ x: -a.y, y: a.x });

  /** 曲線上の通過点から制御点を求める */
  function curveThrough(p0, p1, bend, ctrl2) {
    if (bend && ctrl2) {
      // B(1/3)=bend, B(2/3)=ctrl2 を満たす三次ベジェ
      const r1 = { x: 27 * bend.x - 8 * p0.x - p1.x, y: 27 * bend.y - 8 * p0.y - p1.y };
      const r2 = { x: 27 * ctrl2.x - p0.x - 8 * p1.x, y: 27 * ctrl2.y - p0.y - 8 * p1.y };
      const c1 = { x: (2 * r1.x - r2.x) / 18, y: (2 * r1.y - r2.y) / 18 };
      const c2 = { x: (2 * r2.x - r1.x) / 18, y: (2 * r2.y - r1.y) / 18 };
      return { p0, c1, c2, p1 };
    }
    if (bend) {
      // B(1/2)=bend を満たす二次ベジェ
      const c1 = { x: 2 * bend.x - (p0.x + p1.x) / 2, y: 2 * bend.y - (p0.y + p1.y) / 2 };
      return { p0, c1, p1 };
    }
    return { p0, p1 };
  }

  function curvePoint(c, t) {
    const u = 1 - t;
    if (c.c1 && c.c2) {
      const a = u * u * u, b = 3 * u * u * t, d = 3 * u * t * t, e = t * t * t;
      return {
        x: a * c.p0.x + b * c.c1.x + d * c.c2.x + e * c.p1.x,
        y: a * c.p0.y + b * c.c1.y + d * c.c2.y + e * c.p1.y,
      };
    }
    if (c.c1) {
      const a = u * u, b = 2 * u * t, d = t * t;
      return { x: a * c.p0.x + b * c.c1.x + d * c.p1.x, y: a * c.p0.y + b * c.c1.y + d * c.p1.y };
    }
    return lerp(c.p0, c.p1, t);
  }

  function makePoly(pts) {
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
    return { pts, cum, length: cum[cum.length - 1] };
  }

  function sampleCurve(c, n = 48) {
    if (!c.c1) return makePoly([c.p0, c.p1]);
    const pts = [];
    for (let i = 0; i <= n; i++) pts.push(curvePoint(c, i / n));
    return makePoly(pts);
  }

  function concatPolys(polys) {
    const pts = [];
    for (const p of polys) {
      for (let i = 0; i < p.pts.length; i++) {
        if (pts.length && i === 0 && dist(pts[pts.length - 1], p.pts[0]) < 1e-9) continue;
        pts.push(p.pts[i]);
      }
    }
    if (pts.length === 1) pts.push(pts[0]);
    return makePoly(pts);
  }

  /** 弧長 s の位置 */
  function pointAt(p, s) {
    if (p.length <= 1e-9) return p.pts[0];
    if (s <= 0) return p.pts[0];
    if (s >= p.length) return p.pts[p.pts.length - 1];
    let lo = 0, hi = p.cum.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (p.cum[mid] < s) lo = mid;
      else hi = mid;
    }
    const seg = p.cum[hi] - p.cum[lo];
    const t = seg < 1e-12 ? 0 : (s - p.cum[lo]) / seg;
    return lerp(p.pts[lo], p.pts[hi], t);
  }

  function tangentAt(p, s) {
    const e = Math.max(0.01, p.length * 0.01);
    const a = pointAt(p, Math.max(0, s - e));
    const b = pointAt(p, Math.min(p.length, s + e));
    return norm(sub(b, a));
  }

  /** ポリラインの区間 [s0, s1] を切り出す */
  function slicePoly(p, s0, s1) {
    const out = [pointAt(p, s0)];
    for (let i = 0; i < p.pts.length; i++) if (p.cum[i] > s0 && p.cum[i] < s1) out.push(p.pts[i]);
    out.push(pointAt(p, s1));
    return out;
  }

  function distToPoly(p, q) {
    let best = Infinity;
    for (let i = 1; i < p.pts.length; i++) best = Math.min(best, distToSeg(q, p.pts[i - 1], p.pts[i]));
    if (p.pts.length === 1) best = dist(q, p.pts[0]);
    return best;
  }

  function distToSeg(q, a, b) {
    const ab = sub(b, a);
    const l2 = ab.x * ab.x + ab.y * ab.y;
    if (l2 < 1e-12) return dist(q, a);
    let t = ((q.x - a.x) * ab.x + (q.y - a.y) * ab.y) / l2;
    t = Math.max(0, Math.min(1, t));
    return dist(q, { x: a.x + ab.x * t, y: a.y + ab.y * t });
  }

  /** 線の曲線（始点は呼び出し側が与える：選手位置 or 前の線の終点） */
  function arrowCurve(from, a) {
    return curveThrough(from, a.to, a.bend, a.ctrl2);
  }

  /** スクリーン角度 ↔ ベクトル（世界座標で (cos a, -sin a)） */
  const angleToVec = (a) => ({ x: Math.cos(a), y: -Math.sin(a) });
  const vecToAngle = (v) => Math.atan2(-v.y, v.x);
  const COURT_WIDTH = 15;
  const mirrorX = (v) => ({ x: COURT_WIDTH - v.x, y: v.y });
  const mirrorAngle = (a) => Math.PI - a;

  /** 滑らかな加速・減速 */
  function easeInOut(t) {
    const u = Math.max(0, Math.min(1, t));
    return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
  }

  // ---- 手描きの線を曲線に直す ----

  function rdp(pts, eps) {
    if (pts.length < 3) return pts.slice();
    let maxD = 0, idx = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const d = distToSeg(pts[i], pts[0], pts[pts.length - 1]);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD <= eps) return [pts[0], pts[pts.length - 1]];
    const a = rdp(pts.slice(0, idx + 1), eps);
    const b = rdp(pts.slice(idx), eps);
    return a.slice(0, -1).concat(b);
  }

  function smooth(pts, iterations = 2) {
    let p = pts;
    for (let k = 0; k < iterations; k++) {
      if (p.length < 3) return p;
      const out = [p[0]];
      for (let i = 0; i < p.length - 1; i++) {
        const a = p[i], b = p[i + 1];
        out.push({ x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y });
        out.push({ x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y });
      }
      out.push(p[p.length - 1]);
      p = out;
    }
    return p;
  }

  /** 弦からの符号付き距離 */
  function signedDev(p, a, b) {
    const l = dist(a, b) || 1;
    return ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / l;
  }

  function fitFreehand(raw) {
    if (raw.length < 2) return null;
    const start = raw[0];
    const end = raw[raw.length - 1];
    const total = makePoly(raw).length;
    if (total < 0.4) return null;
    const pts = smooth(rdp(raw, 0.08), 3);
    const poly = makePoly(pts);
    let maxPos = 0, maxNeg = 0;
    for (const p of pts) {
      const d = signedDev(p, start, end);
      maxPos = Math.max(maxPos, d);
      maxNeg = Math.min(maxNeg, d);
    }
    const isS = maxPos > 0.3 && -maxNeg > 0.3;
    if (isS) {
      return { to: end, bend: pointAt(poly, poly.length / 3), ctrl2: pointAt(poly, (poly.length * 2) / 3) };
    }
    if (Math.max(maxPos, -maxNeg) > 0.2) {
      return { to: end, bend: pointAt(poly, poly.length / 2) };
    }
    return { to: end };
  }

  // ---- コートの寸法 ----

  const COURT_W = 15;
  const HALF_L = 14;
  const FULL_L = 28;
  const GOAL_Y = 1.575;
  const GOALS = [
    { x: 7.5, y: GOAL_Y },
    { x: 7.5, y: FULL_L - GOAL_Y },
  ];

  /** トークン直径 = コート幅の1/20 */
  const TOKEN_R = COURT_W / 20 / 2;

  /** 当たり判定（見た目より広く） */
  const TOKEN_HIT_R = TOKEN_R * 1.7;
  const COURT_SPECS = {
    FIBA: { threeR: 6.75, cornerX: 6.6, laneW: 4.9, ftY: 5.8, ftR: 1.8, noChargeR: 1.25, boardY: 1.2, boardW: 1.8, rimR: 0.225, centerR: 1.8, laneMarks: [1.75, 2.6, 3.45, 4.3], throwIn: 8.325 },
    NBA: { threeR: 7.24, cornerX: 6.71, laneW: 4.88, ftY: 5.79, ftR: 1.83, noChargeR: 1.22, boardY: 1.22, boardW: 1.83, rimR: 0.23, centerR: 1.83, laneMarks: [2.13, 3.05, 3.96, 4.88], throwIn: 8.53 },
    NCAA: { threeR: 6.75, cornerX: 6.6, laneW: 3.66, ftY: 5.79, ftR: 1.83, noChargeR: 1.22, boardY: 1.22, boardW: 1.83, rimR: 0.23, centerR: 1.83, laneMarks: [2.13, 3.05, 3.96, 4.88], throwIn: 8.53 },
    NFHS: { threeR: 6.02, cornerX: 6.02, laneW: 3.66, ftY: 5.79, ftR: 1.83, noChargeR: null, boardY: 1.22, boardW: 1.83, rimR: 0.23, centerR: 1.83, laneMarks: [2.13, 3.05, 3.96, 4.88], throwIn: 8.53 },
  };
  const PAD = 0.4;
  const OOB = 1.8;

  /** Region と OOB 設定から表示範囲（世界座標）を決める */
  function viewBounds(s) {
    const x0 = s.oob.left ? -OOB : -PAD;
    const x1 = COURT_W + (s.oob.right ? OOB : PAD);
    const endPad = s.oob.end ? OOB : PAD;
    if (s.region === 'backcourt') return { x0, x1, y0: HALF_L - PAD, y1: FULL_L + endPad };
    if (s.region === 'full') return { x0, x1, y0: -endPad, y1: FULL_L + endPad };
    return { x0, x1, y0: -endPad, y1: HALF_L + PAD };
  }

  // ---- アウトオブバウンズ（BOB・SOB。2026-12-30 川野辺の指定。FastDraw の「Out of Bounds」と同じく、エンドライン・左右のサイドラインを1つずつ出し入れ） ----
  const OOB_SIDES = [['end', 'BOB', 'エンドラインの外（ベースラインからのスローイン）'], ['left', 'SOB 左', '左のサイドラインの外（サイドからのスローイン）'], ['right', 'SOB 右', '右のサイドラインの外']];

  /** 一覧などに出す短い名前（BOB・SOB）。外を出していなければ '' */
  function oobLabel(s) {
    const o = (s && s.oob) || {};
    const out = [];
    if (o.end) out.push('BOB');
    if (o.left || o.right) out.push('SOB');
    return out.join('・');
  }

  /** 表示の範囲の外にあるもの（選手・コーン・文字・エリア・線）が1つでもあるか */
  function outsideOf(step, b) {
    const out = (p) => p && (p.x < b.x0 + 0.2 - 1e-9 || p.x > b.x1 - 0.2 + 1e-9 || p.y < b.y0 + 0.2 - 1e-9 || p.y > b.y1 - 0.2 + 1e-9);
    return Object.values(step.positions).some(out) || (step.cones || []).some(out) || (step.texts || []).some(out) || (step.zones || []).some(out)
      || step.arrows.some((a) => out(a.to) || out(a.bend) || out(a.ctrl2));
  }

  /** 範囲の外にあるものを、範囲の内側の端へ寄せる（step を書き換える）。外を消したときに、見えなくならないように */
  function pullInside(step, b) {
    const c = (p) => { if (p) { p.x = Math.max(b.x0 + 0.2, Math.min(b.x1 - 0.2, p.x)); p.y = Math.max(b.y0 + 0.2, Math.min(b.y1 - 0.2, p.y)); } };
    Object.values(step.positions).forEach(c);
    (step.cones || []).forEach(c);
    (step.texts || []).forEach(c);
    (step.zones || []).forEach(c);
    for (const a of step.arrows) { c(a.to); c(a.bend); c(a.ctrl2); }
    return step;
  }

  function nearestGoal(p) {
    return p.y <= HALF_L ? GOALS[0] : GOALS[1];
  }

  // ---- コマの操作 ----

  /**
   * ボール線の解決（順番の番号どおり）。
   * 同じ順番の線は同時に動き出すので、その順番の開始時点でボールを持っている選手の線だけがボールを動かす。
   * 同じ選手の線が同じ順番に複数あるときは、描いた順で最初の1本。
   */
  function resolveBallEvents(step) {
    let holder = step.ball;
    const events = [];
    const groups = [...new Set(step.arrows.filter(isBallArrow).map((a) => a.order ?? 1))].sort((a, b) => a - b);
    for (const g of groups) {
      if (!holder) break;
      const a = step.arrows.find((x) => isBallArrow(x) && (x.order ?? 1) === g && x.tokenId === holder);
      if (!a) continue;
      const to = a.type === 'shot' ? null : a.toTokenId ?? null;
      events.push({ arrow: a, group: g, from: holder, to });
      holder = to;
    }
    return { events, final: holder };
  }

  /**
   * フレームの中のボール全部の動き（2026-12-30: 2個目以降のボールも、パス・ドリブル・シュートで動く）。
   * 1つ目はパスのボール（step.ball）、2つ目からは step.held の順。線は、使われた順にそのボールのものになり、
   * 2つのボールで同じ線を使わない。1つ目の結果は resolveBallEvents と同じ（前からのプレーの動きは変わらない）
   */
  function ballChains(step) {
    const used = new Set();
    const out = [];
    const starts = [step.ball || null, ...(step.held || [])];
    starts.forEach((start, i) => {
      if (i > 0 && (!start || starts.indexOf(start) !== i)) return; // 同じ人に2つは数えない
      const r = resolveBallEvents(i === 0 ? step : { ...step, ball: start, arrows: step.arrows.filter((a) => !used.has(a.id)) });
      for (const e of r.events) used.add(e.arrow.id);
      out.push({ start, main: i === 0, ...r });
    });
    return out;
  }

  function isBallArrow(a) {
    return a.type === 'pass' || a.type === 'handoff' || a.type === 'shot';
  }

  /** フレーム終了時のボール保持者（次の動きへ 用） */
  function ballAfterStep(step) {
    return resolveBallEvents(step).final;
  }

  /**
   * 次の動きへ: 各選手とボールがアクション終点に移った次フレームを作る。
   * Pass/Handoff/Shot では選手は残る。アクション線は引き継がない。
   */
  function advanceStep(step, name) {
    const positions = clone(step.positions);
    for (const a of step.arrows) {
      if (movesPlayer(a) && positions[a.tokenId]) positions[a.tokenId] = { ...a.to };
    }
    const next = carry(step, { name, ball: ballAfterStep(step), positions, arrows: [], cones: clone(step.cones) });
    const held = []; // 2個目以降のボールも、動いた後の人へ
    for (const c of ballChains(step)) if (!c.main && c.final && positions[c.final] && c.final !== next.ball && !held.includes(c.final)) held.push(c.final);
    if (held.length) next.held = held;
    return next;
  }

  /** 次フレームへ引き継ぐ背景。エリアは残し、そのフレーム固有の文字と説明文は引き継がない */
  function carry(from, to) {
    if (from.zones?.length) to.zones = from.zones.map((z) => ({ ...z, id: uid('z') }));
    return to;
  }

  function duplicateStep(step, name) {
    const s = clone(step);
    s.name = name;
    s.arrows = s.arrows.map((a) => ({ ...a, id: uid() }));
    if (s.texts) s.texts = s.texts.map((t) => ({ ...t, id: uid('t') }));
    if (s.zones) s.zones = s.zones.map((z) => ({ ...z, id: uid('z') }));
    return s;
  }

  function mirrorStep(step) {
    const s = clone(step);
    for (const k of Object.keys(s.positions)) s.positions[k] = mirrorX(s.positions[k]);
    s.cones = s.cones.map(mirrorX);
    if (s.texts) s.texts = s.texts.map((t) => ({ ...t, ...mirrorX(t) }));
    if (s.zones) s.zones = s.zones.map((z) => ({ ...z, ...mirrorX(z) }));
    s.arrows = s.arrows.map((a) => mirrorArrow(a));
    return s;
  }

  function mirrorArrow(a) {
    const m = { ...a, to: mirrorX(a.to) };
    if (a.bend) m.bend = mirrorX(a.bend);
    if (a.ctrl2) m.ctrl2 = mirrorX(a.ctrl2);
    if (typeof a.angle === 'number') m.angle = mirrorAngle(a.angle);
    return m;
  }

  /** そのフレームから選手を外す。その選手の線も消し、渡す相手だった線は行き先だけ残す */
  function takeOff(step, tokenId) {
    delete step.positions[tokenId];
    step.arrows = step.arrows.filter((a) => a.tokenId !== tokenId);
    for (const a of step.arrows) if (a.toTokenId === tokenId) delete a.toTokenId;
    if (step.ball === tokenId) step.ball = null;
    if (step.held) { step.held = step.held.filter((x) => x !== tokenId); if (!step.held.length) delete step.held; }
  }

  /** kind と番号のトークンを取得（無ければ作る） */
  function ensureToken(data, kind, num) {
    let t = data.tokens.find((x) => x.kind === kind && x.num === num);
    if (!t) {
      let id = kind + num;
      while (data.tokens.some((x) => x.id === id)) id = kind + num + '_' + Math.random().toString(36).slice(2, 5);
      t = { id, kind, num };
      if (kind === 'C') t.gear = 'none';
      data.tokens.push(t);
    }
    return t;
  }

  // ---- コーチとコーン（2026-12-30 川野辺の指定） ----

  /**
   * コーチの道具（左に出す）。ボールは道具に入れず「ボールを持たせる」で持たせる（右に出す）。
   * パスに使うボールは1つ（step.ball）。ほかの人がもう持っていれば、コーチには「持っているだけのボール」（step.held）を持たせる。
   * 持っているだけのボールはコーチと一緒に動くだけで、何個あってもパスと選手の動きは変わらない。
   * 前の形の gear: 'ball'（Play Board 3D から読み込んだもの）は、どのフレームでも持っているだけのボールとして扱う
   */
  const GEARS = [['none', 'なし'], ['bag', 'コンタクトバッグ'], ['stick', 'スティック']];
  const GEAR_KEYS = GEARS.map(([k]) => k);
  const NAME_MAX = 12;

  /** 次の番号のコーチを足す（data.tokens を書き換えて、足したコーチを返す） */
  function addCoach(data) {
    let n = 1;
    while (data.tokens.some((t) => t.kind === 'C' && t.num === n)) n++;
    return ensureToken(data, 'C', n);
  }

  /** そのフレームで、その人がボールを持っているか（パスのボールか、持っているだけのボール） */
  function hasBall(step, tok) {
    if (!tok) return false;
    return step.ball === tok.id || (step.held || []).includes(tok.id) || (tok.kind === 'C' && tok.gear === 'ball');
  }

  /**
   * 「ボールを持たせる／外す」。持っていれば外す。だれもパスのボールを持っていなければパスのボールを持たせる。
   * もうほかの人が持っているとき: コーチには持っているだけのボールを足し、選手にはパスのボールを移す（今までどおり）
   */
  function toggleBall(step, tokens, id) {
    const tok = tokens.find((t) => t.id === id);
    const held = step.held || [];
    if (step.ball === id) step.ball = null;
    else if (held.includes(id)) step.held = held.filter((x) => x !== id);
    else if (!step.ball || !step.positions[step.ball] || !tok || tok.kind !== 'C') step.ball = id;
    else step.held = [...held, id];
    if (step.held && !step.held.length) delete step.held;
  }

  /** コーチの名前・持ち物を変えた tokens（新しい配列）。名前は前後の空白を除いて12文字まで */
  function setCoach(tokens, id, { label, gear } = {}) {
    return tokens.map((t) => {
      if (t.id !== id || t.kind !== 'C') return t;
      const n = { ...t };
      if (label !== undefined) { const v = String(label).trim().slice(0, NAME_MAX); if (v) n.label = v; else delete n.label; }
      if (gear !== undefined) n.gear = GEAR_KEYS.includes(gear) ? gear : 'none';
      return n;
    });
  }

  /** コートの中の空いている所（ほかの選手・コーチ・コーンから離れた所）。置くときの最初の場所 */
  function freeSpot(step, settings, near) {
    const b = viewBounds(settings);
    const taken = [...Object.values(step.positions), ...(step.cones || [])];
    const base = near || { x: COURT_W / 2, y: b.y0 + (b.y1 - b.y0) * 0.55 };
    for (let r = 0; r < 8; r++) {
      for (let k = 0; k < Math.max(1, r * 6); k++) {
        const a = (k / Math.max(1, r * 6)) * Math.PI * 2;
        const p = { x: Math.max(0.5, Math.min(COURT_W - 0.5, base.x + Math.cos(a) * r * 0.9)), y: Math.max(b.y0 + 0.5, Math.min(b.y1 - 0.5, base.y + Math.sin(a) * r * 0.9)) };
        if (taken.every((q) => dist(p, q) > 0.8)) return p;
      }
    }
    return { ...base };
  }

  /** コーチをこのプレーから消す: tokens から外し、どのフレームでも外す（線・ボールも） */
  function removeToken(data, id) {
    data.tokens = data.tokens.filter((t) => t.id !== id);
    for (const s of data.steps) if (s.positions[id] || s.ball === id || s.arrows.some((a) => a.tokenId === id || a.toTokenId === id)) takeOff(s, id);
  }

  function shotTarget(from) {
    return { ...nearestGoal(from) };
  }

  /** 選手の、最後の移動の線の終点（無ければ null） */
  function moveEnd(step, tokenId) {
    const mine = step.arrows.filter((a) => a.tokenId === tokenId && movesPlayer(a));
    return mine.length ? mine[mine.length - 1].to : null;
  }

  /** 選手（か、その移動の終点）が動いたとき、そこへ渡している線の行き先も付いて行かせる */
  function follow(step, tokenId, from, to) {
    for (const a of step.arrows) if (a.toTokenId === tokenId && dist(a.to, from) < 0.02) a.to = { ...to };
  }

  /** パス・ハンドオフの行き先を、近くの選手（か、その選手の移動の終点）に合わせる */
  function snapReceiver(step, a) {
    delete a.toTokenId;
    if (a.type !== 'pass' && a.type !== 'handoff') return;
    let best = null, bd = TOKEN_HIT_R;
    for (const id of Object.keys(step.positions)) {
      if (id === a.tokenId) continue;
      for (const p of [step.positions[id], moveEnd(step, id)]) {
        const d = p ? dist(p, a.to) : Infinity;
        if (d <= bd) { bd = d; best = { id, p }; }
      }
    }
    if (best) { a.toTokenId = best.id; a.to = { ...best.p }; }
  }

  // ---- 線の種類を自動で決める・後から変える（2026-12-30 川野辺の指定） ----

  /** その選手が、このフレームの今描いてある線を全部終えた時点で、パスのボールを持っているか */
  function holdsAtEnd(step, tokenId) {
    return ballChains(step).some((c) => c.final === tokenId);
  }

  /** 終点の近くにいる、ほかの選手（か、その選手の移動の終点）。いなければ null */
  function receiverNear(step, tokenId, to) {
    let best = null, bd = TOKEN_HIT_R;
    for (const id of Object.keys(step.positions)) {
      if (id === tokenId) continue;
      for (const p of [step.positions[id], moveEnd(step, id)]) {
        const d = p ? dist(p, to) : Infinity;
        if (d <= bd) { bd = d; best = id; }
      }
    }
    return best;
  }

  /**
   * なぞった線の種類を決める。ボールを持っている選手: 終点がほかの選手の上ならパス、空いている所ならドリブル。
   * 持っていない選手: カット。違えば、描いた後のメニューか右クリックで変える
   */
  function autoType(step, tokenId, to) {
    if (!holdsAtEnd(step, tokenId)) return 'cut';
    return to && receiverNear(step, tokenId, to) ? 'pass' : 'dribble';
  }

  /**
   * 線の種類を変える（step を書き換える）。合わない印（渡す相手・壁の向き・移動の後から・順番）は付け直す。
   * 移動の線 → ボールの線にしたとき、その前に同じ選手の移動があれば、移動の終点から出す
   */
  function retype(step, arrowId, type) {
    const i = step.arrows.findIndex((a) => a.id === arrowId);
    if (i < 0 || !ARROW_TYPES.includes(type)) return null;
    const a = step.arrows[i], was = a.type;
    if (was === type) return a;
    a.type = type;
    delete a.angle;
    const before = step.arrows.slice(0, i).some((x) => x.tokenId === a.tokenId && movesPlayer(x));
    if (movesPlayer(a)) delete a.afterMove;
    else if (MOVE_TYPES.includes(was) && before) a.afterMove = true;
    if (isBallArrow(a)) {
      if (!isBallArrow({ type: was })) {
        const rest = { ...step, arrows: step.arrows.filter((x) => x !== a) };
        const n = ballOrder(rest, a.tokenId);
        if (n) a.order = n; else delete a.order;
      }
    }
    const g = () => arrowGeoms(step.arrows, step.positions).find((x) => x.arrow === a);
    if (type === 'shot') { a.to = shotTarget(g().from); delete a.bend; delete a.ctrl2; }
    snapReceiver(step, a);
    if (type === 'screen') { const x = g(); a.angle = vecToAngle(tangentAt(x.poly, x.poly.length)); }
    return a;
  }

  /** 描いた選手が、前の線でボールを受け取っているなら、その次の順番。ちがえば undefined（順番なし） */
  function ballOrder(step, tokenId) {
    const chains = ballChains(step);
    const events = chains.flatMap((c) => c.events);
    if (chains.some((c) => c.start === tokenId) && !events.some((e) => e.from === tokenId)) return undefined;
    const got = events.filter((e) => e.to === tokenId).sort((a, b) => a.group - b.group);
    return got.length ? got[got.length - 1].group + 1 : undefined;
  }

  /**
   * 選手から線を1本足す。shape は fitFreehand の結果 {to, bend?, ctrl2?}（シュートは行き先が決まっているので不要）。
   * 移動の線は、すでに動いている選手ならその終点から続く。afterMove はボールの線を移動の終点から出すとき。
   */
  function addLine(step, tokenId, type, shape, { color, afterMove = false } = {}) {
    const from = (movesPlayer({ type }) || afterMove ? moveEnd(step, tokenId) : null) ?? step.positions[tokenId];
    if (!from) return null;
    const a = { id: uid(), tokenId, type, to: { ...(type === 'shot' ? shotTarget(from) : shape.to) } };
    if (type !== 'shot') for (const k of ['bend', 'ctrl2']) if (shape[k]) a[k] = { ...shape[k] };
    if (color) a.color = color;
    if (isBallArrow(a)) {
      if (afterMove) a.afterMove = true;
      const n = ballOrder(step, tokenId);
      if (n) a.order = n;
    }
    snapReceiver(step, a);
    step.arrows.push(a);
    if (type === 'screen') {
      const g = arrowGeoms(step.arrows, step.positions).find((x) => x.arrow === a);
      a.angle = vecToAngle(tangentAt(g.poly, g.poly.length));
    }
    return a;
  }

  // ---- 1コマの場面 ----

  const BALL_OFFSET = { x: 0.34, y: -0.34 };
  // 空のときは、いつも同じ配列を返す（作り直さない）
  const NO_TEXTS = [];
  const NO_ZONES = [];
  const NO_HELD = [];
  const marksOf = (step) => ({ texts: step.texts ?? NO_TEXTS, zones: step.zones ?? NO_ZONES });

  /** 静止フレームのシーン */
  function sceneFromStep(data, idx) {
    const step = data.steps[Math.max(0, Math.min(idx, data.steps.length - 1))];
    const tokens = [];
    for (const tok of data.tokens) {
      const pos = step.positions[tok.id];
      if (pos) tokens.push({ tok, pos });
    }
    const holder = step.ball ? step.positions[step.ball] : undefined;
    return {
      tokens,
      ball: holder ? { pos: { x: holder.x + BALL_OFFSET.x, y: holder.y + BALL_OFFSET.y } } : null,
      arrows: step.arrows,
      positions: step.positions,
      cones: step.cones,
      held: step.held || NO_HELD,
      extraBalls: (step.held || []).filter((id, i, a) => step.positions[id] && id !== step.ball && a.indexOf(id) === i).map((id) => ({ pos: withOffset(step.positions[id]) })),
      ...marksOf(step),
    };
  }

  /**
   * 線の幾何を求める。同じ選手の移動系の線（Cut/Dribble/Screen）は配列順につながる
   * （2本目以降は前の線の終点から始まる）。ボール系の線はフレーム開始時の選手位置から（afterMove なら移動の終点から）。別案（branch）の線には、後の線をつなげない。
   */
  function arrowGeoms(arrows, positions) {
    const lastEnd = {};
    const out = [];
    for (const a of arrows) {
      const start = positions[a.tokenId];
      if (!start) continue;
      let from = start;
      let startsAtToken = true;
      if (movesPlayer(a)) {
        if (lastEnd[a.tokenId]) {
          from = lastEnd[a.tokenId];
          startsAtToken = false;
        }
        lastEnd[a.tokenId] = a.to;
      } else if (a.afterMove && lastEnd[a.tokenId]) {
        from = lastEnd[a.tokenId];
        startsAtToken = false;
      }
      out.push({ arrow: a, from, poly: sampleCurve(arrowCurve(from, a)), startsAtToken });
    }
    return out;
  }

  /** 移動系の線をつなげた、選手の軌道 */
  function movementPath(arrows, tokenId, start) {
    const mine = arrows.filter((a) => a.tokenId === tokenId && movesPlayer(a));
    if (!mine.length) return null;
    let from = start;
    const polys = [];
    for (const a of mine) {
      polys.push(sampleCurve(arrowCurve(from, a)));
      from = a.to;
    }
    return { poly: concatPolys(polys), arrows: mine };
  }

  // ---- 動きの計算 ----

  const planCache = new WeakMap();

  function maxOrder(step) {
    return step.arrows.reduce((m, a) => Math.max(m, a.order ?? 1), 1);
  }

  /** 1回の遷移の長さ（秒、等速1倍） */
  function transitionSeconds(step) {
    return 1.5 + 0.4 * (maxOrder(step) - 1);
  }

  /** 再生全体の目安の長さ（等速1倍）。最後のフレームに線があれば、その動きも数える */
  function playDuration(data, hold = 0.35) {
    const steps = data && Array.isArray(data.steps) ? data.steps : [];
    const frames = steps.length;
    const last = frames ? steps[frames - 1] : null;
    const trailing = !!(last && Array.isArray(last.arrows) && last.arrows.length);
    const transitions = Math.max(0, frames - 1) + (trailing ? 1 : 0);
    if (!transitions) return { frames, transitions: 0, seconds: 0, animated: false };
    let total = 0;
    for (let i = 0; i < transitions; i++) {
      total += transitionSeconds(steps[i]) + (i === transitions - 1 ? hold * 2 : hold);
    }
    return { frames, transitions, seconds: Math.round((total + 1e-9) * 10) / 10, animated: true };
  }

  /** フレームに消すと困る中身（線・文字・エリア・コーン・解説メモ）があるか */
  function stepHasContent(step) {
    if (!step) return false;
    return !!((step.arrows && step.arrows.length) ||
      (step.texts && step.texts.length) ||
      (step.zones && step.zones.length) ||
      (step.cones && step.cones.length) ||
      (typeof step.notes === 'string' && step.notes.trim().length > 0));
  }

  /** 記録内の解説メモがあるフレーム数 */
  function frameNoteCount(rec) {
    if (!rec) return 0;
    let n = 0;
    for (const id of frameIds(rec)) {
      const s = rec[frameKey(id)];
      if (s && typeof s.notes === 'string' && s.notes.trim()) n++;
    }
    return n;
  }

  function planTransition(data, i) {
    const step = data.steps[i];
    const next = data.steps[i + 1];
    const cached = planCache.get(step);
    if (cached && cached.next === next && cached.tokensRef === data.tokens) return cached;

    const M = maxOrder(step);
    const gap = M > 1 ? Math.min(0.25, 0.55 / (M - 1)) : 0;
    const groupStart = (k) => (Math.max(1, Math.min(M, k)) - 1) * gap;
    const duration = transitionSeconds(step);

    const motions = new Map();
    for (const tok of data.tokens) {
      const start = step.positions[tok.id] ?? null;
      const end = next.positions[tok.id] ?? null;
      if (!start && !end) continue;
      let poly = null;
      let t0 = 0;
      let warp = { x: 0, y: 0 };
      if (start && end) {
        const mp = movementPath(step.arrows, tok.id, start);
        if (mp) {
          poly = mp.poly;
          t0 = groupStart(mp.arrows[0].order ?? 1);
          const pe = poly.pts[poly.pts.length - 1];
          warp = { x: end.x - pe.x, y: end.y - pe.y };
        } else if (dist(start, end) > 1e-9) {
          poly = makePoly([start, end]);
        }
      }
      motions.set(tok.id, { tok, start, end, poly, warp, t0 });
    }

    const valid = (id) => (id && step.positions[id] ? id : null);
    const h0 = valid(step.ball);
    const h1 = next.ball && next.positions[next.ball] ? next.ball : null;
    const { events, final } = resolveBallEvents({ ...step, ball: h0 });
    const flightsOf = (evs) => {
    const flights = [];
    evs.forEach((e, idx) => {
      const ts = groupStart(e.group);
      const nextTs = idx + 1 < evs.length ? groupStart(evs[idx + 1].group) : 1;
      const fromPos = step.positions[e.from];
      const target = e.to ? next.positions[e.to] ?? step.positions[e.to] : e.arrow.type === 'shot' ? nearestGoal(fromPos) : e.arrow.to;
      const d = target && fromPos ? dist(fromPos, target) : 5;
      const natural = Math.max(0.14, Math.min(0.5, d / (e.arrow.type === 'shot' ? 8 : 11) / duration));
      const ta = Math.max(ts + 0.04, Math.min(ts + natural, nextTs - 0.01, 1));
      flights.push({
        ts,
        ta,
        fromId: e.from,
        toId: e.to,
        point: e.to ? null : e.arrow.type === 'shot' ? { ...nearestGoal(fromPos) } : { ...e.arrow.to },
        shot: e.arrow.type === 'shot',
      });
    });
    return flights;
    };
    const correctionOf = (flights, fin, to) => (fin !== to ? { u0: Math.max(flights.length ? flights[flights.length - 1].ta : 0, 0.55) } : null);
    const flights = flightsOf(events);
    const correction = correctionOf(flights, final, h1);

    // 2個目以降のボール。次のフレームでも同じ人が持っていればそのまま、いなければ消える
    const nextHeld = (next.held || []).filter((id) => next.positions[id]);
    const extras = [];
    for (const c of ballChains({ ...step, ball: h0 })) {
      if (c.main || !valid(c.start)) continue;
      const f = flightsOf(c.events);
      const to = c.final && nextHeld.includes(c.final) ? c.final : null;
      extras.push({ motions, flights: f, h0: c.start, h1: to, correction: correctionOf(f, c.final, to) });
    }

    const plan = { next, tokensRef: data.tokens, duration, motions, flights, h0, h1, correction, groupStart, extras };
    planCache.set(step, plan);
    return plan;
  }

  function tokenPosAt(m, u) {
    if (!m.start) return m.end;
    if (!m.end) return m.start;
    if (!m.poly || m.poly.length < 1e-9) return u >= 1 ? m.end : m.start;
    if (u <= m.t0) return m.start;
    if (u >= 1) return m.end;
    const k = easeInOut((u - m.t0) / (1 - m.t0));
    const p = pointAt(m.poly, k * m.poly.length);
    return { x: p.x + m.warp.x * k, y: p.y + m.warp.y * k };
  }
  const withOffset = (p) => ({ x: p.x + BALL_OFFSET.x, y: p.y + BALL_OFFSET.y });

  function ballAt(plan, u) {
    const posOf = (id, uu) => {
      const m = plan.motions.get(id);
      return m ? withOffset(tokenPosAt(m, uu)) : null;
    };
    let holder = plan.h0;
    let rest = null;
    for (const f of plan.flights) {
      if (u < f.ts) break;
      const from = posOf(f.fromId, f.ts);
      const to = f.toId ? posOf(f.toId, f.ta) : f.point;
      if (u < f.ta) {
        if (!from || !to) return null;
        const k = (u - f.ts) / (f.ta - f.ts);
        const e = f.shot ? k : 0.5 * k + 0.5 * easeInOut(k);
        const peak = f.shot ? 1.6 : 0.35;
        return { pos: lerp(from, to, e), z: 1.0 + peak * 4 * k * (1 - k) + (f.shot ? 2.05 * k : 0), alpha: 1 };
      }
      holder = f.toId;
      rest = f.toId ? null : f.point;
    }
    const here = (uu) => {
      if (holder) {
        const p = posOf(holder, uu);
        return p ? { pos: p, z: 1.0, alpha: 1 } : null;
      }
      if (rest) return { pos: rest, z: isGoal(rest) ? 3.05 : 0.15, alpha: 1 };
      return null;
    };
    const c = plan.correction;
    if (!c || u < c.u0) return here(u);
    // 補正: 次フレームの保持者へ寄せる／消す
    const k = easeInOut((u - c.u0) / (1 - c.u0));
    const cur = here(c.u0);
    if (plan.h1) {
      const target = posOf(plan.h1, 1);
      if (!target) return cur;
      if (!cur) return { pos: target, z: 1.0, alpha: k };
      return { pos: lerp(cur.pos, target, k), z: cur.z + (1.0 - cur.z) * k, alpha: 1 };
    }
    return cur ? { ...cur, alpha: 1 - k } : null;
  }

  function isGoal(p) {
    return GOALS.some((g) => dist(g, p) < 0.05);
  }

  /** 再生位置 p（0〜フレーム数-1、小数は遷移中）のシーン */
  function sceneAt(data, p) {
    const n = data.steps.length;
    const clamped = Math.max(0, Math.min(n - 1, p));
    const i = Math.floor(clamped);
    const u = clamped - i;
    if (u < 1e-9 || i >= n - 1) {
      const s = sceneFromStep(data, i);
      return { ...s, ballZ: 1.0 };
    }
    const plan = planTransition(data, i);
    const step = data.steps[i];
    const tokens = [];
    for (const m of plan.motions.values()) tokens.push({ tok: m.tok, pos: tokenPosAt(m, u) });
    const b = ballAt(plan, u);
    return {
      tokens,
      ball: b ? { pos: b.pos, alpha: b.alpha } : null,
      arrows: step.arrows,
      positions: step.positions,
      cones: step.cones,
      held: step.held || NO_HELD,
      extraBalls: plan.extras.map((x) => ballAt(x, u)).filter(Boolean).map((x) => ({ pos: x.pos, alpha: x.alpha })),
      ...marksOf(step),
      ballZ: b ? b.z : 1.0,
    };
  }

  /** テスト用: トークン位置だけを返す */
  function positionsAt(data, p) {
    const out = {};
    for (const t of sceneAt(data, p).tokens) out[t.tok.id] = t.pos;
    return out;
  }

  // ---- Play Board 3D の書き出しを読む ----

  const LEGACY_KEYS = ['data', 'id', 'kind', 'title', 'updated_at'];
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const isVec = (v) => isObj(v) && Number.isFinite(v.x) && Number.isFinite(v.y);

  /** 部分的な設定（旧アプリが保存していた場合や手書きJSON）を既定値に重ねる */
  function mergeSettings(partial) {
    const s = defaultSettings();
    if (!partial || typeof partial !== 'object') return s;
    const str = (v) => (typeof v === 'string' ? v : '');
    s.team = str(partial.team ?? partial.Team);
    s.season = str(partial.season ?? partial.Season);
    s.series = str(partial.series ?? partial.Series);
    s.author = str(partial.author);
    const ct = String(partial.courtType ?? partial.court ?? '').toUpperCase();
    if (ct === 'FIBA' || ct === 'NBA' || ct === 'NCAA' || ct === 'NFHS') s.courtType = ct;
    const rg = String(partial.region ?? '').toLowerCase().replace(/\s/g, '');
    if (rg === 'forecourt' || rg === 'backcourt') s.region = rg;
    if (rg === 'full' || rg === 'fullcourt') s.region = 'full';
    if (partial.oob && typeof partial.oob === 'object') {
      s.oob = { end: !!partial.oob.end, left: !!partial.oob.left, right: !!partial.oob.right };
    }
    if (partial.contents && typeof partial.contents === 'object') {
      for (const k of Object.keys(s.contents)) {
        if (typeof partial.contents[k] === 'boolean') s.contents[k] = partial.contents[k];
      }
    }
    if (Array.isArray(partial.tags)) s.tags = [...new Set(partial.tags.filter((t) => typeof t === 'string' && !!t.trim()))];
    return s;
  }

  /** 描画できない形のデータを取込前にはじく（未知の追加項目はそのまま通す） */
  function checkData(data) {
    const bad = (why) => {
      throw new Error(why);
    };
    for (const t of data.tokens) if (!isObj(t) || typeof t.id !== 'string' || !['O', 'X', 'C'].includes(t.kind)) bad('選手データが不正');
    for (const s of data.steps) {
      if (!isObj(s) || !isObj(s.positions) || !Array.isArray(s.arrows) || !Array.isArray(s.cones)) bad('フレームの形が不正');
      if (!Object.values(s.positions).every(isVec) || !s.cones.every(isVec)) bad('座標が不正');
      for (const a of s.arrows) if (!isObj(a) || !ARROW_TYPES.includes(a.type) || !isVec(a.to) || (a.bend && !isVec(a.bend)) || (a.ctrl2 && !isVec(a.ctrl2))) bad('線のデータが不正');
      for (const t of s.texts ?? []) if (!isVec(t) || typeof t.text !== 'string') bad('文字のデータが不正');
      for (const z of s.zones ?? []) if (!isVec(z) || !Number.isFinite(z.w) || !Number.isFinite(z.h)) bad('エリアのデータが不正');
    }
  }

  function normalizeData(raw, kind) {
    if (!raw || typeof raw !== 'object') return emptyData(kind);
    const data = raw;
    if (!Array.isArray(data.steps) || data.steps.length === 0) {
      return { mode: data.mode ?? kind, tokens: Array.isArray(data.tokens) ? data.tokens : [], steps: emptyData(kind).steps };
    }
    return data;
  }

  /** 過去のどの版のアイテムも最新の Item にする。既存フィールドは値を変えない */
  function migrateItem(raw) {
    const kind = raw.kind === 'drill' ? 'drill' : 'play';
    const extra = {};
    for (const k of Object.keys(raw)) if (!LEGACY_KEYS.includes(k)) extra[k] = raw[k];
    const settingsSource = raw.settings ?? raw.data?.settings ?? extra;
    const item = {
      id: typeof raw.id === 'number' ? raw.id : Number(raw.id) || 0,
      kind,
      title: typeof raw.title === 'string' ? raw.title : '無題',
      updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : new Date().toISOString(),
      settings: mergeSettings(settingsSource),
      notes: typeof raw.notes === 'string' ? raw.notes : '',
      data: normalizeData(raw.data, kind),
    };
    if (typeof raw.created_at === 'string') item.created_at = raw.created_at;
    if (typeof raw.source === 'string') item.source = raw.source;
    return item;
  }

  // ---- 記録（plays）との行き来 ----
  // 1プレー＝1件。フレームは1枚ずつ別の項目（f_○○）に分けて持ち、並びは order に持つ。
  // 項目ごとに新しい方を採るので、2人が別々のフレームを直しても両方残る。
  // 消したフレームは null。order に無いのに中身があるフレームは、消さずに最後へ並べる（同時に足したとき）。

  const FRAME = 'f_';
  const frameKey = (id) => FRAME + id;
  const isFrameKey = (k) => k.startsWith(FRAME);
  const newFrameId = () => uid('');

  /** フレームの番号を並び順に返す */
  function frameIds(rec) {
    const has = (id) => isObj(rec[frameKey(id)]);
    const ids = [...new Set(Array.isArray(rec.order) ? rec.order : [])].filter((id) => typeof id === 'string' && has(id));
    const rest = Object.keys(rec).filter((k) => isFrameKey(k) && isObj(rec[k])).map((k) => k.slice(FRAME.length)).filter((id) => !ids.includes(id)).sort();
    return ids.concat(rest);
  }

  const KINDS = ['O', 'X', 'C'];

  function readStep(s, i) {
    if (isObj(s.positions) && Array.isArray(s.arrows) && Array.isArray(s.cones)) return s;
    return { ...emptyStep('フレーム' + (i + 1)), ...s, positions: isObj(s.positions) ? s.positions : {}, arrows: Array.isArray(s.arrows) ? s.arrows : [], cones: Array.isArray(s.cones) ? s.cones : [] };
  }

  /** 選手の一覧。フレームに居るのに一覧に無い選手（同時に足したとき）は、番号の付いた id から補う */
  function readTokens(rec, steps) {
    const list = (Array.isArray(rec.tokens) ? rec.tokens : []).filter((t) => isObj(t) && KINDS.includes(t.kind));
    const ids = new Set(list.map((t) => t.id));
    const extra = [];
    for (const s of steps) {
      for (const id of Object.keys(s.positions)) {
        const m = !ids.has(id) && /^([OXC])(\d+)/.exec(id);
        if (!m) continue;
        ids.add(id);
        extra.push({ id, kind: m[1], num: Number(m[2]) });
      }
    }
    return extra.length ? list.concat(extra) : list;
  }

  /** 記録 → 描画と再生で使う形。ids[i] が steps[i] のフレームの番号 */
  function toBoard(rec) {
    const ids = frameIds(rec);
    const steps = ids.map((id, i) => readStep(rec[frameKey(id)], i));
    if (!steps.length) { ids.push('first'); steps.push(emptyStep()); }
    return { ids, settings: mergeSettings(rec.court), data: { mode: rec.kind === 'drill' ? 'drill' : 'play', tokens: readTokens(rec, steps), steps } };
  }

  const mm = (n) => Math.round(n * 1000) / 1000;
  /** 保存する前に、座標を1ミリ単位にそろえる（見た目は変わらず、記録が軽くなる） */
  function pack(v) {
    if (typeof v === 'number') return Number.isInteger(v) ? v : mm(v);
    if (Array.isArray(v)) return v.map(pack);
    if (isObj(v)) return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, pack(x)]));
    return v;
  }

  const courtOf = (s) => ({ courtType: s.courtType, region: s.region, oob: s.oob, contents: s.contents });

  /** steps（配列）を、記録の項目に分ける */
  function framesToFields(steps) {
    const out = { order: [] };
    for (const s of steps) {
      const id = newFrameId();
      out.order.push(id);
      out[frameKey(id)] = pack(s);
    }
    return out;
  }

  /** 新しいプレー。攻撃の5人を外に広げて置き、守備の5人は枠の外に置いておく */
  function newPlay({ region = 'forecourt', oob } = {}) {
    const tokens = [];
    for (const kind of ['O', 'X']) for (let n = 1; n <= 5; n++) tokens.push({ id: kind + n, kind, num: n });
    const step = emptyStep();
    const cx = COURT_W / 2;
    [0, 38, -38, 72, -72].forEach((deg, i) => {
      const a = (deg * Math.PI) / 180;
      step.positions['O' + (i + 1)] = { x: mm(cx + 7.2 * Math.sin(a) * 0.95), y: mm(GOAL_Y + 7.4 * Math.cos(a)) };
    });
    step.ball = 'O1';
    const d = defaultSettings();
    if (oob) d.oob = { end: !!oob.end, left: !!oob.left, right: !!oob.right };
    return { kind: 'play', court: courtOf({ ...d, region }), tokens, ...framesToFields([step]) };
  }

  /** 複製。フレームの番号は新しく振る。src は引き継がない（読み込みの重複判定に使うため） */
  function copyPlay(rec) {
    const b = toBoard(rec);
    const out = { ...framesToFields(b.data.steps), tokens: clone(b.data.tokens) };
    for (const k of ['kind', 'title', 'series', 'team', 'season', 'author', 'tags', 'note', 'court']) if (rec[k] !== undefined && rec[k] !== null) out[k] = clone(rec[k]);
    return out;
  }

  const srcOf = (item) => 'pb3d:' + item.id + ':' + item.title;

  /** Play Board 3D の書き出し（JSON）→ plays の項目の並び。形が違うときは日本語の理由で止める */
  function parseBoardFile(text) {
    let json;
    try { json = JSON.parse(text); } catch { throw new Error('JSON ファイルとして読めません'); }
    const raw = Array.isArray(json) ? json : isObj(json) && Array.isArray(json.items) ? json.items : null;
    if (!raw || !raw.every(isObj)) throw new Error('Play Board 3D の書き出しではないようです');
    return raw.map((r) => {
      const item = migrateItem(r);
      try { checkData(item.data); } catch (e) { throw new Error('「' + item.title + '」: ' + e.message); }
      const s = item.settings;
      const rec = { src: srcOf(item), kind: item.kind, title: item.title, court: courtOf(s), tokens: pack(item.data.tokens), ...framesToFields(item.data.steps) };
      for (const k of ['series', 'team', 'season', 'author']) if (s[k]) rec[k] = s[k];
      if (s.tags.length) rec.tags = s.tags;
      if (item.notes) rec.note = item.notes;
      return rec;
    });
  }

  const KFRPlayCore = {
    ARROW_TYPES, ARROW_LABEL, COURT_LABEL, REGION_LABEL, movesPlayer, isBallArrow, defaultSettings, emptyStep, uid, tokenLabel, clone,
    add, sub, mul, dist, lerp, norm, perp, pointAt, tangentAt, slicePoly, distToPoly, angleToVec, vecToAngle, fitFreehand,
    COURT_W, HALF_L, FULL_L, GOAL_Y, TOKEN_R, TOKEN_HIT_R, COURT_SPECS, viewBounds, nearestGoal, OOB_SIDES, oobLabel, outsideOf, pullInside,
    resolveBallEvents, advanceStep, duplicateStep, mirrorStep, takeOff, ensureToken, GEARS, hasBall, toggleBall, ballChains, holdsAtEnd, receiverNear, autoType, retype, addCoach, setCoach, freeSpot, removeToken, shotTarget, moveEnd, follow, snapReceiver, ballOrder, addLine,
    BALL_OFFSET, sceneFromStep, arrowGeoms, movementPath, transitionSeconds, playDuration, stepHasContent, frameNoteCount, sceneAt, positionsAt,
    frameKey, isFrameKey, frameIds, newFrameId, toBoard, pack, newPlay, copyPlay, parseBoardFile,
  };
  if (typeof module === 'object' && module.exports) module.exports = KFRPlayCore; else root.KFRPlayCore = KFRPlayCore;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.38.1-web-20270101-141425 */

// プレーボードの絵。編集・一覧の小さな図・再生は、すべてここを通して描く（見た目がずれないように）。
// 計算は playcore.js。ここは Canvas に描くだけ。
(function (root) {
  'use strict';
  const C = typeof module === 'object' && module.exports ? require('./playcore.js') : root.KFRPlayCore;
  const { COURT_W, HALF_L, FULL_L, GOAL_Y, TOKEN_R, COURT_SPECS, viewBounds, tokenLabel, norm, perp, pointAt, tangentAt, slicePoly, angleToVec, vecToAngle, arrowGeoms } = C;

  const THEME = { floor: '#f6ecd8', outside: '#e6d5b4', paint: '#ecdbb9', line: '#4a4136' };

  /**
   * コート描画。ctx は世界座標（メートル）に変換済みであること。
   * lw はメートル単位の線幅。
   */
  function renderCourt(ctx, settings, bounds, theme, lw = 0.05) {
    const spec = COURT_SPECS[settings.courtType];
    const c = settings.contents;
    ctx.save();
    ctx.fillStyle = theme.outside;
    ctx.fillRect(bounds.x0, bounds.y0, bounds.x1 - bounds.x0, bounds.y1 - bounds.y0);
    const cy0 = settings.region === 'backcourt' ? HALF_L : 0;
    const cy1 = settings.region === 'forecourt' ? HALF_L : FULL_L;
    ctx.fillStyle = theme.floor;
    ctx.fillRect(0, cy0, COURT_W, cy1 - cy0);

    ctx.strokeStyle = theme.line;
    ctx.lineWidth = lw;
    ctx.lineCap = 'butt';

    const halves = settings.region === 'forecourt' ? [1] : settings.region === 'backcourt' ? [-1] : [1, -1];
    for (const dir of halves) drawHalf(ctx, spec, c, theme, dir, lw);

    // 外枠
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = lw;
    ctx.strokeRect(0, cy0, COURT_W, cy1 - cy0);
    // センターライン
    ctx.beginPath();
    ctx.moveTo(settings.oob.left ? -0.15 : 0, HALF_L);
    ctx.lineTo(COURT_W + (settings.oob.right ? 0.15 : 0), HALF_L);
    ctx.stroke();
    if (c.midCircle) {
      ctx.beginPath();
      ctx.arc(7.5, HALF_L, spec.centerR, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** dir=1: y=0 側の半面、dir=-1: y=28 側の半面 */
  function drawHalf(ctx, spec, c, theme, dir, lw) {
    const base = dir === 1 ? 0 : FULL_L;
    const Y = (d) => base + dir * d; // エンドラインからの距離 → 世界y
    const gy = Y(GOAL_Y);
    const cx = 7.5;

    if (c.lanes) {
      const hw = spec.laneW / 2;
      ctx.fillStyle = theme.paint;
      ctx.fillRect(cx - hw, Math.min(Y(0), Y(spec.ftY)), spec.laneW, spec.ftY);
      ctx.strokeRect(cx - hw, Math.min(Y(0), Y(spec.ftY)), spec.laneW, spec.ftY);
      // フリースローサークル（外側は実線、内側は破線）
      const fy = Y(spec.ftY);
      const outward = dir === 1 ? [0, Math.PI] : [Math.PI, Math.PI * 2];
      ctx.beginPath();
      ctx.arc(cx, fy, spec.ftR, outward[0], outward[1]);
      ctx.stroke();
      ctx.save();
      ctx.setLineDash([0.3, 0.25]);
      ctx.beginPath();
      ctx.arc(cx, fy, spec.ftR, outward[1], outward[0] + Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    if (c.laneMarkings) {
      const hw = spec.laneW / 2;
      ctx.save();
      ctx.lineWidth = lw * 2;
      for (const m of spec.laneMarks) {
        for (const sx of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(cx + sx * hw, Y(m));
          ctx.lineTo(cx + sx * (hw + 0.15), Y(m));
          ctx.stroke();
        }
      }
      ctx.restore();
    }
    if (c.threePoint) {
      const cyOff = Math.sqrt(Math.max(0, spec.threeR * spec.threeR - spec.cornerX * spec.cornerX));
      const yMeet = GOAL_Y + cyOff;
      ctx.beginPath();
      ctx.moveTo(cx - spec.cornerX, Y(0));
      ctx.lineTo(cx - spec.cornerX, Y(yMeet));
      const a = Math.atan2(cyOff, -spec.cornerX); // 左側の接続角（dir=1 の座標で）
      if (dir === 1) {
        ctx.arc(cx, gy, spec.threeR, a, Math.PI - a, true);
      } else {
        ctx.arc(cx, gy, spec.threeR, -a, -(Math.PI - a), false);
      }
      ctx.lineTo(cx + spec.cornerX, Y(0));
      ctx.stroke();
    }
    if (c.noCharge && spec.noChargeR) {
      const r = spec.noChargeR;
      ctx.beginPath();
      if (dir === 1) {
        ctx.moveTo(cx - r, Y(spec.boardY));
        ctx.lineTo(cx - r, gy);
        ctx.arc(cx, gy, r, Math.PI, 0, true);
        ctx.lineTo(cx + r, Y(spec.boardY));
      } else {
        ctx.moveTo(cx - r, Y(spec.boardY));
        ctx.lineTo(cx - r, gy);
        ctx.arc(cx, gy, r, Math.PI, 0, false);
        ctx.lineTo(cx + r, Y(spec.boardY));
      }
      ctx.stroke();
    }
    if (c.additional) {
      for (const sx of [0, COURT_W]) {
        ctx.beginPath();
        const out = sx === 0 ? -0.15 : 0.15;
        ctx.moveTo(sx, Y(spec.throwIn));
        ctx.lineTo(sx + out, Y(spec.throwIn));
        ctx.stroke();
      }
    }
    if (c.goal) {
      ctx.save();
      ctx.lineWidth = lw * 2;
      ctx.beginPath();
      ctx.moveTo(cx - spec.boardW / 2, Y(spec.boardY));
      ctx.lineTo(cx + spec.boardW / 2, Y(spec.boardY));
      ctx.stroke();
      ctx.lineWidth = lw * 1.2;
      ctx.beginPath();
      ctx.moveTo(cx, Y(spec.boardY));
      ctx.lineTo(cx, gy - dir * spec.rimR);
      ctx.stroke();
      ctx.strokeStyle = '#d35400';
      ctx.lineWidth = lw * 1.4;
      ctx.beginPath();
      ctx.arc(cx, gy, spec.rimR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  const BALL_R = 0.15;
  const FONT = '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", system-ui, sans-serif';
  const COLORS = {
    O: { fill: '#1f3a68', stroke: '#0f1f3a', text: '#ffffff' },
    X: { fill: '#ffffff', stroke: '#c0392b', text: '#c0392b' },
    C: { fill: '#2e7d32', stroke: '#1b4d1f', text: '#ffffff' },
    line: '#1b1b1b',
    shot: '#e67e22',
    ball: '#f39c12',
    select: '#2d8cff',
  };
  /** 線の色。color が無い線は黒（シュートは橙） */
  const LINE_COLORS = { red: '#c0392b', blue: '#1f5fbf', gray: '#8a8378' };
  const ZONE_COLORS = { amber: '#f59e0b', cyan: '#06b6d4', red: '#ef4444', green: '#10b981' };

  /** 文字の高さ（メートル） */
  const TEXT_SIZE = { s: 0.36, m: 0.52, l: 0.78 };

  /** 文字の当たり判定用のおおよその大きさ（全角1、半角0.6） */
  function textBox(t) {
    const h = TEXT_SIZE[t.size] ?? TEXT_SIZE.m;
    let w = 0;
    for (const ch of t.text) w += ch.charCodeAt(0) < 256 ? 0.6 : 1;
    return { w: Math.max(1, w) * h, h: h * 1.3 };
  }

  /** 世界座標→キャンバス座標の変換を ctx に設定する（中央寄せ・等倍率） */
  function fitTransform(width, height, b) {
    const scale = Math.min(width / (b.x1 - b.x0), height / (b.y1 - b.y0));
    const ox = (width - (b.x1 - b.x0) * scale) / 2 - b.x0 * scale;
    const oy = (height - (b.y1 - b.y0) * scale) / 2 - b.y0 * scale;
    return { scale, ox, oy };
  }

  function drawText(ctx, text, p, sizeM, color, weight = 'bold', align = 'center') {
    const k = 100;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.scale(1 / k, 1 / k);
    ctx.font = `${weight} ${sizeM * k}px ${FONT}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 0, sizeM * k * 0.06);
    ctx.restore();
  }

  /** シーン全体（コート＋線＋コーン＋トークン＋ボール）を描く。ctx は世界座標 */
  function renderScene(ctx, scene, settings, opts = {}) {
    renderCourt(ctx, settings, viewBounds(settings), THEME);
    for (const z of scene.zones) drawZone(ctx, z);
    if (!opts.hideArrows) {
      ctx.save();
      ctx.globalAlpha = opts.arrowAlpha ?? 1;
      for (const g of arrowGeoms(scene.arrows, scene.positions)) {
        drawArrow(ctx, g, opts.highlightArrow === g.arrow.id);
      }
      if (opts.showOrder) for (const g of arrowGeoms(scene.arrows, scene.positions)) drawOrderBadge(ctx, g);
      ctx.restore();
    }
    scene.cones.forEach((c, i) => drawCone(ctx, c, opts.highlightCone === i));
    for (const t of scene.tokens) drawToken(ctx, t, opts.highlightToken === t.tok.id);
    // 2個目以降のボール（コーチなど）。パス・ドリブル・シュートで動く（playcore.js ballChains）。持っている間は右上
    for (const b of scene.extraBalls || []) drawBall(ctx, b.pos, b.alpha ?? 1);
    // 前の形（読み込んだプレー）の gear: 'ball' は、コーチの右上に付いたまま
    for (const t of scene.tokens) {
      if (t.tok.kind === 'C' && t.tok.gear === 'ball') drawBall(ctx, { x: t.pos.x + C.BALL_OFFSET.x, y: t.pos.y + C.BALL_OFFSET.y }, t.alpha ?? 1);
    }
    if (scene.ball) drawBall(ctx, scene.ball.pos, scene.ball.alpha ?? 1);
    for (const t of scene.texts) drawNote(ctx, t, COLORS.line, THEME.floor);
  }

  function drawZone(ctx, z) {
    ctx.save();
    ctx.fillStyle = ctx.strokeStyle = ZONE_COLORS[z.color] ?? ZONE_COLORS.amber;
    ctx.lineWidth = 0.05;
    ctx.beginPath();
    if (z.shape === 'ellipse') ctx.ellipse(z.x, z.y, z.w / 2, z.h / 2, 0, 0, Math.PI * 2);
    else ctx.rect(z.x - z.w / 2, z.y - z.h / 2, z.w, z.h);
    ctx.globalAlpha *= 0.25;
    ctx.fill();
    ctx.globalAlpha *= 3;
    ctx.stroke();
    ctx.restore();
  }

  /** 線や色の上でも読めるよう、床の色で縁取りした文字 */
  function drawNote(ctx, t, color, halo) {
    const k = 100;
    const size = (TEXT_SIZE[t.size] ?? TEXT_SIZE.m) * k;
    ctx.save();
    ctx.translate(t.x, t.y);
    ctx.scale(1 / k, 1 / k);
    ctx.font = `bold ${size}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = size * 0.22;
    ctx.strokeStyle = halo;
    ctx.strokeText(t.text, 0, size * 0.06);
    ctx.fillStyle = color;
    ctx.fillText(t.text, 0, size * 0.06);
    ctx.restore();
  }

  function drawCone(ctx, c, selected = false) {
    ctx.save();
    if (selected) { // 選んでいるコーン（選手と同じ薄い丸）
      ctx.fillStyle = 'rgba(45,140,255,0.25)';
      ctx.beginPath();
      ctx.arc(c.x, c.y, 0.42, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#ff7a1a';
    ctx.strokeStyle = '#8a3b00';
    ctx.lineWidth = 0.03;
    const s = 0.22;
    ctx.beginPath();
    ctx.moveTo(c.x, c.y - s);
    ctx.lineTo(c.x + s * 0.9, c.y + s * 0.7);
    ctx.lineTo(c.x - s * 0.9, c.y + s * 0.7);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function drawBall(ctx, p, alpha = 1) {
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.fillStyle = COLORS.ball;
    ctx.strokeStyle = '#7a4a00';
    ctx.lineWidth = 0.03;
    ctx.beginPath();
    ctx.arc(p.x, p.y, BALL_R, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(p.x - BALL_R, p.y);
    ctx.lineTo(p.x + BALL_R, p.y);
    ctx.moveTo(p.x, p.y - BALL_R);
    ctx.lineTo(p.x, p.y + BALL_R);
    ctx.stroke();
    ctx.restore();
  }

  function drawToken(ctx, st, selected = false) {
    const { tok, pos } = st;
    const col = COLORS[tok.kind];
    ctx.save();
    ctx.globalAlpha *= st.alpha ?? 1;
    if (selected) {
      ctx.fillStyle = 'rgba(45,140,255,0.25)';
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, TOKEN_R * 1.55, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = col.fill;
    ctx.strokeStyle = col.stroke;
    ctx.lineWidth = 0.05;
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, TOKEN_R, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    const label = tokenLabel(tok);
    drawText(ctx, label, pos, label.length > 1 ? 0.33 : 0.42, col.text);
    if (tok.kind === 'C') {
      if (tok.gear && tok.gear !== 'none') drawGearBadge(ctx, pos, tok.gear);
      if (tok.label) drawText(ctx, tok.label, { x: pos.x, y: pos.y + TOKEN_R + 0.22 }, 0.26, '#1b4d1f', 'bold');
    }
    ctx.restore();
  }

  /** コーチの道具は左上（ボールはいつも右上。renderScene） */
  function drawGearBadge(ctx, pos, gear) {
    if (gear === 'ball') return; // 前の形のボールは、ほかのボールと同じく右上に描く（renderScene）
    const c = { x: pos.x - TOKEN_R * 0.85, y: pos.y - TOKEN_R * 0.85 };
    const r = 0.2;
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#333';
    ctx.lineWidth = 0.025;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    if (gear === 'ball') {
      ctx.fillStyle = COLORS.ball;
      ctx.beginPath();
      ctx.arc(c.x, c.y, r * 0.6, 0, Math.PI * 2);
      ctx.fill();
    } else if (gear === 'bag') {
      ctx.fillStyle = '#c0392b';
      ctx.fillRect(c.x - r * 0.5, c.y - r * 0.55, r, r * 1.1);
    } else if (gear === 'stick') {
      ctx.strokeStyle = '#6d4c41';
      ctx.lineWidth = 0.05;
      ctx.beginPath();
      ctx.moveTo(c.x - r * 0.55, c.y + r * 0.55);
      ctx.lineTo(c.x + r * 0.55, c.y - r * 0.55);
      ctx.stroke();
    }
    ctx.restore();
  }
  const LW = 0.06;
  const HEAD = 0.32;

  function strokePts(ctx, pts) {
    if (pts.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
  }

  function arrowHead(ctx, tip, dir, color) {
    const d = norm(dir);
    const n = perp(d);
    const base = { x: tip.x - d.x * HEAD, y: tip.y - d.y * HEAD };
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(tip.x, tip.y);
    ctx.lineTo(base.x + n.x * HEAD * 0.45, base.y + n.y * HEAD * 0.45);
    ctx.lineTo(base.x - n.x * HEAD * 0.45, base.y - n.y * HEAD * 0.45);
    ctx.closePath();
    ctx.fill();
  }

  /** スクリーンのT字の向き（線の進行方向ベクトル） */
  function screenDir(g) {
    if (typeof g.arrow.angle === 'number') return angleToVec(g.arrow.angle);
    return tangentAt(g.poly, g.poly.length);
  }

  function defaultScreenAngle(g) {
    return vecToAngle(tangentAt(g.poly, g.poly.length));
  }

  function drawArrow(ctx, g, highlight = false) {
    const a = g.arrow;
    const p = g.poly;
    const color = LINE_COLORS[a.color] ?? (a.type === 'shot' ? COLORS.shot : COLORS.line);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = LW;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (highlight) {
      ctx.save();
      ctx.strokeStyle = 'rgba(45,140,255,0.35)';
      ctx.lineWidth = 0.32;
      strokePts(ctx, p.pts);
      ctx.restore();
    }
    const s0 = g.startsAtToken ? Math.min(TOKEN_R * 1.05, p.length * 0.3) : 0;
    const endTrim = a.toTokenId && (a.type === 'pass' || a.type === 'handoff') ? Math.min(TOKEN_R * 1.1, p.length * 0.3) : 0;
    const sEnd = Math.max(s0, p.length - endTrim);
    const tip = pointAt(p, sEnd);
    const dirEnd = tangentAt(p, sEnd);

    if (p.length < 0.05) {
      ctx.restore();
      return;
    }
    switch (a.type) {
      case 'cut':
      case 'shot': {
        strokePts(ctx, slicePoly(p, s0, Math.max(s0, sEnd - HEAD * 0.8)));
        arrowHead(ctx, tip, dirEnd, color);
        break;
      }
      case 'pass': {
        ctx.setLineDash([0.22, 0.16]);
        strokePts(ctx, slicePoly(p, s0, Math.max(s0, sEnd - HEAD * 0.8)));
        ctx.setLineDash([]);
        arrowHead(ctx, tip, dirEnd, color);
        break;
      }
      case 'dribble': {
        const waveEnd = Math.max(s0, sEnd - HEAD - 0.12);
        const pts = [];
        const A = 0.13, L = 0.42;
        for (let s = s0; s <= waveEnd; s += 0.035) {
          const q = pointAt(p, s);
          const n = perp(tangentAt(p, s));
          const off = A * Math.sin(((s - s0) / L) * Math.PI * 2);
          pts.push({ x: q.x + n.x * off, y: q.y + n.y * off });
        }
        pts.push(pointAt(p, waveEnd));
        pts.push(pointAt(p, Math.max(waveEnd, sEnd - HEAD * 0.8)));
        strokePts(ctx, pts);
        arrowHead(ctx, tip, dirEnd, color);
        break;
      }
      case 'screen': {
        strokePts(ctx, slicePoly(p, s0, p.length));
        const d = screenDir(g);
        const n = perp(d);
        const e = a.to;
        ctx.lineWidth = LW * 1.4;
        ctx.beginPath();
        ctx.moveTo(e.x + n.x * 0.36, e.y + n.y * 0.36);
        ctx.lineTo(e.x - n.x * 0.36, e.y - n.y * 0.36);
        ctx.stroke();
        break;
      }
      case 'handoff': {
        const r = 0.13;
        strokePts(ctx, slicePoly(p, s0, Math.max(s0, sEnd - r)));
        ctx.beginPath();
        ctx.arc(tip.x - dirEnd.x * r, tip.y - dirEnd.y * r, r, 0, Math.PI * 2);
        ctx.stroke();
        break;
      }
    }
    ctx.restore();
  }

  function orderBadgePos(g) {
    return pointAt(g.poly, Math.min(g.poly.length * 0.5, (g.startsAtToken ? TOKEN_R : 0) + 0.45));
  }

  function drawOrderBadge(ctx, g) {
    if (!g.arrow.order) return;
    const p = orderBadgePos(g);
    const n = perp(tangentAt(g.poly, Math.min(g.poly.length, 0.6)));
    const c = { x: p.x + n.x * 0.28, y: p.y + n.y * 0.28 };
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#333';
    ctx.lineWidth = 0.03;
    ctx.beginPath();
    ctx.arc(c.x, c.y, 0.19, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    drawText(ctx, String(g.arrow.order), c, 0.26, '#222');
    ctx.restore();
  }

  /** オフスクリーンでフレームを描いた Canvas を返す（一覧とフレームの小さな図） */
  function renderToCanvas(scene, settings, pxW, opts = {}, canvas) {
    const b = viewBounds(settings);
    const aspect = (b.y1 - b.y0) / (b.x1 - b.x0);
    const cv = canvas ?? document.createElement('canvas');
    cv.width = Math.round(pxW);
    cv.height = Math.round(pxW * aspect);
    const ctx = cv.getContext('2d');
    const { scale, ox, oy } = fitTransform(cv.width, cv.height, b);
    ctx.setTransform(scale, 0, 0, scale, ox, oy);
    if (scene) renderScene(ctx, scene, settings, opts);
    else renderCourt(ctx, settings, b, THEME);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    return cv;
  }

  const KFRPlayDraw = { COLORS, LINE_COLORS, ZONE_COLORS, THEME, FONT, textBox, fitTransform, renderScene, drawArrow, drawToken, drawBall, drawText, drawZone, drawNote, screenDir, defaultScreenAngle, renderToCanvas };
  if (typeof module === 'object' && module.exports) module.exports = KFRPlayDraw; else root.KFRPlayDraw = KFRPlayDraw;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.34.1-web-20261231-162034 */

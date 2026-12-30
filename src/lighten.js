'use strict';
/*
 * 重い映像（画面録画・4K・60コマなど）を、追加するときに軽くするかの判定と目安。
 * 画面（src/core.js askLighten）・Mac 版（main.js / lib/ffmpeg.js）・ウェブ版（webapp/host.js）・テストで同じものを使う。
 * 決まり（2026-12-30 川野辺の指定）:
 *   - 重い映像のときだけ「軽くして入れますか？」と聞く。普通の試合映像（1080p・30コマ）はそのまま入れる
 *   - 軽くするときは、短い辺 1080 まで・30コマまで・約5Mbps の H.264
 */
(function (root) {
  const MAX_SHORT = 1080; // 短い辺（横長なら高さ、縦長なら幅）
  const MAX_FPS = 31; // 29.97・30 はそのまま。50・60 は 30 にする
  const MAX_BPS = 16e6; // これより重いもの（1080p でもビットレートが高い録画など）も対象
  const LITE_BPS = 5e6;
  const AUDIO_BPS = 128e3;

  const bpsOf = (info) => (info && info.size > 0 && info.duration > 0 ? (info.size * 8) / info.duration : 0);
  const shortSide = (info) => Math.min(info.width || 0, info.height || 0) || info.height || 0;

  /** 軽くする意味がある重さか */
  function isHeavy(info) {
    if (!info || !(info.duration > 0)) return false;
    const heavy = shortSide(info) > MAX_SHORT || (info.fps || 0) > MAX_FPS || bpsOf(info) > MAX_BPS;
    if (!heavy) return false;
    return estimateBytes(info) < (info.size || 0) * 0.7; // 3割も小さくならないなら聞かない
  }

  /** 軽くしたときの形 { height, fps, vbps }。fps は変えないとき 0 */
  function litePlan(info) {
    const w = info.width || 0, h = info.height || 0;
    let height = h;
    if (shortSide(info) > MAX_SHORT) height = w && w < h ? Math.round((h * MAX_SHORT) / w) : MAX_SHORT; // 縦長は幅を 1080 に
    height = Math.max(2, height - (height % 2));
    return { height, fps: (info.fps || 0) > MAX_FPS ? 30 : 0, vbps: LITE_BPS };
  }

  const estimateBytes = (info) => Math.round(((LITE_BPS + (info.hasAudio === false ? 0 : AUDIO_BPS)) * (info.duration || 0)) / 8);

  /** 変換にかかる秒数の目安（Mac は映像用の回路で速い。ウェブ版はブラウザの中なので遅い） */
  const estimateSeconds = (info, web) => Math.ceil((info.duration || 0) / (web ? 1.5 : 6));

  /** 重いものだけ選んで、合計の目安を出す */
  function summarize(infos, web) {
    const heavy = infos.filter(isHeavy);
    return {
      heavy,
      before: heavy.reduce((t, i) => t + (i.size || 0), 0),
      after: heavy.reduce((t, i) => t + estimateBytes(i), 0),
      seconds: heavy.reduce((t, i) => t + estimateSeconds(i, web), 0),
    };
  }

  /** 何が重いかの短い説明（例: 2940×1912・60コマ） */
  function describe(info) {
    const parts = [];
    if (info.width && info.height) parts.push(`${info.width}×${info.height}`);
    if (info.fps) parts.push(`${Math.round(info.fps)}コマ`);
    return parts.join('・');
  }

  const KFRLighten = { MAX_SHORT, MAX_FPS, MAX_BPS, LITE_BPS, isHeavy, litePlan, estimateBytes, estimateSeconds, summarize, describe };
  if (typeof module === 'object' && module.exports) module.exports = KFRLighten;
  else root.KFRLighten = KFRLighten;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.31.0-web-20261230-125754 */

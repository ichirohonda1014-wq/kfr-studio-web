'use strict';
/*
 * トリミングした部分を映像のファイルから本当に消すとき、どこを消すかを決める（画面に関係しない部分。画面・main.js・テストで共有）
 *
 * 消した後も映像の時刻は変えない（消した所は、直前の1コマが止まったままの「中身のない時間」になる。lib/ffmpeg.js の trimFile）。
 * だから、クリップ・止める印・プレイリスト・ほかの Mac に保存してある元の映像は、そのまま正しい位置で使える。
 */
(function (root) {
  const EDGE = 1;        // トリミングの端から、これだけ内側だけを消す（端で映像が乱れないように）
  const CLIP_EDGE = 5;   // クリップがある所は、前後をこれだけ残す（あとから開始・終了を少し広げられるように）
  const MIN = 5;         // これより短い所は消さない

  /** 重なり・つながりをまとめて、時刻の順に並べる */
  function union(...lists) {
    const xs = lists.flat().filter((c) => c && c.e > c.s).map((c) => ({ s: +c.s, e: +c.e })).sort((a, b) => a.s - b.s);
    const out = [];
    for (const c of xs) { const l = out[out.length - 1]; if (l && c.s <= l.e) l.e = Math.max(l.e, c.e); else out.push(c); }
    return out;
  }
  /** list から cut を引く */
  function subtract(list, cut) {
    let out = union(list);
    for (const c of union(cut)) out = out.flatMap((r) => (c.e <= r.s || c.s >= r.e ? [r] : [{ s: r.s, e: c.s }, { s: c.e, e: r.e }].filter((x) => x.e > x.s)));
    return out;
  }
  const total = (list) => union(list).reduce((t, c) => t + c.e - c.s, 0);
  const overlaps = (list, c) => list.some((r) => r.s < c.e && c.s < r.e);

  /**
   * 消す範囲。cuts: トリミング、removed: もう消してある所、clips: この試合のクリップ（全員の分。「自分だけ」も含む）
   * 返す: { ranges, kept }  kept はトリミングの中にあって残すクリップの数
   */
  function plan({ cuts = [], removed = [], clips = [] }) {
    const keep = clips.filter((c) => c && c.end > c.start).map((c) => ({ s: c.start - CLIP_EDGE, e: c.end + CLIP_EDGE }));
    const inside = union(cuts).map((c) => ({ s: c.s + EDGE, e: c.e - EDGE }));
    const ranges = subtract(subtract(inside, keep), removed).filter((c) => c.e - c.s >= MIN);
    return { ranges, kept: clips.filter((c) => c && overlaps(union(cuts), { s: c.start, e: c.end })).length };
  }

  /**
   * 映像は、キーフレーム（そこだけで絵になるコマ）からしか再生を始められない。消す範囲を、その区切りに合わせて内側に縮める。
   * キーフレームの中には、前後のコマが境目をまたいで互いを使うものがある。そこで切ると再生が止まるので、
   * 呼ぶ側（lib/ffmpeg.js の trimFile）が、完全に始められる区切りだけを渡す。
   * keys: [{ pts, dts }]（秒）。返す: [{ from: 消し始めのキーフレーム, to: 再開するキーフレーム }]
   */
  function snap(keys, ranges) {
    const out = [];
    for (const r of ranges) {
      const from = keys.find((k) => k.pts >= r.s);
      const to = [...keys].reverse().find((k) => k.pts <= r.e);
      if (from && to && to.pts - from.pts >= 1) out.push({ from, to });
    }
    return out;
  }

  const KFRTrim = { EDGE, CLIP_EDGE, MIN, union, subtract, total, overlaps, plan, snap };
  if (typeof module === 'object' && module.exports) module.exports = KFRTrim;
  else root.KFRTrim = KFRTrim;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.12.0-web-20261227-213625 */

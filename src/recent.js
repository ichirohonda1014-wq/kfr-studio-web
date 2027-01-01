'use strict';
/*
 * 「最近」の行（試合映像・プレイリスト・クリップの絞り込み）の決まり（画面に関係しない部分。src/core.js とテストで共有）。
 * 覚えるのはこの端末だけ（localStorage の kfr.recent|<チームのフォルダ>|<自分>）。番号と条件だけを持ち、名前は持たない
 */
(function (root) {
  const KINDS = ['games', 'playlists', 'filters'];
  const KEEP = 12, SHOW = 3; // 消えたもの・今の条件を除いても3つ出せるように、多めに覚える
  const isId = (x) => typeof x === 'string' && !!x;
  const isCond = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  /** 覚えていた中身を読む（壊れていたら、読める分だけ） */
  function read(text) {
    let o = null;
    try { o = JSON.parse(text); } catch (_) { /* 壊れていたら空から */ }
    const out = {};
    for (const k of KINDS) out[k] = (o && Array.isArray(o[k]) ? o[k] : []).filter(k === 'filters' ? isCond : isId).slice(0, KEEP);
    return out;
  }
  /** 一番新しいものとして足す（同じものは前に出す）。もう一番前なら all をそのまま返す（書かなくてよい） */
  function push(all, kind, item, same = (a, b) => a === b) {
    const l = all[kind] || [];
    if (l.length && same(l[0], item)) return all;
    return { ...all, [kind]: [item, ...l.filter((x) => !same(x, item))].slice(0, KEEP) };
  }
  /** 出すもの。ok(x) が偽のもの（消えた・今使っている）を除いて、新しい順に n 個 */
  const pick = (list, ok, n = SHOW) => (list || []).filter(ok).slice(0, n);
  const KFRRecent = { KEEP, SHOW, read, push, pick };
  if (typeof module === 'object' && module.exports) module.exports = KFRRecent;
  else root.KFRRecent = KFRRecent;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.38.1-web-20270101-141425 */

'use strict';
/*
 * クリップの絞り込みの条件に名前を付けて覚える決まり（画面に関係しない部分。src/clips.js とテストで共有）
 * 覚えるのはこの端末だけ（localStorage）。チームの記録には書かない
 */
(function (root) {
  const SETS = ['games', 'codes', 'labels', 'teams', 'owners'];
  const MAX = 30;
  /** 今の条件（Set）→ 覚える形 */
  function pack(C) {
    const o = { vis: C.vis || '', q: C.q || '' };
    for (const k of SETS) o[k] = [...C[k]].sort();
    return o;
  }
  const empty = (o) => !o.vis && !o.q && SETS.every((k) => !(o[k] || []).length);
  const same = (a, b) => (a.vis || '') === (b.vis || '') && (a.q || '') === (b.q || '')
    && SETS.every((k) => JSON.stringify([...(a[k] || [])].sort()) === JSON.stringify([...(b[k] || [])].sort()));
  /** もうない試合・コード・ラベルを外す。has: { games(id), codes(id), labels(id) }。返り値 { cond, gone: 外した数 } */
  function clean(o, has) {
    const cond = { vis: o.vis || '', q: o.q || '' }; let gone = 0;
    for (const k of SETS) {
      const all = Array.isArray(o[k]) ? o[k] : [];
      cond[k] = has[k] ? all.filter((x) => has[k](x)) : [...all];
      gone += all.length - cond[k].length;
    }
    return { cond, gone };
  }
  /** 名前を付けて足す。同じ名前があれば、その場所で置き換える */
  function add(list, id, name, cond) {
    const i = list.findIndex((x) => x.name === name), one = { id: i < 0 ? id : list[i].id, name, cond };
    return i < 0 ? [...list, one] : list.map((x, n) => (n === i ? one : x));
  }
  /** 覚えていた中身を読む（壊れていたら、読める分だけ） */
  function read(text) {
    try { const l = JSON.parse(text); return Array.isArray(l) ? l.filter((x) => x && x.id && x.name && x.cond && typeof x.cond === 'object') : []; } catch (_) { return []; }
  }
  const KFRSavedFilter = { MAX, pack, empty, same, clean, add, read };
  if (typeof module === 'object' && module.exports) module.exports = KFRSavedFilter;
  else root.KFRSavedFilter = KFRSavedFilter;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.29.0-web-20261229-172641 */

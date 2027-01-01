'use strict';
/*
 * クリップの絞り込みの条件に名前を付けて覚える決まり（画面に関係しない部分。src/clips.js とテストで共有）
 * 覚える所は2つ: この端末だけ（localStorage）と、チームに共有したもの（チームの記録の filters。選んだときだけ）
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
  /**
   * チームに共有された絞り込み（合成した filters）のうち、使えるものを新しい順に。
   * 形のおかしいものと、この版の知らない条件が付いたもの（条件が抜けたまま違う結果になる）は出さない
   */
  function shared(rows) {
    const str = (v) => v === undefined || typeof v === 'string';
    const ok = (o) => !!o && typeof o === 'object' && !Array.isArray(o) && str(o.vis) && str(o.q)
      && SETS.every((k) => o[k] === undefined || (Array.isArray(o[k]) && o[k].every((x) => typeof x === 'string')))
      && Object.keys(o).every((k) => k === 'vis' || k === 'q' || SETS.includes(k)) && !empty(o);
    return (rows || []).filter((x) => x && x.id && typeof x.name === 'string' && x.name && typeof x.createdBy === 'string' && x.createdBy && ok(x.cond))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0) || (a.id < b.id ? -1 : 1));
  }
  /** 今の条件がいくつ付いているか数える */
  function count(o) {
    if (!o) return 0;
    return (o.vis ? 1 : 0) + (o.q ? 1 : 0) + SETS.reduce((s, k) => s + (Array.isArray(o[k]) ? o[k].length : 0), 0);
  }
  /** 今の絞り込み条件を、外せるチップの並びにする（resolve は画面側の名前・色の解決関数） */
  function activeChips(o, resolve = {}) {
    if (!o) return [];
    const out = [];
    const item = (v, fn) => {
      const r = typeof fn === 'function' ? fn(v) : v;
      return r && typeof r === 'object' ? { label: String(r.label || ''), color: r.color || '' } : { label: String(r || ''), color: '' };
    };
    if (o.vis) out.push({ kind: 'vis', value: o.vis, group: '公開', label: o.vis === 'private' ? '🔒 自分だけ' : '全員に公開', color: '' });
    for (const v of o.owners || []) { const r = item(v, resolve.owner); out.push({ kind: 'owners', value: v, group: '作成者', ...r }); }
    for (const v of o.games || []) { const r = item(v, resolve.game); out.push({ kind: 'games', value: v, group: '試合', ...r }); }
    for (const v of o.codes || []) { const r = item(v, resolve.code); out.push({ kind: 'codes', value: v, group: 'コード', ...r }); }
    for (const v of o.teams || []) { const r = item(v, resolve.team); out.push({ kind: 'teams', value: v, group: 'チーム', ...r }); }
    for (const v of o.labels || []) { const r = item(v, resolve.label); out.push({ kind: 'labels', value: v, group: 'ラベル', ...r }); }
    if (o.q) out.push({ kind: 'q', value: o.q, group: '検索', label: o.q, color: '' });
    return out;
  }
  const NAME_MAX = 40;
  const cut = (s, n) => { const a = [...s]; return a.length > n ? a.slice(0, n - 1).join('') + '…' : s; }; // 絵文字の途中で切らない
  /**
   * 条件からプレイリストなどの名前を作る。例: 慶應戦・速攻・左サイド
   * nameOf: { game, team, code, label, owner }（番号 → 名前。もうないものは '' を返すと名前に入れない）、stat: 集計で選んだマスの名前
   */
  function condName(o, nameOf = {}, stat = '') {
    const part = (list, fn) => {
      const l = (list || []).map((v) => String((fn ? fn(v) : v) || '').trim()).filter(Boolean);
      return l.length > 2 ? `${l[0]} ほか${l.length - 1}` : l.join('・');
    };
    const out = [part(o.games, nameOf.game), part(o.teams, nameOf.team), part(o.codes, nameOf.code), part(o.labels, nameOf.label), part(o.owners, nameOf.owner),
      o.vis === 'private' ? '自分だけ' : o.vis ? '全員に公開' : '', String(o.q || '').trim(), String(stat || '').trim()].filter(Boolean);
    return cut(out.join('・'), NAME_MAX) || '絞り込んだクリップ';
  }
  const cutName = (s) => cut(s, NAME_MAX);
  /** 同じ名前があれば（2）（3）… を付ける */
  function uniqueName(name, taken) {
    const has = new Set(taken);
    if (!has.has(name)) return name;
    for (let i = 2; ; i++) { const t = `（${i}）`, n = cut(name, NAME_MAX - t.length) + t; if (!has.has(n)) return n; }
  }
  const KFRSavedFilter = { MAX, pack, empty, same, clean, add, read, shared, count, activeChips, condName, cutName, uniqueName };
  if (typeof module === 'object' && module.exports) module.exports = KFRSavedFilter;
  else root.KFRSavedFilter = KFRSavedFilter;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.38.2-web-20270101-142044 */

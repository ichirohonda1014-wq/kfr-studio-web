'use strict';
/*
 * 選んだクリップのうち、何本に効くか・なぜ外れるかの数え方と文（画面に関係しない部分。src/core.js・clips.js・analyze.js とテストで共有）
 * 権限の決まりは持たない。消してよいかは env.canDelete（core.js。src/merge.js と同じ決まり）に聞く
 */
(function (root) {
  const GONE = 'もう削除された', OTHERS = '他の人が作った', INSTA = 'Instagram';
  const WHY = {
    del: (c, env) => (env.canDelete(c) ? '' : OTHERS),
    vis: (c, env) => (c.createdBy === env.me ? '' : OTHERS),
    export: (c, env) => (env.isReel(c) ? INSTA : ''),
    ai: (c, env) => (env.isReel(c) ? INSTA : ''),
  };
  /** 理由をまとめた文。1種類なら理由だけ、いくつかあれば本数も書く */
  function whyText(out) {
    const by = new Map();
    for (const x of out) by.set(x.why, (by.get(x.why) || 0) + 1);
    return by.size === 1 ? [...by.keys()][0] : [...by].map(([w, n]) => `${w} ${n}本`).join('・');
  }
  /** op: del / vis / export。env: { get(id), me, canDelete(clip), isReel(clip) } → { op, ok: [番号], out: [{ id, why }], why } */
  function plan(op, ids, env) {
    const ok = [], out = [];
    for (const id of new Set(ids)) {
      const c = env.get(id), why = c ? WHY[op](c, env) : GONE;
      if (why) out.push({ id, why }); else ok.push(id);
    }
    return { op, ok, out, why: whyText(out) };
  }
  /** メニューに書く1行。全部に効くなら空 */
  const note = (p) => (!p.out.length ? '' : `対象 ${p.ok.length}本（対象外 ${p.out.length}本: ${p.why}）`);
  /** 確認・知らせに書く対象外の文。なければ空 */
  const outText = (p) => (p.out.length ? `対象外 ${p.out.length}本（${p.why}）` : '');
  const KFRBulkPlan = { plan, note, outText };
  if (typeof module === 'object' && module.exports) module.exports = KFRBulkPlan;
  else root.KFRBulkPlan = KFRBulkPlan;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.40.0-web-20270103-002049 */

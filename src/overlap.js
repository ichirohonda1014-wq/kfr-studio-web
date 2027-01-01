'use strict';
/*
 * 同じ所を、ほぼ同時に2人で直したときの知らせ（画面とテストで共有）。
 * 合成は「項目ごとに新しい方」なので、先に直した方の内容は画面から消える。自分が直した内容を開いている間だけ覚えておき、
 * すぐ後にほかの人の内容に変わったら知らせて、戻せるようにする。記録の形・合成の決まりは変えない。
 */
(function (root) {
  /** 見る項目と、画面での呼び名（続けて同じ呼び名の項目は1つにまとめる） */
  const NAME = { name: '名前' };
  const WATCH = { clips: { title: '名前', note: 'キャプション' }, playlists: { name: '名前', rows: '並び', items: '並び' }, games: { title: '名前' },
    panels: { name: '名前', items: '位置や見た目' }, teams: NAME, codeLists: NAME, codes: NAME, labelSets: NAME, labelGroups: NAME, labels: NAME,
    plays: { title: '名前', note: 'メモ', order: 'フレームの並び' },
    playbooks: { name: '名前' },
    pbBlocks: { text: '本文', styles: '書式', links: '映像リンク' } };
  /** プレーボードのフレームは1枚ずつ別の項目（f_○○）なので、名前の決まった項目のほかに見る */
  const isFrame = (coll, f) => coll === 'plays' && f.startsWith('f_');
  const WINDOW = 5 * 60 * 1000; // 自分の変更が相手に届くまでの間とみなす長さ
  const same = (a, b) => JSON.stringify(a == null ? null : a) === JSON.stringify(b == null ? null : b);
  const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
  const lc = (s) => String(s || '').toLowerCase();

  /**
   * gone(クリップID): 消されたクリップか（消えて並びから外れただけなら知らせない）
   * rebase(e, cur): 今の値 cur に自分の変更が全部残っていれば、cur から自分の変更だけを除いた形。残っていなければ null
   */
  function createOverlap({ gone = () => false, rebase = () => null } = {}) {
    const mine = new Map(); // "<coll>/<id> <項目>" → { coll, id, f, v, old, t, sent }

    /** 自分が直した（old: 直す前の記録、patch: 変えた項目、t: 記録の時刻、offline: まだ送れていない） */
    function note(coll, id, patch, old, t, offline = false) {
      for (const f of [...Object.keys(WATCH[coll] || {}), ...Object.keys(patch).filter((x) => isFrame(coll, x))]) {
        if (patch[f] === undefined) continue;
        const k = `${coll}/${id} ${f}`, was = mine.get(k);
        // 続けて直している間は、最初に直す前の形を覚えておく
        const go = was && t - was.sent < WINDOW && same(was.v, old[f]);
        mine.set(k, { coll, id, f, v: clone(patch[f]), old: go ? was.old : clone(old[f]), t, sent: offline ? Infinity : t });
      }
    }
    /** インターネットにつながって、ためていた変更を送った */
    function online(t) { for (const e of mine.values()) if (e.sent === Infinity) e.sent = t; }

    /**
     * ほかの人（または同じアカウントの別端末）の内容に変わったものを返す（1度だけ）。
     * files: 全員の記録、get(coll, id): 今の記録、me: 自分のメール、mineFile: 自分の記録ファイル名（渡せば同一メールの別端末も検出）
     * [{ coll, id, by, sameUser?, fields: [項目], mine: {項目: 値}, old: {項目: 値} }]
     */
    function check(files, get, me, mineFile = '') {
      const hits = new Map();
      const live = (e, v) => (e.coll === 'playlists' && e.f === 'items' ? (v || []).filter((id) => !gone(id)) : v);
      for (const [k, e] of mine) {
        const cur = get(e.coll, e.id);
        if (!cur) { mine.delete(k); continue; }
        if (same(cur[e.f], e.v)) continue;
        const under = rebase(e, cur[e.f]);
        if (under) { e.v = clone(cur[e.f]); e.old = clone(under); continue; } // 相手の変更が足されただけ。知らせず、覚えておく形を今の値に合わせる
        let by = '', t = 0, sameUser = false;
        for (const [file, d] of Object.entries(files)) {
          if (mineFile ? file === mineFile : lc(d && d.email) === lc(me)) continue;
          const r = d && d.rec && d.rec[`${e.coll}/${e.id}`], x = r && r[e.f];
          if (Array.isArray(x) && x[1] >= e.t && x[1] > t && same(x[0], cur[e.f])) { by = lc(d.email); t = x[1]; sameUser = lc(d.email) === lc(me); }
        }
        mine.delete(k);
        if (!by || t - e.sent > WINDOW || same(live(e, cur[e.f]), live(e, e.v))) continue;
        const hk = `${e.coll}/${e.id}`;
        const h = hits.get(hk) || { coll: e.coll, id: e.id, by, sameUser, fields: [], mine: {}, old: {} };
        h.fields.push(e.f); h.mine[e.f] = e.v; h.old[e.f] = e.old;
        hits.set(hk, h);
      }
      for (const h of hits.values()) { // 並びは rows と items で1つ。片方だけ変わっても、両方を自分の内容に戻す
        if (h.coll !== 'playlists' || !(h.fields.includes('rows') || h.fields.includes('items'))) continue;
        for (const f of ['rows', 'items']) {
          const e = mine.get(`playlists/${h.id} ${f}`);
          if (e) { h.mine[f] = e.v; h.old[f] = e.old; mine.delete(`playlists/${h.id} ${f}`); }
        }
      }
      return [...hits.values()];
    }

    /** 自分の内容に戻すときに書く項目。cur: 今の記録（ほかの人の内容）。相手が足したクリップは残す */
    function back(h, cur) {
      const p = clone(h.mine);
      if (h.coll === 'playlists' && p.items) {
        const had = new Set([...(h.old.items || []), ...p.items]);
        p.items = [...p.items.filter((id) => !gone(id)), ...(cur.items || []).filter((id) => !had.has(id))];
      }
      return p;
    }
    return { note, online, check, back };
  }
  /** 直した所の呼び名（例: 名前・並び） */
  const fieldNames = (h) => [...new Set(h.fields.map((f) => (isFrame(h.coll, f) ? '同じフレーム' : WATCH[h.coll][f])))].join('・');

  const KFROverlap = { createOverlap, fieldNames, WINDOW };
  if (typeof module === 'object' && module.exports) module.exports = KFROverlap;
  else root.KFROverlap = KFROverlap;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.38.2-web-20270101-142044 */

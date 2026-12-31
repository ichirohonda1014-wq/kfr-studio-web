'use strict';
/*
 * ラベルの「コピー・カット → 貼り付け」で、何をどう書き換えるかを決める（画面と自動テストで共有）。
 * 画面には触らず、書き込む中身だけを返す。
 *   kind 'group' … 列（グループ）ごと。今のラベルセット（setId）へ
 *   kind 'label' … ラベルを1つずつ。貼り付け先の列（groupId）へ
 * カットは番号（id）を変えずに移すので、クリップに付いたラベルはそのまま残る。コピーは新しい番号で作る。
 */
(function (root) {
  const DEFAULT_SET = 'ls01';
  const setOf = (g) => (g && g.setId) || DEFAULT_SET;
  const byOrder = (a, b) => (a.order || 0) - (b.order || 0) || String(a.name || '').localeCompare(String(b.name || ''), 'ja');
  const maxOrder = (xs) => Math.max(0, ...xs.map((x) => x.order || 0));

  function freeName(name, used) {
    if (!used.has(name)) return name;
    for (let i = 1; ; i++) { const n = `${name} のコピー${i > 1 ? i : ''}`; if (!used.has(n)) return n; }
  }

  /**
   * 返り値 { groups, labels: put に渡す中身, count: 貼り付けた数, skipped: 飛ばした数 }
   * newId: 新しい番号を作る関数
   */
  function planPaste({ kind, cut, ids, groups, labels, setId, groupId, newId }) {
    const want = new Set(ids);
    const out = { groups: [], labels: [], count: 0, skipped: 0 };
    const inSet = groups.filter((g) => setOf(g) === setId);
    const inSetIds = new Set(inSet.map((g) => g.id));
    const usedKeys = new Set(labels.filter((l) => inSetIds.has(l.groupId) && l.key).map((l) => l.key.toLowerCase()));
    // コピーでは、貼り付け先のセットで使っているキーは外す（どちらが付くか分からなくなるので）
    const keyFor = (l) => { const k = (l.key || '').toLowerCase(); if (!k || usedKeys.has(k)) return ''; usedKeys.add(k); return k; };

    if (kind === 'group') {
      const names = new Set(inSet.map((g) => g.name));
      let order = maxOrder(groups);
      for (const g of groups.filter((x) => want.has(x.id)).sort(byOrder)) {
        if (cut && setOf(g) === setId) { out.skipped++; continue; }
        const name = freeName(g.name, names);
        names.add(name);
        order++;
        if (cut) out.groups.push({ id: g.id, name, setId, order });
        else {
          const id = newId();
          out.groups.push({ id, name, setId, color: g.color, exclusive: !!g.exclusive, order });
          for (const l of labels.filter((x) => x.groupId === g.id).sort(byOrder)) out.labels.push({ id: newId(), name: l.name, groupId: id, key: keyFor(l), order: l.order || 0 });
        }
        out.count++;
      }
      return out;
    }

    if (!groups.some((g) => g.id === groupId)) return out;
    const there = labels.filter((l) => l.groupId === groupId);
    const names = new Set(there.map((l) => l.name));
    let order = maxOrder(there);
    // ids の順（画面に並んでいた順）に貼る
    for (const id of ids) {
      const l = labels.find((x) => x.id === id);
      if (!l) continue;
      if (names.has(l.name)) { out.skipped++; continue; } // 同じ名前は増やさない（カットでも元の場所に残す）
      names.add(l.name);
      order++;
      out.labels.push(cut ? { id: l.id, groupId, order } : { id: newId(), name: l.name, groupId, key: keyFor(l), order });
      out.count++;
    }
    return out;
  }

  /** Shift で選ぶ: 前に選んだものから今のものまで（並び順の全部） */
  function rangeOf(order, from, to) {
    const a = order.indexOf(from), b = order.indexOf(to);
    if (b < 0) return [];
    if (a < 0) return [to];
    return order.slice(Math.min(a, b), Math.max(a, b) + 1);
  }

  const KFRLabelClip = { planPaste, rangeOf };
  if (typeof module === 'object' && module.exports) module.exports = KFRLabelClip;
  else root.KFRLabelClip = KFRLabelClip;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.36.0-web-20261231-215659 */

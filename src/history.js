'use strict';
/*
 * 元に戻す（⌘Z）・やり直す（⌘⇧Z）。分析・クリップ・プレイリストで共通（画面とテストで共有）。
 * - core.js の put / del が、クリップとプレイリストの「変える前・変えた後」をここに渡す。
 *   1回の操作（同じ瞬間の変更）は、まとめて1回で戻る。
 * - 戻すのは、その操作で変わった項目だけ。その後に別の人（や自分の別の操作）が同じ項目を変えていたら、上書きしない。
 * - 覚えているのはアプリを開いている間だけ（自分の操作だけ）。
 */
(function (root) {
  const IGNORE = new Set(['id', 'updatedAt', 'updatedBy', 'createdAt', 'createdBy']);
  const LINKED = { playlists: ['rows', 'items'] }; // 一緒に戻す項目（片方だけ戻すと食い違う）
  const MERGE_MS = 10000; // 続けて書いたキャプションは、この間なら1回で戻す

  const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
  const same = (a, b) => JSON.stringify(a == null ? null : a) === JSON.stringify(b == null ? null : b);
  const changedFields = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((f) => !IGNORE.has(f) && !same(a[f], b[f]));
  /** 前はなかった項目に戻すときの「空」の値 */
  const emptyOf = (v) => (Array.isArray(v) ? [] : typeof v === 'string' ? '' : typeof v === 'boolean' ? false : null);

  /**
   * get(coll, id) 今の記録 / put(coll, obj) / del(coll, ids)
   * canRestore(coll, obj) 消したものを戻してよいか（クリップは、試合が残っているときだけ）
   */
  function createHistory({ get, put, del, canRestore = () => true, now = () => Date.now(), later = (fn) => queueMicrotask(fn), limit = 100 }) {
    const undo = [], redo = [];
    let pending = [];
    let applying = false;

    /** 変更を1つ覚える。before が null なら作った、after が null なら消した */
    function record(coll, id, before, after) {
      if (applying) return;
      if (before && after && !changedFields(before, after).length) return;
      const p = pending.find((c) => c.coll === coll && c.id === id);
      if (p) { p.after = clone(after); return; }
      if (!pending.length) later(commit);
      pending.push({ coll, id, before: clone(before), after: clone(after) });
    }

    const onlyNote = (s) => s.changes.length === 1 && s.changes[0].before && s.changes[0].after
      && changedFields(s.changes[0].before, s.changes[0].after).join() === 'note';

    /** ためた変更を1回分にする。できた（か、まとめた先の）1回分を返す */
    function commit() {
      if (!pending.length) return null;
      const step = { changes: pending, at: now() };
      pending = [];
      redo.length = 0;
      const last = undo[undo.length - 1];
      if (last && step.at - last.at < MERGE_MS && onlyNote(step) && onlyNote(last) && last.changes[0].id === step.changes[0].id) {
        last.changes[0].after = step.changes[0].after; last.at = step.at;
        return last;
      }
      undo.push(step);
      if (undo.length > limit) undo.shift();
      return step;
    }

    /** 1つの変更を from の状態から to の状態へ。できたら true */
    function move(c, from, to) {
      const cur = get(c.coll, c.id);
      if (!c[to]) { // 作ったものを消す / 消したものをもう一度消す
        if (!cur) return false;
        c[from] = clone(cur); // あとでやり直すときは、今の形に戻す
        del(c.coll, [c.id]);
        return !get(c.coll, c.id);
      }
      if (!c[from]) { // 消したもの（作ったのを戻したもの）を戻す
        if (cur || !canRestore(c.coll, c[to])) return false;
        put(c.coll, clone(c[to]));
        return true;
      }
      if (!cur) return false;
      let fields = changedFields(c[from], c[to]);
      const ok = (f) => same(cur[f], c[from][f]);
      const linked = fields.filter((f) => (LINKED[c.coll] || []).includes(f));
      if (!linked.every(ok)) fields = fields.filter((f) => !linked.includes(f));
      fields = fields.filter(ok);
      if (!fields.length) return false;
      const patch = { id: c.id, updatedAt: now() };
      for (const f of fields) patch[f] = c[to][f] === undefined ? emptyOf(c[from][f]) : clone(c[to][f]);
      put(c.coll, patch);
      return true;
    }

    function apply(step, back) {
      const [from, to] = back ? ['after', 'before'] : ['before', 'after'];
      // クリップを先に（戻すクリップがある状態で、プレイリストを戻す）
      const list = [...step.changes].sort((a, b) => (a.coll === 'clips' ? 0 : 1) - (b.coll === 'clips' ? 0 : 1));
      applying = true;
      try { return { step, done: list.filter((c) => move(c, from, to)) }; } finally { applying = false; }
    }

    /** 戻す（back）/ やり直す。step を指定すると、その1回分だけ（知らせの「元に戻す」ボタン用） */
    function run(back, step) {
      commit();
      const src = back ? undo : redo, dst = back ? redo : undo;
      const i = step ? src.indexOf(step) : src.length - 1;
      if (i < 0) return null;
      const [s] = src.splice(i, 1);
      const r = apply(s, back);
      if (r.done.length) dst.push(s);
      return r;
    }

    /** もう戻せないもの（映像ファイルを消したクリップなど）が入った操作を忘れる */
    function forget(ids) {
      commit();
      const set = new Set(ids);
      for (const list of [undo, redo]) {
        for (let i = list.length - 1; i >= 0; i--) if (list[i].changes.some((c) => set.has(c.id))) list.splice(i, 1);
      }
    }

    return { record, commit, undo: (step) => run(true, step), redo: () => run(false), forget };
  }

  /** 知らせの文（例: クリップ3本の削除） */
  function describe(step) {
    const clips = step.changes.filter((c) => c.coll === 'clips');
    const main = clips.length ? clips : step.changes;
    const isClip = main[0].coll === 'clips';
    const what = isClip ? `クリップ${main.length > 1 ? `${main.length}本` : ''}` : 'プレイリスト';
    const kind = main.every((c) => !c.before) ? '作成' : main.every((c) => !c.after) ? '削除' : '変更';
    return `${what}の${kind}`;
  }

  const KFRHistory = { createHistory, describe };
  if (typeof module === 'object' && module.exports) module.exports = KFRHistory;
  else root.KFRHistory = KFRHistory;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.10.0-web-20261227-011232 */

'use strict';
/*
 * 元に戻す（⌘Z）・やり直す（⌘⇧Z）。分析・クリップ・プレイリスト・プレーブック・プレーボードと、設定のコード・ラベルで共通（画面とテストで共有）。
 * - core.js の put / del が、クリップ・プレイリスト・プレーブック・プレーボードの「変える前・変えた後」をここに渡す。
 *   1回の操作（同じ瞬間の変更）は、まとめて1回で戻る。
 * - 戻すのは、その操作で変わった項目だけ。その後に別の人（や自分の別の操作）が同じ項目を変えていたら、上書きしない。
 * - 覚えているのはアプリを開いている間だけ（自分の操作だけ）。
 */
(function (root) {
  const IGNORE = new Set(['id', 'updatedAt', 'updatedBy', 'createdAt', 'createdBy']);
  const LINKED = { playlists: ['rows', 'items'], pbBlocks: ['text', 'links'] }; // 一緒に戻す項目（片方だけ戻すと食い違う）
  /** コード・ラベル・チームの設定。戻すときは入れ物から順に戻し、消すときはその逆（中のものが先に外れないように） */
  const CONFIG = ['teams', 'codeLists', 'labelSets', 'labelGroups', 'labels', 'codes'];
  const TYPED = new Set(['note', 'text']); // 続けて書く項目（キャプション・プレーブックの行の文字）
  const MERGE_MS = 10000; // 続けて書いた文字は、この間なら1回で戻す

  const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
  const same = (a, b) => JSON.stringify(a == null ? null : a) === JSON.stringify(b == null ? null : b);
  const changedFields = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((f) => !IGNORE.has(f) && !same(a[f], b[f]));
  /** 変わった項目の名前。プレーブックの行の文字に付けた映像は、文字と一緒に動くので文字の変更に含める */
  const fieldKey = (a, b) => { const f = changedFields(a, b); return (f.includes('text') ? f.filter((x) => x !== 'links') : f).join(); };
  /** 前はなかった項目に戻すときの「空」の値 */
  const emptyOf = (v) => (Array.isArray(v) ? [] : typeof v === 'string' ? '' : typeof v === 'boolean' ? false : null);

  /**
   * get(coll, id) 今の記録 / put(coll, obj) / del(coll, ids)
   * batch(fn) fn の中の put / del をまとめて1回で書く（件数の多い操作のため）
   * joinLabels(cur, add, drop) クリップの今のラベルに、足す・外す分だけを当てた並び（ラベルの削除を戻すとき、その後に付けたラベルを残すため）
   * tag() 操作をした場所（設定での操作は設定でだけ戻す、など。run の only で選ぶ）
   * canRestore(coll, obj) 消したものを戻してよいか（クリップは、試合が残っているときだけ）
   */
  function createHistory({ get, put, del, canRestore = () => true, joinLabels = null, tag = () => '', batch = (fn) => fn(), now = () => Date.now(), later = (fn) => queueMicrotask(fn), limit = 100 }) {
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

    const onlyTyped = (s) => { // 続けて書いただけの1回なら、その項目の名前
      const c = s.changes[0];
      const f = s.changes.length === 1 && c.before && c.after ? fieldKey(c.before, c.after) : '';
      return TYPED.has(f) ? f : '';
    };

    /**
     * ためた変更を1回分にする。できた（か、まとめた先の）1回分を返す
     * mergeKey を付けると、同じ mergeKey で続けた1つの記録の変更を1回にまとめる（クリップの開始・終了を少しずつ動かしたとき）
     */
    function commit(mergeKey = '') {
      if (!pending.length) return null;
      const step = { changes: pending, at: now(), tag: tag(), ...(mergeKey ? { mergeKey } : {}) };
      pending = [];
      redo.length = 0;
      const last = undo[undo.length - 1];
      if (last && step.at - last.at < MERGE_MS && onlyTyped(step) && onlyTyped(step) === onlyTyped(last) && last.changes[0].id === step.changes[0].id) {
        last.changes[0].after = step.changes[0].after; last.at = step.at;
        return last;
      }
      if (last && mergeKey && last.mergeKey === mergeKey && step.at - last.at < MERGE_MS && step.changes.length === 1 && last.changes.length === 1 && last.changes[0].id === step.changes[0].id) {
        const c = last.changes[0];
        c.after = step.changes[0].after; last.at = step.at;
        if (!changedFields(c.before, c.after).length) { undo.pop(); return null; } // 元の位置に戻った。何も起きない ⌘Z を残さない
        return last;
      }
      undo.push(step);
      if (undo.length > limit) undo.shift();
      return step;
    }

    /** 1つの変更を from の状態から to の状態へ。できたら true */
    function move(c, from, to, config) {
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
      const patch = { id: c.id, updatedAt: now() };
      let joined = false;
      if (config && joinLabels && c.coll === 'clips' && fields.includes('labels') && !ok('labels')) {
        const a = c[from].labels || [], b = c[to].labels || [], next = joinLabels(cur.labels || [], b.filter((x) => !a.includes(x)), a.filter((x) => !b.includes(x)));
        if (!same(next, cur.labels || [])) { patch.labels = next; joined = true; }
      }
      fields = fields.filter(ok);
      if (!fields.length && !joined) return false;
      for (const f of fields) patch[f] = c[to][f] === undefined ? emptyOf(c[from][f]) : clone(c[to][f]);
      put(c.coll, patch);
      return true;
    }

    function apply(step, back) {
      const [from, to] = back ? ['after', 'before'] : ['before', 'after'];
      // クリップを先に（戻すクリップがある状態で、プレイリストを戻す）
      const rank = (c) => { const i = CONFIG.indexOf(c.coll); return i < 0 ? (c.coll === 'clips' ? 0 : 1) : c[to] ? i - 9 : 9 - i; };
      const list = [...step.changes].sort((a, b) => rank(a) - rank(b));
      const config = list.some((c) => CONFIG.includes(c.coll));
      applying = true;
      try { return { step, done: batch(() => list.filter((c) => move(c, from, to, config))) }; } finally { applying = false; }
    }

    /** 戻す（back）/ やり直す。step を指定すると、その1回分だけ（知らせの「元に戻す」ボタン用）。only(tag) は、対象にする場所 */
    function run(back, step, only = () => true) {
      commit();
      const src = back ? undo : redo, dst = back ? redo : undo;
      let i = step ? src.indexOf(step) : src.length - 1;
      if (!step) while (i >= 0 && !only(src[i].tag)) i--;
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

    const canUndo = (only = () => true) => pending.length > 0 || undo.some((s) => only(s.tag));
    const canRedo = (only = () => true) => redo.some((s) => only(s.tag));
    /** その1回分が、まだ戻せる操作に残っているか */
    const has = (step) => undo.includes(step);
    return { has, record, commit, undo: (step, only) => run(true, step, only), redo: (only) => run(false, null, only), forget, canUndo, canRedo };
  }

  /** プレーボード。フレームは1枚ずつ別の項目（f_○○）で、消したフレームは null */
  function describePlay(rows) {
    const c = rows[0], many = rows.length > 1 ? `${rows.length}件` : '';
    if (!c.before) return `プレー${many}の作成`;
    if (!c.after) return `プレー${many}の削除`;
    const f = changedFields(c.before, c.after), frames = f.filter((x) => x.startsWith('f_'));
    if (frames.some((x) => !c.before[x])) return 'フレームの追加';
    if (frames.some((x) => !c.after[x])) return 'フレームの削除';
    return frames.length ? 'コートの図の変更' : f.includes('order') ? 'フレームの並べ替え' : f.join() === 'note' ? 'メモの変更' : 'プレーの設定の変更';
  }

  /** 知らせの文（例: クリップ3本の削除） */
  function describe(step) {
    const book = step.changes.find((c) => c.coll === 'playbooks');
    if (book) return `プレーブックの冊の${!book.before ? '作成' : !book.after ? '削除' : '変更'}`;
    const rows = step.changes.filter((c) => c.coll === 'pbBlocks');
    if (rows.length) {
      const made = rows.filter((c) => !c.before).length, gone = rows.filter((c) => !c.after).length;
      const only = (f) => rows.every((c) => c.before && c.after && fieldKey(c.before, c.after) === f);
      return made && gone ? '行の入れ替え' : made ? `行の追加${made > 1 ? `（${made}行）` : ''}` : gone ? `行の削除${gone > 1 ? `（${gone}行）` : ''}`
        : only('text') ? '文字の変更' : only('order') ? '並べ替え' : only('links') ? '文字に付けた映像の変更' : '行の変更';
    }
    const plays = step.changes.filter((c) => c.coll === 'plays');
    if (plays.length) return describePlay(plays);
    const cfg = step.changes.filter((c) => CONFIG.includes(c.coll));
    const clips = step.changes.filter((c) => c.coll === 'clips');
    if (clips.length && cfg.length && cfg.every((c) => !c.before)) return `クリップ${clips.length > 1 ? `${clips.length}本` : ''}とチーム・ラベルの変更`;
    if (cfg.length) {
      const gone = cfg.filter((c) => !c.after), made = cfg.filter((c) => !c.before);
      const pool = gone.length ? gone : made.length ? made : cfg;
      const coll = CONFIG.find((x) => pool.some((c) => c.coll === x)), xs = pool.filter((c) => c.coll === coll);
      const what = { teams: 'チーム', codeLists: 'コードリスト', codes: 'コード', labelSets: 'ラベルセット', labelGroups: 'ラベルのグループ', labels: 'ラベル' }[coll];
      return `${what}${xs.length > 1 ? `${xs.length}個` : `「${(xs[0].before || xs[0].after).name || ''}」`}の${gone.length ? '削除' : made.length ? '作成' : '変更'}`;
    }
    const main = clips.length ? clips : step.changes;
    const isClip = main[0].coll === 'clips';
    const what = isClip ? `クリップ${main.length > 1 ? `${main.length}本` : ''}` : 'プレイリスト';
    const kind = main.every((c) => !c.before) ? '作成' : main.every((c) => !c.after) ? '削除' : '変更';
    return `${what}の${kind}`;
  }

  const KFRHistory = { createHistory, describe, CONFIG };
  if (typeof module === 'object' && module.exports) module.exports = KFRHistory;
  else root.KFRHistory = KFRHistory;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.40.0-web-20270103-002049 */

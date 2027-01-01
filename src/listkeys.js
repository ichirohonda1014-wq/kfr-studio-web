'use strict';
/*
 * 一覧の画面のキー操作（試合映像・プレイリスト・プレーブック・プレーボード・選手に送るで共通）。
 *   ⌘F 検索欄へ → ↓ か Return で一番上の結果を選ぶ → ↑↓ で選ぶ → Return で開く → Esc で選ぶのをやめる
 * 選んでいるものは細い枠線（.kbsel）で示す。枠線はキーを使っている間だけ出し、マウスで押したら消す（どこにいたかは覚えておく）。
 */
(function (root) {
  let keyed = false; // 最後の操作がキーか（マウスだけの人に枠線を見せない）
  const lists = [];
  /** 画面に出ているか（隠れた検索欄へは移らない） */
  const visible = (n) => !!n && !n.hidden && !n.disabled && (!n.getClientRects || n.getClientRects().length > 0);

  /**
   * box   一覧の画面の要素（検索欄もこの中）
   * search 検索欄のセレクタ / items 並んでいるもののセレクタ（並びを返す関数でもよい） / id(el) その番号
   * open(id) 開く / apply(値) 打ち終わりを待たずに、検索の言葉を今すぐ一覧に当てる
   * pick() 検索欄から一覧へ移るときの動き（自前の選び方を持つクリップタブ用。省けば一番上を選ぶ）
   */
  function create({ box, search, items, id, open, apply = null, pick = null }) {
    let cur = '';
    const all = () => (typeof items === 'function' ? items() : [...box.querySelectorAll(items)]);
    const at = (xs) => xs.findIndex((n) => id(n) === cur);
    function paint(n, on) {
      n.classList.toggle('kbsel', on);
      if (on) n.setAttribute('aria-current', 'true'); else n.removeAttribute('aria-current');
    }
    /** 描き直した後に呼ぶ。選んでいたものが消えていたら、選ぶのをやめる */
    function mark() {
      const xs = all();
      if (cur && xs.length && at(xs) < 0) cur = '';
      for (const n of xs) paint(n, keyed && !!cur && id(n) === cur);
    }
    function select(v, scroll = true) {
      cur = v || ''; mark();
      const n = all().find((x) => id(x) === cur);
      if (n && scroll) n.scrollIntoView({ block: 'nearest' });
    }
    function clear() { cur = ''; mark(); }
    function first() {
      if (pick) return pick();
      const xs = all(); if (!xs.length) return false;
      keyed = true; select(id(xs[0])); return true;
    }
    /** ⌘F。検索欄へ移って全部選ぶ。検索欄が出ていなければ何もしない（false） */
    function find() {
      const q = box.querySelector(search); if (!visible(q)) return false;
      q.focus(); q.select(); return true;
    }
    function onKey(e) {
      if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
      if (root.document && root.document.querySelector && root.document.querySelector('.pop')) return false; // メニューが開いているときは、メニューのキー
      const xs = all();
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!xs.length) return false;
        e.preventDefault(); keyed = true;
        const i = at(xs), n = i < 0 ? 0 : Math.min(xs.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)));
        select(id(xs[n])); return true;
      }
      const i = at(xs), shown = i >= 0 && xs[i].classList.contains('kbsel'); // 枠線が出ていないのに開かない
      if (e.key === 'Enter' && shown) { e.preventDefault(); if (!e.repeat) open(cur); return true; }
      if (e.key === 'Escape' && shown) { e.preventDefault(); clear(); return true; }
      return false;
    }
    box.addEventListener('keydown', (e) => {
      const q = e.target;
      if (!q || !q.matches || !q.matches(search) || e.isComposing || e.keyCode === 229) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || (e.key !== 'ArrowDown' && e.key !== 'Enter')) return;
      e.preventDefault(); e.stopPropagation(); // 画面のキー操作（src/app.js）で、もう一度動かないように
      if (apply) apply(q.value);
      if (first() !== false) { const n = box.querySelector(search); if (n) n.blur(); }
    });
    const list = { onKey, find, mark, select, clear, current: () => cur };
    lists.push(list);
    return list;
  }

  if (root.document && root.document.addEventListener) {
    root.document.addEventListener('keydown', (e) => { if (!['Shift', 'Meta', 'Control', 'Alt'].includes(e.key)) keyed = true; }, true);
    root.document.addEventListener('pointerdown', () => { if (keyed) { keyed = false; for (const l of lists) l.mark(); } }, true);
  }
  const KFRListKeys = { create };
  if (typeof module === 'object' && module.exports) module.exports = KFRListKeys;
  else root.KFRListKeys = KFRListKeys;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.38.2-web-20270101-142044 */

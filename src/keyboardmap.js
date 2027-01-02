'use strict';
/*
 * キーボードの図（設定の「キーボード操作」）の決まり: どのキーが何に使われていて、重なったらどれが効くか
 * （画面に関係しない部分。src/settings.js とテストで共有。標準の操作・固定のキーの表もここだけに置く）
 * 効く順は src/analyze.js の onKey と同じ: 固定 → 映像の操作 → コード → ラベル → 標準の操作
 * （1・2 のチームボタンはフィルムスタディだけ。そこではコードより優先、ラベルがあればラベルが優先）
 */
(function (root) {
  /** コード・ラベルに割り当てると、そちらが優先されて使えなくなる標準の操作 */
  const STANDARD = { j: '減速', k: '停止', l: '加速', p: 'クリップ再生' };
  /** 変えられない操作（映像の操作のキーには選べない） */
  const FIXED = {
    ' ': '再生・停止', ArrowUp: '再生・停止', ArrowDown: '再生・停止', ',': '少し戻す', '.': '少し進める', Tab: '次のクリップ', Enter: 'まとめて編集',
  };
  const VIDEO = '映像のある画面', AN = '試合の分析', CL = 'クリップ';
  const FIXED_USE = {
    ' ': [{ name: FIXED[' '], where: VIDEO }],
    ArrowUp: [{ name: FIXED.ArrowUp, where: '映像のある画面（クリップの一覧では、前のクリップを選ぶ）' }],
    ArrowDown: [{ name: FIXED.ArrowDown, where: '映像のある画面（クリップの一覧では、次のクリップを選ぶ）' }],
    ',': [{ name: FIXED[','], where: VIDEO }],
    '.': [{ name: FIXED['.'], where: VIDEO }],
    Tab: [{ name: FIXED.Tab, where: '試合の分析・クリップ' }],
    Enter: [{ name: FIXED.Enter, where: '試合の分析（クリップの一覧では、選んだクリップを再生）' }],
    Delete: [{ name: 'クリップを削除', where: '試合の分析・クリップ' }],
    Escape: [{ name: '選択を解除', where: '試合の分析・クリップ' }],
  };
  const FIXED_SHIFT = {
    ArrowUp: [{ name: '続けて選ぶ', where: 'クリップの一覧' }],
    ArrowDown: [{ name: '続けて選ぶ', where: 'クリップの一覧' }],
    Tab: [{ name: '前のクリップ', where: '試合の分析・クリップ' }],
    '/': [{ name: 'キーの早見表', where: 'どの画面でも' }],
  };
  // [ ] は、映像の操作に割り当てるとそちらが優先される（コード・ラベルよりは優先）
  const NUDGE = { '[': ['開始を前へ', '終了を前へ'], ']': ['開始を後へ', '終了を後へ'] };
  const SHIFT_STD = { i: '開始を今の位置に', o: '終了を今の位置に', p: '最後のクリップ再生' };
  const TEAM = { 1: 'チームA', 2: 'チームB' };
  const SPECIAL = { ' ': 'Space', ArrowLeft: '←', ArrowUp: '↑', ArrowDown: '↓', ArrowRight: '→', Tab: 'Tab', Enter: 'Return', Delete: 'Delete', Escape: 'Esc' };
  const ROWS = [
    [...'1234567890-'],
    [...'qwertyuiop[]'],
    [...'asdfghjkl;', 'Enter'],
    [...'zxcvbnm,./'],
    ['Tab', 'Escape', ' ', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight', 'Delete'],
  ];
  const cap = (k) => SPECIAL[k] || k.toUpperCase();
  const isAlnum = (k) => /^[a-z0-9]$/.test(k);

  /** 映像の操作の短い名前（戻る側・進む側） */
  function actionName(a, side) {
    if (side === 'key') return a.id === 'mute' ? '音を消す' : a.id === 'fullscreen' ? '全画面' : a.name;
    if (a.speed) return a.speed < 1 ? `スロー${side === 'back' ? '戻し' : '送り'}` : `${a.speed}倍${side === 'back' ? '戻し' : '送り'}`;
    return `${a.sec}秒${side === 'back' ? '戻す' : '送る'}`;
  }

  /**
   * このキーの使い道を、効く順に並べる
   *  env: { actions: core.js の keymap(), codes: 選んだリストのコード, labels: 選んだセットのラベル }
   *  same … ⇧ を付けなくても同じ働き（⇧ の側を映像の操作に使っても、なくならない）／ apart … 別の画面だけの操作（重なりに数えない）
   */
  function usesOf(key, shift, env) {
    const out = [];
    const add = (kind, name, where, extra) => out.push({ kind, name, where, ...extra });
    const has = (list) => (list || []).filter((x) => String(x.key || '').toLowerCase() === key);
    for (const u of (shift ? FIXED_SHIFT : FIXED_USE)[key] || []) add('fixed', u.name, u.where);
    const combo = shift ? `Shift+${key}` : key;
    for (const a of (env && env.actions) || []) {
      for (const side of ['back', 'fwd', 'key']) if (a[side] === combo) add('player', actionName(a, side), VIDEO);
    }
    if (NUDGE[key]) add('fixed', NUDGE[key][shift ? 1 : 0], AN);
    // 英数字のコード・ラベル・標準の操作は、⇧ を押していても同じに働く
    const same = shift ? { same: true } : {};
    const codes = !shift || isAlnum(key) ? has(env && env.codes) : [];
    const labels = !shift || isAlnum(key) ? has(env && env.labels) : [];
    codes.forEach((c) => add('code', c.name, AN, same));
    labels.forEach((l) => add('label', l.name, AN, same));
    // コードと同じキーでも、使うモードが違うので重なりに数えない（ラベルと同じなら、チームボタンは押せなくなる）
    if (TEAM[key]) add('team', TEAM[key], labels.length || !codes.length ? 'フィルムスタディの分析' : 'フィルムスタディの分析では、コードよりこちら', labels.length ? same : { ...same, apart: true });
    if (shift && SHIFT_STD[key]) add('std', SHIFT_STD[key], AN);
    else if (STANDARD[key]) add('std', STANDARD[key], AN, same);
    if (key === 'x' && !shift) add('std', '拡大表示', CL, { apart: true });
    return out;
  }
  /** 重なっているか（先頭が効き、ほかが使えなくなる） */
  function isClash(uses) {
    const u = uses.filter((x) => !x.apart);
    if (u.length < 2) return false;
    return (u[0].same ? u : u.filter((x) => !x.same)).length > 1;
  }
  /** 図の中身 { rows: [[{ key, cap, uses, kind, name, clash }]], free, clash }。kind は使い道の先頭のもの・free（空き）・none（割り当てに使わないキーで、使い道もない） */
  function build(env, shift) {
    let free = 0, clash = 0;
    const rows = ROWS.map((r) => r.map((key) => {
      const uses = usesOf(key, shift, env);
      const c = { key, cap: cap(key), uses, clash: isClash(uses), kind: 'free', name: '空き' };
      if (uses.length) { c.kind = uses[0].kind; c.name = uses[0].name; } else if (SPECIAL[key]) { c.kind = 'none'; c.name = '—'; } else free++;
      if (c.clash) clash++;
      return c;
    }));
    return { rows, free, clash };
  }

  const KFRKeyboardMap = { STANDARD, FIXED, ROWS, usesOf, isClash, build };
  if (typeof module === 'object' && module.exports) module.exports = KFRKeyboardMap;
  else root.KFRKeyboardMap = KFRKeyboardMap;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.40.0-web-20270103-002049 */

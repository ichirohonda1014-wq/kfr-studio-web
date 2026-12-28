'use strict';
/*
 * コードリストの「まとめて編集」で貼り付けた表を読む（画面と自動テストで共有）。
 * 読めない値は黙って置き換えず、problems に「何行目の何をどうしたか」を入れて返す。
 * 列: 名前 ・ キー（英数字1文字）・ 作り方（前後 / 開始/終了）・ 前(秒) ・ 後(秒) ・ 色（#RRGGBB）
 */
(function (root) {
  const MODE_IN = { window: 'window', '前後': 'window', '押した位置の前後': 'window', toggle: 'toggle', '開始終了': 'toggle', '開始/終了': 'toggle', '開始/終了を押す': 'toggle' };
  const DEF_PRE = 5, DEF_POST = 3, MAX_SEC = 120, MAX_NAME = 40;
  const clampN = (v, a, b) => Math.max(a, Math.min(b, v));

  /** reservedKeys: { キー: 説明 } … 映像の操作・ラベルなどと重なるキー（説明は「〜に使われているので…」の形） */
  function parseCodeTable(text, { reservedKeys = {} } = {}) {
    const rows = [], problems = [];
    let line = 0;
    for (const raw of String(text || '').split(/\r?\n/)) {
      line++;
      if (!raw.trim()) continue;
      const cells = (raw.includes('\t') ? raw.split('\t') : raw.split(/[,，]/)).map((x) => x.trim());
      if (cells[0] === '名前') continue;
      const [name, key = '', how = '', pre = '', post = '', color = ''] = cells;
      const p = (what) => problems.push({ line, name: name || '', what });
      if (!name) { p('名前がないので、この行は読みませんでした'); continue; }
      if (name.length > MAX_NAME) p(`名前が長すぎるので、${MAX_NAME}文字までにしました`);
      let k = String(key).toLowerCase();
      if (k && !/^[a-z0-9]$/.test(k)) { p(`キー「${key}」は使えない（英数字1文字だけ）ので、キーなしにしました`); k = ''; }
      if (k && reservedKeys[k]) p(`キー「${k.toUpperCase()}」は${reservedKeys[k]}`);
      let mode = 'toggle'; // 書いていなければ「開始/終了」（押して開始・もう一度押して終了）
      if (how) { if (MODE_IN[how]) mode = MODE_IN[how]; else p(`作り方「${how}」が分からないので、「開始/終了」にしました（「前後」か「開始/終了」と書きます）`); }
      const sec = (v, def, label) => {
        if (v === '') return def;
        if (isNaN(+v)) { p(`${label}「${v}」が数字でないので、${def}秒にしました`); return def; }
        if (+v < 0 || +v > MAX_SEC) p(`${label}「${v}」は0〜${MAX_SEC}秒にしました`);
        return clampN(+v, 0, MAX_SEC);
      };
      const preV = mode === 'toggle' ? DEF_PRE : sec(pre, DEF_PRE, '前(秒)');
      const postV = mode === 'toggle' ? DEF_POST : sec(post, DEF_POST, '後(秒)');
      let c = '';
      if (color) { if (/^#[0-9a-f]{6}$/i.test(color)) c = color; else p(`色「${color}」が #RRGGBB の形でないので、自動で決めました`); }
      rows.push({ line, name: name.slice(0, MAX_NAME), key: k, mode, pre: preV, post: postV, color: c });
    }
    // 同じキー・同じ名前
    const byKey = {}, byName = {};
    for (const r of rows) {
      if (r.key) (byKey[r.key] || (byKey[r.key] = [])).push(r);
      (byName[r.name] || (byName[r.name] = [])).push(r);
    }
    for (const [k, rs] of Object.entries(byKey)) if (rs.length > 1) problems.push({ line: rs[1].line, name: rs[1].name, what: `キー「${k.toUpperCase()}」が ${rs.map((r) => `${r.line}行目「${r.name}」`).join('・')} で重なっています（押すと最初のコードになります）` });
    for (const [n, rs] of Object.entries(byName)) if (rs.length > 1) problems.push({ line: rs[1].line, name: n, what: `同じ名前「${n}」が ${rs.map((r) => `${r.line}行目`).join('・')} にあります（別々のコードになります）` });
    problems.sort((a, b) => a.line - b.line);
    return { rows, problems };
  }

  const KFRCodeTable = { parseCodeTable, MODE_IN };
  if (typeof module === 'object' && module.exports) module.exports = KFRCodeTable;
  else root.KFRCodeTable = KFRCodeTable;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.24.0-web-20261229-003206 */

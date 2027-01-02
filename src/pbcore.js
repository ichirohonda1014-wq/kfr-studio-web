'use strict';
/*
 * プレーブックの決まり（画面に関係しない部分）。画面（src/playbook.js）と自動テスト（test/pbcore.test.js）で同じものを使う。
 * 決まりは docs/データ仕様書.md 5.13
 *
 *   playbooks/<ID>: { name, order, show }                                … 冊
 *   pbBlocks/<ID>:  { bookId, order, t, lv?, text, list?, indent? }      … 文書の1行。1行を1つの記録にする
 *                                                                          （冊の全文を1つにすると、2人が同時に直したとき片方が消えるため）
 *     映像の行:   { t: 'clip', clipId, clipTitle } / { t: 'playlist', playlistId, playlistTitle } / { t: 'reel', reelUrl, reelTitle } / { t: 'play', playId, playTitle }（プレーボードの図）  … 題名は、元が見られなくなったとき等に出す
 *     文字の映像: links: [{ u, at, w, k: 'clip' | 'playlist' | 'reel' | 'play', id, url?, title }]  … at 文字目からの文字 w に付けた映像
 *
 *     コーチだけの行: coachOnly: true  … 選手サイトに出さない。見出しに付けると、中身も全部出さない
 *
 *   - 階層は order と lv から毎回求める。親の番号は記録しない
 *   - 見出しの「中身」は、次に同じ段か上の段の見出しが来るまで
 *   - 知らない t の行も消さない（後の版で足した行を、前の版で開いたとき）
 */
(function (root) {
  const MAX_LV = 4, MAX_INDENT = 2;
  const UL_STYLES = ['', 'disc', 'circle', 'square', 'dash'];
  const OL_STYLES = ['', 'dec', 'alpha', 'roman', 'paren', 'circle'];
  const STYLE_COLORS = ['red', 'orange', 'gold', 'green', 'blue', 'purple', 'muted'];
  const STYLE_BGS = ['yellow', 'green', 'blue', 'pink', 'orange', 'purple'];
  const STEP = 1024;    // 端に足すときの間。広くとって、間に何度入れても詰まりにくくする
  const MIN_GAP = 1e-6; // これより詰まったら、その冊だけ番号を振り直す
  const num = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const isHead = (b) => !!b && b.t === 'h';
  const isBody = (b) => !!b && b.t === 'p';
  const isText = (b) => isHead(b) || isBody(b);
  /** Instagram リール（または投稿）の URL を確かめて整える → { kind, code, url, embed } / 不正なら null */
  function parseReelUrl(raw) {
    let s = String(raw || '').trim();
    if (!s) return null;
    if (/^(?:www\.|m\.)?instagram\.com\//i.test(s)) s = 'https://' + s;
    let u;
    try { u = new URL(s); } catch (_) { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (!/^(?:www\.|m\.)?instagram\.com$/i.test(u.hostname)) return null;
    const m = /^\/(?:[^/]+\/)?(reels?|p)\/([A-Za-z0-9_-]{5,40})(?:\/|$)/.exec(u.pathname);
    if (!m) return null;
    const kind = m[1] === 'p' ? 'p' : 'reel', code = m[2];
    const url = `https://www.instagram.com/${kind}/${code}/`;
    return { kind, code, url, embed: `${url}embed/` };
  }
  /** 単体クリップの Instagram リール・投稿情報（なければ null） */
  const clipReel = (c) => (c && c.reelUrl ? parseReelUrl(c.reelUrl) : null);
  const isReelClip = (c) => !!clipReel(c);
  const reelLabel = (r) => (r && r.kind === 'p' ? 'Instagram 投稿' : 'Instagram リール');
  /** Google ドキュメント風の行頭入力ショートカット判定（IME 非変換中・半角スペース入力時） */
  function detectShortcut(text, caret) {
    if (typeof text !== 'string' || typeof caret !== 'number' || caret <= 0) return null;
    const head = text.slice(0, caret);
    const mh = /^(#{1,4}) $/.exec(head);
    if (mh) return { kind: 'heading', lv: mh[1].length, rest: text.slice(caret) };
    if (/^[-*] $/.test(head)) return { kind: 'list', list: 'ul', rest: text.slice(caret) };
    if (/^1\. $/.test(head)) return { kind: 'list', list: 'ol', rest: text.slice(caret) };
    return null;
  }
  const isMedia = (b) => !!b && ((b.t === 'clip' && !!b.clipId) || (b.t === 'playlist' && !!b.playlistId) || (b.t === 'play' && !!b.playId) || (b.t === 'reel' && !!parseReelUrl(b.reelUrl)));
  const lvOf = (b) => clamp(Math.round(num(b.lv, 1)), 1, MAX_LV);
  const indentOf = (b) => clamp(Math.round(num(b.indent)), 0, MAX_INDENT);
  /** リストの種類。'ul'（箇条書き）・'ol'（番号付き）・''（なし）。前の版の list: true は 'ul' として読む */
  const listOf = (b) => (!b || !b.list ? '' : b.list === 'ol' ? 'ol' : 'ul');
  /** リストの記号の指定。'' は階層ごとの既定 */
  function listStyleOf(b) {
    const k = listOf(b), s = b && typeof b.listStyle === 'string' ? b.listStyle : '';
    if (k === 'ol') return OL_STYLES.includes(s) ? s : '';
    if (k === 'ul') return UL_STYLES.includes(s) ? s : '';
    return '';
  }

  /** 並び順。order が同じなら ID の順（どの端末でも同じ順になる） */
  const byOrder = (a, b) => num(a.order) - num(b.order) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const blocksOf = (all, bookId) => (all || []).filter((b) => b.bookId === bookId).sort(byOrder);

  /** i 番目の行の中身の終わり（この番号は含まない）。見出しでない行は、その行だけ */
  function endOf(list, i) {
    if (!isHead(list[i])) return i + 1;
    const lv = lvOf(list[i]);
    let j = i + 1;
    while (j < list.length && !(isHead(list[j]) && lvOf(list[j]) <= lv)) j++;
    return j;
  }
  /** 選んだ行に、選んだ見出しの中身を足す（並び順の ID） */
  function withInside(list, ids) {
    const set = new Set(ids), out = new Set();
    list.forEach((b, i) => { if (set.has(b.id)) for (let k = i; k < endOf(list, i); k++) out.add(list[k].id); });
    return list.filter((b) => out.has(b.id)).map((b) => b.id);
  }

  // ------------------------------------------------------------------ コーチだけの行（選手サイトに出さない）
  /** 選手に出さない行の ID（「コーチだけ」の行と、「コーチだけ」の見出しの中身） */
  function hiddenIds(list) {
    const out = new Set();
    list.forEach((b, i) => { if (b.coachOnly && !out.has(b.id)) for (let k = i; k < endOf(list, i); k++) out.add(list[k].id); });
    return out;
  }
  /** 選手に出す行。この版で読めない行は、「コーチだけ」かどうかに関係なく出さない */
  const forPlayers = (list) => { const hid = hiddenIds(list); return list.filter((b) => !hid.has(b.id) && (isText(b) || isMedia(b))); };
  /**
   * 並べ替え・段の変更・行の追加や削除（before → after）で、うっかり選手に見えるようにならないよう、「コーチだけ」を付け足す行の ID
   *   前から出していなかった行は、出さないまま。新しい行は、すぐ上の行に合わせる
   */
  function keepHidden(before, after) {
    const was = new Set(before.map((b) => b.id)), hid = hiddenIds(before), now = hiddenIds(after), out = [];
    let end = 0, up = false;
    after.forEach((b, i) => {
      up = was.has(b.id) ? hid.has(b.id) : up;
      if (!up || now.has(b.id) || i < end) return;
      out.push(b.id); end = endOf(after, i);
    });
    return out;
  }

  // ------------------------------------------------------------------ 段
  const TOO_HIGH = '見出し1より上の段はありません';
  const TOO_DEEP = '見出しは4段までです。中の見出しが5段目になるので、変えませんでした';

  /** 段を d だけ変える。見出しは中の見出しも同じだけ動く。見出しが入っていなければ本文の字下げ。{ patches } か { error } */
  function shift(list, ids, d) {
    const set = new Set(ids);
    if (list.some((b) => set.has(b.id) && isHead(b))) {
      const all = new Set(withInside(list, ids));
      const heads = list.filter((b) => all.has(b.id) && isHead(b));
      if (heads.some((b) => lvOf(b) + d < 1)) return { error: TOO_HIGH };
      if (heads.some((b) => lvOf(b) + d > MAX_LV)) return { error: heads.length > 1 ? TOO_DEEP : '見出しは4段までです' };
      return { patches: heads.map((b) => ({ id: b.id, lv: lvOf(b) + d })) };
    }
    const ps = list.filter((b) => set.has(b.id) && (isBody(b) || isMedia(b)));
    const patches = ps.filter((b) => indentOf(b) + d >= 0 && indentOf(b) + d <= MAX_INDENT).map((b) => ({ id: b.id, indent: indentOf(b) + d }));
    if (ps.length && !patches.length) return { error: d > 0 ? '本文・映像の字下げは2段までです' : 'これより左には動かせません' };
    return { patches };
  }

  /** 選んだ行を見出し lv にする（0 は本文）。見出しの段が変わるときは、選んでいない中の見出しも同じだけ動く */
  function setLevel(list, ids, lv) {
    const set = new Set(ids), to = new Map();
    list.forEach((b, i) => {
      if (!set.has(b.id) || !isText(b)) return;
      if (!lv) { if (isHead(b)) to.set(b.id, { id: b.id, t: 'p', indent: 0 }); return; }
      if (!isHead(b)) { to.set(b.id, { id: b.id, t: 'h', lv, indent: 0 }); return; }
      const d = lv - lvOf(b);
      to.set(b.id, { id: b.id, lv });
      for (let k = i + 1; d && k < endOf(list, i); k++) if (isHead(list[k]) && !set.has(list[k].id)) to.set(list[k].id, { id: list[k].id, lv: lvOf(list[k]) + d });
    });
    const patches = [...to.values()].filter((p) => p.t || p.lv !== lvOf(list.find((b) => b.id === p.id)));
    if (patches.some((p) => p.lv < 1)) return { error: TOO_HIGH };
    if (patches.some((p) => p.lv > MAX_LV)) return { error: TOO_DEEP };
    return { patches };
  }

  // ------------------------------------------------------------------ リスト（箇条書き・番号付き）
  function toAlpha(n) {
    let s = '', x = Math.max(1, Math.floor(n));
    while (x > 0) { x--; s = String.fromCharCode(97 + (x % 26)) + s; x = Math.floor(x / 26); }
    return s;
  }
  const ROMAN = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
  function toRoman(n) {
    let x = Math.max(1, Math.floor(n)), s = '';
    for (const [v, r] of ROMAN) while (x >= v) { s += r; x -= v; }
    return s;
  }
  function toCircled(n) {
    const x = Math.max(1, Math.floor(n));
    if (x <= 20) return String.fromCharCode(0x2460 + x - 1);
    if (x <= 35) return String.fromCharCode(0x3251 + x - 21);
    if (x <= 50) return String.fromCharCode(0x32B1 + x - 36);
    return `(${x})`;
  }
  const UL_MARK = { disc: '•', circle: '◦', square: '▪', dash: '–' };
  const UL_DEFAULT = ['disc', 'circle', 'square'];
  const OL_DEFAULT = ['dec', 'alpha', 'roman'];
  /** 1行のリスト記号の文字 */
  function formatMarker(kind, style, depth, count) {
    if (kind === 'ul') return UL_MARK[style || UL_DEFAULT[depth % UL_DEFAULT.length]] || '•';
    if (kind === 'ol') {
      const s = style || OL_DEFAULT[depth % OL_DEFAULT.length];
      if (s === 'alpha') return `${toAlpha(count)}.`;
      if (s === 'roman') return `${toRoman(count)}.`;
      if (s === 'paren') return `(${count})`;
      if (s === 'circle') return toCircled(count);
      return `${count}.`;
    }
    return '';
  }
  /**
   * 冊の並び list から、各行のリスト記号を求める → Map<行の ID, 記号の文字>
   *   - 既定では階層ごとに記号が変わる（箇条書き: • → ◦ → ▪ / 番号付き: 1. → a. → i.）
   *   - 見出しの深さは、上の見出しのうち同じリスト種類の数。本文の深さは字下げ（0〜2）
   *   - 映像の行が間に入っても、連番は途切れない
   */
  function listMarkers(list) {
    const out = new Map();
    const hKinds = new Array(MAX_LV + 1).fill(''), hCounts = new Array(MAX_LV + 1).fill(0);
    const pCounts = new Array(MAX_INDENT + 1).fill(0);
    for (const b of list || []) {
      if (isHead(b)) {
        const lv = lvOf(b), k = listOf(b);
        pCounts.fill(0);
        for (let x = lv + 1; x <= MAX_LV; x++) { hCounts[x] = 0; hKinds[x] = ''; }
        hKinds[lv] = k;
        if (k === 'ol') {
          hCounts[lv]++;
          let d = 0; for (let x = 1; x < lv; x++) if (hKinds[x] === 'ol') d++;
          out.set(b.id, formatMarker('ol', listStyleOf(b), d, hCounts[lv]));
        } else if (k === 'ul') {
          hCounts[lv] = 0;
          let d = 0; for (let x = 1; x < lv; x++) if (hKinds[x] === 'ul') d++;
          out.set(b.id, formatMarker('ul', listStyleOf(b), d, 0));
        } else hCounts[lv] = 0;
      } else if (isBody(b)) {
        const ind = indentOf(b), k = listOf(b);
        for (let x = ind + 1; x <= MAX_INDENT; x++) pCounts[x] = 0;
        if (k === 'ol') {
          pCounts[ind]++;
          out.set(b.id, formatMarker('ol', listStyleOf(b), ind, pCounts[ind]));
        } else if (k === 'ul') {
          pCounts[ind] = 0;
          out.set(b.id, formatMarker('ul', listStyleOf(b), ind, 0));
        } else pCounts[ind] = 0;
      }
    }
    return out;
  }
  /** 単一行の記号指定時に、同じ親・同じ段で続いている同じ種類のリスト行をまとめて集める */
  function sameListGroup(list, idx, kind) {
    const b = list[idx], out = [b];
    if (isHead(b)) {
      const lv = lvOf(b);
      for (let i = idx - 1; i >= 0; i--) {
        if (!isHead(list[i])) continue;
        const x = lvOf(list[i]);
        if (x < lv) break;
        if (x === lv) { if (listOf(list[i]) === kind) out.unshift(list[i]); else break; }
      }
      for (let i = idx + 1; i < list.length; i++) {
        if (!isHead(list[i])) continue;
        const x = lvOf(list[i]);
        if (x < lv) break;
        if (x === lv) { if (listOf(list[i]) === kind) out.push(list[i]); else break; }
      }
      return out;
    }
    const ind = indentOf(b);
    for (let i = idx - 1; i >= 0; i--) {
      if (isHead(list[i])) break;
      if (!isBody(list[i])) continue;
      const x = indentOf(list[i]);
      if (x < ind) break;
      if (x === ind) { if (listOf(list[i]) === kind) out.unshift(list[i]); else break; }
    }
    for (let i = idx + 1; i < list.length; i++) {
      if (isHead(list[i])) break;
      if (!isBody(list[i])) continue;
      const x = indentOf(list[i]);
      if (x < ind) break;
      if (x === ind) { if (listOf(list[i]) === kind) out.push(list[i]); else break; }
    }
    return out;
  }
  /**
   * リスト（箇条書き 'ul'・番号付き 'ol'）を付ける・外す・記号を変える。見出し1〜4にも本文にも付けられる
   * style を省くとトグル（選んだ行が全部同じ種類なら外す）。style を渡すとその記号にする（1行だけ選んで既に同じ種類なら、同じ段の続きもそろえる）
   */
  function setList(list, ids, kind, style) {
    const set = new Set(ids), ts = list.filter((b) => set.has(b.id) && isText(b));
    if (!ts.length) return { error: 'リストにできるのは見出しと本文の行だけです' };
    if (style === undefined) {
      const off = !kind || ts.every((b) => listOf(b) === kind);
      if (off) return { patches: ts.filter((b) => listOf(b) || b.listStyle).map((b) => ({ id: b.id, list: false, listStyle: '' })) };
      return { patches: ts.filter((b) => listOf(b) !== kind).map((b) => ({ id: b.id, list: kind, listStyle: '' })) };
    }
    const valid = kind === 'ol' ? (OL_STYLES.includes(style) ? style : '') : kind === 'ul' ? (UL_STYLES.includes(style) ? style : '') : '';
    let targets = ts;
    if (ts.length === 1 && listOf(ts[0]) === kind) {
      const idx = list.findIndex((b) => b.id === ts[0].id);
      if (idx >= 0) targets = sameListGroup(list, idx, kind);
    }
    return { patches: targets.filter((b) => listOf(b) !== kind || listStyleOf(b) !== valid).map((b) => ({ id: b.id, list: kind, listStyle: valid })) };
  }
  /** 箇条書きの付け外し（setList の短縮） */
  const toggleList = (list, ids) => setList(list, ids, 'ul');

  // ------------------------------------------------------------------ 並び順
  /**
   * list の at 番目の前に n 行入れるときの order。間が詰まっていたら、その冊の番号を振り直す
   * → { orders: 入れる行の order, patches: 振り直す { id, order } }
   */
  function place(list, at, n) {
    const a = list[at - 1], b = list[at];
    const from = a ? num(a.order) : b ? num(b.order) - STEP * (n + 1) : 0;
    const gap = a && b ? (num(b.order) - num(a.order)) / (n + 1) : STEP;
    if (gap >= MIN_GAP) return { orders: Array.from({ length: n }, (_, i) => from + gap * (i + 1)), patches: [] };
    const patches = [];
    list.forEach((x, i) => { const order = STEP * (i + 1 + (i >= at ? n : 0)); if (order !== x.order) patches.push({ id: x.id, order }); });
    return { orders: Array.from({ length: n }, (_, i) => STEP * (at + i + 1)), patches };
  }

  /** 選んだ行（見出しは中身ごと）を、beforeId の行の前（なければ最後）へ動かす。動かないなら null */
  function move(list, ids, beforeId) {
    const set = new Set(withInside(list, ids));
    if (!set.size || (beforeId && set.has(beforeId))) return null;
    const moving = list.filter((b) => set.has(b.id)), rest = list.filter((b) => !set.has(b.id));
    const at = beforeId ? rest.findIndex((b) => b.id === beforeId) : rest.length;
    if (at < 0) return null;
    const after = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
    if (after.every((b, i) => b.id === list[i].id)) return null;
    const { orders, patches } = place(rest, at, moving.length);
    return [...patches, ...moving.map((b, i) => ({ id: b.id, order: orders[i] }))];
  }

  /**
   * 上（-1）・下（1）のボタンで動かす先。{ before: ID か null（最後） } か null（動かせない）
   * 見出しは、ほかの見出しの本文を自分の中身に取り込まない所（同じ段か上の段の見出しの前・最後）だけに動かす
   */
  function stepTarget(list, ids, dir) {
    const set = new Set(withInside(list, ids));
    const i = list.findIndex((b) => set.has(b.id));
    if (i < 0) return null;
    let j = i; while (j < list.length && set.has(list[j].id)) j++;
    if (!isHead(list[i])) {
      if (dir < 0) return i > 0 ? { before: list[i - 1].id } : null;
      return j < list.length ? { before: j + 1 < list.length ? list[j + 1].id : null } : null;
    }
    const lv = lvOf(list[i]), ok = (k) => isHead(list[k]) && lvOf(list[k]) <= lv;
    if (dir < 0) { for (let k = i - 1; k >= 0; k--) if (ok(k)) return { before: list[k].id }; return null; }
    if (j >= list.length) return null;
    for (let k = j + 1; k < list.length; k++) if (ok(k)) return { before: list[k].id };
    return { before: null };
  }

  /** 畳める範囲の終わり。見出しは endOf、本文はすぐ下に字下げが深い行（入れ子リストなど）が続く間 */
  function foldEndOf(list, i) {
    if (isHead(list[i])) return endOf(list, i);
    if (!isBody(list[i])) return i + 1;
    const ind = indentOf(list[i]);
    let j = i + 1, last = i + 1;
    while (j < list.length && !isHead(list[j])) {
      if (isBody(list[j])) { if (indentOf(list[j]) <= ind) break; last = j + 1; }
      else if (isMedia(list[j])) { if (indentOf(list[j]) > ind || last > i + 1) last = j + 1; else break; }
      else if (last > i + 1) last = j + 1;
      else break;
      j++;
    }
    return last;
  }

  // ------------------------------------------------------------------ 見せ方
  /**
   * 画面に出す行。depth: 1〜4 はその段までの見出しだけ、0 はすべて。folded: 畳んだ見出し・入れ子リストの ID
   * → [{ b, under: 上の見出しの段（本文の字下げに使う）, inside: 中に出せる行があるか, folded }]
   */
  function visible(list, depth, folded) {
    const out = [];
    const show = (b) => !depth || (isHead(b) && lvOf(b) <= depth);
    let under = 0, skip = 0;
    list.forEach((b, i) => {
      if (isHead(b)) under = lvOf(b);
      if (i < skip || !show(b)) return;
      let inside = false;
      if (isHead(b) || (!depth && isBody(b))) {
        const end = foldEndOf(list, i);
        for (let k = i + 1; k < end && !inside; k++) inside = show(list[k]);
        if (inside && folded.has(b.id)) skip = end;
      }
      out.push({ b, under, inside, folded: inside && folded.has(b.id) });
    });
    return out;
  }
  /** この行を出すために開く行（上にある見出しと、入れ子の親の本文の ID） */
  function parentsOf(list, id) {
    const i = list.findIndex((b) => b.id === id), out = [];
    if (i < 0) return out;
    // 入れ子の中の映像の行も、親を畳むと一緒に隠れる（foldEndOf）。畳むときと同じ範囲で探す
    if (!isHead(list[i])) for (let k = i - 1; k >= 0 && !isHead(list[k]); k--) if (isBody(list[k]) && foldEndOf(list, k) > i) out.push(list[k].id);
    let lv = isHead(list[i]) ? lvOf(list[i]) : MAX_LV + 1;
    for (let k = i - 1; k >= 0 && lv > 1; k--) if (isHead(list[k]) && lvOf(list[k]) < lv) { out.push(list[k].id); lv = lvOf(list[k]); }
    return out;
  }

  // ------------------------------------------------------------------ 探す・「（未定）」
  const search = typeof module === 'object' && module.exports ? require('./gamesearch.js') : root.KFRGameSearch;
  // 濁点が別の文字になっているもの（半角カナなど）は、前の文字と合わせて1つに数える
  const LETTERS = /[^][\u3099\u309a\uff9e\uff9f\p{M}]*/gu;
  /** 文字 text の中の、q と同じ所 → [{ s, e }]（元の文字での場所。重ならない）。全角・半角、大文字・小文字、かな・カナは区別しない */
  function findIn(text, q) {
    const w = search.norm(q).trim(), out = [];
    if (!w || !search.norm(text).includes(w)) return out;
    let hay = ''; const at = []; // hay の1文字ごとの、元の文字での場所（「㌔」→「きろ」のように長さが変わるため）
    for (const m of text.matchAll(LETTERS)) { const n = search.norm(m[0]); for (let i = 0; i < n.length; i++) at.push([m.index, m.index + m[0].length]); hay += n; }
    for (let i = hay.indexOf(w); i >= 0; i = hay.indexOf(w, i + w.length)) {
      const s = at[i][0], e = at[i + w.length - 1][1];
      if (!out.length || s >= out[out.length - 1].e) out.push({ s, e });
    }
    return out;
  }
  /** 文字 text の中の「（未定）」→ [{ s, e }] */
  const undecidedIn = (text) => [...String(text || '').matchAll(/[（(]未定[）)]/g)].map((m) => ({ s: m.index, e: m.index + m[0].length }));
  const textOf = (b) => (isText(b) ? b.text || '' : '');
  /** 冊の中を探す → [{ id, s, e }]（上から順）。read: 行の文字（映像の行の題名も探すときは画面が渡す） */
  const findAll = (list, q, read = textOf) => list.flatMap((b) => findIn(read(b), q).map((r) => ({ id: b.id, ...r })));
  /** 冊の中の「（未定）」→ [{ id, s, e }]（上から順） */
  const undecided = (list, read = textOf) => list.flatMap((b) => undecidedIn(read(b)).map((r) => ({ id: b.id, ...r })));
  /** from（{ id, s }）の次（d: 1）・前（-1）の hits の番号。端まで来たら反対の端へ回る。なければ -1 */
  function stepHit(list, hits, from, d) {
    if (!hits.length) return -1;
    const row = new Map(list.map((b, i) => [b.id, i])), r = row.has(from.id) ? row.get(from.id) : -1;
    const side = (h) => row.get(h.id) - r || h.s - from.s;
    if (d > 0) return Math.max(0, hits.findIndex((h) => side(h) > 0));
    for (let i = hits.length - 1; i >= 0; i--) if (side(hits[i]) < 0) return i;
    return hits.length - 1;
  }

  // ------------------------------------------------------------------ 貼り付け
  // 行を読む処理は、Play Board 3D の src/core/draft.ts を元にした。文字は書き換えない（行の前後の空白だけ除く）
  const BLANK = /^[ \t\u3000\u00a0]*/;
  const widthOf = (s) => [...BLANK.exec(s)[0]].reduce((n, c) => n + (c === '\t' ? 4 : c === '\u3000' ? 2 : 1), 0);

  /** 文字だけの貼り付け → [{ text, indent }]。空の行だけ除く */
  function linesFromText(src) {
    return String(src || '').split(/\r\n?|\n|\u2028|\u2029/).filter((l) => l.trim()).map((l) => ({ text: l.trim(), indent: Math.min(MAX_INDENT, Math.floor(widthOf(l) / 4)) }));
  }

  const BLOCK_TAGS = new Set(['p', 'div', 'blockquote', 'section', 'article', 'header', 'footer', 'main', 'pre', 'dl', 'dt', 'dd', 'figure']);
  const SKIP_TAGS = new Set(['style', 'script', 'meta', 'title', 'head', 'template']);
  function marginOf(el) {
    const m = /margin-left:\s*([\d.]+)(pt|px|em)/i.exec(el.getAttribute('style') || '');
    return m ? Math.round(+m[1] / (m[2] === 'pt' ? 36 : m[2] === 'px' ? 48 : 2)) : 0;
  }
  /** 書式つきの貼り付け（Google ドキュメントなど）→ [{ text, indent, heading?, list? }]。書式は持ち込まない */
  function linesFromHtml(rootNode) {
    const out = [];
    let buf = '', at = { list: '', depth: 0, margin: 0, heading: 0 };
    const flush = () => {
      const text = buf.replace(/\u00a0/g, ' ').replace(/[\r\n]+/g, ' ').trim();
      buf = '';
      if (!text) return;
      const o = { text, indent: Math.min(MAX_INDENT, at.list ? Math.max(0, at.depth - 1) : at.margin) };
      if (at.heading) o.heading = at.heading; else if (at.list) o.list = at.list;
      out.push(o);
    };
    const walk = (node, ctx) => {
      for (const c of Array.from(node.childNodes || [])) {
        if (c.nodeType === 3) { if (!buf.trim()) at = ctx; buf += c.textContent || ''; continue; }
        if (c.nodeType !== 1) continue;
        const tag = c.tagName.toLowerCase();
        if (SKIP_TAGS.has(tag)) continue;
        if (tag === 'br') { flush(); continue; }
        let next = null;
        if (tag === 'ul' || tag === 'ol') next = { ...ctx, list: tag, depth: ctx.depth + 1 };
        else if (tag === 'li') next = { ...ctx, list: ctx.list || 'ul', depth: +c.getAttribute('aria-level') || Math.max(1, ctx.depth) };
        else if (/^h[1-6]$/.test(tag)) next = { ...ctx, heading: +tag[1] };
        else if (tag === 'tr') next = ctx;                                  // 表は1行を1つの行にする
        else if (tag === 'td' || tag === 'th') { if (buf.trim()) buf += ' '; walkInline(c); continue; }
        else if (BLOCK_TAGS.has(tag)) next = { ...ctx, margin: marginOf(c) };
        if (!next) { walk(c, ctx); continue; }
        flush(); walk(c, next); flush();
      }
    };
    const walkInline = (cell) => { if (!buf.trim()) at = { list: '', depth: 0, margin: 0, heading: 0 }; buf += (cell.textContent || '').replace(/\s+/g, ' ').trim(); };
    walk(rootNode, at);
    flush();
    return out;
  }

  /** 行の頭の記号の種類。ここにないものは「記号のない行」 */
  const MARKS = [
    ['wide', /^(?:[0-9０-９]+．|[０-９]+[.、])(?![0-9０-９])/],
    ['circled', /^[①-⑳㉑-㉟㊱-㊿]/],
    ['dot', /^\d+[.)](?!\d)/],
    ['lenticular', /^【/],
    ['angle', /^[〈<＜]/],
    ['quote', /^[“”"〝]/],
  ];
  /**
   * 貼り付けた行の、段の案 → [{ text, t, lv?, list?, indent? }]。行は減らさず、文字も変えない
   *   1. 「・」「⇒」で始まる行は本文
   *   2. 貼り付け元で見出しになっている行は、その段（5段目より深いものは本文）
   *   3. 記号のない行は本文
   *   4. 記号は、種類が出てきた順に入れ子にする（記号と段の対応は決めておかない）。「１．」は見出し1で、入れ子をやり直す
   */
  function propose(lines) {
    let seen = new Map(), cur = 0;
    return lines.map((l) => {
      const list = l.list === 'ol' ? 'ol' : l.list ? 'ul' : false;
      const body = { text: l.text, t: 'p', list, indent: clamp(num(l.indent), 0, MAX_INDENT) };
      const head = (lv) => { if (lv > MAX_LV) return { ...body, list: false, indent: 0 }; cur = lv; return { text: l.text, t: 'h', lv }; };
      if (/^(?:・|⇒)/.test(l.text)) return body;
      const mark = (MARKS.find(([, re]) => re.test(l.text)) || [''])[0];
      if (l.heading) { if (mark && l.heading <= MAX_LV) seen.set(mark, l.heading); return head(l.heading); }
      if (!mark) return body;
      if (mark === 'wide') { seen = new Map([['wide', 1]]); return head(1); }
      if (!seen.has(mark)) seen.set(mark, cur + 1);
      return head(seen.get(mark));
    });
  }

  // ------------------------------------------------------------------ 映像
  /** 映像・図の行 ⇔ { k: 'clip' | 'playlist' | 'reel' | 'play', id, url?, title } */
  function mediaOf(b) {
    if (b.t === 'clip') return { k: 'clip', id: b.clipId, title: b.clipTitle || '' };
    if (b.t === 'playlist') return { k: 'playlist', id: b.playlistId, title: b.playlistTitle || '' };
    if (b.t === 'play') return { k: 'play', id: b.playId, title: b.playTitle || '' };
    const p = parseReelUrl(b.reelUrl);
    return { k: 'reel', id: p ? p.code : '', url: p ? p.url : '', title: b.reelTitle || '' };
  }
  function mediaRow(m) {
    if (m.k === 'clip') return { t: 'clip', clipId: m.id, clipTitle: m.title };
    if (m.k === 'playlist') return { t: 'playlist', playlistId: m.id, playlistTitle: m.title };
    if (m.k === 'play') return { t: 'play', playId: m.id, playTitle: m.title };
    const p = parseReelUrl(m.url);
    return { t: 'reel', reelUrl: p ? p.url : '', reelTitle: m.title || '' };
  }

  /*
   * 文字に付けた映像。場所（at）だけでなく付けた文字（w）も覚える。文字と links は別の項目なので、
   * ほかの人や前の版が文字だけを直すと at がずれることがある。そのときは w を探して、一番近い所に付け直す
   */
  const linksOf = (b) => (b && Array.isArray(b.links) ? b.links.filter((l) => l && l.w && (l.k === 'reel' ? !!parseReelUrl(l.url) : (!!l.id && (l.k === 'clip' || l.k === 'playlist' || l.k === 'play')))) : []);
  /** links が今の文字のどこにあるか → { on: [{ l, s, e }]（前から順・重ならない）, lost: [見つからない l] } */
  function locate(text, links) {
    const on = [], lost = [];
    for (const l of links) {
      const free = (s) => !on.some((x) => s < x.e && s + l.w.length > x.s);
      let best = -1;
      if (text.startsWith(l.w, l.at) && free(l.at)) best = l.at;
      else for (let s = text.indexOf(l.w); s >= 0; s = text.indexOf(l.w, s + 1)) if (free(s) && (best < 0 || Math.abs(s - l.at) < Math.abs(best - l.at))) best = s;
      if (best < 0) lost.push(l); else on.push({ l, s: best, e: best + l.w.length });
    }
    return { on: on.sort((a, b) => a.s - b.s), lost };
  }
  /** 文字を直したときの links。付けた文字を全部消したら外れ、見つからないものはそのまま残す */
  function moveLinks(links, was, text) {
    if (!links.length || was === text) return links;
    let p = 0; while (p < was.length && p < text.length && was[p] === text[p]) p++;
    let q = 0; while (q < was.length - p && q < text.length - p && was[was.length - 1 - q] === text[text.length - 1 - q]) q++;
    const oe = was.length - q, ne = text.length - q, d = ne - oe;
    const { on, lost } = locate(was, links), out = [];
    for (const { l, s, e } of on) {
      let a = s, b = e;
      if (e <= p) ; else if (s >= oe) { a += d; b += d; } else {
        if (p <= s && oe >= e) continue;
        if (p <= s) a = ne;
        b = oe >= e ? p : e + d;
      }
      const w = text.slice(a, b);
      if (w.trim()) out.push(a === l.at && w === l.w ? l : { ...l, at: a, w });
    }
    return [...out, ...lost];
  }
  /** at 文字目で行を分けたときの links → [前の行, 後の行]。またぐものは前の行に残す */
  function splitLinks(links, text, at) {
    const { on, lost } = locate(text, links), a = [], b = [];
    for (const { l, s, e } of on) if (s >= at) b.push({ ...l, at: s - at }); else a.push({ ...l, at: s, w: text.slice(s, Math.min(e, at)) });
    return [[...a, ...lost], b];
  }
  /** 文字 text の後ろに、次の行（links を持つ）をつなげたときの links */
  const joinLinks = (links, text, next) => [...links, ...next.map((l) => ({ ...l, at: l.at + text.length }))];
  /** s〜e 文字目に映像を付ける（重なっていたものは外れる） */
  function addLink(links, text, s, e, link) {
    const { on, lost } = locate(text, links);
    return [...on.filter((x) => x.e <= s || x.s >= e).map((x) => x.l), { ...link, at: s, w: text.slice(s, e) }, ...lost];
  }
  /** 描くための区切り → [{ text, l? }] */
  function pieces(text, links) {
    const out = []; let i = 0;
    for (const { l, s, e } of locate(text, links).on) { if (s > i) out.push({ text: text.slice(i, s) }); out.push({ text: text.slice(s, e), l }); i = e; }
    if (i < text.length) out.push({ text: text.slice(i) });
    return out;
  }
  /** 見出しのすぐ下の本文の終わり（次の見出しの前）。ほかの画面から映像を入れる所 */
  function bodyEnd(list, i) { let j = i + 1; while (j < list.length && !isHead(list[j])) j++; return j; }

  /**
   * 画面の上端付近にある行 topId が属する見出しの ID（目次で「いま見ている章」を光らせる）。
   * 見出しそのものならその ID、最初の見出しより前・見つからないときは ''
   */
  function activeHeadingId(list, topId) {
    if (!topId || !Array.isArray(list)) return '';
    const idx = list.findIndex((b) => b.id === topId);
    if (idx < 0) return '';
    for (let i = idx; i >= 0; i--) if (isHead(list[i])) return list[i].id;
    return '';
  }

  /**
   * 選んだ行 ids の「コーチだけ」状態と、継承元の上位見出しを求める。
   * → { state: 'none' | 'direct' | 'inherited' | 'mixed', parent: { id, text } | null, directCount, hiddenCount }
   */
  function coachStateOf(list, ids) {
    const arr = Array.isArray(list) ? list : [];
    const targetIds = Array.isArray(ids) ? ids : [];
    if (!targetIds.length) return { state: 'none', parent: null, directCount: 0, hiddenCount: 0 };
    const hid = hiddenIds(arr);
    const byId = new Map(arr.map((b, i) => [b.id, { b, i }]));
    let directCount = 0, hiddenCount = 0, inheritedCount = 0, parent = null;
    for (const id of targetIds) {
      const hit = byId.get(id);
      if (!hit) continue;
      if (hid.has(id)) {
        hiddenCount++;
        if (hit.b.coachOnly) directCount++;
        else {
          inheritedCount++;
          if (!parent) {
            for (const pid of parentsOf(arr, id)) {
              const p = byId.get(pid);
              if (p && isHead(p.b) && p.b.coachOnly) { parent = { id: p.b.id, text: p.b.text || '（名前のない見出し）' }; break; }
            }
          }
        }
      }
    }
    if (!hiddenCount) return { state: 'none', parent: null, directCount: 0, hiddenCount: 0 };
    if (hiddenCount < targetIds.length) return { state: 'mixed', parent, directCount, hiddenCount };
    if (inheritedCount > 0 && directCount === 0) return { state: 'inherited', parent, directCount, hiddenCount };
    if (directCount === hiddenCount) return { state: 'direct', parent: null, directCount, hiddenCount };
    return { state: 'mixed', parent, directCount, hiddenCount };
  }

  const defaultBookRead = (b) => (isText(b) ? b.text || '' : isMedia(b) ? mediaOf(b).title || '' : '');
  /**
   * 一覧画面で、冊の名前と中身（見出し・本文・映像の題名）から検索文字 q に合うか判定する。
   * → { matched, inName, inBody, hitCount }
   */
  function matchBook(book, blocks, q, read = defaultBookRead) {
    const query = String(q || '').trim();
    if (!query) return { matched: true, inName: false, inBody: false, hitCount: 0 };
    const inName = findIn((book && book.name) || '', query).length > 0;
    let hitCount = 0;
    for (const b of blocks || []) hitCount += findIn(read(b), query).length;
    const inBody = hitCount > 0;
    return { matched: inName || inBody, inName, inBody, hitCount };
  }

  /** 文字の書式（pbBlocks.styles）: [{ s, e, b?: 1, u?: 1, c?: color, bg?: bg }] */
  function cleanFmt(r) {
    const o = {};
    if (r && r.b) o.b = 1;
    if (r && r.u) o.u = 1;
    if (r && STYLE_COLORS.includes(r.c)) o.c = r.c;
    if (r && STYLE_BGS.includes(r.bg)) o.bg = r.bg;
    return o;
  }
  const hasFmt = (o) => !!(o && (o.b || o.u || o.c || o.bg));
  const sameFmt = (a, b) => !a.b === !b.b && !a.u === !b.u && (a.c || '') === (b.c || '') && (a.bg || '') === (b.bg || '');
  function normalizeStyles(list, maxLen = Infinity) {
    const clean = [];
    for (const r of Array.isArray(list) ? list : []) {
      if (!r || typeof r !== 'object') continue;
      const s = Math.max(0, Math.floor(num(r.s, -1)));
      const e = Math.min(maxLen, Math.floor(num(r.e, -1)));
      const f = cleanFmt(r);
      if (s >= 0 && e > s && hasFmt(f)) clean.push({ s, e, ...f });
    }
    if (!clean.length) return [];
    const pts = [...new Set(clean.flatMap((r) => [r.s, r.e]))].sort((a, b) => a - b);
    const out = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      let cur = {};
      for (const r of clean) if (r.s <= a && r.e >= b) cur = { ...cur, ...cleanFmt(r) };
      if (!hasFmt(cur)) continue;
      const prev = out[out.length - 1];
      if (prev && prev.e === a && sameFmt(prev, cur)) prev.e = b;
      else out.push({ s: a, e: b, ...cur });
    }
    return out;
  }
  const stylesOf = (b) => normalizeStyles(b && b.styles);
  /** 範囲 [s, e) での現在の書式（カーソル位置なら直前文字を優先、選択範囲なら全域共通のもの） */
  function styleAt(styles, s, e) {
    const list = normalizeStyles(styles);
    s = Math.max(0, Math.floor(num(s))); e = Math.max(s, Math.floor(num(e)));
    if (s === e) {
      const hit = (s > 0 && list.find((r) => r.s < s && s <= r.e)) || list.find((r) => r.s <= s && s < r.e);
      return { b: !!(hit && hit.b), u: !!(hit && hit.u), c: (hit && hit.c) || '', bg: (hit && hit.bg) || '' };
    }
    const pts = [...new Set([s, e, ...list.flatMap((r) => [r.s, r.e]).filter((x) => x > s && x < e)])].sort((a, b) => a - b);
    const segs = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const hit = list.find((r) => r.s <= a && r.e >= b);
      segs.push({ b: !!(hit && hit.b), u: !!(hit && hit.u), c: (hit && hit.c) || '', bg: (hit && hit.bg) || '' });
    }
    if (!segs.length) return { b: false, u: false, c: '', bg: '' };
    const f = segs[0];
    return {
      b: segs.every((x) => x.b),
      u: segs.every((x) => x.u),
      c: f.c && segs.every((x) => x.c === f.c) ? f.c : '',
      bg: f.bg && segs.every((x) => x.bg === f.bg) ? f.bg : '',
    };
  }
  /** 範囲 [s, e) に書式 patch（{ toggle: 'b'|'u' } / { c } / { bg } / null=クリア）を適用する */
  function applyStyle(styles, len, s, e, patch) {
    const maxLen = Math.max(0, Math.floor(num(len)));
    const list = normalizeStyles(styles, maxLen);
    s = clamp(Math.floor(num(s)), 0, maxLen);
    e = clamp(Math.floor(num(e)), 0, maxLen);
    if (e <= s) return list;
    let delta = null;
    if (patch !== null) {
      if (patch && (patch.toggle === 'b' || patch.toggle === 'u')) {
        const k = patch.toggle;
        delta = { [k]: styleAt(list, s, e)[k] ? 0 : 1 };
      } else if (patch && typeof patch === 'object') {
        delta = {};
        if ('b' in patch) delta.b = patch.b ? 1 : 0;
        if ('u' in patch) delta.u = patch.u ? 1 : 0;
        if ('c' in patch) delta.c = STYLE_COLORS.includes(patch.c) ? patch.c : '';
        if ('bg' in patch) delta.bg = STYLE_BGS.includes(patch.bg) ? patch.bg : '';
      } else return list;
    }
    const pts = [...new Set([s, e, ...list.flatMap((r) => [r.s, r.e])])].sort((a, b) => a - b);
    const out = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      let cur = {};
      for (const r of list) if (r.s <= a && r.e >= b) cur = { ...cur, ...cleanFmt(r) };
      if (a >= s && b <= e) {
        if (delta === null) cur = {};
        else {
          for (const [k, v] of Object.entries(delta)) {
            if (v) cur[k] = v; else delete cur[k];
          }
        }
      }
      if (hasFmt(cur)) out.push({ s: a, e: b, ...cur });
    }
    return normalizeStyles(out, maxLen);
  }
  /** 文字を直したときの書式追従。activeFmt が指定されれば挿入部分にそれを適用、なければ直前文字を引き継ぐ */
  function moveStyles(styles, was, text, activeFmt = null) {
    const list = normalizeStyles(styles, String(was || '').length);
    if (was === text) return list;
    let p = 0; while (p < was.length && p < text.length && was[p] === text[p]) p++;
    let q = 0; while (q < was.length - p && q < text.length - p && was[was.length - 1 - q] === text[text.length - 1 - q]) q++;
    const oe = was.length - q, ne = text.length - q, d = ne - oe;
    const out = [];
    for (const r of list) {
      const f = cleanFmt(r);
      if (r.s < p) out.push({ s: r.s, e: Math.min(r.e, p), ...f });
      if (r.e > oe) out.push({ s: Math.max(r.s, oe) + d, e: r.e + d, ...f });
    }
    if (ne > p) {
      const ins = activeFmt !== null ? cleanFmt(activeFmt) : cleanFmt(styleAt(list, p, p));
      if (hasFmt(ins)) out.push({ s: p, e: ne, ...ins });
    }
    return normalizeStyles(out, String(text || '').length);
  }
  /** at 文字目で行を分けたときの書式 → [前の行, 後の行] */
  function splitStyles(styles, at) {
    const list = normalizeStyles(styles), a = [], b = [];
    for (const r of list) {
      const f = cleanFmt(r);
      if (r.s < at) a.push({ s: r.s, e: Math.min(r.e, at), ...f });
      if (r.e > at) b.push({ s: Math.max(0, r.s - at), e: r.e - at, ...f });
    }
    return [normalizeStyles(a), normalizeStyles(b)];
  }
  /** 文字（長さ len）の後ろに、次の行（styles next）をつなげたときの書式 */
  const joinStyles = (styles, len, next) => normalizeStyles([...normalizeStyles(styles, len), ...normalizeStyles(next).map((r) => ({ ...r, s: r.s + len, e: r.e + len }))]);

  // ---- 続けて入れた映像・図のまとまり（2027-01-02 川野辺の指定: たたんで1行にする） ----
  /**
   * 続けて入れた映像・図（1つでも。間に文章がなく、字下げが同じ）のまとまり。[{ start, end, ids, play, video }]
   * start・end は list の位置（end は含まない）。play は図の数、video は映像（クリップ・プレイリスト・Instagram）の数
   */
  function mediaRuns(list) {
    const out = [];
    for (let i = 0; i < list.length;) {
      if (!isMedia(list[i])) { i++; continue; }
      let j = i + 1;
      while (j < list.length && isMedia(list[j]) && indentOf(list[j]) === indentOf(list[i])) j++;
      if (j - i >= 1) { // 1つでもたたむ（2027-01-02 川野辺の指定）
        const rows = list.slice(i, j), play = rows.filter((b) => b.t === 'play').length;
        out.push({ start: i, end: j, ids: rows.map((b) => b.id), play, video: rows.length - play });
      }
      i = j;
    }
    return out;
  }
  /** まとまりの短い名前（例: 映像2本・図1枚） */
  const runLabel = (r) => [r.video ? `映像${r.video}本` : '', r.play ? `図${r.play}枚` : ''].filter(Boolean).join('・');

  // ---- PDF に出す見出しを選ぶ（2027-01-02 川野辺の指定。見出し1・2まで選べる。最初は全部選んだ状態） ----
  const PRE = '__pre'; // 最初の見出しより前の行

  /**
   * PDF で選べる見出しの一覧。[{ id, lv: 1|2, text, parent }]（見出し2の parent は上の見出し1。なければ ''）。
   * 最初の見出しより前に行があれば、先頭に { id: '__pre', lv: 1, text: '' } を置く
   */
  function pdfOutline(list) {
    const out = [];
    let h1 = '', any = false;
    for (const x of list) {
      if (isHead(x) && lvOf(x) <= 2) {
        if (lvOf(x) === 1) h1 = x.id;
        out.push({ id: x.id, lv: lvOf(x), text: x.text || '', parent: lvOf(x) === 2 ? h1 : '' });
        any = true;
      } else if (!any && !out.some((o) => o.id === PRE)) out.unshift({ id: PRE, lv: 1, text: '', parent: '' });
    }
    return out;
  }

  /**
   * 選んだ見出しの中の行だけにする。行は、上にある見出し1と見出し2の両方が選ばれているときに出す
   * （見出し1を外すと中の見出し2も出ない。見出し1の直下で見出し2より前の行は、見出し1だけで決まる）
   */
  function pdfPick(list, picked) {
    const on = (id) => picked.has(id);
    let h1 = PRE, h2 = '';
    return list.filter((x) => {
      if (isHead(x) && lvOf(x) === 1) { h1 = x.id; h2 = ''; }
      else if (isHead(x) && lvOf(x) === 2) h2 = x.id;
      return on(h1) && (!h2 || on(h2));
    });
  }

  /**
   * PDF: 中身（文章・図）のない見出しを外す。見出しは、次の同じ段かそれより上の見出しまでに中身の行があれば残す
   * （映像の行を外した後に、見出しだけのページができないように）
   */
  function pruneEmptyHeads(list) {
    const keep = new Array(list.length).fill(true);
    for (let i = 0; i < list.length; i++) {
      if (!isHead(list[i])) continue;
      const lv = lvOf(list[i]);
      let has = false;
      for (let k = i + 1; k < list.length; k++) {
        if (isHead(list[k]) && lvOf(list[k]) <= lv) break;
        if (!isHead(list[k]) && (isMedia(list[k]) || (list[k].text || '').trim())) { has = true; break; }
      }
      keep[i] = has;
    }
    return list.filter((x, i) => keep[i]);
  }

  const KFRPlaybook = { mediaRuns, runLabel, parseReelUrl, clipReel, isReelClip, reelLabel, detectShortcut, isMedia, mediaOf, mediaRow, linksOf, locate, moveLinks, splitLinks, joinLinks, addLink, pieces,
    STYLE_COLORS, STYLE_BGS, stylesOf, applyStyle, styleAt, moveStyles, splitStyles, joinStyles,
    pdfOutline, pdfPick, pruneEmptyHeads, PDF_PRE: PRE, bodyEnd, hiddenIds, forPlayers, keepHidden, activeHeadingId, coachStateOf, matchBook, MAX_LV, MAX_INDENT, UL_STYLES, OL_STYLES, STEP, MIN_GAP, isHead, isBody, isText, lvOf, indentOf, listOf, listStyleOf, formatMarker, listMarkers, byOrder, blocksOf, endOf, foldEndOf, withInside, shift, setLevel, setList, toggleList, place, move, stepTarget,
    visible, parentsOf, findIn, findAll, undecidedIn, undecided, stepHit, linesFromText, linesFromHtml, propose };
  if (typeof module === 'object' && module.exports) module.exports = KFRPlaybook;
  else root.KFRPlaybook = KFRPlaybook;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.41.0-web-20270103-004446 */

'use strict';
/*
 * プレーブックの決まり（画面に関係しない部分）。画面（src/playbook.js）と自動テスト（test/pbcore.test.js）で同じものを使う。
 * 決まりは docs/データ仕様書.md 5.13
 *
 *   playbooks/<ID>: { name, order, show }                                … 冊
 *   pbBlocks/<ID>:  { bookId, order, t, lv?, text, list?, indent? }      … 文書の1行。1行を1つの記録にする
 *                                                                          （冊の全文を1つにすると、2人が同時に直したとき片方が消えるため）
 *     映像の行:   { t: 'clip', clipId, clipTitle } / { t: 'playlist', playlistId, playlistTitle }  … 題名は、元が見られなくなったときに出す
 *     文字の映像: links: [{ u, at, w, k: 'clip' | 'playlist', id, title }]  … at 文字目からの文字 w に付けた映像
 *
 *     コーチだけの行: coachOnly: true  … 選手サイトに出さない。見出しに付けると、中身も全部出さない
 *
 *   - 階層は order と lv から毎回求める。親の番号は記録しない
 *   - 見出しの「中身」は、次に同じ段か上の段の見出しが来るまで
 *   - 知らない t の行も消さない（後の版で足した行を、前の版で開いたとき）
 */
(function (root) {
  const MAX_LV = 4, MAX_INDENT = 2;
  const STEP = 1024;    // 端に足すときの間。広くとって、間に何度入れても詰まりにくくする
  const MIN_GAP = 1e-6; // これより詰まったら、その冊だけ番号を振り直す
  const num = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const isHead = (b) => !!b && b.t === 'h';
  const isBody = (b) => !!b && b.t === 'p';
  const isText = (b) => isHead(b) || isBody(b);
  const isMedia = (b) => !!b && ((b.t === 'clip' && !!b.clipId) || (b.t === 'playlist' && !!b.playlistId));
  const lvOf = (b) => clamp(Math.round(num(b.lv, 1)), 1, MAX_LV);
  const indentOf = (b) => clamp(Math.round(num(b.indent)), 0, MAX_INDENT);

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
    const ps = list.filter((b) => set.has(b.id) && isBody(b));
    const patches = ps.filter((b) => indentOf(b) + d >= 0 && indentOf(b) + d <= MAX_INDENT).map((b) => ({ id: b.id, indent: indentOf(b) + d }));
    if (ps.length && !patches.length) return { error: d > 0 ? '本文の字下げは2段までです' : 'これより左には動かせません' };
    return { patches };
  }

  /** 選んだ行を見出し lv にする（0 は本文）。見出しの段が変わるときは、選んでいない中の見出しも同じだけ動く */
  function setLevel(list, ids, lv) {
    const set = new Set(ids), to = new Map();
    list.forEach((b, i) => {
      if (!set.has(b.id) || !isText(b)) return;
      if (!lv) { if (isHead(b)) to.set(b.id, { id: b.id, t: 'p', list: false, indent: 0 }); return; }
      if (!isHead(b)) { to.set(b.id, { id: b.id, t: 'h', lv, list: false, indent: 0 }); return; }
      const d = lv - lvOf(b);
      to.set(b.id, { id: b.id, lv });
      for (let k = i + 1; d && k < endOf(list, i); k++) if (isHead(list[k]) && !set.has(list[k].id)) to.set(list[k].id, { id: list[k].id, lv: lvOf(list[k]) + d });
    });
    const patches = [...to.values()].filter((p) => p.t || p.lv !== lvOf(list.find((b) => b.id === p.id)));
    if (patches.some((p) => p.lv < 1)) return { error: TOO_HIGH };
    if (patches.some((p) => p.lv > MAX_LV)) return { error: TOO_DEEP };
    return { patches };
  }

  /** 本文の箇条書きを付ける・外す（全部付いていれば外す） */
  function toggleList(list, ids) {
    const set = new Set(ids), ps = list.filter((b) => set.has(b.id) && isBody(b));
    if (!ps.length) return { error: '箇条書きにできるのは本文の行だけです' };
    const on = !ps.every((b) => b.list);
    return { patches: ps.filter((b) => !!b.list !== on).map((b) => ({ id: b.id, list: on })) };
  }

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

  // ------------------------------------------------------------------ 見せ方
  /**
   * 画面に出す行。depth: 1〜4 はその段までの見出しだけ、0 はすべて。folded: 畳んだ見出しの ID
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
      if (isHead(b)) {
        const end = endOf(list, i);
        for (let k = i + 1; k < end && !inside; k++) inside = show(list[k]);
        if (inside && folded.has(b.id)) skip = end;
      }
      out.push({ b, under, inside, folded: inside && folded.has(b.id) });
    });
    return out;
  }
  /** この行を出すために開く見出し（上にある見出しの ID） */
  function parentsOf(list, id) {
    const i = list.findIndex((b) => b.id === id), out = [];
    let lv = isHead(list[i]) ? lvOf(list[i]) : MAX_LV + 1;
    for (let k = i - 1; k >= 0 && lv > 1; k--) if (isHead(list[k]) && lvOf(list[k]) < lv) { out.push(list[k].id); lv = lvOf(list[k]); }
    return out;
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
    let buf = '', at = { list: false, depth: 0, margin: 0, heading: 0 };
    const flush = () => {
      const text = buf.replace(/\u00a0/g, ' ').replace(/[\r\n]+/g, ' ').trim();
      buf = '';
      if (!text) return;
      const o = { text, indent: Math.min(MAX_INDENT, at.list ? Math.max(0, at.depth - 1) : at.margin) };
      if (at.heading) o.heading = at.heading; else if (at.list) o.list = true;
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
        if (tag === 'ul' || tag === 'ol') next = { ...ctx, list: true, depth: ctx.depth + 1 };
        else if (tag === 'li') next = { ...ctx, list: true, depth: +c.getAttribute('aria-level') || Math.max(1, ctx.depth) };
        else if (/^h[1-6]$/.test(tag)) next = { ...ctx, heading: +tag[1] };
        else if (tag === 'tr') next = ctx;                                  // 表は1行を1つの行にする
        else if (tag === 'td' || tag === 'th') { if (buf.trim()) buf += ' '; walkInline(c); continue; }
        else if (BLOCK_TAGS.has(tag)) next = { ...ctx, margin: marginOf(c) };
        if (!next) { walk(c, ctx); continue; }
        flush(); walk(c, next); flush();
      }
    };
    const walkInline = (cell) => { if (!buf.trim()) at = { list: false, depth: 0, margin: 0, heading: 0 }; buf += (cell.textContent || '').replace(/\s+/g, ' ').trim(); };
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
      const body = { text: l.text, t: 'p', list: !!l.list, indent: clamp(num(l.indent), 0, MAX_INDENT) };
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
  /** 映像の行 ⇔ { k: 'clip' | 'playlist', id, title } */
  const mediaOf = (b) => (b.t === 'clip' ? { k: 'clip', id: b.clipId, title: b.clipTitle || '' } : { k: 'playlist', id: b.playlistId, title: b.playlistTitle || '' });
  const mediaRow = (m) => (m.k === 'clip' ? { t: 'clip', clipId: m.id, clipTitle: m.title } : { t: 'playlist', playlistId: m.id, playlistTitle: m.title });

  /*
   * 文字に付けた映像。場所（at）だけでなく付けた文字（w）も覚える。文字と links は別の項目なので、
   * ほかの人や前の版が文字だけを直すと at がずれることがある。そのときは w を探して、一番近い所に付け直す
   */
  const linksOf = (b) => (b && Array.isArray(b.links) ? b.links.filter((l) => l && l.w && l.id && (l.k === 'clip' || l.k === 'playlist')) : []);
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

  const KFRPlaybook = { isMedia, mediaOf, mediaRow, linksOf, locate, moveLinks, splitLinks, joinLinks, addLink, pieces, bodyEnd, hiddenIds, forPlayers, keepHidden, MAX_LV, MAX_INDENT, STEP, MIN_GAP, isHead, isBody, isText, lvOf, indentOf, byOrder, blocksOf, endOf, withInside, shift, setLevel, toggleList, place, move, stepTarget,
    visible, parentsOf, linesFromText, linesFromHtml, propose };
  if (typeof module === 'object' && module.exports) module.exports = KFRPlaybook;
  else root.KFRPlaybook = KFRPlaybook;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.15.0-web-20261228-001552 */

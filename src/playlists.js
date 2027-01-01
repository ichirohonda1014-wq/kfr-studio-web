'use strict';
/* プレイリストタブ（ver2 から2段階）
 * 1. プレイリスト一覧（カード表示・リスト表示を切り替えられる）。押すと 2 を開く
 * 2. プレイリストの中の編集（見た目と操作は ClipStock の「プレイリスト」に合わせる）。左上の「← 一覧」で 1 に戻る
 * - 左: 映像・操作ボタン・キャプション（クリップの note。映像の左下に小さいテロップで出る）
 *   Aa を付けた行は「#番号 行名」をキャプションの上に大きく出す
 * - 右: 行の一覧。各行に #番号・行名・Aa・クリップのブロック（長さに比例）・件数・×
 * - 境目（左右・映像とキャプションの間）はドラッグで大きさを変えられる（このMacに覚える）
 * 記録: playlists.rows = [{ id, name, color, items: [クリップID], showTitle }]（前の版の hidden は使わない）。
 *       playlists.items（全部の行をつなげた順）も一緒に書く（前の版・他の画面・FILM ROOM・書き出しが使う）。
 *       items にあって rows にないクリップ（クリップタブの「プレイリストへ」などで足したもの）は、最後の行に入れて表示する。
 */

const ROW_COLORS = [
  ['', '標準'], ['#000000', '黒'], ['#FFFFFF', '白'], ['#E5322D', '赤'], ['#1D4ED8', '青'], ['#F2C811', '黄'],
  ['#16A34A', '緑'], ['#7C3AED', '紫'], ['#F97316', 'オレンジ'], ['#EC4899', 'ピンク'], ['#6B7280', '灰'],
];

/** 行の一覧（items と食い違わないように直したもの。記録は書き換えない） */
const plRows = (pl) => KFRSite.rowsOf(pl, rid); // 決まりは src/playersite.js（選手サイトと同じ並びにする）
/** 行を保存（items も一緒に） */
function savePlRows(plId, rows) {
  const clean = rows.map((r) => ({ id: r.id, name: r.name, color: r.color || '', showTitle: !!r.showTitle, items: [...r.items] }));
  put('playlists', { id: plId, rows: clean, items: clean.flatMap((r) => r.items), updatedAt: Date.now() });
}
/*
 * ボタン・メニューで動かすときの決まり（画面に関係しない。rows を書き換え、動いたら true。test/playlistmove.test.js）
 * seen(クリップID): 画面に出ているか。ほかの人の「自分だけ」のクリップは出ないので、とばして動かす
 */
/** クリップを行の中で前（d = -1）・後ろ（d = 1）へ1つ動かす */
function plMoveClip(rows, rowId, cid, d, seen = () => true) {
  const r = rows.find((x) => x.id === rowId); if (!r) return false;
  const shown = r.items.filter((x) => x === cid || seen(x));
  const i = shown.indexOf(cid); const next = shown[i + d];
  if (i < 0 || next === undefined) return false;
  r.items = r.items.filter((x) => x !== cid);
  r.items.splice(r.items.indexOf(next) + (d > 0 ? 1 : 0), 0, cid);
  return true;
}
/** クリップを別の行の最後へ移す */
function plClipToRow(rows, rowId, cid, toId) {
  const from = rows.find((x) => x.id === rowId), to = rows.find((x) => x.id === toId);
  if (!from || !to || from === to || !from.items.includes(cid)) return false;
  from.items = from.items.filter((x) => x !== cid);
  to.items.push(cid);
  return true;
}
/** 行を上（d = -1）・下（d = 1）へ1つ動かす */
function plMoveRow(rows, rowId, d) {
  const i = rows.findIndex((x) => x.id === rowId);
  if (i < 0 || !rows[i + d]) return false;
  rows.splice(i + d, 0, rows.splice(i, 1)[0]);
  return true;
}
/** 再生中の位置（全体で何本目か・どの行の何件目か。画面に関係しない純粋関数） */
function plProgress(rows, now, seen = () => true) {
  let total = 0; let index = 0; let rowNum = 0; let rowName = ''; let rowColor = ''; let rowPos = 0; let rowCount = 0;
  for (let ri = 0; ri < (rows || []).length; ri++) {
    const r = rows[ri];
    const items = (r.items || []).filter((id) => seen(id));
    if (now && !index && r.id === now.rowId) {
      const pos = items.indexOf(now.cid);
      if (pos >= 0) {
        index = total + pos + 1;
        rowNum = ri + 1;
        rowName = r.name || '（無題）';
        rowColor = r.color || '';
        rowPos = pos + 1;
        rowCount = items.length;
      }
    }
    total += items.length;
  }
  return { index, total, rowNum, rowName, rowColor, rowPos, rowCount };
}
/** 再生バーの各ボタンの無効状態（クリップ0本・最初・最後で押し間違いを防ぐ） */
function plTransportState(prog) {
  const empty = !prog || prog.total <= 0;
  const playing = !empty && prog.index > 0;
  return {
    prev: empty || prog.index === 1,
    b5: !playing,
    toggle: empty,
    f5: !playing,
    next: empty || (playing && prog.index >= prog.total),
  };
}
/** プレイリスト一覧の絞り込み結果の案内文 */
function plFilterSummary(total, shown, q, ownerLabel) {
  const kw = String(q || '').trim();
  const parts = [];
  if (kw) parts.push(`検索「${kw}」`);
  if (ownerLabel) parts.push(ownerLabel);
  if (!parts.length) return { active: false, text: '' };
  return { active: true, text: `絞り込み中（${parts.join('・')}）：${shown} / ${total}件` };
}
/** 文字の色（背景が明るければ黒） */
function textOn(bg) {
  const m = /^#?([0-9a-f]{6})$/i.exec(bg || ''); if (!m) return '';
  const n = parseInt(m[1], 16); const y = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255));
  return y > 150 ? '#111' : '#fff';
}

S.views.playlists = (() => {
  const el = $('#tab-playlists');
  // cur: 今のプレイリスト、now: 再生中 { rowId, cid }、sel: 選んだブロック（右クリック・Delete 用）
  // stage: 'list'（プレイリスト一覧）/ 'edit'（プレイリストの中の編集）
  const L = { cur: null, built: false, player: null, now: null, playing: false, drag: null, owner: '', q: '', sel: null, stage: 'list', capState: '', capCid: '', reelSrc: '' };
  const scale = () => { try { return +localStorage.getItem('kfr.plBlockScale') || 1.6; } catch (_) { return 1.6; } };
  const blockW = (c) => (isReelClip(c) ? Math.max(48, Math.min(170, 20 * scale())) : Math.max(10, Math.min(170, (c.end - c.start) * scale())));
  const curPl = () => get('playlists', L.cur);
  const keys = KFRListKeys.create({ box: el, search: '#plQ', items: '#plIdxBody [data-openpl]', id: (n) => n.dataset.openpl, open: (id) => openPl(id), apply: (v) => { clearTimeout(L.qt); L.q = v; renderIndex(); } });

  function build() {
    el.innerHTML = `
      <div class="plidx" id="plIndex"></div>
      <div class="pl hidden" id="plEdit">
        <div class="pl-main" id="plMain"></div>
      </div>`;
    L.built = true;
    el.addEventListener('click', onClick);
    el.addEventListener('dblclick', onDbl);
    el.addEventListener('contextmenu', onCtx);
    el.addEventListener('change', (e) => {
      if (e.target.id === 'plName') {
        const v = e.target.value.trim();
        if (v) put('playlists', { id: L.cur, name: v, updatedAt: Date.now() });
        else if (curPl()) e.target.value = curPl().name;
      }
      if (e.target.id === 'plOwner') { L.owner = e.target.value; render(); }
      if (e.target.id === 'plSort') { try { localStorage.setItem('kfr.plSort', e.target.value); } catch (_) {} render(); }
      if (e.target.id === 'plLoop' && L.player) L.player.loop = e.target.checked;
      if (e.target.id === 'plCap') saveCaption(true);
    });
    el.addEventListener('input', (e) => {
      if (e.target.id === 'plQ') { L.q = e.target.value; clearTimeout(L.qt); L.qt = setTimeout(renderIndex, 150); }
      if (e.target.id === 'plScale') { try { localStorage.setItem('kfr.plBlockScale', e.target.value); } catch (_) {} renderRows(); }
      if (e.target.id === 'plCap') {
        showTelop(e.target.value);
        L.capCid = e.target.dataset.cid || '';
        L.capState = 'dirty';
        renderCapState();
        clearTimeout(L.capTimer);
        L.capTimer = setTimeout(() => saveCaption(false), 800);
      }
    });
    // ドラッグ: ブロックは別の位置・別の行へ移す。#番号は行の並べ替え
    el.addEventListener('dragstart', (e) => {
      const b = e.target.closest('.blk'); const n = e.target.closest('.prow .c-num');
      if (b) { L.drag = { type: 'clip', rowId: b.closest('.prow').dataset.row, cid: b.dataset.cid }; b.classList.add('dragging'); }
      else if (n) { const row = n.closest('.prow'); L.drag = { type: 'row', rowId: row.dataset.row }; row.classList.add('dragging'); }
      else return;
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', 'kfr'); } catch (_) {}
    });
    el.addEventListener('dragend', () => { L.drag = null; clearDrop(); $$('.dragging', el).forEach((x) => x.classList.remove('dragging')); });
    el.addEventListener('dragover', (e) => {
      if (!L.drag) return;
      const t = dropTarget(e); clearDrop();
      if (!t) return;
      e.preventDefault();
      t.el.classList.add(t.cls);
    });
    el.addEventListener('drop', (e) => {
      if (!L.drag) return;
      const t = dropTarget(e); clearDrop();
      if (!t) return;
      e.preventDefault();
      const pl = curPl(); if (!pl) return;
      const rows = plRows(pl);
      if (L.drag.type === 'row') {
        const from = rows.findIndex((r) => r.id === L.drag.rowId);
        const [m] = rows.splice(from, 1);
        let to = rows.findIndex((r) => r.id === t.rowId); if (t.after) to++;
        rows.splice(to, 0, m);
      } else {
        const src = rows.find((r) => r.id === L.drag.rowId); const dst = rows.find((r) => r.id === t.rowId);
        if (!src || !dst) return;
        src.items = src.items.filter((x) => x !== L.drag.cid);
        let to = t.cid ? dst.items.indexOf(t.cid) : dst.items.length;
        if (t.cid && t.after) to++;
        dst.items.splice(Math.max(0, to), 0, L.drag.cid);
        if (L.now && L.now.cid === L.drag.cid) L.now.rowId = dst.id;
      }
      L.drag = null;
      savePlRows(pl.id, rows);
    });
  }
  function dropTarget(e) {
    const row = e.target.closest('.prow'); if (!row) return null;
    if (L.drag.type === 'row') {
      const r = row.getBoundingClientRect(); const after = e.clientY > r.top + r.height / 2;
      return { el: row, cls: after ? 'dropAfter' : 'dropBefore', rowId: row.dataset.row, after };
    }
    const b = e.target.closest('.blk');
    if (b) { const r = b.getBoundingClientRect(); const after = e.clientX > r.left + r.width / 2; return { el: b, cls: after ? 'dropR' : 'dropL', rowId: row.dataset.row, cid: b.dataset.cid, after }; }
    return { el: row.querySelector('.clipsEnd') || row, cls: 'dropHere', rowId: row.dataset.row };
  }
  function clearDrop() { $$('.dropL,.dropR,.dropHere,.dropBefore,.dropAfter', el).forEach((x) => x.classList.remove('dropL', 'dropR', 'dropHere', 'dropBefore', 'dropAfter')); }

  /** 1. プレイリスト一覧（カード / リスト） */
  function plStats(p, clips) { // clips: クリップの番号 → クリップ（一覧では何度も探すので、先に作っておく）
    const rows = plRows(p);
    const ids = rows.flatMap((r) => r.items);
    const cs = ids.map((id) => clips.get(id)).filter(Boolean);
    const firstVid = cs.find((c) => !isReelClip(c));
    return { rows, n: cs.length, hidden: ids.length - cs.length, dur: cs.reduce((t, c) => t + (isReelClip(c) ? 0 : (c.end - c.start)), 0), first: firstVid ? firstVid.id : '' };
  }
  const PL_SORTS = KFRGameSearch.PL_SORTS;
  /** 並べ替えはこの端末に覚える */
  function sortKey() { try { const k = localStorage.getItem('kfr.plSort'); return PL_SORTS.some(([v]) => v === k) ? k : 'updated'; } catch (_) { return 'updated'; } }
  const fmtDay = (ms) => ms ? new Date(ms).toLocaleDateString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric' }) : '';
  function renderIndex() {
    const box = $('#plIndex');
    if (!$('#plIdxBody')) { // 検索の欄は作り直さない（書いている途中の日本語の変換が切れないように）
      box.innerHTML = `
        <div class="pagebar">
          <h2>プレイリスト</h2>
          <span id="plSitePending"></span>
          <div class="hspacer"></div>
          <input type="search" class="inp" id="plQ" placeholder="名前・行の名前・作った人で検索" aria-label="プレイリストを検索" autocomplete="off">
          <span id="plIdxTools"></span>
          <button class="btn" id="plNew">＋ 新しいプレイリスト</button>
        </div>
        <div class="recent" id="plRecent" role="group" aria-label="最近開いたプレイリスト"></div>
        <div id="plIdxBody"></div>`;
      $('#plQ').value = L.q;
    }
    const all = S.db.playlists;
    const owners = [...new Set(all.map((p) => p.createdBy || ''))];
    if (L.owner && L.owner !== '__private' && !owners.includes(L.owner)) L.owner = '';
    const ownerSel = `<select class="sel sm" id="plOwner" title="絞り込み"><option value="">すべてのプレイリスト（${all.length}）</option><option value="__private"${L.owner === '__private' ? ' selected' : ''}>🔒 自分だけのもの</option>` +
      owners.sort((a, b) => (a === S.me ? -1 : b === S.me ? 1 : 0)).map((o) => `<option value="${esc(o)}"${o === L.owner ? ' selected' : ''}>作成者: ${esc(o === S.me ? '自分' : userName(o) || '不明')}（${all.filter((p) => (p.createdBy || '') === o).length}）</option>`).join('') + '</select>';
    const sk = sortKey();
    const sortSel = `<select class="sel sm" id="plSort" aria-label="並べ替え" title="並べ替え">${PL_SORTS.map(([v, n]) => `<option value="${v}"${v === sk ? ' selected' : ''}>${n}</option>`).join('')}</select>`;
    $('#plQ').hidden = !all.length;
    $('#plNew').hidden = !all.length;
    recentRow($('#plRecent'), L.q.trim() || L.owner ? [] : KFRRecent.pick(recentAll().playlists, (id) => all.some((p) => p.id === id)).map((id) => ({ v: id, label: get('playlists', id).name, title: `「${get('playlists', id).name}」を開く` })));
    $('#plSitePending').innerHTML = sitePendingHtml();
    $('#plIdxTools').innerHTML = all.length ? ownerSel + (all.length > 1 ? sortSel : '') + viewToggle('playlist') : '';

    const clips = new Map(S.db.clips.map((c) => [c.id, c]));
    const stats = new Map(all.map((p) => [p.id, plStats(p, clips)]));
    const find = KFRGameSearch.finder(L.q);
    const hit = (p) => !find || find([p.name, ...stats.get(p.id).rows.map((r) => r.name), userName(p.createdBy), p.createdBy === S.me ? S.myName : '']);
    const pls = KFRGameSearch.sortPlaylists(all.filter((p) => (!L.owner || (L.owner === '__private' ? isPrivate(p) : (p.createdBy || '') === L.owner)) && hit(p)), sk,
      Object.fromEntries([...stats].map(([id, st]) => [id, st.n])));
    const who = (p) => esc(p.createdBy === S.me ? '自分' : userName(p.createdBy) || '');
    const strip = (rows) => `<div class="plstrip">${rows.slice(0, 8).map((r) => `<i style="${r.color ? `background:${esc(r.color)}` : ''}" title="${esc(r.name || '')}"></i>`).join('')}</div>`;
    const ownerLabel = !L.owner ? '' : L.owner === '__private' ? '🔒 自分だけのもの' : `作成者: ${L.owner === S.me ? '自分' : userName(L.owner) || '不明'}`;
    const fsum = plFilterSummary(all.length, pls.length, L.q, ownerLabel);
    const fbar = fsum.active && pls.length ? `<div class="plidx-filter"><span>${esc(fsum.text)}</span><button class="btn sm sec" id="plClearBar">絞り込みを解除</button></div>` : '';
    let body;
    if (!S.db.playlists.length) {
      body = '<div class="empty big"><h3>プレイリストがありません</h3><p>ミーティングで見せたいクリップを行に分けて並べ、通しで再生したり1本の動画に書き出したりできます。<br>「＋ 新しいプレイリスト」か、クリップタブの「プレイリストへ」で作れます。</p><button class="btn" id="plNew2">＋ 新しいプレイリスト</button></div>';
    } else if (!pls.length) {
      body = '<div class="empty"><h3>この条件のプレイリストはありません</h3><p>検索の言葉か、作成者の絞り込みを変えてください。</p><button class="btn sm sec" id="plClear">検索と絞り込みを消す</button></div>';
    } else if (viewMode('playlist') === 'list') {
      body = `${fbar}<div class="pltable">
        <div class="pltr head"><span></span><span>プレイリスト</span><span>行</span><span>クリップ</span><span>長さ</span><span>作った人</span><span>更新</span><span></span></div>
        ${pls.map((p) => { const st = stats.get(p.id); return `<div class="pltr" data-openpl="${p.id}">
          <div class="plthumb sm">${st.first ? `<img data-clipthumb="${st.first}" alt="">` : ''}</div>
          <div class="gt"><b title="${esc(p.name)}">${esc(p.name)} ${pubBadge('playlist', p)}</b>${strip(st.rows)}</div>
          <span>${st.rows.length}行</span><span${st.hidden ? ` title="他に表示できないクリップ ${st.hidden}本"` : ''}>${st.n}本${st.hidden ? ` (+🔒${st.hidden})` : ''}</span><span>${fmtTime(st.dur)}</span>
          <span class="small">${who(p)}</span><span class="small muted">${fmtDay(p.updatedAt)}</span>
          <div class="gacts"><button class="btn sm sec row-go">開く</button></div>
        </div>`; }).join('')}
      </div>`;
    } else {
      body = `${fbar}<div class="plgrid">${pls.map((p) => { const st = stats.get(p.id); return `<div class="plcard" data-openpl="${p.id}">
        <div class="plthumb">${st.first ? `<img data-clipthumb="${st.first}" alt="">` : '<span class="muted small">クリップなし</span>'}${st.n ? `<span class="dur">${fmtTime(st.dur)}</span>` : ''}</div>
        <div class="plcbody">
          <div class="gtitle" title="${esc(p.name)}">${esc(p.name)} ${pubBadge('playlist', p)}</div>
          ${strip(st.rows)}
          <div class="muted small">${st.rows.length}行・${st.n}本${st.hidden ? `（🔒 表示できない${st.hidden}本）` : ''} ・ ${who(p)} ・ ${fmtDay(p.updatedAt)}</div>
        </div>
      </div>`; }).join('')}</div>`;
    }
    $('#plIdxBody').innerHTML = body;
    keys.mark();
    observeThumbs(box);
  }

  const ICON = {
    first: '<svg viewBox="0 0 24 24"><path d="M6 5v14M19 5L9 12l10 7z"/></svg>',
    back: '<svg viewBox="0 0 24 24"><path d="M11 6L3 12l8 6zM21 6l-8 6 8 6z"/></svg>',
    play: '<svg viewBox="0 0 24 24"><path d="M8 5l11 7-11 7z"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>',
    fwd: '<svg viewBox="0 0 24 24"><path d="M13 6l8 6-8 6zM3 6l8 6-8 6z"/></svg>',
    last: '<svg viewBox="0 0 24 24"><path d="M18 5v14M5 5l10 7-10 7z"/></svg>',
  };

  function renderMain() {
    const pl = curPl();
    const main = $('#plMain');
    if (!pl) { L.stage = 'list'; return; }
    if (!$('#plVideo')) {
      main.innerHTML = `
        <div class="plhead">
          <button class="btn sm sec" data-a="back" title="プレイリストの一覧に戻る">← 一覧</button>
          <input class="inp title" id="plName" aria-label="プレイリストの名前">
          <button class="btn sm sec" data-a="plmenu" id="plMenu" aria-haspopup="menu">編集 ▾</button>
          <span id="plSite"></span>
          <span class="muted small" id="plStat"></span>
        </div>
        <div class="plbody cs">
          <div class="plplayer">
            <div class="plclip" id="plClip"></div>
            <div class="vwrap"><video id="plVideo" preload="auto"></video><div class="vmsg hidden" id="plMsg"></div><div class="pltelop" id="plTelop"></div></div>
            <div class="pl-reel hidden" id="plReel"><div class="pl-reel-bar"><span class="muted small" id="plReelKind">Instagram</span><button class="btn xs sec" data-a="openreel">Instagram で開く ↗</button></div><iframe allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen loading="lazy" title="Instagram"></iframe></div>
            <div class="plseek" id="plSeek"><div class="fill"></div><div class="head"></div></div>
            <div class="pltrans">
              <button class="tp" data-a="prev" title="前のクリップ（⇧Tab）" aria-label="前のクリップ">${ICON.first}</button>
              <button class="tp" data-a="b5" title="5秒戻る" aria-label="5秒戻る">${ICON.back}</button>
              <button class="tp play" data-a="toggle" id="plPlay" title="再生・停止（Space）" aria-label="再生・停止">${ICON.play}</button>
              <button class="tp" data-a="f5" title="5秒進む" aria-label="5秒進む">${ICON.fwd}</button>
              <button class="tp" data-a="next" title="次のクリップ（Tab）" aria-label="次のクリップ">${ICON.last}</button>
              <div class="times">
                <div><label>映像の時間</label><span id="plRel" class="mono">00:00 / 00:00</span></div>
                <div><label>試合映像の時間</label><span id="plAbs" class="mono">00:00</span></div>
              </div>
              <div class="hspacer"></div>
              <label class="ck sm" title="クリップの最後まで来たら次へ進む"><input type="checkbox" id="plAuto" checked> 連続</label>
              <label class="ck sm" title="同じクリップを繰り返す"><input type="checkbox" id="plLoop"> ループ</label>
              <button class="btn sm sec" data-a="marks" id="plMarks" title="再生中のクリップに、止める印・コメント・描画を付ける">⏸ 止める印・描画</button>
            </div>
            <div class="hsplit" id="plHSplit" title="ドラッグで映像の大きさを変える（ダブルクリックで元に戻す）"></div>
            <div class="plnotes">
              <div class="ph">キャプション <small class="muted" id="plNoteWhere"></small><span class="plcap-st" id="plCapSt" aria-live="polite"></span></div>
              <textarea class="inp plcap" id="plCap" rows="3" placeholder="クリップを再生すると書けます" disabled></textarea>
            </div>
          </div>
          <div class="vsplit" id="plVSplit" title="ドラッグで幅を変える（ダブルクリックで元に戻す）"></div>
          <div class="plrows">
            <div class="plpick" id="plPick">
              <span id="plPickName"></span>
              <button class="btn sm sec" data-a="cprev" title="選んだクリップを、行の中で1つ前へ動かす">← 前へ</button>
              <button class="btn sm sec" data-a="cnext" title="選んだクリップを、行の中で1つ後ろへ動かす">後ろへ →</button>
              <button class="btn sm sec" data-a="crow" title="選んだクリップを、別の行の最後へ移す">別の行へ ▾</button>
              <button class="btn sm sec" data-a="crm" title="選んだクリップをプレイリストから外す（クリップは消えません）">外す</button>
            </div>
            <div class="prow head">
              <div class="c-num" title="番号をドラッグして行を並べ替え">#</div>
              <div class="c-name"><span>行の名前</span></div>
              <div class="c-aa"><button class="aa" data-a="aaAll" id="plAaAll" aria-pressed="false" title="すべての行の「#番号 行名」の表示を切り替え">Aa</button></div>
              <div class="c-clips"><span class="plscale-lbl">幅</span><input type="range" id="plScale" min="0.5" max="6" step="0.1" title="ブロックの幅" aria-label="ブロックの幅"></div>
              <div class="c-count">件数</div><div class="c-x"></div>
            </div>
            <div class="plrowlist" id="plRows"></div>
          </div>
        </div>`;
      L.player = new Player($('#plVideo'), { onError: (g) => { const m = $('#plMsg'); m.innerHTML = playErrorHtml(g); m.classList.remove('hidden'); } });
      const v = $('#plVideo');
      KFRMarks.attachMarks(L.player, v.parentElement, () => (L.now ? KFRMarks.marksIn(get('clips', L.now.cid)) : []));
      v.addEventListener('loadeddata', () => $('#plMsg').classList.add('hidden'));
      v.addEventListener('loadedmetadata', placeTelop);
      new ResizeObserver(placeTelop).observe(v.parentElement);
      v.addEventListener('timeupdate', updTime);
      v.addEventListener('play', updPlay); v.addEventListener('pause', updPlay);
      attachScrub(v.parentElement, { getPlayer: () => L.player, clampToRange: true });
      $('#plSeek').addEventListener('pointerdown', seekBar);
      $('#plScale').value = scale();
      attachSplitter($('#plVSplit'), $('.plbody.cs .plplayer'), { key: 'kfr.split.plLeft', min: 320, max: () => main.clientWidth - 360 });
      attachSplitter($('#plHSplit'), $('.plbody.cs .vwrap'), { key: 'kfr.split.plVideo', axis: 'y', min: 160, max: () => innerHeight - 260, onResize: (v) => { $('.plbody.cs .vwrap').style.aspectRatio = v ? 'auto' : ''; } });
    }
    const nm = $('#plName'); if (document.activeElement !== nm) nm.value = pl.name;
    const pendingHtml = sitePendingHtml();
    $('#plSite').innerHTML = isPrivate(pl) ? pubBadge('playlist', pl) : (pendingHtml || pubBadge('playlist', pl));
    renderRows();
  }

  function renderRows() {
    const pl = curPl(); const box = $('#plRows'); if (!pl || !box) return;
    const rows = plRows(pl);
    for (const x of [L.now, L.sel]) { const r = x && rows.find((y) => y.items.includes(x.cid)); if (r) x.rowId = r.id; } // 別の行へ移した（元に戻した）ときも、再生の順が続くように
    const shown = rows.reduce((n, r) => n + r.items.filter((id) => get('clips', id)).length, 0);
    const dur = rows.reduce((s, r) => s + r.items.reduce((a, id) => { const c = get('clips', id); return a + (c ? c.end - c.start : 0); }, 0), 0);
    const hidden = (pl.items || []).length - shown; // 「自分だけ」のクリップ（他の人のもの）や削除されたクリップ
    $('#plStat').textContent = `${rows.length}行・${shown}本 ・ ${fmtTime(dur)}${hidden ? ` ・ 🔒 表示できないクリップ ${hidden}本` : ''}`;
    $('#plStat').title = hidden ? '作った人の「自分だけ」のクリップか、削除されたクリップです' : '';
    box.innerHTML = rows.map((r, i) => {
      const bg = r.color || '';
      const blocks = r.items.map((id) => {
        const c = get('clips', id); if (!c) return '';
        const rl = clipReel(c);
        const col = code(c.codeId) || c.side ? clipColor(c) : rl ? IG_COLOR : (bg && bg !== '#000000' ? bg : '#C9CED8');
        const cls = ['blk', rl ? 'blk-ig' : '', L.sel && L.sel.cid === id ? 'sel' : '', L.now && L.now.cid === id ? 'cur' : ''].filter(Boolean).join(' ');
        const tip = `${clipTitle(c)}  ${rl ? reelLabel(rl) : fmtDur(c.end - c.start)}${c.note ? '\nキャプション: ' + c.note.slice(0, 80) : ''}`;
        if (window.KFR_PHONE) return `<div class="${cls}" data-cid="${c.id}"><i class="dot" style="background:${esc(col)}"></i><span><b>${esc(clipTitle(c))}</b>${c.note ? `<small>${esc(c.note)}</small>` : ''}</span><em class="${rl ? 'small muted' : 'mono'}">${rl ? (rl.kind === 'p' ? '投稿' : 'リール') : fmtDur(c.end - c.start)}</em></div>`; // スマホ: 色の帯ではなく、題名の一覧
        return `<div class="${cls}" draggable="true" data-cid="${c.id}" title="${esc(tip)}" style="width:${blockW(c)}px;background:${esc(col)}">${c.note ? '<i class="nt"></i>' : ''}<span class="bn">${esc(clipTitle(c))}</span></div>`;
      }).join('');
      const n = r.items.filter((id) => get('clips', id)).length;
      const isCurRow = !!(L.now && L.now.rowId === r.id);
      const emptyHint = !n && shown && !window.KFR_PHONE ? '<span class="plrow-empty">ここへドラッグ、または「別の行へ ▾」で移動</span>' : '';
      return `<div class="prow${isCurRow ? ' cur-row' : ''}" data-row="${esc(r.id)}">
        <div class="c-num" draggable="true" title="ドラッグか、右クリックのメニューで並べ替え">#${i + 1}</div>
        <div class="c-name" style="${bg ? `background:${esc(bg)};color:${textOn(bg)}` : ''}" title="ダブルクリックで名前を変更・右クリックで色・並べ替え"><span>${esc(r.name || '（無題）')}</span></div>
        <div class="c-aa"><button class="aa${r.showTitle ? ' on' : ''}" data-a="aa" aria-pressed="${r.showTitle ? 'true' : 'false'}" title="再生中に「#${i + 1} ${esc(r.name || '')}」を映像に表示">Aa</button></div>
        <div class="c-clips">${blocks}${emptyHint}<div class="clipsEnd"></div></div>
        <div class="c-count">${n}件</div>
        <div class="c-x"><button class="ghost" data-a="rowmenu" title="行の名前・色・並べ替え" aria-label="行のメニュー">⋯</button><button class="ghost" data-a="delrow" title="行を削除（クリップは消えません）" aria-label="行を削除">✕</button></div>
      </div>`;
    }).join('') + '<button class="btn sec sm addrow" data-a="addrow">＋ 行を追加</button>'
      + (!shown ? `<div class="empty sm"><p>まだクリップが入っていません。「クリップ」タブでクリップを選び、${isCoach() ? '「追加する ▾」→「プレイリストへ」' : '「プレイリストへ」'}を押すとここに追加できます。</p><button class="btn sm sec" data-goto="clips">クリップタブを開く</button></div>` : '');
    const aaAll = $('#plAaAll');
    const allOn = rows.length > 0 && rows.every((r) => r.showTitle);
    aaAll.classList.toggle('on', allOn);
    aaAll.setAttribute('aria-pressed', String(allOn));
    showInfo();
  }

  // ---- 再生
  /** 再生する順（全部の行を上から） */
  function queue() {
    const out = [];
    plRows(curPl()).forEach((r, i) => { for (const id of r.items) if (get('clips', id)) out.push({ rowId: r.id, cid: id, num: i + 1, row: r }); });
    return out;
  }
  function findNow() { const q = queue(); return { q, i: L.now ? q.findIndex((x) => x.cid === L.now.cid && x.rowId === L.now.rowId) : -1 }; }

  function clearPlReel() {
    const rb = $('#plReel'), ifr = rb && rb.querySelector('iframe');
    if (rb) rb.classList.add('hidden');
    if (ifr && L.reelSrc) { ifr.removeAttribute('src'); L.reelSrc = ''; }
    const vw = $('.plplayer .vwrap'), sk = $('#plSeek');
    if (vw) vw.classList.remove('hidden');
    if (sk) sk.classList.remove('hidden');
  }
  async function playItem(rowId, cid, auto = true) {
    const c = get('clips', cid); if (!c || !L.player) return;
    saveCaption(false);
    L.capState = ''; L.capCid = '';
    L.now = { rowId, cid }; L.playing = true; L.sel = null;
    $$('#plRows .blk').forEach((b) => b.classList.toggle('cur', b.dataset.cid === cid));
    $$('#plRows .prow[data-row]').forEach((row) => row.classList.toggle('cur-row', row.dataset.row === rowId));
    showInfo();
    const blk = $(`#plRows .blk[data-cid="${cid}"]`); if (blk) blk.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const rl = clipReel(c);
    if (rl) {
      L.player.unload();
      const vw = $('.plplayer .vwrap'), sk = $('#plSeek'), rb = $('#plReel'), ifr = rb && rb.querySelector('iframe'), rk = $('#plReelKind');
      if (vw) vw.classList.add('hidden');
      if (sk) sk.classList.add('hidden');
      if (rb) rb.classList.remove('hidden');
      if (rk) rk.textContent = reelLabel(rl);
      if (ifr && L.reelSrc !== rl.embed) { ifr.src = L.reelSrc = rl.embed; }
      return;
    }
    clearPlReel();
    const ok = await L.player.playRange(c.gameId, c.start, c.end, { loop: $('#plLoop').checked, autoplay: auto, onEnd: () => { if (L.playing && $('#plAuto').checked) step(1); } });
    if (ok && !auto) L.player.offerPlay();
  }
  function step(d) {
    const q = queue();
    const i = L.now ? q.findIndex((x) => x.cid === L.now.cid && x.rowId === L.now.rowId) : -1;
    const j = i + d;
    if (j < 0 || j >= q.length) { L.playing = false; if (d > 0) { L.player.pause(); toast('最後のクリップまで再生しました'); } return; }
    playItem(q[j].rowId, q[j].cid);
  }
  function playAll() { const q = queue(); if (!q.length) return toast('再生できるクリップがありません'); playItem(q[0].rowId, q[0].cid); }
  function toggle() { if (!L.now) return playAll(); L.player.toggle(); }

  function renderCapState() {
    const st = $('#plCapSt'); if (!st) return;
    const cid = L.now && get('clips', L.now.cid) ? L.now.cid : '';
    const active = cid && L.capCid === cid ? L.capState : '';
    st.textContent = active === 'dirty' ? '保存待ち…' : active === 'saved' ? '✓ 保存済み' : '';
    st.classList.toggle('ok', active === 'saved');
  }

  function showInfo() {
    const pl = curPl(); const box = $('#plTelop'); if (!pl || !box) return;
    const rows = plRows(pl);
    const prog = plProgress(rows, L.now, (id) => !!get('clips', id));
    const c = L.now && get('clips', L.now.cid);
    const rl = clipReel(c);
    showTelop();
    const gt = c ? (rl ? reelLabel(rl) : (game(c.gameId) || {}).title || '') : '';
    const ct = c ? clipTitle(c) : '';
    const rowDot = prog.rowColor ? `<i style="background:${esc(prog.rowColor)}"></i>` : '';
    $('#plClip').innerHTML = c
      ? `<span class="plclip-pos mono" title="このプレイリストの再生位置">${prog.index} / ${prog.total}</span>`
        + `<span class="plclip-row" title="行 #${prog.rowNum} ${esc(prog.rowName)}（${prog.rowPos} / ${prog.rowCount}件目）">${rowDot}${esc(`#${prog.rowNum} ${prog.rowName}`)}</span>`
        + `<b title="${esc(ct)}">${esc(ct)}</b>`
        + (gt && gt !== ct ? `<span class="muted" title="${esc(gt)}">${esc(gt)}</span>` : '')
      : `<span class="muted">${prog.total ? `全${prog.total}本 ・ クリップを押すと再生します` : 'クリップを入れると再生できます'}</span>`;
    const tr = plTransportState(prog);
    if (rl) { tr.b5 = true; tr.toggle = true; tr.f5 = true; }
    for (const [a, v] of Object.entries(tr)) {
      const btn = $(`.pltrans [data-a="${a}"]`);
      if (btn) btn.disabled = v;
    }
    const cap = $('#plCap');
    if (document.activeElement !== cap || cap.dataset.cid !== (c ? c.id : '')) { cap.value = c ? c.note || '' : ''; cap.dataset.cid = c ? c.id : ''; }
    cap.disabled = !c;
    cap.placeholder = c ? 'キャプションを書く（映像の左下にテロップで出ます）' : 'クリップを再生すると書けます';
    $('#plNoteWhere').textContent = c ? ct : '';
    renderCapState();
    updTime(); updPlay(); showPick();
  }
  /** ボタンで動かすクリップ: 右クリック（長押し）で選んだもの。なければ再生中のもの */
  function pick() {
    const p = L.sel || L.now; const c = p && get('clips', p.cid); if (!c) return null;
    const rows = plRows(curPl()); const rowIdx = rows.findIndex((r) => r.id === p.rowId);
    const row = rows[rowIdx];
    if (!row || !row.items.includes(p.cid)) return null;
    const items = row.items.filter((id) => get('clips', id));
    return { rowId: p.rowId, cid: p.cid, c, rows, row, rowNum: rowIdx + 1, i: items.indexOf(p.cid), n: items.length };
  }
  /** 選んだクリップの名前とボタン（ボタンは作り直さない。キャプションを書いた直後に押しても効くように） */
  function showPick() {
    const box = $('#plPick'); if (!box) return;
    const p = pick();
    const title = p ? clipTitle(p.c) : '';
    const where = p ? `#${p.rowNum} ${p.row.name || '（無題）'}・${p.i + 1} / ${p.n}` : '';
    $('#plPickName').innerHTML = p
      ? `<b title="${esc(title)}">${esc(title)}</b><span class="plpick-pos" title="このクリップの行と順番">${esc(where)}</span>`
      : '<span class="muted">クリップを押して選ぶと、ここで動かせます</span>';
    const off = { cprev: !p || p.i <= 0, cnext: !p || p.i >= p.n - 1, crow: !p || p.rows.length < 2, crm: !p };
    for (const [a, v] of Object.entries(off)) box.querySelector(`[data-a="${a}"]`).disabled = v;
    const mk = $('#plMarks'); mk.classList.toggle('hidden', !isCoach()); mk.disabled = !(L.now && get('clips', L.now.cid) && !isReelClip(get('clips', L.now.cid)));
  }
  /** 映像の左下のテロップ: Aa の行は「#番号 行名」（大きい文字）、キャプションがあれば小さい文字で */
  function showTelop(capText) {
    const box = $('#plTelop'); if (!box) return;
    const rows = plRows(curPl());
    const i = L.now ? rows.findIndex((r) => r.id === L.now.rowId) : -1;
    const r = rows[i]; const c = L.now && get('clips', L.now.cid);
    if (!c) { box.innerHTML = ''; return; }
    const cap = String(capText != null ? capText : c.note || '').trim();
    box.innerHTML = `${r && r.showTitle ? `<b>#${i + 1} ${esc(r.name || '')}</b>` : ''}${cap ? `<small>${esc(cap)}</small>` : ''}`;
  }
  /** テロップを映像の絵の左下に合わせる（映像の欄を縦に広げて上下に黒い帯ができても、絵の上に出す） */
  function placeTelop() {
    const v = $('#plVideo'); const box = $('#plTelop'); if (!v || !box) return;
    const W = v.clientWidth, H = v.clientHeight, vw = v.videoWidth, vh = v.videoHeight;
    if (!W || !H || !vw || !vh) { box.style.left = ''; box.style.bottom = ''; return; }
    const sc = Math.min(W / vw, H / vh); const dw = vw * sc, dh = vh * sc;
    const offX = (W - dw) / 2 + v.offsetLeft, offY = (H - dh) / 2 + (v.parentElement.clientHeight - v.offsetTop - H);
    box.style.left = Math.round(offX + dw * 0.022) + 'px';
    box.style.bottom = Math.round(offY + dh * 0.06) + 'px';
    box.style.maxWidth = Math.round(dw * 0.85) + 'px';
  }
  /** キャプション（クリップの note）を保存する */
  function saveCaption(now) {
    clearTimeout(L.capTimer);
    const cap = $('#plCap'); if (!cap || !cap.dataset.cid) return;
    const c = get('clips', cap.dataset.cid); if (!c) return;
    const v = cap.value.replace(/\s+$/, '');
    if ((c.note || '') === v) {
      if (L.capCid === c.id && L.capState === 'dirty') { L.capState = 'saved'; renderCapState(); }
      return;
    }
    L.capCid = c.id;
    L.capState = 'saved';
    put('clips', { id: c.id, note: v, updatedAt: Date.now() });
    renderCapState();
    if (now) toast('キャプションを保存しました', '', 1500);
  }

  function updTime() {
    const c = L.now && get('clips', L.now.cid); if (!c || !L.player || !$('#plRel')) return;
    if (isReelClip(c)) {
      $('#plRel').textContent = 'Instagram';
      $('#plAbs').textContent = '—';
      $('#plSeek .fill').style.width = '0%'; $('#plSeek .head').style.left = '0%';
      return;
    }
    const t = L.player.time; const len = Math.max(0.01, c.end - c.start); const rel = clamp(t - c.start, 0, len);
    $('#plRel').textContent = `${fmtTime(rel)} / ${fmtTime(len)}`;
    $('#plAbs').textContent = fmtTime(t);
    const p = (rel / len) * 100;
    $('#plSeek .fill').style.width = p + '%'; $('#plSeek .head').style.left = p + '%';
  }
  function updPlay() {
    const b = $('#plPlay'); if (!b || !L.player) return;
    const paused = L.player.paused;
    b.innerHTML = paused ? ICON.play : ICON.pause;
    b.setAttribute('aria-label', paused ? '再生' : '一時停止');
  }
  function seekBar(e) {
    const c = L.now && get('clips', L.now.cid); if (!c) return;
    const bar = e.currentTarget; const go = (x) => { const r = bar.getBoundingClientRect(); L.player.seek(c.start + clamp((x - r.left) / r.width, 0, 1) * (c.end - c.start)); };
    go(e.clientX);
    const mv = (ev) => go(ev.clientX); const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  }

  function render() {
    if (!L.built) build();
    if (L.stage === 'edit' && !curPl()) L.stage = 'list';
    if (L.stage === 'edit') renderMain();
    const edit = L.stage === 'edit';
    $('#plIndex').classList.toggle('hidden', edit);
    $('#plEdit').classList.toggle('hidden', !edit);
    if (!edit) renderIndex();
    else if (L.autoStart) { // 中を開いたら、先頭のクリップを再生する
      L.autoStart = false;
      const first = queue()[0];
      if (first) playItem(first.rowId, first.cid, Player.autoplayOk());
    }
  }
  /** プレイリストの中を開く（2. 編集） */
  function openPl(id) {
    if (L.cur !== id) { L.cur = id; L.now = null; L.sel = null; L.playing = false; L.capState = ''; L.capCid = ''; if (L.player) L.player.pause(); }
    recentPush('playlists', id);
    L.autoStart = !L.now; // 前に開いて再生したものに戻ったときは、止めたまま
    L.stage = 'edit'; keys.select(id, false); render();
  }
  /** 一覧に戻る */
  function backToList() {
    saveCaption(false);
    clearPlReel();
    L.playing = false; if (L.player) L.player.pause();
    L.stage = 'list'; render(); keys.select(keys.current());
  }

  // ---- 行の操作
  function editRows(fn) { const pl = curPl(); if (!pl) return; const rows = plRows(pl); if (fn(rows) === false) return; savePlRows(pl.id, rows); }
  function renameRow(rowEl) {
    const span = rowEl.querySelector('.c-name'); const rowId = rowEl.dataset.row;
    const r = plRows(curPl()).find((x) => x.id === rowId); if (!r) return;
    span.innerHTML = `<input class="inp" value="${esc(r.name)}" maxlength="60">`;
    const inp = span.querySelector('input'); inp.focus(); inp.select();
    let done = false;
    const fin = (ok) => { if (done) return; done = true; const v = inp.value.trim(); if (ok && v && v !== r.name) editRows((rows) => { rows.find((x) => x.id === rowId).name = v; }); else renderRows(); };
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.isComposing || e.keyCode === 229) return; if (e.key === 'Enter') fin(true); if (e.key === 'Escape') fin(false); });
    inp.addEventListener('blur', () => fin(true));
  }
  const showBlk = (cid) => { const b = $(`#plRows .blk[data-cid="${cid}"]`); if (b) b.scrollIntoView({ block: 'nearest', inline: 'nearest' }); };
  /** クリップを行の中で前・後ろへ */
  function moveClip(rowId, cid, d) {
    editRows((rows) => plMoveClip(rows, rowId, cid, d, (id) => !!get('clips', id)));
    showBlk(cid);
  }
  /** クリップを別の行の最後へ */
  function clipToRow(rowId, cid, toId) {
    editRows((rows) => plClipToRow(rows, rowId, cid, toId));
    showBlk(cid);
  }
  /** 別の行へ移すメニューの中身 */
  const rowChoices = (rowId) => { const rows = plRows(curPl()); return rows.map((r, i) => ({ label: `#${i + 1} ${r.name}`, value: 'mv:' + r.id, color: r.color || undefined, id: r.id })).filter((x) => x.id !== rowId); };
  const rowElOf = (rowId) => $$('#plRows .prow[data-row]').find((x) => x.dataset.row === rowId);
  /** 行の色を選ぶ */
  async function pickRowColor(rowId, anchor, more = []) {
    const cur = (plRows(curPl()).find((x) => x.id === rowId) || {}).color || '';
    const v = await popMenu(anchor, [{ head: '行の色' }, ...ROW_COLORS.map(([c, l]) => ({ label: l, value: 'c:' + c, color: c || undefined, checked: c === cur })), ...more]);
    if (v && v.startsWith('c:')) editRows((rows) => { const r = rows.find((x) => x.id === rowId); if (!r) return false; r.color = v.slice(2); });
    return v;
  }
  /** 行を上・下へ動かすメニューの項目（端なら、動ける方だけ） */
  const rowMoves = (rowId) => {
    const rows = plRows(curPl()), i = rows.findIndex((r) => r.id === rowId);
    return [...(rows.length > 1 ? [{ sep: true }] : []), ...(i > 0 ? [{ label: '↑ 上へ移動', value: 'up' }] : []), ...(i < rows.length - 1 ? [{ label: '↓ 下へ移動', value: 'down' }] : [])];
  };
  function moveRow(rowId, v) {
    editRows((rs) => plMoveRow(rs, rowId, v === 'up' ? -1 : 1));
    const r = rowElOf(rowId); if (r) r.scrollIntoView({ block: 'nearest' });
  }
  /** 行の「⋯」（行の番号の右クリックも同じ） */
  async function rowMenu(rowId, anchor) {
    const rows = plRows(curPl()); const i = rows.findIndex((r) => r.id === rowId); if (i < 0) return;
    const v = await popMenu(anchor, [{ head: `#${i + 1} ${rows[i].name || '（無題）'}` }, { label: '名前を変える', value: 'rename' }, { label: '色を変える', value: 'color' }, ...rowMoves(rowId)]);
    const rowEl = rowElOf(rowId); if (!v || !rowEl) return; // 選んでいる間に描き直していることがあるので、探し直す
    if (v === 'rename') renameRow(rowEl);
    if (v === 'color') await pickRowColor(rowId, rowEl.querySelector('.c-x'));
    if (v === 'up' || v === 'down') moveRow(rowId, v);
  }
  /** 止める印・描画を、この画面のまま開く */
  async function editMarks(cid) {
    saveCaption(false);
    if (L.player) L.player.pause();
    await openMarkEditor(cid);
    showInfo();
  }
  function removeClip(rowId, cid) {
    const pl = curPl();
    if (L.now && L.now.cid === cid) { L.playing = false; L.player.pause(); L.now = null; }
    L.sel = null;
    editRows((rows) => { const r = rows.find((x) => x.id === rowId); r.items = r.items.filter((x) => x !== cid); });
    const step = HISTORY.commit();
    const c = get('clips', cid);
    undoToast(`「${c ? clipTitle(c) : 'クリップ'}」をプレイリストから外しました`, step);
  }

  async function exportPl(pl = curPl()) {
    if (!pl) return;
    const s = S.db.settings;
    const q = queue();
    if (!q.length) return toast('書き出すクリップがありません');
    const vidQ = q.filter((x) => !isReelClip(get('clips', x.cid)));
    const igCount = q.length - vidQ.length;
    if (!vidQ.length) return toast('Instagram のクリップは動画ファイルとして書き出せません', '', 6000);
    const nTitle = new Set(vidQ.filter((x) => x.row.showTitle).map((x) => x.rowId)).size;
    const nCap = vidQ.filter((x) => (get('clips', x.cid).note || '').trim()).length;
    const direct = !window.KFR_WEB || await api.canConvert();
    const r = await modal('1本の動画に書き出し', `
      <div class="row2">
        <label class="fld"><span>解像度</span><select name="preset">${['1080p', '720p', '480p'].map((p) => `<option${p === s.exportPreset ? ' selected' : ''}>${p}</option>`).join('')}</select></label>
        <label class="fld"><span>クリップ間の黒画面</span><select name="gap">${[0, 0.5, 1, 2].map((g) => `<option value="${g}"${g === s.gapSeconds ? ' selected' : ''}>${g ? g + '秒' : 'なし'}</option>`).join('')}</select></label>
      </div>
      <label class="ck"><input type="checkbox" name="telop" ${nTitle || nCap ? 'checked' : 'disabled'} ${S.font ? '' : 'disabled'}> テロップを入れる（Aa を付けた行の「#番号 行名」${nTitle}行・キャプション ${nCap}本）</label>
      <label class="ck"><input type="checkbox" name="burn" ${s.burnTitle ? 'checked' : ''} ${S.font ? '' : 'disabled'}> 各クリップの最初の3秒にクリップのタイトルを表示（テロップを入れるクリップは除く）</label>
      <p class="muted small">${window.KFR_WEB && direct ? '元の試合映像から直接書き出します。終わるまでこの画面を開いたままにしてください。' : window.KFR_WEB ? '<b>このブラウザでは、再生しながら録画して書き出します。</b>再生と同じ時間がかかるので、終わるまでこの画面を開いたままにしてください（ほかのタブにすると止まります）。できた動画はブラウザのダウンロードに保存されます。' : '元の試合映像から直接書き出すので、画質は落ちません。'}${vidQ.length}本・${fmtTime(vidQ.reduce((t, x) => { const c = get('clips', x.cid); return t + c.end - c.start; }, 0))}</p>
      ${igCount ? `<p class="muted small">※ Instagram のクリップ ${igCount}本は動画の書き出しには含まれません。</p>` : ''}
      <p class="muted small">※ 止める印・コメント・描画は書き出した動画には含まれません。</p>`,
    [['cancel', 'キャンセル', 'sec'], ['ok', window.KFR_WEB && !KFR_WEB.canPick() ? '書き出す' : '書き出し先を選ぶ…', '']]);
    if (r.act !== 'ok') return;
    if (!vidQ.length) return toast('書き出すクリップがありません');
    const opts = { exportPreset: r.vals.preset, gapSeconds: parseFloat(r.vals.gap) || 0, burnTitle: !!r.vals.burn };
    setSetting(opts);
    const out = await api.pickSave(pl.name);
    if (!out) return;
    const jobId = startJob('プレイリスト書き出し', { retry: () => exportPl(curPl() || pl), retryLabel: 'やり直す', hint: 'プレイリストはそのままです。もう一度書き出せます' });
    try {
      const items = clipItems(vidQ.map((x) => x.cid));
      if (r.vals.telop) items.forEach((it, i) => {
        const x = vidQ[i]; const cap = (get('clips', x.cid).note || '').trim();
        const text = x.row.showTitle ? `#${x.num} ${x.row.name || ''}`.trim() : '';
        if (text || cap) it.telop = { text, sub: cap };
      });
      const res = await api.exportPlaylist({ items, name: pl.name, output: out, preset: opts.exportPreset, gapSeconds: opts.gapSeconds, burnTitle: opts.burnTitle, jobId });
      toast(`書き出しました（${fmtSize(res.size)}）`);
      api.reveal(res.output);
    } catch (e) { jobError(e, jobId); }
  }

  async function onClick(e) {
    const t = e.target;
    if (t.closest('#plNew, #plNew2')) {
      const name = await promptBox('新しいプレイリスト', '名前', `プレイリスト ${S.db.playlists.length + 1}`);
      if (name) { const [p] = put('playlists', { name, items: [], rows: [{ id: rid(), name: '1', color: '', items: [], showTitle: false }], visibility: defaultVisibility(), createdAt: Date.now(), updatedAt: Date.now() }); openPl(p.id); }
      return;
    }
    if (t.closest('#plClear, #plClearBar')) { L.q = ''; L.owner = ''; $('#plQ').value = ''; renderIndex(); return; }
    const plb = t.closest('[data-openpl]');
    if (plb) { openPl(plb.dataset.openpl); return; }
    const rc = t.closest('[data-recent]');
    if (rc) { if (get('playlists', rc.dataset.recent)) openPl(rc.dataset.recent); else renderIndex(); return; }
    if (t.closest('[data-a="back"]')) { backToList(); return; }
    const blk = t.closest('.blk');
    if (blk) { playItem(blk.closest('.prow').dataset.row, blk.dataset.cid); return; }
    const a = t.closest('[data-a]'); if (!a) return;
    const pl = curPl(); if (!pl) return;
    const rowEl = a.closest('.prow[data-row]'); const rowId = rowEl && rowEl.dataset.row;
    const act = a.dataset.a;
    if (act === 'aa') { editRows((rows) => { const r = rows.find((x) => x.id === rowId); r.showTitle = !r.showTitle; }); }
    if (act === 'aaAll') editRows((rows) => { const on = !rows.every((r) => r.showTitle); rows.forEach((r) => { r.showTitle = on; }); });
    if (act === 'addrow') {
      // 名前は聞かずに、その行の番号を名前にする（あとでダブルクリックで変えられる）
      editRows((rows) => { rows.push({ id: rid(), name: String(rows.length + 1), color: '', items: [], showTitle: false }); });
      setTimeout(() => { const l = $('#plRows'); if (l) l.scrollTop = l.scrollHeight; }, 0);
    }
    if (act === 'delrow') {
      const rows0 = plRows(pl); const r = rows0.find((x) => x.id === rowId); if (!r) return;
      if (rows0.length === 1 && !r.items.length) return toast('最後の行は消せません');
      if (L.now && L.now.rowId === rowId) { L.playing = false; L.player.pause(); L.now = null; }
      editRows((rows) => { const i = rows.findIndex((x) => x.id === rowId); if (i < 0) return false; rows.splice(i, 1); if (!rows.length) rows.push({ id: rid(), name: '1', color: '', items: [], showTitle: false }); });
      undoToast(`行「${r.name || '（無題）'}」を削除しました${r.items.length ? `。クリップ ${r.items.length}本がプレイリストから外れました` : ''}`);
    }
    if (act === 'rowmenu') await rowMenu(rowId, a);
    if (act === 'openreel' && L.now) { const rl = clipReel(get('clips', L.now.cid)); if (rl) api.openExternal(rl.url); }
    if (act === 'marks' && L.now) await editMarks(L.now.cid);
    if (act === 'cprev' || act === 'cnext' || act === 'crow' || act === 'crm') {
      const p = pick(); if (!p) return;
      if (act === 'cprev') moveClip(p.rowId, p.cid, -1);
      if (act === 'cnext') moveClip(p.rowId, p.cid, 1);
      if (act === 'crm') removeClip(p.rowId, p.cid);
      if (act === 'crow') { const v = await popMenu(a, [{ head: '別の行へ移す' }, ...rowChoices(p.rowId)]); if (v) clipToRow(p.rowId, p.cid, v.slice(3)); }
    }
    if (act === 'prev') { if (L.now) step(-1); else playAll(); }
    if (act === 'next') { if (L.now) step(1); else playAll(); }
    if (act === 'toggle') toggle();
    if (act === 'b5' && L.player) L.player.scrubBy(-5, { clampToRange: true });
    if (act === 'f5' && L.player) L.player.scrubBy(5, { clampToRange: true });
    if (act === 'plmenu') {
      const shown = plRows(pl).reduce((n, r) => n + r.items.filter((id) => get('clips', id)).length, 0);
      const mine = pl.createdBy === S.me, curVis = pl.visibility || 'all', okDel = canDelete('playlists', pl);
      const v = await popMenu($('#plMenu'), [
        { head: mine ? '公開範囲' : '公開範囲（作った人だけ変更可）' },
        { label: '全員に公開', value: 'vis:all', checked: curVis === 'all', disabled: !mine },
        { label: '🔒 自分だけ', value: 'vis:private', checked: curVis === 'private', disabled: !mine },
        { sep: true },
        { label: '1本の動画に書き出し…', value: 'export', disabled: !shown, title: shown ? '表示中のクリップを1本の動画にまとめて書き出します' : 'クリップを入れると書き出せます' },
        ...(isCoach() ? [S.views.share.site.menuItem('playlist', pl.id)] : []),
        ...(isCoach() && S.views.playbook.canAdd() ? [{ label: 'プレーブックへ…', value: 'pb' }] : []),
        { sep: true },
        { label: 'このプレイリストを削除…', value: 'delpl', danger: true, disabled: !okDel, title: okDel ? 'このプレイリストを削除（クリップは消えません）' : '作った人とコーチ・管理者だけが削除できます' },
      ]);
      if (v === 'vis:all' || v === 'vis:private') {
        const nv = v.slice(4);
        if (nv !== curVis) {
          put('playlists', { id: pl.id, visibility: nv, updatedAt: Date.now() });
          const priv = nv === 'all' ? (pl.items || []).filter((id) => isPrivate(get('clips', id))).length : 0;
          visToast(nv, 'プレイリストを');
          if (priv) toast(`中の「自分だけ」のクリップ ${priv}本は、他のメンバーには表示されません`, '', 7000);
        }
      }
      if (v === 'export') return exportPl(pl);
      if (v === 'site') await S.views.share.site.toggle('playlist', pl.id);
      if (v === 'pb') await S.views.playbook.addFrom([{ k: 'playlist', id: pl.id }]);
      if (v === 'delpl') {
        if (!deletable('playlists', [pl.id]).length) return;
        if (await okToDelete('playlists', [pl.id], `「${pl.name}」を削除しますか？`, 'クリップは消えません。')) { L.now = null; L.stage = 'list'; del('playlists', [pl.id]); undoToast(`「${pl.name}」を削除しました`); render(); }
      }
    }
  }
  function onDbl(e) { const n = e.target.closest('.prow[data-row] .c-name'); if (n && !n.querySelector('input')) renameRow(n.closest('.prow')); }
  async function onCtx(e) {
    const n = e.target.closest('.prow[data-row] .c-name'); const b = e.target.closest('.blk'), num = e.target.closest('.prow[data-row] .c-num');
    if (!n && !b && !num) return;
    e.preventDefault();
    const rowId = e.target.closest('.prow').dataset.row;
    if (num) return rowMenu(rowId, num);
    if (n) {
      const v = await pickRowColor(rowId, n, [{ sep: true }, { label: '名前を変える', value: 'rename' }, ...rowMoves(rowId)]);
      if (v === 'up' || v === 'down') moveRow(rowId, v);
      if (v === 'rename' && rowElOf(rowId)) renameRow(rowElOf(rowId));
      return;
    }
    const cid = b.dataset.cid;
    L.sel = { rowId, cid }; $$('#plRows .blk').forEach((x) => x.classList.toggle('sel', x === b));
    showPick();
    const p = pick(); if (!p) return;
    const others = rowChoices(rowId);
    const rl = clipReel(p.c);
    const v = await popMenu(b, [{ label: '再生', value: 'play' }, ...(rl ? [{ label: 'Instagram で開く ↗', value: 'openreel' }] : []), ...(!rl && isCoach() && !window.KFR_PHONE ? [{ label: '止める印・描画', value: 'marks' }] : []), { label: 'プレイリストから外す（Delete）', value: 'rm' },
      ...(p.n > 1 ? [{ sep: true }] : []), ...(p.i > 0 ? [{ label: '← 前へ動かす', value: 'left' }] : []), ...(p.i < p.n - 1 ? [{ label: '後ろへ動かす →', value: 'right' }] : []),
      ...(others.length ? [{ sep: true }, { head: '別の行へ移す' }, ...others] : [])]);
    if (v === 'play') playItem(rowId, cid);
    if (v === 'openreel' && rl) api.openExternal(rl.url);
    if (v === 'marks') await editMarks(cid);
    if (v === 'rm') removeClip(rowId, cid);
    if (v === 'left' || v === 'right') moveClip(rowId, cid, v === 'left' ? -1 : 1);
    if (v && v.startsWith('mv:')) clipToRow(rowId, cid, v.slice(3));
  }

  function onKey(e) {
    if (L.stage !== 'edit') { keys.onKey(e); return; }
    if (!L.player) return;
    if (e.key === 'Escape' && !$('.pop')) { e.preventDefault(); backToList(); return; }
    const c = comboOf(e);
    if ((c === 'Tab' || c === 'Shift+Tab') && L.now) { e.preventDefault(); step(c === 'Tab' ? 1 : -1); return; } // 再生中でないときは、ふつうの Tab
    if ((c === 'Delete' || c === 'Backspace') && L.sel) { e.preventDefault(); removeClip(L.sel.rowId, L.sel.cid); return; }
    const mv = { 'Meta+Shift+ArrowLeft': -1, 'Meta+Shift+ArrowRight': 1, 'Meta+Shift+ArrowUp': 'up', 'Meta+Shift+ArrowDown': 'down' }[c];
    if (mv) { // 選んでいる（なければ再生中の）クリップか、その行を動かす。選んだままにして、続けて動かせる
      e.preventDefault();
      const p = L.sel || L.now; if (!p || $('.pop')) return;
      if (typeof mv === 'number') moveClip(p.rowId, p.cid, mv); else moveRow(p.rowId, mv);
      return;
    }
    if ((c === ' ' || c === 'ArrowUp' || c === 'ArrowDown') && !L.now) { e.preventDefault(); if (!e.repeat) playAll(); return; }
    if (L.now && isReelClip(get('clips', L.now.cid))) return;
    handlePlayerKey(e, L.player, { onToggle: toggle, keepRange: true });
  }

  onChange((w) => { if (S.tab === 'playlists' && ['playlists', 'clips', 'games', 'codes', 'labels', 'siteItems', 'playerSite'].includes(w)) render(); });

  return { show: render, hide: () => { saveCaption(false); clearPlReel(); if (L.player) L.player.pause(); L.playing = false; }, onKey, find: () => L.stage === 'list' && keys.find(), open: (id) => { if (L.cur !== id) { L.cur = id; L.now = null; L.sel = null; L.capState = ''; L.capCid = ''; } L.autoStart = !L.now; L.stage = 'edit'; } };
})();

/* kfr-build:2.38.1-web-20270101-141425 */

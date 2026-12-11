'use strict';
/* プレイリストタブ（見た目と操作は ClipStock の「プレイリスト」に合わせる）
 * - 左: 映像（Aa を付けた行は「#番号 行名」を左下に出す）・操作ボタン・ノート
 * - 右: 行の一覧。各行に #番号・目（再生に含める）・行名・Aa・クリップのブロック（長さに比例）・件数・×
 * 記録: playlists.rows = [{ id, name, color, items: [クリップID], showTitle, hidden }]。
 *       playlists.items（全部の行をつなげた順）も一緒に書く（前の版・他の画面・FILM ROOM・書き出しが使う）。
 *       items にあって rows にないクリップ（クリップタブの「プレイリストへ」などで足したもの）は、最後の行に入れて表示する。
 */

const ROW_COLORS = [
  ['', '標準'], ['#000000', '黒'], ['#FFFFFF', '白'], ['#E5322D', '赤'], ['#1D4ED8', '青'], ['#F2C811', '黄'],
  ['#16A34A', '緑'], ['#7C3AED', '紫'], ['#F97316', 'オレンジ'], ['#EC4899', 'ピンク'], ['#6B7280', '灰'],
];

/** 行の一覧（items と食い違わないように直したもの。記録は書き換えない） */
function plRows(pl) {
  if (!pl) return [];
  const items = (pl.items || []).filter((id, i, a) => a.indexOf(id) === i);
  const inItems = new Set(items);
  const seen = new Set();
  const rows = (Array.isArray(pl.rows) && pl.rows.length ? pl.rows : [{ id: 'r0', name: 'クリップ' }]).map((r) => ({
    id: r.id || rid(), name: r.name || '', color: r.color || '', showTitle: !!r.showTitle, hidden: !!r.hidden,
    items: (r.items || []).filter((id) => inItems.has(id) && !seen.has(id) && seen.add(id)),
  }));
  const rest = items.filter((id) => !seen.has(id));
  if (rest.length) rows[rows.length - 1].items.push(...rest);
  return rows;
}
/** 行を保存（items も一緒に） */
function savePlRows(plId, rows) {
  const clean = rows.map((r) => ({ id: r.id, name: r.name, color: r.color || '', showTitle: !!r.showTitle, hidden: !!r.hidden, items: [...r.items] }));
  put('playlists', { id: plId, rows: clean, items: clean.flatMap((r) => r.items), updatedAt: Date.now() });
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
  const L = { cur: null, built: false, player: null, now: null, playing: false, drag: null, owner: '', sel: null };
  const scale = () => { try { return +localStorage.getItem('kfr.plBlockScale') || 1.6; } catch (_) { return 1.6; } };
  const blockW = (c) => Math.max(10, Math.min(170, (c.end - c.start) * scale()));
  const sorter = () => { try { return localStorage.getItem('kfr.plSorter') === '1'; } catch (_) { return false; } };
  const curPl = () => get('playlists', L.cur);

  function build() {
    el.innerHTML = `
      <div class="pl">
        <aside class="pl-list">
          <div class="ph">プレイリスト<div class="hspacer"></div><button class="btn sm" id="plNew">＋ 新規</button></div>
          <select class="sel sm" id="plOwner" style="width:100%;margin-bottom:8px"></select>
          <div id="plItems"></div>
        </aside>
        <div class="pl-main" id="plMain"></div>
      </div>`;
    L.built = true;
    el.addEventListener('click', onClick);
    el.addEventListener('dblclick', onDbl);
    el.addEventListener('contextmenu', onCtx);
    el.addEventListener('change', (e) => {
      if (e.target.id === 'plName') { const v = e.target.value.trim(); if (v) put('playlists', { id: L.cur, name: v, updatedAt: Date.now() }); }
      if (e.target.id === 'plOwner') { L.owner = e.target.value; render(); }
      if (e.target.id === 'plVis') {
        const pl = curPl(); const v = e.target.value;
        put('playlists', { id: L.cur, visibility: v, updatedAt: Date.now() });
        const priv = v === 'all' && pl ? (pl.items || []).filter((id) => isPrivate(get('clips', id))).length : 0;
        visToast(v, 'プレイリストを');
        if (priv) toast(`中の「自分だけ」のクリップ ${priv}本は、他のメンバーには表示されません`, '', 7000);
        e.target.title = visHelp(v);
      }
      if (e.target.id === 'plLoop' && L.player) L.player.loop = e.target.checked;
    });
    el.addEventListener('input', (e) => {
      if (e.target.id === 'plScale') { try { localStorage.setItem('kfr.plBlockScale', e.target.value); } catch (_) {} renderRows(); }
    });
    // ドラッグ: ブロックは別の位置・別の行へ移す。#番号は行の並べ替え
    el.addEventListener('dragstart', (e) => {
      const b = e.target.closest('.blk'); const n = e.target.closest('.prow .c-num');
      if (b) L.drag = { type: 'clip', rowId: b.closest('.prow').dataset.row, cid: b.dataset.cid };
      else if (n) L.drag = { type: 'row', rowId: n.closest('.prow').dataset.row };
      else return;
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', 'kfr'); } catch (_) {}
    });
    el.addEventListener('dragend', () => { L.drag = null; clearDrop(); });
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

  function renderList() {
    const owners = [...new Set(S.db.playlists.map((p) => p.createdBy || ''))];
    if (L.owner && L.owner !== '__private' && !owners.includes(L.owner)) L.owner = '';
    $('#plOwner').innerHTML = `<option value="">すべてのプレイリスト（${S.db.playlists.length}）</option><option value="__private">🔒 自分だけのもの</option>` +
      owners.sort((a, b) => (a === S.me ? -1 : b === S.me ? 1 : 0)).map((o) => `<option value="${esc(o)}">作成者: ${esc(o === S.me ? '自分' : userName(o) || '不明')}（${S.db.playlists.filter((p) => (p.createdBy || '') === o).length}）</option>`).join('');
    $('#plOwner').value = L.owner;
    const pls = [...S.db.playlists].filter((p) => !L.owner || (L.owner === '__private' ? isPrivate(p) : (p.createdBy || '') === L.owner)).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    if (!L.cur || !get('playlists', L.cur)) L.cur = pls[0] ? pls[0].id : null;
    $('#plItems').innerHTML = pls.map((p) => {
      const dur = (p.items || []).reduce((s, id) => { const c = get('clips', id); return s + (c ? c.end - c.start : 0); }, 0);
      return `<button class="plrow${p.id === L.cur ? ' on' : ''}" data-pl="${p.id}"><b>${lockIcon(p)}${esc(p.name)}</b><small>${(p.items || []).length}本 ・ ${fmtTime(dur)} ・ ${esc(p.createdBy === S.me ? '自分' : userName(p.createdBy))}</small></button>`;
    }).join('') || '<p class="muted small pad">「＋新規」か、クリップタブの「プレイリストへ」で作れます。</p>';
  }

  const ICON = {
    eye: '<svg viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
    eyeOff: '<svg viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7c1.9 0 3.6-.6 5-1.4"/></svg>',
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
    if (!pl) {
      if (L.player) { L.player.unload(); L.player = null; }
      main.innerHTML = '<div class="empty big"><h3>プレイリストがありません</h3><p>ミーティングで見せたいクリップを行に分けて並べ、通しで再生したり1本の動画に書き出したりできます。</p></div>';
      return;
    }
    if (!$('#plVideo')) {
      main.innerHTML = `
        <div class="plhead">
          <input class="inp title" id="plName">
          <select class="sel sm" id="plVis" title="公開範囲">${Object.entries(VIS).map(([k, n]) => `<option value="${k}">${k === 'private' ? '🔒 ' : ''}${n}</option>`).join('')}</select>
          <span class="muted" id="plStat"></span>
          <div class="hspacer"></div>
          <div class="seg" id="plKind">
            <button data-a="kind:pl" title="行をまたいで続けて再生">プレイリスト</button>
            <button data-a="kind:sorter" title="行の中だけで続けて再生">ソーター</button>
          </div>
          <button class="btn sm sec" data-a="export">1本の動画に書き出し</button>
          <button class="btn sm sec" data-a="share">FILM ROOMへ送る</button>
          <button class="btn sm danger" data-a="delpl">削除</button>
        </div>
        <div class="plbody cs">
          <div class="plplayer">
            <div class="plclip" id="plClip"></div>
            <div class="vwrap"><video id="plVideo" preload="auto"></video><div class="vmsg hidden" id="plMsg"></div><div class="pltelop" id="plTelop"></div></div>
            <div class="plseek" id="plSeek"><div class="fill"></div><div class="head"></div></div>
            <div class="pltrans">
              <button class="tp" data-a="prev" title="前のクリップ（⇧Tab）">${ICON.first}</button>
              <button class="tp" data-a="b5" title="5秒戻る">${ICON.back}</button>
              <button class="tp play" data-a="toggle" id="plPlay" title="再生・停止（Space）">${ICON.play}</button>
              <button class="tp" data-a="f5" title="5秒進む">${ICON.fwd}</button>
              <button class="tp" data-a="next" title="次のクリップ（Tab）">${ICON.last}</button>
              <div class="times">
                <div><label>映像の時間</label><span id="plRel" class="mono">00:00 / 00:00</span></div>
                <div><label>試合映像の時間</label><span id="plAbs" class="mono">00:00</span></div>
              </div>
              <div class="hspacer"></div>
              <label class="ck sm" title="クリップの最後まで来たら次へ進む"><input type="checkbox" id="plAuto" checked> 連続</label>
              <label class="ck sm" title="同じクリップを繰り返す"><input type="checkbox" id="plLoop"> ループ</label>
            </div>
            <div class="plnotes"><div class="ph">ノート <small class="muted" id="plNoteWhere"></small></div><div id="plNote" class="plnote"></div></div>
          </div>
          <div class="plrows">
            <div class="prow head">
              <div class="c-num"></div>
              <div class="c-eye"><button class="ghost" data-a="eyeAll" title="すべての行の「再生に含める」を切り替え">${ICON.eye}</button></div>
              <div class="c-name"></div>
              <div class="c-aa"><button class="aa" data-a="aaAll" id="plAaAll" title="すべての行の「#番号 行名」の表示を切り替え">Aa</button></div>
              <div class="c-clips"><input type="range" id="plScale" min="0.5" max="6" step="0.1" title="ブロックの幅"></div>
              <div class="c-count"></div><div class="c-x"></div>
            </div>
            <div class="plrowlist" id="plRows"></div>
          </div>
        </div>`;
      L.player = new Player($('#plVideo'), { onError: (g) => { const m = $('#plMsg'); m.innerHTML = playErrorHtml(g); m.classList.remove('hidden'); } });
      const v = $('#plVideo');
      v.addEventListener('loadeddata', () => $('#plMsg').classList.add('hidden'));
      v.addEventListener('timeupdate', updTime);
      v.addEventListener('play', updPlay); v.addEventListener('pause', updPlay);
      attachScrub(v.parentElement, { getPlayer: () => L.player, clampToRange: true });
      $('#plSeek').addEventListener('pointerdown', seekBar);
      $('#plScale').value = scale();
    }
    const nm = $('#plName'); if (document.activeElement !== nm) nm.value = pl.name;
    const mine = pl.createdBy === S.me;
    const pv = $('#plVis'); pv.value = pl.visibility || 'all'; pv.disabled = !mine; pv.title = mine ? visHelp(pl.visibility || 'all') : '公開範囲は作った人だけが変えられます';
    $$('#plKind button').forEach((b) => b.classList.toggle('on', b.dataset.a === (sorter() ? 'kind:sorter' : 'kind:pl')));
    renderRows();
  }

  function renderRows() {
    const pl = curPl(); const box = $('#plRows'); if (!pl || !box) return;
    const rows = plRows(pl);
    const shown = rows.reduce((n, r) => n + r.items.filter((id) => get('clips', id)).length, 0);
    const dur = rows.reduce((s, r) => s + r.items.reduce((a, id) => { const c = get('clips', id); return a + (c ? c.end - c.start : 0); }, 0), 0);
    const hidden = (pl.items || []).length - shown; // 「自分だけ」のクリップ（他の人のもの）や削除されたクリップ
    $('#plStat').textContent = `${rows.length}行・${shown}本 ・ ${fmtTime(dur)}${hidden ? ` ・ 🔒 表示できないクリップ ${hidden}本` : ''}`;
    $('#plStat').title = hidden ? '作った人の「自分だけ」のクリップか、削除されたクリップです' : '';
    box.innerHTML = rows.map((r, i) => {
      const bg = r.color || '';
      const blocks = r.items.map((id) => {
        const c = get('clips', id); if (!c) return '';
        const col = code(c.codeId) || c.side ? clipColor(c) : (bg && bg !== '#000000' ? bg : '#C9CED8');
        const cls = ['blk', L.sel && L.sel.cid === id ? 'sel' : '', L.now && L.now.cid === id ? 'cur' : ''].join(' ');
        const tip = `${clipTitle(c)}  ${fmtDur(c.end - c.start)}${c.note ? '\n📝 ' + c.note.slice(0, 80) : ''}`;
        return `<div class="${cls}" draggable="true" data-cid="${c.id}" title="${esc(tip)}" style="width:${blockW(c)}px;background:${esc(col)}">${c.note ? '<i class="nt"></i>' : ''}</div>`;
      }).join('');
      const n = r.items.filter((id) => get('clips', id)).length;
      return `<div class="prow${r.hidden ? ' hidden' : ''}" data-row="${esc(r.id)}">
        <div class="c-num" draggable="true" title="ドラッグで並べ替え">#${i + 1}</div>
        <div class="c-eye"><button class="ghost" data-a="eye" title="${r.hidden ? '再生に含めない（押すと含める）' : '再生に含める（押すと含めない）'}">${r.hidden ? ICON.eyeOff : ICON.eye}</button></div>
        <div class="c-name" style="${bg ? `background:${esc(bg)};color:${textOn(bg)}` : ''}" title="ダブルクリックで名前を変更・右クリックで色"><span>${esc(r.name || '（無題）')}</span></div>
        <div class="c-aa"><button class="aa${r.showTitle ? ' on' : ''}" data-a="aa" title="再生中に「#${i + 1} ${esc(r.name || '')}」を映像に表示">Aa</button></div>
        <div class="c-clips">${blocks}<div class="clipsEnd"></div></div>
        <div class="c-count">${n}件</div>
        <div class="c-x"><button class="ghost" data-a="delrow" title="行を削除（クリップは消えません）">✕</button></div>
      </div>`;
    }).join('') + '<button class="btn sec sm addrow" data-a="addrow">＋ 行を追加</button>';
    $('#plAaAll').classList.toggle('on', rows.length > 0 && rows.every((r) => r.showTitle));
    showInfo();
  }

  // ---- 再生
  /** 再生する順（目を外した行は入れない。ソーターのときは今の行だけ） */
  function queue(rowOnly) {
    const rows = plRows(curPl());
    const out = [];
    rows.forEach((r, i) => {
      if (rowOnly ? r.id !== rowOnly : r.hidden) return;
      for (const id of r.items) if (get('clips', id)) out.push({ rowId: r.id, cid: id, num: i + 1, row: r });
    });
    return out;
  }
  function findNow() { const q = queue(); return { q, i: L.now ? q.findIndex((x) => x.cid === L.now.cid && x.rowId === L.now.rowId) : -1 }; }

  async function playItem(rowId, cid) {
    const c = get('clips', cid); if (!c || !L.player) return;
    L.now = { rowId, cid }; L.playing = true; L.sel = null;
    $$('#plRows .blk').forEach((b) => b.classList.toggle('cur', b.dataset.cid === cid));
    showInfo();
    const blk = $(`#plRows .blk[data-cid="${cid}"]`); if (blk) blk.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    await L.player.playRange(c.gameId, c.start, c.end, { loop: $('#plLoop').checked, onEnd: () => { if (L.playing && $('#plAuto').checked) step(1); } });
  }
  function step(d) {
    const rowOnly = sorter() && L.now ? L.now.rowId : null;
    const q = rowOnly ? queue(rowOnly) : queue();
    let i = L.now ? q.findIndex((x) => x.cid === L.now.cid) : -1;
    if (i < 0 && L.now && !rowOnly) { // 目を外した行のクリップを再生していたとき: 次の行から
      const rows = plRows(curPl()); const ri = rows.findIndex((r) => r.id === L.now.rowId);
      i = q.findIndex((x) => rows.findIndex((r) => r.id === x.rowId) > ri) - (d > 0 ? 1 : 0);
    }
    const j = i + d;
    if (j < 0 || j >= q.length) { L.playing = false; if (d > 0) { L.player.pause(); toast('最後のクリップまで再生しました'); } return; }
    playItem(q[j].rowId, q[j].cid);
  }
  function playAll() { const q = queue(); if (!q.length) return toast('再生できるクリップがありません（目のマークが外れていないか確かめてください）'); playItem(q[0].rowId, q[0].cid); }
  function toggle() { if (!L.now) return playAll(); L.player.toggle(); }

  function showInfo() {
    const pl = curPl(); const box = $('#plTelop'); if (!pl || !box) return;
    const rows = plRows(pl);
    const i = L.now ? rows.findIndex((r) => r.id === L.now.rowId) : -1;
    const r = rows[i]; const c = L.now && get('clips', L.now.cid);
    box.innerHTML = r && r.showTitle && c ? `<b>#${i + 1} ${esc(r.name || '')}</b>` : '';
    const gt = c ? (game(c.gameId) || {}).title || '' : '';
    $('#plClip').innerHTML = c ? `<b>${esc(clipTitle(c))}</b>${gt && gt !== clipTitle(c) ? `<span class="muted">${esc(gt)}</span>` : ''}` : '<span class="muted">クリップを押すと再生します</span>';
    $('#plNote').textContent = c ? c.note || '' : '';
    $('#plNote').classList.toggle('empty', !(c && c.note));
    if (c && !c.note) $('#plNote').textContent = 'ノートはありません（クリップタブの「情報を編集」で書けます）';
    $('#plNoteWhere').textContent = r ? `#${i + 1} ${r.name || ''}` : '';
    updTime(); updPlay();
  }
  function updTime() {
    const c = L.now && get('clips', L.now.cid); if (!c || !L.player || !$('#plRel')) return;
    const t = L.player.time; const len = Math.max(0.01, c.end - c.start); const rel = clamp(t - c.start, 0, len);
    $('#plRel').textContent = `${fmtTime(rel)} / ${fmtTime(len)}`;
    $('#plAbs').textContent = fmtTime(t);
    const p = (rel / len) * 100;
    $('#plSeek .fill').style.width = p + '%'; $('#plSeek .head').style.left = p + '%';
  }
  function updPlay() { const b = $('#plPlay'); if (b && L.player) b.innerHTML = L.player.paused ? ICON.play : ICON.pause; }
  function seekBar(e) {
    const c = L.now && get('clips', L.now.cid); if (!c) return;
    const bar = e.currentTarget; const go = (x) => { const r = bar.getBoundingClientRect(); L.player.seek(c.start + clamp((x - r.left) / r.width, 0, 1) * (c.end - c.start)); };
    go(e.clientX);
    const mv = (ev) => go(ev.clientX); const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  }

  function render() { if (!L.built) build(); renderList(); renderMain(); }

  // ---- 行の操作
  function editRows(fn) { const pl = curPl(); if (!pl) return; const rows = plRows(pl); if (fn(rows) === false) return; savePlRows(pl.id, rows); }
  function renameRow(rowEl) {
    const span = rowEl.querySelector('.c-name'); const rid = rowEl.dataset.row;
    const r = plRows(curPl()).find((x) => x.id === rid); if (!r) return;
    span.innerHTML = `<input class="inp" value="${esc(r.name)}" maxlength="60">`;
    const inp = span.querySelector('input'); inp.focus(); inp.select();
    let done = false;
    const fin = (ok) => { if (done) return; done = true; const v = inp.value.trim(); if (ok && v && v !== r.name) editRows((rows) => { rows.find((x) => x.id === rid).name = v; }); else renderRows(); };
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') fin(true); if (e.key === 'Escape') fin(false); });
    inp.addEventListener('blur', () => fin(true));
  }
  function removeClip(rid, cid) {
    const pl = curPl(); const before = { rows: plRows(pl), items: [...(pl.items || [])] };
    if (L.now && L.now.cid === cid) { L.playing = false; L.player.pause(); L.now = null; }
    L.sel = null;
    editRows((rows) => { const r = rows.find((x) => x.id === rid); r.items = r.items.filter((x) => x !== cid); });
    const c = get('clips', cid);
    toast(`「${c ? clipTitle(c) : 'クリップ'}」をプレイリストから外しました`, '', 6000, ['元に戻す', () => { if (get('playlists', pl.id)) { savePlRows(pl.id, before.rows); toast('元に戻しました'); } }]);
  }

  async function exportPl(pl) {
    const s = S.db.settings;
    const q = queue();
    const nTitle = new Set(q.filter((x) => x.row.showTitle).map((x) => x.rowId)).size;
    const r = await modal('1本の動画に書き出し', `
      <div class="row2">
        <label class="fld"><span>解像度</span><select name="preset">${['1080p', '720p', '480p'].map((p) => `<option${p === s.exportPreset ? ' selected' : ''}>${p}</option>`).join('')}</select></label>
        <label class="fld"><span>クリップ間の黒画面</span><select name="gap">${[0, 0.5, 1, 2].map((g) => `<option value="${g}"${g === s.gapSeconds ? ' selected' : ''}>${g ? g + '秒' : 'なし'}</option>`).join('')}</select></label>
      </div>
      <label class="ck"><input type="checkbox" name="telop" ${nTitle ? 'checked' : 'disabled'} ${S.font ? '' : 'disabled'}> 「Aa」を付けた行は「#番号 行名」を左下に入れる（${nTitle ? `${nTitle}行` : 'Aa を付けた行はありません'}）</label>
      <label class="ck"><input type="checkbox" name="burn" ${s.burnTitle ? 'checked' : ''} ${S.font ? '' : 'disabled'}> 各クリップの最初の3秒にクリップのタイトルを表示（上の文字を入れるクリップは除く）</label>
      <p class="muted small">目のマークを外した行は入りません。元の試合映像から直接書き出すので、画質は落ちません。${q.length}本・${fmtTime(q.reduce((t, x) => { const c = get('clips', x.cid); return t + c.end - c.start; }, 0))}</p>`,
    [['cancel', 'キャンセル', 'sec'], ['ok', '書き出し先を選ぶ…', '']]);
    if (r.act !== 'ok') return;
    if (!q.length) return toast('書き出すクリップがありません');
    const opts = { exportPreset: r.vals.preset, gapSeconds: parseFloat(r.vals.gap) || 0, burnTitle: !!r.vals.burn };
    setSetting(opts);
    const out = await api.pickSave(pl.name);
    if (!out) return;
    try {
      const items = clipItems(q.map((x) => x.cid));
      if (r.vals.telop) items.forEach((it, i) => { const x = q[i]; if (x.row.showTitle) it.telop = { text: `#${x.num} ${x.row.name || ''}`.trim(), sub: '' }; });
      const res = await api.exportPlaylist({ items, name: pl.name, output: out, preset: opts.exportPreset, gapSeconds: opts.gapSeconds, burnTitle: opts.burnTitle, jobId: startJob('プレイリスト書き出し') });
      toast(`書き出しました（${fmtSize(res.size)}）`);
      api.reveal(res.output);
    } catch (e) { jobError(e); }
  }

  async function onClick(e) {
    const t = e.target;
    if (t.closest('#plNew')) {
      const name = await promptBox('新しいプレイリスト', '名前', `プレイリスト ${S.db.playlists.length + 1}`);
      if (name) { const [p] = put('playlists', { name, items: [], rows: [{ id: rid(), name: '新しい行', color: '', items: [], showTitle: false, hidden: false }], visibility: defaultVisibility(), createdAt: Date.now(), updatedAt: Date.now() }); L.cur = p.id; L.now = null; render(); }
      return;
    }
    const plb = t.closest('[data-pl]');
    if (plb) { if (L.cur !== plb.dataset.pl) { L.cur = plb.dataset.pl; L.now = null; L.sel = null; L.playing = false; if (L.player) L.player.pause(); } render(); return; }
    const blk = t.closest('.blk');
    if (blk) { playItem(blk.closest('.prow').dataset.row, blk.dataset.cid); return; }
    const a = t.closest('[data-a]'); if (!a) return;
    const pl = curPl(); if (!pl) return;
    const rowEl = a.closest('.prow[data-row]'); const rid = rowEl && rowEl.dataset.row;
    const act = a.dataset.a;
    if (act === 'eye') editRows((rows) => { const r = rows.find((x) => x.id === rid); r.hidden = !r.hidden; });
    if (act === 'aa') { editRows((rows) => { const r = rows.find((x) => x.id === rid); r.showTitle = !r.showTitle; }); }
    if (act === 'eyeAll') editRows((rows) => { const on = rows.some((r) => r.hidden); rows.forEach((r) => { r.hidden = !on; }); });
    if (act === 'aaAll') editRows((rows) => { const on = !rows.every((r) => r.showTitle); rows.forEach((r) => { r.showTitle = on; }); });
    if (act === 'addrow') {
      const name = await promptBox('行を追加', '行の名前', '新しい行');
      if (name) editRows((rows) => { rows.push({ id: rid(), name, color: '', items: [], showTitle: false, hidden: false }); });
    }
    if (act === 'delrow') {
      const rows0 = plRows(pl); const r = rows0.find((x) => x.id === rid); if (!r) return;
      if (rows0.length === 1 && !r.items.length) return toast('最後の行は消せません');
      if (L.now && L.now.rowId === rid) { L.playing = false; L.player.pause(); L.now = null; }
      editRows((rows) => { const i = rows.findIndex((x) => x.id === rid); rows.splice(i, 1); if (!rows.length) rows.push({ id: rid(), name: '新しい行', color: '', items: [], showTitle: false, hidden: false }); });
      toast(`行「${r.name}」を削除しました（クリップ ${r.items.length}本はプレイリストから外れます。クリップ自体は消えません）`, '', 7000, ['元に戻す', () => { if (get('playlists', pl.id)) { savePlRows(pl.id, rows0); toast('元に戻しました'); } }]);
    }
    if (act === 'kind:pl' || act === 'kind:sorter') { try { localStorage.setItem('kfr.plSorter', act === 'kind:sorter' ? '1' : '0'); } catch (_) {} renderMain(); }
    if (act === 'prev') { if (L.now) step(-1); else playAll(); }
    if (act === 'next') { if (L.now) step(1); else playAll(); }
    if (act === 'toggle') toggle();
    if (act === 'b5' && L.player) L.player.scrubBy(-5, { clampToRange: true });
    if (act === 'f5' && L.player) L.player.scrubBy(5, { clampToRange: true });
    if (act === 'export') exportPl(pl);
    if (act === 'share') shareClips(queue().map((x) => x.cid));
    if (act === 'delpl') {
      if (!deletable('playlists', [pl.id]).length) return;
      if (await confirmBox(`「${pl.name}」を削除しますか？`, 'プレイリストだけを削除します。クリップは消えません。')) { L.now = null; del('playlists', [pl.id]); }
    }
  }
  function onDbl(e) { const n = e.target.closest('.prow[data-row] .c-name'); if (n && !n.querySelector('input')) renameRow(n.closest('.prow')); }
  async function onCtx(e) {
    const n = e.target.closest('.prow[data-row] .c-name'); const b = e.target.closest('.blk');
    if (!n && !b) return;
    e.preventDefault();
    const rid = e.target.closest('.prow').dataset.row;
    if (n) {
      const cur = (plRows(curPl()).find((x) => x.id === rid) || {}).color || '';
      const v = await popMenu(n, [{ head: '行の色' }, ...ROW_COLORS.map(([c, l]) => ({ label: l, value: 'c:' + c, color: c || undefined, checked: c === cur })), { sep: true }, { label: '名前を変える', value: 'rename' }]);
      if (v === 'rename') renameRow(n.closest('.prow'));
      else if (v && v.startsWith('c:')) editRows((rows) => { rows.find((x) => x.id === rid).color = v.slice(2); });
      return;
    }
    L.sel = { rowId: rid, cid: b.dataset.cid }; $$('#plRows .blk').forEach((x) => x.classList.toggle('sel', x === b));
    const rows = plRows(curPl());
    const v = await popMenu(b, [{ label: '再生', value: 'play' }, { label: 'プレイリストから外す（Delete）', value: 'rm' },
      ...(rows.length > 1 ? [{ sep: true }, { head: '別の行へ移す' }, ...rows.filter((r) => r.id !== rid).map((r) => ({ label: `#${rows.indexOf(r) + 1} ${r.name}`, value: 'mv:' + r.id }))] : [])]);
    if (v === 'play') playItem(rid, b.dataset.cid);
    if (v === 'rm') removeClip(rid, b.dataset.cid);
    if (v && v.startsWith('mv:')) editRows((rs) => { const cid = b.dataset.cid; rs.find((x) => x.id === rid).items = rs.find((x) => x.id === rid).items.filter((x) => x !== cid); rs.find((x) => x.id === v.slice(3)).items.push(cid); if (L.now && L.now.cid === cid) L.now.rowId = v.slice(3); });
  }

  function onKey(e) {
    if (!L.player) return;
    const c = comboOf(e);
    if ((c === 'Tab' || c === 'Shift+Tab') && L.now) { e.preventDefault(); step(c === 'Tab' ? 1 : -1); return; } // 再生中でないときは、ふつうの Tab
    if ((c === 'Delete' || c === 'Backspace') && L.sel) { e.preventDefault(); removeClip(L.sel.rowId, L.sel.cid); return; }
    if ((c === ' ' || c === 'ArrowUp' || c === 'ArrowDown') && !L.now) { e.preventDefault(); playAll(); return; }
    handlePlayerKey(e, L.player, { onToggle: toggle, keepRange: true });
  }

  onChange((w) => { if (S.tab === 'playlists' && ['playlists', 'clips', 'games', 'codes', 'labels'].includes(w)) render(); });

  return { show: render, hide: () => { if (L.player) L.player.pause(); L.playing = false; }, onKey, open: (id) => { L.cur = id; L.now = null; } };
})();

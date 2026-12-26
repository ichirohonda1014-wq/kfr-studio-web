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
function plRows(pl) {
  if (!pl) return [];
  const items = (pl.items || []).filter((id, i, a) => a.indexOf(id) === i);
  const inItems = new Set(items);
  const seen = new Set();
  const rows = (Array.isArray(pl.rows) && pl.rows.length ? pl.rows : [{ id: 'r0', name: 'クリップ' }]).map((r) => ({
    id: r.id || rid(), name: r.name || '', color: r.color || '', showTitle: !!r.showTitle,
    items: (r.items || []).filter((id) => inItems.has(id) && !seen.has(id) && seen.add(id)),
  }));
  const rest = items.filter((id) => !seen.has(id));
  if (rest.length) rows[rows.length - 1].items.push(...rest);
  return rows;
}
/** 行を保存（items も一緒に） */
function savePlRows(plId, rows) {
  const clean = rows.map((r) => ({ id: r.id, name: r.name, color: r.color || '', showTitle: !!r.showTitle, items: [...r.items] }));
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
  // stage: 'list'（プレイリスト一覧）/ 'edit'（プレイリストの中の編集）
  const L = { cur: null, built: false, player: null, now: null, playing: false, drag: null, owner: '', sel: null, stage: 'list' };
  const scale = () => { try { return +localStorage.getItem('kfr.plBlockScale') || 1.6; } catch (_) { return 1.6; } };
  const blockW = (c) => Math.max(10, Math.min(170, (c.end - c.start) * scale()));
  const curPl = () => get('playlists', L.cur);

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
      if (e.target.id === 'plCap') saveCaption(true);
    });
    el.addEventListener('input', (e) => {
      if (e.target.id === 'plScale') { try { localStorage.setItem('kfr.plBlockScale', e.target.value); } catch (_) {} renderRows(); }
      if (e.target.id === 'plCap') { showTelop(e.target.value); clearTimeout(L.capTimer); L.capTimer = setTimeout(() => saveCaption(false), 800); }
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

  /** 1. プレイリスト一覧（カード / リスト） */
  function plStats(p) {
    const rows = plRows(p);
    const ids = rows.flatMap((r) => r.items).filter((id) => get('clips', id));
    const dur = ids.reduce((t, id) => { const c = get('clips', id); return t + (c.end - c.start); }, 0);
    return { rows, n: ids.length, dur, first: ids[0] || '' };
  }
  const fmtDay = (ms) => ms ? new Date(ms).toLocaleDateString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric' }) : '';
  function renderIndex() {
    const box = $('#plIndex');
    const owners = [...new Set(S.db.playlists.map((p) => p.createdBy || ''))];
    if (L.owner && L.owner !== '__private' && !owners.includes(L.owner)) L.owner = '';
    const ownerSel = `<select class="sel sm" id="plOwner" title="絞り込み"><option value="">すべてのプレイリスト（${S.db.playlists.length}）</option><option value="__private"${L.owner === '__private' ? ' selected' : ''}>🔒 自分だけのもの</option>` +
      owners.sort((a, b) => (a === S.me ? -1 : b === S.me ? 1 : 0)).map((o) => `<option value="${esc(o)}"${o === L.owner ? ' selected' : ''}>作成者: ${esc(o === S.me ? '自分' : userName(o) || '不明')}（${S.db.playlists.filter((p) => (p.createdBy || '') === o).length}）</option>`).join('') + '</select>';
    const pls = [...S.db.playlists].filter((p) => !L.owner || (L.owner === '__private' ? isPrivate(p) : (p.createdBy || '') === L.owner)).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const who = (p) => esc(p.createdBy === S.me ? '自分' : userName(p.createdBy) || '');
    const strip = (rows) => `<div class="plstrip">${rows.slice(0, 8).map((r) => `<i style="${r.color ? `background:${esc(r.color)}` : ''}" title="${esc(r.name || '')}"></i>`).join('')}</div>`;
    let body;
    if (!S.db.playlists.length) {
      body = '<div class="empty big"><h3>プレイリストがありません</h3><p>ミーティングで見せたいクリップを行に分けて並べ、通しで再生したり1本の動画に書き出したりできます。<br>「＋ 新しいプレイリスト」か、クリップタブの「プレイリストへ」で作れます。</p></div>';
    } else if (!pls.length) {
      body = '<p class="muted pad">この条件のプレイリストはありません。</p>';
    } else if (viewMode('playlist') === 'list') {
      body = `<div class="pltable">
        <div class="pltr head"><span></span><span>プレイリスト</span><span>行</span><span>クリップ</span><span>長さ</span><span>作った人</span><span>更新</span><span></span></div>
        ${pls.map((p) => { const st = plStats(p); return `<div class="pltr" data-openpl="${p.id}">
          <div class="plthumb sm">${st.first ? `<img data-clipthumb="${st.first}" alt="">` : ''}</div>
          <div class="gt"><b>${lockIcon(p)}${esc(p.name)}</b>${strip(st.rows)}</div>
          <span>${st.rows.length}行</span><span>${st.n}本</span><span>${fmtTime(st.dur)}</span>
          <span class="small">${who(p)}</span><span class="small muted">${fmtDay(p.updatedAt)}</span>
          <div class="gacts"><button class="btn sm">開く</button></div>
        </div>`; }).join('')}
      </div>`;
    } else {
      body = `<div class="plgrid">${pls.map((p) => { const st = plStats(p); return `<div class="plcard" data-openpl="${p.id}">
        <div class="plthumb">${st.first ? `<img data-clipthumb="${st.first}" alt="">` : '<span class="muted small">クリップなし</span>'}<span class="dur">${fmtTime(st.dur)}</span></div>
        <div class="plcbody">
          <div class="gtitle">${lockIcon(p)}${esc(p.name)}</div>
          ${strip(st.rows)}
          <div class="muted small">${st.rows.length}行・${st.n}本 ・ ${who(p)} ・ ${fmtDay(p.updatedAt)}</div>
        </div>
      </div>`; }).join('')}</div>`;
    }
    box.innerHTML = `
      <div class="pagebar">
        <h2>プレイリスト</h2>
        <span class="muted">押すと中を開いて、並べ替え・再生・書き出しができます</span>
        <div class="hspacer"></div>
        ${S.db.playlists.length ? ownerSel + viewToggle('playlist') : ''}
        <button class="btn" id="plNew">＋ 新しいプレイリスト</button>
      </div>${body}`;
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
          <input class="inp title" id="plName">
          <select class="sel sm" id="plVis" title="公開範囲">${Object.entries(VIS).map(([k, n]) => `<option value="${k}">${k === 'private' ? '🔒 ' : ''}${n}</option>`).join('')}</select>
          <span class="muted" id="plStat"></span>
          <div class="hspacer"></div>
          <button class="btn sm sec" data-a="export">1本の動画に書き出し</button>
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
            <div class="hsplit" id="plHSplit" title="ドラッグで映像の大きさを変える（ダブルクリックで元に戻す）"></div>
            <div class="plnotes">
              <div class="ph">キャプション <small class="muted" id="plNoteWhere"></small></div>
              <textarea class="inp plcap" id="plCap" rows="3" placeholder="クリップを再生すると書けます" disabled></textarea>
              <p class="muted small">ここに書いた文字は、再生中の映像の左下にテロップ（クリップのタイトルより小さい文字）で出ます。分析タブ・クリップタブの「キャプション」と同じものです。</p>
            </div>
          </div>
          <div class="vsplit" id="plVSplit" title="ドラッグで幅を変える（ダブルクリックで元に戻す）"></div>
          <div class="plrows">
            <div class="prow head">
              <div class="c-num"></div>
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
    const mine = pl.createdBy === S.me;
    const pv = $('#plVis'); pv.value = pl.visibility || 'all'; pv.disabled = !mine; pv.title = mine ? visHelp(pl.visibility || 'all') : '公開範囲は作った人だけが変えられます';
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
        if (window.KFR_PHONE) return `<div class="${cls}" data-cid="${c.id}"><i class="dot" style="background:${esc(col)}"></i><span><b>${esc(clipTitle(c))}</b>${c.note ? `<small>${esc(c.note)}</small>` : ''}</span><em class="mono">${fmtDur(c.end - c.start)}</em></div>`; // スマホ: 色の帯ではなく、題名の一覧
        return `<div class="${cls}" draggable="true" data-cid="${c.id}" title="${esc(tip)}" style="width:${blockW(c)}px;background:${esc(col)}">${c.note ? '<i class="nt"></i>' : ''}</div>`;
      }).join('');
      const n = r.items.filter((id) => get('clips', id)).length;
      return `<div class="prow" data-row="${esc(r.id)}">
        <div class="c-num" draggable="true" title="ドラッグで並べ替え">#${i + 1}</div>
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
  /** 再生する順（全部の行を上から） */
  function queue() {
    const out = [];
    plRows(curPl()).forEach((r, i) => { for (const id of r.items) if (get('clips', id)) out.push({ rowId: r.id, cid: id, num: i + 1, row: r }); });
    return out;
  }
  function findNow() { const q = queue(); return { q, i: L.now ? q.findIndex((x) => x.cid === L.now.cid && x.rowId === L.now.rowId) : -1 }; }

  async function playItem(rowId, cid, auto = true) {
    const c = get('clips', cid); if (!c || !L.player) return;
    saveCaption(false);
    L.now = { rowId, cid }; L.playing = true; L.sel = null;
    $$('#plRows .blk').forEach((b) => b.classList.toggle('cur', b.dataset.cid === cid));
    showInfo();
    const blk = $(`#plRows .blk[data-cid="${cid}"]`); if (blk) blk.scrollIntoView({ block: 'nearest', inline: 'nearest' });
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

  function showInfo() {
    const pl = curPl(); const box = $('#plTelop'); if (!pl || !box) return;
    const rows = plRows(pl);
    const i = L.now ? rows.findIndex((r) => r.id === L.now.rowId) : -1;
    const r = rows[i]; const c = L.now && get('clips', L.now.cid);
    showTelop();
    const gt = c ? (game(c.gameId) || {}).title || '' : '';
    $('#plClip').innerHTML = c ? `<b>${esc(clipTitle(c))}</b>${gt && gt !== clipTitle(c) ? `<span class="muted">${esc(gt)}</span>` : ''}` : '<span class="muted">クリップを押すと再生します</span>';
    const cap = $('#plCap');
    if (document.activeElement !== cap || cap.dataset.cid !== (c ? c.id : '')) { cap.value = c ? c.note || '' : ''; cap.dataset.cid = c ? c.id : ''; }
    cap.disabled = !c;
    cap.placeholder = c ? 'キャプションを書く（なくてもよい）' : 'クリップを再生すると書けます';
    $('#plNoteWhere').textContent = c ? clipTitle(c) : '';
    updTime(); updPlay();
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
    if ((c.note || '') === v) return;
    put('clips', { id: c.id, note: v, updatedAt: Date.now() });
    if (now) toast('キャプションを保存しました', '', 1500);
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
    if (L.cur !== id) { L.cur = id; L.now = null; L.sel = null; L.playing = false; if (L.player) L.player.pause(); }
    L.autoStart = !L.now; // 前に開いて再生したものに戻ったときは、止めたまま
    L.stage = 'edit'; render();
  }
  /** 一覧に戻る */
  function backToList() {
    saveCaption(false);
    L.playing = false; if (L.player) L.player.pause();
    L.stage = 'list'; render();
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
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') fin(true); if (e.key === 'Escape') fin(false); });
    inp.addEventListener('blur', () => fin(true));
  }
  function removeClip(rowId, cid) {
    const pl = curPl(); const before = { rows: plRows(pl), items: [...(pl.items || [])] };
    if (L.now && L.now.cid === cid) { L.playing = false; L.player.pause(); L.now = null; }
    L.sel = null;
    editRows((rows) => { const r = rows.find((x) => x.id === rowId); r.items = r.items.filter((x) => x !== cid); });
    const c = get('clips', cid);
    toast(`「${c ? clipTitle(c) : 'クリップ'}」をプレイリストから外しました`, '', 6000, ['元に戻す', () => { if (get('playlists', pl.id)) { savePlRows(pl.id, before.rows); toast('元に戻しました'); } }]);
  }

  async function exportPl(pl) {
    const s = S.db.settings;
    const q = queue();
    const nTitle = new Set(q.filter((x) => x.row.showTitle).map((x) => x.rowId)).size;
    const nCap = q.filter((x) => (get('clips', x.cid).note || '').trim()).length;
    const direct = !window.KFR_WEB || await api.canConvert();
    const r = await modal('1本の動画に書き出し', `
      <div class="row2">
        <label class="fld"><span>解像度</span><select name="preset">${['1080p', '720p', '480p'].map((p) => `<option${p === s.exportPreset ? ' selected' : ''}>${p}</option>`).join('')}</select></label>
        <label class="fld"><span>クリップ間の黒画面</span><select name="gap">${[0, 0.5, 1, 2].map((g) => `<option value="${g}"${g === s.gapSeconds ? ' selected' : ''}>${g ? g + '秒' : 'なし'}</option>`).join('')}</select></label>
      </div>
      <label class="ck"><input type="checkbox" name="telop" ${nTitle || nCap ? 'checked' : 'disabled'} ${S.font ? '' : 'disabled'}> テロップを入れる（Aa を付けた行の「#番号 行名」${nTitle}行・キャプション ${nCap}本）</label>
      <label class="ck"><input type="checkbox" name="burn" ${s.burnTitle ? 'checked' : ''} ${S.font ? '' : 'disabled'}> 各クリップの最初の3秒にクリップのタイトルを表示（テロップを入れるクリップは除く）</label>
      <p class="muted small">${window.KFR_WEB && direct ? '元の試合映像から直接書き出します。終わるまでこの画面を開いたままにしてください。' : window.KFR_WEB ? '<b>このブラウザでは、再生しながら録画して書き出します。</b>再生と同じ時間がかかるので、終わるまでこの画面を開いたままにしてください（ほかのタブにすると止まります）。できた動画はブラウザのダウンロードに保存されます。' : '元の試合映像から直接書き出すので、画質は落ちません。'}${q.length}本・${fmtTime(q.reduce((t, x) => { const c = get('clips', x.cid); return t + c.end - c.start; }, 0))}</p>`,
    [['cancel', 'キャンセル', 'sec'], ['ok', window.KFR_WEB && !KFR_WEB.canPick() ? '書き出す' : '書き出し先を選ぶ…', '']]);
    if (r.act !== 'ok') return;
    if (!q.length) return toast('書き出すクリップがありません');
    const opts = { exportPreset: r.vals.preset, gapSeconds: parseFloat(r.vals.gap) || 0, burnTitle: !!r.vals.burn };
    setSetting(opts);
    const out = await api.pickSave(pl.name);
    if (!out) return;
    const jobId = startJob('プレイリスト書き出し');
    try {
      const items = clipItems(q.map((x) => x.cid));
      if (r.vals.telop) items.forEach((it, i) => {
        const x = q[i]; const cap = (get('clips', x.cid).note || '').trim();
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
    if (t.closest('#plNew')) {
      const name = await promptBox('新しいプレイリスト', '名前', `プレイリスト ${S.db.playlists.length + 1}`);
      if (name) { const [p] = put('playlists', { name, items: [], rows: [{ id: rid(), name: '1', color: '', items: [], showTitle: false }], visibility: defaultVisibility(), createdAt: Date.now(), updatedAt: Date.now() }); openPl(p.id); }
      return;
    }
    const plb = t.closest('[data-openpl]');
    if (plb) { openPl(plb.dataset.openpl); return; }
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
      editRows((rows) => { const i = rows.findIndex((x) => x.id === rowId); rows.splice(i, 1); if (!rows.length) rows.push({ id: rid(), name: '1', color: '', items: [], showTitle: false }); });
      toast(`行「${r.name}」を削除しました（クリップ ${r.items.length}本はプレイリストから外れます。クリップ自体は消えません）`, '', 7000, ['元に戻す', () => { if (get('playlists', pl.id)) { savePlRows(pl.id, rows0); toast('元に戻しました'); } }]);
    }
    if (act === 'prev') { if (L.now) step(-1); else playAll(); }
    if (act === 'next') { if (L.now) step(1); else playAll(); }
    if (act === 'toggle') toggle();
    if (act === 'b5' && L.player) L.player.scrubBy(-5, { clampToRange: true });
    if (act === 'f5' && L.player) L.player.scrubBy(5, { clampToRange: true });
    if (act === 'export') exportPl(pl);
    if (act === 'delpl') {
      if (!deletable('playlists', [pl.id]).length) return;
      if (await confirmBox(`「${pl.name}」を削除しますか？`, 'プレイリストだけを削除します。クリップは消えません。')) { L.now = null; L.stage = 'list'; del('playlists', [pl.id]); render(); }
    }
  }
  function onDbl(e) { const n = e.target.closest('.prow[data-row] .c-name'); if (n && !n.querySelector('input')) renameRow(n.closest('.prow')); }
  async function onCtx(e) {
    const n = e.target.closest('.prow[data-row] .c-name'); const b = e.target.closest('.blk');
    if (!n && !b) return;
    e.preventDefault();
    const rowId = e.target.closest('.prow').dataset.row;
    if (n) {
      const cur = (plRows(curPl()).find((x) => x.id === rowId) || {}).color || '';
      const v = await popMenu(n, [{ head: '行の色' }, ...ROW_COLORS.map(([c, l]) => ({ label: l, value: 'c:' + c, color: c || undefined, checked: c === cur })), { sep: true }, { label: '名前を変える', value: 'rename' }]);
      if (v === 'rename') renameRow(n.closest('.prow'));
      else if (v && v.startsWith('c:')) editRows((rows) => { rows.find((x) => x.id === rowId).color = v.slice(2); });
      return;
    }
    L.sel = { rowId: rowId, cid: b.dataset.cid }; $$('#plRows .blk').forEach((x) => x.classList.toggle('sel', x === b));
    const rows = plRows(curPl());
    const v = await popMenu(b, [{ label: '再生', value: 'play' }, { label: 'プレイリストから外す（Delete）', value: 'rm' },
      ...(rows.length > 1 ? [{ sep: true }, { head: '別の行へ移す' }, ...rows.filter((r) => r.id !== rowId).map((r) => ({ label: `#${rows.indexOf(r) + 1} ${r.name}`, value: 'mv:' + r.id }))] : [])]);
    if (v === 'play') playItem(rowId, b.dataset.cid);
    if (v === 'rm') removeClip(rowId, b.dataset.cid);
    if (v && v.startsWith('mv:')) editRows((rs) => { const cid = b.dataset.cid; rs.find((x) => x.id === rowId).items = rs.find((x) => x.id === rowId).items.filter((x) => x !== cid); rs.find((x) => x.id === v.slice(3)).items.push(cid); if (L.now && L.now.cid === cid) L.now.rowId = v.slice(3); });
  }

  function onKey(e) {
    if (L.stage !== 'edit' || !L.player) return;
    if (e.key === 'Escape' && !$('.pop')) { e.preventDefault(); backToList(); return; }
    const c = comboOf(e);
    if ((c === 'Tab' || c === 'Shift+Tab') && L.now) { e.preventDefault(); step(c === 'Tab' ? 1 : -1); return; } // 再生中でないときは、ふつうの Tab
    if ((c === 'Delete' || c === 'Backspace') && L.sel) { e.preventDefault(); removeClip(L.sel.rowId, L.sel.cid); return; }
    if ((c === ' ' || c === 'ArrowUp' || c === 'ArrowDown') && !L.now) { e.preventDefault(); if (!e.repeat) playAll(); return; }
    handlePlayerKey(e, L.player, { onToggle: toggle, keepRange: true });
  }

  onChange((w) => { if (S.tab === 'playlists' && ['playlists', 'clips', 'games', 'codes', 'labels'].includes(w)) render(); });

  return { show: render, hide: () => { if (L.player) L.player.pause(); L.playing = false; }, onKey, open: (id) => { if (L.cur !== id) { L.cur = id; L.now = null; L.sel = null; } L.autoStart = !L.now; L.stage = 'edit'; } };
})();

/* kfr-build:2.9.0-web-20261226-122111 */

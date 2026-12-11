'use strict';
/* プレイリストタブ: クリップを並べて通し再生・1本の動画に書き出し・FILM ROOM へ送る */

S.views.playlists = (() => {
  const el = $('#tab-playlists');
  const L = { cur: null, built: false, player: null, qi: -1, playing: false, dragId: null, owner: '' };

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
    el.addEventListener('change', (e) => {
      if (e.target.id === 'plName') { const v = e.target.value.trim(); if (v) put('playlists', { id: L.cur, name: v, updatedAt: Date.now() }); }
      if (e.target.id === 'plOwner') { L.owner = e.target.value; render(); }
      if (e.target.id === 'plVis') {
        const pl = get('playlists', L.cur); const v = e.target.value;
        put('playlists', { id: L.cur, visibility: v, updatedAt: Date.now() });
        const priv = v === 'all' && pl ? (pl.items || []).filter((id) => isPrivate(get('clips', id))).length : 0;
        visToast(v, 'プレイリストを');
        if (priv) toast(`中の「自分だけ」のクリップ ${priv}本は、他のメンバーには表示されません`, '', 7000);
        e.target.title = visHelp(v);
      }
    });
    // 並べ替え（ドラッグ＆ドロップ）
    el.addEventListener('dragstart', (e) => { const r = e.target.closest('[data-pi]'); if (r) { L.dragId = r.dataset.pi; e.dataTransfer.effectAllowed = 'move'; r.classList.add('dragging'); } });
    el.addEventListener('dragend', (e) => { const r = e.target.closest('[data-pi]'); if (r) r.classList.remove('dragging'); L.dragId = null; $$('.pitem.over', el).forEach((x) => x.classList.remove('over')); });
    el.addEventListener('dragover', (e) => { const r = e.target.closest('[data-pi]'); if (r && L.dragId) { e.preventDefault(); e.stopPropagation(); $$('.pitem.over', el).forEach((x) => x.classList.remove('over')); r.classList.add('over'); } });
    el.addEventListener('drop', (e) => {
      const r = e.target.closest('[data-pi]');
      if (!r || !L.dragId) return;
      e.preventDefault(); e.stopPropagation();
      const pl = get('playlists', L.cur);
      const items = [...pl.items];
      const from = +L.dragId, to = +r.dataset.pi;
      const [m] = items.splice(from, 1);
      items.splice(to, 0, m);
      const playingId = pl.items[L.qi];
      put('playlists', { id: pl.id, items, updatedAt: Date.now() });
      if (playingId) L.qi = items.indexOf(playingId);
    });
  }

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

  function renderMain() {
    const pl = get('playlists', L.cur);
    const main = $('#plMain');
    if (!pl) {
      if (L.player) { L.player.unload(); L.player = null; }
      main.innerHTML = '<div class="empty big"><h3>プレイリストがありません</h3><p>ミーティングで見せたいクリップを順番に並べて、通しで再生したり1本の動画に書き出したりできます。</p></div>';
      return;
    }
    const items = (pl.items || []).map((id) => get('clips', id)).filter(Boolean);
    const dur = items.reduce((s, c) => s + c.end - c.start, 0);
    if (!$('#plVideo')) {
      main.innerHTML = `
        <div class="plhead">
          <input class="inp title" id="plName">
          <select class="sel sm" id="plVis" title="公開範囲">${Object.entries(VIS).map(([k, n]) => `<option value="${k}">${k === 'private' ? '🔒 ' : ''}${n}</option>`).join('')}</select>
          <span class="muted" id="plStat"></span>
          <div class="hspacer"></div>
          <button class="btn sm" data-a="playall">▶ 通し再生</button>
          <button class="btn sm sec" data-a="export">1本の動画に書き出し</button>
          <button class="btn sm sec" data-a="share">FILM ROOMへ送る</button>
          <button class="btn sm danger" data-a="delpl">削除</button>
          ${viewToggle('playlist')}
        </div>
        <div class="plbody">
          <div class="plplayer">
            <div class="vwrap"><video id="plVideo" preload="auto"></video><div class="vmsg hidden" id="plMsg"></div><div class="plnow" id="plNow"></div></div>
            <div class="pctl"><button data-a="prev">◀ 前</button><button data-a="toggle">再生/停止</button><button data-a="next">次 ▶</button></div>
          </div>
          <div class="plitems" id="plSeq"></div>
        </div>`;
      L.player = new Player($('#plVideo'), { onError: (g) => { const m = $('#plMsg'); m.innerHTML = playErrorHtml(g); m.classList.remove('hidden'); } });
      $('#plVideo').addEventListener('loadeddata', () => $('#plMsg').classList.add('hidden'));
      attachScrub($('#plVideo').parentElement, { getPlayer: () => L.player, clampToRange: true });
    }
    const nm = $('#plName'); if (document.activeElement !== nm) nm.value = pl.name;
    const mine = pl.createdBy === S.me;
    const pv = $('#plVis'); pv.value = pl.visibility || 'all'; pv.disabled = !mine; pv.title = mine ? visHelp(pl.visibility || 'all') : '公開範囲は作った人だけが変えられます';
    const hidden = (pl.items || []).length - items.length; // 「自分だけ」のクリップ（他の人のもの）や削除されたクリップ
    $('#plStat').textContent = `${items.length}本 ・ ${fmtTime(dur)}${hidden ? ` ・ 🔒 表示できないクリップ ${hidden}本（作った人の「自分だけ」か、削除済み）` : ''}`;
    $('#plSeq').classList.toggle('grid', viewMode('playlist') === 'grid');
    syncViewToggle(main, 'playlist');
    $('#plSeq').innerHTML = items.length ? items.map((c, i) => {
      const g = game(c.gameId) || {};
      return `<div class="pitem${i === L.qi ? ' now' : ''}" draggable="true" data-pi="${i}" data-cid="${c.id}">
        <span class="grip">⋮⋮</span><span class="num">${i + 1}</span>
        <img data-clipthumb="${c.id}" alt="">
        <div class="pt"><b>${esc(clipTitle(c))}</b><small>${esc(g.title || '')} ・ ${fmtTime(c.start)} ・ ${fmtDur(c.end - c.start)}</small>${c.note ? `<small class="note">📝 ${esc(c.note)}</small>` : ''}</div>
        <button class="x" data-rm="${i}" title="プレイリストから外す">×</button>
      </div>`;
    }).join('') : '<div class="empty"><p>クリップタブでクリップを選び「プレイリストへ」を押すと、ここに追加されます。</p></div>';
    observeThumbs($('#plSeq'));
  }

  function render() { if (!L.built) build(); renderList(); renderMain(); }

  async function playAt(i) {
    const pl = get('playlists', L.cur); if (!pl) return;
    const items = (pl.items || []).filter((id) => get('clips', id));
    if (i < 0 || i >= items.length) { L.qi = -1; L.playing = false; $('#plNow').textContent = ''; renderMain(); return; }
    L.qi = i; L.playing = true;
    const c = get('clips', items[i]);
    $$('#plSeq .pitem').forEach((r) => r.classList.toggle('now', +r.dataset.pi === i));
    $('#plNow').innerHTML = `<b>${i + 1}/${items.length}</b> ${esc(clipTitle(c))}`;
    await L.player.playRange(c.gameId, c.start, c.end, { loop: false, onEnd: () => { if (L.playing) playAt(L.qi + 1); } });
  }

  async function exportPl(pl) {
    const s = S.db.settings;
    const r = await modal('1本の動画に書き出し', `
      <div class="row2">
        <label class="fld"><span>解像度</span><select name="preset">${['1080p', '720p', '480p'].map((p) => `<option${p === s.exportPreset ? ' selected' : ''}>${p}</option>`).join('')}</select></label>
        <label class="fld"><span>クリップ間の黒画面</span><select name="gap">${[0, 0.5, 1, 2].map((g) => `<option value="${g}"${g === s.gapSeconds ? ' selected' : ''}>${g ? g + '秒' : 'なし'}</option>`).join('')}</select></label>
      </div>
      <label class="ck"><input type="checkbox" name="burn" ${s.burnTitle ? 'checked' : ''} ${S.font ? '' : 'disabled'}> 各クリップの最初の3秒にタイトルを表示</label>
      <p class="muted small">元の試合映像から直接書き出すので、画質は落ちません。長さ ${fmtTime((pl.items || []).reduce((t, id) => { const c = get('clips', id); return t + (c ? c.end - c.start : 0); }, 0))}</p>`,
    [['cancel', 'キャンセル', 'sec'], ['ok', '書き出し先を選ぶ…', '']]);
    if (r.act !== 'ok') return;
    const opts = { exportPreset: r.vals.preset, gapSeconds: parseFloat(r.vals.gap) || 0, burnTitle: !!r.vals.burn };
    setSetting(opts);
    const out = await api.pickSave(pl.name);
    if (!out) return;
    try {
      const res = await api.exportPlaylist({ items: clipItems((pl.items || []).filter((id) => get('clips', id))), name: pl.name, output: out, preset: opts.exportPreset, gapSeconds: opts.gapSeconds, burnTitle: opts.burnTitle, jobId: startJob('プレイリスト書き出し') });
      toast(`書き出しました（${fmtSize(res.size)}）`);
      api.reveal(res.output);
    } catch (e) { jobError(e); }
  }

  async function onClick(e) {
    const t = e.target;
    if (t.closest('#plNew')) {
      const name = await promptBox('新しいプレイリスト', '名前', `プレイリスト ${S.db.playlists.length + 1}`);
      if (name) { const [p] = put('playlists', { name, items: [], visibility: defaultVisibility(), createdAt: Date.now(), updatedAt: Date.now() }); L.cur = p.id; L.qi = -1; render(); }
      return;
    }
    const plb = t.closest('[data-pl]');
    if (plb) { if (L.cur !== plb.dataset.pl) { L.cur = plb.dataset.pl; L.qi = -1; L.playing = false; if (L.player) L.player.pause(); } render(); return; }
    const rm = t.closest('[data-rm]');
    if (rm) {
      // 番号は「表示しているクリップ」の順番なので、クリップの ID で外す（表示できないクリップがあってもずれないように）
      const pl = get('playlists', L.cur); const i = +rm.dataset.rm;
      const cid = rm.closest('[data-cid]').dataset.cid;
      const before = [...pl.items];
      const items = before.filter((x) => x !== cid);
      if (L.qi === i) { L.playing = false; L.player.pause(); L.qi = -1; } else if (L.qi > i) L.qi--;
      put('playlists', { id: pl.id, items, updatedAt: Date.now() });
      const c = get('clips', cid);
      toast(`「${c ? clipTitle(c) : 'クリップ'}」をプレイリストから外しました`, '', 6000, ['元に戻す', () => { if (get('playlists', pl.id)) { put('playlists', { id: pl.id, items: before, updatedAt: Date.now() }); toast('元に戻しました'); } }]);
      return;
    }
    const row = t.closest('.pitem'); if (row) return playAt(+row.dataset.pi);
    const a = t.closest('[data-a]'); if (!a) return;
    const pl = get('playlists', L.cur); if (!pl) return;
    if (a.dataset.a === 'playall') playAt(0);
    if (a.dataset.a === 'prev') playAt(Math.max(0, L.qi - 1));
    if (a.dataset.a === 'next') playAt(L.qi + 1);
    if (a.dataset.a === 'toggle') { if (L.qi < 0) playAt(0); else L.player.toggle(); }
    if (a.dataset.a === 'export') exportPl(pl);
    if (a.dataset.a === 'share') shareClips((pl.items || []).filter((id) => get('clips', id)));
    if (a.dataset.a === 'delpl') {
      if (!deletable('playlists', [pl.id]).length) return;
      if (await confirmBox(`「${pl.name}」を削除しますか？`, 'プレイリストだけを削除します。クリップは消えません。')) { L.qi = -1; del('playlists', [pl.id]); }
    }
  }

  function onKey(e) {
    if (!L.player) return;
    const c = comboOf(e);
    const toggle = () => { if (L.qi < 0) playAt(0); else L.player.toggle(); };
    if ((c === 'Tab' || c === 'Shift+Tab') && L.qi >= 0) { e.preventDefault(); playAt(c === 'Tab' ? L.qi + 1 : Math.max(0, L.qi - 1)); return; } // 再生中でないときは、ふつうの Tab
    if ((c === ' ' || c === 'ArrowUp' || c === 'ArrowDown') && L.qi < 0) { e.preventDefault(); playAt(0); return; }
    handlePlayerKey(e, L.player, { onToggle: toggle, keepRange: true });
  }

  onChange((w) => { if (S.tab === 'playlists' && ['playlists', 'clips', 'games', 'codes', 'labels'].includes(w)) render(); });

  return { show: render, hide: () => { if (L.player) L.player.pause(); L.playing = false; }, onKey, open: (id) => { L.cur = id; L.qi = -1; } };
})();

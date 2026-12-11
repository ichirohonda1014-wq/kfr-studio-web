'use strict';
/* クリップタブ: 全試合のクリップ一覧・絞り込み・ラベル一括編集・プレイリスト追加・書き出し・共有 */

S.views.clips = (() => {
  const el = $('#tab-clips');
  const C = {
    games: new Set(), codes: new Set(), labels: new Set(), periods: new Set(), teams: new Set(), owners: new Set(), vis: '', q: '', sort: 'new',
    sel: new Set(), anchor: null, queue: [], qi: -1, player: null, built: false, rate: 1, loop: false, auto: true,
  };

  function build() {
    el.innerHTML = `
      <div class="cl">
        <aside class="cl-filter" id="clFilter"></aside>
        <div class="vsplit" id="clVSplit1" title="ドラッグで幅を変える（ダブルクリックで元に戻す）"></div>
        <div class="cl-main">
          <div class="cl-bar">
            <input type="search" class="inp" id="clQ" placeholder="タイトル・ラベル・メモ・試合名で検索">
            <select class="sel" id="clSort">
              <option value="new">新しい順</option><option value="game">試合・時間順</option><option value="title">タイトル順</option><option value="dur">長い順</option>
            </select>
            <button class="btn" id="clUpload" title="短い動画をクリップとしてそのまま追加">＋ クリップをアップロード</button>
          </div>
          <div class="cl-acts" id="clActs"></div>
          <div class="cgrid" id="clGrid"></div>
        </div>
        <div class="vsplit" id="clVSplit2" title="ドラッグで幅を変える（ダブルクリックで元に戻す）"></div>
        <aside class="cl-prev">
          <div class="vwrap sm"><video id="clVideo" preload="auto"></video><div class="vmsg hidden" id="clMsg"></div></div>
          <div class="pctl">
            <button data-p="prev" title="前のクリップ (⇧Tab)">◀ 前</button>
            ${[0.25, 0.5, 1].map((r) => `<button data-rate="${r}">${r === 1 ? '通常' : r + 'x'}</button>`).join('')}
            <button data-p="back" title="3秒戻る (←)">↺3秒</button>
            <button data-p="loop">ループ</button>
            <button data-p="next" title="次のクリップ (Tab)">次 ▶</button>
            <button data-p="zoom" title="拡大表示 (F)">⤢ 拡大</button>
          </div>
          <div class="pinfo" id="clInfo"><p class="muted small">クリップをクリックすると、ここで再生します。</p></div>
        </aside>
      </div>`;
    C.player = new Player($('#clVideo'), { onError: (g) => { const m = $('#clMsg'); m.innerHTML = playErrorHtml(g); m.classList.remove('hidden'); } });
    $('#clVideo').addEventListener('loadeddata', () => $('#clMsg').classList.add('hidden'));
    $('#clVideo').addEventListener('click', () => C.player.toggle());
    attachScrub($('#clVideo').parentElement, { getPlayer: () => C.player, clampToRange: true });
    bind();
    C.built = true;
    attachSplitter($('#clVSplit1'), $('#clFilter'), { key: 'kfr.split.clFilter', min: 180, max: () => 460 });
    attachSplitter($('#clVSplit2'), $('#tab-clips .cl-prev'), { key: 'kfr.split.clPrev', dir: -1, min: 300, max: () => innerWidth - 760 });
  }

  // ---------------------------------------------------------------- 絞り込み
  function matches(c) {
    if (C.games.size && !C.games.has(c.gameId) && !(C.games.has('__single') && isSingle(game(c.gameId)))) return false;
    if (C.codes.size && !C.codes.has(c.codeId || '')) return false;
    if (C.periods.size && !C.periods.has(c.period || '')) return false;
    if (C.teams.size && !C.teams.has(clipTeam(c))) return false;
    if (C.owners.size && !C.owners.has(c.createdBy || '')) return false;
    if (C.vis && (c.visibility || 'all') !== C.vis) return false;
    if (C.labels.size) { const ls = c.labels || []; for (const l of C.labels) if (!ls.includes(l)) return false; }
    if (C.q) {
      const g = game(c.gameId) || {};
      const hay = [clipTitle(c), c.note, g.title, g.opponent, clipTeam(c), (code(c.codeId) || {}).name, c.period, ...(c.labels || []).map((id) => (label(id) || {}).name)].join(' ').toLowerCase();
      for (const w of C.q.toLowerCase().split(/\s+/).filter(Boolean)) if (!hay.includes(w)) return false;
    }
    return true;
  }
  function list() {
    const L = S.db.clips.filter(matches);
    const gd = (c) => (game(c.gameId) || {}).date || '';
    L.sort((a, b) => ({
      new: () => (b.createdAt || 0) - (a.createdAt || 0),
      game: () => gd(b).localeCompare(gd(a)) || String(a.gameId).localeCompare(String(b.gameId)) || a.start - b.start,
      title: () => clipTitle(a).localeCompare(clipTitle(b), 'ja', { numeric: true }), // 数字は大きさで（#2 → #10、#1-2 → #1-10）
      dur: () => (b.end - b.start) - (a.end - a.start),
    }[C.sort])());
    return L;
  }

  function renderFilter() {
    const cnt = (fn) => S.db.clips.filter(fn).length;
    const chip = (on, attr, label, color, n) => `<button class="fchip${on ? ' on' : ''}" ${attr}>${color ? `<i class="dot" style="background:${esc(color)}"></i>` : ''}${esc(label)}<small>${n}</small></button>`;
    const games = realGames().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const nSingle = S.db.clips.filter((c) => isSingle(game(c.gameId))).length;
    const groups = sorted('labelGroups');
    const any = C.games.size || C.codes.size || C.labels.size || C.periods.size || C.teams.size || C.owners.size || C.vis || C.q;
    const owners = [...new Set(S.db.clips.map((c) => c.createdBy || ''))].sort((a, b) => (a === S.me ? -1 : b === S.me ? 1 : userName(a).localeCompare(userName(b), 'ja')));
    const teams = [...new Set(S.db.clips.map(clipTeam).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ja'));
    $('#clFilter').innerHTML = `
      <div class="fh">絞り込み${any ? '<button class="link" data-clear>クリア</button>' : ''}</div>
      <div class="fsec"><div class="fl">公開範囲</div>${[['', 'すべて'], ['all', '全員に公開'], ['private', '🔒 自分だけ']].map(([v, n]) => chip(C.vis === v, `data-fv="${v}"`, n, null, v ? cnt((c) => (c.visibility || 'all') === v) : S.db.clips.length)).join('')}</div>
      <div class="fsec"><div class="fl">作成者</div>${owners.map((o) => chip(C.owners.has(o), `data-fo="${esc(o)}"`, o === S.me ? '自分' : userName(o) || '不明', null, cnt((c) => (c.createdBy || '') === o))).join('')}</div>
      <div class="fsec"><div class="fl">試合</div>${games.map((g) => chip(C.games.has(g.id), `data-fg="${g.id}"`, `${g.date ? g.date.slice(5).replace('-', '/') + ' ' : ''}${g.title}`, null, cnt((c) => c.gameId === g.id))).join('')}${nSingle ? chip(C.games.has('__single'), 'data-fg="__single"', 'アップロードしたクリップ', null, nSingle) : ''}${games.length || nSingle ? '' : '<p class="muted small">なし</p>'}</div>
      <div class="fsec"><div class="fl">コード</div>${sorted('codes').map((x) => chip(C.codes.has(x.id), `data-fc="${x.id}"`, x.name, x.color, cnt((c) => c.codeId === x.id))).join('')}
        ${S.db.clips.some((c) => !c.codeId) ? chip(C.codes.has(''), 'data-fc=""', '（コードなし）', '#6E7891', cnt((c) => !c.codeId)) : ''}</div>
      ${teams.length ? `<div class="fsec"><div class="fl">チーム</div>${teams.map((t) => chip(C.teams.has(t), `data-ft="${esc(t)}"`, t, null, cnt((c) => clipTeam(c) === t))).join('')}</div>` : ''}
      <div class="fsec"><div class="fl">期</div>${['1Q', '2Q', '3Q', '4Q', 'OT'].map((p) => chip(C.periods.has(p), `data-fp="${p}"`, p, null, cnt((c) => c.period === p))).join('')}</div>
      ${groups.map((g) => {
        const ls = S.db.labels.filter((l) => l.groupId === g.id).sort(byOrder);
        return ls.length ? `<div class="fsec"><div class="fl">${esc(g.name)}</div>${ls.map((l) => chip(C.labels.has(l.id), `data-fl="${l.id}"`, l.name, g.color, cnt((c) => (c.labels || []).includes(l.id)))).join('')}</div>` : '';
      }).join('')}
      <p class="muted small">コード・試合・チーム・期は「どれか」、ラベルは「すべて」に一致するクリップを表示します。</p>`;
  }

  function renderActs(L) {
    const n = C.sel.size;
    $('#clActs').innerHTML = n ? `
      <b>${n}本を選択中</b>
      <button class="btn sm" data-a="play">▶ 再生</button>
      <button class="btn sm sec" data-a="pl">プレイリストへ</button>
      <button class="btn sm sec" data-a="label">ラベル</button>
      <button class="btn sm sec" data-a="vis">公開範囲</button>
      <button class="btn sm sec" data-a="edit">情報を編集</button>
      <button class="btn sm sec" data-a="share">FILM ROOMへ送る</button>
      <button class="btn sm sec" data-a="export">mp4で書き出し</button>
      ${n === 1 ? '<button class="btn sm sec" data-a="analyze">分析で開く</button>' : ''}
      <button class="btn sm danger" data-a="del">削除</button>
      <div class="hspacer"></div><button class="link" data-a="none">選択解除</button>` : `
      <span class="muted">${L.length}本のクリップ ・ 合計 ${fmtTime(L.reduce((s, c) => s + c.end - c.start, 0))}</span>
      <div class="hspacer"></div>${L.length ? '<button class="link" data-a="all">すべて選択 (⌘A)</button>' : ''}`;
  }

  /** リスト表示の1行 */
  function row(c) {
    const g = game(c.gameId) || {};
    const ls = (c.labels || []).map(label).filter(Boolean);
    const playing = C.queue[C.qi] === c.id;
    return `<div class="ccard lrow${C.sel.has(c.id) ? ' sel' : ''}${playing ? ' playing' : ''}" data-cid="${c.id}">
      <div class="cthumb"><img data-clipthumb="${c.id}" alt=""></div>
      <i class="dot" style="background:${esc(clipColor(c))}"></i>
      <div class="ct2"><b>${lockIcon(c)}${esc(clipTitle(c))}</b><small>${esc(gameLabel(g))} ・ ${esc(c.createdBy === S.me ? '自分' : userName(c.createdBy))}</small></div>
      <span class="small">${esc(clipTeam(c))}</span>
      <span>${esc(c.period || '')}</span>
      <span class="mono">${fmtTime(c.start)}</span>
      <span class="mono">${fmtDur(c.end - c.start)}</span>
      <div class="tags">${ls.slice(0, 5).map((l) => `<span>${esc(l.name)}</span>`).join('')}${ls.length > 5 ? `<span>+${ls.length - 5}</span>` : ''}</div>
      <span class="small">${c.note ? '📝 ' : ''}${c.sharedAt ? '<b class="bdg ok">FILM ROOM済</b>' : ''}</span>
    </div>`;
  }

  function render() {
    if (!C.built) build();
    for (const id of [...C.sel]) if (!get('clips', id)) C.sel.delete(id);
    const L = list();
    C.visible = L.map((c) => c.id);
    renderFilter();
    renderActs(L);
    const grid = $('#clGrid');
    const st = grid.scrollTop;
    grid.classList.add('list'); // カード表示はなくした（利用者の指定）。いつもリスト表示
    grid.innerHTML = L.length ? ('<div class="lhead"><span></span><span></span><span>タイトル・試合</span><span>チーム</span><span>期</span><span>位置</span><span>長さ</span><span>ラベル</span><span></span></div>' + L.map(row).join('')) :
      `<div class="empty"><h3>${S.db.clips.length ? '該当するクリップがありません' : 'まだクリップがありません'}</h3><p>${S.db.clips.length ? '絞り込み条件を減らしてください。' : '「分析」タブで試合を再生しながらコードボタンを押すと、クリップが作られます。'}</p></div>`;
    grid.scrollTop = st;
    observeThumbs(grid);
    $('#clSort').value = C.sort;
  }


  // ---------------------------------------------------------------- 拡大表示（映像とキャプションを一緒に大きく）
  function openZoom(id) {
    const ids = C.visible && C.visible.includes(id) ? C.visible : [id];
    if (C.player) C.player.pause();
    const ov = document.createElement('div');
    ov.className = 'zoomv';
    ov.innerHTML = `
      <div class="zv-main">
        <div class="vwrap zv-video"><video preload="auto"></video><div class="vmsg hidden"></div></div>
        <div class="pctl zv-ctl">
          <button data-z="prev" title="前のクリップ (⇧Tab)">◀ 前</button>
          ${[0.25, 0.5, 1].map((r) => `<button data-zrate="${r}">${r === 1 ? '通常' : r + 'x'}</button>`).join('')}
          <button data-z="back" title="3秒戻る">↺3秒</button>
          <button data-z="loop">ループ</button>
          <button data-z="next" title="次のクリップ (Tab)">次 ▶</button>
        </div>
      </div>
      <aside class="zv-info"></aside>
      <button class="x zv-close" data-z="close" title="閉じる (Esc)">×</button>`;
    document.body.appendChild(ov);
    const v = ov.querySelector('video');
    const P = new Player(v, { onError: (g) => { const m = ov.querySelector('.vmsg'); m.innerHTML = playErrorHtml(g); m.classList.remove('hidden'); } });
    v.addEventListener('loadeddata', () => ov.querySelector('.vmsg').classList.add('hidden'));
    v.addEventListener('click', () => P.toggle());
    attachScrub(ov.querySelector('.zv-video'), { getPlayer: () => P, clampToRange: true });
    C.zoom = { ov, P, ids, i: Math.max(0, ids.indexOf(id)), rate: C.rate, loop: C.loop };
    zoomPlay();
    ov.addEventListener('click', async (e) => {
      const op = e.target.closest('[data-openpl]');
      if (op) { closeZoom(); S.views.playlists.open(op.dataset.openpl); setTab('playlists'); return; }
      const b = e.target.closest('[data-z],[data-zrate],[data-zact]'); if (!b) return;
      const Z = C.zoom;
      if (b.dataset.zrate) { Z.rate = +b.dataset.zrate; Z.P.rate(Z.rate); return zoomInfo(); }
      const z = b.dataset.z, a = b.dataset.zact, c = get('clips', Z.ids[Z.i]);
      if (z === 'close') return closeZoom();
      if (z === 'prev') return zoomStep(-1);
      if (z === 'next') return zoomStep(1);
      if (z === 'back') { Z.P.v.currentTime = Math.max(c ? c.start : 0, Z.P.time - 3); return; }
      if (z === 'loop') { Z.loop = !Z.loop; Z.P.loop = Z.loop; return zoomInfo(); }
      if (!c) return;
      if (a === 'labels') { await labelPicker(b, [c.id]); return zoomInfo(); }
      if (a === 'edit') { await clipEditor({ ids: [c.id] }); return zoomInfo(); }
      if (a === 'pl') return addToPlaylistMenu(b, [c.id]);
      if (a === 'share') { closeZoom(); return shareClips([c.id]); }
    });
  }
  async function zoomPlay() {
    const Z = C.zoom; if (!Z) return;
    const c = get('clips', Z.ids[Z.i]);
    zoomInfo();
    if (!c) return;
    Z.P.rate(Z.rate);
    await Z.P.playRange(c.gameId, c.start, c.end, { loop: Z.loop, onEnd: () => { if (C.auto && Z.i < Z.ids.length - 1) zoomStep(1); } });
    Z.P.rate(Z.rate);
  }
  function zoomStep(d) { const Z = C.zoom; const n = clamp(Z.i + d, 0, Z.ids.length - 1); if (n !== Z.i) { Z.i = n; zoomPlay(); } }
  /** このクリップが入っているプレイリスト（押すとそのプレイリストを開く） */
  function clipPlaylistsHTML(cid) {
    const pls = S.db.playlists.filter((p) => (p.items || []).includes(cid));
    if (!pls.length) return '<em class="muted small">まだどのプレイリストにも入っていません</em>';
    return pls.map((p) => {
      const rows = typeof plRows === 'function' ? plRows(p) : [];
      const i = rows.findIndex((r) => r.items.includes(cid));
      return `<button class="zv-pl" data-openpl="${p.id}" title="このプレイリストを開く">${lockIcon(p)}${esc(p.name)}${i >= 0 && rows.length > 1 ? `<small>#${i + 1} ${esc(rows[i].name || '')}</small>` : ''}</button>`;
    }).join('');
  }
  function zoomInfo() {
    const Z = C.zoom; if (!Z) return;
    const c = get('clips', Z.ids[Z.i]);
    const box = Z.ov.querySelector('.zv-info');
    if (!c) { box.innerHTML = '<p class="muted">このクリップは削除されました</p>'; return; }
    const g = game(c.gameId) || {};
    const ls = (c.labels || []).map(label).filter(Boolean);
    const cd = code(c.codeId);
    box.innerHTML = `
      <div class="muted small">${Z.i + 1} / ${Z.ids.length}</div>
      <h2>${lockIcon(c)}${esc(clipTitle(c))}</h2>
      <div class="zv-meta">
        ${cd ? `<div><span>コード</span><b><i class="dot" style="background:${esc(cd.color)}"></i> ${esc(cd.name)}</b></div>` : ''}
        ${clipTeam(c) ? `<div><span>チーム</span><b>${esc(clipTeam(c))}</b></div>` : ''}
        <div><span>試合</span><b>${esc(gameLabel(g))}${g.opponent && !isSingle(g) ? ' vs ' + esc(g.opponent) : ''}</b></div>
        <div><span>位置</span><b>${[c.period, isSingle(g) ? '' : fmtTime(c.start) + '〜' + fmtTime(c.end), fmtDur(c.end - c.start)].filter(Boolean).map(esc).join(' ・ ')}</b></div>
        <div><span>作成</span><b>${esc(c.createdBy === S.me ? '自分' : userName(c.createdBy))} ・ ${VIS[c.visibility || 'all']}</b></div>
        <div><span>プレイリスト</span><b class="zv-pls">${clipPlaylistsHTML(c.id)}</b></div>
      </div>
      <div class="tags zv-tags">${ls.map((l) => `<span>${esc(l.name)}</span>`).join('') || '<em class="muted small">ラベルなし</em>'}</div>
      ${c.note ? `<div class="coach"><b>COACH'S POINT</b>${esc(c.note)}</div>` : ''}
      <div class="zv-acts">
        <button class="btn sm sec" data-zact="labels">ラベルを編集</button>
        <button class="btn sm sec" data-zact="edit">情報を編集</button>
        <button class="btn sm sec" data-zact="pl">プレイリストへ</button>
        <button class="btn sm sec" data-zact="share">FILM ROOMへ</button>
      </div>
      <p class="muted small">Space 再生・停止 ／ Tab・⇧Tab 次・前 ／ 2本指で横に動かすと前後 ／ Esc 閉じる</p>`;
    $$('[data-zrate]', Z.ov).forEach((b) => b.classList.toggle('on', +b.dataset.zrate === Z.rate));
    const lp = Z.ov.querySelector('[data-z="loop"]'); if (lp) lp.classList.toggle('on', Z.loop);
  }
  function closeZoom() { const Z = C.zoom; if (!Z) return; Z.P.unload(); Z.ov.remove(); C.zoom = null; }
  function zoomKey(e) {
    const c = comboOf(e);
    if (c === 'Escape' || c === 'f') { e.preventDefault(); return closeZoom(); }
    if (c === 'Tab' || c === 'Shift+Tab') { e.preventDefault(); return zoomStep(c === 'Tab' ? 1 : -1); }
    if (c === 'Meta+e') { e.preventDefault(); const id = C.zoom.ids[C.zoom.i]; return labelPicker(C.zoom.ov.querySelector('[data-zact=labels]'), [id]).then(zoomInfo); }
    handlePlayerKey(e, C.zoom.P, { keepRange: true });
  }

  // ---------------------------------------------------------------- クリップの情報（アップロード時・あとから編集）
  /**
   * opts.ids: 編集するクリップ / opts.create: アップロードするファイル（probe の結果）
   * アップロードのときは入力した値を返す。編集のときはその場で保存する。
   */
  async function clipEditor(opts) {
    const clips = (opts.ids || []).map((id) => get('clips', id)).filter(Boolean);
    const create = opts.create || null;
    const many = !create && clips.length > 1;
    const one = !create && clips.length === 1 ? clips[0] : null;
    const KEEP = '__keep';
    const same = (f) => (clips.length && clips.every((c) => (c[f] || '') === (clips[0][f] || '')) ? clips[0][f] || '' : KEEP);
    const cur = { codeId: create ? '' : same('codeId'), teamId: create ? '' : same('teamId'), period: create ? '' : same('period'), visibility: create ? defaultVisibility() : same('visibility') || 'all' };
    const keepOpt = (v) => (many ? `<option value="${KEEP}"${v === KEEP ? ' selected' : ''}>（変更しない）</option>` : '');
    const codeOpts = codeLists().map((l) => `<optgroup label="${esc(l.name)}">${listCodes(l.id).map((c) => `<option value="${c.id}"${cur.codeId === c.id ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</optgroup>`).join('');
    const mine = create || clips.every((c) => c.createdBy === S.me);
    const labelsOf = new Set(one ? one.labels || [] : []);
    const groups = sorted('labelGroups').map((g) => [g, S.db.labels.filter((l) => l.groupId === g.id).sort(byOrder)]).filter(([, ls]) => ls.length);
    const r = await modal(create ? `クリップをアップロード（${create.length}本）` : many ? `${clips.length}本のクリップの情報` : 'クリップの情報', `
      ${create ? `<div class="fld"><span>タイトル</span>${create.map((it, i) => `<input type="text" name="title${i}" value="${esc(it.title)}" style="margin-bottom:4px">`).join('')}</div>` : ''}
      ${one ? `<label class="fld"><span>タイトル（空欄ならコードとラベルから自動）</span><input type="text" name="title" value="${esc(one.title || '')}" placeholder="${esc(clipTitle({ ...one, title: '' }))}"></label>` : ''}
      <div class="row2">
        <label class="fld"><span>コード</span><select name="codeId">${keepOpt(cur.codeId)}<option value=""${cur.codeId === '' ? ' selected' : ''}>（コードなし）</option>${codeOpts}</select></label>
        <label class="fld"><span>チーム</span><select name="teamId">${keepOpt(cur.teamId)}<option value=""${cur.teamId === '' ? ' selected' : ''}>（なし）</option>${teamsSorted().map((t) => `<option value="${t.id}"${cur.teamId === t.id ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
      </div>
      <div class="row2">
        <label class="fld"><span>期</span><select name="period">${keepOpt(cur.period)}${['', '1Q', '2Q', '3Q', '4Q', 'OT'].map((p) => `<option value="${p}"${cur.period === p ? ' selected' : ''}>${p || 'なし'}</option>`).join('')}</select></label>
        <label class="fld" title="${esc(visHelp('private'))}"><span>公開範囲</span><select name="visibility" ${mine ? '' : 'disabled title="公開範囲は作った人だけが変えられます"'}>${keepOpt(cur.visibility)}${Object.entries(VIS).map(([k, n]) => `<option value="${k}"${cur.visibility === k ? ' selected' : ''}>${k === 'private' ? '🔒 ' : ''}${n}</option>`).join('')}</select></label>
      </div>
      ${create ? `<div class="row2">
        <label class="fld"><span>対戦相手（任意）</span><input type="text" name="opponent" placeholder="例：明治大学"></label>
        <label class="fld"><span>日付</span><input type="date" name="date" value="${esc(create[0].date || '')}"></label></div>` : ''}
      ${!many ? `<div class="fld"><span>ラベル（いくつでも）</span><div class="lbtns ce-labels">${groups.map(([g, ls]) => ls.map((l) => `<label class="lchk" style="--c:${esc(g.color)}"><input type="checkbox" name="lb_${l.id}" ${labelsOf.has(l.id) ? 'checked' : ''}><span>${esc(l.name)}</span></label>`).join('')).join('') || '<span class="muted small">ラベルは「設定」タブで追加できます</span>'}</div></div>` : '<p class="muted small">ラベルはクリップタブの「ラベル」（⌘E）でまとめて付け外しできます。</p>'}
      <label class="fld"><span>コーチのポイント（メモ）</span><textarea name="note" rows="3" placeholder="${many ? '（空欄なら変更しない）' : '選手に見てほしいこと'}">${esc(one ? one.note || '' : '')}</textarea></label>
      ${create ? '<p class="muted small">ファイルはチームのフォルダの「クリップ素材」に置かれます（大きさの上限なし。再生できない形式は自動で変換）。あとから「情報を編集」でいつでも直せます。</p>' : ''}`,
    [['cancel', 'キャンセル', 'sec'], ['ok', create ? 'アップロード' : '保存', '']], { width: 620 });
    if (r.act !== 'ok') return null;
    const v = r.vals;
    const labels = S.db.labels.filter((l) => v['lb_' + l.id]).map((l) => l.id);
    if (create) return { ...v, labels };
    const ups = clips.map((c) => {
      const u = { id: c.id, updatedAt: Date.now() };
      for (const f of ['codeId', 'teamId', 'period']) if (v[f] !== KEEP && v[f] !== undefined) u[f] = v[f];
      if (mine && v.visibility && v.visibility !== KEEP) u.visibility = v.visibility;
      if (one) { u.title = String(v.title || '').trim(); u.labels = labels; u.note = String(v.note || '').trim(); }
      else if (String(v.note || '').trim()) u.note = String(v.note).trim();
      return u;
    });
    put('clips', ups);
    toast(`${ups.length}本の情報を保存しました`);
    return ups;
  }

  /** 短い動画を「クリップ」としてそのままアップロード */
  async function uploadClips() {
    let files;
    try { files = await api.pickVideos(); } catch (e) { return toast('ファイルを選ぶ画面を開けませんでした: ' + e.message, 'err', 6000); }
    if (!files || !files.length) return;
    let r;
    try { r = await api.probeGames(files); } catch (e) { return toast(e.message, 'err'); }
    for (const er of r.errors) toast(`${er.file}: ${er.error}`, 'err', 6000);
    if (!r.added.length) return;
    const v = await clipEditor({ create: r.added });
    if (!v) return;
    let n = 0;
    for (let i = 0; i < r.added.length; i++) {
      const it = r.added[i];
      const gid = rid();
      const title = String(v['title' + i] || it.title).trim() || it.title;
      setLocal(gid, await api.linkGameFile(gid, it.file));
      put('games', {
        id: gid, kind: 'single', title, date: v.date || it.date, opponent: String(v.opponent || '').trim(),
        duration: it.info.duration, width: it.info.width, height: it.info.height, fps: it.info.fps, vcodec: it.info.vcodec, hasAudio: it.info.hasAudio,
        originalSize: it.info.size, uploadedBy: S.me, uploaderName: S.myName, video: { state: 'copying', transcoded: !it.asIsPossible },
      }, { silent: true });
      put('clips', {
        gameId: gid, start: 0, end: it.info.duration, title, codeId: v.codeId || '', teamId: v.teamId || '', period: v.period || '',
        labels: v.labels, note: String(v.note || '').trim(), visibility: v.visibility || defaultVisibility(), mode: 'upload', createdAt: Date.now(), updatedAt: Date.now(),
      });
      if (it.thumb) api.gameThumb({ gameId: gid, thumb: it.thumb }).then((t) => put('games', { id: gid, thumbRel: t.rel }, { silent: true })).catch(() => {});
      api.addGame({ gameId: gid, title, file: it.file, info: it.info, playable: true, folder: 'single', jobId: startJob('クリップをアップロード') })
        .then((x) => { put('games', { id: gid, video: { state: 'ready', rel: x.rel, size: x.size, height: x.height, transcoded: x.transcoded, readyAt: Date.now() } }); S.present[x.rel] = true; })
        .catch((e) => { put('games', { id: gid, video: { ...(game(gid) || {}).video, state: 'failed', error: e.message.split('\n')[0] } }); jobError(e); });
      n++;
    }
    toast(`${n}本のクリップを追加しました。チームのフォルダへのコピーが終わると全員が見られます。`, '', 6000);
    render();
  }

  /** アップロードしたクリップを消したら、入れ物（映像ファイル）も片付ける */
  function cleanupSingles(gameIds) {
    for (const gid of new Set(gameIds)) {
      const g = game(gid);
      if (!isSingle(g) || S.db.clips.some((c) => c.gameId === gid)) continue;
      api.teamRemove([(g.video || {}).rel, g.thumbRel].filter(Boolean)).catch(() => {});
      del('games', [gid]);
    }
  }

  // ---------------------------------------------------------------- プレビュー再生
  async function playQueue(ids, i = 0) {
    C.queue = ids; C.qi = i;
    await playCurrent();
  }
  async function playCurrent() {
    const c = get('clips', C.queue[C.qi]);
    $$('#clGrid .ccard').forEach((x) => x.classList.toggle('playing', x.dataset.cid === C.queue[C.qi]));
    if (!c) { $('#clInfo').innerHTML = '<p class="muted small">クリップをクリックすると、ここで再生します。</p>'; return; }
    renderInfo(c);
    C.player.rate(C.rate);
    await C.player.playRange(c.gameId, c.start, c.end, {
      loop: C.loop,
      onEnd: () => { if (C.auto && C.qi < C.queue.length - 1) { C.qi++; playCurrent(); } },
    });
    C.player.rate(C.rate);
  }
  function renderInfo(c) {
    const g = game(c.gameId) || {};
    const ls = (c.labels || []).map(label).filter(Boolean);
    $('#clInfo').innerHTML = `
      <div class="muted small">${C.qi + 1} / ${C.queue.length}</div>
      <h3>${esc(clipTitle(c))}</h3>
      <div class="muted small">${esc(gameLabel(g))}${g.opponent && !isSingle(g) ? ' vs ' + esc(g.opponent) : ''}${clipTeam(c) ? `<br>チーム: ${esc(clipTeam(c))}` : ''}<br>${c.period ? esc(c.period) + ' ・ ' : ''}${fmtTime(c.start)}〜${fmtTime(c.end)}（${fmtDur(c.end - c.start)}）</div>
      <div class="tags pl-tags">${ls.map((l) => `<span>${esc(l.name)}</span>`).join('')}<button class="link" data-a="editlabels" data-cid="${c.id}">＋ ラベルを編集</button><button class="link" data-a="editinfo" data-cid="${c.id}">情報を編集</button></div>
      ${c.note ? `<div class="coach"><b>COACH'S POINT</b>${esc(c.note)}</div>` : ''}
      <label class="ck"><input type="checkbox" id="clAuto" ${C.auto ? 'checked' : ''}> 終わったら次のクリップへ</label>`;
    $$('.pctl [data-rate]', el).forEach((b) => b.classList.toggle('on', +b.dataset.rate === C.rate));
    $('[data-p="loop"]', el).classList.toggle('on', C.loop);
  }
  function step(d) {
    if (!C.queue.length) return;
    const n = clamp(C.qi + d, 0, C.queue.length - 1);
    if (n !== C.qi) { C.qi = n; playCurrent(); }
  }

  // ---------------------------------------------------------------- 一括操作
  const selIds = () => (C.visible || []).filter((id) => C.sel.has(id));

  async function labelMenu(anchor) {
    return labelPicker(anchor, selIds());
  }
  async function act(a, btn) {
    let ids = selIds();
    if (a === 'all') { C.sel = new Set(C.visible); return render(); }
    if (a === 'none') { C.sel.clear(); return render(); }
    if (a === 'play') return playQueue(ids, 0);
    if (a === 'pl') return addToPlaylistMenu(btn, ids);
    if (a === 'label') return labelMenu(btn);
    if (a === 'edit') return clipEditor({ ids });
    if (a === 'editinfo') return clipEditor({ ids: [btn.dataset.cid] }).then(() => { const c = get('clips', btn.dataset.cid); if (c && C.queue[C.qi] === c.id) renderInfo(c); });
    if (a === 'editlabels') return labelPicker(btn, [btn.dataset.cid]).then(() => { const c = get('clips', btn.dataset.cid); if (c && C.queue[C.qi] === c.id) renderInfo(c); });
    if (a === 'vis') {
      const mine = ids.filter((id) => (get('clips', id) || {}).createdBy === S.me);
      if (!mine.length) return toast('公開範囲を変えられるのは、自分が作ったクリップだけです', 'err');
      const v = await popMenu(btn, [{ head: `${mine.length}本の公開範囲` }, { label: '全員に公開', value: 'all' }, { label: '🔒 自分だけ（他のメンバーには表示しない）', value: 'private' }]);
      if (!v) return;
      put('clips', mine.map((id) => ({ id, visibility: v })));
      visToast(v, `${mine.length}本を`);
      if (mine.length < ids.length) toast(`他の人が作った${ids.length - mine.length}本はそのままです`);
      return;
    }
    if (a === 'share') return shareClips(ids);
    if (a === 'analyze') return S.views.analyze.selectClip(ids[0]);
    if (a === 'export') {
      const dir = await api.pickDir('クリップの書き出し先');
      if (!dir) return;
      try {
        const outs = await api.exportClips({ items: clipItems(ids), dir, jobId: startJob('クリップ書き出し') });
        toast(`${outs.length}本を書き出しました`);
        if (outs[0]) api.reveal(outs[0]);
      } catch (e) { jobError(e); }
    }
    if (a === 'del') {
      ids = deletable('clips', ids);
      if (!ids.length) return;
      const inPl = S.db.playlists.filter((p) => (p.items || []).some((id) => C.sel.has(id))).length;
      if (!(await confirmBox(`${ids.length}本のクリップを削除しますか？`, `${inPl ? `${inPl}件のプレイリストからも外れます。` : ''}試合映像そのものは消えません。`))) return;
      for (const id of ids) C.sel.delete(id);
      const gids = ids.map((id) => (get('clips', id) || {}).gameId);
      del('clips', ids);
      cleanupSingles(gids);
    }
  }

  function clickCard(e, id) {
    if (e.metaKey || e.ctrlKey) { C.sel.has(id) ? C.sel.delete(id) : C.sel.add(id); C.anchor = id; }
    else if (e.shiftKey && C.anchor) {
      const v = C.visible, a = v.indexOf(C.anchor), b = v.indexOf(id);
      if (a >= 0 && b >= 0) for (let i = Math.min(a, b); i <= Math.max(a, b); i++) C.sel.add(v[i]);
    } else {
      C.sel = new Set([id]); C.anchor = id;
      playQueue(C.visible, C.visible.indexOf(id));
    }
    $$('#clGrid .ccard').forEach((x) => x.classList.toggle('sel', C.sel.has(x.dataset.cid)));
    renderActs(list());
  }

  function bind() {
    el.addEventListener('click', (e) => {
      const t = e.target;
      if (t.closest('#clUpload')) return uploadClips();
      const cardEl = t.closest('.ccard'); if (cardEl) return clickCard(e, cardEl.dataset.cid);
      const a = t.closest('[data-a]'); if (a) return act(a.dataset.a, a);
      const tg = (set, v) => { set.has(v) ? set.delete(v) : set.add(v); render(); };
      const fg = t.closest('[data-fg]'); if (fg) return tg(C.games, fg.dataset.fg);
      const fc = t.closest('[data-fc]'); if (fc) return tg(C.codes, fc.dataset.fc);
      const fp = t.closest('[data-fp]'); if (fp) return tg(C.periods, fp.dataset.fp);
      const ft = t.closest('[data-ft]'); if (ft) return tg(C.teams, ft.dataset.ft);
      const fo = t.closest('[data-fo]'); if (fo) return tg(C.owners, fo.dataset.fo);
      const fv = t.closest('[data-fv]'); if (fv) { C.vis = fv.dataset.fv; return render(); }
      const fl = t.closest('[data-fl]'); if (fl) return tg(C.labels, fl.dataset.fl);
      if (t.closest('[data-clear]')) { C.games.clear(); C.codes.clear(); C.labels.clear(); C.periods.clear(); C.teams.clear(); C.owners.clear(); C.vis = ''; C.q = ''; $('#clQ').value = ''; return render(); }
      const r = t.closest('[data-rate]'); if (r) { C.rate = +r.dataset.rate; C.player.rate(C.rate); $$('.pctl [data-rate]', el).forEach((b) => b.classList.toggle('on', +b.dataset.rate === C.rate)); return; }
      const p = t.closest('[data-p]');
      if (p) {
        if (p.dataset.p === 'prev') step(-1);
        if (p.dataset.p === 'next') step(1);
        if (p.dataset.p === 'back') { C.player.v.currentTime = Math.max(0, C.player.time - 3); }
        if (p.dataset.p === 'loop') { C.loop = !C.loop; C.player.loop = C.loop; p.classList.toggle('on', C.loop); }
        if (p.dataset.p === 'zoom') { const id = C.queue[C.qi] || [...C.sel][0]; if (id) openZoom(id); else toast('クリップを選んでください'); }
      }
    });
    el.addEventListener('dblclick', (e) => { const cardEl = e.target.closest('.ccard'); if (cardEl) openZoom(cardEl.dataset.cid); });
    el.addEventListener('change', (e) => {
      if (e.target.id === 'clSort') { C.sort = e.target.value; render(); }
      if (e.target.id === 'clAuto') C.auto = e.target.checked;
    });
    let qt = null;
    el.addEventListener('input', (e) => {
      if (e.target.id === 'clQ') { clearTimeout(qt); qt = setTimeout(() => { C.q = e.target.value.trim(); render(); }, 200); }
    });
  }

  function onKey(e) {
    const c = comboOf(e);
    if (C.zoom) return zoomKey(e);
    if (c === 'Meta+a') { e.preventDefault(); C.sel = new Set(C.visible); render(); return; }
    if (c === 'Meta+e') { e.preventDefault(); if (C.sel.size) labelPicker($('[data-a=label]') || $('#clActs'), selIds()); else toast('先にクリップを選択してください'); return; }
    if (c === 'Meta+Alt+v') { e.preventDefault(); if (C.sel.size) addToPlaylistMenu($('[data-a=pl]') || $('#clActs'), selIds()); else toast('先にクリップを選択してください'); return; }
    if (c === 'Tab' || c === 'Shift+Tab') { // 次 / 前のクリップへ（まだ再生していなければ、選んでいるクリップか一覧の先頭から）
      e.preventDefault();
      if (C.queue.length) { step(c === 'Tab' ? 1 : -1); return; }
      const vis = C.visible || []; if (!vis.length) return;
      const first = vis.findIndex((id) => C.sel.has(id));
      playQueue(vis, first >= 0 ? first : 0);
      return;
    }
    if (c === 'Enter') { e.preventDefault(); if (C.sel.size) playQueue(selIds(), 0); return; }
    if (c === 'Escape') { C.sel.clear(); render(); return; }
    if (c === 'Delete' || c === 'Backspace') { if (C.sel.size) { e.preventDefault(); act('del'); } return; }
    if (c === 'f') { const id = C.queue[C.qi] || [...C.sel][0]; if (id) { e.preventDefault(); openZoom(id); } return; }
    handlePlayerKey(e, C.player, { keepRange: true });
  }

  onChange((w) => { if (S.tab === 'clips' && ['clips', 'games', 'codes', 'labels', 'labelGroups', 'playlists'].includes(w)) render(); });

  return { show: render, hide: () => C.player && C.player.pause(), onKey };
})();

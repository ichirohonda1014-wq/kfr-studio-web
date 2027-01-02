'use strict';
/* クリップタブ: 全試合のクリップ一覧・絞り込み・ラベル一括編集・プレイリスト追加・書き出し・共有 */

S.views.clips = (() => {
  const el = $('#tab-clips');
  const C = {
    fopen: new Set(), helpOpen: false, statsHelpOpen: false, games: new Set(), codes: new Set(), labels: new Set(), teams: new Set(), owners: new Set(), vis: '', q: '', sort: 'new',
    sel: new Set(), anchor: null, queue: [], qi: -1, started: false, player: null, built: false, rate: 1, loop: false, auto: true, reelSrc: '',
    listed: [], limit: 0, cond: '', sortOptsHtml: '', capTimer: null, capState: '', capCid: '', // 一覧: listed は今の条件のクリップ全部、limit は画面に出している本数、cond は最後に出したときの条件
    view: 'list', cell: null, stats: null, statIds: null, // 集計表: view は 'list'/'stats'、cell は選んだマス、statIds は「一覧で見る」の絞り込み { name, ids }
  };
  const ST = KFRClipStats, SF = KFRSavedFilter;

  function build() {
    el.innerHTML = `
      <div class="cl">
        <aside class="cl-filter" id="clFilter"></aside>
        <div class="vsplit" id="clVSplit1" title="ドラッグで幅を変える（ダブルクリックで元に戻す）"></div>
        <div class="cl-main">
          <div class="cl-bar">
            <div class="seg" id="clView"><button data-view="list" aria-pressed="true">一覧</button><button data-view="stats" aria-pressed="false" title="本数と成功率を表で見る。マスを押すと再生">集計</button></div>
            <input type="search" class="inp" id="clQ" placeholder="タイトル・ラベル・キャプション・試合名で検索">
            <select class="sel" id="clSort">
              <option value="new">新しい順</option><option value="game">試合・時間順</option><option value="title">タイトル順</option><option value="dur">長い順</option><option value="label">ラベル順</option>
            </select>
            ${window.KFR_WEB ? '<button class="btn sec phone-only" id="clFilterBtn">絞り込み</button>' : ''}
            <button class="btn" id="clAdd" aria-haspopup="menu" title="動画ファイルをアップロード、または Instagram リール・投稿のリンクを追加">＋ クリップを追加 ▾</button>
          </div>
          <div class="recent" id="clRecent" role="group" aria-label="最近使った絞り込み"></div>
          <div class="cl-active" id="clActive"></div>
          <div class="cl-acts" id="clActs"></div>
          <div class="cl-last" id="clLast" role="status"></div>
          <div class="cgrid" id="clGrid"></div>
          <div class="cs hidden" id="clStats"></div>
        </div>
        <div class="vsplit" id="clVSplit2" title="ドラッグで幅を変える（ダブルクリックで元に戻す）"></div>
        <aside class="cl-prev">
          <div class="vwrap sm"><video id="clVideo" preload="auto"></video><div class="vmsg hidden" id="clMsg"></div></div>
          <div class="cl-reel hidden" id="clReel"><iframe allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen loading="lazy" title="Instagram"></iframe></div>
          <div class="pctl">
            <button data-p="prev" title="前のクリップ (⇧Tab)">◀ 前</button>
            <button data-p="back" title="3秒戻る">«3</button>
            <button data-p="fwd" title="3秒進む">3»</button>
            <button data-p="next" title="次のクリップ (Tab)">次 ▶</button>
            ${[0.25, 0.5, 1].map((r) => `<button data-rate="${r}" aria-pressed="${r === 1}" title="再生の速さ ${r}x">${r}x</button>`).join('')}
            <button data-p="loop" aria-pressed="false" title="同じクリップを繰り返す">ループ</button>
            <button data-p="zoom" title="拡大表示 (X)">⤢ 拡大</button>
          </div>
          <div class="pinfo" id="clInfo"><p class="muted small">クリップをクリックすると、ここで再生します。</p></div>
          <div class="cl-cap hidden" id="clCapBox">
            <div class="ph"><b>キャプション</b><span class="plcap-st" id="clCapSt" aria-live="polite"></span></div>
            <textarea class="inp plcap" id="clCap" rows="3" placeholder="キャプションを入力（自動で保存されます）"></textarea>
          </div>
          <div class="cl-prev-foot hidden" id="clPrevFoot">
            <label class="ck"><input type="checkbox" id="clAuto" checked> 終わったら次のクリップへ</label>
          </div>
        </aside>
      </div>`;
    C.player = new Player($('#clVideo'), { onError: (g) => { const m = $('#clMsg'); m.innerHTML = playErrorHtml(g); m.classList.remove('hidden'); } });
    $('#clVideo').addEventListener('loadeddata', () => $('#clMsg').classList.add('hidden'));
    $('#clVideo').addEventListener('click', () => C.player.toggle());
    attachScrub($('#clVideo').parentElement, { getPlayer: () => C.player, clampToRange: true });
    C.marks = KFRMarks.attachMarks(C.player, $('#clVideo').parentElement, () => KFRMarks.marksIn(get('clips', (C.queue || [])[C.qi])));
    bind();
    syncPrevNav();
    C.built = true;
    attachSplitter($('#clVSplit1'), $('#clFilter'), { key: 'kfr.split.clFilter', min: 180, max: () => 460 });
    attachSplitter($('#clVSplit2'), $('#tab-clips .cl-prev'), { key: 'kfr.split.clPrev', dir: -1, min: 300, max: () => Math.max(300, innerWidth - (($('#clFilter') || {}).offsetWidth || 240) - 220) });
  }

  // ---------------------------------------------------------------- 絞り込み
  function matches(c, find) { // find: 検索の言葉を見る関数（言葉がなければ null）
    if (C.statIds && !C.statIds.ids.has(c.id)) return false;
    if (C.games.size && !C.games.has(c.gameId) && !(C.games.has('__single') && isSingle(game(c.gameId))) && !(C.games.has('__instagram') && isReelClip(c))) return false;
    if (C.codes.size && !C.codes.has(c.codeId || '')) return false;
    if (C.teams.size && !C.teams.has(clipTeam(c))) return false;
    if (C.owners.size && !C.owners.has(c.createdBy || '')) return false;
    if (C.vis && (c.visibility || 'all') !== C.vis) return false;
    if (C.labels.size) { const ls = c.labels || []; for (const l of C.labels) if (!ls.includes(l)) return false; }
    if (find) {
      const g = game(c.gameId) || {};
      const r = clipReel(c);
      if (!find([clipTitle(c), c.note, g.title, g.opponent, clipTeam(c), (code(c.codeId) || {}).name, c.period, r ? `${reelLabel(r)} ${c.reelUrl}` : '', ...(c.labels || []).map((id) => (label(id) || {}).name)])) return false;
    }
    return true;
  }
  function list() {
    const find = KFRGameSearch.finder(C.q); // 全角半角・ひらがなカタカナを区別しない
    const L = S.db.clips.filter((c) => matches(c, find));
    // 並べ替えに使う値は先に1回だけ出しておく（比べるたびに探すと、本数が多いとき重い）
    const by = (key, cmp) => { const k = new Map(L.map((c) => [c, key(c)])); return L.sort((a, b) => cmp(k.get(a), k.get(b), a, b)); };
    if (C.sort === 'game') return by((c) => (game(c.gameId) || {}).date || '', (x, y, a, b) => y.localeCompare(x) || String(a.gameId).localeCompare(String(b.gameId)) || a.start - b.start);
    if (C.sort === 'title') return by(clipTitle, new Intl.Collator('ja', { numeric: true }).compare); // 数字は大きさで（#2 → #10、#1-2 → #1-10）
    if (C.sort === 'dur') return L.sort((a, b) => (b.end - b.start) - (a.end - a.start));
    if (C.sort === 'label') return KFRGameSearch.sortClipsByLabel(L, S.db.labels, S.db.labelGroups);
    if (C.sort.startsWith('lg:')) return KFRGameSearch.sortClipsByLabel(L, S.db.labels, S.db.labelGroups, C.sort.slice(3));
    return L.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }
  function renderSortOptions() {
    const sel = $('#clSort'); if (!sel) return;
    const gs = sorted('labelGroups').filter((g) => S.db.labels.some((l) => l.groupId === g.id));
    if (C.sort.startsWith('lg:') && !gs.some((g) => g.id === C.sort.slice(3))) C.sort = 'label';
    const base = [['new', '新しい順'], ['game', '試合・時間順'], ['title', 'タイトル順'], ['dur', '長い順'], ['label', 'ラベル順']]
      .map(([v, n]) => `<option value="${v}">${n}</option>`).join('');
    const groupOpts = gs.length ? `<optgroup label="ラベルのグループ別">${gs.map((g) => `<option value="lg:${esc(g.id)}">ラベル：${esc(g.name)}順</option>`).join('')}</optgroup>` : '';
    const html = base + groupOpts;
    if (html !== C.sortOptsHtml) { sel.innerHTML = html; C.sortOptsHtml = html; }
    sel.value = C.sort;
  }

  // 保存した絞り込み（この端末だけの分。チームのフォルダごとに分ける。決まりは src/savedfilter.js）
  const savedKey = () => 'kfr.clFilters|' + (S.team.dir || '');
  const savedFilters = () => { try { return SF.read(localStorage.getItem(savedKey())); } catch (_) { return []; } };
  function keepFilters(list) {
    try { localStorage.setItem(savedKey(), JSON.stringify(list)); return true; } catch (_) { toast('この端末に保存できませんでした', 'err'); return false; }
  }
  async function saveFilter() {
    const cond = SF.pack(C); if (SF.empty(cond)) return;
    const first = [...cond.codes.map((id) => (code(id) || {}).name), ...cond.labels.map((id) => (label(id) || {}).name), ...cond.teams, ...cond.games.map((id) => (game(id) || {}).title), cond.q].filter(Boolean);
    const r = await modal('絞り込みを保存', `<label class="fld"><span>名前</span><input type="text" name="v" value="${esc(first.slice(0, 3).join('・').slice(0, 30))}"></label>
      <label class="ck"><input type="radio" name="to" value="me" checked> この端末だけ</label>
      <label class="ck"><input type="radio" name="to" value="team"> チーム全員（名前と条件が全員に見えます）</label>`);
    const name = r.act === 'ok' ? SF.cutName(String(r.vals.v || '').trim()) : '';
    if (!name) return;
    if (r.vals.to === 'team') {
      const done = await shareCond(name, cond);
      if (done) { toast(`絞り込み「${name}」をチームに共有しました`, '', 6000, ['元に戻す', done.undo]); renderFilter(); }
      return;
    }
    const list = savedFilters(), dup = list.some((x) => x.name === name);
    if (dup && !(await confirmBox(`「${name}」を上書きしますか？`, '同じ名前の絞り込みがあります。今の条件に置き換えます。', '上書きする', ''))) return;
    if (!dup && list.length >= SF.MAX) return toast(`保存できるのは${SF.MAX}個までです。使わないものを × で消してください`, 'err');
    if (keepFilters(SF.add(list, rid(), name, cond))) { toast(`絞り込み「${name}」を保存しました`); renderFilter(); }
  }

  // チームに共有した絞り込み（チームの記録の filters。中身を変えられるのは作った人だけ、消せるのは作った人とコーチ・管理者）
  const sharedFilters = () => SF.shared(S.db.filters);
  /** 共有する。同じ名前の自分の共有があれば、確かめてから置き換える。やめたら null、できたら { undo } */
  async function shareCond(name, cond) {
    const mine = () => sharedFilters().filter((x) => x.createdBy === S.me);
    const dup = mine().find((x) => x.name === name);
    if (dup && !(await confirmBox(`「${name}」を上書きしますか？`, '同じ名前で共有した絞り込みがあります。チーム全員の分が、今の条件に置き換わります。', '上書きする', ''))) return null;
    if (!dup && mine().length >= SF.MAX) { toast(`共有できるのは1人${SF.MAX}個までです。使わないものを × でやめてください`, 'err'); return null; }
    const now = dup && get('filters', dup.id); // 確かめている間に、別の端末で消したかもしれない
    const [x] = put('filters', now ? { id: now.id, cond } : { name, cond });
    if (!x) return null;
    return { undo: () => { if (now) { if (get('filters', x.id)) put('filters', { id: x.id, cond: dup.cond }); } else del('filters', [x.id]); } };
  }
  /** この端末に保存したものを、チームに共有する（端末の分は外して、二重に並べない） */
  async function shareFilter(id) {
    const f = savedFilters().find((x) => x.id === id); if (!f) return;
    if (!(await confirmBox(`「${f.name}」をチームに共有しますか？`, '名前と条件が全員に見え、だれでも使えるようになります。「自分だけ」のクリップは、共有しても他の人には見えません。', '共有する', ''))) return;
    const done = await shareCond(f.name, f.cond); if (!done) return;
    keepFilters(savedFilters().filter((x) => x.id !== id));
    renderFilter();
    toast(`絞り込み「${f.name}」をチームに共有しました`, '', 6000, ['元に戻す', () => { if (keepFilters([...savedFilters().filter((x) => x.id !== id), f])) done.undo(); renderFilter(); }]);
  }
  /** 共有をやめる。自分のものは端末に残し、他の人のもの（コーチ・管理者だけ）は消す */
  async function unshareFilter(id) {
    const f = sharedFilters().find((x) => x.id === id); if (!f || !canDelete('filters', f)) return;
    const own = f.createdBy === S.me, who = userName(f.createdBy) || '不明';
    if (!(await (own ? confirmBox(`「${f.name}」の共有をやめますか？`, '他の人の画面から消えます。この端末には残します。', '共有をやめる', '')
      : confirmBox(`${who}さんの「${f.name}」を消しますか？`, `${who}さんが共有した絞り込みです。チーム全員の画面から消えます。`, '消す')))) return;
    if (!get('filters', id)) return renderFilter();
    let kept = '';
    if (own) {
      const list = savedFilters();
      if (!list.some((x) => SF.same(x.cond, f.cond))) {
        if (list.length >= SF.MAX) return toast(`この端末に残せるのは${SF.MAX}個までです。保存した絞り込みを × で消してから、もう一度押してください`, 'err', 6000);
        kept = rid();
        if (!keepFilters([...list, { id: kept, name: SF.uniqueName(f.name, list.map((x) => x.name)), cond: f.cond }])) return;
      }
    }
    del('filters', [id]);
    renderFilter();
    toast(own ? `「${f.name}」の共有をやめました。この端末には残っています` : `${who}さんの絞り込み「${f.name}」を消しました`, '', 6000, ['元に戻す', () => {
      teamWrite([{ coll: 'filters', id, data: { _del: false } }]); applyMerge(false); // 名前・条件・作った人は、作った人の記録に残っている
      if (kept) keepFilters(savedFilters().filter((x) => x.id !== kept));
      renderFilter();
    }]);
  }
  /** もうない試合・コード・ラベルを外した条件（{ cond, gone }） */
  const cleanCond = (o) => SF.clean(o, { games: (x) => x === '__single' || x === '__instagram' || !!game(x), codes: (x) => x === '' || !!code(x), labels: (x) => !!label(x) });
  function applyCond(cond, gone) {
    for (const k of ['games', 'codes', 'labels', 'teams', 'owners']) C[k] = new Set(cond[k]);
    C.vis = cond.vis; C.q = $('#clQ').value = cond.q;
    if (gone) toast(`もうない条件を${gone}個外して絞り込みました`, '', 6000);
    render();
  }
  /** 今の条件を「最近」に覚える（再生・一括操作・プレイリスト作成のとき。集計のマスで絞っている間は、条件だけでは同じ一覧に戻れないので覚えない） */
  function rememberFilter() {
    const cond = SF.pack(C);
    if (!C.statIds && !SF.empty(cond)) recentPush('filters', cond, SF.same);
  }
  /** 「最近」の行。検索中・集計は出さない。今の条件と、名前を付けて保存した条件も出さない */
  function renderRecent() {
    const now = SF.pack(C), saved = [...savedFilters(), ...sharedFilters()];
    const items = C.q.trim() || C.view === 'stats' ? [] : KFRRecent.pick(recentAll().filters.map((raw) => ({ raw, ...cleanCond(raw) })),
      (x) => !SF.empty(x.cond) && !SF.same(x.cond, now) && !saved.some((s) => SF.same(s.cond, x.raw) || SF.same(s.cond, x.cond)));
    recentRow($('#clRecent'), items.map((x) => { const name = filterName(x.cond, ''); return { v: JSON.stringify(x.raw), label: name, title: `${name}\nこの絞り込みに戻る` }; }));
  }
  function useRecent(text) {
    const { cond, gone } = cleanCond(JSON.parse(text));
    if (SF.empty(cond)) { toast('この絞り込みの試合・コード・ラベルは、もうありません', 'err'); return renderRecent(); }
    C.statIds = null;
    applyCond(cond, gone);
  }
  function useFilter(id) {
    const f = [...savedFilters(), ...sharedFilters()].find((x) => x.id === id); if (!f) return;
    const { cond, gone } = cleanCond(f.cond);
    if (SF.empty(cond)) return toast(`「${f.name}」の試合・コード・ラベルは、もうありません`, 'err');
    if (SF.same(cond, SF.pack(C))) return clearFilter(); // もう一度押すと外す
    applyCond(cond, gone);
  }
  function dropFilter(id) {
    const before = savedFilters(), f = before.find((x) => x.id === id); if (!f) return;
    if (!keepFilters(before.filter((x) => x.id !== id))) return;
    renderFilter();
    renderActiveFilters();
    toast(`絞り込み「${f.name}」を消しました`, '', 6000, ['元に戻す', () => { keepFilters([...savedFilters().filter((x) => x.id !== id), f]); renderFilter(); }]);
  }
  function clearFilter() { C.games.clear(); C.codes.clear(); C.labels.clear(); C.teams.clear(); C.owners.clear(); C.vis = ''; C.q = ''; C.statIds = null; $('#clQ').value = ''; render(); }
  function removeFilter(kind, val) {
    if (kind === 'vis') C.vis = '';
    else if (kind === 'q') { C.q = ''; $('#clQ').value = ''; }
    else if (C[kind] && typeof C[kind].delete === 'function') C[kind].delete(val);
    render();
  }
  function renderActiveFilters() {
    const box = $('#clActive'); if (!box) return;
    const chips = SF.activeChips(SF.pack(C), {
      owner: (id) => (id === S.me ? '自分' : userName(id) || '不明'),
      game: (id) => {
        if (id === '__single') return 'アップロードしたクリップ';
        if (id === '__instagram') return 'Instagram';
        const g = game(id); if (!g) return '不明な試合';
        return `${g.date ? g.date.slice(5).replace('-', '/') + ' ' : ''}${g.title}`;
      },
      code: (id) => {
        if (!id) return { label: '（コードなし）', color: NO_COLOR };
        const cd = code(id); return { label: cd ? cd.name : '不明なコード', color: cd ? cd.color : '' };
      },
      label: (id) => {
        const l = label(id), g = l && get('labelGroups', l.groupId);
        return { label: l ? l.name : '不明なラベル', color: g ? g.color : '' };
      },
    });
    const total = chips.length + (C.statIds ? 1 : 0);
    const fbtn = $('#clFilterBtn');
    if (fbtn) { fbtn.textContent = total ? `絞り込み (${total})` : '絞り込み'; fbtn.classList.toggle('on', total > 0); }
    if (!total) { box.innerHTML = ''; return; }
    const statChip = C.statIds ? `<button type="button" class="cl-achip" data-a="clearstat" title="集計の絞り込みを解除"><span>集計: ${esc(C.statIds.name)}</span><i class="rmx" aria-hidden="true">×</i></button>` : '';
    const n = C.view === 'stats' ? 0 : C.visible.length;
    box.innerHTML = statChip + chips.map((x) => `<button type="button" class="cl-achip" data-rmf="${esc(x.kind)}" data-rmv="${esc(x.value)}" title="${esc(x.group + ': ' + x.label)} を外す">${x.color ? `<i class="dot" style="background:${esc(x.color)}"></i>` : ''}<span>${esc(x.group)}: ${esc(x.label)}</span><i class="rmx" aria-hidden="true">×</i></button>`).join('')
      + (total >= 2 ? '<button type="button" class="link cl-aclr" data-clear>すべて解除</button>' : '')
      + (n ? `<button type="button" class="link cl-mkpl" data-a="mkpl" title="「${esc(filterName())}」という名前で、今出ている${n}本のプレイリストを作ります">＋ この${n}本をプレイリストに</button>` : '');
  }
  /** 条件（今の絞り込み。渡せばその条件）から作った名前 */
  function filterName(cond = SF.pack(C), stat = C.statIds ? C.statIds.name : '') {
    return SF.condName(cond, {
      game: (id) => (id === '__single' ? 'アップロードしたクリップ' : id === '__instagram' ? 'Instagram' : (game(id) || {}).title),
      code: (id) => (id ? (code(id) || {}).name : 'コードなし'),
      label: (id) => (label(id) || {}).name,
      owner: (id) => (id === S.me ? '自分' : userName(id)),
    }, stat);
  }
  const filtering = () => !!C.statIds || !SF.empty(SF.pack(C));
  /** 新しいプレイリストの名前の最初の値（絞り込んでいなければ空＝今までどおり） */
  const newListName = () => (filtering() ? SF.uniqueName(filterName(), S.db.playlists.map((p) => p.name)) : '');
  /** 今の一覧の全部を、並び順のままプレイリストにする（名前は聞かない。後から変えられ、⌘Z で取り消せる） */
  function makePlaylist() {
    const ids = [...(C.visible || [])];
    if (!ids.length || !filtering()) return;
    rememberFilter();
    const [p] = put('playlists', { name: newListName(), items: ids, visibility: defaultVisibility(), createdAt: Date.now(), updatedAt: Date.now() });
    if (!p) return;
    HISTORY.commit();
    setLast(null);
    const priv = isPrivate(p) ? 0 : ids.filter((id) => isPrivate(get('clips', id))).length;
    toast(`「${p.name}」を作りました（${ids.length}本・${VIS[p.visibility]}）${priv ? `。うち「自分だけ」の${priv}本は、他のメンバーのプレイリストには表示されません` : ''}${undoKeyHere() ? `。${comboLabel('Meta+z')} で取り消せます` : ''}`, 'ok', 10000,
      ['開く', () => { if (get('playlists', p.id)) { S.views.playlists.open(p.id); setTab('playlists'); } else toast('このプレイリストは、もうありません', 'err'); }]);
  }
  function savedHtml(any) {
    const now = SF.pack(C), list = savedFilters(), team = sharedFilters(), is = (x) => SF.same(x.cond, now);
    const mine = list.find(is), used = mine || team.find(is);
    const one = (x, use, who, x2) => `<span class="fsv${is(x) ? ' on' : ''}"><button data-fsv="${esc(x.id)}" aria-pressed="${is(x)}" title="${esc(use)}">${who ? `<span>${esc(x.name)}</span><small>${esc(who)}</small>` : esc(x.name)}</button>${x2}</span>`;
    const own = list.map((x) => one(x, `${x.name}\n保存した絞り込みを使う（もう一度押すと外す）`, '', `<button data-fsvx="${esc(x.id)}" title="この絞り込みを消す" aria-label="絞り込み「${esc(x.name)}」を消す">×</button>`)).join('');
    const all = team.map((x) => {
      const me = x.createdBy === S.me, who = me ? '自分' : userName(x.createdBy) || '不明', t = me ? '共有をやめる' : '共有した絞り込みを消す';
      return one(x, `${x.name}\n${who}が共有した絞り込みを使う（もう一度押すと外す）`, who, canDelete('filters', x) ? `<button data-fshx="${esc(x.id)}" title="${t}" aria-label="「${esc(x.name)}」の${t}">×</button>` : '');
    }).join('');
    const act = !any ? '' : !used ? '<button class="link" data-fsave>＋ この条件を保存</button>' : mine && !team.some(is) ? `<button class="link" data-fshare="${esc(mine.id)}">チームに共有</button>` : '';
    return (own || act ? `<div class="fsaved">${own}${act}</div>` : '') + (all ? `<div class="fsaved"><span class="fsh">チームの絞り込み</span>${all}</div>` : '');
  }

  function renderFilter() {
    const T = ST.tally(S.db.clips, { teamOf: clipTeam, singles: new Set(S.db.games.filter(isSingle).map((g) => g.id)) }); // 全部のクリップを見るのは1回だけ
    const num = (m, k) => m.get(k) || 0;
    const chip = (on, attr, label, color, n) => `<button class="fchip${on ? ' on' : ''}" aria-pressed="${!!on}" ${attr}>${color ? `<i class="dot" style="background:${esc(color)}"></i>` : ''}${esc(label)}<small>${n}</small></button>`;
    const games = realGames().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const groups = sorted('labelGroups');
    const any = C.games.size || C.codes.size || C.labels.size || C.teams.size || C.owners.size || C.vis || C.q || C.statIds;
    const owners = [...T.owner.keys()].sort((a, b) => (a === S.me ? -1 : b === S.me ? 1 : userName(a).localeCompare(userName(b), 'ja')));
    const teams = [...T.team.keys()].sort((a, b) => a.localeCompare(b, 'ja'));
    // 絞り込みは、クリップがあるものだけを出し、グループは最初はたたんでおく（押すと開く。利用者の指定）。
    // 選んでいるものは、クリップが0本になっても出す（外せるように）
    const keep = (on, n) => on || n > 0;
    const secs = [];
    const add = (k, title, items, sel) => { const chips = items.filter((x) => keep(x.on, x.n)); if (chips.length) secs.push({ k, title, chips, sel }); };
    add('vis', '公開範囲', [['all', '全員に公開'], ['private', '🔒 自分だけ']].map(([v, n]) => ({ on: C.vis === v, attr: `data-fv="${v}"`, label: n, n: num(T.vis, v) })), C.vis ? 1 : 0);
    add('owner', '作成者', owners.map((o) => ({ on: C.owners.has(o), attr: `data-fo="${esc(o)}"`, label: o === S.me ? '自分' : userName(o) || '不明', n: num(T.owner, o) })), C.owners.size);
    add('game', '試合', [...games.map((g) => ({ on: C.games.has(g.id), attr: `data-fg="${g.id}"`, label: `${g.date ? g.date.slice(5).replace('-', '/') + ' ' : ''}${g.title}`, n: num(T.game, g.id) })),
      { on: C.games.has('__single'), attr: 'data-fg="__single"', label: 'アップロードしたクリップ', n: T.single },
      { on: C.games.has('__instagram'), attr: 'data-fg="__instagram"', label: 'Instagram', n: T.instagram }], C.games.size);
    add('code', 'コード', [...sorted('codes').map((x) => ({ on: C.codes.has(x.id), attr: `data-fc="${x.id}"`, label: x.name, color: x.color, n: num(T.code, x.id) })),
      { on: C.codes.has(''), attr: 'data-fc=""', label: '（コードなし）', color: NO_COLOR, n: num(T.code, '') }], C.codes.size);
    add('team', 'チーム', teams.map((t) => ({ on: C.teams.has(t), attr: `data-ft="${esc(t)}"`, label: t, n: num(T.team, t) })), C.teams.size);
    for (const g of groups) {
      const ls = S.db.labels.filter((l) => l.groupId === g.id).sort(byOrder);
      add('lg:' + g.id, g.name, ls.map((l) => ({ on: C.labels.has(l.id), attr: `data-fl="${l.id}"`, label: l.name, color: g.color, n: num(T.label, l.id) })), ls.filter((l) => C.labels.has(l.id)).length);
    }
    $('#clFilter').innerHTML = `
      <div class="fh"><span>絞り込み</span><span class="fh-acts"><button type="button" class="fhelp-btn" data-fhelp aria-expanded="${C.helpOpen}" title="絞り込み方と一覧の印の説明">? 使い方・印</button>${any ? '<button class="link" data-clear>クリア</button>' : ''}</span></div>
      <div class="fhow${C.helpOpen ? '' : ' hidden'}" title="違う欄どうしは、両方に合うクリップだけが出ます">
        <p><b>絞り込み方</b>: コード・試合・チーム・作成者は選んだ<b>どれか</b>、ラベルは選んだ<b>すべて</b></p>
        <p class="flegend">一覧の印: ${pubBadgeState('private')} は他のメンバーに出ていません（印がなければ全員に公開）／ <i class="dot fdot"></i> 色の丸はコードの色（フィルムスタディはチームの色）</p>
      </div>
      ${savedHtml(any)}
      ${secs.map((x) => `<div class="fsec${C.fopen.has(x.k) ? ' open' : ''}">
        <button class="fl" data-fsec="${esc(x.k)}" aria-expanded="${C.fopen.has(x.k)}"><i class="fcaret">▸</i>${esc(x.title)}${x.sel ? `<b class="fsel">${x.sel}</b>` : ''}</button>
        <div class="fchips">${x.chips.map((c) => chip(c.on, c.attr, c.label, c.color, c.n)).join('')}</div>
      </div>`).join('') || '<p class="muted small">まだクリップがありません</p>'}`;
  }

  /** 自分が作った「自分だけ」のクリップの件数（常時表示）と、一括公開のボタン */
  function privHtml() {
    const n = myPrivateClips(S.db.clips, S.me).length;
    return n ? `<button class="btn sm sec" data-a="pubmine" title="自分が作った「自分だけ」のクリップ（全部の試合）を、まとめて全員に公開します">🔒 自分だけ ${n}本を公開…</button>` : '';
  }
  async function publishMine() {
    const ids = myPrivateClips(S.db.clips, S.me).map((c) => c.id);
    if (!ids.length) return;
    if (!(await confirmBox(`「自分だけ」の ${ids.length}本を全員に公開しますか？`, '自分が作った「自分だけ」のクリップ（全部の試合）が、チームの全員のクリップタブに出るようになります。', '全員に公開する', ''))) return;
    put('clips', ids.map((id) => ({ id, visibility: 'all' })));
    const step = HISTORY.commit();
    setLast(null);
    toast(`${ids.length}本を全員に公開しました`, 'ok', 8000, ['元に戻す', () => runHistory(true, step)]);
  }

  function renderActs(L) {
    const ids = selIds(), n = ids.length;
    const selDur = n ? ids.reduce((s, id) => { const c = get('clips', id); return s + (c ? c.end - c.start : 0); }, 0) : 0;
    const countLabel = L.length < S.db.clips.length ? `全${S.db.clips.length}本中 ${L.length}本` : `${L.length}本`;
    $('#clActs').innerHTML = n ? `
      ${sitePendingHtml()}${privHtml()}<b>${n}本を選択中</b><span class="muted small">（合計 ${fmtTime(selDur)}）</span>
      <button class="btn sm sec" data-a="play">▶ 再生</button>
      <button class="btn sm sec" data-a="add">${addClipsLabel()}</button>
      <button class="btn sm sec" data-a="more" title="ラベル・公開範囲・情報の編集・書き出し・削除など">編集 ▾</button>
      <div class="hspacer"></div><button class="link" data-a="none">選択解除</button>` : `
      ${sitePendingHtml()}${privHtml()}<span class="muted">${countLabel}・${fmtTime(L.reduce((s, c) => s + c.end - c.start, 0))}</span>
      <div class="hspacer"></div>${L.length ? '<button class="link" data-a="all">すべて選択 (⌘A)</button>' : ''}`;
  }

  /** キャプションがある印（絵文字ではなく、ほかとそろえた線の絵） */
  const NOTE_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="キャプションあり"><path d="M5 4h14v16H5zM9 9h6M9 13h6M9 17h3"/></svg>';
  /** リスト表示の1行 */
  // 一覧の列。どのクリップでも空の列（チーム・期・位置・ラベル・メモ）は出さない（利用者の指定）。
  // 空の列も「編集 ▾」→「情報を編集」で値を入れると出てくる
  const COLS = [
    { k: 'owner', head: '投稿者', w: 'minmax(56px, .65fr)', has: (c) => !!c.createdBy, cell: (c) => `<span class="small cl-owner" title="投稿者: ${esc(ownerName(c))}">${esc(ownerName(c))}</span>` },
    { k: 'team', head: 'チーム', w: 'minmax(64px, .8fr)', has: (c) => !!clipTeam(c), cell: (c) => `<span class="small cl-trunc" title="チーム: ${esc(clipTeam(c))}">${esc(clipTeam(c))}</span>` },
    { k: 'period', head: '期', w: '36px', has: (c) => !!c.period, cell: (c) => `<span>${esc(c.period || '')}</span>` },
    { k: 'pos', head: '位置', w: '58px', has: (c) => !isSingle(game(c.gameId) || {}) && !isReelClip(c), cell: (c) => `<span class="mono">${isSingle(game(c.gameId) || {}) || isReelClip(c) ? '' : fmtTime(c.start)}</span>` },
    { k: 'len', head: '長さ', w: '58px', has: () => true, cell: (c) => { const r = clipReel(c); return r ? `<span class="small muted">${r.kind === 'p' ? '投稿' : 'リール'}</span>` : `<span class="mono">${fmtDur(c.end - c.start)}</span>`; } },
    { k: 'note', head: '', w: '28px', has: (c) => !!c.note, cell: (c) => `<span class="small" title="${c.note ? 'キャプション: ' + esc(c.note) : ''}">${c.note ? NOTE_ICON : ''}</span>` },
  ];
  let shownCols = COLS;
  const ownerName = (c) => (c.createdBy === S.me ? S.myName || '自分' : userName(c.createdBy));
  function row(c) {
    const g = game(c.gameId) || {};
    const r = clipReel(c);
    const playing = C.queue[C.qi] === c.id;
    const sub = r ? `<small class="cl-ig-sub" title="${esc(c.reelUrl)}">${esc(reelLabel(r))}</small>` : isSingle(g) ? '' : `<small title="${esc(gameLabel(g))}">${esc(gameLabel(g))}</small>`;
    return `<div class="ccard lrow${C.sel.has(c.id) ? ' sel' : ''}${playing ? ' playing' : ''}" data-cid="${c.id}">
      <i class="dot" style="background:${esc(clipColor(c))}"></i>
      <div class="ct2"><b title="${esc(clipTitle(c))}">${esc(clipTitle(c))} ${pubBadge('clip', c, { compact: true })}</b>${sub}</div>
      ${shownCols.map((col) => col.cell(c)).join('')}
    </div>`;
  }

  // 一覧は少しずつ画面に出す（数千本あっても軽いように）。選択・矢印・すべて選択・再生の順は、まだ出していない分も含めた C.visible で決まる
  const PAGE = 200;
  const rowsHtml = (from, to) => C.listed.slice(from, to).map(row).join('');
  const moreHtml = () => (C.limit < C.listed.length ? `<div class="cl-more muted small">下へ動かすと、続きを表示します（あと${C.listed.length - C.limit}本）</div>` : '');
  // 一覧だけがスクロールする画面（Mac・iPad の横）でも、画面ごとスクロールする画面（iPad の縦・スマホ）でも同じに動くよう、見えたかどうかで決める
  const moreSeen = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) showMore(C.limit + PAGE); });
  /** 終わりの少し手前の行と、終わりの1行を見張る（速くスクロールして手前の行をとばしても、終わりの行で気づく） */
  function watchMore() {
    moreSeen.disconnect();
    const end = $('#clGrid .cl-more'); if (!end) return;
    moreSeen.observe(end);
    const cards = $$('#clGrid .ccard'); moreSeen.observe(cards[Math.max(0, cards.length - 40)]);
  }
  /** n 本目までを画面に出す（もう出ていれば何もしない） */
  function showMore(n) {
    const from = C.limit; const end = $('#clGrid .cl-more');
    if (!end || n <= from) return;
    C.limit = Math.min(C.listed.length, n);
    end.insertAdjacentHTML('beforebegin', rowsHtml(from, C.limit));
    end.outerHTML = moreHtml();
    watchMore();
  }
  /** 一覧の i 番目（0から）の行を、画面に出してから見える所へ */
  function revealRow(i) {
    if (i < 0) return;
    if (i >= C.limit) showMore(i + PAGE);
    const r = $$('#clGrid .ccard')[i]; if (r) r.scrollIntoView({ block: 'nearest' });
  }

  function render() {
    if (!C.built) build();
    renderSortOptions();
    if (C.sel.size) { const all = new Set(S.db.clips.map((c) => c.id)); for (const id of [...C.sel]) if (!all.has(id)) C.sel.delete(id); }
    const L = C.listed = list();
    C.visible = L.map((c) => c.id);
    renderFilter();
    renderActiveFilters();
    renderLast();
    if (!canStats()) C.view = 'list';
    renderRecent();
    const stats = C.view === 'stats';
    $('#clView').classList.toggle('hidden', !canStats());
    $$('#clView button').forEach((b) => pressBtn(b, b.dataset.view === C.view));
    for (const [s, off] of [['#clGrid', stats], ['#clSort', stats], ['#clStats', !stats]]) $(s).classList.toggle('hidden', off);
    if (stats) return renderStats(L);
    renderActs(L);
    const grid = $('#clGrid');
    // 条件や並べ替えを変えたら先頭から。ほかの人の変更などで描き直すだけなら、出していた所まで・同じ位置のまま
    const cond = JSON.stringify([C.sort, C.q, C.vis, C.statIds ? [...C.statIds.ids] : [], ...[C.games, C.codes, C.labels, C.teams, C.owners].map((s) => [...s])]);
    const recond = cond !== C.cond, st = recond ? 0 : grid.scrollTop;
    if (recond) C.limit = 0;
    C.cond = cond; C.limit = Math.min(L.length, Math.max(PAGE, C.limit));
    grid.classList.add('list'); // カード表示はなくした（利用者の指定）。いつもリスト表示
    shownCols = COLS.filter((col) => !(window.KFR_PHONE && ['owner', 'team', 'len', 'note'].includes(col.k)) && L.some(col.has)); // iPad も Mac と同じ列（入りきらない分は横にスクロール）
    grid.style.setProperty('--clcols', `14px minmax(0, 4fr) ${shownCols.map((col) => col.w).join(' ')}`);
    const emptyBody = S.db.clips.length
      ? '<p>絞り込み条件を減らしてください。</p><button class="btn sm sec" data-clear>絞り込みをクリア</button>'
      : (isCoach() && !window.KFR_PHONE
        ? '<p>「分析」タブで試合を再生しながらコードボタンを押すと、クリップが作られます。</p><button class="btn sm" data-goto="analyze">分析タブを開く</button>'
        : '<p>まだクリップが共有されていません。</p>');
    grid.innerHTML = L.length ? (`<div class="lhead"><span></span><span>タイトル・試合</span>${shownCols.map((col) => `<span>${col.head}</span>`).join('')}</div>` + rowsHtml(0, C.limit) + moreHtml()) :
      `<div class="empty"><h3>${S.db.clips.length ? '該当するクリップがありません' : 'まだクリップがありません'}</h3>${emptyBody}</div>`;
    grid.scrollTop = st;
    // 条件・並べ替えを変えても、選んでいるクリップが残っていれば見える位置へ（画面ごと動く iPad の縦・スマホでは、検索欄が隠れるので動かさない）
    if (recond && C.sel.size && grid.scrollHeight > grid.clientHeight + 1) revealRow(C.visible.indexOf(C.sel.has(C.lead) ? C.lead : C.visible.find((id) => C.sel.has(id))));
    watchMore();
    $('#clSort').value = C.sort;
  }


  // ---------------------------------------------------------------- 集計表（コーチ・管理者。スマホでは出さない。決まりはデータ仕様書 5.10）
  const canStats = () => isCoach() && !window.KFR_PHONE;
  const AXES_KEY = 'kfr.statsAxes';
  function savedAxes() { try { return JSON.parse(localStorage.getItem(AXES_KEY)) || {}; } catch (_) { return {}; } }
  /** 今の縦・横。覚えているものがなければ、縦はコード、横は「成功・失敗」のあるグループ */
  function pickAxes(all) {
    const w = savedAxes(); const by = (id) => all.find((a) => a.id === id);
    const row = by(w.row) || by('code') || all[0] || null;
    const col = w.col === '' ? null : [by(w.col), all.find((a) => a.result), by('period'), by('game')].find((a) => a && a !== row) || null;
    return { row, col };
  }
  function setAxes(row, col) {
    try { localStorage.setItem(AXES_KEY, JSON.stringify({ row, col })); } catch (_) {}
    C.cell = null; render();
  }
  const axisName = (a, v) => (v === ST.TOTAL ? '合計' : v === ST.NONE ? '（なし）' : a.name(v) || '（名前なし）');
  /** 選んだマスの名前（新しいプレイリスト・まとめの題名の最初の値にも使う） */
  function cellName() {
    const { row, col } = C.stats; const { r, c } = C.cell;
    const part = (a, v) => (!a || v === ST.TOTAL ? '' : v === ST.NONE ? `${a.label}なし` : axisName(a, v));
    return [part(row, r), part(col, c)].filter(Boolean).join(' × ') || 'すべてのクリップ';
  }
  const cellIds = () => (C.stats && C.cell ? C.stats.t.cell(C.cell.r, C.cell.c).ids : []);
  function renderStats(L) {
    const box = $('#clStats'); const top = box.scrollTop; const left = box.scrollLeft;
    const gd = (c) => (game(c.gameId) || {}).date || '';
    // 再生の順は、試合の古い順 → 試合の中の時間順
    const list = ST.withoutCopies(L, S.db.clips).sort((a, b) => gd(a).localeCompare(gd(b)) || String(a.gameId).localeCompare(String(b.gameId)) || a.start - b.start);
    const all = ST.axes(S.db, { teamOf: clipTeam, gameName: gameLabel }).filter((a) => list.some((c) => a.of(c).length));
    const { row, col } = pickAxes(all);
    const t = ST.pivot(list, row, col, S.db.labels);
    C.stats = { row, col, t };
    if (C.cell && !cellIds().length) C.cell = null;
    const rows = [...t.rows, ST.TOTAL]; const cols = [...t.cols, ST.TOTAL];
    const max = Math.max(1, ...t.rows.flatMap((r) => (col ? t.cols : cols).map((c) => t.cell(r, c).n)));
    const td = (r, c, i, j) => {
      const x = t.cell(r, c); const total = r === ST.TOTAL || (col && c === ST.TOTAL);
      const totCol = !!(col && c === ST.TOTAL);
      const p = t.rated(r, c) ? ST.rate(x) : null;
      const on = C.cell && C.cell.r === r && C.cell.c === c;
      const sum = ST.cellSummary(axisName(row, r), col ? axisName(col, c) : '合計', x, p);
      return `<td class="${[total ? 'tot' : '', totCol ? 'tot-col' : '', on ? 'on' : ''].filter(Boolean).join(' ')}"${total || !x.n ? '' : ` style="--h:${Math.round((x.n / max) * 45)}%"`}>${x.n
        ? `<button data-cell="${i},${j}" aria-pressed="${!!on}" aria-label="${esc(sum)}" title="${esc(sum)}"><b>${x.n}</b>${p === null ? '' : `<small>${p}%<i>${x.made}/${x.made + x.missed}</i></small>`}</button>` : '<span>・</span>'}</td>`;
    };
    const opts = (cur, none) => `${none ? `<option value=""${cur ? '' : ' selected'}>（なし）</option>` : ''}${all.map((a) => `<option value="${esc(a.id)}"${cur && a.id === cur.id ? ' selected' : ''}>${esc(a.label)}</option>`).join('')}`;
    const owners = [...new Set(S.db.clips.map((c) => c.createdBy || ''))].sort((a, b) => (a === S.me ? -1 : b === S.me ? 1 : userName(a).localeCompare(userName(b), 'ja')));
    const one = C.owners.size === 1 ? [...C.owners][0] : null;
    const shared = ST.sharedGames(list); const copies = L.length - list.length;
    const noRateYet = list.length > 0 && ST.rate(t.cell(ST.TOTAL, ST.TOTAL)) === null;
    const notes = [
      noRateYet ? '成功率は「成功」「失敗」のラベルをクリップに付けると表示されます。' : '',
      copies ? `複製したクリップ${copies}本は、もとのクリップと同じものなので数えていません。` : '',
      all.some((a) => a.id === 'lg:選手') ? '' : '選手ごとに数えるには、設定 → コード設定 → ラベル で「選手」に名前を足し、クリップに付けてください。',
      '成功率は「成功」「失敗」のラベルが付いたクリップの本数で出します。1本に同じグループのラベルが2つ付いていると両方に数えるので、足した数と合計が違うことがあります。',
      '他の人の「自分だけ」のクリップは数えていません。',
    ].filter(Boolean);
    const emptyStatBtn = S.db.clips.length
      ? '<button class="btn sm sec" data-clear>絞り込みをクリア</button>'
      : (isCoach() && !window.KFR_PHONE ? '<button class="btn sm sec" data-goto="analyze">分析タブを開く</button>' : '');
    box.innerHTML = `
      <div class="cs-ctl">
        <label>縦 <select class="sel sm" data-ax="row">${opts(row)}</select></label>
        <button class="btn sm sec" data-ax-swap title="縦と横を入れ替える"${row && col ? '' : ' disabled'}>⇄ 入れ替え</button>
        <label>横 <select class="sel sm" data-ax="col">${opts(col, true)}</select></label>
        <label>誰の記録 <select class="sel sm" data-ax="owner"><option value="*"${C.owners.size ? '' : ' selected'}>全員</option>${C.owners.size > 1 ? `<option value="**" selected>絞り込みの${C.owners.size}人</option>` : ''}${owners.map((o) => `<option value="${esc(o)}"${one === o ? ' selected' : ''}>${esc(o === S.me ? '自分' : userName(o) || '不明')}</option>`).join('')}</select></label>
        <div class="hspacer"></div>
        <button type="button" class="fhelp-btn" data-sthelp aria-expanded="${C.statsHelpOpen}" title="集計の数え方と成功率のルール">? 集計の見方</button>
      </div>
      <div class="cs-notes fhow muted small${C.statsHelpOpen ? '' : ' hidden'}">${notes.map((n) => `<p>${n}</p>`).join('')}</div>
      ${shared ? `<p class="small cs-warn" style="margin:0 0 8px"><b>注意: 2人以上が記録した試合が${shared}つあります。</b>同じプレーを2回数えていることがあるので、「誰の記録」で1人を選ぶと確かです。</p>` : ''}
      ${list.length ? `<div class="cs-wrap"><table class="cs-t"><thead><tr><th>${esc(row ? row.label : '')}</th>${cols.map((c) => { const cls = [C.cell && C.cell.c === c ? 'hl' : '', col && c === ST.TOTAL ? 'tot-col' : ''].filter(Boolean).join(' '); return `<th${cls ? ` class="${cls}"` : ''}>${esc(col ? axisName(col, c) : '合計')}</th>`; }).join('')}</tr></thead>
        <tbody>${rows.map((r, i) => `<tr${r === ST.TOTAL ? ' class="tot-row"' : ''}><th${C.cell && C.cell.r === r ? ' class="hl"' : ''}>${esc(axisName(row, r))}</th>${cols.map((c, j) => td(r, c, i, j)).join('')}</tr>`).join('')}</tbody></table></div>`
    : `<div class="empty"><h3>数えるクリップがありません</h3><p>${S.db.clips.length ? '絞り込み条件を減らしてください。' : '「分析」タブでクリップを作ると、ここで数えられます。'}</p>${emptyStatBtn}</div>`}`;
    box.scrollTop = top; box.scrollLeft = left;
    renderStatActs(list, L.length);
  }
  function renderStatActs(list, shown = list.length) {
    const ids = cellIds();
    const dur = ids.length ? ids.reduce((s, id) => { const c = get('clips', id); return s + (c ? c.end - c.start : 0); }, 0) : 0;
    const countTxt = shown < S.db.clips.length ? `全${S.db.clips.length}本中 ${list.length}本を集計` : `${list.length}本を集計`;
    $('#clActs').innerHTML = ids.length ? `
      ${sitePendingHtml()}${privHtml()}<b class="cs-name">${esc(cellName())}</b><span class="muted">${ids.length}本（合計 ${fmtTime(dur)}）</span>
      <button class="btn sm sec" data-a="play">▶ 再生</button>
      <button class="btn sm sec" data-a="add">${addClipsLabel()}</button>
      <button class="btn sm sec" data-a="tolist" title="この${ids.length}本を選んだ形で一覧を開く">一覧で見る</button>
      <div class="hspacer"></div><button class="link" data-a="none">選択解除</button>`
      : `${sitePendingHtml()}${privHtml()}<span class="muted">${countTxt}</span>`;
  }
  function onStatsClick(t) {
    const v = t.closest('[data-view]');
    if (v) { if (v.dataset.view !== C.view) { C.view = v.dataset.view; C.sel.clear(); C.cell = null; render(); } return true; }
    if (t.closest('[data-sthelp]')) { C.statsHelpOpen = !C.statsHelpOpen; render(); return true; }
    if (t.closest('[data-ax-swap]')) { setAxes(C.stats.col.id, C.stats.row.id); return true; }
    const b = t.closest('[data-cell]'); if (!b) return false;
    const [i, j] = b.dataset.cell.split(',').map(Number);
    C.cell = { r: [...C.stats.t.rows, ST.TOTAL][i], c: [...C.stats.t.cols, ST.TOTAL][j] };
    render();
    playQueue(cellIds(), 0);
    return true;
  }
  function onStatsChange(s) {
    const k = s.dataset.ax; const { row, col } = C.stats; const id = (a) => (a ? a.id : '');
    if (k === 'owner') { if (s.value !== '**') { C.owners = new Set(s.value === '*' ? [] : [s.value]); C.cell = null; render(); } return; }
    // 縦と横に同じものを選んだら入れ替える
    if (k === 'row') setAxes(s.value, s.value === id(col) ? id(row) : id(col));
    else if (s.value && s.value === id(row)) { if (col) setAxes(col.id, s.value); else { toast('縦と同じものは選べません'); render(); } } else setAxes(id(row), s.value);
  }

  // ---------------------------------------------------------------- 拡大表示（映像とキャプションを一緒に大きく）
  function openZoom(id) {
    saveCaption(false);
    const pool = C.view === 'stats' ? C.queue : C.visible; // 集計では、再生中のマスのクリップだけを順に
    const ids = pool && pool.includes(id) ? pool : [id];
    if (C.player) C.player.pause();
    const ov = document.createElement('div');
    ov.className = 'zoomv';
    ov.innerHTML = `
      <div class="zv-main">
        <div class="vwrap zv-video"><video preload="auto"></video><div class="vmsg hidden"></div></div>
        <div class="zv-reel hidden"><iframe allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen loading="lazy" title="Instagram"></iframe></div>
        <div class="zv-seek">
          <button type="button" class="btn sm" data-z="play" title="再生・停止 (Space)">▶</button>
          <input type="range" class="tr-bar zv-bar" min="0" max="1000" step="1" value="0" aria-label="再生位置">
          <span class="mono small zv-time">0:00 / 0:00</span>
        </div>
        <div class="pctl zv-ctl">
          <button data-z="prev" title="前のクリップ (⇧Tab)">◀ 前</button>
          <button data-z="back" title="3秒戻る">«3</button>
          <button data-z="fwd" title="3秒進む">3»</button>
          <button data-z="next" title="次のクリップ (Tab)">次 ▶</button>
          ${[0.25, 0.5, 1].map((r) => `<button data-zrate="${r}" aria-pressed="${r === 1}" title="再生の速さ ${r}x">${r}x</button>`).join('')}
          <button data-z="loop" aria-pressed="false" title="同じクリップを繰り返す">ループ</button>
        </div>
      </div>
      <aside class="zv-info"></aside>
      <button class="x zv-close" data-z="close" title="閉じる (Esc)">×</button>`;
    document.body.appendChild(ov);
    const v = ov.querySelector('video');
    const zbar = ov.querySelector('.zv-bar'), ztime = ov.querySelector('.zv-time'), zplay = ov.querySelector('[data-z="play"]');
    const P = new Player(v, { onError: (g) => { const m = ov.querySelector('.vmsg'); m.innerHTML = playErrorHtml(g); m.classList.remove('hidden'); } });
    v.addEventListener('loadeddata', () => ov.querySelector('.vmsg').classList.add('hidden'));
    v.addEventListener('click', () => P.toggle());
    attachScrub(ov.querySelector('.zv-video'), { getPlayer: () => P, clampToRange: true });
    KFRMarks.attachMarks(P, ov.querySelector('.zv-video'), () => (C.zoom ? KFRMarks.marksIn(get('clips', C.zoom.ids[C.zoom.i])) : []));
    const zTick = () => {
      const Z = C.zoom; if (!Z) return;
      const c = get('clips', Z.ids[Z.i]); if (!c) return;
      const len = Math.max(0.1, c.end - c.start), rel = clamp(P.time - c.start, 0, len);
      if (!Z.drag) zbar.value = Math.round((rel / len) * 1000);
      ztime.textContent = `${fmtTime(rel, true)} / ${fmtTime(len, true)}`;
      zplay.textContent = P.paused ? '▶' : '❚❚';
      zplay.setAttribute('aria-label', P.paused ? '再生' : '停止');
    };
    const onZUp = () => { if (C.zoom) C.zoom.drag = false; };
    addEventListener('pointerup', onZUp);
    zbar.addEventListener('pointerdown', () => { if (C.zoom) C.zoom.drag = true; });
    zbar.addEventListener('input', () => {
      const Z = C.zoom; const c = Z && get('clips', Z.ids[Z.i]); if (!c) return;
      P.v.currentTime = c.start + (zbar.value / 1000) * Math.max(0.1, c.end - c.start);
      zTick();
    });
    for (const ev of ['timeupdate', 'seeked', 'play', 'pause', 'loadedmetadata']) v.addEventListener(ev, zTick);
    C.zoom = { ov, P, ids, i: Math.max(0, ids.indexOf(id)), rate: C.rate, loop: C.loop, drag: false, onZUp };
    zoomPlay();
    ov.addEventListener('click', async (e) => {
      const op = e.target.closest('[data-openpl]');
      if (op) { closeZoom(); S.views.playlists.open(op.dataset.openpl); setTab('playlists'); return; }
      const b = e.target.closest('[data-z],[data-zrate],[data-zact]'); if (!b) return;
      const Z = C.zoom;
      if (b.dataset.zrate) { Z.rate = +b.dataset.zrate; Z.P.rate(Z.rate); return zoomInfo(); }
      const z = b.dataset.z, a = b.dataset.zact, c = get('clips', Z.ids[Z.i]);
      if (z === 'close') return closeZoom();
      if (z === 'play') { Z.P.toggle(); b.blur(); return; }
      if (z === 'prev') return zoomStep(-1);
      if (z === 'next') return zoomStep(1);
      if (z === 'back') { Z.P.v.currentTime = Math.max(c ? c.start : 0, Z.P.time - 3); return; }
      if (z === 'fwd') { Z.P.v.currentTime = Math.min(c ? c.end : Z.P.time + 3, Z.P.time + 3); return; }
      if (z === 'loop') { Z.loop = !Z.loop; Z.P.loop = Z.loop; return zoomInfo(); }
      if (!c) return;
      if (a === 'labels') { await labelPicker(b, [c.id]); return zoomInfo(); }
      if (a === 'edit') { await clipEditor({ ids: [c.id] }); return zoomInfo(); }
      if (a === 'marks') { Z.P.pause(); await openMarkEditor(c.id); return zoomInfo(); }
      if (a === 'openreel') { const rl = clipReel(c); if (rl) api.openExternal(rl.url); return; }
      if (a === 'add') return addClipsMenu(b, [c.id]);
    });
  }
  async function zoomPlay() {
    const Z = C.zoom; if (!Z) return;
    const c = get('clips', Z.ids[Z.i]);
    const r = clipReel(c);
    const vw = Z.ov.querySelector('.zv-video'), zr = Z.ov.querySelector('.zv-reel'), ifr = zr && zr.querySelector('iframe');
    const zseek = Z.ov.querySelector('.zv-seek');
    $$('[data-z="back"],[data-z="fwd"],[data-z="loop"],[data-zrate]', Z.ov).forEach((b) => { b.hidden = !!r; });
    if (r) {
      Z.P.unload();
      if (vw) vw.classList.add('hidden');
      if (zseek) zseek.classList.add('hidden');
      if (zr) zr.classList.remove('hidden');
      if (ifr && Z.reelSrc !== r.embed) { ifr.src = Z.reelSrc = r.embed; }
      return zoomInfo();
    }
    if (zr) zr.classList.add('hidden');
    if (ifr && Z.reelSrc) { ifr.removeAttribute('src'); Z.reelSrc = ''; }
    if (vw) vw.classList.remove('hidden');
    if (zseek) zseek.classList.remove('hidden');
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
      return `<button class="zv-pl" data-openpl="${p.id}" title="このプレイリストを開く">${esc(p.name)} ${pubBadge('playlist', p, { compact: true })}${i >= 0 && rows.length > 1 ? `<small>#${i + 1} ${esc(rows[i].name || '')}</small>` : ''}</button>`;
    }).join('');
  }
  /** このクリップの止める印の数（ないときは何も出さない） */
  function markLine(c, zoom) {
    const n = KFRMarks.marksIn(c).length;
    const fix = !isCoach() ? '' : zoom ? ' <button class="link" data-zact="marks">直す</button>' : ` <button class="link" data-a="marks1" data-cid="${c.id}">直す</button>`;
    return n ? `<div class="small muted mk-line">⏸ 止める印 ${n}か所${fix}</div>` : '';
  }
  function zoomInfo() {
    const Z = C.zoom; if (!Z) return;
    const c = get('clips', Z.ids[Z.i]);
    const box = Z.ov.querySelector('.zv-info');
    if (!c) { box.innerHTML = '<p class="muted">このクリップは削除されました</p>'; return; }
    const g = game(c.gameId) || {};
    const r = clipReel(c);
    const ls = (c.labels || []).map(label).filter(Boolean);
    const cd = code(c.codeId);
    box.innerHTML = `
      <div class="muted small">${Z.i + 1} / ${Z.ids.length}</div>
      <h2>${esc(clipTitle(c))} ${pubBadge('clip', c)}</h2>
      <div class="zv-meta">
        ${cd ? `<div><span>コード</span><b><i class="dot" style="background:${esc(cd.color)}"></i> ${esc(cd.name)}</b></div>` : ''}
        ${clipTeam(c) ? `<div><span>チーム</span><b>${esc(clipTeam(c))}</b></div>` : ''}
        ${r ? `<div><span>種別</span><b>${esc(reelLabel(r))} <button type="button" class="link" data-zact="openreel">Instagram で開く ↗</button></b></div>`
          : `<div><span>試合</span><b>${esc(gameLabel(g))}${g.opponent && !isSingle(g) ? ' vs ' + esc(g.opponent) : ''}</b></div>
             <div><span>位置</span><b>${[c.period, isSingle(g) ? '' : fmtTime(c.start) + '〜' + fmtTime(c.end), fmtDur(c.end - c.start)].filter(Boolean).map(esc).join(' ・ ')}</b></div>`}
        ${r && c.period ? `<div><span>期</span><b>${esc(c.period)}</b></div>` : ''}
        <div><span>作成</span><b>${esc(c.createdBy === S.me ? '自分' : userName(c.createdBy))}</b></div>
        <div><span>プレイリスト</span><b class="zv-pls">${clipPlaylistsHTML(c.id)}</b></div>
      </div>
      <div class="tags zv-tags">${ls.map((l) => `<span>${esc(l.name)}</span>`).join('') || '<em class="muted small">ラベルなし</em>'}</div>
      ${c.note ? `<div class="coach"><b>キャプション</b>${esc(c.note)}</div>` : ''}
      ${r ? '' : markLine(c, true)}
      <div class="zv-acts">
        <button class="btn sm sec" data-zact="labels">ラベルを編集</button>
        <button class="btn sm sec" data-zact="edit">情報を編集</button>
        ${!r && isCoach() ? '<button class="btn sm sec" data-zact="marks">止める印・描画</button>' : ''}
        <button class="btn sm sec" data-zact="add">${addClipsLabel()}</button>
      </div>`;
    $$('[data-zrate]', Z.ov).forEach((b) => pressBtn(b, +b.dataset.zrate === Z.rate));
    const lp = Z.ov.querySelector('[data-z="loop"]'); if (lp) pressBtn(lp, Z.loop);
    const zp = Z.ov.querySelector('[data-z="prev"]'); if (zp) zp.disabled = Z.i <= 0;
    const zn = Z.ov.querySelector('[data-z="next"]'); if (zn) zn.disabled = Z.i >= Z.ids.length - 1;
  }
  function closeZoom() {
    const Z = C.zoom; if (!Z) return;
    const lastId = Z.ids[Z.i];
    if (Z.onZUp) removeEventListener('pointerup', Z.onZUp);
    const ifr = Z.ov.querySelector('.zv-reel iframe');
    if (ifr) ifr.removeAttribute('src');
    Z.P.unload(); Z.ov.remove(); C.zoom = null;
    if (lastId && C.view === 'list' && C.visible.includes(lastId)) {
      const idx = C.visible.indexOf(lastId);
      C.sel = new Set([lastId]); C.anchor = C.lead = lastId;
      playQueue(C.visible, idx, false);
      $$('#clGrid .ccard').forEach((x) => x.classList.toggle('sel', x.dataset.cid === lastId));
      revealRow(idx); renderActs(C.listed);
    }
  }
  function zoomKey(e) {
    const c = comboOf(e);
    if (c === 'Escape' || c === 'x') { e.preventDefault(); return closeZoom(); }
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
    if (opts.ids) saveCaption(false);
    const clips = (opts.ids || []).map((id) => get('clips', id)).filter(Boolean);
    const create = opts.create || null;
    const many = !create && clips.length > 1;
    const one = !create && clips.length === 1 ? clips[0] : null;
    const oneReel = !!(one && isReelClip(one));
    const KEEP = '__keep';
    const same = (f) => (clips.length && clips.every((c) => (c[f] || '') === (clips[0][f] || '')) ? clips[0][f] || '' : KEEP);
    const cur = { codeId: create ? '' : same('codeId'), teamId: create ? '' : same('teamId'), period: create ? '' : same('period'), visibility: create ? defaultVisibility('clips') : same('visibility') || 'all' };
    const keepOpt = (v) => (many ? `<option value="${KEEP}"${v === KEEP ? ' selected' : ''}>（変更しない）</option>` : '');
    const codeOpts = codeLists().map((l) => `<optgroup label="${esc(l.name)}">${listCodes(l.id).map((c) => `<option value="${c.id}"${cur.codeId === c.id ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</optgroup>`).join('');
    const mine = create || clips.every((c) => c.createdBy === S.me);
    const labelsOf = new Set(one ? one.labels || [] : []);
    const groups = sorted('labelGroups').map((g) => [g, S.db.labels.filter((l) => l.groupId === g.id).sort(byOrder)]).filter(([, ls]) => ls.length);
    const r = await modal(create ? `クリップをアップロード（${create.length}本）` : many ? `${clips.length}本のクリップの情報` : 'クリップの情報', `
      ${create ? `<div class="fld"><span>タイトル</span>${create.map((it, i) => `<input type="text" name="title${i}" value="${esc(it.title)}" style="margin-bottom:4px">`).join('')}</div>` : ''}
      ${oneReel ? `<label class="fld"><span>Instagram リール・投稿のリンク（URL）</span><input type="url" name="reelUrl" id="clEditReelUrl" value="${esc(one.reelUrl || '')}" placeholder="https://www.instagram.com/reel/..."></label><p class="small pb-reel-msg muted" id="clEditReelMsg"></p>` : ''}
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
      <label class="fld"><span>キャプション（コーチのポイント。プレイリストで映像に小さい文字で出ます）</span><textarea name="note" rows="3" placeholder="${many ? '（空欄なら変更しない）' : '選手に見てほしいこと'}">${esc(one ? one.note || '' : '')}</textarea></label>
      ${create ? '<p class="muted small">ファイルはチームのフォルダの「クリップ素材」に置かれます（大きさの上限なし。再生できない形式は自動で変換）。あとから「情報を編集」でいつでも直せます。</p>' : ''}`,
    [['cancel', 'キャンセル', 'sec'], ['ok', create ? 'アップロード' : '保存', '']], { width: 620, onOpen: oneReel ? (ov) => {
      const inp = $('#clEditReelUrl', ov), msg = $('#clEditReelMsg', ov), ok = $('[data-act="ok"]', ov);
      const sync = () => {
        const p = KFRPlaybook.parseReelUrl(inp.value);
        msg.textContent = !inp.value.trim() ? 'リンクを入力してください' : p ? `✓ ${reelLabel(p)}のリンクを読み取りました` : 'Instagram のリール・投稿のリンクを貼ってください（例: https://www.instagram.com/reel/...）';
        msg.className = 'small pb-reel-msg ' + (p ? 'ok' : 'sp-warn');
        ok.disabled = !p;
      };
      inp.addEventListener('input', sync);
      sync();
    } : undefined });
    if (r.act !== 'ok') return null;
    const v = r.vals;
    const labels = S.db.labels.filter((l) => v['lb_' + l.id]).map((l) => l.id);
    if (create) return { ...v, labels };
    const ups = clips.map((c) => {
      const u = { id: c.id, updatedAt: Date.now() };
      for (const f of ['codeId', 'teamId', 'period']) if (v[f] !== KEEP && v[f] !== undefined) u[f] = v[f];
      if (mine && v.visibility && v.visibility !== KEEP) u.visibility = v.visibility;
      if (one) {
        u.title = String(v.title || '').trim(); u.labels = labels; u.note = String(v.note || '').trim();
        if (oneReel) { const p = KFRPlaybook.parseReelUrl(v.reelUrl); if (p) u.reelUrl = p.url; }
      }
      else if (String(v.note || '').trim()) u.note = String(v.note).trim();
      return u;
    });
    put('clips', ups);
    toast(`${ups.length}本の情報を保存しました`);
    return ups;
  }

  /** Instagram リール・投稿のリンクを単体クリップとして追加（動画実体は持たず、オフラインでも記録可） */
  async function addReelClip() {
    const codeOpts = codeLists().map((l) => `<optgroup label="${esc(l.name)}">${listCodes(l.id).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</optgroup>`).join('');
    const groups = sorted('labelGroups').map((g) => [g, S.db.labels.filter((l) => l.groupId === g.id).sort(byOrder)]).filter(([, ls]) => ls.length);
    const vis = defaultVisibility('clips');
    const r = await modal('Instagram クリップを追加', `
      <label class="fld"><span>Instagram リール・投稿のリンク（URL）</span><input type="url" name="reelUrl" id="clReelUrl" autocomplete="off" placeholder="https://www.instagram.com/reel/... または /p/..."></label>
      <p class="small pb-reel-msg muted" id="clReelMsg"></p>
      <label class="fld"><span>タイトル（省略可）</span><input type="text" name="title" maxlength="80" placeholder="例：スペーシングの見本（空欄ならコード・ラベル等から自動）"></label>
      <div class="row2">
        <label class="fld"><span>コード</span><select name="codeId"><option value="">（コードなし）</option>${codeOpts}</select></label>
        <label class="fld"><span>チーム</span><select name="teamId"><option value="">（なし）</option>${teamsSorted().map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></label>
      </div>
      <div class="row2">
        <label class="fld"><span>期</span><select name="period">${['', '1Q', '2Q', '3Q', '4Q', 'OT'].map((p) => `<option value="${p}">${p || 'なし'}</option>`).join('')}</select></label>
        <label class="fld" title="${esc(visHelp('private'))}"><span>公開範囲</span><select name="visibility">${Object.entries(VIS).map(([k, n]) => `<option value="${k}"${vis === k ? ' selected' : ''}>${k === 'private' ? '🔒 ' : ''}${n}</option>`).join('')}</select></label>
      </div>
      <div class="fld"><span>ラベル（いくつでも）</span><div class="lbtns ce-labels">${groups.map(([g, ls]) => ls.map((l) => `<label class="lchk" style="--c:${esc(g.color)}"><input type="checkbox" name="lb_${l.id}"><span>${esc(l.name)}</span></label>`).join('')).join('') || '<span class="muted small">ラベルは「設定」タブで追加できます</span>'}</div></div>
      <label class="fld"><span>キャプション（コーチのポイント。プレイリスト・選手画面にも出ます）</span><textarea name="note" rows="3" placeholder="選手に見てほしいこと"></textarea></label>
      <p class="muted small">公開アカウントのリール・投稿は、クリップ・プレイリスト・プレーブック・選手画面の中で表示できます（再生できないときは「Instagram で開く」から見られます）。動画の書き出し（mp4）には含まれません。</p>`,
    [['cancel', 'キャンセル', 'sec'], ['ok', '追加', '']], { width: 620, onOpen: (ov) => {
      const inp = $('#clReelUrl', ov), msg = $('#clReelMsg', ov), ok = $('[data-act="ok"]', ov);
      const sync = () => {
        const p = KFRPlaybook.parseReelUrl(inp.value);
        msg.textContent = !inp.value.trim() ? '' : p ? `✓ ${reelLabel(p)}のリンクを読み取りました` : 'Instagram のリール・投稿のリンクを貼ってください（例: https://www.instagram.com/reel/...）';
        msg.className = 'small pb-reel-msg ' + (!inp.value.trim() ? 'muted' : p ? 'ok' : 'sp-warn');
        ok.disabled = !p;
      };
      inp.addEventListener('input', sync);
      ok.disabled = true;
      setTimeout(() => inp.focus(), 0);
    } });
    if (r.act !== 'ok') return;
    const v = r.vals;
    const p = KFRPlaybook.parseReelUrl(v.reelUrl);
    if (!p) return toast('Instagram のリンクを読み取れませんでした', 'err');
    const labels = S.db.labels.filter((l) => v['lb_' + l.id]).map((l) => l.id);
    const now = Date.now();
    const [added] = put('clips', {
      gameId: '', start: 0, end: 0, reelUrl: p.url, title: String(v.title || '').trim(),
      codeId: v.codeId || '', teamId: v.teamId || '', period: v.period || '',
      labels, note: String(v.note || '').trim(), visibility: v.visibility || vis,
      mode: 'instagram', createdAt: now, updatedAt: now,
    });
    const step = HISTORY.commit();
    undoToast('Instagram クリップを追加しました', step);
    if (added) {
      C.sel = new Set([added.id]); C.anchor = C.lead = added.id;
      render();
      const idx = C.visible.indexOf(added.id);
      if (idx >= 0) { playQueue(C.visible, idx); revealRow(idx); }
      renderActs(C.listed);
    }
  }

  /** 短い動画を「クリップ」としてそのままアップロード */
  async function uploadClips() {
    if (offlineStop('クリップのアップロードは')) return;
    let files;
    try { files = await api.pickVideos(); } catch (e) { return toast('ファイルを選ぶ画面を開けませんでした: ' + e.message, 'err', 6000); }
    if (!files || !files.length) return;
    let r;
    try { r = await api.probeGames(files); } catch (e) { return toast(e.message, 'err'); }
    for (const er of r.errors) toast(`${er.file}: ${er.error}`, 'err', 6000);
    if (!r.added.length) return;
    if (!(await askLighten(r.added))) return; // 重い録画は、軽くしてから入れるか聞く（src/lighten.js）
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
        originalSize: it.info.size, uploadedBy: S.me, uploaderName: S.myName, video: { state: 'copying', transcoded: !it.asIsPossible || !!it.info.lite, startedAt: Date.now(), ...upDev() },
      }, { silent: true });
      put('clips', {
        gameId: gid, start: 0, end: it.info.duration, title, codeId: v.codeId || '', teamId: v.teamId || '', period: v.period || '',
        labels: v.labels, note: String(v.note || '').trim(), visibility: v.visibility || defaultVisibility('clips'), mode: 'upload', createdAt: Date.now(), updatedAt: Date.now(),
      }, { history: false }); // 映像ファイルの追加は ⌘Z で戻さない（消すときは「削除」）
      if (it.thumb) api.gameThumb({ gameId: gid, thumb: it.thumb }).then((t) => put('games', { id: gid, thumbRel: t.rel }, { silent: true })).catch(() => {});
      const jobId = startJob('クリップをアップロード', { goto: 'clips', gotoLabel: 'クリップ画面へ', hint: 'もう一度ファイルを選んでアップロードできます' });
      api.addGame({ gameId: gid, title, file: it.file, info: it.info, playable: true, folder: 'single', jobId })
        .then((x) => { put('games', { id: gid, video: { state: 'ready', rel: x.rel, size: x.size, height: x.height, transcoded: x.transcoded, readyAt: Date.now() } }); S.present[x.rel] = true; })
        .catch((e) => { put('games', { id: gid, video: { ...(game(gid) || {}).video, state: 'failed', error: e.message.split('\n')[0] } }); jobError(e, jobId); });
      n++;
    }
    toast(`${n}本のクリップを追加しました。チームのフォルダへのコピーが終わると全員が見られます。`, '', 6000);
    render();
  }

  /** アップロードしたクリップを消したら、入れ物（映像ファイル）も片付ける */
  function cleanupSingles(gameIds) {
    if (S.health && S.health.cutOff) return; // オフライン: 映像ファイルを消せないので、入れ物は残す（一覧には出ない）
    const rels = [];
    for (const gid of new Set(gameIds)) {
      const g = game(gid);
      if (!isSingle(g) || S.db.clips.some((c) => c.gameId === gid)) continue;
      rels.push(...[(g.video || {}).rel, g.thumbRel].filter(Boolean));
      del('games', [gid]);
    }
    if (rels.length) removeTeamFiles(rels); // まとめて1回。移せなかったら知らせる
  }

  // ---------------------------------------------------------------- プレビュー再生
  /** タブを最初に開いたときは、一覧の先頭を再生する（戻ってきたときは、止めたまま） */
  function show() {
    render();
    if (C.started || !C.visible.length) return;
    C.started = true;
    if (C.qi < 0) playQueue(C.visible, 0, Player.autoplayOk());
  }

  async function playQueue(ids, i = 0, auto = true) {
    if (auto) rememberFilter();
    C.queue = ids; C.qi = i;
    await playCurrent(auto);
  }
  function syncPrevNav() {
    const pv = $('[data-p="prev"]', el), nx = $('[data-p="next"]', el);
    if (pv) pv.disabled = C.qi <= 0;
    if (nx) nx.disabled = C.qi < 0 || C.qi >= C.queue.length - 1;
  }
  function clearPrevReel() {
    const box = $('#clReel', el), ifr = box && box.querySelector('iframe');
    if (box) box.classList.add('hidden');
    if (ifr && C.reelSrc) { ifr.removeAttribute('src'); C.reelSrc = ''; }
  }
  function renderCapState() {
    const st = $('#clCapSt'); if (!st) return;
    const c = get('clips', (C.queue || [])[C.qi]);
    const active = c && C.capCid === c.id ? C.capState : '';
    st.textContent = active === 'dirty' ? '保存待ち…' : active === 'saved' ? '✓ 保存済み' : '';
    st.classList.toggle('ok', active === 'saved');
  }
  function saveCaption(now) {
    clearTimeout(C.capTimer);
    const cap = $('#clCap'); if (!cap || !cap.dataset.cid) return;
    const c = get('clips', cap.dataset.cid); if (!c) return;
    const v = cap.value.replace(/\s+$/, '');
    if ((c.note || '') === v) {
      if (C.capCid === c.id && C.capState === 'dirty') { C.capState = 'saved'; renderCapState(); }
      return;
    }
    C.capCid = c.id;
    C.capState = 'saved';
    put('clips', { id: c.id, note: v, updatedAt: Date.now() });
    renderCapState();
    if (now) toast('キャプションを保存しました', '', 1500);
  }
  function clearInfo() {
    $('#clInfo').innerHTML = '<p class="muted small">クリップをクリックすると、ここで再生します。</p>';
    const box = $('#clCapBox'), foot = $('#clPrevFoot'), cap = $('#clCap');
    if (box) box.classList.add('hidden');
    if (foot) foot.classList.add('hidden');
    if (cap) { cap.value = ''; cap.dataset.cid = ''; }
    C.capState = ''; C.capCid = '';
    renderCapState();
  }
  async function playCurrent(auto = true) {
    const c = get('clips', C.queue[C.qi]);
    const cap = $('#clCap');
    if (cap && cap.dataset.cid && cap.dataset.cid !== (c ? c.id : '')) saveCaption(false);
    if (c) C.lead = c.id; // 上下の矢印は、ここから
    $$('#clGrid .ccard').forEach((x) => x.classList.toggle('playing', x.dataset.cid === C.queue[C.qi]));
    syncPrevNav();
    const vwrap = $('.cl-prev .vwrap', el), rbox = $('#clReel', el), ifr = rbox && rbox.querySelector('iframe');
    const r = clipReel(c);
    $$('.pctl [data-p="back"], .pctl [data-p="fwd"], .pctl [data-p="loop"], .pctl [data-rate]', el).forEach((b) => { b.hidden = !!r; });
    if (!c) {
      clearPrevReel();
      if (vwrap) vwrap.classList.remove('hidden');
      clearInfo();
      return;
    }
    renderInfo(c);
    if (r) {
      C.player.unload();
      if (vwrap) vwrap.classList.add('hidden');
      if (rbox) rbox.classList.remove('hidden');
      if (ifr && C.reelSrc !== r.embed) { ifr.src = C.reelSrc = r.embed; }
      return;
    }
    clearPrevReel();
    if (vwrap) vwrap.classList.remove('hidden');
    C.player.rate(C.rate);
    await C.player.playRange(c.gameId, c.start, c.end, {
      loop: C.loop,
      onEnd: () => { if (C.auto && C.qi < C.queue.length - 1) { C.qi++; playCurrent(); } },
      autoplay: auto,
    });
    C.player.rate(C.rate);
    if (!auto) C.player.offerPlay();
  }
  function renderInfo(c) {
    const g = game(c.gameId) || {};
    const r = clipReel(c);
    const ls = (c.labels || []).map(label).filter(Boolean);
    $('#clInfo').innerHTML = `
      <div class="muted small">${C.qi + 1} / ${C.queue.length}</div>
      <h3>${esc(clipTitle(c))}</h3>
      <div class="muted small">${r
        ? `${esc(reelLabel(r))} <button type="button" class="link" data-a="openreel" data-cid="${c.id}">Instagram で開く ↗</button>${clipTeam(c) ? `<br>チーム: ${esc(clipTeam(c))}` : ''}${c.period ? `<br>${esc(c.period)}` : ''}`
        : `${esc(gameLabel(g))}${g.opponent && !isSingle(g) ? ' vs ' + esc(g.opponent) : ''}${clipTeam(c) ? `<br>チーム: ${esc(clipTeam(c))}` : ''}<br>${c.period ? esc(c.period) + ' ・ ' : ''}${fmtTime(c.start)}〜${fmtTime(c.end)}（${fmtDur(c.end - c.start)}）`}</div>
      <div class="tags pl-tags">${ls.map((l) => `<span>${esc(l.name)}</span>`).join('')}<button class="link" data-a="editlabels" data-cid="${c.id}">＋ ラベルを編集</button><button class="link" data-a="editinfo" data-cid="${c.id}">情報を編集</button></div>
      ${r ? '' : markLine(c)}`;
    const box = $('#clCapBox'), foot = $('#clPrevFoot'), cap = $('#clCap'), autoEl = $('#clAuto');
    if (box) box.classList.remove('hidden');
    if (foot) foot.classList.remove('hidden');
    if (cap && (document.activeElement !== cap || cap.dataset.cid !== c.id)) {
      cap.value = c.note || '';
      cap.dataset.cid = c.id;
    }
    if (autoEl) autoEl.checked = C.auto;
    renderCapState();
    $$('.pctl [data-rate]', el).forEach((b) => pressBtn(b, +b.dataset.rate === C.rate));
    pressBtn($('[data-p="loop"]', el), C.loop);
    syncPrevNav();
  }
  function step(d) {
    if (!C.queue.length) return;
    const n = clamp(C.qi + d, 0, C.queue.length - 1);
    if (n !== C.qi) { C.qi = n; playCurrent(); }
  }

  /** 上下の矢印: 一覧の選択を1つ動かして再生する。Shift を押していれば選択を広げる */
  let arrowTimer = null;
  function arrowSelect(d, extend, repeat) {
    const v = C.visible || []; if (!v.length) return;
    const i = v.indexOf(C.lead);
    const n = i < 0 ? 0 : clamp(i + d, 0, v.length - 1);
    if (n === i) return;
    const id = v[n];
    clearTimeout(arrowTimer);
    if (extend) {
      if (!v.includes(C.anchor)) C.anchor = i < 0 ? id : v[i];
      const a = v.indexOf(C.anchor);
      C.sel = new Set(v.slice(Math.min(a, n), Math.max(a, n) + 1));
      C.lead = id;
    } else {
      C.sel = new Set([id]); C.anchor = id; C.lead = id;
      C.queue = v; C.qi = n;
      if (!repeat) rememberFilter();
      // 押しっぱなしの間は映像を読み込まず、止まった所だけ再生する
      if (repeat) { C.player.pause(); arrowTimer = setTimeout(playCurrent, 180); } else playCurrent();
    }
    $$('#clGrid .ccard').forEach((x) => { x.classList.toggle('sel', C.sel.has(x.dataset.cid)); x.classList.toggle('playing', x.dataset.cid === C.queue[C.qi]); });
    revealRow(n);
    renderActs(C.listed);
  }

  // ---------------------------------------------------------------- 一括操作
  /**
   * 対象外があった一括操作の結果を、× か次の一括操作まで残す（画面を移っても残る。アプリを開き直すと消える）
   * r: { text, out: [外れたクリップ], outName, step: ⌘Z で戻せる1回分 }。null なら消す
   */
  function setLast(r) { C.last = r && r.out.length ? r : null; renderLast(); }
  function renderLast() {
    const box = $('#clLast'); if (!box) return;
    if (C.last && C.last.step && !HISTORY.has(C.last.step)) C.last = null; // 元に戻した
    const r = C.last, html = !r ? '' : `<span>${esc(r.text)}</span>
      <button type="button" class="link" data-a="lastout">${esc(r.outName || '対象外')}の${r.out.length}本を選ぶ</button>
      ${r.step ? '<button type="button" class="link" data-a="lastundo">元に戻す</button>' : ''}
      <button type="button" class="x" data-a="lastx" title="この行を閉じる" aria-label="結果の行を閉じる">×</button>`;
    if (box.dataset.html !== html) { box.innerHTML = html; box.dataset.html = html; } // 同じ中身で描き直さない（読み上げが繰り返されるため）
  }
  /** 結果の行の「対象外の○本を選ぶ」 */
  function pickOut() {
    const out = new Set(C.last.out), ids = C.visible.filter((id) => out.has(id)), miss = out.size - ids.length;
    if (!ids.length) return toast('そのクリップは、今の一覧に出ていません（絞り込みを外すと選べます）', 'err');
    C.view = 'list'; C.cell = null; C.sel = new Set(ids); C.lead = C.anchor = ids[0];
    render(); revealRow(C.visible.indexOf(ids[0]));
    if (miss) toast(`${ids.length}本を選びました。あと${miss}本は、今の一覧に出ていません`, '', 5000);
  }
  /** プレイリストに入れた後: もう入っていたものがあれば、結果の行を残す */
  function added(r) {
    if (r && r.dup) setLast({ text: `「${r.name}」に追加 ${r.n}本 ・ 追加済み ${r.dup.length}本`, out: r.dup, outName: '追加済み', step: r.n ? r.step : null });
  }
  const selIds = () => (C.view === 'stats' ? cellIds() : (C.visible || []).filter((id) => C.sel.has(id)));

  async function labelMenu(anchor) {
    return labelPicker(anchor, selIds());
  }
  async function act(a, btn) {
    let ids = selIds();
    if (['add', 'label', 'edit', 'vis', 'export', 'del'].includes(a)) rememberFilter();
    if (a === 'pubmine') return publishMine();
    if (a === 'mkpl') return makePlaylist();
    if (a === 'all') { C.sel = new Set(C.visible); return render(); }
    if (a === 'none') { C.cell = null; C.sel.clear(); return render(); }
    if (a === 'play') return playQueue(ids, 0);
    if (a === 'add') return addClipsMenu(btn, ids, C.view === 'stats' ? cellName() : '', newListName()).then(added);
    if (a === 'lastx') return setLast(null);
    if (a === 'lastout') return pickOut();
    if (a === 'lastundo') { runHistory(true, C.last.step); return renderLast(); }
    if (a === 'tolist') { C.statIds = { name: cellName(), ids: new Set(ids) }; C.view = 'list'; C.cell = null; C.sel.clear(); render(); if (C.visible.length) playQueue(C.visible, 0); return; }
    if (a === 'clearstat') { C.statIds = null; render(); return; }
    if (a === 'label') { setLast(null); return labelMenu(btn); }
    if (a === 'edit') { setLast(null); return clipEditor({ ids }); }
    if (a === 'marks1') return openMarkEditor(btn.dataset.cid).then(() => { const c = get('clips', btn.dataset.cid); if (c && C.queue[C.qi] === c.id) renderInfo(c); });
    if (a === 'editinfo') return clipEditor({ ids: [btn.dataset.cid] }).then(() => { const c = get('clips', btn.dataset.cid); if (c && C.queue[C.qi] === c.id) renderInfo(c); });
    if (a === 'editlabels') return labelPicker(btn, [btn.dataset.cid]).then(() => { const c = get('clips', btn.dataset.cid); if (c && C.queue[C.qi] === c.id) renderInfo(c); });
    if (a === 'vis') {
      let p = bulkPlan('vis', ids);
      if (!p.ok.length) return toast('公開範囲を変えられるのは、自分が作ったクリップだけです', 'err');
      const v = await popMenu(btn, [{ head: `${p.ok.length}本の公開範囲` }, { label: '全員に公開', value: 'all' }, { label: '🔒 自分だけ（他のメンバーには表示しない）', value: 'private' }]);
      if (!v) return;
      p = bulkPlan('vis', ids); // 選んでいる間に変わっていることがあるので、数え直す
      if (!p.ok.length) return toast('公開範囲を変えられるクリップが、もうありません', 'err');
      put('clips', p.ok.map((id) => ({ id, visibility: v })));
      setLast({ text: `「${VIS[v]}」に変更 ${p.ok.length}本 ・ ${KFRBulkPlan.outText(p)}`, out: p.out.map((x) => x.id), step: HISTORY.commit() });
      visToast(v, `${p.ok.length}本を`);
      return;
    }
    if (a === 'openreel') { const cid = (btn && btn.dataset.cid) || ids[0]; const r = clipReel(get('clips', cid)); if (r) api.openExternal(r.url); return; }
    if (a === 'ai') {
      if (!isCoach()) return toast('AI チーム判定はコーチ・管理者だけが使えます', 'err');
      const p = bulkPlan('ai', ids);
      if (!p.ok.length) return toast('Instagram のクリップは映像がないため判定できません', '', 6000);
      return KFRAiTeamUI.open(p.ok, {
        outText: KFRBulkPlan.outText(p),
        outIds: p.out.map((x) => x.id),
        onApplied: (res) => { setLast(res); render(); },
      });
    }
    if (a === 'more') { // 細かい操作はここにまとめる（上のボタンを少なくする。利用者の指定）
      const oneReel = ids.length === 1 && isReelClip(get('clips', ids[0]));
      // 選んだ本数と違う操作には、何本に効くかを先に書く。0本なら押せない
      const bulk = (op, label, more) => { const p = bulkPlan(op, ids); return { label, value: op, sub: KFRBulkPlan.note(p), disabled: !p.ok.length, ...more }; };
      const v = await popMenu(btn, [
        { head: `${ids.length}本` },
        { label: 'ラベルを編集（⌘E）', value: 'label' },
        bulk('vis', '公開範囲を変える'),
        { label: '情報を編集（タイトル・キャプション・コードなど）', value: 'edit' },
        ...(isCoach() ? [bulk('ai', 'AIでチーム判定・連番付け…')] : []),
        ...(oneReel ? [{ label: 'Instagram で開く ↗', value: 'openreel' }] : []),
        ...(ids.length === 1 && isCoach() && !oneReel ? [{ label: '止める印・描画（コーチのコメント）', value: 'marks' }] : []),
        bulk('export', 'mp4で書き出し'),
        ...(ids.length === 1 && !window.KFR_PHONE && !oneReel ? [{ label: '分析で開く', value: 'analyze' }] : []),
        { sep: true },
        bulk('del', '削除'),
      ]);
      if (v) return act(v, btn);
      return;
    }
    if (a === 'analyze') return S.views.analyze.selectClip(ids[0]);
    if (a === 'marks') return openMarkEditor(ids[0]).then(() => { const c = get('clips', ids[0]); if (c && C.queue && C.queue[C.qi] === c.id) renderInfo(c); });
    if (a === 'export') {
      let p = bulkPlan('export', ids), vidIds = p.ok;
      if (!vidIds.length) return toast('Instagram のクリップは動画ファイルとして書き出せません', '', 6000);
      if (window.KFR_WEB && !(await api.canConvert()) && !(await confirmBox(`${vidIds.length}本を書き出しますか？`, `このブラウザでは、再生しながら録画して書き出します。合計 ${fmtTime(vidIds.reduce((t, id) => { const c = get('clips', id); return t + (c ? c.end - c.start : 0); }, 0))} かかるので、終わるまでこの画面を開いたままにしてください。1本ずつブラウザのダウンロードに保存されます。`, '書き出す', ''))) return;
      const dir = await api.pickDir('クリップの書き出し先');
      if (!dir) return;
      p = bulkPlan('export', ids); vidIds = p.ok; // 書き出し先を選んでいる間に変わっていることがあるので、数え直す
      if (!vidIds.length) return toast('書き出せるクリップが、もうありません', 'err');
      setLast(null);
      const result = (text) => setLast({ text: `${text} ・ ${KFRBulkPlan.outText(p)}`, out: p.out.map((x) => x.id) });
      const jobId = startJob('クリップ書き出し', { retry: () => act('export', btn), retryLabel: 'やり直す', hint: 'クリップは消えていません。もう一度書き出せます' });
      try {
        const outs = await api.exportClips({ items: clipItems(vidIds), dir, jobId });
        toast(`${outs.length}本を書き出しました`);
        result(`書き出し ${outs.length}本`);
        if (outs[0]) api.reveal(outs[0]);
      } catch (e) { result('書き出しは終わっていません'); jobError(e, jobId); }
    }
    if (a === 'del') {
      const picked = ids, p = bulkPlan('del', picked);
      ids = p.ok;
      if (!ids.length) { deletable('clips', picked); return; } // 1本も消せない理由を知らせる
      const outNote = p.out.length ? `${KFRBulkPlan.outText(p)}は残ります。` : '';
      const inPl = S.db.playlists.filter((p) => (p.items || []).some((id) => ids.includes(id))).length;
      const files = ids.filter((id) => isSingle(game((get('clips', id) || {}).gameId))).length; // アップロードしたクリップは映像ファイルも消える
      const title = `${ids.length}本のクリップを削除しますか？`, plText = inPl ? `${inPl}件のプレイリストからも外れます。` : '';
      if (!(files ? await confirmBox(title, `${outNote}${files < ids.length ? `うち${files}本は、` : ''}アップロードしたクリップなので、映像も消えます。${plText}${files < ids.length ? 'まとめて削除すると、どれも' : ''}⌘Z では戻せません。`)
        : await okToDelete('clips', ids, title, outNote + plText, !btn && p.out.length > 0))) return; // メニューからなら、押す前に本数を見せている
      ids = bulkPlan('del', ids).ok; // 確かめている間に変わっていることがあるので、数え直す
      if (!ids.length) return toast('消せるクリップが、もうありません', 'err');
      for (const id of ids) C.sel.delete(id);
      const gids = ids.map((id) => (get('clips', id) || {}).gameId);
      const wasSingle = ids.map((id) => isSingle(game((get('clips', id) || {}).gameId)));
      del('clips', ids);
      cleanupSingles(gids);
      // 映像ファイルも消したクリップ（アップロードしたもの）は戻せない
      const lost = ids.filter((id, i) => wasSingle[i] && !game(gids[i]));
      const step = HISTORY.commit();
      if (lost.length) HISTORY.forget(lost);
      setLast({ text: `削除 ${ids.length}本 ・ ${KFRBulkPlan.outText(p)}${inPl ? ` ・ ${inPl}件のプレイリストからも外れました` : ''}`, out: p.out.map((x) => x.id), step: lost.length ? null : step });
      if (lost.length) {
        toast(`${ids.length}本を削除しました（アップロードした映像を含むため、⌘Z では戻せません）`, '', 7000);
      } else if (!C.last) undoToast(`${ids.length}本を削除しました${inPl ? `。${inPl}件のプレイリストからも外れました` : ''}`, step);
    }
  }

  function clickCard(e, id) {
    clearTimeout(arrowTimer);
    if (e.metaKey || e.ctrlKey) { C.sel.has(id) ? C.sel.delete(id) : C.sel.add(id); C.anchor = id; C.lead = id; }
    else if (e.shiftKey && C.anchor) {
      const v = C.visible, a = v.indexOf(C.anchor), b = v.indexOf(id);
      C.lead = id;
      if (a >= 0 && b >= 0) for (let i = Math.min(a, b); i <= Math.max(a, b); i++) C.sel.add(v[i]);
    } else {
      C.sel = new Set([id]); C.anchor = id;
      playQueue(C.visible, C.visible.indexOf(id));
    }
    $$('#clGrid .ccard').forEach((x) => x.classList.toggle('sel', C.sel.has(x.dataset.cid)));
    renderActs(C.listed);
  }

  function bind() {
    el.addEventListener('click', (e) => {
      const t = e.target;
      if (onStatsClick(t)) return;
      const addBtn = t.closest('#clAdd');
      if (addBtn) {
        popMenu(addBtn, [
          { label: '動画ファイルをアップロード…', value: 'upload' },
          { label: 'Instagram リール・投稿を追加…', value: 'reel' },
        ]).then((v) => { if (v === 'upload') uploadClips(); else if (v === 'reel') addReelClip(); });
        return;
      }
      if (t.closest('#clFilterBtn')) { $('#clFilter').classList.toggle('open'); return; }
      const cardEl = t.closest('.ccard'); if (cardEl) return clickCard(e, cardEl.dataset.cid);
      const a = t.closest('[data-a]'); if (a) return act(a.dataset.a, a);
      const tg = (set, v) => { set.has(v) ? set.delete(v) : set.add(v); render(); };
      if (t.closest('[data-fhelp]')) { C.helpOpen = !C.helpOpen; return renderFilter(); }
      const fs = t.closest('[data-fsec]'); if (fs) { const k = fs.dataset.fsec; if (C.fopen.has(k)) C.fopen.delete(k); else C.fopen.add(k); return renderFilter(); }
      const fg = t.closest('[data-fg]'); if (fg) return tg(C.games, fg.dataset.fg);
      const fc = t.closest('[data-fc]'); if (fc) return tg(C.codes, fc.dataset.fc);
      const ft = t.closest('[data-ft]'); if (ft) return tg(C.teams, ft.dataset.ft);
      const fo = t.closest('[data-fo]'); if (fo) return tg(C.owners, fo.dataset.fo);
      const fv = t.closest('[data-fv]'); if (fv) { C.vis = C.vis === fv.dataset.fv ? '' : fv.dataset.fv; return render(); } // もう一度押すと外す
      const fl = t.closest('[data-fl]'); if (fl) return tg(C.labels, fl.dataset.fl);
      if (t.closest('[data-clear]')) return clearFilter();
      const rm = t.closest('[data-rmf]'); if (rm) return removeFilter(rm.dataset.rmf, rm.dataset.rmv);
      if (t.closest('[data-fsave]')) return saveFilter();
      const sx = t.closest('[data-fsvx]'); if (sx) return dropFilter(sx.dataset.fsvx);
      const sh = t.closest('[data-fshare]'); if (sh) return shareFilter(sh.dataset.fshare);
      const su = t.closest('[data-fshx]'); if (su) return unshareFilter(su.dataset.fshx);
      const rc = t.closest('[data-recent]'); if (rc) return useRecent(rc.dataset.recent);
      const sv = t.closest('[data-fsv]'); if (sv) return useFilter(sv.dataset.fsv);
      const r = t.closest('[data-rate]'); if (r) { C.rate = +r.dataset.rate; C.player.rate(C.rate); $$('.pctl [data-rate]', el).forEach((b) => pressBtn(b, +b.dataset.rate === C.rate)); return; }
      const p = t.closest('[data-p]');
      if (p) {
        if (p.dataset.p === 'prev') step(-1);
        if (p.dataset.p === 'next') step(1);
        if (p.dataset.p === 'back') { const c = get('clips', C.queue[C.qi]); C.player.v.currentTime = Math.max(c ? c.start : 0, C.player.time - 3); }
        if (p.dataset.p === 'fwd') { const c = get('clips', C.queue[C.qi]); C.player.v.currentTime = Math.min(c ? c.end : C.player.time + 3, C.player.time + 3); }
        if (p.dataset.p === 'loop') { C.loop = !C.loop; C.player.loop = C.loop; pressBtn(p, C.loop); }
        if (p.dataset.p === 'zoom') { const id = C.queue[C.qi] || selIds()[0]; if (id) openZoom(id); else toast('クリップを選んでください'); }
      }
    });
    el.addEventListener('dblclick', (e) => { const cardEl = e.target.closest('.ccard'); if (cardEl) openZoom(cardEl.dataset.cid); });
    el.addEventListener('change', (e) => {
      if (e.target.dataset.ax) return onStatsChange(e.target);
      if (e.target.id === 'clSort') { C.sort = e.target.value; render(); }
      if (e.target.id === 'clAuto') C.auto = e.target.checked;
      if (e.target.id === 'clCap') saveCaption(true);
    });
    el.addEventListener('focusout', (e) => {
      if (e.target.id === 'clCap') saveCaption(false);
    });
    let qt = null;
    el.addEventListener('input', (e) => {
      if (e.target.id === 'clQ') { clearTimeout(qt); qt = setTimeout(() => { C.q = e.target.value.trim(); render(); }, 200); }
      if (e.target.id === 'clCap') {
        C.capCid = e.target.dataset.cid || '';
        C.capState = 'dirty';
        renderCapState();
        clearTimeout(C.capTimer);
        C.capTimer = setTimeout(() => saveCaption(false), 800);
      }
    });
  }

  // 検索欄 → 一覧（↓・Return で一番上を選んで再生）。選び方そのものは今までの arrowSelect
  const keys = KFRListKeys.create({ box: el, search: '#clQ', items: () => [], id: () => '', open() {}, apply: (v) => { C.q = v.trim(); render(); },
    pick: () => { if (C.view === 'stats' || !(C.visible || []).length) return false; C.lead = ''; arrowSelect(1, false, false); return true; } });
  function onKey(e) {
    const c = comboOf(e);
    if (C.zoom) return zoomKey(e);
    if (C.view === 'stats') { // 集計: 見えていないクリップを選んだり消したりしない
      if (c === 'Tab' || c === 'Shift+Tab') { e.preventDefault(); return step(c === 'Tab' ? 1 : -1); }
      if (c === 'Escape') { C.cell = null; return render(); }
      if (c === 'Enter' && C.cell) { e.preventDefault(); return playQueue(cellIds(), 0); }
      if (c === 'Meta+Alt+v' && C.cell) { e.preventDefault(); return addToPlaylistMenu($('#clActs [data-a=add]'), cellIds(), cellName()).then(added); }
      if (c === 'x' && C.queue[C.qi]) { e.preventDefault(); return openZoom(C.queue[C.qi]); }
      return handlePlayerKey(e, C.player, { keepRange: true });
    }
    if (c === 'Meta+a') { e.preventDefault(); C.sel = new Set(C.visible); render(); return; }
    if (c === 'Meta+e') { e.preventDefault(); const ids = selIds(); if (ids.length) labelPicker($('[data-a=label]') || $('#clActs'), ids); else toast('先にクリップを選択してください'); return; }
    if (c === 'Meta+Alt+v') { e.preventDefault(); const ids = selIds(); if (ids.length) addToPlaylistMenu($('[data-a=add]') || $('#clActs'), ids, newListName()).then(added); else toast('先にクリップを選択してください'); return; }
    if (c === 'Tab' || c === 'Shift+Tab') { // 次 / 前のクリップへ（まだ再生していなければ、選んでいるクリップか一覧の先頭から）
      e.preventDefault();
      if (C.queue.length) { step(c === 'Tab' ? 1 : -1); return; }
      const vis = C.visible || []; if (!vis.length) return;
      const first = vis.findIndex((id) => C.sel.has(id));
      playQueue(vis, first >= 0 ? first : 0);
      return;
    }
    if (/^(Shift\+)?Arrow(Up|Down)$/.test(c || '')) { e.preventDefault(); return arrowSelect(c.endsWith('Down') ? 1 : -1, c.startsWith('Shift'), e.repeat); }
    if (c === 'Enter') { e.preventDefault(); const ids = selIds(); if (ids.length) playQueue(ids, 0); return; }
    if (c === 'Escape') { C.sel.clear(); render(); return; }
    if (c === 'Delete' || c === 'Backspace') { if (selIds().length) { e.preventDefault(); act('del'); } return; }
    if (c === 'x') { const id = C.queue[C.qi] || selIds()[0]; if (id) { e.preventDefault(); openZoom(id); } return; } // F は早送りなので X
    handlePlayerKey(e, C.player, { keepRange: true });
  }

  onChange((w) => { if (S.tab === 'clips' && ['clips', 'games', 'codes', 'labels', 'labelGroups', 'playlists', 'siteItems', 'playerSite', 'playbooks', 'pbBlocks'].includes(w)) refresh(); });
  onChange((w) => { if (S.tab === 'clips' && w === 'filters') { renderFilter(); renderRecent(); } }); // 一覧は描き直さない
  /** 一覧と、右の情報・拡大表示の情報も新しくする（⌘Z や他の人の変更のあと） */
  function refresh() {
    render();
    const c = get('clips', (C.queue || [])[C.qi]);
    if (c) renderInfo(c);
    else if (C.built) clearInfo();
    if (C.zoom) zoomInfo();
  }

  return { show, hide: () => { saveCaption(false); if (C.player) C.player.pause(); clearPrevReel(); }, onKey, find: () => !C.zoom && keys.find() };
})();

/* kfr-build:2.41.0-web-20270103-004446 */

'use strict';
/*
 * 「選手に送る」の中の「選手サイト」（コーチ・管理者だけ）。sharepages.js が作って、左の欄の一番上に出す。
 * 選手に見せるプレーブック・プレイリスト・試合を決め、「公開する」（2回目からは「選手に反映する」）で公開用のファイルを書き出す。視聴状況の表もここ。
 * 公開用のファイルの中身は src/playersite.js。決まりは docs/データ仕様書.md 11.5
 *
 * 更新の決まり
 *   - 選手の画面が変わるのは「公開する」「選手に反映する」を押したときだけ。押した時点の中身（run.payload）を覚え、
 *     映像がまだのものは外して公開し、できたものから同じ中身のまま足していく（途中で変えた設定は混ぜない）
 *   - 足している間に、ほかの人が更新したら、そこでやめる（新しい方を前の中身で上書きしない）
 */
function createSiteAdmin(h) {
  const SH = window.KFRShare; const ST = window.KFRSite;
  const W = { run: null, tab: 'items', todo: false, sort: 'roster', col: '', q: '', hidden: null };
  window.addEventListener('beforeunload', (e) => { if (W.starting || W.run) { e.preventDefault(); e.returnValue = ''; } });
  const KIND = { book: 'プレーブック', playlist: 'プレイリスト', game: '試合映像' };
  const nameIn = (kind, x) => (kind === 'game' ? x.title : x.name) || '（名前なし）';
  const site = () => ST.siteOf(S.db);
  /** 主なボタンの名前（はじめは「公開する」、その後は「選手に反映する」） */
  const upLabel = () => (site().fileId ? '選手に反映する' : '公開する');
  const build = () => ST.build(S.db, { clipTitle, track: h.trackCfg() });
  const isOn = (id) => !!(get('siteItems', id) || {}).on;
  const link = () => (site().fileId ? SH.viewerLink(h.cfg(), site().fileId) : '');
  const nameOf = () => site().name || '選手サイト';
  const changedSince = h.changedSince; // 未反映の判定は sharepages.js の siteChanged と共通（判定を二重にしない）
  /** 新しい形式で公開されていたら、この版では反映できない（中身が消えるため）。理由の文を返す。できるときは '' */
  const blockedText = () => (ST.publishGuard(site()).ok ? ''
    : `選手サイトは新しい版のアプリで公開されています。この版で「${upLabel()}」を押すと中身が消えてしまうため、止めています。アプリを更新してから、もう一度押してください。`);

  // ------------------------------------------------------------ 見せるものを決める
  /** ほかの人の「自分だけ」のクリップ（この画面には届かない）の数。プレイリストごと */
  function hiddenIn(pl) {
    const ids = (pl.items || []).filter((id) => !get('clips', id));
    if (!ids.length) return 0;
    if (!W.hidden || Date.now() - W.hidden.at > 30000) {
      W.hidden = { at: Date.now(), ids: new Set(KFRMerge.mergeTeam(TEAM.team, TEAM.files, S.me, { withPrivate: true }).db.clips.filter(isPrivate).map((c) => c.id)) };
    }
    return ids.filter((id) => W.hidden.ids.has(id)).length;
  }
  const quote = (l) => l.slice(0, 5).map((x) => `「${x}」`).join('') + (l.length > 5 ? `ほか${l.length - 5}件` : '');
  /** 「自分だけ」のものを「全員に公開」に変える。HISTORY には入れない（⌘Z で、見せたまま「自分だけ」に戻らないように） */
  function openUp(p) {
    if (p.playlists.length) put('playlists', p.playlists.map((x) => ({ id: x.id, visibility: 'all' })), { history: false });
    if (p.clips.length) put('clips', p.clips.map((x) => ({ id: x.id, visibility: 'all' })), { history: false });
  }
  const privText = (p) => [p.playlists.length ? `プレイリスト${quote(p.playlists.map((x) => x.name || '（名前なし）'))}` : '', p.clips.length ? `クリップ ${p.clips.length}本` : ''].filter(Boolean).join('と、');

  /** 見せる（add）・見せない（remove）を変える。「自分だけ」のものがあれば、公開範囲が変わることを先に聞く。やめたら false */
  async function setShown(add, remove = []) {
    const of = (kind, coll) => add.map(ST.parseId).filter((x) => x.kind === kind).map((x) => get(coll, x.id)).filter(Boolean);
    const pls = of('playlist', 'playlists');
    const p = ST.privates(S.db, pls, of('book', 'playbooks'));
    if (p.playlists.length || p.clips.length) {
      const ok = await confirmBox('「全員に公開」に変わります', `選手サイトに見せると、「自分だけ」の${privText(p)}が「全員に公開」に変わり、チームのメンバー全員の画面にも出ます。`, '全員に公開して見せる', '');
      if (!ok) return false;
      openUp(p);
    }
    // 新しく見せるものは、種類ごとに一番上へ
    const top = {}; for (const k of ST.KINDS) top[k] = Math.min(0, ...ST.shown(S.db, k).map((x) => x.order));
    const now = add.filter((id) => !isOn(id)).reverse().map((id) => ({ id, on: true, order: --top[ST.parseId(id).kind] }));
    const off = remove.filter(isOn).map((id) => ({ id, on: false }));
    if (now.length || off.length) put('siteItems', [...now, ...off]);
    const hid = pls.reduce((n, x) => n + hiddenIn(x), 0);
    if (hid) toast(`ほかの人の「自分だけ」のクリップ ${hid}本は、選手サイトには出ません（作った人が「全員に公開」にすると出ます）`, '', 8000);
    return true;
  }
  /** プレイリスト・試合の「編集 ▾」から */
  const menuItem = (kind, id) => ({ label: '選手サイトに見せる', value: 'site', checked: isOn(ST.itemId(kind, id)) });
  async function toggle(kind, id) {
    const k = ST.itemId(kind, id); const on = !isOn(k);
    if (on && kind === 'book' && !await confirmBox('この冊を選手に見せますか？', `「コーチだけ」を付けた行のほかは、全部の行が選手サイトに出ます。選手サイトのリンクを知っている人は、だれでも読めます。\n先に「プレビュー」で確かめてください。`, '見せる', '')) return;
    if (!(on ? await setShown([k]) : await setShown([], [k]))) return;
    toast(`選手サイトに${on ? '見せる' : '見せない'}設定にしました。「選手に送る」の「選手サイト」で「${upLabel()}」を押すと、選手の画面に反映されます`, '', 8000, ['選手サイトへ', () => { h.open(); setTab('share'); }]);
  }
  /** 冊の説明: 出る行・出ない行・（未定）の数 */
  function bookSub(b) {
    const i = ST.bookInfo(S.db, b.id);
    return { i, text: [`選手に出る行 ${i.rows}行`, i.coach ? `「コーチだけ」${i.coach}行` : '', i.undecided ? `（未定）${i.undecided}か所` : ''].filter(Boolean).join(' ・ ') };
  }
  async function pick(kind) {
    const list = (kind === 'book' ? [...S.db.playbooks].sort(KFRPlaybook.byOrder) : kind === 'game' ? realGames().sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))) : [...S.db.playlists].sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)))
      .map((x) => ({ id: ST.itemId(kind, x.id), t: nameIn(kind, x), lock: pubBadge(kind, x, { compact: true }),
        s: kind === 'book' ? bookSub(x).text : kind === 'game' ? `${x.date || ''} ・ ${fmtTime(x.duration || 0)}` : `${(x.items || []).filter((id) => get('clips', id)).length}本` }));
    if (!list.length) return toast(`${KIND[kind]}がまだありません`);
    const r = await modal(`選手サイトに見せる${KIND[kind]}`, `
      ${kind === 'book' ? '<p class="muted small" style="margin-top:0">「コーチだけ」を付けた行のほかは、全部の行が出ます。選手サイトのリンクを知っている人は、だれでも読めます。</p>' : ''}
      <input class="inp" id="siteQ" placeholder="名前で探す" style="width:100%;margin-bottom:8px">
      <div class="sp-src">${list.map((x, i) => `<label class="sp-srow" data-t="${esc(x.t.toLowerCase())}"><input type="checkbox" name="i${i}"${isOn(x.id) ? ' checked' : ''}><span class="t">${esc(x.t)} ${x.lock}<small class="muted">${esc(x.s)}</small></span></label>`).join('')}</div>`,
    [['cancel', 'キャンセル', 'sec'], ['ok', '決める', '']], { width: 520, onOpen: (ov) => {
      ov.querySelector('#siteQ').addEventListener('input', (e) => { const q = e.target.value.trim().toLowerCase(); ov.querySelectorAll('.sp-srow').forEach((x) => { x.style.display = x.dataset.t.includes(q) ? '' : 'none'; }); });
    } });
    if (r.act !== 'ok') return;
    await setShown(list.filter((x, i) => r.vals['i' + i] && !isOn(x.id)).map((x) => x.id), list.filter((x, i) => !r.vals['i' + i] && isOn(x.id)).map((x) => x.id));
    h.render();
  }

  // ------------------------------------------------------------ 公開
  async function update() {
    if (!h.cfg().apiKey) return toast('管理者が「⚙ 選手への共有の設定」で鍵を入れる必要があります', 'err', 6000);
    if (W.starting) return;
    W.starting = true; h.render();
    try {
      // ほかのコーチが直前に変えた分も入れる（受け取ってから画面に入るまで少し待つ）
      try { await api.teamRefresh(); await new Promise((f) => setTimeout(f, 400)); } catch (_) {}
      const blocked = blockedText();
      if (blocked) return toast(blocked, 'err', 12000);
      const p = ST.privates(S.db);
      if (p.playlists.length || p.clips.length) {
        const r = await modal('「自分だけ」のものが入っています', `<p>選手サイトに見せる設定のものの中に、「自分だけ」の${esc(privText(p))}があります。</p>
          <p class="muted small">出すには「全員に公開」に変えます（チームのメンバー全員の画面にも出ます）。</p>`,
        [['cancel', 'キャンセル', 'sec'], ['skip', '入れずに更新', 'sec'], ['ok', '全員に公開して更新', '']], { width: 520 });
        if (r.act === 'cancel') return;
        if (r.act === 'ok') openUp(p);
      }
      const und = ST.shown(S.db, 'book').map((x) => ({ name: nameIn('book', x.obj), n: ST.bookInfo(S.db, x.obj.id).undecided })).filter((x) => x.n);
      if (und.length && !await confirmBox('「（未定）」が残っています', `プレーブックに「（未定）」が ${und.reduce((a, x) => a + x.n, 0)}か所あります（${und.map((x) => `「${x.name}」${x.n}か所`).join('、')}）。このまま更新すると、選手の画面にもそのまま出ます。`, 'このまま更新', '')) return;
      const { payload, media } = build();
      if (site().fileId && !payload.bundles.length && !await confirmBox('選手サイトが空になります', '選手に見せるものが1つもありません。このまま反映すると、いま選手に見えているものがすべて消えます。残したいときはキャンセルして、見せるものを選び直してください。', '空にして反映', 'danger')) return;
      if (W.run) clearTimeout(W.run.timer);
      const run = W.run = { payload, media, hash: h.hashOf(payload), rel: ST.fileRel(site()), gen: site().gen || 0, t0: Date.now(), at: 0, tried: new Set(), failed: new Set(), fixed: new Set(), left: [], chain: Promise.resolve() };
      await push(run, true);
    } finally { W.starting = false; h.render(); }
  }
  /** いまの更新を続けてよいか（新しい更新・URL の作り直し・ほかの人の更新があれば、やめる） */
  const alive = (run) => W.run === run && (site().gen || 0) === run.gen && (!run.at || site().publishedAt === run.at);
  /** 公開は1つずつ順番に */
  const push = (run, first) => (run.chain = run.chain.then(() => pushNow(run, first)));
  async function pushNow(run, first) {
    clearTimeout(run.timer);
    if (!first) { try { await api.teamRefresh(); await new Promise((f) => setTimeout(f, 400)); } catch (_) {} }
    if (!alive(run)) { if (W.run === run) W.run = null; return; }
    if (blockedText()) { if (W.run === run) W.run = null; toast(blockedText(), 'err', 12000); h.render(); return; }
    let r;
    try { r = await api.sharePublish({ rel: run.rel, payload: run.payload }); } catch (e) {
      toast(e.message || '公開できませんでした', 'err', 10000);
      if (first || e.code === 'nopublic') { W.run = null; h.render(); } else retry(run);
      return;
    }
    if (W.run !== run) return;
    run.left = r.missing || [];
    if (r.fileId) {
      const old = site().fileId;
      run.at = Date.now();
      put('playerSite', { id: 'main', gen: run.gen, fileId: r.fileId, publishedAt: run.at, pubHash: run.hash, pubWait: r.waiting || 0, pubFmt: ST.FORMAT, pubApp: S.version || '' });
      if (old && old !== r.fileId) toast('選手サイトのリンクが変わりました。選手に新しいリンクを送ってください', 'err', 10000);
      const seePlayer = ['選手画面で確認 ↗', () => { const u = link(); if (u) api.openExternal(u); }];
      if (first) toast(r.waiting ? `準備ができているものから選手サイトに出しました。あと ${r.waiting}本は、できたら自動で足します（この画面を開いたままにしてください）` : '選手サイトに反映しました', r.waiting ? '' : 'ok', 9000, seePlayer);
      else if (!r.waiting) toast('選手サイトに全部そろいました', 'ok', 9000, seePlayer);
      if (first || !r.waiting) h.verify(ST.PAGE);
    }
    // 前に作った映像が空だったものは、1回だけ作り直す
    for (const b of r.broken || []) if (!run.fixed.has(b)) { run.fixed.add(b); run.tried.delete(b); }
    if (r.fileId && !r.waiting) W.run = null;
    else { prepare(run); if (r.pending || run.left.some((x) => !run.failed.has(x))) retry(run); else if (!run.busy) stopped(run); }
    h.render();
  }
  /** Google ドライブに届くのを待って、公開し直す（最初の10分は15秒ごと、その後は1分ごと） */
  function retry(run) { clearTimeout(run.timer); run.timer = setTimeout(() => push(run, false), Date.now() - run.t0 < 10 * 60000 ? 15000 : 60000); }
  function stopped(run) {
    W.run = null;
    toast(`${run.failed.size}本は映像を準備できませんでした。もう一度「${upLabel()}」を押すと、やり直します`, 'err', 12000);
  }
  /** まだない映像を作る（クリップは送る分だけの切り出し、試合は軽い版）。できたものから公開し直す */
  async function prepare(run) {
    if (run.busy) return;
    const todo = () => run.left.filter((x) => !run.tried.has(x) && run.media[x] && !h.cutting.has(x) && !h.cutting.has('lite:' + run.media[x].id));
    if (!todo().length) return;
    run.busy = true;
    try {
      if (!(await h.canCut())) {
        toast('このブラウザでは、選手に見せる映像を準備できません。新しい Chrome か Safari、または Mac 版で「' + upLabel() + '」を押してください', 'err', 12000);
        run.left.forEach((x) => { run.tried.add(x); run.failed.add(x); });
        return;
      }
      const make = async (srcs) => { // 1つ失敗しても、ほかは続ける
        srcs.forEach((x) => { run.tried.add(x); h.cutting.add(x); });
        let jobId = '';
        const jobOpts = { retry: () => { h.open(); setTab('share'); update(); }, retryLabel: '選手に反映する', hint: 'できた分は残っています。もう一度「選手に反映する」で続きから進みます' };
        try {
          const m = run.media[srcs[0]];
          if (m.type === 'cut') {
            jobId = startJob('選手サイトのクリップを切り出し', jobOpts);
            await api.shareCut({ items: srcs.map((x, i) => { const c = run.media[x]; return { gameId: c.gameId, rel: c.rel, start: c.start, end: c.end, title: c.title, out: x, i, id: c.id }; }), jobId });
          } else {
            h.cutting.add('lite:' + m.id);
            jobId = startJob('選手用の軽い版', jobOpts);
            await api.shareLite({ gameId: m.id, rel: m.rel, out: srcs[0], duration: m.duration, title: m.title, jobId });
            if (game(m.id)) put('games', { id: m.id, shareLite: { state: 'ready', rel: srcs[0], at: Date.now() } });
          }
          srcs.forEach((x) => run.failed.delete(x));
          return true;
        } catch (e) {
          if (e && e.cancelled) throw e;
          if (srcs.length > 1) { if (jobId) jobError(e, jobId); srcs.forEach((x) => h.cutting.delete(x)); for (const x of srcs) await make([x]); return true; }
          run.failed.add(srcs[0]); jobError(e, jobId);
          return false;
        } finally { srcs.forEach((x) => { h.cutting.delete(x); h.cutting.delete('lite:' + run.media[x].id); }); }
      };
      for (;;) {
        const list = todo(); if (!list.length || !alive(run)) break;
        const cuts = list.filter((x) => run.media[x].type === 'cut');
        if (await make(cuts.length ? cuts.slice(0, 5) : [list[0]])) await push(run, false);
      }
    } catch (e) { jobError(e); if (W.run === run) { clearTimeout(run.timer); W.run = null; } } finally {
      run.busy = false;
      if (W.run === run && run.left.length && run.left.every((x) => run.failed.has(x))) { clearTimeout(run.timer); stopped(run); }
      h.render();
    }
  }

  function state() {
    const s = site();
    if (blockedText()) return { t: blockedText(), k: 'warn', changed: true };
    if (W.starting) return { t: '更新しています…', k: 'warn' };
    const changed = changedSince();
    const more = changed ? `。まだ選手に出していない変更があります（「${upLabel()}」を押すと反映されます）` : '';
    if (W.run) return { t: `${s.fileId ? '公開中・' : ''}${W.run.left.length ? `${W.run.left.length}本を準備中` : 'Google ドライブに届くのを待っています'}（できたら自動で足します。この画面を開いたままにしてください）${more}`, k: 'warn', changed };
    if (!s.fileId) return { t: 'まだ公開していません', k: 'warn' };
    const acc = h.accessState({ id: ST.PAGE, fileId: s.fileId });
    if (acc && acc.k) return acc;
    if (changed) return { t: `まだ選手に出していない変更があります（「${upLabel()}」を押すと選手の画面に反映されます）`, k: 'warn', changed };
    if (s.pubWait) return { t: `公開中・あと ${s.pubWait}本は準備中です。準備していた画面を閉じたときは、もう一度「${upLabel()}」を押すと続きます`, k: 'warn' };
    return { t: `公開中（${h.when(s.publishedAt)}）${acc ? ' ・ ' + acc.t : ''}`, k: '' };
  }

  // ------------------------------------------------------------ 画面
  function navHtml(on) {
    const n = ST.KINDS.reduce((a, k) => a + ST.shown(S.db, k).length, 0);
    const sub = !site().fileId ? '<span class="muted">まだ公開していません</span>' : pubBadgeState(changedSince() ? 'sitePending' : 'site');
    return `<button class="plrow site${on ? ' on' : ''}" data-site="open"><b>選手サイト</b><small>常設リンクで全員に見せる</small><small>${n}件 ・ ${sub}</small></button>`;
  }
  function readyHtml() {
    if (blockedText() || W.run) return '';
    const ck = ST.publishChecklist(S.db, { clipTitle, track: h.trackCfg() });
    const need = !site().fileId || changedSince() || ck.issues.length > 0;
    if (!need || (!ck.selected.total && !changedSince())) return '';
    const parts = [
      ck.counts.book ? `プレーブック ${ck.counts.book}冊` : '',
      ck.counts.playlist ? `プレイリスト ${ck.counts.playlist}件` : '',
      ck.counts.game ? `試合映像 ${ck.counts.game}本` : '',
    ].filter(Boolean);
    const summary = parts.length ? parts.join(' ・ ') : '選手に出るもの 0件';
    return `<div class="site-ready${ck.issues.length ? ' warn' : ''}">
      <div class="site-ready-h"><b>反映前の確認</b><span class="small muted">選手に出る中身：${esc(summary)}</span></div>
      ${ck.issues.length
        ? `<ul class="site-ready-list">${ck.issues.map((x) => `<li>${esc(x.text)}</li>`).join('')}</ul>`
        : `<div class="small site-ready-ok">✓ 準備ができています。「${upLabel()}」を押すと、今の内容が選手の画面に反映されます。</div>`}
    </div>`;
  }
  function html() {
    const st = state();
    const body = () => (W.tab === 'views' ? viewsHtml() : W.tab === 'names' ? h.ui.names('site', site().roster) : readyHtml() + ST.KINDS.map(listHtml).join(''));
    return `${h.ui.head({ act: 'site', name: nameOf(), status: st.t, warn: st.k, main: 'update', label: W.starting ? '更新中…' : W.run ? '準備中…' : upLabel(), strong: st.changed || !site().fileId, disabled: W.starting || W.run })}
      <p class="muted small" style="margin:0 0 10px">いつも同じリンクを選手全員に渡しておく使い方です。見せるものを決めて「選手に反映する」を押すと、選手の画面が変わります。</p>
      ${h.ui.keyNote()}
      ${h.ui.link({ act: 'site', url: link(), note: '選手サイトのリンク（中身を反映しても、リンクは変わりません）' })}
      ${h.ui.tabs('site', W.tab)}
      ${body()}`;
  }
  function itemWaiting(x) {
    if (!W.run || !W.run.left.length) return 0;
    const left = new Set(W.run.left);
    const b = ((W.run.payload && W.run.payload.bundles) || []).find((y) => y.id === x.id);
    if (!b) return 0;
    return (b.items || []).filter((it) => left.has(it.src)).length;
  }
  function listHtml(kind) {
    const list = ST.shown(S.db, kind); const outs = kind === 'book' && list.length ? build().outs : {};
    const sub = (x) => {
      const wait = itemWaiting(x);
      const wBdg = wait ? `<span class="bdg warn">映像を準備中（あと${wait}本）</span>` : '';
      if (kind === 'book') {
        const { i, text } = bookSub(x.obj); const p = ST.privates(S.db, [], [x.obj]); const mine = p.playlists.length + p.clips.length;
        return [wBdg, esc(text), i.rows ? '' : '<span class="sp-warn">選手に出る行がないので、出ません</span>', mine ? `<span class="sp-warn">「自分だけ」の${esc(privText(p))}は、更新のときに公開するか聞きます</span>` : outs[x.id] ? `<span class="sp-warn">見られない映像 ${outs[x.id]}本は出ません</span>` : ''];
      }
      if (kind === 'game') return [wBdg, x.obj.date || '', fmtTime(x.obj.duration || 0), !wait && !(x.obj.shareLite && x.obj.shareLite.state === 'ready') ? `<span class="sp-warn">${gameRel(x.obj) ? '軽い版をまだ作っていません（更新のときに作ります。できるまで選手には出ません）' : '映像がまだありません'}</span>` : ''];
      if (isPrivate(x.obj)) return ['<span class="sp-warn">選手には出ません（「全員に公開」にすると出ます）</span>'];
      const cs = (x.obj.items || []).map((id) => get('clips', id)).filter(Boolean); const mine = cs.filter(isPrivate).length; const hid = hiddenIn(x.obj);
      return [wBdg, `${cs.length}本`, SH.fmtLen(cs.reduce((a, c) => a + c.end - c.start, 0)), mine ? `<span class="sp-warn">「自分だけ」${mine}本は、更新のときに公開するか聞きます</span>` : '', hid ? `<span class="sp-warn">ほかの人の「自分だけ」${hid}本は出ません</span>` : ''];
    };
    return `<div class="sp-card"><div class="sp-card-h"><b>${KIND[kind]}</b><span class="small muted">${list.length}件</span><div class="hspacer"></div><button class="btn sec sm" data-site-pick="${kind}">＋ ${KIND[kind]}を追加</button></div>
      ${list.map((x, i) => `<div class="sp-it" data-id="${esc(x.id)}"><span class="n">${i + 1}</span><span class="t">${esc(nameIn(kind, x.obj))} ${pubBadge(kind, x.obj)}<small class="muted">${sub(x).filter(Boolean).join(' ・ ')}</small></span>
        <button class="x" data-site-mv="-1" title="上へ"${i ? '' : ' disabled'}>↑</button><button class="x" data-site-mv="1" title="下へ"${i < list.length - 1 ? '' : ' disabled'}>↓</button><button class="btn sec sm" data-site-off>見せない</button></div>`).join('') || `<div class="empty sm">まだ見せる${KIND[kind]}を選んでいません。右上の「＋ ${KIND[kind]}を追加」から選べます。</div>`}</div>`;
  }

  // ------------------------------------------------------------ 視聴状況（プレーブック・プレイリスト × 名前）
  const tableNow = () => { const v = h.views(); return ST.table((v && v.recs) || [], build().payload, site().roster); };
  const colIndexOf = (t) => (W.col ? t.cols.findIndex((c) => c.id === W.col) : -1);
  const doneInView = (n, ci) => (ci >= 0 ? n.cells[ci].done : n.done);
  const fmtClock = (ms) => { if (!ms) return ''; const d = new Date(ms); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
  function viewsHtml() {
    const names = SH.cleanRoster(site().roster); const v = h.views();
    if (!h.trackCfg()) return `<div class="sp-note">${isAdmin() ? '先に「⚙ 選手への共有の設定」で、視聴の記録のフォームとスプレッドシートを入れてください。' : '管理者が「⚙ 選手への共有の設定」で、視聴の記録を設定する必要があります。'}</div>`;
    if (!names.length) return '<div class="empty sm">選手の名前の一覧を入れると、だれが見たかが分かります。<br><button class="btn sm" data-site="roster" style="margin-top:8px">名前の一覧を入れる</button></div>';
    if (!v) return '<div class="empty sm">読み込み中です…</div>';
    const t = tableNow();
    if (!t.cols.length) return '<div class="empty sm">見せるプレーブック・プレイリストがまだありません。「中身」タブで追加して「選手に反映する」を押すと、ここに視聴状況が出ます。<br><button class="btn sm sec" data-site-tab="items" style="margin-top:8px">中身タブへ</button></div>';
    const ci = colIndexOf(t);
    if (ci < 0) W.col = '';
    const shownCols = ci >= 0 ? [{ c: t.cols[ci], i: ci }] : t.cols.map((c, i) => ({ c, i }));
    const findName = KFRGameSearch.finder(W.q || '');
    const sorted = ST.sortTableNames(t.names, ci, W.sort);
    const rows = sorted.filter((n) => (!W.todo || !doneInView(n, ci)) && (!findName || findName([n.name])));
    const sum = ST.tableSummary(t, ci);
    const leftCount = sum.mid + sum.unopened;
    const loading = !!(h.viewsLoading && h.viewsLoading());
    const cell = (c) => (c.done ? `<b class="ok">✓ ${c.total ? '全部見た' : '開いた'}</b>` : c.opens || c.seen || c.clips ? `<b class="mid">途中（${c.seen}/${c.total}）</b>` : '<b class="no">未開封</b>');
    const anyLeft = v.recs && leftCount > 0;
    const okPct = sum.total ? Math.round((sum.done / sum.total) * 100) : 0;
    const midPct = sum.total ? Math.min(100 - okPct, Math.round((sum.mid / sum.total) * 100)) : 0;
    return `${v.err ? `<div class="sp-note">${esc(v.err)}</div>` : ''}
      ${changedSince() ? '<p class="small sp-warn" style="margin:0 0 8px">※ まだ選手に出していない変更があります（「選手に反映する」を押すまで、選手の画面には出ません）。</p>' : ''}
      ${v.recs ? `<div class="site-vsum">
        <div class="site-vsum-row">
          <span><b>${sum.done}</b> / ${sum.total}人 が確認済み（${sum.pct}%）</span>
          <span class="site-vsum-stat"><b class="mid">途中 ${sum.mid}人</b> ・ <b class="no">未開封 ${sum.unopened}人</b></span>
        </div>
        <div class="site-vprog" aria-hidden="true"><i class="ok" style="width:${okPct}%"></i><i class="mid" style="width:${midPct}%"></i></div>
      </div>` : ''}
      <div class="sp-bar site-vbar">
        <input type="search" class="inp sm" data-site-q value="${esc(W.q || '')}" placeholder="選手の名前で検索" aria-label="選手の名前で検索" autocomplete="off">
        <select class="sel sm" data-site-col aria-label="対象で絞り込む">
          <option value="">すべて（${t.cols.length}件）</option>
          ${t.cols.map((c) => `<option value="${esc(c.id)}"${c.id === W.col ? ' selected' : ''}>${esc(c.title || '（名前なし）')}</option>`).join('')}
        </select>
        <select class="sel sm" data-site-sort aria-label="並べ替え">
          <option value="roster"${W.sort !== 'unseen' ? ' selected' : ''}>名簿の順</option>
          <option value="unseen"${W.sort === 'unseen' ? ' selected' : ''}>未確認を先に</option>
        </select>
        <label class="ck sm"><input type="checkbox" data-site-todo${W.todo ? ' checked' : ''}> まだの人だけ</label>
        ${anyLeft ? `<button class="btn sec sm" data-site="copytodo">まだ見ていない人の名前をコピー（${leftCount}人）</button>` : ''}
        <button class="btn sec sm" data-site="reload"${loading ? ' disabled' : ''}>${loading ? '読み込み中…' : '読み直す'}</button><button class="btn sec sm" data-site="roster">名前の一覧を直す</button>
        ${v.at ? `<span class="muted small">取得 ${esc(fmtClock(v.at))}</span>` : ''}
      </div>
      ${!v.recs ? '' : rows.length ? `<div class="site-tblw site-tblw-main"><table class="site-tbl"><thead><tr><th>名前</th>${shownCols.map(({ c, i }) => `<th title="${esc(c.title)}">${c.secs ? `<button data-site-book="${i}" title="見出しごとに見る">${esc(c.title || '（名前なし）')} ▸</button>` : `<span>${esc(c.title || '（名前なし）')}</span>`}<small>${t.names.filter((n) => n.cells[i].done).length}/${t.names.length}人</small></th>`).join('')}</tr></thead>
        <tbody>${rows.map((n) => `<tr><th>${esc(n.name)}</th>${shownCols.map(({ i }) => `<td><button data-site-cell="${i}" data-n="${esc(n.name)}">${cell(n.cells[i])}</button></td>`).join('')}</tr>`).join('')}</tbody></table></div>`
    : W.q ? '<div class="empty sm">条件に合う選手が見つかりません。検索の言葉を変えてください。<br><button class="btn sm sec" data-site="clearq" style="margin-top:8px">検索を消す</button></div>' : '<div class="empty sm">全員が見ました。</div>'}
      <p class="muted small">「見た」＝クリップの8割以上を実際に再生したとき（同じ所の繰り返しは1回分）。クリップを足すと「途中」に戻ります。試合映像は記録しません。プレーブックは見出しで数えます。映像のある見出しは、すぐ下の映像を全部見たとき、文章だけの見出しは、続けて3秒画面に出たときです（読んだ証拠にはなりません）。冊の名前を押すと、見出しごとの表が出ます。<br>記録は届くまで1分ほどかかることがあります。選手の通信の状態によっては届かないこともあります。選手が名前を選び間違えると、ほかの人の記録になります。</p>`;
  }
  /** まだ見ていない人（選んだ対象で未開封・途中の人）の名前を、1行に1人ずつコピーする */
  async function copyTodo() {
    const v = h.views(); if (!v || !v.recs) return; // 記録が読めていないときは、全員が「まだ」に見えるので出さない
    const t = tableNow(); const ci = colIndexOf(t);
    const names = t.names.filter((n) => !doneInView(n, ci)).map((n) => n.name);
    if (!names.length) return toast('全員が見ました');
    const label = ci >= 0 ? `「${t.cols[ci].title || '（名前なし）'}」を` : '';
    try { await navigator.clipboard.writeText(names.join('\n')); toast(`${label}まだ見ていない人（途中の人も含む）${names.length}人の名前をコピーしました`); } catch (_) { toast('コピーできませんでした。もう一度押してください', 'err'); }
  }
  const secName = (s) => s.title || (s.i < 0 ? '（はじめの部分）' : '（名前のない見出し）');
  /** マスを押したとき: その人がまだ見ていないもの（プレーブックは見出し、プレイリストはクリップ） */
  async function cellBox(name, i) {
    const t = tableNow(); const col = t.cols[i]; const c = col && (t.names.find((n) => n.name === name) || { cells: [] }).cells[i]; if (!c) return;
    const un = new Set(c.unseen); const book = !!col.secs; const what = book ? '見出し' : 'クリップ';
    const all = book ? col.secs.map((s) => ({ t: secName(s), left: !s.keys.every((k) => !un.has(k)), some: s.video ? `映像 ${s.keys.filter((k) => !un.has(k)).length}/${s.keys.length}` : '文章' })) : col.items.map((x) => ({ t: x.title, left: un.has(x.key) }));
    const left = all.filter((x) => x.left);
    await modal(`${name} ・ ${col.title || '（名前なし）'}`, `
      <p>${c.opens ? `最後に開いた日時: <b>${esc(h.ago(c.last) || '不明')}</b>（${c.opens}回）` : 'まだ開いていません。'}</p>
      ${left.length ? `<p class="small muted">まだ見ていない${what}（${left.length}${book ? '個' : '本'}）</p><div class="sp-items">${left.map((x) => `<div class="sp-it"><span class="n">${all.indexOf(x) + 1}</span><span class="t">${esc(x.t)}</span>${x.some ? `<span class="muted small">${x.some}</span>` : ''}</div>`).join('')}</div>` : all.length ? `<p>全部の${what}を見ました。</p>` : ''}`,
    [['ok', '閉じる', '']], { width: 460 });
  }
  /** 冊の名前を押したとき: 見出し × 名前。名前を押すと、その人のまだの見出し */
  async function bookBox(i) {
    const t = tableNow(); const col = t.cols[i]; if (!col || !col.secs) return;
    let who = null;
    await modal(`${col.title || '（名前なし）'} ・ 見出しごと`, !col.secs.length ? '<p>数える見出しがありません。</p>' : `
      <div class="site-tblw site-secs"><table class="site-tbl"><thead><tr><th>見出し</th><th>見た人</th>${t.names.map((n, k) => `<th><button data-who="${k}" title="まだの見出しを見る">${esc(n.name)}</button></th>`).join('')}</tr></thead>
        <tbody>${col.secs.map((s, k) => `<tr><th title="${esc(secName(s))}">${s.video ? '▶ ' : ''}${esc(secName(s))}</th><td>${col.rows.filter((r) => r.secs[k]).length}/${col.rows.length}</td>${t.names.map((n) => `<td>${n.cells[i].secs[k] ? '<b class="ok">✓</b>' : '<b class="no">・</b>'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <p class="muted small">▶ は映像のある見出し（映像を全部見たら ✓）。ほかは文章だけの見出し（3秒表示したら ✓）。名前を押すと、まだの見出しが出ます。</p>`,
    [['ok', '閉じる', '']], { width: 900, onOpen: (ov) => ov.addEventListener('click', (e) => { const b = e.target.closest('[data-who]'); if (b) { who = t.names[+b.dataset.who].name; ov.querySelector('[data-act]').click(); } }) });
    if (who != null) cellBox(who, i);
  }

  // ------------------------------------------------------------ 名前の一覧・サイトの名前・URL
  async function editRoster() {
    const sources = (h.rosterSources ? h.rosterSources(ST.PAGE) : []);
    const cur = SH.cleanRoster(site().roster);
    const r = await modal('選手サイトの名前の一覧', `
      <p class="muted small" style="margin-top:0">選手の名前を、1行に1人ずつ入れてください。選手は初めて開いたときに、この一覧から自分の名前を選びます（その端末が覚えます）。<br>この一覧は、選手サイトのリンクを知っている人には見えます。</p>
      ${sources.length ? `<div class="sp-rtools"><span class="small muted">ほかの名簿から取り込む：</span>${sources.map((s, i) => `<button type="button" class="btn sec sm" data-rsrc="${i}">${esc(s.label)}（${s.names.length}人）</button>`).join('')}</div>` : ''}
      <textarea class="inp" name="roster" rows="12" placeholder="山田太郎&#10;佐藤次郎">${esc(cur.join('\n'))}</textarea>
      <div class="sp-rstat small muted" id="spRstat"></div>`,
    [['cancel', 'キャンセル', 'sec'], ['ok', '保存', '']], { width: 500, onOpen: (ov) => {
      const ta = ov.querySelector('textarea[name="roster"]');
      const st = ov.querySelector('#spRstat');
      const sync = () => {
        const info = SH.rosterStats(ta.value);
        st.textContent = `現在 ${info.count}人` + (info.dups ? `（重複 ${info.dups}件は保存時に自動で1つにまとまります）` : '');
      };
      ta.addEventListener('input', sync);
      ov.addEventListener('click', (e) => {
        const b = e.target.closest('[data-rsrc]'); if (!b) return;
        const src = sources[+b.dataset.rsrc]; if (!src) return;
        const merged = SH.cleanRoster([...SH.cleanRoster(ta.value), ...src.names]);
        ta.value = merged.join('\n');
        sync();
      });
      sync();
    } });
    if (r.act !== 'ok') return;
    put('playerSite', { id: 'main', roster: SH.cleanRoster(r.vals.roster) });
    toast(`名前の一覧を保存しました。「${upLabel()}」を押すと選手の画面に反映されます`, 'ok', 7000);
  }
  async function menu(anchor) {
    const s = site();
    const v = await popMenu(anchor, [
      { label: '名前を変更', value: 'rename' },
      { label: `選手の名前の一覧（${SH.cleanRoster(s.roster).length}人）`, value: 'roster' },
      ...(s.fileId ? [{ label: '選手が開けるか確かめる', value: 'check' }, { sep: true }, { label: 'URL を作り直す（前のリンクを使えなくする）', value: 'reissue' }] : []),
    ]);
    if (v === 'roster') return editRoster();
    if (v === 'check') return h.verify(ST.PAGE);
    if (v === 'rename') {
      const name = await promptBox('選手サイトの名前', '名前（選手の画面の一番上に出ます）', s.name || '');
      if (name) put('playerSite', { id: 'main', name });
    }
    if (v === 'reissue') {
      if (!(await confirmBox('URL を作り直しますか？', '前のリンクは使えなくなります（転送されたリンクも開けなくなります）。今の設定の内容で公開し直すので、選手に新しいリンクを送ってください。視聴の記録は残ります。', '作り直す', ''))) return;
      if (W.run) { clearTimeout(W.run.timer); W.run = null; }
      try { await api.shareUnpublish({ rel: ST.fileRel(site()) }); } catch (e) { return toast(e.message, 'err', 6000); }
      put('playerSite', { id: 'main', gen: (site().gen || 0) + 1, fileId: '', pubHash: '', publishedAt: 0, pubWait: 0, pubFmt: 0, pubApp: '' });
      return update();
    }
  }

  /** 押された所が選手サイトのものなら true */
  function click(t) {
    const c = t.closest('[data-site],[data-site-tab],[data-site-pick],[data-site-mv],[data-site-off],[data-site-todo],[data-site-cell],[data-site-book]'); if (!c) return false;
    const d = c.dataset; const text = () => `${nameOf()}\n${link()}`;
    const row = c.closest('[data-id]'); const id = row && row.dataset.id;
    if (d.siteTab) { W.tab = d.siteTab; h.render(); }
    else if (d.sitePick) pick(d.sitePick);
    else if (d.siteMv) { const l = ST.shown(S.db, ST.parseId(id).kind); const i = l.findIndex((x) => x.id === id); const ch = ST.reorder(l, i, i + +d.siteMv); if (ch.length) put('siteItems', ch); }
    else if ('siteOff' in d) setShown([], [id]);
    else if ('siteTodo' in d) { W.todo = c.checked; h.render(); }
    else if (d.siteCell) cellBox(d.n, +d.siteCell);
    else if (d.siteBook) bookBox(+d.siteBook);
    else if (d.site === 'open') h.open();
    else if (d.site === 'update') update();
    else if (d.site === 'menu') menu(c);
    else if (d.site === 'copy') h.copy(link());
    else if (d.site === 'openurl') { const u = link(); if (u) api.openExternal(u); }
    else if (d.site === 'line') api.openExternal(h.lineUrl(text()));
    else if (d.site === 'roster') editRoster();
    else if (d.site === 'copytodo') copyTodo();
    else if (d.site === 'clearq') { W.q = ''; h.render(); }
    else if (d.site === 'reload') h.loadViews(true);
    return true;
  }
  function change(t) {
    if (t && 'siteCol' in t.dataset) { W.col = t.value; h.render(); return true; }
    if (t && 'siteSort' in t.dataset) { W.sort = t.value; h.render(); return true; }
    return false;
  }
  function input(t) {
    if (!t || !('siteQ' in t.dataset)) return false;
    W.q = t.value;
    const pos = [t.selectionStart, t.selectionEnd];
    h.render();
    const n = document.querySelector('[data-site-q]');
    if (n) { n.focus(); try { n.setSelectionRange(pos[0], pos[1]); } catch (_) {} }
    return true;
  }
  const wantsViews = () => W.tab === 'views' && !!h.trackCfg() && SH.cleanRoster(site().roster).length > 0;
  return { navHtml, html, click, change, input, wantsViews, menuItem, toggle, page: () => ({ id: ST.PAGE, fileId: site().fileId || '' }) };
}

/* kfr-build:2.34.1-web-20261231-162034 */

'use strict';
/*
 * 「選手に送る」モード（コーチ・管理者だけ）。
 * クリップ・プレイリスト・試合まるごとを「まとめ」（題名＋ひとこと）にして「選手ページ」に入れ、LINE で送るリンクを作る。
 * 選手はサインインなしで webapp/p.html を開いて見る（引き継ぎ文書の KEIO FILM ROOM の共有のしかたを、Studio のしくみに合わせたもの）。
 *
 * 記録（docs/データ仕様書.md 第8節）
 *   sharePages: { name, gen, fileId, publishedAt, pubHash }      … 選手ページ。gen は URL を作り直した回数
 *   shares:     { pageId, title, message, lite, cut, items: [{ k: 'clip'|'game', id, rel? }], sentAt } … まとめ
 *   sharePages.roster: ['名前', …]                                 … 視聴状況の名前の一覧（選手ページごと。v1.20.0）
 *   shareConfig/main: { apiKey, viewerUrl, track: { form, f, sheet } } … 管理者だけ。track は視聴状況の記録の Google フォームとスプレッドシート
 *   games.shareLite: { state, rel }                                … 選手用の軽い版
 * 公開用のファイルの中身は src/share.js（buildPayload）。書き出しは api.sharePublish（Mac: main.js、Web: webapp/host.js）
 */
S.views.share = (() => {
  const el = $('#tab-share');
  const Z = { page: KFRSite.PAGE, tab: 'items', retry: {}, wait: {}, cutting: new Set(), access: {}, accTimer: {}, views: null, viewsLoading: false, showLink: {}, pageQ: '', shareQ: '' };
  const SH = window.KFRShare;
  const keys = KFRListKeys.create({ box: el, search: '#spPageQ',
    items: () => $$(Z.pageQ ? '.sp-pages [data-page]' : '.sp-pages .plrow', el), // 検索しているときは、見つかった選手ページだけ
    id: (n) => n.dataset.page || KFRSite.PAGE, open: (id) => { Z.page = id; render(); } });
  const cfg = () => get('shareConfig', 'main') || {};
  const pages = () => [...S.db.sharePages].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const curPage = () => get('sharePages', Z.page) || pages()[0] || null;
  /** 確かめる相手: 選手ページか、選手サイト（id は 'site'） */
  const target = (id) => (id === KFRSite.PAGE ? SITE.page() : get('sharePages', id));
  const PROBLEM = { gone: '消えた', video: '映像がまだない', preparing: '切り出し中' };

  /** 中身が変わったかを見るための短い印（公開した後に変更があるか） */
  function hashOf(payload) {
    const s = JSON.stringify({ ...payload, updatedAt: 0 });
    let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return h.toString(36) + ':' + s.length;
  }
  const payloadOf = (pageId) => SH.buildPayload(S.db, pageId, { clipTitle, track: trackCfg() });
  /** 視聴状況の設定（フォームとスプレッドシート）がそろっているときだけ */
  const trackCfg = () => { const t = cfg().track; return t && t.form && t.f && t.sheet ? t : null; };
  const linkOf = (page, bundleId) => (page && page.fileId ? SH.viewerLink(cfg(), page.fileId, bundleId) : '');
  const lineUrl = (text) => `https://line.me/R/share?text=${encodeURIComponent(text)}`;
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); toast('コピーしました'); } catch (_) { toast('コピーできませんでした。文を選んでコピーしてください', 'err'); }
  }

  // ------------------------------------------------------------ 公開（公開用のファイルを書き出す）
  /**
   * 選手ページの公開用のファイルを書き出す。
   * Google ドライブにまだ届いていない映像（大きい試合映像・切り出したばかりのクリップ）は、今回は外して公開し、
   * 届いたら自動で公開し直して足す（このアプリを開いている間。時間の上限はない。最初の10分は15秒ごと、その後は1分ごと）
   */
  async function publish(pageId, { quiet = false, startedAt = 0 } = {}) {
    clearTimeout(Z.retry[pageId]); delete Z.retry[pageId];
    const page = get('sharePages', pageId); if (!page) return false;
    let payload;
    try { payload = payloadOf(pageId); } catch (e) { toast(e.message, 'err'); return false; }
    const t0 = startedAt || Date.now();
    const again = () => {
      Z.retry[pageId] = setTimeout(() => publish(pageId, { quiet: true, startedAt: t0 }), Date.now() - t0 < 10 * 60000 ? 15000 : 60000);
    };
    try {
      const r = await api.sharePublish({ rel: SH.pageFileRel(page), payload });
      Z.wait[pageId] = r.waiting || 0;
      if (r.broken && r.broken.length) repairBroken(pageId, r.broken);
      if (r.pending) { again(); render(); return false; }
      const moved = page.fileId && page.fileId !== r.fileId;
      // 届いていないものがあるうちは、「公開した後に変更あり」と出さないよう、印は全部届いてから付ける
      put('sharePages', { id: pageId, fileId: r.fileId, publishedAt: Date.now(), pubHash: r.waiting ? '' : hashOf(payload) });
      verify(pageId);
      if (moved) toast('選手ページのリンクが変わりました。選手に新しいリンクを送ってください', 'err', 10000);
      const seePlayer = ['選手画面で確認 ↗', () => { const u = linkOf(get('sharePages', pageId) || page); if (u) api.openExternal(u); }];
      if (r.waiting) { again(); if (!quiet) toast(`届いたものから選手ページに出しました。あと ${r.waiting}本は Google ドライブに届いたら自動で足します（このアプリを開いたままにしてください）`, '', 9000, seePlayer); }
      else if (startedAt) toast(`「${page.name}」に全部そろいました`, 'ok', 9000, seePlayer);
      else if (!quiet) toast('選手ページを公開しました', 'ok', 9000, seePlayer);
      render();
      return true;
    } catch (e) {
      toast(e.message || '公開できませんでした', 'err', 10000);
      render();
      return false;
    }
  }
  /** 送る用の映像が空だった（前に切り出しに失敗した）クリップは、印を外して作り直す */
  function repairBroken(pageId, rels) {
    for (const sh of SH.pageShares(S.db, pageId)) {
      if (!sh.items.some((it) => it.rel && rels.includes(it.rel))) continue;
      const items = sh.items.map((it) => (it.rel && rels.includes(it.rel) ? (({ rel, ...rest }) => rest)(it) : it));
      const [saved] = put('shares', { id: sh.id, items });
      if (saved) prepareMedia(saved);
    }
  }
  const waiting = (pageId) => !!Z.retry[pageId];
  /** 切り出し中・Google ドライブ届き待ちの本数 */
  function pendingOf(page) {
    let preparing = 0;
    for (const sh of SH.pageShares(S.db, page.id)) preparing += SH.resolveItems(sh, S.db, { clipTitle }).filter((x) => x.problem === 'preparing').length;
    return { preparing, uploading: waiting(page.id) ? (Z.wait[page.id] || 0) : 0 };
  }

  /**
   * 選手が本当に開けるかを、選手と同じ形（鍵だけ）で確かめる。結果はこのPCの画面だけに出す（記録には残さない）。
   * Mac 版は Google ドライブへのアップロードが終わるまで開けないので、「まだ」のあいだは少しずつ時間をおいてやり直す
   */
  async function verify(pageId, attempt = 0) {
    clearTimeout(Z.accTimer[pageId]); delete Z.accTimer[pageId];
    const page = target(pageId); const c = cfg();
    if (!page || !page.fileId || !c.apiKey || !api.shareCheck) { delete Z.access[pageId]; return; }
    const fileId = page.fileId;
    Z.access[pageId] = { state: 'checking', fileId };
    render();
    let r;
    try { r = await api.shareCheck({ apiKey: c.apiKey, viewerUrl: c.viewerUrl, fileId }); } catch (_) { r = { ok: false, reason: 'other' }; }
    if ((target(pageId) || {}).fileId !== fileId) return; // 確かめている間に URL を作り直した
    if (!r.ok && ['private', 'net'].includes(r.reason) && attempt < 12) {
      Z.access[pageId] = { state: 'checking', fileId, wait: true };
      Z.accTimer[pageId] = setTimeout(() => verify(pageId, attempt + 1), 10000);
      render();
      return;
    }
    Z.access[pageId] = { state: r.ok ? 'ok' : 'bad', reason: r.reason, bad: r.bad, fileId, at: Date.now() };
    if (!r.ok && SH.ACCESS_TEXT[r.reason]) toast(SH.ACCESS_TEXT[r.reason], 'err', 12000);
    render();
  }
  function accessState(page) {
    const a = Z.access[page.id];
    if (!a || a.fileId !== page.fileId) {
      // この画面を開いてから、まだ確かめていない公開中のページは、一度だけ確かめる
      if (page.fileId && cfg().apiKey && !Z.accTimer[page.id]) Z.accTimer[page.id] = setTimeout(() => verify(page.id), 0);
      return null;
    }
    if (a.state === 'checking') return { t: a.wait ? '選手が開けるか確かめています（Google ドライブへのアップロードを待っています）…' : '選手が開けるか確かめています…', k: '' };
    if (a.state === 'bad') return { t: SH.ACCESS_TEXT[a.reason] || '選手が開けません', k: 'warn' };
    return { t: '選手が開けることを確かめました', k: '' };
  }
  function pubState(page) {
    const p = pendingOf(page);
    const parts = [];
    if (p.preparing) parts.push(`${p.preparing}本を切り出し中`);
    if (p.uploading) parts.push(`${p.uploading}本は Google ドライブに届くのを待っています`);
    else if (waiting(page.id)) parts.push('Google ドライブに届くのを待っています');
    if (parts.length) return { t: `${page.fileId ? '公開中・' : ''}${parts.join('・')}（届いたら自動で選手ページに足します）`, k: 'warn' };
    if (!page.fileId) return { t: 'まだ公開していません', k: 'warn' };
    let now = ''; try { now = hashOf(payloadOf(page.id)); } catch (_) {}
    const acc = accessState(page);
    if (acc && acc.k) return acc;
    if (now && now !== page.pubHash) return { t: 'まだ選手に出していない変更があります（「選手に反映する」を押すと選手の画面に反映されます）', k: 'warn', changed: true };
    if (acc) return { t: `公開中（${new Date(page.publishedAt || 0).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}） ・ ${acc.t}`, k: '' };
    return { t: `公開中（${new Date(page.publishedAt || 0).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}）`, k: '' };
  }

  /**
   * 送るための映像を作る（Mac 版は ffmpeg、ウェブ版は webapp/convert.js）。作り終わったものから公開し直す
   *   - クリップ（cut のまとめ）: 送る範囲だけ 720p で切り出す（数MB）。同じクリップ・同じ範囲のファイルは使い回す
   *   - 試合まるごと（lite のまとめ）: 軽い版を裏で作る。できるまでは元の試合映像で送り、できたら差し替わる
   */
  async function prepareMedia(sh) {
    if (!(await canCut())) return;
    const jobs = [];
    if (sh.cut) {
      const need = sh.items.map((it, i) => ({ it, i })).filter(({ it }) => it.k === 'clip' && !it.rel && get('clips', it.id));
      const list = need.map(({ it, i }) => {
        const c = get('clips', it.id); if (!c || isReelClip(c)) return null;
        const g = game(c.gameId);
        return g && gameRel(g) ? { gameId: g.id, rel: gameRel(g), start: c.start, end: c.end, title: clipTitle(c), out: SH.cutRel(c), i, id: it.id } : null;
      }).filter((x) => x && !Z.cutting.has(x.out));
      if (list.length) {
        list.forEach((x) => Z.cutting.add(x.out));
        const jobId = startJob('送るクリップを切り出し', { retry: () => { Z.page = sh.pageId; setTab('share'); publish(sh.pageId); }, retryLabel: '選手に反映する', hint: 'できた分は残っています。もう一度「選手に反映する」で続きから進みます' });
        jobs.push([jobId, api.shareCut({ items: list, jobId }).then(() => {
          const cur = get('shares', sh.id); if (!cur) return;
          const items = cur.items.map((it) => { const m = list.find((x) => x.id === it.id && it.k === 'clip'); return m && !it.rel ? { ...it, rel: m.out } : it; });
          put('shares', { id: sh.id, items });
          return publish(sh.pageId, { quiet: true }); // 切り出せたクリップから出す（試合の軽い版を待たない）
        }).finally(() => list.forEach((x) => Z.cutting.delete(x.out)))]);
      }
    }
    if (sh.lite) {
      const gids = new Set();
      for (const it of sh.items) {
        if (it.k !== 'game') continue; // 軽い版は試合まるごとだけ（クリップは切り出す）
        const g = game(it.id);
        if (g && !(g.shareLite && g.shareLite.state === 'ready') && gameRel(g) && !Z.cutting.has('lite:' + g.id)) gids.add(g.id);
      }
      for (const gid of gids) {
        const g = game(gid);
        const out = `${SH.SHARE_DIR}/${gid}-720p.mp4`;
        Z.cutting.add('lite:' + gid);
        const jobId = startJob('選手用の軽い版', { retry: () => { Z.page = sh.pageId; setTab('share'); publish(sh.pageId); }, retryLabel: '選手に反映する', hint: 'できた分は残っています。もう一度「選手に反映する」で続きから進みます' });
        jobs.push([jobId, api.shareLite({ gameId: gid, rel: gameRel(g), out, duration: g.duration, title: g.title, jobId })
          .then(() => { put('games', { id: gid, shareLite: { state: 'ready', rel: out, at: Date.now() } }); return publish(sh.pageId, { quiet: true }); })
          .finally(() => Z.cutting.delete('lite:' + gid))]);
      }
    }
    if (!jobs.length) return;
    render();
    const rs = await Promise.allSettled(jobs.map(([, p]) => p));
    rs.forEach((r, i) => { if (r.status === 'rejected') jobError(r.reason, jobs[i][0]); });
    render();
  }

  // ------------------------------------------------------------ 画面
  // 選手サイトと選手ページは同じ並び: 見出し（名前・状態・主なボタン・…）→ リンク → 中身／視聴状況／名前の一覧
  // act は押した所の印（選手サイトは 'site'、選手ページは 'pa'）
  const UI = {
    head: ({ act, name, status, warn, main, label, strong, disabled }) => `
      <div class="sp-head">
        <div><h2>${esc(name)}</h2><div class="small ${warn ? 'sp-warn' : 'muted'}">${esc(status)}</div></div>
        <div class="hspacer"></div>
        <button class="btn${strong ? '' : ' sec'} sm" data-${act}="${main}"${disabled ? ' disabled' : ''}>${label}</button>
        <button class="btn sec sm" data-${act}="menu">…</button>
      </div>`,
    keyNote: () => (cfg().apiKey ? '' : `<div class="sp-note">公開するには、管理者が Google の鍵を入れる必要があります。中身は先に用意できます。${isAdmin() ? ' <button class="btn sm sec" data-spcfg>鍵を入れる</button>' : ''}</div>`),
    // リンクは鍵を含むので、既定では伏せ字で出す（表示を押したときだけ全体）。コピー・LINE・開くは元のリンクを使う
    link: ({ act, url, note }) => {
      const off = url ? '' : ' disabled';
      const shown = !!Z.showLink[act];
      return `<div class="sp-link"><span class="small muted">${note}</span>
        <div class="sp-linkrow"><input class="inp" readonly value="${esc(shown ? url : SH.maskLink(url))}" placeholder="公開すると、ここにリンクが出ます" aria-label="選手へのリンク${shown ? '' : '（伏せ字）'}">
          <button class="btn sec sm" data-${act}="showlink" aria-pressed="${shown}"${off}>${shown ? '隠す' : '表示'}</button>
          <button class="btn sec sm" data-${act}="copy"${off}>コピー</button><button class="btn sm sec" data-${act}="line"${off}>LINEで送る</button>
          <button class="btn sec sm" data-${act}="openurl" title="選手の画面を開いて確かめます"${off}>開く ↗</button></div></div>`;
    },
    tabs: (act, cur) => `<div class="sp-bar"><div class="seg">${[['items', '中身'], ['views', '視聴状況'], ['names', '名前の一覧']].map(([k, l]) => `<button data-${act}-tab="${k}" class="${cur === k ? 'on' : ''}" aria-pressed="${cur === k}">${l}</button>`).join('')}</div></div>`,
    names: (act, roster) => {
      const names = SH.cleanRoster(roster);
      return `<div class="sp-card"><div class="sp-card-h"><b>選手の名前</b><span class="small muted">${names.length}人</span><div class="hspacer"></div><button class="btn sec sm" data-${act}="roster">${names.length ? '直す' : '＋ 名前を追加'}</button></div>
        ${names.length ? '' : '<p class="muted small">選手は初めて開いたときに、この中から自分の名前を選びます。名前があると、だれが見たかが分かります。</p>'}
        <div class="sp-card-i">${names.map((n) => `<span class="bdg sub">${esc(n)}</span>`).join('')}</div></div>`;
    },
  };

  function render() {
    if (!el.classList.contains('on')) return;
    const allPages = pages();
    const findPage = KFRGameSearch.finder(Z.pageQ || '');
    const list = allPages.filter((p) => !findPage || findPage([p.name, ...SH.pageShares(S.db, p.id).map((sh) => sh.title)]));
    const onSite = Z.page === KFRSite.PAGE;
    const page = onSite ? null : (get('sharePages', Z.page) || allPages[0] || null);
    if (page) Z.page = page.id;
    const top = onSite && $('.sp-main', el) ? $('.sp-main', el).scrollTop : 0; // 見せるものを並べ替えても、見ている位置を変えない
    const side = onSite && $('.site-tblw', el) ? $('.site-tblw', el).scrollLeft : 0;
    const actEl = document.activeElement;
    const keepId = actEl && el.contains(actEl) && ['spPageQ', 'spShareQ'].includes(actEl.id) ? actEl.id : '';
    const keepPos = keepId ? [actEl.selectionStart, actEl.selectionEnd] : null;
    el.innerHTML = `
      <div class="sp">
        <aside class="sp-pages">
          ${SITE.navHtml(onSite)}
          <div class="ph">選手ページ<div class="hspacer"></div><button class="btn sm sec" id="spNew">＋ 選手ページ</button></div>
          <p class="muted small sp-help">今回だけ送る「まとめ」を、グループごとに分ける</p>
          ${allPages.length > 1 || Z.pageQ ? `<input type="search" class="inp sm sp-q" id="spPageQ" value="${esc(Z.pageQ)}" placeholder="選手ページ・まとめ名で検索" aria-label="選手ページを検索" autocomplete="off">` : ''}
          ${list.map((p) => `<button class="plrow${page && p.id === page.id ? ' on' : ''}" data-page="${esc(p.id)}"><b>${esc(p.name || '（名前なし）')}</b>
            <small>${SH.pageShares(S.db, p.id).length}件のまとめ ${pubBadgeState(p.fileId ? 'site' : 'siteWait')}</small></button>`).join('') || (allPages.length ? '<div class="empty sm">条件に合う選手ページがありません。</div>' : '')}
          ${isAdmin() ? '<button class="btn sec sm" id="spCfg" style="width:100%">⚙ 選手への共有の設定</button>' : ''}
        </aside>
        <div class="sp-main">${onSite ? SITE.html() : page ? pageHtml(page) : emptyHtml()}</div>
      </div>`;
    keys.mark();
    if (top) $('.sp-main', el).scrollTop = top;
    if (side && $('.site-tblw', el)) $('.site-tblw', el).scrollLeft = side;
    if (keepId) { const n = $('#' + keepId, el); if (n) { n.focus(); try { n.setSelectionRange(keepPos[0], keepPos[1]); } catch (_) {} } }
    if (onSite && SITE.wantsViews() && (!Z.views || Date.now() - (Z.views.tried || Z.views.at) > 120000)) loadViews(false);
    if (page && SH.cleanRoster(page.roster).length && trackCfg() && (!Z.views || Date.now() - (Z.views.tried || Z.views.at) > 120000)) loadViews(false);
  }
  function emptyHtml() {
    return `<div class="empty big"><h3>選手にクリップを送る</h3>
      <p>いつも同じリンクで全員に見せるなら、左の「選手サイト」を使います。<br>今回だけ送るなら、クリップ・プレイリスト・試合まるごとを「まとめ」にして、選手ページに入れます。選手は LINE で届いたリンクを開くだけで、サインインなしで見られます。</p>
      <button class="btn" id="spNew2">＋ 選手ページを作る</button></div>`;
  }
  function pageHtml(page) {
    const st = pubState(page);
    const shares = SH.pageShares(S.db, page.id);
    const findSh = KFRGameSearch.finder(Z.shareQ || '');
    const shownShares = shares.filter((sh) => !findSh || findSh([sh.title, sh.message, ...SH.resolveItems(sh, S.db, { clipTitle }).map((x) => x.title)]));
    const body = () => {
      if (Z.tab === 'names') return UI.names('pa', page.roster);
      if (Z.tab === 'views') return pageViewsHtml(page, shares);
      return `<div class="sp-bar"><button class="btn sec sm" data-pa="new">＋ まとめを追加</button>
        <div class="hspacer"></div>${shares.length > 1 || Z.shareQ ? `<input type="search" class="inp sm sp-shq" id="spShareQ" value="${esc(Z.shareQ)}" placeholder="まとめの題名・ひとこと・中身で検索" aria-label="まとめを検索" autocomplete="off">` : ''}</div>
        ${!shares.length ? '<div class="empty sm">まだまとめがありません。上の「＋ まとめを追加」から、選手に送るクリップやプレイリストを束ねて作れます。</div>'
          : shownShares.length ? shownShares.map((sh) => shareCard(page, sh)).join('')
          : '<div class="empty sm">条件に合うまとめがありません。検索の言葉を変えてください。<br><button class="btn sm sec" data-pa="clearq" style="margin-top:8px">検索を消す</button></div>'}`;
    };
    return `${UI.head({ act: 'pa', name: page.name || '（名前なし）', status: st.t, warn: st.k, main: 'publish', label: page.fileId ? '選手に反映する' : '公開する', strong: !page.fileId || st.changed })}
      ${UI.keyNote()}
      ${UI.link({ act: 'pa', url: linkOf(page), note: '選手ページのリンク' })}
      ${UI.tabs('pa', Z.tab)}
      ${body()}`;
  }
  function pageViewsHtml(page, shares) {
    if (!trackCfg()) return `<div class="sp-note">${isAdmin() ? '先に「⚙ 選手への共有の設定」で、視聴の記録のフォームとスプレッドシートを入れてください。' : '管理者が「⚙ 選手への共有の設定」で、視聴の記録を設定する必要があります。'}</div>`;
    if (!SH.cleanRoster(page.roster).length) return '<div class="empty sm">選手の名前の一覧を入れると、だれが見たかが分かります。<br><button class="btn sm sec" data-pa="roster" style="margin-top:8px">名前の一覧を入れる</button></div>';
    if (!shares.length) return '<div class="empty sm">まだまとめがありません。「中身」タブでまとめを作って公開すると、ここに視聴状況が出ます。<br><button class="btn sm sec" data-pa-tab="items" style="margin-top:8px">中身タブへ</button></div>';
    const at = Z.views && Z.views.at ? new Date(Z.views.at) : null;
    const atText = at ? `${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}` : '';
    return `<div class="sp-bar sp-vbar"><button class="btn sec sm" data-pa="reload"${Z.viewsLoading ? ' disabled' : ''}>${Z.viewsLoading ? '読み込み中…' : '読み直す'}</button>${atText ? `<span class="muted small">取得 ${esc(atText)}</span>` : ''}</div>
      <div class="sp-card">${shares.map((sh) => `<div class="sp-it"><span class="t">${esc(sh.title || '（題名なし）')}</span>${viewsButton(page, sh, SH.resolveItems(sh, S.db, { clipTitle }))}</div>`).join('')}</div>`;
  }
  function shareCard(page, sh) {
    const items = SH.resolveItems(sh, S.db, { clipTitle });
    const bad = items.filter((x) => x.problem && x.problem !== 'preparing');
    const prep = items.filter((x) => x.problem === 'preparing').length;
    const total = SH.totalSec(items);
    const d = new Date(sh.sentAt || sh.createdAt || 0);
    return `<div class="sp-card">
      <div class="sp-card-h"><b>${esc(sh.title || '（題名なし）')}</b>
        ${sh.lite && sh.items.some((x) => x.k === 'game') ? '<span class="bdg sub">試合は軽い版</span>' : ''}
        <div class="hspacer"></div><span class="small muted">${d.getMonth() + 1}/${d.getDate()} ・ ${items.length - bad.length}本 ・ ${SH.fmtLen(total)}</span></div>
      ${sh.message ? `<div class="sp-card-m">${esc(sh.message)}</div>` : ''}
      <div class="sp-card-i">${items.map((x, i) => `<span class="${x.problem ? 'bdg err' : 'bdg sub'}" title="${x.problem ? esc(PROBLEM[x.problem] || '') : ''}">${i + 1}. ${esc(x.title)}${x.kind === 'game' ? '（試合）' : ''}${x.problem ? ` ・ ${esc(PROBLEM[x.problem] || '')}` : ''}</span>`).join('')}</div>
      ${prep ? `<div class="small sp-warn">${prep}本を切り出し中です（できたら自動で選手ページに出ます）</div>` : ''}
      ${bad.length ? `<div class="small sp-warn">送れないものが ${bad.length}本 あります（選手の画面には出ません）</div>` : ''}
      <div class="sp-card-f">
        <button class="btn sm sec" data-sa="send" data-id="${esc(sh.id)}">LINEで送る</button>
        ${viewsButton(page, sh, items)}
        <button class="btn sec sm" data-sa="edit" data-id="${esc(sh.id)}">編集</button>
        <button class="btn danger sm" data-sa="del" data-id="${esc(sh.id)}">取り消す</button>
      </div></div>`;
  }

  // ------------------------------------------------------------ 視聴状況（誰が見たか・何回開いたか）
  const clipKeysOf = (items) => items.filter((x) => !x.problem).map((x) => x.key);
  function statsOf(page, sh, items) {
    if (!Z.views || !Z.views.recs) return null;
    return SH.viewStats(Z.views.recs, { pageId: page.id, bundleId: sh.id, clipKeys: clipKeysOf(items), roster: page.roster });
  }
  function viewsButton(page, sh, items) {
    if (!SH.cleanRoster(page.roster).length) return '<button class="btn sec sm" data-sa="views" data-id="' + esc(sh.id) + '" title="誰が見たかを出すには、名前の一覧を入れます">👁 視聴状況</button>';
    const st = statsOf(page, sh, items);
    const label = st ? `👁 視聴済み ${st.done}/${st.total}` : '👁 視聴状況';
    return `<button class="btn sec sm${st && st.done < st.total ? ' sp-vw-warn' : ''}" data-sa="views" data-id="${esc(sh.id)}">${label}</button>`;
  }
  /** 記録を読む（2分以内に読んだものは使い回す。force で読み直す） */
  async function loadViews(force) {
    const t = trackCfg();
    if (!t || !cfg().apiKey) return false;
    if (!force && Z.views && Date.now() - (Z.views.tried || Z.views.at) < 120000) return true;
    if (Z.viewsLoading) return false;
    Z.viewsLoading = true; render();
    try {
      const csv = await api.shareViews({ apiKey: cfg().apiKey, viewerUrl: cfg().viewerUrl, sheetId: t.sheet });
      Z.views = { at: Date.now(), recs: SH.viewRecords(csv) };
      return true;
    } catch (e) {
      // 「取得 HH:MM」は読めた時刻のまま。試した時刻は別に持つ
      Z.views = { at: (Z.views && Z.views.at) || 0, tried: Date.now(), recs: Z.views && Z.views.recs, err: e.message || String(e) };
      return false;
    } finally { Z.viewsLoading = false; render(); }
  }
  /** ほかの選手サイト・選手ページに登録済みの名簿（取り込みボタン用） */
  function rosterSources(excludeId) {
    const out = [];
    if (excludeId !== KFRSite.PAGE) {
      const sNames = SH.cleanRoster(KFRSite.siteOf(S.db).roster);
      if (sNames.length) out.push({ label: '選手サイトの名簿', names: sNames });
    }
    for (const p of pages()) {
      if (p.id === excludeId) continue;
      const pNames = SH.cleanRoster(p.roster);
      if (pNames.length) out.push({ label: `「${p.name || '（名前なし）'}」の名簿`, names: pNames });
    }
    return out;
  }
  const ago = (ms) => {
    if (!ms) return '';
    const d = new Date(ms); const p = (n) => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  async function viewsBox(page, sh) {
    if (!SH.cleanRoster(page.roster).length) {
      const ok = await confirmBox('名前の一覧を入れますか？', '誰が見たかを出すには、この選手ページを見る人の名前の一覧が要ります。選手は初めて開いたときに、この一覧から自分の名前を選びます。', '名前の一覧を入れる', '');
      if (ok) await editRoster(page);
      return;
    }
    if (!trackCfg()) { toast(isAdmin() ? '先に「⚙ 選手への共有の設定」で、視聴の記録のフォームとスプレッドシートを入れてください' : '管理者が「⚙ 選手への共有の設定」で視聴の記録を設定する必要があります', 'err', 8000); return; }
    await loadViews(true);
    const items = SH.resolveItems(get('shares', sh.id) || sh, S.db, { clipTitle });
    const st = statsOf(get('sharePages', page.id), sh, items);
    const err = Z.views && Z.views.err;
    const row = (x) => `<tr class="${x.done ? 'ok' : x.opens ? 'mid' : 'no'}"><td>${x.done ? '✓' : x.opens ? '△' : '✗'}</td><td><b>${esc(x.name)}</b></td>
      <td>${x.seen}/${x.total}本</td><td>${x.opens}回</td><td class="muted">${esc(ago(x.last))}</td></tr>`;
    const group = (title, list, cls) => list.length ? `<div class="sp-vw-g ${cls}"><div class="sp-vw-gh">${title}（${list.length}人）</div><table class="sp-vw">${list.map(row).join('')}</table></div>` : '';
    const rows = st ? st.rows : [];
    const unseenNames = rows.filter((x) => !x.done).map((x) => x.name);
    const midCount = rows.filter((x) => x.opens && !x.done).length;
    const okPct = st && st.total ? Math.round((st.done / st.total) * 100) : 0;
    const midPct = st && st.total ? Math.min(100 - okPct, Math.round((midCount / st.total) * 100)) : 0;
    await modal(`視聴状況: ${sh.title || '（題名なし）'}`, `
      ${err ? `<div class="sp-note">${esc(err)}</div>` : ''}
      ${st ? `<div class="sp-vw-sum"><div class="sp-vw-sumh"><span><b>${st.done}</b> / ${st.total}人 が全部見ました（${okPct}%） ・ 開いた人 ${st.opened}人</span>${unseenNames.length ? `<button type="button" class="btn sec sm" data-vwcopy>まだ見ていない人の名前をコピー（${unseenNames.length}人）</button>` : ''}</div>
        <div class="sp-vw-bar" aria-hidden="true"><i class="ok" style="width:${okPct}%"></i><i class="mid" style="width:${midPct}%"></i></div></div>` : ''}
      ${group('✗ まだ開いていない', rows.filter((x) => !x.opens), 'no')}
      ${group('△ 開いたが途中', rows.filter((x) => x.opens && !x.done), 'mid')}
      ${group('✓ 全部見た', rows.filter((x) => x.done), 'ok')}
      ${st && st.extra.length ? group('一覧にない名前で見た人', st.extra, 'mid') : ''}
      <p class="muted small">「全部見た」＝このまとめのクリップを全部、最後近くまで再生した人。回数＝このまとめを開いた回数。記録は選手が名前を選んだ端末から届きます（届くまで1分ほどかかることがあります）。選手が名前を選び間違えると、ほかの人の記録になります。</p>`,
    [['roster', '名前の一覧を直す', 'sec'], ['ok', '閉じる', '']], { width: 620, onOpen: (ov) => {
      const btn = ov.querySelector('[data-vwcopy]');
      if (btn) btn.addEventListener('click', () => copy(unseenNames.join('\n')));
    } }).then(async (r) => { if (r.act === 'roster') await editRoster(get('sharePages', page.id)); });
  }
  async function editRoster(page) {
    const sources = rosterSources(page.id);
    const r = await modal(`名前の一覧: ${page.name || ''}`, `
      <p class="muted small" style="margin-top:0">この選手ページを見る人の名前を、1行に1人ずつ入れてください。選手は初めて開いたときに、この一覧から自分の名前を選びます（その端末が覚えます）。<br>見たこと（開いた回数・見たクリップ）はコーチに伝わる、と選手の画面にも出ます。</p>
      ${sources.length ? `<div class="sp-rtools"><span class="small muted">ほかの名簿から取り込む：</span>${sources.map((s, i) => `<button type="button" class="btn sec sm" data-rsrc="${i}">${esc(s.label)}（${s.names.length}人）</button>`).join('')}</div>` : ''}
      <textarea class="inp" name="roster" rows="12" placeholder="山田太郎&#10;佐藤次郎">${esc(SH.cleanRoster(page.roster).join('\n'))}</textarea>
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
    const roster = SH.cleanRoster(r.vals.roster);
    put('sharePages', { id: page.id, roster });
    if (page.fileId) publish(page.id, { quiet: true });
    toast(roster.length ? `名前の一覧を保存しました（${roster.length}人）` : '名前の一覧を空にしました（視聴状況は記録しません）', 'ok');
    if (roster.length && !trackCfg()) toast(isAdmin() ? '視聴を記録するには「⚙ 選手への共有の設定」でフォームとスプレッドシートを入れてください' : '視聴を記録するには、管理者の設定（フォームとスプレッドシート）が必要です', '', 8000);
  }

  // ------------------------------------------------------------ 選手ページの操作
  async function newPage() {
    const name = await promptBox('新しい選手ページ', '名前（例: 全員・ガード・1年生。選手の画面の一番上に出ます）', '');
    if (!name) return;
    const [p] = put('sharePages', { name, gen: 0 });
    Z.page = p.id; render();
    return p;
  }
  async function pageMenu(anchor, page) {
    const v = await popMenu(anchor, [
      { label: '名前を変更', value: 'rename' },
      { label: `選手の名前の一覧（${SH.cleanRoster(page.roster).length}人）`, value: 'roster' },
      ...(page.fileId ? [{ label: '選手が開けるか確かめる', value: 'check' }, { sep: true }] : []),
      { label: 'URL を作り直す（前のリンクを使えなくする）', value: 'reissue' },
      { label: 'この選手ページを削除', value: 'delete' },
    ]);
    if (v === 'roster') return editRoster(page);
    if (v === 'check') { await verify(page.id); const a = Z.access[page.id]; if (a && a.state === 'ok') toast('選手が開けることを確かめました'); }
    if (v === 'rename') {
      const name = await promptBox('選手ページの名前', '名前', page.name || '');
      if (name) { put('sharePages', { id: page.id, name }); if (page.fileId) publish(page.id, { quiet: true }); }
    }
    if (v === 'reissue') {
      const ok = await confirmBox('URL を作り直しますか？', '前のリンクは使えなくなります（LINE で転送されたリンクも開けなくなります）。作り直したら、選手に新しいリンクを送ってください。', '作り直す', '');
      if (!ok) return;
      try { if (page.fileId) await api.shareUnpublish({ rel: SH.pageFileRel(page) }); } catch (e) { toast(e.message, 'err', 6000); return; }
      put('sharePages', { id: page.id, gen: (page.gen || 0) + 1, fileId: '', pubHash: '', publishedAt: 0 });
      await publish(page.id);
    }
    if (v === 'delete') {
      const ok = await confirmBox(`「${page.name}」を削除しますか？`, '選手のリンクは使えなくなります。中のまとめも消えます（クリップ・試合映像は消えません）。⌘Z では戻せません。');
      if (!ok) return;
      try { if (page.fileId) await api.shareUnpublish({ rel: SH.pageFileRel(page) }); } catch (e) { toast(e.message, 'err', 6000); return; }
      del('shares', SH.pageShares(S.db, page.id).map((s) => s.id));
      del('sharePages', [page.id]);
      Z.page = ''; render();
      toast(`「${page.name}」を削除しました（⌘Z では戻せません。クリップ・試合映像は残っています）`, '', 7000);
    }
  }
  async function sendBox(page, sh) {
    const link = linkOf(page, sh && sh.id);
    if (!link) { toast(cfg().apiKey ? 'まだ公開できていません。「公開する」を押してください' : 'リンクを作るには、管理者が「⚙ 選手への共有の設定」で鍵を入れる必要があります', 'err', 7000); return; }
    const text = SH.lineText({ share: sh, url: link });
    const r = await modal('選手に送る', `
      <p class="muted small">この文を LINE で送ってください。選手はリンクを開くとすぐ${sh ? 'このまとめ' : '一覧'}を見られます（サインインなし）。${pendingOf(page).preparing || waiting(page.id) ? '<br>まだ準備中のものは、そろったものから自動で選手ページに出ます。' : ''}</p>
      <textarea class="inp sp-text" readonly rows="5">${esc(text)}</textarea>
      <p class="muted small">リンクを知っている人は誰でも見られます（転送されたら転送先も）。困ったときは「…」→「URL を作り直す」。</p>`,
    [['cancel', '閉じる', 'sec'], ['copy', 'コピー', 'sec'], ['line', 'LINEで送る', '']], { width: 520 });
    if (r.act === 'copy') copy(text);
    if (r.act === 'line') api.openExternal(lineUrl(text));
  }

  // ------------------------------------------------------------ まとめを作る・直す
  function sourceRows(kind, q) {
    q = String(q || '').trim().toLowerCase();
    const hit = (s) => !q || String(s || '').toLowerCase().includes(q);
    if (kind === 'clip') {
      return [...S.db.clips].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .filter((c) => hit(clipTitle(c)) || hit(gameLabel(game(c.gameId))) || hit(c.note)).slice(0, 300)
        .map((c) => { const rl = clipReel(c); return { k: 'clip', id: c.id, t: clipTitle(c), s: rl ? reelLabel(rl) : `${gameLabel(game(c.gameId))} ・ ${fmtDur(c.end - c.start)}`, lock: pubBadge('clip', c, { compact: true }) }; });
    }
    if (kind === 'playlist') {
      return S.db.playlists.filter((p) => hit(p.name)).map((p) => ({ k: 'playlist', id: p.id, t: p.name || '（名前なし）', s: `${(p.items || []).filter((id) => get('clips', id)).length}本`, lock: pubBadge('playlist', p, { compact: true }) }));
    }
    return realGames().filter((g) => hit(g.title) || hit(g.opponent)).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
      .map((g) => ({ k: 'game', id: g.id, t: g.title || '試合', s: `${g.date || ''} ・ ${fmtTime(g.duration || 0)}${gameRel(g) ? '' : ' ・ 映像がまだない'}` }));
  }
  /** 切り出し・軽い版を作れるか。ウェブ版の古いブラウザでは作れない（そのときは元の試合映像の範囲で送る） */
  const canCut = async () => !window.KFR_WEB || api.canConvert();
  async function editShare(page, sh, again = false) { // again: 新しいまとめを、入れ直してもらうとき
    const isNew = !sh || again;
    let items = sh ? sh.items.map((x) => ({ ...x })) : [];
    let kind = 'clip';
    const web = !!window.KFR_WEB;
    const cut = await canCut();
    const hasGame = () => items.some((it) => it.k === 'game');
    const hadGame = !!sh && hasGame() && sh.lite != null; // ウェブ版: 前に選んでいなければ、どちらも選んでいない形で出す（本多の指定）
    const itemCaption = (it) => { const c = it.k === 'clip' && get('clips', it.id); return c ? String(c.note || '').replace(/\s+/g, ' ').slice(0, 40) : ''; };
    const itemsHtml = () => {
      const res = SH.resolveItems({ id: 'x', items, lite: false }, S.db, { clipTitle });
      return items.length ? res.map((x, i) => `<div class="sp-it${x.problem ? ' bad' : ''}"><span class="n">${i + 1}</span><span class="t">${esc(x.title)}${x.kind === 'game' ? ' <small class="muted">（試合まるごと）</small>' : ''}${x.problem ? ` <small class="sp-warn">${esc(PROBLEM[x.problem])}</small>` : ''}</span>
        <small class="muted">${x.e != null ? fmtDur(x.e - x.s) : ''}</small>
        <button class="x" data-up="${i}" title="上へ">↑</button><button class="x" data-dn="${i}" title="下へ">↓</button><button class="x" data-rm="${i}" title="外す">×</button>
        ${x.problem === 'gone' ? '' : `<input class="inp sp-it-note" data-note="${i}" maxlength="200" value="${esc(items[i].note || '')}" placeholder="${esc(itemCaption(items[i]) ? `コーチの一言（空ならキャプション: ${itemCaption(items[i])}）` : 'コーチの一言（このまとめだけ）')}">`}</div>`).join('')
        + `<div class="small muted sp-total">合計 ${SH.fmtLen(SH.totalSec(res))}</div>`
        : '<div class="empty sm">右から、送るクリップ・プレイリスト・試合を「＋」で足してください（足した順に再生されます）。</div>';
    };
    const r = await modal(isNew ? `まとめを作って「${page.name}」に送る` : 'まとめを直す', `
      <div class="sp-ed">
        <div class="sp-ed-l">
          <label class="fld"><span>題名（選手の画面とLINEの文に出ます）</span><input type="text" name="title" maxlength="60" value="${esc((sh && sh.title) || '')}" placeholder="例: 昨日のDF 5本"></label>
          <label class="fld"><span>ひとこと</span><textarea name="message" rows="2" maxlength="400" placeholder="例: 2本目の寄りの速さを見ておいて">${esc((sh && sh.message) || '')}</textarea></label>
          <div class="sp-opts">
            ${!cut ? '<div class="small muted">クリップは、試合映像の中の範囲として送ります（このブラウザでは、送る分だけの切り出し・軽い版を作れません）。</div>'
    : `<div class="small muted">クリップは、送る分だけを切り出して送ります（数MBなので、すぐ届きます。元の試合映像は渡しません）。${web ? '切り出しが終わるまで、この画面を開いたままにしてください。' : ''}</div>
            ${web ? `<div id="spLite" class="note-ro" hidden><b>試合まるごとは、どちらで送りますか？</b>
              <label class="ck"><input type="radio" name="liteWeb" value="orig"${hadGame && !sh.lite ? ' checked' : ''}> 元の映像のまま送る（すぐ見られる。スマホの通信量は多い）</label>
              <label class="ck"><input type="radio" name="liteWeb" value="lite"${hadGame && sh.lite ? ' checked' : ''}> 軽い版（720p）を作って送る（通信量が少ない。作り終わるまで、この画面を開いたままにします。長い試合は時間がかかります。できるまでは元の映像で送ります）</label></div>`
    : `<label><input type="checkbox" name="lite"${(sh ? sh.lite : true) ? ' checked' : ''}> 試合まるごとは軽い版にする（720p。スマホの通信量が少ない。できるまでは元の映像で送り、できたら自動で差し替えます）</label>`}`}
          </div>
          <div class="ph" style="margin-top:8px">送るもの（この順に再生）</div>
          <div id="spItems" class="sp-items">${itemsHtml()}</div>
        </div>
        <div class="sp-ed-r">
          <div class="seg" id="spKind"><button data-k="clip" class="on" aria-pressed="true">クリップ</button><button data-k="playlist" aria-pressed="false">プレイリスト</button><button data-k="game" aria-pressed="false">試合まるごと</button></div>
          <input class="inp" id="spQ" placeholder="さがす（題名・試合・キャプション）" style="width:100%;margin:8px 0">
          <div id="spSrc" class="sp-src"></div>
        </div>
      </div>
      <p class="muted small">クリップごとの「コーチの一言」は、選手の画面で動画のすぐ下に出ます（このまとめだけ。空ならクリップのキャプションが出ます）。</p>`,
    [['cancel', 'キャンセル', 'sec'], ['ok', isNew ? '選手ページに入れて送る' : '保存して選手に反映する', '']], {
      width: 980,
      onOpen: (ov) => {
        const src = $('#spSrc', ov), list = $('#spItems', ov), qEl = $('#spQ', ov);
        const drawSrc = () => {
          const rows = sourceRows(kind, qEl.value);
          src.innerHTML = rows.length ? rows.map((x) => `<div class="sp-srow"><div class="t">${esc(x.t)} ${x.lock || ''}<small class="muted">${esc(x.s)}</small></div><button class="btn sm sec" data-add="${esc(x.id)}" data-k="${x.k}">＋</button></div>`).join('')
            : '<div class="empty sm">条件に合う項目が見つかりません。検索の言葉を変えてください。</div>';
        };
        const drawLite = () => { const b = $('#spLite', ov); if (b) b.hidden = !hasGame(); };
        const drawItems = () => { list.innerHTML = itemsHtml(); drawLite(); };
        drawLite();
        $('#spKind', ov).addEventListener('click', (e) => {
          const b = e.target.closest('[data-k]'); if (!b) return;
          kind = b.dataset.k; $$('#spKind button', ov).forEach((x) => pressBtn(x, x === b)); drawSrc();
        });
        qEl.addEventListener('input', drawSrc);
        src.addEventListener('click', (e) => {
          const b = e.target.closest('[data-add]'); if (!b) return;
          if (b.dataset.k === 'playlist') {
            const p = get('playlists', b.dataset.add);
            const ids = (p && p.items || []).filter((id) => get('clips', id));
            items.push(...ids.map((id) => ({ k: 'clip', id })));
            toast(`「${p.name}」の ${ids.length}本 を足しました`);
          } else items.push({ k: b.dataset.k, id: b.dataset.add });
          drawItems();
        });
        list.addEventListener('input', (e) => { const f = e.target.closest('[data-note]'); if (f) items[+f.dataset.note].note = f.value; });
        list.addEventListener('click', (e) => {
          const b = e.target.closest('[data-up],[data-dn],[data-rm]'); if (!b) return;
          const i = +(b.dataset.up ?? b.dataset.dn ?? b.dataset.rm);
          if (b.dataset.rm != null) items.splice(i, 1);
          else { const j = b.dataset.up != null ? i - 1 : i + 1; if (j < 0 || j >= items.length) return; [items[i], items[j]] = [items[j], items[i]]; }
          drawItems();
        });
        drawSrc();
      },
    });
    if (r.act !== 'ok') return;
    const title = String(r.vals.title || '').trim();
    if (!items.length) { toast('送るものがありません', 'err'); return editShare(page, { ...(sh || {}), title, message: r.vals.message, items }, isNew); }
    if (web && cut && hasGame() && !r.vals.liteWeb) { toast('試合まるごとを「元の映像」で送るか「軽い版」で送るかを選んでください', 'err', 6000); return editShare(page, { ...(sh || {}), title, message: r.vals.message, items, lite: undefined }, isNew); }
    const lite = cut && (web ? hasGame() && r.vals.liteWeb === 'lite' : !!r.vals.lite);
    const priv = items.filter((it) => it.k === 'clip' && isPrivate(get('clips', it.id))).length;
    if (priv && !(await confirmBox('「自分だけ」のクリップが入っています', `${priv}本は「自分だけ」のクリップです。選手ページに入れると、リンクを開いた選手に見えます。送りますか？`, '送る', ''))) return;
    // クリップはいつも切り出して送る。前に切り出したファイルは、範囲を変えていなければそのまま使う
    const keepRel = (it) => {
      if (!cut) return undefined;
      const c = get('clips', it.id); if (!c || isReelClip(c)) return undefined;
      const want = SH.cutRel(c);
      return (sh && sh.items.find((x) => x.k === 'clip' && x.id === it.id && x.rel === want)) ? want : undefined;
    };
    const rec = {
      id: sh ? sh.id : undefined, pageId: page.id, title: title || '（題名なし）', message: String(r.vals.message || '').trim(),
      lite, cut,
      items: items.map((it) => {
        const rel = it.k === 'clip' ? keepRel(it) : undefined; const note = String(it.note || '').trim();
        return { k: it.k, id: it.id, ...(rel ? { rel } : {}), ...(note ? { note } : {}) };
      }),
      sentAt: (sh && sh.sentAt) || Date.now(), updatedAt: Date.now(),
    };
    const [saved] = put('shares', rec);
    if (S.tab !== 'share') setTab('share'); else render(); // ほかのモード（集計表）から送ったときは、準備の進み具合が見えるようにここを開く
    if (!cfg().apiKey) { toast('まとめを保存しました。管理者が鍵を設定したら、リンクを作れます', '', 7000); return; }
    const ok = await publish(page.id); // 今そろっているものだけで先に公開する（切り出し・軽い版は後から足す）
    prepareMedia(saved);
    if (ok && isNew) sendBox(get('sharePages', page.id), saved);
  }

  // ------------------------------------------------------------ 管理者: 共有の設定
  async function configBox(draft) {
    const c = cfg();
    const init = {
      apiKey: draft ? draft.apiKey : (c.apiKey || ''),
      viewerUrl: draft ? draft.viewerUrl : (c.viewerUrl || SH.DEFAULT_VIEWER),
      trackForm: draft ? draft.trackForm : (c.track && c.track.prefill || ''),
      trackSheet: draft ? draft.trackSheet : (c.track && c.track.sheet ? 'https://docs.google.com/spreadsheets/d/' + c.track.sheet + '/edit' : ''),
    };
    const r = await modal('選手への共有の設定（管理者）', `
      <label class="fld"><span>Google の鍵（API キー）</span><input type="text" name="apiKey" value="${esc(init.apiKey || '')}" placeholder="AIza…" autocomplete="off" spellcheck="false"></label>
      <label class="fld"><span>選手ページの場所（ふつうは変えません）</span><input type="text" name="viewerUrl" value="${esc(init.viewerUrl || '')}" spellcheck="false"></label>
      <label class="fld"><span>視聴の記録: フォームの「事前入力したリンク」</span><input type="text" name="trackForm" value="${esc(init.trackForm || '')}" placeholder="https://docs.google.com/forms/d/e/…/viewform?usp=pp_url&entry.…" spellcheck="false"></label>
      <label class="fld"><span>視聴の記録: 回答のスプレッドシートの URL</span><input type="text" name="trackSheet" value="${esc(init.trackSheet || '')}" placeholder="https://docs.google.com/spreadsheets/d/…" spellcheck="false"></label>
      <div class="sp-steps small">
        <b>はじめに一度だけ（管理者）</b>
        <ol>
          <li>Google Cloud のプロジェクト「KEIO FILM ROOM」で「Google Drive API」用の API キーを作る。キーの制限: 使える API を Google Drive API だけに、ウェブサイトを選手ページの場所（github.io）だけにする。</li>
          <li>Mac 版から送るとき: Google ドライブで、チームのフォルダの「選手ページ」「共有用」「試合映像」「クリップ素材」を「リンクを知っている全員（閲覧者）」にする（ウェブ版から送るときは、使うファイルだけを自動で公開します）。</li>
          <li>ウェブ版を公開し直す（選手ページ p.html を一緒に公開します）。</li>
        </ol>
        <b>誰が見たか（視聴状況）を使うとき（管理者・一度だけ）</b>
        <ol>
          <li>Google フォームを新しく作り、「記述式」の質問を6つ、名前を <code>name</code> <code>page</code> <code>bundle</code> <code>ev</code> <code>clip</code> <code>dev</code> にする。設定で「メールアドレスを収集しない」「回答を組織内のユーザーに制限しない」にする。</li>
          <li>「回答」→「スプレッドシートにリンク」で回答のスプレッドシートを作り、そのスプレッドシートを「リンクを知っている全員（閲覧者）」にする。URL を上の欄に入れる。</li>
          <li>フォームの「︙」→「事前入力したリンクを取得」で、各質問に自分の名前（name の欄に name、page の欄に page…）を入れて「リンクを取得」。そのリンクを上の欄に入れる。</li>
          <li>選手ページごとに「…」→「視聴状況の名前の一覧」で、見る人の名前を入れる。</li>
        </ol>
        <p class="muted">鍵はチームの記録にだけ保存し、公開するページには入れません（選手に送るリンクの # の後ろで渡します）。</p>
      </div>`,
    [['cancel', 'キャンセル', 'sec'], ['ok', '保存', '']], { width: 620 });
    if (r.act !== 'ok') return;
    const pre = String(r.vals.trackForm || '').trim(); const sheetIn = String(r.vals.trackSheet || '').trim();
    let track = null;
    if (pre || sheetIn) {
      const fp = SH.parseFormPrefill(pre); const sheet = SH.sheetIdOf(sheetIn);
      if (!fp) { toast('フォームの「事前入力したリンク」が読めません。6つの質問すべてに、その質問の名前（name・page・bundle・ev・clip・dev）を入れて作ったリンクを貼ってください', 'err', 12000); return configBox(r.vals); }
      if (!sheet) { toast('スプレッドシートの URL が読めません', 'err', 8000); return configBox(r.vals); }
      track = { ...fp, sheet, prefill: pre };
    }
    put('shareConfig', { id: 'main', apiKey: String(r.vals.apiKey || '').trim(), viewerUrl: String(r.vals.viewerUrl || '').trim() || SH.DEFAULT_VIEWER, track });
    Z.views = null;
    toast('保存しました', 'ok'); render();
    if (track) pages().filter((p) => p.fileId && SH.cleanRoster(p.roster).length).forEach((p) => publish(p.id, { quiet: true }));
  }

  // ------------------------------------------------------------ 操作の受け取り
  el.addEventListener('change', (e) => { SITE.change && SITE.change(e.target); });
  el.addEventListener('input', (e) => {
    const t = e.target;
    if (e.isComposing) return;
    if (SITE.input && SITE.input(t)) return;
    if (t.id === 'spPageQ') { Z.pageQ = t.value; render(); }
    if (t.id === 'spShareQ') { Z.shareQ = t.value; render(); }
  });
  el.addEventListener('compositionend', (e) => {
    const t = e.target;
    if (SITE.input && SITE.input(t)) return;
    if (t.id === 'spPageQ') { Z.pageQ = t.value; render(); }
    if (t.id === 'spShareQ') { Z.shareQ = t.value; render(); }
  });
  el.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.closest('[data-spcfg]')) return configBox();
    const showLink = t.closest('[data-site="showlink"], [data-pa="showlink"]');
    if (showLink) { const act = 'site' in showLink.dataset ? 'site' : 'pa'; Z.showLink[act] = !Z.showLink[act]; return render(); }
    if (SITE.click(t)) return;
    if (t.closest('#spNew, #spNew2')) return newPage();
    if (t.closest('#spCfg')) return configBox();
    const pr = t.closest('[data-page]'); if (pr) { Z.page = pr.dataset.page; keys.select(Z.page, false); return render(); }
    if (Z.page === KFRSite.PAGE) return;
    const page = curPage(); if (!page) return;
    const tab = t.closest('[data-pa-tab]'); if (tab) { Z.tab = tab.dataset.paTab; return render(); }
    const pa = t.closest('[data-pa]');
    if (pa) {
      const a = pa.dataset.pa;
      if (a === 'publish') {
        if (!cfg().apiKey) return toast('管理者が「⚙ 選手への共有の設定」で鍵を入れる必要があります', 'err', 6000);
        SH.pageShares(S.db, page.id).forEach((sh) => prepareMedia(sh)); // 途中で止まった切り出し・軽い版も続ける
        return publish(page.id);
      }
      if (a === 'menu') return pageMenu(pa, page);
      if (a === 'copy') return copy(linkOf(page));
      if (a === 'openurl') return api.openExternal(linkOf(page));
      if (a === 'roster') return editRoster(page);
      if (a === 'reload') return loadViews(true);
      if (a === 'line') return api.openExternal(lineUrl(`${page.name ? page.name + 'の' : ''}選手ページ\n${linkOf(page)}`));
      if (a === 'new') return editShare(page, null);
      if (a === 'clearq') { Z.shareQ = ''; return render(); }
    }
    const sa = t.closest('[data-sa]');
    if (sa) {
      const sh = get('shares', sa.dataset.id); if (!sh) return;
      if (sa.dataset.sa === 'send') { if (page.fileId && pubState(page).k) await publish(page.id, { quiet: true }); return sendBox(get('sharePages', page.id), sh); }
      if (sa.dataset.sa === 'edit') return editShare(page, sh);
      if (sa.dataset.sa === 'views') return viewsBox(page, sh);
      if (sa.dataset.sa === 'del') {
        if (!(await confirmBox(`「${sh.title}」を取り消しますか？`, '選手ページから消えます（クリップ・試合映像は消えません）。⌘Z では戻せません。'))) return;
        del('shares', [sh.id]); render();
        if (page.fileId) publish(page.id, { quiet: true });
        toast(`「${sh.title}」を取り消しました（⌘Z では戻せません。クリップ・試合映像は残っています）`, '', 7000);
      }
    }
  });
  onChange((w) => { if (['sharePages', 'shares', 'shareConfig', 'playerSite', 'siteItems', 'clips', 'games', 'playlists', 'role'].includes(w)) render(); });

  /**
   * 試合映像のファイルが変わったとき（トリミングした部分の削除）: その試合の映像を使っている公開中の選手ページを公開し直す。
   * 選手ページは映像を番号で覚えているので、前のファイルをゴミ箱に移す前に行う。全部できたら true（届き待ちが残れば false）
   */
  async function republishGame(gid, oldRel) {
    const g = game(gid); if (!g) return true;
    const uses = (page) => SH.payloadRels(payloadOf(page.id)).includes(gameRel(g));
    for (const page of pages().filter((p) => p.fileId && uses(p))) {
      if (!(await publish(page.id, { quiet: true })) || waiting(page.id)) { console.warn('republish', page.id, oldRel); return false; }
    }
    return true;
  }

  /** ほかのモードから: 選んだクリップを入れた「まとめ」を作る画面を開く（送る前に、題名・ひとこと・順番を直せる） */
  async function sendClips(anchor, ids, title) {
    if (!isCoach() || !ids.length) return;
    const list = pages();
    let page = list[0];
    if (!page) page = await newPage();
    else if (list.length > 1) {
      const v = await popMenu(anchor, [{ head: 'どの選手ページに入れますか？' }, ...list.map((p) => ({ label: p.name || '（名前なし）', value: p.id }))]);
      page = v && get('sharePages', v);
    }
    if (!page) return;
    Z.page = page.id;
    return editShare(page, { title: String(title || '').slice(0, 60), message: '', lite: true, items: ids.map((id) => ({ k: 'clip', id })) }, true);
  }

  // ------------------------------------------------------------ 選手サイト（src/siteadmin.js）
  const SITE = createSiteAdmin({ ui: UI, cfg, trackCfg, hashOf, copy, lineUrl, ago, when: (ms) => ago(ms), verify, accessState, loadViews, views: () => Z.views, viewsLoading: () => Z.viewsLoading, rosterSources, cutting: Z.cutting, canCut, render, changedSince: siteChanged,
    open: () => { Z.page = KFRSite.PAGE; render(); } });

  /**
   * 選手サイトに、まだ選手に出していない変更があるか（上のモードの印・各画面の「選手には未反映」・選手サイトの画面で共通）。
   * まだ公開していなければ false。中身を作り直すのは重いので、記録が変わる（S.dataRev）まで結果を覚える
   */
  let siteCache = { rev: -1, key: '', val: false };
  function siteChanged() {
    const s = KFRSite.siteOf(S.db);
    if (!s.fileId) return false;
    const key = `${s.fileId}|${s.pubHash || ''}`;
    if (siteCache.rev === S.dataRev && siteCache.key === key) return siteCache.val;
    const val = hashOf(KFRSite.build(S.db, { clipTitle, track: trackCfg() }).payload) !== s.pubHash;
    siteCache = { rev: S.dataRev, key, val };
    return val;
  }
  /** ほかの画面の「選手に反映する…」から: 「選手に送る」の選手サイトを開く */
  function openSite() { Z.page = KFRSite.PAGE; setTab('share'); }

  return { show: render, hide() {}, onKey: keys.onKey, find: keys.find, republishGame, sendClips, site: SITE, siteChanged, openSite };
})();

/* kfr-build:2.37.0-web-20261231-225931 */

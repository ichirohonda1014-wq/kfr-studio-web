'use strict';
/* 起動・タブ切り替え・キーボード振り分け */

function setTab(tab) {
  if (!S.views[tab]) return;
  const prev = S.tab;
  if (prev !== tab && S.views[prev] && S.views[prev].hide) S.views[prev].hide();
  S.tab = tab;
  $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  $$('main .tab').forEach((s) => s.classList.toggle('on', s.id === 'tab-' + tab));
  try { localStorage.setItem('kfr.tab', tab); } catch (_) {}
  S.views[tab].show && S.views[tab].show();
}

function renderAccount() {
  const roleName = { admin: '管理者', coach: 'コーチ', player: '選手' }[S.role] || '';
  $('#account').innerHTML = `<span class="who" title="${esc(S.me)}">${esc(S.myName || S.me)}<small>${roleName}</small></span>`;
}

/** チームのフォルダを開いたら呼ばれる（team.js） */
function boot(data) {
  S.db = { settings: S.localSettings };
  for (const c of TEAM_COLLS) S.db[c] = [];
  if (S.db.settings.loadError) toast(S.db.settings.loadError, 'err', 10000);
  if (S.free != null && S.free < 5e9) toast(`内蔵ディスクの空きが少なくなっています（${fmtSize(S.free)}）。試合映像の追加や書き出しの前に整理してください。`, 'err', 8000);
  initJobs();
  initUpdateUI();
  api.on('toast', (m) => toast(m));
  api.on('menu', (m) => {
    if (m.startsWith('tab:')) setTab(m.slice(4));
    if (m === 'team') changeTeamConfirm();
  });
  $('#tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab); });
  document.addEventListener('click', (e) => { const g = e.target.closest('[data-goto]'); if (g) setTab(g.dataset.goto); });
  // カード / リスト表示の切り替え（試合映像・クリップ・プレイリスト）
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-vtog] [data-v]'); if (!b) return;
    const key = b.closest('[data-vtog]').dataset.vtog;
    setViewMode(key, b.dataset.v);
    const v = S.views[{ library: 'library', clips: 'clips', playlist: 'playlists' }[key]];
    if (v && v.show) v.show();
  });
  $('#account').addEventListener('click', async (e) => {
    const v = await popMenu(e.currentTarget, [
      { head: S.me },
      { label: '設定を開く', value: 'settings' },
      ...(window.KFR_WEB ? [] : [{ label: 'チームのフォルダを Finder で開く', value: 'finder' }]),
      { label: 'Google ドライブで共有設定を開く', value: 'web' },
      { sep: true },
      { label: window.KFR_WEB ? 'サインアウト' : 'チームのフォルダを変更…', value: 'change' },
    ]);
    if (v === 'settings') setTab('settings');
    if (v === 'finder') api.openPath(S.team.dir);
    if (v === 'web') { const u = await api.teamWebUrl().catch(() => ''); if (u) api.openExternal(u); else toast('Google ドライブの中のフォルダではないか、まだ同期されていません', 'err'); }
    if (v === 'change') changeTeamConfirm();
  });

  document.addEventListener('keydown', (e) => {
    if ($('.ov') || e.isComposing) return;            // モーダル表示中・日本語変換中
    if (typing()) { if (e.key === 'Escape') document.activeElement.blur(); return; }
    // Space は、どこを選んでいても「再生・停止」だけに使う（選んだボタンをもう一度押さない。利用者の指定）。
    // Tab で選んだボタンは Return で押せる。マウスで押した後にフォーカスが残っているだけなら、Return もショートカット
    const ae = document.activeElement;
    const onCtl = ae && ae !== document.body && ae.matches && ae.matches('button, a[href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])');
    const kbd = onCtl && ae.matches(':focus-visible');
    if (e.key === ' ' && onCtl) { e.preventDefault(); ae.blur(); }
    else if (kbd && (e.key === 'Tab' || (e.key === 'Enter' && !e.metaKey && !e.altKey && !e.ctrlKey))) return;
    if (onCtl && !kbd && e.key === 'Enter') { e.preventDefault(); ae.blur(); }
    if (onCtl && !kbd && e.key === 'Tab') ae.blur();
    const v = S.views[S.tab];
    if (v && v.onKey) v.onKey(e);
  });
  onChange((w) => { if (w === 'role') renderAccount(); });

  startSync(data, () => {
    renderAccount();
    seedDefaultsIfEmpty();
    S.views.library.resumeUploads();
    S.views.library.refreshPresent();
    let start = 'library';
    try { start = localStorage.getItem('kfr.tab') || (S.db.games.length ? 'analyze' : 'library'); } catch (_) {}
    if (start === 'filmroom' || !S.views[start]) start = S.db.games.length ? 'analyze' : 'library';
    setTab(start);
  });
}

startTeam();

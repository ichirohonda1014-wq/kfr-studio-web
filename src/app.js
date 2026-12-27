'use strict';
/* 起動・タブ切り替え・キーボード振り分け */

function setTab(tab) {
  if (!S.views[tab]) return;
  if (['analyze', 'live'].includes(tab) && window.KFR_PHONE) tab = 'library'; // スマホでは分析・ライブコーディングを使わない（webapp/phone.js）
  if (tab === 'playbook' && (window.KFR_PHONE || S.role === 'player')) tab = 'library'; // プレーブックを書くのは、コーチ・管理者の Mac と iPad だけ
  const prev = S.tab;
  if (prev !== tab && S.views[prev] && S.views[prev].hide) S.views[prev].hide();
  S.tab = tab;
  // 選手は「分析」のボタンがないので、試合を開いて分析の画面にいるときは「試合映像」を選んだ形にする
  // コーチ・管理者のライブコーディングは分析モードの中の画面なので、「分析」を選んだ形にする
  const shown = tab === 'analyze' && S.role === 'player' ? 'library' : tab === 'live' && S.role !== 'player' ? 'analyze' : tab;
  $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === shown));
  $$('main .tab').forEach((s) => s.classList.toggle('on', s.id === 'tab-' + tab));
  try { localStorage.setItem('kfr.tab', tab); } catch (_) {}
  S.views[tab].show && S.views[tab].show();
}

const ROLE_NAME = { admin: '管理者', coach: 'コーチ', player: '選手' };

/**
 * 権限ごとの「モード」の並び（利用者の指定）
 * - 選手: 試合映像・プレイリストを主に。クリップは「ついで」に見たい人向けに、右の端に小さく。分析のボタンは出さない
 *   （試合を開くと映像は見られる。そのときは「試合映像」を選んだ形で表示）
 * - コーチ・管理者: これまでどおり（試合映像・分析・クリップ・プレイリスト）＋「プレーブック」（src/playbook.js。スマホでは出さない）＋「選手に送る」（サインインなしの選手ページ。src/sharepages.js）
 */
// ライブコーディング（live）: 選手は上のモードから、コーチ・管理者は分析の画面から。スマホでは出さない
const MODE_ORDER = { player: ['library', 'playlists', 'live', 'clips'], staff: ['library', 'analyze', 'clips', 'playlists', 'playbook', 'share'] };
function applyRoleModes() {
  const nav = $('#tabs'); if (!nav) return;
  const player = S.role === 'player';
  const order = player ? MODE_ORDER.player : MODE_ORDER.staff;
  const btns = Object.fromEntries($$('#tabs button[data-tab]').map((b) => [b.dataset.tab, b]));
  for (const [k, b] of Object.entries(btns)) { b.hidden = !order.includes(k) || (['analyze', 'live', 'playbook'].includes(k) && !!window.KFR_PHONE); b.classList.toggle('minor', player && k === 'clips'); }
  for (const k of order) if (btns[k]) nav.appendChild(btns[k]);
  if (btns.clips) btns.clips.title = player ? '作ったクリップを1本ずつ見たいときに' : '';
  setTab(player && S.tab === 'share' ? 'library' : S.tab || 'library'); // 「選手に送る」はコーチ・管理者だけ
}
function renderAccount() {
  $('#account').innerHTML = `<span class="who">${esc(S.myName || S.me)}<small>${ROLE_NAME[S.role] || ''}</small><i class="caret">▾</i></span>`;
  renderAcctMenu();
}
/** 右上の名前のメニューの中身（プロフィール・設定の各項目・フォルダの操作） */
function renderAcctMenu() {
  const m = $('#acctMenu'); if (!m || !S.views.settings) return;
  const items = S.views.settings.menu().filter(([k]) => k !== 'admin' || isAdmin());
  m.innerHTML = `
    <div class="am-head"><b>${esc(S.myName || S.me)}</b><small>${esc(S.me)} ・ ${ROLE_NAME[S.role] || ''}</small></div>
    <button data-am="profile">プロフィールを編集</button>
    <div class="am-sep"></div>
    <div class="am-lbl">設定</div>
    ${items.map(([k, n, d]) => `<button data-am="st:${k}"><span>${esc(n)}</span><small>${esc(d)}</small></button>`).join('')}
    <div class="am-sep"></div>
    ${window.KFR_WEB ? '' : '<button data-am="finder">チームのフォルダを Finder で開く</button>'}
    <button data-am="web">Google ドライブで共有設定を開く</button>
    <button data-am="change">チームのフォルダを変更…</button>
    ${window.KFR_WEB ? KFR_INSTALL.button() : ''}
    ${window.KFR_WEB ? '<button data-am="signout">サインアウト</button>' : ''}`;
}
/**
 * 自分のプロフィール（アプリの中の名前・権限）。
 * 権限: 管理者だけが変えられる（フォルダを作った人は常に管理者で変えられない）。管理者以外は見るだけ。
 */
async function editProfile() {
  const owner = S.me === S.owner;
  const canRole = isAdmin() && !owner;
  const r = await modal('プロフィール', `
    <label class="fld"><span>名前（チームの画面に出ます）</span><input type="text" name="name" maxlength="40" value="${esc(S.myName || '')}"></label>
    <div class="fld"><span>メールアドレス</span><div class="small">${esc(S.me)}</div></div>
    <div class="fld"><span>権限</span>${canRole
      ? `<select name="role">${['admin', 'coach', 'player'].map((x) => `<option value="${x}"${S.role === x ? ' selected' : ''}>${ROLE_NAME[x]}</option>`).join('')}</select>
         <p class="muted small">管理者以外にすると、自分では管理者に戻せません（ほかの管理者に頼む必要があります）。</p>`
      : `<div class="small"><b>${ROLE_NAME[S.role] || ''}</b>${owner ? '（一番の管理者です。ほかの人に引き継ぐときは、設定 → 管理者用 → メンバー から）' : ''}</div>
         ${owner ? '' : '<p class="muted small">権限は管理者だけが変えられます。変えたいときは管理者に頼んでください。</p>'}`}</div>`,
  [['cancel', 'キャンセル', 'sec'], ['ok', '保存', '']]);
  if (r.act !== 'ok') return;
  const name = String(r.vals.name || '').trim();
  if (name && name !== S.myName) {
    await api.teamName(name);
    S.myName = name; S.users[S.me] = name; renderAccount();
    toast('名前を変更しました');
  }
  if (canRole && r.vals.role && r.vals.role !== S.role) {
    const role = r.vals.role;
    const ok = await confirmBox(`自分の権限を「${ROLE_NAME[role]}」にしますか？`, '管理者でなくなると、メンバーの権限やトリミングを変えられなくなり、自分では管理者に戻せません。', `${ROLE_NAME[role]}にする`);
    if (!ok) return;
    if (await changeMember(S.me, { role })) toast(`自分の権限を${ROLE_NAME[role]}にしました`);
  }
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
  // 右上の名前: 押すと、プロフィールと設定の各項目のメニューが出る（ver2: カーソルを合わせただけでは出さない）
  const wrap = $('#acctWrap');
  $('#account').addEventListener('click', (e) => { e.stopPropagation(); renderAcctMenu(); wrap.classList.toggle('open'); });
  document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) wrap.classList.remove('open'); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && wrap.classList.contains('open')) wrap.classList.remove('open'); });
  $('#acctMenu').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-am]'); if (!b) return;
    wrap.classList.remove('open'); b.blur();
    const v = b.dataset.am;
    if (v === 'profile') return editProfile();
    if (v.startsWith('st:')) return S.views.settings.open(v.slice(3));
    if (v === 'finder') return api.openPath(S.team.dir);
    if (v === 'web') { const u = await api.teamWebUrl().catch(() => ''); if (u) api.openExternal(u); else toast('Google ドライブの中のフォルダではないか、まだ同期されていません', 'err'); return; }
    if (v === 'change') changeTeamConfirm();
    if (v === 'signout') signOutConfirm(); // ウェブ版だけ（webapp/start.js）
  });

  document.addEventListener('keydown', (e) => {
    if ($('.ov') || e.isComposing) return;            // モーダル表示中・日本語変換中
    // ⌘Z・⌘⇧Z（選択欄などにフォーカスが残っていても効く。文字を入れる欄の中では、文字の取り消し）
    if (!isTextField(document.activeElement) && historyKey(e)) return;
    if (typing()) { if (e.key === 'Escape') document.activeElement.blur(); return; }
    // Space・Tab でボタンを押したり移ったりしない決まりと、映像の操作を最優先にする決まりは core.js（一番先に動く）。
    // マウスで押した後にフォーカスが残っているだけなら、Return もショートカット
    const ae = document.activeElement;
    const onCtl = ae && ae !== document.body && ae.matches && ae.matches('button, a[href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])');
    if (onCtl && e.key === 'Enter') { e.preventDefault(); ae.blur(); }
    const v = S.views[S.tab];
    if (v && v.onKey) v.onKey(e);
  });
  onChange((w) => { if (w === 'role') { renderAccount(); applyRoleModes(); } });

  startSync(data, () => {
    renderAccount();
    seedDefaultsIfEmpty();
    S.views.library.resumeUploads();
    S.views.library.refreshPresent();
    let start = 'library';
    try { start = localStorage.getItem('kfr.tab') || (S.db.games.length ? 'analyze' : 'library'); } catch (_) {}
    if (!S.views[start]) start = S.db.games.length ? 'analyze' : 'library';
    if (S.role === 'player' && start === 'analyze') start = 'library';
    S.tab = start;
    applyRoleModes();
    initMembers();
    if (S.views.live) S.views.live.restore(); // 記録中のまま閉じていたら知らせる
    window.S_READY = true;
  });
}

startTeam();

/* kfr-build:2.15.0-web-20261228-001552 */

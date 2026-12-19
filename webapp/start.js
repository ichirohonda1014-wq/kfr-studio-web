'use strict';
/**
 * Web 版（iPad）の最初の画面。Mac 版の src/team.js の代わり。
 * Google でサインイン → チームのフォルダ（配ったリンクで設定済み）を開く → app.js の boot()。
 * 関数名は src/team.js と同じにしてある（app.js・settings.js から呼ばれるため）。
 */

const SETUP = { busy: false };

function authScreen(html) {
  const el = $('#auth');
  el.classList.remove('hidden');
  el.innerHTML = `<div class="auth-card"><div class="auth-brand">Keio Film Studio</div>${html}</div>`;
  return el;
}
function hideAuth() { $('#auth').classList.add('hidden'); $('#auth').innerHTML = ''; }
function authMsg(text, kind = 'err') { const m = $('#authMsg'); if (m) { m.textContent = text; m.className = 'auth-msg ' + kind; } }
const shortPath = () => 'Google ドライブ（チームのフォルダ）';

/* 読み込み中の表示（ver2。Mac 版の src/team.js と同じ見た目）: 割合は host.js の team:progress から */
const LOAD = { pct: 0, on: false };
function loadCss() {
  if (document.getElementById('kfrLoadCss')) return;
  const st = document.createElement('style');
  st.id = 'kfrLoadCss';
  st.textContent = '.kload{display:flex;flex-direction:column;gap:10px}.kload-row{display:flex;justify-content:space-between;align-items:baseline;gap:12px}'
    + '.kload-pct{font-variant-numeric:tabular-nums;font-weight:800;font-size:20px;color:var(--gold)}.kload-bar{height:8px;border-radius:6px;background:var(--line);overflow:hidden}'
    + '.kload-bar i{display:block;height:100%;width:0;background:var(--gold);border-radius:6px;transition:width .3s}';
  document.head.appendChild(st);
}
function showLoading(ratio, text) {
  loadCss();
  if (!LOAD.on || !$('#kload')) {
    LOAD.on = true; LOAD.pct = 0;
    authScreen(`<div class="kload" id="kload"><div class="kload-row"><h2>読み込み中です</h2><span class="kload-pct" id="kloadPct">0%</span></div>
      <div class="kload-bar"><i id="kloadBar"></i></div><div class="muted small" id="kloadText"></div></div>`);
  }
  LOAD.pct = Math.max(LOAD.pct, Math.round(Math.min(1, Math.max(0, ratio || 0)) * 100));
  $('#kloadPct').textContent = LOAD.pct + '%';
  $('#kloadBar').style.width = LOAD.pct + '%';
  if (text) $('#kloadText').textContent = text;
}
function endLoading() { LOAD.on = false; }

/**
 * 前にサインインした人（この端末が覚えている）: 合言葉の期限（約1時間）が切れていたら、ボタンを1回押すだけで続ける。
 * パスワードは聞かれない（ブラウザが Google にログインしたままなら、Google の画面は一瞬出て閉じる）。
 * ボタンを押す必要があるのは、ブラウザが「押したときだけ」Google の画面を開かせるため。
 */
function renderContinue(me, msg) {
  endLoading();
  const el = authScreen(`
    <h2>おかえりなさい</h2>
    <p class="muted small">この端末は <b>${esc(me.email)}</b>${me.name ? `（${esc(me.name)}）` : ''} を覚えています。下のボタンを押すと、そのまま続けられます。</p>
    <div id="authMsg" class="auth-msg"></div>
    <button class="btn wide" id="wCont">${esc(me.name || me.email)} として続ける</button>
    <button class="link" id="wOther">別のアカウントでサインイン</button>`);
  if (msg) authMsg(msg);
  el.querySelector('#wOther').addEventListener('click', () => { KFR_WEB.signOut(); renderSignIn(); });
  el.querySelector('#wCont').addEventListener('click', () => {
    if (SETUP.busy) return;
    SETUP.busy = true;
    const b = el.querySelector('#wCont'); b.disabled = true; b.textContent = '確かめています…';
    KFR_WEB.signIn(false, me.email).then(async (ok) => {
      if (!ok) throw new Error(KFR_WEB.authError() || 'サインインできませんでした。もう一度押してください');
      const who = await KFR_WEB.whoAmI();
      await openTeam({ email: who.email, name: who.email === me.email ? me.name : (who.name || who.email.split('@')[0]) });
    }).catch((e) => { renderContinue(me, e.message || String(e)); }).finally(() => { SETUP.busy = false; });
  });
}

function renderSignIn(msg) {
  endLoading();
  const me = KFR_WEB.savedMe() || {};
  const el = authScreen(`
    <h2>サインイン</h2>
    <p class="muted small">チームのフォルダが共有されている Google アカウント（keio.jp・Gmail など）でサインインしてください。試合映像・クリップ・タグは Google ドライブのチームのフォルダで共有されます。</p>
    <label class="fld"><span>あなたの名前（チームに表示されます）</span><input type="text" id="wName" value="${esc(me.name || '')}" placeholder="例：慶應 太郎" autocomplete="name"></label>
    <div id="authMsg" class="auth-msg"></div>
    <button class="btn wide" id="wSignIn">Google でサインイン</button>
    <p class="muted small">「このアプリは Google で確認されていません」と出たら、「詳細」→「移動」を押して進めてください。</p>`);
  if (msg) authMsg(msg);
  el.querySelector('#wSignIn').addEventListener('click', () => {
    if (SETUP.busy) return;
    SETUP.busy = true;
    const b = el.querySelector('#wSignIn'); b.disabled = true; b.textContent = 'サインイン中…';
    const typed = el.querySelector('#wName').value.trim();
    KFR_WEB.signIn(true).then(async (ok) => {
      if (!ok) throw new Error(KFR_WEB.authError() || 'サインインできませんでした。もう一度押してください');
      const who = await KFR_WEB.whoAmI();
      const name = typed || who.name || who.email.split('@')[0];
      await openTeam({ email: who.email, name });
    }).catch((e) => { authMsg(e.message || String(e)); }).finally(() => { SETUP.busy = false; b.disabled = false; b.textContent = 'Google でサインイン'; });
  });
}

function renderNoConfig() {
  // ホーム画面に追加したアプリは Safari と保存場所が別（iPad の決まり）なので、Safari で覚えた設定が見えない。
  // そのときは、届いた専用のリンクをここに貼れば、このアプリにも覚える
  const el = authScreen(`
    <h2>はじめに</h2>
    <p>管理者から届いた<b>専用のリンク</b>を、下の欄に貼り付けて「開く」を押してください（ログインの設定とチームのフォルダが入っています）。</p>
    <label class="fld"><span>専用のリンク</span><input type="text" id="wLink" placeholder="https://…#client=…&folder=…" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
    <div id="authMsg" class="auth-msg"></div>
    <button class="btn wide" id="wLinkGo">開く</button>
    <p class="muted small">ホーム画面のアイコンから開いたときは、Safari で一度開いていても、ここでもう一度だけ貼る必要があります。貼れば次からは聞きません。</p>`);
  const go = () => {
    if (!KFR_WEB.setConfigFromLink(el.querySelector('#wLink').value)) {
      authMsg('リンクが読めませんでした。届いたリンクを全部そのまま貼ってください（「#client=」と「folder=」が入っているもの）。');
      return;
    }
    location.reload();
  };
  el.querySelector('#wLinkGo').addEventListener('click', go);
  el.querySelector('#wLink').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
}

async function openTeam(me) {
  showLoading(0.03, 'Google ドライブからチームのデータを読んでいます…');
  try {
    const data = await api.teamOpen({ me });
    S.team.dir = data.dir;
    S.me = data.me.email;
    S.myName = data.me.name;
    showLoading(0.95, '画面を準備しています…');
    await new Promise((r) => setTimeout(r, 30));
    hideAuth();
    endLoading();
    boot(data);
    webChrome();
    autoRenew(me);
  } catch (e) {
    endLoading();
    renderSignIn(e.message || String(e));
  }
}

/** 「チームのフォルダを変更」の代わり: サインアウト */
async function changeTeamConfirm() {
  if (!(await confirmBox('サインアウトしますか？', '変更はすべてチームのフォルダに保存してから終わります。', 'サインアウト', ''))) return;
  await KFR_WEB.flush();
  await KFR_WEB.signOut();
  location.reload();
}
const shareGuide = () => {};

/**
 * 開いたまま長く置いて戻ってきたとき（ホーム画面のアプリは閉じずに残ることが多い）: 期限が切れていれば、そのまま入り直す。
 * 画面が開き直すので、作業の途中（分析中・入力中・送っている途中）ではしない。そのときは上の「続ける」を出す
 */
function autoRenew(me) {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || KFR_WEB.tokenOk() || KFR_WEB.state().dirty || S.tab !== 'library' || $('#layer').childElementCount) return;
    if (Object.values(JOBS).some((j) => ['running', 'queued'].includes(j.state)) || (window.KFR_CONV && KFR_CONV.busy())) return;
    KFR_WEB.silentSignIn(me.email);
  });
}

/** 合言葉の期限切れの知らせ・保存の状態（Web 版だけの表示） */
function webChrome() {
  const bar = document.createElement('div');
  bar.id = 'webAuthBar';
  bar.className = 'webbar hidden';
  bar.innerHTML = '<span>しばらく時間がたったので、続けるには確認が必要です</span><button class="btn sm" id="webCont">続ける</button>';
  document.body.appendChild(bar);
  bar.querySelector('#webCont').addEventListener('click', () => KFR_WEB.signIn(false));
  api.on('auth', (a) => { bar.classList.toggle('hidden', !!a.ok || !a.expired); });
  const st = document.createElement('span');
  st.className = 'websave muted small';
  $('#jobs').after(st);
  api.on('saving', (s) => {
    st.textContent = s.error ? '保存できていません（あとでもう一度送ります）' : s.pending ? '保存中…' : '保存しました';
    st.classList.toggle('errt', !!s.error);
  });
}

async function startTeam() {
  api.on('team:progress', (p) => { if (LOAD.on) showLoading(p.ratio, p.text); });
  showLoading(0.01, '起動しています…');
  try {
    const r = await api.localGet();
    S.local.games = r.games; S.paths = r.paths; S.font = r.font;
    S.localSettings = r.settings; S.free = r.free; S.version = r.version || ''; S.build = r.build || '';
    applyTheme();
  } catch (e) {
    document.body.innerHTML = `<div class="empty big"><h3>読み込めませんでした</h3><p>${esc(e.message)}</p></div>`;
    return;
  }
  try { await KFR_WEB.startSW(); } catch (e) { authScreen(`<h2>このブラウザでは使えません</h2><p class="muted small">${esc(e.message)}</p>`); return; }
  if (!KFR_WEB.hasConfig()) { endLoading(); return renderNoConfig(); }
  const me = KFR_WEB.savedMe();
  // 合言葉がまだ使える（前にサインインしてから約1時間以内）: 何も聞かずに開く
  if (me && me.email && KFR_WEB.tokenOk()) {
    KFR_WEB.prefetch(); // 誰かを確かめている間に、フォルダの一覧を聞き始める
    try { const who = await KFR_WEB.whoAmI(); if (who.email === me.email) { await openTeam(me); return; } } catch (_) {}
  }
  // 前にサインインした人: まず何も押さずに入り直す（Google に行ってすぐ戻る。v2.2）。だめなら「〇〇 として続ける」を押すだけ
  if (me && me.email) { showLoading(0.02, 'サインインを確かめています…'); await KFR_WEB.silentSignIn(me.email); return renderContinue(me); }
  renderSignIn();
}

/* kfr-build:2.3.0-web-20261219-1025 */

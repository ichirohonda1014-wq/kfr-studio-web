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
  el.innerHTML = `<div class="auth-card"><div class="auth-brand">KEIO FILM ROOM <span>Studio</span></div>${html}</div>`;
  return el;
}
function hideAuth() { $('#auth').classList.add('hidden'); $('#auth').innerHTML = ''; }
function authMsg(text, kind = 'err') { const m = $('#authMsg'); if (m) { m.textContent = text; m.className = 'auth-msg ' + kind; } }
const shortPath = () => 'Google ドライブ（チームのフォルダ）';

function renderSignIn(msg) {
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
  authScreen(`
    <h2>はじめに</h2>
    <p>このページは、管理者から届いた<b>専用のリンク</b>から開いてください（ログインの設定とチームのフォルダが入っています）。</p>
    <p class="muted small">一度開けば、この iPad に覚えられるので、次からはこのページやホーム画面のアイコンから開けます。</p>`);
}

async function openTeam(me) {
  const el = authScreen('<h2>チームのフォルダを読み込み中…</h2><p class="muted small">Google ドライブからチームのデータを読んでいます。</p><div id="authMsg" class="auth-msg"></div>');
  try {
    const data = await api.teamOpen({ me });
    S.team.dir = data.dir;
    S.me = data.me.email;
    S.myName = data.me.name;
    hideAuth();
    boot(data);
    webChrome();
  } catch (e) {
    renderSignIn(e.message || String(e));
  }
  return el;
}

/** 「チームのフォルダを変更」の代わり: サインアウト */
async function changeTeamConfirm() {
  if (!(await confirmBox('サインアウトしますか？', '変更はすべてチームのフォルダに保存してから終わります。', 'サインアウト', ''))) return;
  await KFR_WEB.flush();
  KFR_WEB.signOut();
  location.reload();
}
const shareGuide = () => {};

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
  if (!KFR_WEB.hasConfig()) return renderNoConfig();
  const me = KFR_WEB.savedMe();
  if (me && me.email && KFR_WEB.tokenOk()) {
    try { const who = await KFR_WEB.whoAmI(); if (who.email === me.email) { await openTeam(me); return; } } catch (_) {}
  }
  renderSignIn();
}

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
    + '.kload-pct{font-variant-numeric:tabular-nums;font-weight:800;font-size:20px;color:var(--goldt)}.kload-bar{height:8px;border-radius:6px;background:var(--line);overflow:hidden}'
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
    <button class="link" id="wOther">別のアカウントでサインイン</button>
    ${KFR_INSTALL.button('btn sec wide')}`);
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

/** 前にこの端末で開いた選手サイト（webapp/p.js が覚える）。なければ null */
function playerSite() {
  try { const s = JSON.parse(localStorage.getItem('kfrp.site') || 'null'); return s && s.k && s.p ? s : null; } catch (_) { return null; }
}
/**
 * 入口（2026-12-27 本多の指定）: コーチはメールアドレスを入れて「始める」（パスワードは Google の画面でだけ入れる）。
 * 選手は届いたリンクを開く。この端末で選手サイトだけを開いたことがあるときは、選手の方を上に出す
 */
function renderSignIn(msg, email) {
  endLoading();
  const me = KFR_WEB.savedMe() || {}, site = playerSite(), playerFirst = !!site && !me.email && !email && !msg;
  const coach = `<div class="entry"><h3>コーチ・管理者の方</h3>
      <form id="wForm" onsubmit="return false" novalidate>
        <label class="fld"><span>メールアドレス</span><input type="email" id="wEmail" value="${esc(email || me.email || '')}" placeholder="name@example.com" autocomplete="email" autocapitalize="off" spellcheck="false"></label>
        <button class="btn wide" id="wSignIn" type="submit">始める</button>
      </form>
      <div id="authMsg" class="auth-msg"></div>
      <p class="muted small">使えるのは Google アカウントのメールアドレスです（keio.jp・Gmail など）。パスワードは、次に出る Google の画面でだけ入れます。「Google で確認されていません」と出たら、「詳細」→「移動」を押して進めてください。</p>
      ${KFR_INSTALL.button('btn sec wide')}</div>`;
  const player = `<div class="entry"><h3>選手の方</h3>${site
    ? `<button class="btn${playerFirst ? '' : ' sec'} wide" id="wPlayer">選手として開く${site.name ? `<small>${esc(site.name)}</small>` : ''}</button>`
    : '<p>コーチから届いたリンクを開いてください。ここでのサインインはいりません。</p>'}</div>`;
  const or = '<div class="auth-or">または</div>';
  const inLine = / Line\//i.test(navigator.userAgent);
  const line = inLine ? `<div class="note-ro">LINE の中で開いています。コーチのサインインは、Safari や Chrome で開いてから行ってください。<button class="btn sec wide" id="wExt">ブラウザで開く</button></div>` : '';
  const el = authScreen(line + (playerFirst ? player + or + coach : coach + or + player)
    + `<details class="smore"><summary>はじめて使うコーチの方へ（手順）</summary>
      ${KFRSetupCheck.html([
        { id: 'share', title: '管理者に共有してもらう', state: 'ask', act: '', detail: '管理者に、チームの共有ドライブのメンバー（編集者）にしてもらってください。' },
        { id: 'signin', title: 'メールアドレスを入れて「始める」', state: 'todo', act: '', detail: '共有された Google アカウントでサインインします。パスワードは Google の画面でだけ入れます。' },
        { id: 'open', title: 'チームのフォルダが自動で開く', state: 'todo', act: '', detail: '開いたら、設定 →「はじめの設定」で残りの準備（名前・権限・鍵など）ができているか確かめられます。' },
      ])}</details>`
    + '<button class="link" id="wNew">はじめて使うチームの方: 新しいチームのフォルダを作る</button>');
  if (msg) authMsg(msg);
  if (inLine) el.querySelector('#wExt').addEventListener('click', () => { location.href = `${location.pathname}?openExternalBrowser=1${location.hash}`; });
  if (site) el.querySelector('#wPlayer').addEventListener('click', () => { location.href = KFR_WEB.playerUrl(site); });
  el.querySelector('#wForm').addEventListener('submit', () => begin(el, openTeam));
  el.querySelector('#wNew').addEventListener('click', () => begin(el, renderCreate));
}
/** 入れたメールアドレスで Google のサインインへ進み、終わったら next（チームを開く・新しく作る） */
function begin(el, next) {
  if (SETUP.busy) return;
  const f = el.querySelector('#wEmail'), typed = f.value.trim().toLowerCase();
  const pickInGoogle = !typed && next === renderCreate;
  if (!pickInGoogle && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed)) { authMsg('Google アカウントのメールアドレスを入れてください'); f.focus(); return; }
  SETUP.busy = true;
  const b = el.querySelector('#wSignIn'); b.disabled = true; b.textContent = 'サインイン中…';
  authMsg('');
  KFR_WEB.signIn(pickInGoogle, typed).then(async (ok) => {
    if (!ok) throw new Error(KFR_WEB.authError() || 'サインインできませんでした。もう一度押してください');
    const who = await KFR_WEB.whoAmI();
    const me = { email: who.email, name: who.name || who.email.split('@')[0], guessed: true }; // 前に使っていた名前があれば、そちら（records.js）
    if (typed && who.email !== typed) return renderOtherAccount(me, typed, next);
    await next(me);
  }).catch((e) => renderSignIn(e.message || String(e), typed)).finally(() => { SETUP.busy = false; });
}
/** 入れたものと違うアカウントでサインインした: そのまま進めず、確かめる */
function renderOtherAccount(me, typed, next) {
  const el = authScreen(`
    <h2>違うアカウントでサインインしました</h2>
    <p>入れたメールアドレス: <b>${esc(typed)}</b><br>サインインしたアカウント: <b>${esc(me.email)}</b></p>
    <div id="authMsg" class="auth-msg"></div>
    <button class="btn wide" id="wGo">${esc(me.email)} で続ける</button>
    <button class="btn sec wide" id="wBack">入れ直す</button>`);
  el.querySelector('#wGo').addEventListener('click', () => next(me));
  el.querySelector('#wBack').addEventListener('click', () => { KFR_WEB.forgetToken(); renderSignIn('', typed); });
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

/** kept: この端末の控えで先に開いたデータ（KFR_WEB.openKept）。なければ Google ドライブから読んで開く */
async function openTeam(me, kept) {
  showLoading(0.03, 'Google ドライブからチームのデータを読んでいます…');
  try {
    const data = kept || await api.teamOpen({ me });
    S.team.dir = data.dir;
    S.me = data.me.email;
    S.myName = data.me.name;
    showLoading(0.95, '画面を準備しています…');
    await new Promise((r) => setTimeout(r, 30));
    hideAuth();
    endLoading();
    boot(data);
    if (kept) KFR_WEB.link();
    KFR_WEB.keepPage(); // 次からオフラインでも開けるように、画面のファイルを取り置く
    if (!SETUP.chrome) { SETUP.chrome = true; webChrome(); webKeys(); autoRenew(me); }
  } catch (e) {
    endLoading();
    if (KFR_WEB.tokenOk() && (e.noFolder || e.status === 404)) return chooseTeam(me, e.noFolder ? '' : 'いつものチームのフォルダは、このアカウントでは見つかりませんでした。');
    if (KFR_WEB.tokenOk()) renderRetry(me, e.message || String(e), e.code === 'newer'); else renderSignIn(e.message || String(e));
  }
}

/**
 * 新しいチームのフォルダを作る（だれでも作れる。2026-12-27 本多の決定）。
 * 先に、もう見えるチームがないかを調べて知らせる。作り方・二重に作らない決まりは webapp/teammake.js
 */
async function renderCreate(me) {
  showLoading(0.03, 'いまのチームのフォルダと、置ける場所を調べています…');
  let teams, drives;
  try { [teams, drives] = await Promise.all([KFR_WEB.findTeams(), KFR_WEB.sharedDrives()]); } catch (e) { endLoading(); return renderRetry(me, e.message || String(e), false, renderCreate); }
  endLoading();
  const half = KFR_WEB.making(), mine = half && half.email === me.email ? half : null; // 前に途中で止まったもの
  const places = [...drives.map((d) => [d.id, `共有ドライブ「${d.name}」`]), ['root', 'マイドライブ']];
  const at = mine && places.some(([id]) => id === mine.parentId) ? mine.parentId : places[0][0];
  const el = authScreen(`
    <h2>新しいチームのフォルダを作る</h2>
    ${teams.length ? `<div class="note-ro">${esc(me.email)} で使えるチームのフォルダが、もうあります。同じチームなら、新しく作らずに開いてください。</div>
      ${teams.map((t, i) => `<button class="btn sec wide" data-team="${i}">「${esc(t.name)}」を開く<small>${esc(t.where)}</small></button>`).join('')}`
    : '<div class="note-ro">すでにチームがある方は、作らずに、チームの管理者に「共有ドライブのメンバーに入れてください」と頼んでください。入れてもらうと、そのまま開けます。</div>'}
    <form id="wMake" onsubmit="return false">
      <label class="fld"><span>チームのフォルダの名前</span><input type="text" id="wTeam" value="${esc((mine && mine.name) || KFRTeamMake.DEFAULT_NAME)}" autocomplete="off"></label>
      <label class="fld"><span>置く場所</span><select id="wPlace">${places.map(([id, n]) => `<option value="${esc(id)}"${id === at ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
      <p class="muted small">共有ドライブに置くと、作った人が抜けても映像と記録が残ります。マイドライブに置くと、${esc(me.email)} の容量を使います。</p>
      <div id="authMsg" class="auth-msg"></div>
      <button class="btn${teams.length ? ' sec' : ''} wide" id="wMakeGo" type="submit">${mine ? '続きから作る' : '作る'}</button>
    </form>
    <button class="link" id="wBack">戻る</button>`);
  if (mine) authMsg('前に作っている途中で止まっています。続きから作れます。', 'ok');
  el.querySelectorAll('[data-team]').forEach((b) => b.addEventListener('click', () => { KFR_WEB.setFolder(teams[+b.dataset.team].folderId); openTeam(me); }));
  el.querySelector('#wBack').addEventListener('click', () => location.reload());
  el.querySelector('#wMake').addEventListener('submit', async () => {
    if (SETUP.busy) return;
    SETUP.busy = true;
    const b = el.querySelector('#wMakeGo'), label = b.textContent, place = el.querySelector('#wPlace');
    b.disabled = true;
    try {
      let name = KFRTeamMake.cleanName(el.querySelector('#wTeam').value);
      const where = place.options[place.selectedIndex].text, parentId = place.value;
      if (!(await confirmBox('新しいチームのフォルダを作りますか？', `${where}に「${name}」を作ります。${me.email} が管理者になります。`, '作る', ''))) return;
      b.textContent = '作っています…'; authMsg('');
      let r = await KFR_WEB.makeTeam({ parentId, name, me });
      while (r.exists) { // 同じ名前のフォルダがもうある: 開くか、別の名前で作るかを選んでもらう（Mac 版の src/team.js と同じ）
        const a = await modal(r.folderId ? '同じ名前のチームのフォルダがあります' : '同じ名前のフォルダがあります', `<p>「${esc(r.name)}」は、${esc(where)}にもうあります。新しいフォルダはまだ作っていません。</p>
          <label class="fld"><span>別の名前で作るときの名前</span><input type="text" name="v" value="${esc(r.free)}"></label>`,
        [['cancel', 'キャンセル', 'sec'], ...(r.folderId ? [['open', 'あるフォルダを開く', 'sec']] : []), ['ok', '別の名前で作る', '']], { width: 520 });
        if (a.act === 'open') break;
        if (a.act !== 'ok') return;
        name = String(a.vals.v || '').trim() || r.free;
        r = await KFR_WEB.makeTeam({ parentId, name, me });
      }
      KFR_WEB.setFolder(r.folderId);
      await openTeam(me);
      if (!r.exists && window.S_READY) shareGuide();
    } catch (e) {
      authMsg(`${e.message || e}（作りかけは残っています。もう一度押すと、続きから作ります）`);
    } finally { SETUP.busy = false; b.disabled = false; b.textContent = label; }
  });
}

/** 共有されているチームのフォルダを探して選ぶ。1つだけならそのまま開く（auto） */
async function chooseTeam(me, msg, auto = true) {
  showLoading(0.03, 'チームのフォルダを探しています…');
  let list;
  try { list = await KFR_WEB.findTeams(); } catch (e) { endLoading(); return renderRetry(me, e.message || String(e)); }
  endLoading();
  const go = (id) => { KFR_WEB.setFolder(id); return openTeam(me); };
  if (auto && list.length === 1 && list[0].folderId !== KFR_WEB.folderId()) return go(list[0].folderId);
  const el = authScreen(list.length ? `
    <h2>チームのフォルダを選んでください</h2>
    <div id="authMsg" class="auth-msg"></div>
    ${list.map((t, i) => `<button class="btn sec wide" data-team="${i}">${esc(t.name)}<small style="display:block;font-weight:400">${esc(t.where)}</small></button>`).join('')}
    <button class="link" id="wOther">別のアカウントでサインイン</button>` : `
    <h2>チームのフォルダが見つかりません</h2>
    <p class="muted small">${esc(me.email)} に共有されているチームのフォルダがありません。チームの管理者に「共有ドライブのメンバーに入れてください」と、このメールアドレスを伝えて頼んでください。入れてもらった後に「もう一度探す」を押すと開けます。</p>
    <div id="authMsg" class="auth-msg"></div>
    <button class="btn wide" id="wRetry">もう一度探す</button>
    <button class="link" id="wOther">別のアカウントでサインイン</button>
    <button class="link" id="wNew">はじめて使うチームの方: 新しいチームのフォルダを作る</button>`);
  if (msg) authMsg(msg);
  el.querySelectorAll('[data-team]').forEach((b) => b.addEventListener('click', () => go(list[+b.dataset.team].folderId)));
  if (!list.length) { el.querySelector('#wRetry').addEventListener('click', () => chooseTeam(me, '')); el.querySelector('#wNew').addEventListener('click', () => renderCreate(me)); }
  el.querySelector('#wOther').addEventListener('click', () => { KFR_WEB.signOut(); renderSignIn(); });
}

/** サインインはできているのに開けなかった（通信の都合など）: サインインからやり直さずに、もう一度開く */
/** reload: 新しい版の記録だったとき。ページごと読み直して、画面を新しい版にする */
function renderRetry(me, msg, reload = false, again = openTeam) {
  const el = authScreen(`
    <h2>開けませんでした</h2>
    <div id="authMsg" class="auth-msg"></div>
    <button class="btn wide" id="wRetry">${reload ? 'ページを開き直す' : 'もう一度開く'}</button>
    <button class="link" id="wOther">別のアカウントでサインイン</button>`);
  authMsg(msg);
  el.querySelector('#wRetry').addEventListener('click', () => (reload ? location.reload() : again(me)));
  el.querySelector('#wOther').addEventListener('click', () => { KFR_WEB.signOut(); renderSignIn(); });
}

/** 進んでいる作業・送れていない変更がないか確かめてから離れる。離れてよければ true */
async function leaveOk(title, body, okLabel) {
  const busy = activeJobs().length;
  if (!(await confirmBox(title, `${busy ? `進んでいる作業（${busy}件。アップロードなど）は途中で止まります。` : ''}${body}`, okLabel, ''))) return false;
  if (S.health && S.health.held && S.health.online) await api.teamGoOnline().catch(() => {}); // オフラインの間の変更を、離れる前に送る
  return (await api.teamFlush()) || confirmBox('送れていない変更があります', 'いまは Google ドライブに送れません。変更はこの端末に残り、次に同じアカウントでこのチームを開いたときに送ります。このまま進めますか？', '進める', '');
}
/** 別のチームのフォルダを開く（右上のメニュー） */
async function changeTeamConfirm() {
  let list;
  try { list = await KFR_WEB.findTeams(); } catch (e) { return toast(e.message, 'err', 6000); }
  const now = KFR_WEB.folderId();
  const r = await modal('チームのフォルダを変更', `<p class="muted small">${esc(S.me)} に共有されているチームのフォルダです。</p>
    ${list.map((t) => `<label class="ck"><input type="radio" name="team" value="${esc(t.folderId)}"${t.folderId === now ? ' checked' : ''}> <b>${esc(t.name)}</b> <small class="muted">${esc(t.where)}${t.folderId === now ? '・いま開いています' : ''}</small></label>`).join('') || '<p>見つかりませんでした。</p>'}`,
  [['cancel', 'キャンセル', 'sec'], ['new', '新しく作る…', 'sec'], ['ok', '開く', '']]);
  if (r.act === 'new') {
    if (!(await leaveOk('新しいチームのフォルダを作りますか？', 'いまのチームの変更は保存してから、作る画面を開きます。作るまでは何も変わりません。', '進む'))) return;
    sessionStorage.setItem('kfr.new', '1'); KFR_WEB.leaving(); return location.reload();
  }
  if (r.act !== 'ok' || !r.vals.team || r.vals.team === now) return;
  if (!(await leaveOk('チームのフォルダを変更しますか？', 'いまのチームの変更は保存してから切り替えます。', '変更する'))) return;
  KFR_WEB.setFolder(r.vals.team); KFR_WEB.leaving(); location.reload();
}
/** サインアウト（この端末だけ） */
async function signOutConfirm() {
  if (!(await leaveOk('サインアウトしますか？', '変更はすべてチームのフォルダに保存してから終わります。サインアウトするのはこの端末だけです。この端末に保存した試合映像は消えます（チームのフォルダの映像はそのままです）。', 'サインアウト'))) return;
  await KFR_WEB.signOut();
  KFR_WEB.leaving(); location.reload();
}
/** 新しく作った後: メンバーに使ってもらうための案内（共有するのは Google ドライブで、本人が行う） */
async function shareGuide() {
  const url = await api.teamWebUrl().catch(() => '');
  const r = await modal('チームのフォルダを作りました', `
    <p>ほかのコーチに使ってもらうには、Google ドライブでこのフォルダを<b>共有</b>してください。</p>
    <ol class="small" style="line-height:1.9;padding-left:20px">
      <li>下の「Google ドライブで開く」から、フォルダの「共有」を開く（共有ドライブなら「メンバーを管理」）</li>
      <li>コーチのメールアドレスを入れて、<b>編集者</b>（共有ドライブなら<b>コンテンツ管理者</b>）にする</li>
      <li>コーチは、このページを開いて自分のメールアドレスを入れ、「始める」を押す</li>
    </ol>
    <p class="muted small">コーチ・管理者の権限は、設定の「メンバー」で決められます。選手には共有しません（「選手に送る」のリンクで見てもらいます）。</p>`,
  [['close', '閉じる', 'sec'], ...(url ? [['open', 'Google ドライブで開く', '']] : [])], { width: 540 });
  if (r.act === 'open' && url) api.openExternal(url);
}

/**
 * 開いたまま長く置いて戻ってきたとき（ホーム画面のアプリは閉じずに残ることが多い）: 期限が切れていれば、そのまま入り直す。
 * 画面が開き直すので、作業の途中（分析中・入力中・送っている途中）ではしない。そのときは上の「続ける」を出す
 */
function autoRenew(me) {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || S.offline || KFR_WEB.tokenOk() || KFR_WEB.state().dirty || S.tab !== 'library' || $('#layer').childElementCount) return;
    if (Object.values(JOBS).some((j) => ['running', 'queued'].includes(j.state)) || (window.KFR_CONV && KFR_CONV.busy())) return;
    KFR_WEB.silentSignIn(me.email);
  });
}

/** 合言葉の期限切れの知らせ（Web 版だけの表示。保存の状態は src/core.js の renderSaveState） */
function webChrome() {
  const bar = document.createElement('div');
  bar.id = 'webAuthBar';
  bar.className = 'webbar hidden';
  bar.innerHTML = '<span id="webAuthText"></span><button class="btn sm" id="webCont">続ける</button>';
  document.body.appendChild(bar);
  bar.querySelector('#webCont').addEventListener('click', () => KFR_WEB.signIn(false));
  api.on('auth', (a) => {
    if (a.ok) return bar.classList.add('hidden');
    if (S.offline) return; // オフラインの間は、上の帯だけにする
    // 失敗しても帯は消さず、理由を出してもう一度押せるようにする
    if (bar.classList.contains('hidden') || a.error) bar.querySelector('#webAuthText').textContent = a.error || (a.idle ? '時間がたったので、ほかの人の新しい変更を受け取れていません' : 'しばらく時間がたったので、続けるには確認が必要です（変更はこの端末に残しています）');
    bar.classList.remove('hidden');
  });
}

/**
 * Mac 版のメニューのキー（⌘O 映像を追加、⌘1〜⌘8 モード、⌘, 設定）と、ブラウザの「戻る」で画面から出てしまわないための係。
 * ブラウザによっては ⌘+数字をタブの切り替えに使うので、⌥+数字（⌥,）でも同じ
 */
function webKeys() {
  document.addEventListener('keydown', (e) => {
    if ($('.ov') || !window.S_READY) return;
    const cmd = e.metaKey || e.ctrlKey, d = /^Digit([1-8])$/.exec(e.code);
    if (cmd && !e.altKey && !e.shiftKey && e.code === 'KeyO') { e.preventDefault(); return KFR_WEB.emit('menu', 'import'); }
    const tab = d ? MODE_KEYS[d[1] - 1] : e.code === 'Comma' ? 'settings' : '';
    if (tab && !e.shiftKey && (cmd !== e.altKey) && !typing()) { e.preventDefault(); return KFR_WEB.emit('menu', 'tab:' + tab); }
  });
  // 映像がない画面の ⌘←/→（Windows は Alt+←/→）は、ブラウザの「戻る・進む」になってしまう
  window.addEventListener('keydown', (e) => { if ((e.metaKey || e.altKey) && ['ArrowLeft', 'ArrowRight'].includes(e.key) && !typing()) e.preventDefault(); });
  // 「戻る」（端からなぞる操作も）: ページを出ずに、プレイリストの中なら一覧へ戻る
  history.pushState({ kfr: 1 }, '');
  window.addEventListener('popstate', () => {
    history.pushState({ kfr: 1 }, '');
    const back = S.tab === 'playlists' && $('#tab-playlists [data-a="back"]');
    if (back) back.click();
  });
}

function renderOffline() {
  endLoading();
  const el = authScreen(`<h2>インターネットにつながっていません</h2>
    <p class="muted small">オフラインで使えるのは、この端末で一度つながった状態で開いた後です。つながってから、もう一度開いてください。</p><button class="btn wide" id="wRetry">もう一度開く</button>`);
  el.querySelector('#wRetry').addEventListener('click', () => location.reload());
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
  if (sessionStorage.getItem('kfr.new')) { sessionStorage.removeItem('kfr.new'); if (me && KFR_WEB.tokenOk()) return renderCreate(me); } // メニューの「新しく作る…」
  // 合言葉がまだ使える（前にサインインしてから約1時間以内）: 何も聞かずに開く
  // 前に開いたことがあれば、この端末の控えですぐ開き、つなぐのは裏で行う。つながらないときも同じように開ける（オフライン）
  const full = sessionStorage.getItem('kfr.full'); sessionStorage.removeItem('kfr.full'); // 控えで開いてうまくいかなかった後の1回
  if (me && me.email && !full) {
    // オフラインのまま閉じたとき（保留。9.4）は、つながっていても控えで開く。サインインは「オンラインに切り替えて同期」を押したときに確かめる
    const held = KFR_WEB.holding();
    const offline = held || (!KFR_WEB.tokenOk() && !(await KFR_WEB.reachable()));
    if (KFR_WEB.tokenOk() || offline) {
      const kept = await KFR_WEB.openKept(me, offline).catch((e) => { console.warn('kept', e); return null; });
      if (kept) return openTeam(me, kept);
      if (held) KFR_WEB.dropHold();
      if (offline && !(await KFR_WEB.reachable())) return renderOffline();
    }
  }
  if (full) KFR_WEB.dropHold();
  if (me && me.email && KFR_WEB.tokenOk()) {
    KFR_WEB.prefetch(); // 誰かを確かめている間に、フォルダの一覧を聞き始める
    try { const who = await KFR_WEB.whoAmI(); if (who.email === me.email) { await openTeam(me); return; } } catch (_) {}
  }
  // 前にサインインした人: まず何も押さずに入り直す（Google に行ってすぐ戻る。v2.2）。だめなら「〇〇 として続ける」を押すだけ
  if (me && me.email) { showLoading(0.02, 'サインインを確かめています…'); await KFR_WEB.silentSignIn(me.email); return renderContinue(me); }
  renderSignIn();
}

/* kfr-build:2.40.0-web-20270103-002049 */

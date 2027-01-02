'use strict';
/* 起動・タブ切り替え・キーボード振り分け */

function setTab(tab) {
  if (!S.views[tab]) return;
  if (tab === 'share' && S.role === 'player') tab = 'library'; // 「選手に送る」はコーチ・管理者だけ
  if (['analyze', 'live'].includes(tab) && window.KFR_PHONE) tab = 'library'; // スマホでは分析・ライブコーディングを使わない（webapp/phone.js）
  if (['playbook', 'playboard'].includes(tab) && S.role === 'player') tab = 'library'; // プレーブック・プレーボードはコーチ・管理者だけ（スマホは見るだけ。webapp/phone.js）
  const prev = S.tab;
  if (tab === 'settings' && prev && prev !== 'settings') S.prevTab = prev;
  if (prev !== tab && S.views[prev] && S.views[prev].hide) S.views[prev].hide();
  S.tab = tab;
  // 選手は「分析」のボタンがないので、試合を開いて分析の画面にいるときは「試合映像」を選んだ形にする
  // ライブコーディングは上の並びに出さないので、「分析」を選んだ形にする（2026-12-30 本多の指定）
  const at = tab === 'live' ? 'analyze' : tab;
  const shown = at === 'analyze' && S.role === 'player' ? 'library' : at;
  $$('#tabs button').forEach((b) => { const on = b.dataset.tab === shown; b.classList.toggle('on', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  const sb = $('#settingsBtn');
  if (sb) { sb.classList.toggle('on', tab === 'settings'); sb.setAttribute('aria-pressed', tab === 'settings' ? 'true' : 'false'); }
  $$('main .tab').forEach((s) => s.classList.toggle('on', s.id === 'tab-' + tab));
  try { localStorage.setItem('kfr.tab', tab); } catch (_) {}
  S.views[tab].show && S.views[tab].show();
}

const ROLE_NAME = { admin: '管理者', coach: 'コーチ', player: '選手' };

/**
 * 権限ごとの「モード」の並び（利用者の指定）
 * - 選手: 試合映像・プレイリストを主に。クリップは「ついで」に見たい人向けに、右の端に小さく。分析のボタンは出さない
 *   （試合を開くと映像は見られる。そのときは「試合映像」を選んだ形で表示）
 * - コーチ・管理者: これまでどおり（試合映像・分析・クリップ・プレイリスト）＋「プレーブック」（src/playbook.js）・「プレーボード」（src/playboard.js）。スマホではこの2つは見るだけ（webapp/phone.js）＋「選手に送る」（サインインなしの選手ページ。src/sharepages.js）
 */
// ライブコーディング（live・ベータ版）: 上の並びには出さない。分析の画面のモード名のボタンから入る（2026-12-30 本多の指定）。スマホでは出さない
// ⌘1〜⌘8 の順（上の並びと同じ。ライブコーディングは ⌘8）。設定は ⌘,
const MODE_KEYS = ['library', 'analyze', 'clips', 'playlists', 'playboard', 'playbook', 'share', 'live'];
const modeKeyText = (tab) => (MODE_KEYS.includes(tab) ? comboLabel(`Meta+${MODE_KEYS.indexOf(tab) + 1}`) : '');
const MODE_ORDER = { player: ['library', 'playlists', 'clips'], staff: ['library', 'analyze', 'clips', 'playlists', 'playboard', 'playbook', 'share'] };
function applyRoleModes() {
  const nav = $('#tabs'); if (!nav) return;
  const player = S.role === 'player';
  const order = player ? MODE_ORDER.player : MODE_ORDER.staff;
  const btns = Object.fromEntries($$('#tabs button[data-tab]').map((b) => [b.dataset.tab, b]));
  for (const [k, b] of Object.entries(btns)) { b.hidden = !order.includes(k) || (k === 'analyze' && !!window.KFR_PHONE); b.classList.toggle('minor', player && k === 'clips'); b.title = modeKeyText(k); }
  for (const k of order) if (btns[k]) nav.appendChild(btns[k]);
  if (btns.clips && player) btns.clips.title = `作ったクリップを1本ずつ見たいときに（${modeKeyText('clips')}）`;
  siteMarkSoon();
  setTab(S.tab || 'library');
}
/** 「選手に送る」の印: 選手サイトに、まだ選手に出していない変更がある（コーチ・管理者だけ） */
let siteMarkTimer = 0;
function siteMark() {
  const b = $('#tabs button[data-tab="share"]'); if (!b) return;
  let on = false;
  try { on = isCoach() && S.views.share.siteChanged(); } catch (e) { console.warn('site mark', e); }
  b.classList.toggle('has-news', on);
  b.title = on ? `選手サイトに、まだ選手に出していない変更があります（「選手に反映する」を押すと反映されます）（${modeKeyText('share')}）` : modeKeyText('share');
}
/** 変更が続くときに何度も数えないよう、落ち着いてから */
function siteMarkSoon() { clearTimeout(siteMarkTimer); siteMarkTimer = setTimeout(siteMark, 500); }

/* ------------------------------------------------------------------ キーボード操作の早見表（?（Shift+/）か、右上の名前のメニューから） */
/**
 * 画面ごとの主なキー → [[見出し, [[キー, 説明], …]], …]。映像の操作は、今の割り当て（km = keymap()）から作る。
 * 固定のキーを変えたら、ここと各画面の onKey を一緒に直す
 */
function keyGuide(tab, km, { player = false, web = false } = {}) {
  const L = comboLabel, pair = (a, b) => `${L(a)} / ${L(b)}`;
  const undo = [pair('Meta+z', 'Meta+Shift+z'), '元に戻す / やり直す'];
  const video = (head, arrows = true) => [head, [
    [arrows ? 'Space / ↑ / ↓' : 'Space', '再生・停止'],
    ...km.filter((a) => ('key' in a ? a.key : a.back || a.fwd)).map((a) => ('key' in a ? [L(a.key), a.name]
      : [pair(a.back, a.fwd), a.speed ? `${a.speed < 1 ? 'スロー戻し / スロー送り' : '早戻し / 早送り'}（${a.speed}倍・押している間）` : `${a.sec}秒 戻し / 送り`])),
    [', / .', '少しだけ 戻す / 進める'],
  ]];
  const used = new Set(km.flatMap((a) => [a.key, a.back, a.fwd]).filter(Boolean)); // 映像の操作に割り当てたキーは、そちらが先に働く
  const free = (rows) => rows.filter(([, , ...keys]) => !keys.some((k) => used.has(k))).map(([k, d]) => [k, d]);
  /** 一覧の画面で共通のキー（src/listkeys.js） */
  const listKeys = (what, open = '開く') => [[L('Meta+f'), '検索欄へ'], ['検索欄で ↓ か Return', '一番上の結果を選ぶ'], ['↑ / ↓', `前 / 次の${what}を選ぶ`], ['Return', `選んだ${what}を${open}`], ['Esc', '選ぶのをやめる']];
  const own = {
    library: () => [['試合映像', [...listKeys('試合'), [L('Meta+1'), '分析から一覧に戻る（開いていた試合が選ばれています）']]]],
    share: () => [['選手に送る', listKeys('選手ページ', '出す')]],
    analyze: () => [['分析', [
      ['コードのキー', 'コードボタンを押す（キーはボタンに出ています）'], ['ラベルのキー', '選んでいる・記録中のクリップにラベルを付ける / 外す'],
      ...free([['1 / 2', 'フィルムスタディのチームのボタン', '1', '2']]),
      [pair('Tab', 'Shift+Tab'), '次 / 前のクリップ'], ['Return', '選んでいるレーンの編集'], [L('Meta+e'), 'ラベルを選ぶ'], [L('Meta+a'), '全部選ぶ'],
      [L('Meta+Alt+v'), 'プレイリストへ'], ['Delete', '選んでいるクリップを削除'], undo, ['Esc', '選ぶのをやめる'],
      ...free([[pair('Shift+i', 'Shift+o'), '選んでいるクリップの開始 / 終了を、今の位置に', 'Shift+i', 'Shift+o'], ['[ / ]', '選んでいるクリップの開始を 0.5秒 前 / 後へ', '[', ']'], ['⇧[ / ⇧]', '選んでいるクリップの終了を 0.5秒 前 / 後へ', 'Shift+[', 'Shift+]', 'Shift+{', 'Shift+}'], ['P', '選んでいるクリップを再生', 'p'], ['⇧P', '最後に作ったクリップを選んで再生', 'Shift+p'], ['J / K / L', '遅くする / 止める / 速くする', 'j', 'k', 'l']]),
      [web && matchMedia('(pointer: coarse)').matches ? '指で横になぞる / 2本指でつまむ' : '2本指で横 / 縦・ピンチ', 'タイムラインの表示を移動 / 拡大・縮小'], ['⇧クリック', 'クリップを複数選択'],
      [pair('Meta+Shift+,', 'Meta+Shift+.'), '映像とタイムラインの大きさを変える'],
    ]], video('映像')],
    clips: () => [['クリップ', [
      [L('Meta+f'), '検索欄へ'], ['検索欄で ↓ か Return', '一番上の結果を選んで再生'],
      ['↑ / ↓', '前 / 次のクリップを選んで再生'], [pair('Shift+ArrowUp', 'Shift+ArrowDown'), '続けていくつも選ぶ'], ['Return', '選んだクリップを再生'],
      [pair('Tab', 'Shift+Tab'), '次 / 前のクリップへ'], ['X', '大きく表示する / 閉じる'], [L('Meta+a'), '全部選ぶ'], [L('Meta+e'), 'ラベルを選ぶ'],
      [L('Meta+Alt+v'), 'プレイリストへ'], ['Delete', '選んだクリップを削除'], undo, ['Esc', '選ぶのをやめる'],
    ]], video('映像', false)],
    playlists: () => [['プレイリストの一覧', listKeys('プレイリスト')], ['プレイリストの中', [
      [pair('Tab', 'Shift+Tab'), '次 / 前のクリップへ（再生しているとき）'], ['Delete', '選んだクリップをプレイリストから外す'],
      [pair('Meta+Shift+ArrowLeft', 'Meta+Shift+ArrowRight'), 'クリップを行の中で 前 / 後ろへ'], [pair('Meta+Shift+ArrowUp', 'Meta+Shift+ArrowDown'), 'クリップのある行を 上 / 下へ'], undo, ['Esc', '一覧に戻る'],
    ]], video('映像')],
    live: () => [['ライブコーディング（記録の画面）', [
      ['コード・ラベルのキー', 'ボタンに出ているキーで記録する'], [L('Meta+Enter'), '目印を残す'], [pair('Meta+z', 'Meta+Shift+z'), '1つ前に戻す / やり直す（押し間違いに）'],
      ['P', '攻撃 / 守備の切り替え'], ['L', '止まった（プレーが止まっている間）'], ['U / I / O', '振り返りの印（ハーフタイム・タイムアウト・好プレー）'],
      ['A S D F Z V', '始まり方（速攻・ハーフ・ATO・サイド・エンド・2次攻撃）'], ['J K M ,', '守り方（マンツー・2-3ゾーン・マッチアップ・プレス。守備のとき）'],
      ['Shift と Z / X / C', '打った形（ワイドオープン・コンテスト・タフ）'], ['Shift と E / R / T', '終わり方（FT・TOV・ファウル）'], ['1 〜 5', 'PnR・DHO の直後だけ、相手の守り'],
    ]]],
    settings: () => (isCoach() ? [['コード・ラベルの設定', [undo, [`${L('Meta+c')} / ${L('Meta+x')} / ${L('Meta+v')}`, 'ラベル: 選んだ列・ラベルをコピー / カット / 貼り付け'], ['Esc', 'ラベル: 選ぶのをやめる']]]] : []),
    playbook: () => [['プレーブックの一覧', listKeys('冊')], ['プレーブックを書く', [
      [L('Meta+f'), '中身を検索'],
      ['Return', '次の行'], [L('Shift+Enter'), '見出しのすぐ下に本文の行'], [pair('Tab', 'Shift+Tab'), '段を下げる / 上げる'], [`${L('Meta+Alt+1')} 〜 4`, '見出し1〜4にする'], [L('Meta+Alt+0'), '本文にする'],
      [pair('Meta+b', 'Meta+u'), '太字 / 下線'], [pair('Meta+Shift+c', 'Meta+Shift+h'), '文字の色 / ハイライト'], [L('Meta+\\'), '書式をクリア'],
      [pair('Meta+Shift+8', 'Meta+Shift+7'), '箇条書き / 番号付きリスト'], ['# 〜 #### ・ - ・ 1. + Space', '行頭で見出し・リストに変換'],
      ['行の頭で ⌫', 'リストを外す・本文にする・前の行とつなげる'], ['映像の行で ⌫', 'その映像・図の行を消す'], undo, ['Esc', '書くのを終える・映像を閉じる（何もなければ一覧に戻る）'],
    ]], video('映像（開いているとき）')],
    playboard: () => [['プレーボードの一覧', listKeys('プレー')], ['プレーボード（プレーを開いているとき）', [
      ['Space', '再生・停止'], ['← / →', '前 / 次のフレーム'], ['Delete', '選んだ線・文字・エリアを消す（選手はコートの外へ）'], undo, ['Esc', '選ぶのをやめる（何も選んでいなければ一覧に戻る）'],
    ]]],
  }[tab];
  const modes = player ? ['library', 'clips', 'playlists', 'live'] : MODE_KEYS; // 選手は使える画面の番号だけ
  const NAMES = { library: '試合映像', analyze: '分析', clips: 'クリップ', playlists: 'プレイリスト', playbook: 'プレーブック', playboard: 'プレーボード', share: '選手に送る', live: 'ライブコーディング（ベータ版）' };
  return [...(own ? own() : []), ['どの画面でも', [
    [player ? modes.map(modeKeyText).join(' ') : `${L('Meta+1')} 〜 8`, modes.map((m) => NAMES[m]).join('・')],
    [L('Meta+,'), '設定'], ...(web ? [[`${L('Alt+1')} 〜 8・${L('Alt+,')}`, 'ブラウザが上のキーを使うときは、こちらでも同じ']] : []),
    [L('Meta+o'), '試合映像を追加'], ['?（⇧/）', 'この早見表'], ['↑ / ↓ ・ Return ・ Esc', 'メニューを開いているとき: 選ぶ・決定・閉じる'],
  ]], ['間違えたとき', [
    ...(HISTORY_TABS.includes(tab) ? [undo] : [['知らせの「元に戻す」', '消した直後なら、画面の下の知らせのボタンで戻せる']]),
    ['戻せるもの', '開いている間の自分の操作（クリップ・プレイリスト・プレーブック・プレーボード・コード/ラベルの設定）。その後に変わった所は上書きしない'],
    ...(tab === 'live' ? [['⌘Z', 'この画面では、記録を1つ前に戻す']] : []),
    ['試合を消した', '試合映像の一番下の「最近削除した試合」から、30日以内なら戻せる'],
    ['戻せないもの', '選手への反映・アップロードした映像の削除・チームの削除など。実行する前に「⌘Z では戻せません」と出る'],
  ]]];
}
async function openKeyGuide() {
  const b = $(`#tabs button[data-tab="${S.tab}"]`);
  const name = S.tab === 'settings' ? '設定' : S.tab === 'live' ? 'ライブコーディング' : b ? b.textContent : '';
  const r = await modal(`キーボード操作の早見表${name ? `（${name}）` : ''}`, `<div class="kguide">${keyGuide(S.tab, keymap(), { player: S.role === 'player', web: !!window.KFR_WEB })
    .map(([h, rows]) => `<section><h4>${esc(h)}</h4><dl>${rows.map(([k, d]) => `<dt>${esc(k)}</dt><dd>${esc(d)}</dd>`).join('')}</dl></section>`).join('')}</div>
    <p class="muted small">文字を入れているときは、文字の入力が優先されます。映像の操作のキーと速さは、設定の「キーボード操作」で変えられます。</p>`,
  [['set', 'キーを変える…', 'sec'], ['ok', '閉じる', '']], { width: 820 });
  if (r.act === 'set') S.views.settings.open('keys');
}
/** ?（Shift+/）。日本語入力がオンでも効く。チームが「?」をコード・ラベルのキーにしていれば、分析・ライブコーディングではそちらを使う */
function isGuideKey(e) {
  if (e.metaKey || e.ctrlKey || e.altKey || !(e.key === '?' || e.key === '？' || (e.shiftKey && e.code === 'Slash'))) return false;
  return !(['analyze', 'live'].includes(S.tab) && [...S.db.codes, ...S.db.labels].some((x) => x.key === '?'));
}

function renderAccount() {
  $('#account').innerHTML = `<span class="who">${esc(S.myName || S.me)}<small>${ROLE_NAME[S.role] || ''}</small><i class="caret">▾</i></span>`;
  renderAcctMenu();
}
/** 右上の名前のメニューの中身（プロフィール・早見表・フォルダの操作。設定は右上の歯車ボタンから開く） */
function renderAcctMenu() {
  const m = $('#acctMenu'); if (!m || !S.views.settings) return;
  m.innerHTML = `
    <div class="am-head"><b>${esc(S.myName || S.me)}</b><small>${esc(S.me)} ・ ${ROLE_NAME[S.role] || ''}</small></div>
    <button data-am="profile">プロフィールを編集</button>
    ${window.KFR_PHONE ? '' : '<button data-am="keys"><span>キーボード操作の早見表</span><small>今の画面で使えるキー（? でも開きます）</small></button>'}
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
  document.addEventListener('click', (e) => {
    const g = e.target.closest('[data-goto]'); if (g) setTab(g.dataset.goto);
    if (e.target.closest('[data-keyguide]')) openKeyGuide();
  });
  const kgBtn = $('#keyGuideBtn');
  if (kgBtn) kgBtn.addEventListener('click', () => { $('#acctWrap').classList.remove('open'); openKeyGuide(); });
  // カード / リスト表示の切り替え（試合映像・クリップ・プレイリスト）
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-vtog] [data-v]'); if (!b) return;
    const key = b.closest('[data-vtog]').dataset.vtog;
    setViewMode(key, b.dataset.v);
    const v = S.views[{ library: 'library', clips: 'clips', playlist: 'playlists' }[key]];
    if (v && v.show) v.show();
  });
  // 右上の設定ボタン（歯車）: 押すと設定画面へ。すでに設定にいるときは元の画面に戻る
  const sb = $('#settingsBtn');
  if (sb) sb.addEventListener('click', () => {
    $('#acctWrap').classList.remove('open');
    if (S.tab === 'settings') setTab(S.prevTab || 'library');
    else setTab('settings');
  });
  // 右上の名前: 押すと、プロフィールとフォルダ操作のメニューが出る（ver2: カーソルを合わせただけでは出さない）
  const wrap = $('#acctWrap'); let acctKeys = () => {};
  $('#account').addEventListener('click', (e) => { e.stopPropagation(); renderAcctMenu(); wrap.classList.toggle('open'); acctKeys();
    if (wrap.classList.contains('open')) acctKeys = menuKeys($('#acctMenu'), { isOpen: () => wrap.classList.contains('open'), close: () => wrap.classList.remove('open') });
  });
  document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) wrap.classList.remove('open'); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && wrap.classList.contains('open')) wrap.classList.remove('open'); });
  $('#acctMenu').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-am]'); if (!b) return;
    wrap.classList.remove('open'); b.blur();
    const v = b.dataset.am;
    if (v === 'profile') return editProfile();
    if (v === 'keys') return openKeyGuide();
    if (v.startsWith('st:')) return S.views.settings.open(v.slice(3));
    if (v === 'finder') return api.openPath(S.team.dir);
    if (v === 'web') { const u = await api.teamWebUrl().catch(() => ''); if (u) api.openExternal(u); else toast('Google ドライブの中のフォルダではないか、まだ同期されていません', 'err'); return; }
    if (v === 'change') changeTeamConfirm();
    if (v === 'signout') signOutConfirm(); // ウェブ版だけ（webapp/start.js）
  });

  document.addEventListener('keydown', (e) => {
    if ($('.ov') || e.isComposing) return;            // モーダル表示中・日本語変換中
    // ⌘F: その画面の検索欄へ（文字を入れているときも。検索欄が出ていない画面では何もしない）
    if (cmdKey(e) && !e.shiftKey && !e.altKey && e.code === 'KeyF' && !$('.pop')) {
      const v = S.views[S.tab];
      if (v && v.find && v.find()) e.preventDefault();
      return;
    }
    // ⌘Z・⌘⇧Z（選択欄などにフォーカスが残っていても効く。文字を入れる欄の中では、文字の取り消し）
    if (!isTextField(document.activeElement) && historyKey(e)) return;
    if (typing()) { if (e.key === 'Escape') document.activeElement.blur(); return; }
    // Space・Tab でボタンを押したり移ったりしない決まりと、映像の操作を最優先にする決まりは core.js（一番先に動く）。
    // マウスで押した後にフォーカスが残っているだけなら、Return もショートカット
    if (isGuideKey(e) && !$('.pop')) { e.preventDefault(); if (!e.repeat) openKeyGuide(); return; }
    const ae = document.activeElement;
    const onCtl = ae && ae !== document.body && ae.matches && ae.matches('button, a[href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])');
    if (onCtl && e.key === 'Enter') { e.preventDefault(); ae.blur(); }
    const v = S.views[S.tab];
    if (v && v.onKey) v.onKey(e);
  });
  onChange((w) => { if (w === 'role') { renderAccount(); applyRoleModes(); } siteMarkSoon(); });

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
    siteMarkSoon();
    window.S_READY = true;
  });
}

startTeam();

/* kfr-build:2.39.0-web-20270102-195546 */

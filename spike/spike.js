'use strict';
/* iPad 試作: サインイン → チームのフォルダを読む → 試合を1本ストリーミング再生 */

const $ = (s) => document.querySelector(s);
const qs = new URLSearchParams(location.search);
// ?mock=http://localhost:8091 で、Mac の中の「Google ドライブのまね」を使う（開発用）
const MOCK = qs.get('mock') || '';
const DRIVE = MOCK || 'https://www.googleapis.com';
const VERSION = '試作 2';
const SCOPE = 'https://www.googleapis.com/auth/drive';
// フォルダ ID・クライアント ID は公開するページに書かず、配ったリンク（#folder=…&client=…）から受け取ってこの端末に保存する
const DEFAULT_FOLDER = '';
(() => {
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get('folder')) localStorage.setItem('kfr.folderId', h.get('folder'));
  if (h.get('client')) localStorage.setItem('kfr.clientId', h.get('client'));
  if (h.get('folder') || h.get('client')) history.replaceState(null, '', location.pathname + location.search);
})();
const A = { token: '', exp: 0, client: null, logs: [] };

const cfg = () => ({ clientId: localStorage.getItem('kfr.clientId') || '', folderId: localStorage.getItem('kfr.folderId') || DEFAULT_FOLDER });
function log(s) { A.logs.push(`${new Date().toLocaleTimeString()} ${s}`); $('#log').textContent = A.logs.slice(-60).join('\n'); }

// ------------------------------------------------------------ Service Worker（動画に合言葉を付ける係）
async function startSW() {
  if (!('serviceWorker' in navigator)) { log('この画面では Service Worker が使えません（https で開いてください）'); return; }
  const reg = await navigator.serviceWorker.register('./sw.js');
  await navigator.serviceWorker.ready;
  navigator.serviceWorker.addEventListener('message', async (e) => {
    if (e.data && e.data.type === 'needToken') {
      if (!A.token || Date.now() > A.exp - 60e3) await refresh(true);
      e.ports[0] && e.ports[0].postMessage({ token: A.token });
    }
    if (e.data && e.data.type === 'log') { A.swlog = e.data.log; $('#log').textContent = ['— 裏の動き —', ...e.data.log, '', '— この画面 —', ...A.logs.slice(-30)].join('\n'); }
  });
  log('Service Worker 準備OK' + (reg.active ? '' : '（初回）'));
}
function sendToken() {
  const sw = navigator.serviceWorker && navigator.serviceWorker.controller;
  if (sw) sw.postMessage({ type: 'token', token: A.token, drive: DRIVE });
}

// ------------------------------------------------------------ サインイン
function setAuth(token, sec) {
  A.token = token; A.exp = Date.now() + (sec || 3600) * 1000;
  sendToken();
  $('#load').disabled = false; $('#refresh').disabled = false;
  showAuth();
}
function showAuth() {
  if (!A.token) return;
  const left = Math.round((A.exp - Date.now()) / 60000);
  $('#auth').innerHTML = left > 0 ? `<span class="ok">サインインしました</span>（合言葉の残り 約${left}分）${A.email ? ' ・ ' + A.email : ''}` : '<span class="warn">合言葉の期限が切れました。「続ける」を押してください</span>';
}
setInterval(showAuth, 30000);

function initClient() {
  const { clientId } = cfg();
  if (MOCK) return true;
  if (!clientId) { alert('先に「設定」でクライアント ID を入れてください'); return false; }
  if (!window.google || !google.accounts) { alert('Google のサインインの部品を読み込み中です。少し待ってからもう一度押してください'); return false; }
  if (A.client && A.client._id === clientId) return true;
  A.client = google.accounts.oauth2.initTokenClient({
    client_id: clientId, scope: SCOPE,
    callback: (r) => {
      if (r.error) { log('サインインできませんでした: ' + r.error + ' ' + (r.error_description || '')); $('#auth').innerHTML = `<span class="ng">サインインできませんでした（${r.error}）</span>`; return; }
      setAuth(r.access_token, +r.expires_in);
      log(`合言葉を受け取りました（${r.expires_in}秒有効）`);
      A.pending && A.pending(); A.pending = null;
      whoAmI();
    },
    error_callback: (e) => { log('サインインの画面: ' + (e && e.type)); A.pending && A.pending(); A.pending = null; },
  });
  A.client._id = clientId;
  return true;
}
function signIn() {
  if (MOCK) { setAuth('test-token', 3600); A.email = '（テスト）'; showAuth(); return; }
  if (!initClient()) return;
  A.client.requestAccessToken({ prompt: A.token ? '' : 'consent' });
}
/** 合言葉の更新。quiet=true は画面を出さずに試す（できなければ「続ける」を押してもらう） */
function refresh(quiet) {
  if (MOCK) { setAuth('test-token', 3600); return Promise.resolve(); }
  if (!initClient()) return Promise.resolve();
  return new Promise((resolve) => {
    A.pending = resolve;
    try { A.client.requestAccessToken({ prompt: '' }); } catch (e) { log('更新できません: ' + e.message); resolve(); }
    if (quiet) setTimeout(() => { if (A.pending === resolve) { A.pending = null; resolve(); } }, 8000);
  });
}
async function whoAmI() {
  try { const r = await api('/drive/v3/about', { fields: 'user(emailAddress,displayName)' }); A.email = r.user.emailAddress; showAuth(); log('アカウント: ' + A.email); } catch (e) { log('アカウントの確認: ' + e.message); }
}

// ------------------------------------------------------------ Google ドライブ
async function api(path, params = {}, raw = false) {
  const u = new URL(DRIVE + path);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const r = await fetch(u, { headers: { Authorization: 'Bearer ' + A.token } });
  if (!r.ok) { const t = await r.text(); throw new Error(`${r.status} ${t.slice(0, 300)}`); }
  return raw ? r : r.json();
}
async function children(folderId) {
  const out = []; let pageToken = '';
  do {
    const r = await api('/drive/v3/files', {
      q: `'${folderId}' in parents and trashed = false`, pageSize: '1000',
      fields: 'nextPageToken, files(id, name, mimeType, size, modifiedTime)',
      supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', ...(pageToken ? { pageToken } : {}),
    });
    out.push(...r.files); pageToken = r.nextPageToken || '';
  } while (pageToken);
  return out;
}
const isFolder = (f) => f.mimeType === 'application/vnd.google-apps.folder';
const fmtSize = (b) => (b > 1e9 ? (b / 1e9).toFixed(2) + 'GB' : (b / 1e6).toFixed(1) + 'MB');

async function loadFolder() {
  const out = [];
  const t0 = performance.now();
  try {
    const top = await children(cfg().folderId);
    const data = top.find((f) => isFolder(f) && f.name === 'データ');
    const gamesDir = top.find((f) => isFolder(f) && f.name === '試合映像');
    out.push(`フォルダの中: ${top.map((f) => f.name).join('・')}`);
    if (!data) throw new Error('「データ」フォルダが見つかりません（チームのフォルダの ID を確かめてください）');
    const dataItems = await children(data.id);
    const teamFile = dataItems.find((f) => f.name === 'チーム.json');
    if (teamFile) { const t = await (await api(`/drive/v3/files/${teamFile.id}`, { alt: 'media' }, true)).json(); out.push(`管理者: ${t.ownerName || ''}（${t.owner}）`); }
    const people = dataItems.find((f) => isFolder(f) && f.name === 'メンバー');
    const titles = {};
    if (people) {
      const files = (await children(people.id)).filter((f) => f.name.endsWith('.json') && !f.name.startsWith('.'));
      let recs = 0;
      for (const f of files) {
        const d = await (await api(`/drive/v3/files/${f.id}`, { alt: 'media' }, true)).json();
        const n = Object.keys(d.rec || {}).length; recs += n;
        out.push(`  ${f.name}: ${d.name || ''} ・ 記録 ${n}件`);
        for (const [k, rec] of Object.entries(d.rec || {})) if (k.startsWith('games/') && rec.title && (!titles[k] || rec.title[1] > titles[k][1])) titles[k] = rec.title;
      }
      out.push(`メンバーのファイル ${files.length}個 ・ 記録 合計 ${recs}件 ・ 試合 ${Object.keys(titles).length}件`);
    }
    out.push(`読み込みにかかった時間: ${Math.round(performance.now() - t0)}ms`);
    $('#folder').innerHTML = out.map((x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;')).join('\n');
    const vids = gamesDir ? (await children(gamesDir.id)).filter((f) => /\.(mp4|mov|m4v)$/i.test(f.name)) : [];
    $('#games').innerHTML = vids.length ? vids.map((f) => `<button data-play="${f.id}" data-name="${f.name.replace(/"/g, '&quot;')}">${f.name.replace(/</g, '&lt;')}<small>${fmtSize(+f.size || 0)}</small></button>`).join('') : '<p class="muted">試合映像が見つかりません</p>';
    log('フォルダを読みました');
  } catch (e) {
    $('#folder').innerHTML = `<span class="ng">読めませんでした: ${String(e.message).replace(/</g, '&lt;')}</span>`;
    log('フォルダ: ' + e.message);
  }
}

// ------------------------------------------------------------ 再生
const v = $('#v');
const P = { t0: 0, seekT: 0 };
/** 初めて開いたときは、裏の係（Service Worker）がこの画面を受け持つまで待つ */
async function ensureController() {
  if (!navigator.serviceWorker) return false;
  if (navigator.serviceWorker.controller) return true;
  await navigator.serviceWorker.ready;
  if (navigator.serviceWorker.controller) return true;
  return new Promise((res) => {
    const to = setTimeout(() => res(!!navigator.serviceWorker.controller), 5000);
    navigator.serviceWorker.addEventListener('controllerchange', () => { clearTimeout(to); res(true); }, { once: true });
  });
}
async function play(id, name) {
  if (!(await ensureController())) { alert('準備に失敗しました。ページを読み込み直してからもう一度押してください'); return; }
  sendToken();
  P.t0 = performance.now();
  $('#now').textContent = name;
  $('#stat').textContent = '読み込み中…';
  v.src = `./media/${id}`;
  v.play().catch(() => {});
}
v.addEventListener('loadedmetadata', () => { $('#stat').innerHTML = `<span class="ok">映像を読み込めました</span> ・ 長さ ${Math.round(v.duration / 60)}分 ・ ${v.videoWidth}×${v.videoHeight} ・ 最初の表示まで ${Math.round(performance.now() - P.t0)}ms`; log('再生の準備ができました'); });
v.addEventListener('seeking', () => { P.seekT = performance.now(); });
v.addEventListener('seeked', () => { log(`移動: ${Math.round(v.currentTime)}秒の位置へ ${Math.round(performance.now() - P.seekT)}ms`); $('#stat').innerHTML += ` ・ <span class="ok">移動OK（${Math.round(performance.now() - P.seekT)}ms）</span>`; });
v.addEventListener('error', () => { const e = v.error; $('#stat').innerHTML = `<span class="ng">再生できませんでした（${e ? e.code + ' ' + (e.message || '') : ''}）</span>`; log('再生エラー ' + (e ? e.code + ' ' + e.message : '')); const sw = navigator.serviceWorker && navigator.serviceWorker.controller; if (sw) sw.postMessage({ type: 'log' }); else log('裏の係（Service Worker）がこの画面を受け持っていません'); });

// ------------------------------------------------------------ 画面
$('#clientId').value = cfg().clientId;
$('#folderId').value = cfg().folderId;
$('#save').onclick = () => { localStorage.setItem('kfr.clientId', $('#clientId').value.trim()); localStorage.setItem('kfr.folderId', $('#folderId').value.trim() || DEFAULT_FOLDER); A.client = null; alert('保存しました'); };
$('#signin').onclick = signIn;
$('#refresh').onclick = () => refresh(false);
$('#load').onclick = loadFolder;
$('#showlog').onclick = () => { const sw = navigator.serviceWorker && navigator.serviceWorker.controller; if (sw) sw.postMessage({ type: 'log' }); else log('Service Worker がまだ動いていません'); };
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-play]'); if (b) return play(b.dataset.play, b.dataset.name);
  const sk = e.target.closest('[data-sk]'); if (sk) { v.currentTime = Math.max(0, v.currentTime + +sk.dataset.sk); return; }
  const j = e.target.closest('[data-jump]'); if (j && v.duration) v.currentTime = v.duration * +j.dataset.jump;
});
log(VERSION);
if (MOCK) { $('#setup').insertAdjacentHTML('afterbegin', '<p class="warn">開発用: Mac の中の「Google ドライブのまね」を使っています</p>'); }
startSW().catch((e) => log('Service Worker を始められません: ' + e.message));

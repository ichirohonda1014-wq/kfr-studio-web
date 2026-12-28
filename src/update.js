'use strict';
/* アプリの更新: バナーと設定タブの「アプリの更新」欄。自動更新はしない（押したときだけ更新する） */

S.update = {
  state: 'unknown',   // unknown / checking / uptodate / available / tooOld / macTooOld / downloading / installing / error
  current: '',
  latest: '',
  notes: '',
  manifest: null,
  macOS: '',          // この Mac の macOS と、新しい版に必要な macOS（macTooOld のとき）
  minMacOS: '',
  checkedAt: '',
  ratio: null,        // ダウンロードの進み具合（0〜1）
  received: 0,
  total: null,
  message: '',
  error: '',
};

function updateState(patch) {
  Object.assign(S.update, patch);
  refreshUpdateDOM();
}

/**
 * 画面の一番上の細い帯（新しい版があるときだけ）。お知らせと「アップデートする」ボタンだけを1行で出す。
 * × で閉じても、このアプリを開き直すとまた出る（その版を入れるまで）。変更点は「変更点」で開く。
 */
function updateBannerHTML() {
  const u = S.update;
  if (u.state === 'macTooOld' && u.hiddenNow !== u.latest) {
    return `<div class="upd-banner slim">
    <span class="upd-dot"></span>
    <b>新しいバージョン v${esc(u.latest)} には macOS ${esc(u.minMacOS)} 以上が必要です</b><span class="muted small">このMac: macOS ${esc(u.macOS)}</span>
    <button class="link small" data-upd="mac">更新のしかた</button>
    <div class="hspacer"></div>
    <button class="x" data-upd="hide" title="閉じる（アプリを開き直すとまた出ます）">×</button>
  </div>`;
  }
  if (u.state !== 'available' && u.state !== 'downloading' && u.state !== 'installing') return '';
  if (u.state === 'available' && u.hiddenNow === u.latest) return '';
  const busy = u.state === 'downloading' || u.state === 'installing';
  return `<div class="upd-banner slim">
    <span class="upd-dot"></span>
    <b>新しいバージョン v${esc(u.latest)} があります</b><span class="muted small">今: v${esc(u.current || S.version || '')}</span>
    ${u.notes ? '<button class="link small" data-upd="notes">変更点</button>' : ''}
    <div class="hspacer"></div>
    ${busy ? `<div class="upd-bar"><div class="job-bar"><i id="updBarFill" style="width:${Math.round((u.ratio || 0) * 100)}%"></i></div><span id="updBarText" class="small">${esc(updateProgressText())}</span></div>`
      : `<button class="btn xs" data-upd="install">${window.KFR_WEB ? '開き直して新しくする' : 'アップデートする'}</button><button class="x" data-upd="hide" title="閉じる（アプリを開き直すとまた出ます）">×</button>`}
  </div>`;
}

function updateProgressText() {
  const u = S.update;
  if (u.state === 'installing') return 'アプリを終了して更新します…';
  if (u.ratio != null) return `ダウンロード中 ${Math.round(u.ratio * 100)}%${u.total ? `（${fmtSize(u.received)} / ${fmtSize(u.total)}）` : `（${fmtSize(u.received)}）`}`;
  return `ダウンロード中…（${fmtSize(u.received)}）`;
}

/** バナーと設定タブの欄を今の状態に合わせる（フォーカスを奪わないよう、あるものだけ書き換える） */
function refreshUpdateDOM() {
  const b = $('#updateBanner');
  if (b) {
    const html = updateBannerHTML();
    if (b.innerHTML !== html) b.innerHTML = html;
    b.classList.toggle('hidden', !html);
  }
  const f = $('#updBarFill'); if (f) f.style.width = `${Math.round((S.update.ratio || 0) * 100)}%`;
  const t = $('#updBarText'); if (t) t.textContent = updateProgressText();
  const m = $('#updMsg'); if (m) m.textContent = updateStatusText();
  const st = $('#updState'); if (st) st.innerHTML = updateStateHTML();
  const ib = $('#updInstallBtn'); if (ib) ib.disabled = !S.update.manifest || !['available', 'error'].includes(S.update.state);
}

/** 設定タブの「アプリの更新」欄の状態文 */
function updateStatusText() {
  const u = S.update;
  switch (u.state) {
    case 'checking': return '更新を確認しています…';
    case 'uptodate': return `最新の状態です${u.checkedAt ? `（確認: ${new Date(u.checkedAt).toLocaleString('ja-JP')}）` : ''}`;
    case 'available': return `新しいバージョン v${u.latest} があります${u.checkedAt ? `（確認: ${new Date(u.checkedAt).toLocaleString('ja-JP')}）` : ''}`;
    case 'tooOld': return `このバージョン（v${u.current}）からは直接更新できません。管理者に連絡してください。`;
    case 'macTooOld': return `新しいバージョン v${u.latest} には macOS ${u.minMacOS} 以上が必要です（このMacは macOS ${u.macOS}）。今のバージョンはこのまま使えます。`;
    case 'downloading': return updateProgressText();
    case 'installing': return 'アプリを終了して更新します…終わったら自動で開き直します。';
    case 'error': return u.error || '更新の確認に失敗しました';
    default: return 'まだ確認していません。';
  }
}

function updateStateHTML() {
  const u = S.update;
  if (u.state === 'available' || u.state === 'downloading' || u.state === 'installing') {
    return `<p class="small" style="margin:4px 0 0"><b>v${esc(u.latest)}</b> の更新があります</p>
      ${u.notes ? `<div class="upd-notes">${esc(u.notes)}</div>` : ''}
      ${(u.state === 'downloading' || u.state === 'installing') ? `<div class="upd-bar"><div class="job-bar"><i id="updSetBarFill" style="width:${Math.round((u.ratio || 0) * 100)}%"></i></div><span id="updSetBarText" class="small">${esc(updateProgressText())}</span></div>` : ''}`;
  }
  if (u.state === 'tooOld') return `<p class="small" style="margin:4px 0 0">このバージョンからは直接更新できません。</p>${u.notes ? `<div class="upd-notes">${esc(u.notes)}</div>` : ''}`;
  if (u.state === 'macTooOld') return `<p class="small" style="margin:4px 0 0"><b>v${esc(u.latest)}</b> を入れるには、先に macOS を新しくしてください。<button class="link small" data-upd="mac">更新のしかた</button></p>${u.notes ? `<div class="upd-notes">${esc(u.notes)}</div>` : ''}`;
  return '';
}

/** macOS が古くて新しい版を入れられないときの説明 */
function showMacUpdateHelp() {
  const u = S.update;
  modal('先に macOS を新しくしてください', `<p>Keio Film Studio v${esc(u.latest)} には <b>macOS ${esc(u.minMacOS)} 以上</b>が必要です。このMacは macOS ${esc(u.macOS)} です。</p>
    <ol><li>画面の左上のりんごのマーク →「このMacについて」を開く</li><li>「ソフトウェアアップデート」を押して、macOS を新しくする（1時間ほどかかることがあります）</li><li>終わったらこのアプリを開き、上のお知らせの「アップデートする」を押す</li></ol>
    <p class="muted small">macOS を新しくするまで、今のバージョンはこのまま使えます。試合やクリップのデータは消えません。</p>`, [['ok', '閉じる', 'sec']], { width: 520 });
}

/** 設定タブに置く「アプリの更新」欄（settings.js の render() が使う） */
function updatePanelHTML() {
  const u = S.update;
  return `<section class="panel">
    <div class="ph">アプリの更新 <small>${window.KFR_WEB ? 'ウェブ版' : 'このPCのアプリ'}</small></div>
    <p class="small">現在のバージョン: <b>v${esc(S.version || u.current || '')}</b></p>
    <div id="updState">${updateStateHTML()}</div>
    <div class="addrow">
      <button class="btn sm sec" data-upd="check" ${u.state === 'checking' || u.state === 'downloading' || u.state === 'installing' ? 'disabled' : ''}>更新を確認</button>
      <button class="btn sm" id="updInstallBtn" data-upd="install" ${u.manifest && ['available', 'error'].includes(u.state) ? '' : 'disabled'}>${window.KFR_WEB ? '開き直して新しくする' : '今すぐインストール'}</button>
    </div>
    <p class="muted small" id="updMsg">${esc(updateStatusText())}</p>
    <p class="muted small">${window.KFR_WEB ? '新しい版が出ると、画面の上でお知らせします。ページを開き直すと新しくなります。' : '更新があると起動時にお知らせします。インストールはここか、表示されたお知らせから行います（勝手に更新されることはありません）。'}試合やクリップのデータはチームのフォルダにあるので、更新で消えることはありません。</p>
  </section>`;
}

/** main プロセスからの更新チェック結果を状態に反映する。反映したら true */
function applyUpdateCheck(r) {
  if (!r) return false;
  if (r.skipped && !r.manifest) return false; // 前回の確認から24時間以内で、前回の結果が残っていない
  updateState({
    state: r.tooOld ? 'tooOld' : r.macTooOld ? 'macTooOld' : r.available ? 'available' : 'uptodate',
    current: r.current || S.update.current,
    latest: r.latest || '',
    notes: r.notes || '',
    manifest: r.manifest || null,
    macOS: r.macOS || '',
    minMacOS: r.minMacOS || '',
    checkedAt: r.checkedAt || S.update.checkedAt,
    error: '',
  });
  return true;
}

/** 更新を確認する（起動時と「更新を確認」ボタンで使う） */
async function checkUpdateNow(force, quiet = false) {
  if (['checking', 'downloading', 'installing'].includes(S.update.state)) return;
  const before = S.update.state;
  updateState({ state: 'checking', message: '', error: '' });
  try {
    const r = await api.checkUpdate(force);
    if (!applyUpdateCheck(r)) updateState({ state: before === 'checking' ? 'unknown' : before });
    else if (quiet) { /* 自動の確認: 新しい版があれば上の帯が出る。それ以外は何も出さない */ }
    else if (r && r.available && !r.dismissed) toast(`新しいバージョン v${r.latest} があります`);
    else if (r && !r.skipped && !r.available && !r.tooOld && !r.macTooOld) toast('アプリは最新の状態です');
    else if (r && r.macTooOld) toast(`v${r.latest} には macOS ${r.minMacOS} 以上が必要です`, 'err', 6000);
    else if (r && r.tooOld) toast('このバージョンからは直接更新できません', 'err', 6000);
  } catch (e) {
    if (quiet) updateState({ state: before === 'checking' ? 'unknown' : before });
    else updateState({ state: 'error', error: (e && e.message) || '更新の確認に失敗しました' });
  }
  if (!quiet && S.tab === 'settings' && S.views.settings) S.views.settings.show();
}

/** 「今すぐインストール」: 確認してからダウンロード＋差し替え（アプリは終了して開き直す） */
async function installUpdateNow() {
  const u = S.update;
  if (!u.manifest) { toast('先に「更新を確認」してください', 'err'); return; }
  if (['downloading', 'installing'].includes(u.state)) return;
  if (window.KFR_WEB) { // ウェブ版は、開き直すと新しくなる。作業の途中なら確かめる
    const busy = Object.values(JOBS).filter((j) => ['running', 'queued'].includes(j.state)).length;
    if (busy && !(await confirmBox('進んでいる作業があります', `アップロードなどの作業（${busy}件）は途中で止まります。終わってから新しくするのがおすすめです。`, 'いますぐ新しくする', ''))) return;
    try { await api.installUpdate(); } catch (e) { toast(e.message, 'err', 7000); }
    return;
  }
  if (!(await confirmBox(`アプリを v${u.latest} に更新しますか？`, '新しい版をダウンロードして、アプリを終了して入れ替えます。終わったら自動で開き直します。試合やクリップのデータは消えません。', '更新する', ''))) return;
  updateState({ state: 'downloading', ratio: 0, received: 0, total: u.manifest.mac.size || null, error: '' });
  try {
    const r = await api.installUpdate(u.manifest);
    if (r && r.packaged === false) {
      updateState({ state: 'available', ratio: null, message: '' });
      toast('更新用の zip をダウンロードしました。Finder で開いてアプリを差し替えてください', '', 8000);
    }
    // パッケージ化されたアプリのときは、main 側がアプリを終了する（この先の画面は出ない）
  } catch (e) {
    updateState({ state: 'error', ratio: null, error: (e && e.message) || '更新に失敗しました' });
    toast(S.update.error, 'err', 6000);
    if (S.tab === 'settings' && S.views.settings) S.views.settings.show();
  }
}

/** バナーの「あとで」: その版では起動時のお知らせを出さない */
async function dismissUpdateNow() {
  const v = S.update.latest;
  if (v) { try { await api.dismissUpdate(v); } catch (_) {} }
  updateState({ dismissed: v }); // 設定タブには「新しい版があります」と出し続ける（以前は「最新」と出ていた）
  if (S.tab === 'settings' && S.views.settings) S.views.settings.show();
}

/** main プロセスからの更新イベント（起動時の確認・ダウンロードの進み具合） */
function onUpdateEvent(p) {
  if (!p) return;
  if (p.type === 'available') {
    updateState({ state: 'available', current: p.current, latest: p.latest, notes: p.notes || '', manifest: p.manifest || null, error: '' });
  } else if (p.type === 'tooOld') {
    updateState({ state: 'tooOld', current: p.current, latest: p.latest, notes: p.notes || '', manifest: p.manifest || null, error: '' });
  } else if (p.type === 'macTooOld') {
    updateState({ state: 'macTooOld', current: p.current, latest: p.latest, notes: p.notes || '', manifest: p.manifest || null, macOS: p.macOS || '', minMacOS: p.minMacOS || '', error: '' });
  } else if (p.type === 'progress') {
    updateState({ state: 'downloading', ratio: p.ratio, received: p.received || 0, total: p.total || null });
    const f2 = $('#updSetBarFill'); if (f2) f2.style.width = `${Math.round((p.ratio || 0) * 100)}%`;
    const t2 = $('#updSetBarText'); if (t2) t2.textContent = updateProgressText();
  } else if (p.type === 'installing') {
    updateState({ state: 'installing', ratio: 1 });
  }
}

/** 起動時に呼ぶ: 更新イベントを受け取り、前回の確認結果があれば表示する */
function initUpdateUI() {
  if (S.update.ready) return; // 最初の画面（team.js の needNewer）で先に始めていることがある
  S.update.ready = true;
  api.on('update', onUpdateEvent);
  // 起動時の確認は main 側でも行う。ここではその結果（前回の結果を含む）をもらって表示する
  api.checkUpdate(false).then(applyUpdateCheck).catch((e) => {
    updateState({ state: 'error', error: (e && e.message) || '更新の確認に失敗しました' });
  });
  // バナーと設定タブのボタン（どちらも同じ data-upd）
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-upd]');
    if (!b || b.disabled) return;
    const a = b.dataset.upd;
    if (a === 'check') checkUpdateNow(true);
    if (a === 'install') installUpdateNow();
    if (a === 'dismiss') dismissUpdateNow();
    if (a === 'hide') updateState({ hiddenNow: S.update.latest });
    if (a === 'mac') showMacUpdateHelp();
    if (a === 'notes') modal(`v${S.update.latest} の変更点`, `<div class="upd-notes" style="max-height:50vh">${esc(S.update.notes || '')}</div>`, [['ok', '閉じる', 'sec']], { width: 560 });
  });
  // 新しい版が出たら気づけるように、インターネットにつながったときと、1時間ごとに確かめる
  const recheck = () => {
    if (!navigator.onLine || ['checking', 'available', 'macTooOld', 'downloading', 'installing'].includes(S.update.state)) return;
    checkUpdateNow(true, true);
  };
  window.addEventListener('online', () => setTimeout(recheck, 3000));
  setInterval(recheck, 60 * 60 * 1000);
}

/* kfr-build:2.24.0-web-20261229-003206 */

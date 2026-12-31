'use strict';
/* 共通: 状態・DB操作・小物ユーティリティ・モーダル */

const S = {
  db: null,           // チームで共有するデータ（Google ドライブのチームのフォルダ）+ settings（このPCの設定）
  local: { games: {} }, // このPCにある試合映像ファイルの情報
  team: { dir: '' },  // 開いているチームのフォルダ
  present: {},        // チームのフォルダの映像がこのPCに届いているか（相対パス → true/false）
  sync: {},           // 映像の同期状態（相対パス → { exists, local, cachedPct, uploaded }）
  users: {},          // メールアドレス → 名前
  me: '',             // 自分のメールアドレス
  myName: '',
  owner: '',          // チームのフォルダを作った人（管理者）
  role: 'player',     // admin / coach / player
  paths: {},
  font: false,
  tab: 'library',
  dataRev: 0,         // 記録が変わるたびに増える（選手サイトの未反映判定を覚えておくための印）
  receivedAt: 0,      // ほかの人の変更を最後に受け取った時刻（この画面を開いてから。0 = まだ分からない）
  views: {},          // tab -> { render, show, hide, onKey }
  listeners: [],
};

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// 色が決まっていないものの予備の灰と、Instagram の色（styles.css の --ig と同じ値）。ここ以外に書かない
const NO_COLOR = '#6E7891', IG_COLOR = '#E1306C';
const rid = () => Math.random().toString(16).slice(2, 10) + Date.now().toString(16).slice(-4);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** このPCのファイル → アプリ内で読めるURL（# や ? を含むファイル名でも壊れないように） */
/** 映像の追加を始めた端末の番号（ウェブ版だけ。途中で止まったかを、始めた端末だけが判断するため。データ仕様書） */
const upDev = () => (window.KFR_WEB ? { dev: KFR_WEB.machine() } : {});
// 画面の文に出す、使っている機器の呼び名（ウェブ版は iPad・パソコンのどちらもあるので「この端末」）
const HERE = window.KFR_WEB ? 'この端末' : 'このMac';
// Web 版（iPad）では webapp/host.js の KFR_WEB.fileUrl が Google ドライブのファイルの URL に変える
const fileUrl = (p) => (window.KFR_WEB ? window.KFR_WEB.fileUrl(p) : p ? 'app://kfr/@local' + p.split('/').map(encodeURIComponent).join('/') : '');

function fmtTime(t, tenths = false) {
  t = Math.max(0, t || 0);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60);
  const base = h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  return tenths ? `${base}.${Math.floor((t * 10) % 10)}` : base;
}
const fmtDur = (d) => { d = Math.max(0, d || 0); return d < 60 ? `${d.toFixed(1)}秒` : fmtTime(d); };
const fmtSize = (b) => (b >= 1e9 ? (b / 1e9).toFixed(2) + 'GB' : (b / 1e6).toFixed(1) + 'MB');

// ------------------------------------------------------------------ DB（Google ドライブのチームのフォルダで共有）

const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.name || '').localeCompare(String(b.name || ''), 'ja');
const get = (coll, id) => (S.db[coll] || []).find((x) => x.id === id);
const sorted = (coll) => [...S.db[coll]].sort(byOrder);
const game = (id) => get('games', id);
/** 試合映像の「トリミング」（管理者が決める。再生で飛ばす）[{ s, e }] */
const okCuts = (list) => (Array.isArray(list) ? list.filter((c) => c && c.e > c.s) : []);
/** 映像のファイルからもう消してある部分（中身がないので、いつも飛ばす。トリミングを取り消しても戻らない） */
const gameRemoved = (g) => okCuts(g && g.video && g.video.removed);
const gameCuts = (g) => { const r = gameRemoved(g); return r.length ? KFRTrim.union(okCuts(g.cuts), r) : okCuts(g && g.cuts); };
/** 再生で飛ばす部分。「トリミングした部分も表示する」のときも、消してある部分は飛ばす */
const skipCuts = (g, showAll) => (showAll ? gameRemoved(g) : gameCuts(g));
/** クリップだけをアップロードしたときの入れ物（試合映像の一覧には出さない） */
const isSingle = (g) => !!g && g.kind === 'single';
const realGames = () => S.db.games.filter((g) => !isSingle(g));

// ---- 「最近」の行（決まりは src/recent.js）。同じ端末を別の人が使っても混ざらないよう、チームのフォルダと人ごとに分ける
const recentKey = () => `kfr.recent|${S.team.dir || ''}|${S.me || ''}`;
/** 端末から読めないときは空（行を出さない） */
function recentAll() { try { return KFRRecent.read(localStorage.getItem(recentKey())); } catch (_) { return KFRRecent.read(''); } }
/** 開いた・使ったものを覚える。端末に書けなくても、ほかの動きは止めない */
function recentPush(kind, item, same) {
  try { const all = recentAll(), next = KFRRecent.push(all, kind, item, same); if (next !== all) localStorage.setItem(recentKey(), JSON.stringify(next)); } catch (_) { /* 覚えないだけ */ }
}
/** 1行の中身を box に入れる。items: [{ v: data-recent の値, label, title }]。空なら行ごと消える */
function recentRow(box, items) {
  const html = items.length ? `<span class="rc-h">最近</span>${items.map((x) => `<button type="button" class="btn xs sec" data-recent="${esc(x.v)}" title="${esc(x.title || x.label)}">${esc(x.label)}</button>`).join('')}` : '';
  if (box && box.dataset.html !== html) { box.innerHTML = html; box.dataset.html = html; }
}
const gameLabel = (g) => (!g ? '' : isSingle(g) ? `アップロード${g.opponent ? ' ・ vs ' + g.opponent : ''}` : g.title || '');
/** 単体クリップの Instagram リール・投稿情報（src/pbcore.js に委譲） */
const clipReel = (c) => (window.KFRPlaybook ? window.KFRPlaybook.clipReel(c) : null);
const isReelClip = (c) => !!clipReel(c);
const reelLabel = (r) => (window.KFRPlaybook ? window.KFRPlaybook.reelLabel(r) : 'Instagram リール');
const code = (id) => get('codes', id);
const label = (id) => get('labels', id);
const isCoach = () => S.role === 'coach' || S.role === 'admin';
const isAdmin = () => S.role === 'admin';
const VIS = { all: '全員に公開', private: '自分だけ' };
const isPrivate = (x) => x && x.visibility === 'private';
/** 公開範囲ごとの「誰に見えるか」（P4-2） */
const visHelp = (v) => (v === 'private'
  ? '自分だけ: 他のメンバーの画面には出ません。ただしチームのフォルダの記録には残るので、完全な秘密ではありません。'
  : `全員に公開: チームのメンバー全員（${Math.max(1, Object.keys(S.users || {}).filter((e) => !isOut(e)).length)}人）が見られます。`);
/** 公開範囲を変えたときのお知らせ */
const visToast = (v, prefix = '') => toast(`${prefix}「${VIS[v]}」にしました。${v === 'private' ? '他のメンバーの画面には出ません。' : 'チームの全員が見られます。'}`, '', 6000);
/** 新しく作るものの公開範囲。クリップ（kind = 'clips'）は ver2 から「自分だけ」が既定（設定で「全員に公開」にしたときだけ全員）。プレイリストは今までどおり「全員」が既定 */
const defaultVisibility = (kind) => { const v = ((S.db && S.db.settings) || {}).defaultVisibility; return kind === 'clips' ? (v === 'all' ? 'all' : 'private') : (v === 'private' ? 'private' : 'all'); };
/**
 * 公開状態のバッジ（1-1。全画面共通の言葉と見た目。決まりは src/pubstate.js）。
 * kind: 'clip'|'playlist'|'book'|'game'。クリップは選手サイトに直接は出ないので「自分だけ／全員に公開」だけ。
 * compact は密な一覧用（「全員に公開」は出さない）。未反映はコーチ・管理者にだけ付ける
 */
const SITE_KIND = { playlist: 'playlist', book: 'book', game: 'game' };
function pubBadge(kind, obj, opts) {
  if (!obj) return '';
  const sk = SITE_KIND[kind];
  const siteOn = !!(sk && S.db && (S.db.siteItems || []).some((x) => x.id === `${sk}:${obj.id}` && x.on));
  const site = S.db && (S.db.playerSite || []).find((x) => x.id === 'main');
  let pending = false;
  try { pending = !!(siteOn && isCoach() && S.views.share && S.views.share.siteChanged()); } catch (_) {}
  return KFRPubState.html(KFRPubState.stateOf({ visibility: obj.visibility, siteOn, published: !!(site && site.fileId), pending }), opts);
}
/** 状態を直接指定するバッジ（選手ページなど、もの自体に公開範囲がない画面用） */
const pubBadgeState = (k, opts) => KFRPubState.html(k, opts);
/** 自分が作った「自分だけ」のクリップ（公開範囲を変えられるのは作った人だけ） */
function myPrivateClips(clips, me) {
  const m = String(me || '').toLowerCase();
  return m ? (clips || []).filter((c) => c && c.visibility === 'private' && String(c.createdBy || '').toLowerCase() === m) : [];
}
/**
 * この端末の元ファイルが見つからないときの文（見つかっている・元から結び付けていないときは null）。
 * playable は今の再生元があるか（gameSource(g).url）。再生できるのに警告のままにしない
 */
function localFileNotice(L, playable, here = 'このMac') {
  if (!L || !L.file || L.fileOk) return null;
  return playable
    ? { cls: 'sub', text: `${here}に元ファイルがありません（再生は可能）`, help: `チームのフォルダの映像で再生できます。${here}の元ファイルで再生したいときは、選び直してください` }
    : { cls: 'warn', text: `${here}に元ファイルがなく、再生もできません`, help: '元ファイルを選び直すか、「詳細」で状態を確かめてください' };
}
/**
 * 「選手には未反映」の印と、反映しに行くボタン（選手サイトに関わる画面の見出しに置く。コーチ・管理者だけ）。
 * 未反映かどうかは「選手に送る」と同じ判定（sharepages.js siteChanged）を使う。まだ公開していないときは出さない。
 * 押すと「選手に送る」の選手サイトを開く（「自分だけ」のものや「（未定）」の確認を飛ばして反映しないため）
 */
function sitePendingHtml() {
  try { if (!isCoach() || !S.views.share || !S.views.share.siteChanged()) return ''; } catch (_) { return ''; }
  return '<span class="site-pending"><button type="button" class="bdg warn site-pending-btn" data-site-pending title="選手サイトの内容を変えましたが、まだ選手の画面には出ていません。押すと「選手に送る」の選手サイトを開きます">選手に未反映 ↗</button></span>';
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-site-pending]') && S.views.share && S.views.share.openSite) S.views.share.openSite();
});
/** 画面に出すメールアドレス。ほかの人のものは管理者にだけ見せる（ほかの人には空） */
const emailText = (email) => (email && (isAdmin() || lc(email) === lc(S.me)) ? email : '');
const userName = (email) => (email === S.me ? '自分' : S.users[email] || (email ? String(email).split('@')[0] : ''));

// ---- コードリスト（コードボタンのまとまり）。どのリストにも入っていないコードは「基本」リスト扱い
const DEFAULT_LIST = 'cl01';
const listOf = (c) => (c && c.listId) || DEFAULT_LIST;
function codeLists() {
  const ls = sorted('codeLists');
  if (!ls.some((l) => l.id === DEFAULT_LIST) && (S.db.codes.some((c) => listOf(c) === DEFAULT_LIST) || !ls.length)) ls.unshift({ id: DEFAULT_LIST, name: '基本', order: -1, virtual: true });
  return ls;
}
const listCodes = (listId) => sorted('codes').filter((c) => listOf(c) === listId);
const listName = (id) => (codeLists().find((l) => l.id === id) || {}).name || '';

// ---- ラベルセット（ラベルのグループのまとまり。モード・試合ごとに切り替える）。セットに入っていないグループは「基本」
const DEFAULT_LSET = 'ls01';
const setOfGroup = (g) => (g && g.setId) || DEFAULT_LSET;
function labelSets() {
  const ls = sorted('labelSets');
  if (!ls.some((l) => l.id === DEFAULT_LSET) && (S.db.labelGroups.some((g) => setOfGroup(g) === DEFAULT_LSET) || !ls.length)) ls.unshift({ id: DEFAULT_LSET, name: '基本', order: -1, virtual: true });
  return ls;
}
const labelSetName = (id) => (labelSets().find((l) => l.id === id) || {}).name || '';
function setOfLabel(l) { const g = l && get('labelGroups', l.groupId); return g ? setOfGroup(g) : DEFAULT_LSET; }
const setGroups = (sid) => sorted('labelGroups').filter((g) => setOfGroup(g) === sid);
const setLabels = (sid) => S.db.labels.filter((l) => setOfLabel(l) === sid);
/** モードごとの既定のラベルセット（設定タブで決める） */
function modeLabelSet(m) {
  const sets = labelSets();
  const d = (get('fr_config', 'analysis') || {})['labelSet_' + m];
  return d && sets.some((s) => s.id === d) ? d : (sets[0] || {}).id || DEFAULT_LSET;
}

// ---- 分析モード（試合ごと・チームで共有）
// フィルムスタディがメインの使い方なので、先頭に置く（ボタンの並びもこの順）
const MODES = { study: 'フィルムスタディ', own: '自チーム映像', scout: 'スカウティング' };
const TEAM_COLORS = { A: '#2A7DE1', B: '#E0457B' };
/**
 * 試合の分析モード。決めていない試合は「フィルムスタディ」（利用者の指定）。
 * ただし、前の版で（モードを決めずに）分析したクリップがある試合は、そのクリップのモードのまま
 */
const MODE_MEMO = new Map();
const gameMode = (g) => {
  if (g && MODES[g.mode]) return g.mode;
  if (!g || !S.db || !S.db.clips) return 'study';
  const n = S.db.clips.length, m = MODE_MEMO.get(g.id);
  if (m && m.n === n) return m.mode;
  const c = S.db.clips.find((x) => x.gameId === g.id && MODES[x.mode]);
  const mode = c ? c.mode : 'study';
  MODE_MEMO.set(g.id, { n, mode });
  return mode;
};

// ---- 登録チーム（設定タブで登録。フィルムスタディ・スカウティングで選ぶ）
const teamsSorted = () => sorted('teams');
const teamById = (id) => (id ? get('teams', id) : null);
/** 試合に設定したチーム名（登録チームを選んでいればその名前。名前を変えるとクリップにも反映） */
function gameTeamName(g, which) {
  if (!g) return '';
  const t = teamById(g[which + 'Id']);
  return t ? t.name : g[which] || '';
}
const TEAM_PALETTE = ['#2A7DE1', '#E0457B', '#1A7F37', '#F08A24', '#7B4FD6', '#0E9AA7', '#C8102E', '#9A7B4F', '#174A86', '#6E6E73'];
function sideColor(g, side) {
  const t = g && teamById(g[side === 'A' ? 'teamAId' : 'teamBId']);
  return (t && t.color) || TEAM_COLORS[side];
}
function gameList(g) {
  const ls = codeLists();
  const id = g && g.codeListId;
  return id && ls.some((l) => l.id === id) ? id : (ls[0] || {}).id || DEFAULT_LIST;
}
/** この試合で使うラベルセット（試合で選んでいればそれ、なければモードの既定） */
function gameLabelSet(g) {
  const id = g && g.labelSetId;
  return id && labelSets().some((s) => s.id === id) ? id : modeLabelSet(gameMode(g));
}
const studyTeams = (g) => ({ A: gameTeamName(g, 'teamA') || 'チームA', B: gameTeamName(g, 'teamB') || 'チームB' });
/** クリップのチーム名（試合に設定したチームから決まるので、試合のチームを選び直すとクリップにも反映される） */
function clipTeam(c) {
  if (!c) return '';
  if (c.side) return studyTeams(game(c.gameId))[c.side] || '';
  if (c.teamId && teamById(c.teamId)) return teamById(c.teamId).name;
  if (c.team) return c.team; // 以前の版で作ったクリップ
  if (c.mode === 'scout') return gameTeamName(game(c.gameId), 'scoutTeam');
  return '';
}
/** モードの説明（一覧に出す短い文） */
function modeText(g) {
  const m = gameMode(g);
  if (m === 'scout') { const n = gameTeamName(g, 'scoutTeam'); return `スカウティング${n ? '：' + n : ''}`; }
  if (m === 'study') { const t = studyTeams(g); return `フィルムスタディ：${t.A} vs ${t.B}`; }
  return '自チーム映像';
}

function clipTitle(c) {
  if (!c) return '';
  if (c.title) return c.title;
  const cd = code(c.codeId);
  const ls = (c.labels || []).map((id) => (label(id) || {}).name).filter(Boolean);
  const r = clipReel(c);
  return [cd ? cd.name : c.side ? clipTeam(c) : r ? reelLabel(r) : 'クリップ', ...ls].join(' ');
}
const clipColor = (c) => (c && c.side && !code(c.codeId) ? sideColor(game(c.gameId), c.side) : (code(c.codeId) || {}).color || (isReelClip(c) ? IG_COLOR : NO_COLOR));

/** チームのフォルダ内の相対パス → このPCのパス */
const teamPath = (rel) => (rel && S.team.dir ? S.team.dir + '/' + rel : '');
const gameRel = (g) => (g && g.video && g.video.state === 'ready' ? g.video.rel || '' : '');

/** 試合映像の再生元: このPCの元ファイル → チームのフォルダ（Google ドライブ） */
function gameSource(g) {
  if (!g) return { url: '', where: '' };
  const L = S.local.games[g.id] || {};
  if (L.proxy && L.proxyOk) return { url: fileUrl(L.proxy), where: 'local' };
  if (L.file && L.fileOk && L.playable !== false) return { url: fileUrl(L.file), where: 'local' };
  // スマホの画面では、選手用の軽い版（720p）があればそれで再生する（早く始まる。時刻は元の映像と同じ）
  if (window.KFR_PHONE && g.shareLite && g.shareLite.state === 'ready') { const u = fileUrl(teamPath(g.shareLite.rel)); if (u) return { url: u, where: 'team' }; }
  const rel = gameRel(g);
  // オフライン: チームのフォルダの映像は、中身がこのMacにあるときだけ
  if (S.offline && !(S.sync[rel] || {}).local) return { url: '', where: '' };
  if (rel && S.present[rel] !== false) return { url: fileUrl(teamPath(rel)), where: 'team' };
  return { url: '', where: '' };
}
const gameUrl = (g) => gameSource(g).url;

/** 再生位置・クォーターなど、自分だけの表示状態（このPCに保存） */
function gamePref(id) { try { return (JSON.parse(localStorage.getItem('kfr.gamePrefs') || '{}')[id]) || {}; } catch (_) { return {}; } }
function setGamePref(id, patch) {
  try {
    const all = JSON.parse(localStorage.getItem('kfr.gamePrefs') || '{}');
    all[id] = Object.assign({}, all[id], patch);
    localStorage.setItem('kfr.gamePrefs', JSON.stringify(all));
  } catch (_) {}
}

/** 書き出し・共有用にクリップの情報を組み立てる（main プロセスへ渡す） */
function clipItems(ids) {
  return ids.map((id) => {
    const c = get('clips', id);
    if (!c) throw new Error('クリップが見つかりません');
    const g = game(c.gameId);
    if (!g) throw new Error('クリップの試合映像が見つかりません');
    return { clipId: c.id, start: c.start, end: c.end, title: clipTitle(c), gameId: g.id, rel: gameRel(g), hasAudio: g.hasAudio !== false };
  });
}

/** 変更を通知（各タブが必要なら再描画する） */
function changed(what) {
  S.dataRev++;
  for (const fn of S.listeners) { try { fn(what); } catch (e) { console.error(e); } }
}
const onChange = (fn) => S.listeners.push(fn);

/*
 * チームのデータ = 全員の「変更記録ファイル」を合成したもの。
 * 項目ごとに一番新しい値を採用する（同じ試合で別の人が別の項目を同時に直しても両方残る）。
 * コード・ラベル・FILM ROOM はコーチ・管理者の記録だけ、メンバーの権限は管理者の記録だけを採用する。
 */
// 合成の決まりは src/merge.js（自動テストと共有）
const { TEAM_COLLS, COACH_ONLY, ADMIN_COLLS, coachRole, lc } = window.KFRMerge;
const TEAM = { team: null, files: {}, mine: '', snap: {}, timer: 0 };
const computeRoles = () => KFRMerge.computeRoles(TEAM.team, TEAM.files);
const mergeTeam = () => KFRMerge.mergeTeam(TEAM.team, TEAM.files, S.me);

/** 比較用（項目の並び・配列の順番に左右されないように） */
function canon(list) {
  return JSON.stringify([...list].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((o) => Object.keys(o).sort().map((k) => [k, o[k]])));
}

function applyMerge(first) {
  const m = mergeTeam();
  S.rejected = m.rejected || [];
  S.users = m.users;
  const ownerWas = S.owner;
  S.owner = m.owner;
  const role = m.roles[S.me] || 'player';
  const roleChanged = role !== S.role;
  S.role = role;
  const changedColls = [];
  for (const c of TEAM_COLLS) {
    const now = canon(m.db[c]);
    if (first || now !== canon(S.db[c] || [])) { S.db[c] = m.db[c]; changedColls.push(c); }
  }
  if (!first) {
    for (const c of changedColls) changed(c);
    if (roleChanged) changed('role');
    if (ownerWas !== S.owner) { changed('members'); ownerChanged(ownerWas); }
    showOverlaps(OVERLAP.check(TEAM.files, get, S.me, TEAM.mine));
  }
}

/** 自分の変更をチームのフォルダの自分のファイルに書く */
function teamWrite(ops) {
  if (!ops.length) return;
  const now = Date.now();
  // 時刻は「今」か「今ある値の時刻 + 1」の新しい方。Mac の時計が遅れていても、見てから直した変更が負けないように（P2-3）
  const patches = ops.map((op) => {
    const k = `${op.coll}/${op.id}`, f = op.del ? { _del: true, ...op.data } : op.data;
    // 公開範囲と「プレーブックに入れて公開した印」は時刻を比べるので、どちらを書くときも両方より新しくする
    const flds = Object.keys(f), pair = op.coll === 'clips' && (f.visibility !== undefined || f.opened !== undefined) ? ['visibility', 'opened'] : [];
    const t = Math.max(now, newestTs(k, [...flds, ...pair]) + 1);
    if (op.old) OVERLAP.note(op.coll, op.id, f, op.old, t, S.offline);
    return { k, f, t };
  });
  sendPatches(patches);
}
/** アプリを閉じる途中か。途中の変更は、書き終わるまで待つ送り方にする（Mac 版だけ） */
let LEAVING = false;
window.addEventListener('beforeunload', () => { LEAVING = true; setTimeout(() => { LEAVING = false; }, 0); }, true);
/** 時刻の決まった変更 [{ k, f, t }] を、自分の記録に書く（権限を変えるときの写しは、元の時刻のまま書く。src/members.js） */
function sendPatches(patches) {
  const mine = TEAM.files[TEAM.mine];
  if (mine) {
    for (const p of patches) {
      const r = mine.rec[p.k] || (mine.rec[p.k] = {});
      for (const [f, v] of Object.entries(p.f)) if (v !== undefined) r[f] = [JSON.parse(JSON.stringify(v)), p.t];
    }
  }
  if (LEAVING && api.teamWriteLast) { api.teamWriteLast(patches); return; }
  const at = Date.now();
  api.teamWrite(patches).then(() => saveBegan(at), (e) => { saveFailed(); toast('チームのフォルダに保存できませんでした: ' + e.message, 'err', 6000); });
}

/** 全員の記録のうち、この項目の一番新しい時刻 */
function newestTs(k, flds) {
  let m = 0;
  for (const d of Object.values(TEAM.files)) {
    const r = d && d.rec && d.rec[k];
    if (!r) continue;
    for (const f of flds) { const e = r[f]; if (Array.isArray(e) && e[1] > m) m = e[1]; }
  }
  return m;
}

function permissionDenied(coll) {
  if (COACH_ONLY.has(coll) && !isCoach()) {
    toast(['playbooks', 'pbBlocks'].includes(coll) ? 'プレーブックを書けるのはコーチ・管理者だけです' : coll === 'plays' ? 'プレーボードを書けるのはコーチ・管理者だけです' : coll === 'panels' ? 'ボタンの配置はコーチ・管理者だけが変えられます' : ['codeLists', 'codes', 'labelSets', 'labels', 'labelGroups'].includes(coll) ? 'コード・ラベルの設定はコーチだけが変更できます'
      : ['sharePages', 'shares', 'playerSite', 'siteItems'].includes(coll) ? '選手に送るのはコーチ・管理者だけができます' : 'FILM ROOM の編集はコーチ・管理者だけができます', 'err', 5000);
    return true;
  }
  if (coll === 'members' && !isAdmin()) { toast('メンバーの権限は管理者だけが変更できます', 'err', 5000); return true; }
  if (ADMIN_COLLS.has(coll) && !isAdmin()) { toast('この設定は管理者だけが変更できます', 'err', 5000); return true; }
  return false;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 変更を記録に書き、画面に知らせる。together の中では、まとめて1回にする */
let BATCH = null;
function written(ops, coll) {
  if (ops.length) S.dataRev++; // silent な変更（ラベルの名前など）でも、選手サイトの中身は変わることがある
  if (BATCH) { BATCH.ops.push(...ops); if (coll) BATCH.colls.add(coll); return; }
  teamWrite(ops);
  if (coll) changed(coll);
}
/** fn の中の put / del を、まとめて1回で書いて1回だけ画面に知らせる（500行の貼り付けを元に戻すときなど、件数が多い操作のため） */
function together(fn) {
  if (BATCH) return fn();
  const b = BATCH = { ops: [], colls: new Set() };
  try { return fn(); } finally {
    BATCH = null;
    teamWrite(b.ops);
    for (const c of b.colls) changed(c);
  }
}

/** 追加/更新。画面はすぐ更新し、記録には変わった項目だけ書く（他の人の同時編集を消さないように） */
function put(coll, items, { silent = false, history = true } = {}) {
  items = Array.isArray(items) ? items : [items];
  if (permissionDenied(coll)) return [];
  const ops = [];
  const out = [];
  for (const it of items) {
    if (!it.id) it.id = rid();
    const i = S.db[coll].findIndex((x) => x.id === it.id);
    const old = i >= 0 ? S.db[coll][i] : null;
    const patch = {};
    for (const [k, v] of Object.entries(it)) {
      if (k === 'id' || v === undefined) continue;
      if (!old || !same(old[k], v)) patch[k] = v;
    }
    if (!old) {
      patch.createdBy = patch.createdBy || S.me; if (!patch.createdAt) patch.createdAt = Date.now();
      if (wasDeleted(coll, it.id)) patch._del = false; // 消したものを「元に戻す」: 削除の印を取り消す
    }
    if (old && Object.keys(patch).length) patch.updatedBy = S.me;
    const merged = Object.assign({}, old, it, patch);
    if (history && Object.keys(patch).length && undoable(coll)) HISTORY.record(coll, it.id, old, merged);
    if (i >= 0) S.db[coll][i] = merged; else S.db[coll].push(merged);
    out.push(merged);
    if (Object.keys(patch).length) ops.push({ coll, id: it.id, data: patch, old });
  }
  written(ops, silent ? '' : coll);
  return out;
}

// ------------------------------------------------------------------ 元に戻す・やり直す（分析・クリップ・プレイリスト・プレーブック・プレーボード共通。src/history.js）
const HISTORY_TABS = ['analyze', 'clips', 'playlists', 'playbook', 'playboard', 'settings']; // ここでした操作だけを覚える
const undoable = (coll) => (['playbooks', 'pbBlocks'].includes(coll) ? S.tab === 'playbook' : coll === 'plays' ? S.tab === 'playboard' : (coll === 'clips' || coll === 'playlists' || KFRHistory.CONFIG.includes(coll)) && HISTORY_TABS.includes(S.tab));
/** 設定での操作は設定でだけ、ほかの画面の操作はほかの画面でだけ戻す（見えていない所が変わらないように） */
const historyHere = (tag) => (tag === 'settings') === (S.tab === 'settings');
const HISTORY = KFRHistory.createHistory({
  get: (coll, id) => get(coll, id),
  put: (coll, it) => put(coll, it),
  del: (coll, ids) => del(coll, ids),
  batch: together,
  tag: () => S.tab,
  joinLabels: (cur, add, drop) => {
    const out = cur.filter((id) => !drop.includes(id));
    for (const id of add) {
      const l = label(id), g = l && get('labelGroups', l.groupId);
      if (!l || out.includes(id) || (g && g.exclusive && out.some((x) => (label(x) || {}).groupId === g.id))) continue; // 「どれか1つ」で、もう別のものを選んでいる
      out.push(id);
    }
    return out;
  },
  canRestore: (coll, it) => coll !== 'clips' || isReelClip(it) || !!game(it.gameId), // 試合が消えたクリップは戻さない（Instagram クリップは gameId が空でも戻す）
});

/** 戻す（back）・やり直す。step は「この操作だけ戻す」とき（知らせの「元に戻す」ボタン） */
function runHistory(back, step) {
  const r = back ? HISTORY.undo(step, historyHere) : HISTORY.redo(historyHere);
  const verb = back ? '元に戻' : 'やり直';
  if (!r) return toast(back ? '元に戻す操作はありません' : 'やり直す操作はありません');
  if (!r.done.length) return toast(`その後に変更があったので、${KFRHistory.describe(r.step)}は${verb}せませんでした`, 'err', 5000);
  // 分析タブ: 戻ってきたクリップが1本なら選ぶ
  const back1 = r.done.filter((c) => c.coll === 'clips' && get('clips', c.id));
  if (S.tab === 'analyze' && back1.length === 1) S.views.analyze.showRestored(back1[0].id);
  toast(`${KFRHistory.describe(r.step)}を${back ? '取り消しました' : 'やり直しました'}`);
}
/** 今の画面で ⌘Z が使えるか（スマホにはキーボードがない） */
const undoKeyHere = () => HISTORY_TABS.includes(S.tab) && !window.KFR_PHONE;
/** 戻し方の文。戻せる削除の知らせ・確認は、すべてこの言い方にそろえる */
const undoHint = () => (undoKeyHere() ? `${comboLabel('Meta+z')} で元に戻せます` : 'すぐ後なら「元に戻す」で戻せます');
/** 「元に戻す」ボタン付きの知らせ（直前の操作の分）。「⌘Z で元に戻せます」はここで付けるので、msg には書かない */
function undoToast(msg, step = HISTORY.commit(), run = () => runHistory(true, step)) {
  toast(step && undoKeyHere() ? `${msg}（${undoHint()}）` : msg, '', 10000, step ? ['元に戻す', run] : null);
}
/**
 * 消す前の確認。⌘Z で戻せるので聞かずに true。選手に見せているものが入っているときだけ確かめる
 * （戻すまでの間に反映すると、選手の画面から消えるため）
 */
async function okToDelete(coll, ids, title, body = '', must = false) { // must: 選手に見せていなくても確かめる（消せないものが混ざっているとき）
  const n = KFRSite.shownToPlayers(S.db, coll, ids).length;
  if (!n && !must) return true;
  if (!n) return confirmBox(title, `${body}${undoHint()}。`);
  const which = ids.length > 1 ? `うち${n}${coll === 'clips' ? '本' : '件'}は、` : '';
  return confirmBox(title, `${which}選手に見せる設定になっています。次に選手に反映すると、選手の画面からも消えます。${body}${undoHint()}。`);
}
/** ⌘Z・⌘⇧Z なら実行して true */
function historyKey(e) {
  const c = comboOf(e);
  if ((c !== 'Meta+z' && c !== 'Meta+Shift+z') || !HISTORY_TABS.includes(S.tab)) return false;
  e.preventDefault();
  if (!document.querySelector('.pop')) runHistory(c === 'Meta+z'); // ラベルの欄などを開いている間は何もしない
  return true;
}

/** 前に削除の印が付いた記録か（元に戻すとき、印を取り消す必要がある） */
function wasDeleted(coll, id) {
  const k = `${coll}/${id}`;
  return Object.values(TEAM.files).some((d) => d && d.rec && d.rec[k] && Array.isArray(d.rec[k]._del) && d.rec[k]._del[0]);
}

/** 消してよいか。クリップ・プレイリスト・共有した絞り込みは作った人かコーチ・管理者（クリップはその試合を追加した人も）。決まりは src/merge.js と同じ */
function canDelete(coll, it) {
  if (!it) return false;
  if (!['clips', 'playlists', 'filters'].includes(coll)) return true;
  if (isCoach() || lc(it.createdBy) === S.me) return true;
  return coll === 'clips' && lc((game(it.gameId) || {}).createdBy) === S.me;
}
/** 選んだクリップのうち、何本に効くか（op: del / vis / export。決まりは src/bulkplan.js） */
const bulkPlan = (op, ids) => KFRBulkPlan.plan(op, ids, { get: (id) => get('clips', id), me: S.me, canDelete: (c) => canDelete('clips', c), isReel: isReelClip });
/** 消せるものだけに絞る。他の人が作ったものが混ざっていたら知らせる */
function deletable(coll, ids) {
  const ok = ids.filter((id) => canDelete(coll, get(coll, id)));
  const n = ids.length - ok.length;
  if (n) {
    const what = coll === 'playlists' ? 'プレイリスト' : 'クリップ';
    toast(ok.length ? `他の人が作った${what} ${n}${coll === 'playlists' ? '件' : '本'}は削除できないので、残します（作った人とコーチ・管理者だけが削除できます）`
      : `他の人が作った${what}は削除できません（作った人とコーチ・管理者だけが削除できます）`, 'err', 6000);
  }
  return ok;
}

function del(coll, ids) {
  if (permissionDenied(coll)) return;
  if (['clips', 'playlists', 'filters'].includes(coll)) ids = ids.filter((id) => canDelete(coll, get(coll, id)));
  if (!ids.length) return;
  const set = new Set(ids);
  const ops = ids.map((id) => ({ coll, id, del: true }));
  const upd = (c, id, data) => ops.push({ coll: c, id, data });
  const keep = undoable(coll); // 試合の削除は覚えない（「最近削除した試合」から戻す。restoreGame）
  if (keep) for (const x of S.db[coll]) if (set.has(x.id)) HISTORY.record(coll, x.id, x, null);
  S.db[coll] = S.db[coll].filter((x) => !set.has(x.id));
  let goneClips = coll === 'clips' ? set : null;
  if (coll === 'games') {
    goneClips = new Set(S.db.clips.filter((c) => set.has(c.gameId)).map((c) => c.id));
    for (const id of goneClips) ops.push({ coll: 'clips', id, del: true });
    S.db.clips = S.db.clips.filter((c) => !goneClips.has(c.id));
  }
  if (goneClips) {
    for (const p of S.db.playlists) {
      const items = (p.items || []).filter((id) => !goneClips.has(id));
      if (items.length !== (p.items || []).length) {
        if (coll === 'games') for (const op of ops) if (op.coll === 'games') ((op.data = op.data || { gone: {} }).gone)[p.id] = p.items; // 試合を戻すとき、プレイリストの元の位置に戻すため
        if (keep) HISTORY.record('playlists', p.id, p, { ...p, items }); p.items = items; upd('playlists', p.id, { items }); }
    }
  }
  if (coll === 'labels') {
    for (const c of S.db.clips) {
      if (c.labels && c.labels.some((id) => set.has(id))) { if (keep) HISTORY.record('clips', c.id, c, { ...c, labels: c.labels.filter((id) => !set.has(id)) }); c.labels = c.labels.filter((id) => !set.has(id)); upd('clips', c.id, { labels: c.labels }); }
    }
  }
  if (coll === 'labelGroups') for (const l of S.db.labels) if (set.has(l.groupId)) { if (keep) HISTORY.record('labels', l.id, l, { ...l, groupId: '' }); l.groupId = ''; upd('labels', l.id, { groupId: '' }); }
  written(ops, coll);
}

/** 「最近削除した試合」から記録を戻す（x: KFRMerge.deletedGames の1件）。試合・一緒に消えたクリップの削除の印を取り消し、プレイリストに入れ直す */
function restoreGame(x) {
  const undel = (coll, id, data) => ({ coll, id, data: { _del: false, ...data } });
  const back = new Set(x.clips);
  const ops = [undel('games', x.id, { gone: null }), ...x.clips.map((id) => undel('clips', id))];
  for (const p of S.db.playlists) {
    const cur = p.items || [];
    const prev = x.gone[p.id] || (p.rows || []).flatMap((r) => r.items || []); // 前の版で消した試合は、行に残っている並びから
    const items = KFRMerge.reinsert(cur, prev, prev.filter((id) => back.has(id)));
    if (items.length !== cur.length) ops.push({ coll: 'playlists', id: p.id, data: { items } });
  }
  teamWrite(ops);
  applyMerge(false);
}

// ------------------------------------------------------------------ 同じ所を2人で直したときの知らせ（src/overlap.js）
const OVERLAP = KFROverlap.createOverlap({
  gone: (id) => !get('clips', id) && wasDeleted('clips', id),
  rebase: (e, cur) => (e.coll === 'panels' && e.f === 'items' ? KFRPadCore.withoutMine(e.old || [], e.v || [], cur || []) : null), // ボタンの配置は、自分の変更が残っていれば知らせない
});
const overlapName = (h) => {
  if (h.coll === 'pbBlocks') {
    const b = get('pbBlocks', h.id);
    if (b && b.text) return String(b.text).slice(0, 24);
    const bk = b && get('playbooks', b.bookId);
    if (bk && bk.name) return bk.name;
  }
  return auditItemName(`${h.coll}/${h.id}`);
};
function showOverlaps(hits) {
  if (!hits.length) return;
  const h = hits[0];
  const actor = h.sameUser ? '別の端末' : `${userName(h.by)}さん`;
  toast(hits.length > 1 ? `ほかの人や別の端末でも同じ所を直したので、${hits.length}件がそちらの内容になりました`
    : `${actor}でも${COLL_NAME[h.coll]}「${overlapName(h)}」の${KFROverlap.fieldNames(h)}を直したので、${actor}の内容になりました`, '', 20000, ['見くらべる', () => openOverlaps(hits)]);
}
async function openOverlaps(hits) {
  for (const h of hits) {
    const cur = get(h.coll, h.id); if (!cur) continue;
    const who = h.sameUser ? '別の端末' : `${esc(userName(h.by))}さん`, pads = h.coll === 'panels' && h.fields.includes('items'), order = h.coll === 'playlists' && h.mine.items;
    const texts = h.fields.filter((f) => typeof h.mine[f] === 'string');
    const box = (title, v) => `<div class="fld"><span>${title}</span><div class="ovl">${esc(v || '（空）').replace(/\n/g, '<br>')}</div></div>`;
    const r = await modal(`${COLL_NAME[h.coll]}「${overlapName(h)}」`, `<p>${who}${h.sameUser ? 'で' : 'も'}、ほぼ同時に${KFROverlap.fieldNames(h)}を直しました。今は${who}の内容です。</p>
      ${texts.map((f) => box('自分の内容', h.mine[f]) + box(`${who}の内容（今）`, cur[f])).join('')}
      ${pads ? '<p class="muted small">「両方の変更を入れる」を押すと、自分が動かしたボタンだけを今の配置に入れます。同じボタンは自分の方になります。</p>' : ''}
      ${order ? `<p class="muted small">並びを自分のものに戻しても、${who}が足したクリップは残します。</p>` : ''}`,
    [['cancel', 'このままにする', 'sec'], ['ok', pads ? '両方の変更を入れる' : '自分の内容に戻す', '']], { width: 520 });
    const now = get(h.coll, h.id);
    if (r.act !== 'ok' || !now) continue;
    const p = OVERLAP.back(h, now);
    if (pads) p.items = KFRPadCore.mergeItems(h.old.items || [], h.mine.items, now.items || []);
    put(h.coll, { id: h.id, ...p });
    toast(pads ? '両方の変更を入れました' : '自分の内容に戻しました');
  }
}

/** チームのデータを読み込み、他の人の変更（Google ドライブの同期で届く）を受け取る */
function startSync(data, onFirstLoad) {
  TEAM.team = data.team;
  TEAM.files = data.files || {};
  TEAM.mine = data.mine;
  applyMerge(true);
  setHealth(data.health || null);
  api.on('team:health', setHealth);
  api.on('team:changed', ({ file, data: d, self, team }) => {
    if (team) { TEAM.team = team; applyMerge(false); return changed('sync'); } // 管理者が引き継がれた（チーム.json が変わった）
    if (file === TEAM.mine && !self) return; // self: 同じブラウザの別のタブでの自分の変更（ウェブ版）
    if (d) TEAM.files[file] = d; else delete TEAM.files[file];
    if (!self) S.receivedAt = Date.now(); // ほかの人の変更が届いた時刻（保存の状態の鮮度表示）
    clearTimeout(TEAM.timer);
    TEAM.timer = setTimeout(() => { applyMerge(false); changed('sync'); renderSaveState(); }, 150);
  });
  if (onFirstLoad) onFirstLoad();
}
// 別の端末やウィンドウから戻った直後に、最新の内容をすぐ取り込む（4秒以内は繰り返さない）
let lastFocusRefresh = 0;
window.addEventListener('focus', () => {
  if (!TEAM.team || !api.teamRefresh || Date.now() - lastFocusRefresh < 4000) return;
  lastFocusRefresh = Date.now();
  api.teamRefresh().catch(() => {});
});

function setSetting(patch) {
  Object.assign(S.db.settings, patch);
  api.settings(patch).catch((e) => toast(HERE + 'の設定を保存できませんでした: ' + e.message, 'err', 8000));
}

function setLocal(id, view) {
  if (view) S.local.games[id] = view; else delete S.local.games[id];
}

/** ラベルを付け外し（排他グループなら同じグループの他ラベルを外す） */
function toggleLabel(c, labelId, force) {
  const l = label(labelId);
  if (!l) return c;
  let set = new Set(c.labels || []);
  const on = force !== undefined ? force : !set.has(labelId);
  if (on) {
    const g = get('labelGroups', l.groupId);
    if (g && g.exclusive) for (const id of [...set]) if ((label(id) || {}).groupId === g.id) set.delete(id);
    set.add(labelId);
  } else set.delete(labelId);
  return { ...c, labels: [...set], updatedAt: Date.now() };
}


// ------------------------------------------------------------------ キー操作（PlayCut と同じ割り当て。設定で変更できる）

/** 変更できる操作と初期値（このPCの設定 keymap に保存。キーも速さ・秒数も各自で変えられる） */
// 初期設定（2026-12-12 利用者の指定で刷新）: A/F 押し続けで早戻し・早送り、S/D 押し続けでスロー戻し・スロー送り、Z/V 5秒、Space 再生・停止（固定）。
// 書いていないものは残すかを見直して: ←/→ スロー（前からの操作）、⌘←/→ 6倍・⌥←/→ 10倍（長い試合を大きく動かす）、⇧←/→ 1秒、⇧Z/⇧V 10秒。
// 前の版の 3倍（⌘←/→）は A/F と同じなのでなくし、⌘←/→ を 6倍にした。
// ver2: 倍速の操作は押している間だけ（短く押しても秒数はとばない）。全画面 ⇧F・音を消す ⇧M を足した（key の1つだけの操作）。
// 押している間・離したとき（2026-12-26 利用者の指定）: 倍速は離すとその場で止まる（再生中に押しても）。秒数の移動と再生・停止は、押し続けても1回だけ。
const KEY_ACTIONS = [
  { id: 'fast', speed: 3, back: 'a', fwd: 'f', name: '早戻し / 早送り' },
  { id: 'slow', speed: 0.5, back: 's', fwd: 'd', name: 'スロー戻し / スロー送り' },
  { id: 'seek5', sec: 5, back: 'z', fwd: 'v', name: '5秒 戻し / 送り' },
  { id: 'shuttle05', speed: 0.5, back: 'ArrowLeft', fwd: 'ArrowRight', name: 'スロー（矢印）' },
  { id: 'shuttle6', speed: 6, back: 'Meta+ArrowLeft', fwd: 'Meta+ArrowRight', name: '6倍で早戻し / 早送り' },
  { id: 'shuttle10', speed: 10, back: 'Alt+ArrowLeft', fwd: 'Alt+ArrowRight', name: '10倍で早戻し / 早送り' },
  { id: 'seek1', sec: 1, back: 'Shift+ArrowLeft', fwd: 'Shift+ArrowRight', name: '1秒 戻し / 送り' },
  { id: 'seek10', sec: 10, back: 'Shift+z', fwd: 'Shift+v', name: '10秒 戻し / 送り' },
  { id: 'fullscreen', key: 'Shift+f', name: '全画面（もう一度押すと戻る）' },
  { id: 'mute', key: 'Shift+m', name: '音を消す / 出す' },
];
const SPEED_RANGE = [0.1, 16];
const SEC_RANGE = [0.1, 600];
/** 操作の説明（速さ・秒数から作る） */
function keyActionLabel(a) {
  if ('key' in a) return a.name;
  if (a.speed) return `${a.speed}倍（押している間${a.speed < 1 ? 'スロー' : '早送り・早戻し'}）`;
  return `${a.sec}秒 戻し / 送り`;
}
function keymap() {
  const saved = ((S.db && S.db.settings) || S.localSettings || {}).keymap || {};
  return KEY_ACTIONS.map((a) => {
    const s = saved[a.id] || {};
    const o = 'key' in a ? { ...a, key: s.key ?? a.key } : { ...a, back: s.back ?? a.back, fwd: s.fwd ?? a.fwd };
    if (a.speed && +s.speed > 0) o.speed = clamp(+s.speed, ...SPEED_RANGE);
    if (a.sec && +s.sec > 0) o.sec = clamp(+s.sec, ...SEC_RANGE);
    o.label = keyActionLabel(o);
    return o;
  });
}
/** ウェブ版を Windows などで使うとき: Ctrl を ⌘ の代わりにする */
const CTRL_IS_CMD = !!window.KFR_WEB && !/Mac|iPad|iPhone/.test(navigator.platform || '');
const cmdKey = (e) => e.metaKey || (CTRL_IS_CMD && e.ctrlKey);
// 画面の文は Mac の書き方（⌘）で書いてある。Windows では、表示するときにまとめて Ctrl の書き方に直す
const cmdText = (s) => s.replace(/⌘⇧/g, 'Ctrl+Shift+').replace(/⌘⌥/g, 'Ctrl+Alt+').replace(/⌘ ?/g, 'Ctrl+').replace(/⌥/g, 'Alt+').replace(/Ctrl\+(?=押|を|キー)/g, 'Ctrl ');
if (CTRL_IS_CMD) {
  const fix = (n) => {
    if (n.nodeType === 3) { if (/[⌘⌥]/.test(n.data) && !(n.parentElement && n.parentElement.closest('textarea, script, style'))) n.data = cmdText(n.data); return; }
    if (n.nodeType !== 1) return;
    if (/[⌘⌥]/.test(n.getAttribute('title') || '')) n.setAttribute('title', cmdText(n.getAttribute('title')));
    for (const c of n.childNodes) fix(c);
  };
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'childList') m.addedNodes.forEach(fix);
      else if (m.type === 'characterData') fix(m.target);
      else if (/[⌘⌥]/.test(m.target.getAttribute('title') || '')) m.target.setAttribute('title', cmdText(m.target.getAttribute('title')));
    }
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['title'] });
  document.addEventListener('DOMContentLoaded', () => fix(document.body));
}
/** キーボードイベント → "Meta+Shift+ArrowLeft" のような文字列 */
function comboOf(e) {
  const k = keyName(e);
  if (['Meta', 'Shift', 'Alt', 'Control'].includes(k)) return '';
  if (CTRL_IS_CMD && e.ctrlKey) return ['Meta', e.altKey && 'Alt', e.shiftKey && 'Shift', k].filter(Boolean).join('+');
  return [e.metaKey && 'Meta', e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', k].filter(Boolean).join('+');
}
const KEY_SYMBOL = { Meta: CTRL_IS_CMD ? 'Ctrl+' : '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', ' ': 'Space', Enter: 'Return', Backspace: '⌫', Delete: 'Del', Tab: 'Tab', Escape: 'Esc' };
function comboLabel(c) { return c ? c.split('+').map((p) => KEY_SYMBOL[p] || p.toUpperCase()).join('') : '（なし）'; }

/** 押している間だけ、速く（ゆっくり）進める／戻す（離すとその場で止まる。短く押しても秒数はとばない） */
const SHUTTLE = { on: null };
function startShuttle(P, speed, dir, key, keepRange = false) {
  stopShuttle();
  const st = { P, speed, dir, key, rate: P.v.playbackRate, raf: 0, last: performance.now() };
  SHUTTLE.on = st;
  // 押したらすぐ速さを変えて再生（戻すときはコマを戻し続ける）。離したら止めて、速さだけ元に戻す（次の再生はいつもの速さ）
  if (!keepRange && P.clearRange) P.clearRange();
  if (P.showHud) P.showHud(`<b>${dir > 0 ? '▶▶' : '◀◀'}</b> ${speed}x`, 0);
  if (dir > 0) { P.v.playbackRate = clamp(speed, 0.0625, 16); P.play(); }
  else {
    P.pause();
    const loop = (now) => { if (SHUTTLE.on !== st) return; const dt = (now - st.last) / 1000; st.last = now; P.scrubBy(-speed * dt); st.raf = requestAnimationFrame(loop); };
    st.raf = requestAnimationFrame(loop);
  }
}
function stopShuttle(key) {
  const st = SHUTTLE.on;
  if (!st || (key && st.key !== key)) return;
  SHUTTLE.on = null;
  cancelAnimationFrame(st.raf);
  const P = st.P;
  if (P.hideHud) P.hideHud();
  P.pause();
  P.v.playbackRate = st.rate;
}
/** キーを離したとき（ボタンの別ウィンドウ src/pads.js からも呼ぶ） */
function shuttleKeyUp(e) { if (SHUTTLE.on) { const k = keyName(e); if (k === SHUTTLE.on.key || ['Meta', 'Alt', 'Shift', 'Control'].includes(k)) stopShuttle(); } }
document.addEventListener('keyup', shuttleKeyUp);
window.addEventListener('blur', () => stopShuttle());

/**
 * 映像プレイヤーの共通キー操作。処理したら true。
 *  Space / ↑ / ↓: 再生・一時停止 ／ , .: 微小シーク（ほぼコマ送り）／ 設定のキー: 0.5/3/6/10倍速（押している間。離すと止まる）・1秒・5秒・10秒（1回押すごとに1回）・全画面・音を消す
 */
function handlePlayerKey(e, P, { onToggle, keepRange = false } = {}) {
  if (!P) return false;
  const c = comboOf(e);
  if (!c) return false;
  const mute = keymap().find((a) => a.id === 'mute');
  if (mute && mute.key && c === mute.key) { e.preventDefault(); if (!e.repeat) P.toggleMute(); return true; } // 映像を開く前でも音の設定は変えられる
  if (!P.v.getAttribute('src')) return false;
  if (c === ' ' || c === 'ArrowUp' || c === 'ArrowDown') { e.preventDefault(); if (!e.repeat) onToggle ? onToggle() : P.toggle(); return true; }
  if (c === ',' || c === '.') { e.preventDefault(); if (!keepRange && P.clearRange) P.clearRange(); P.step(c === ',' ? -1 : 1); return true; }
  for (const a of keymap()) {
    if ('key' in a) {
      if (c !== a.key) continue;
      e.preventDefault();
      if (!e.repeat && a.id === 'fullscreen') P.toggleFullscreen();
      return true;
    }
    const dir = c === a.fwd ? 1 : c === a.back ? -1 : 0;
    if (!dir) continue;
    e.preventDefault();
    if (a.speed) { if (!e.repeat) startShuttle(P, a.speed, dir, keyName(e), keepRange); }
    else if (!e.repeat) { if (!keepRange && P.clearRange) P.clearRange(); P.skip(dir * a.sec); }
    return true;
  }
  return false;
}
/** このキーがプレイヤー操作に割り当てられているか（コード・ラベルのキーとの重なりの確認用） */
const playerKeyUse = (k) => { k = String(k || '').toLowerCase(); if (!k) return ''; const a = keymap().find((x) => x.back === k || x.fwd === k || x.key === k); return a ? a.label : ''; };

// ------------------------------------------------------------------ 映像の同期状態

/** このPCでの状態の短い説明 */
function syncLabel(g) {
  const v = (g && g.video) || {};
  if (v.state === 'copying') return { cls: 'warn', text: 'チームのフォルダに準備中' };
  if (v.state === 'failed') return { cls: 'err', text: 'エラー' };
  const st = S.sync[v.rel];
  if (S.offline) return gameSource(g).url ? { cls: 'ok', text: 'オフラインで使えます' } : { cls: 'warn', text: 'オフラインでは使えません' };
  if (!v.rel || !st) return { cls: 'sub', text: '確認中…' };
  if (!st.exists) return { cls: 'warn', text: `${HERE}に未着（同期待ち）` };
  if (g.uploadedBy === S.me && !st.uploaded) return { cls: 'warn', text: 'Google ドライブへアップロード中' };
  if (st.local) return { cls: 'ok', text: `${HERE}に保存済み` };
  if (window.KFR_WEB) return { cls: 'ok', text: '再生できます' };
  return { cls: '', text: `クラウド（${HERE}に${st.cachedPct}%）` };
}
/** メンバーごとの状態（各自のアプリが自分のファイルに書いたもの）。まだ書いていない人も「未確認」として入れる */
const memberSync = (g) => KFRMerge.syncOf(TEAM.files, Object.fromEntries(Object.entries(S.users).filter(([e]) => !isOut(e))), g.id).map((m) => (m.email === S.me ? { ...m, name: '自分' } : m));
const SYNC_TEXT = { local: '保存済み', cloud: 'クラウドで再生可', missing: '未着', uploading: 'アップロード中', '': '未確認' };
function memberSyncText(g) {
  const ms = memberSync(g);
  if (!ms.some((m) => m.s)) return { short: '', title: '' }; // まだだれの状態も分からない
  const ok = ms.filter((m) => m.s === 'local' || m.s === 'cloud').length;
  const unseen = ms.filter((m) => !m.s).length;
  const head = unseen ? `${ok}/${ms.length}人に届いています（未確認 ${unseen}人）` : `${ok}/${ms.length}人に届いています`;
  const note = '（分母はこれまでにアプリを開いたメンバー全員。未確認＝この試合の追加後にまだアプリを開いていない人）';
  return { short: head, title: ms.map((m) => `${m.name}: ${SYNC_TEXT[m.s] || m.s}`).join('\n') + '\n' + note, all: ok === ms.length };
}

// ------------------------------------------------------------------ テーマ・表示の切り替え

/** テーマ: system（デバイスに合わせる）/ light / dark。main 側の nativeTheme と連動し、system のときは macOS の設定に追従 */
const darkMQ = matchMedia('(prefers-color-scheme: dark)');
function themePref() { return ((S.db && S.db.settings) || S.localSettings || {}).theme || 'dark'; }
function applyTheme() {
  const pref = themePref();
  const dark = pref === 'system' ? darkMQ.matches : pref === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const bar = document.querySelector('meta[name="theme-color"]'); if (bar) bar.content = dark ? '#0A0E19' : cssVar('--bg') || '#F4F6FA';
  S.themeRev = (S.themeRev || 0) + 1;
}
async function setTheme(theme) {
  if (S.db && S.db.settings) S.db.settings.theme = theme;
  if (S.localSettings) S.localSettings.theme = theme;
  try { await api.setTheme(theme); } catch (_) {}
  applyTheme();
}
darkMQ.addEventListener('change', applyTheme);

/** 画面の CSS 変数の値（キャンバスに描くとき用） */
function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

/** 一覧の表示（カード / リスト）。このPCに保存 */
const VIEW_DEFAULT = { library: 'list', clips: 'list', playlist: 'list' };
function viewMode(key) { try { return localStorage.getItem('kfr.view.' + key) || VIEW_DEFAULT[key] || 'grid'; } catch (_) { return VIEW_DEFAULT[key] || 'grid'; } }
function setViewMode(key, v) { try { localStorage.setItem('kfr.view.' + key, v); } catch (_) {} }
/** 切り替え・トグルの「選択中」を、見た目（.on）と読み上げ（aria-pressed）の両方に付ける */
const pressBtn = (b, on) => { if (!b) return; b.classList.toggle('on', !!on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); };
/** 切り替えボタンの「選択中」表示を合わせる */
function syncViewToggle(root, key) { const v = viewMode(key); $$(`[data-vtog="${key}"] button`, root).forEach((b) => pressBtn(b, b.dataset.v === v)); }
function viewToggle(key) {
  const v = viewMode(key);
  return `<div class="seg sm vtog" data-vtog="${key}" title="表示の切り替え"><button data-v="grid" class="${v === 'grid' ? 'on' : ''}" aria-pressed="${v === 'grid'}" title="カード表示">▦ カード</button><button data-v="list" class="${v === 'list' ? 'on' : ''}" aria-pressed="${v === 'list'}" title="リスト表示">☰ リスト</button></div>`;
}

// ------------------------------------------------------------------ UI 小物

function toast(msg, kind = '', ms = 3200, action = null) {
  // エラーは長めに出す（通常 3.2 秒。読み上げでも気づけるように）。成功（ok）も少し長め
  if (kind === 'err') ms = Math.max(ms, 8000);
  if (kind === 'ok') ms = Math.max(ms, 6000);
  const t = document.createElement('div');
  t.className = 'toast ' + kind;
  t.setAttribute('role', kind === 'err' ? 'alert' : 'status');
  t.setAttribute('aria-live', kind === 'err' ? 'assertive' : 'polite');
  t.textContent = (kind === 'ok' ? '✓ ' : '') + msg;
  if (action) { // [ボタンの文字, 押したときの処理]（例: 元に戻す）
    const b = document.createElement('button');
    b.className = 'toast-act'; b.textContent = action[0];
    b.addEventListener('click', () => { t.remove(); action[1](); });
    t.appendChild(b);
  }
  $('#toasts').appendChild(t);
  setTimeout(() => t.classList.add('out'), ms);
  setTimeout(() => t.remove(), ms + 400);
}

/** モーダル。content は HTML。ボタンは data-act を持つ要素。resolve(act, root) */
function modal(title, content, buttons = [['cancel', 'キャンセル', 'sec'], ['ok', 'OK', '']], { width = 460, onOpen, beforeClose } = {}) {
  return new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.className = 'ov';
    const back = document.activeElement; // 閉じたらフォーカスを戻す
    ov.innerHTML = `<div class="dlg" role="dialog" aria-modal="true" aria-label="${esc(title)}" style="width:min(${width}px,92vw)">
      <div class="dlg-h"><h3>${esc(title)}</h3></div>
      <div class="dlg-b">${content}</div>
      <div class="dlg-f">${buttons.map(([a, l, k]) => `<button class="btn ${k || ''}" data-act="${a}">${esc(l)}</button>`).join('')}</div></div>`;
    let closing = false;
    const done = async (act) => {
      if (closing) return;
      closing = true;
      if (beforeClose) {
        try {
          if (!(await beforeClose(act, ov))) { closing = false; return; }
        } catch (_) { closing = false; return; }
      }
      ov.remove(); document.removeEventListener('keydown', onKey, true); document.removeEventListener('keyup', onKeyUp, true); resolve({ act, root: ov });
      if (back && back.isConnected && back !== document.body && back.focus && !$('.ov')) try { back.focus({ preventScroll: true }); } catch (_) {}
    };
    const last = buttons[buttons.length - 1];
    const onKey = (e) => {
      if (!ov.isConnected || ov !== $$('.ov').pop()) return; // いちばん上のモーダルだけ
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); done('cancel'); }
      if (e.key === ' ') { // Space は再生・停止だけ。モーダルの中でもボタンは押さない（文字の欄では空白）
        if (!isTextField(e.target)) { e.preventDefault(); e.stopPropagation(); }
        return;
      }
      if (e.key === 'Tab') { // モーダルの中だけは、入力欄・選択欄・ボタンの全部を Tab で回れる（画面のボタン間は今までどおり移らない）
        e.preventDefault(); e.stopPropagation();
        const fs = $$('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])', ov)
          .filter((x) => x.type !== 'hidden' && x.offsetParent !== null);
        if (!fs.length) return;
        const i = fs.indexOf(document.activeElement);
        const n = e.shiftKey ? (i <= 0 ? fs.length - 1 : i - 1) : (i < 0 || i === fs.length - 1 ? 0 : i + 1);
        fs[n].focus();
        return;
      }
      if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA' && !e.isComposing && e.keyCode !== 229) {
        e.stopPropagation();
        if (e.target.tagName === 'BUTTON' && ov.contains(e.target)) return; // フォーカスのあるボタンをそのまま押す
        e.preventDefault();
        if ((last[2] || '').includes('danger')) return; // 削除などは Enter だけでは実行しない（ボタンを押す）
        done(last[0]);
      }
    };
    const onKeyUp = (e) => { if (e.key === ' ' && ov.isConnected && ov === $$('.ov').pop() && !isTextField(e.target)) { e.preventDefault(); e.stopPropagation(); } };
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) done('cancel'); });
    ov.addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b && ov.contains(b)) { const vals = collect(ov); ov._vals = vals; done(b.dataset.act); } });
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('keyup', onKeyUp, true);
    $('#layer').appendChild(ov);
    const f = ov.querySelector('input:not([type=hidden]),textarea,select');
    // 入力欄があればそこへ。なければ決定のボタンへ（削除などはキャンセル側へ。Enter だけで実行しないように）
    if (f) setTimeout(() => { f.focus(); if (f.select) f.select(); }, 30);
    else setTimeout(() => { const bs = $$('.dlg-f [data-act]', ov); const b = (last[2] || '').includes('danger') ? bs[0] : bs[bs.length - 1]; if (b) b.focus({ preventScroll: true }); }, 30);
    if (onOpen) onOpen(ov);
  }).then(({ act, root }) => ({ act, vals: root._vals || collect(root) }));
}

/** モーダル内の name 付き入力値を集める */
function collect(root) {
  const o = {};
  for (const el of root.querySelectorAll('[name]')) {
    if (el.type === 'checkbox') o[el.name] = el.checked;
    else if (el.type === 'radio') { if (el.checked) o[el.name] = el.value; }
    else if (el.type === 'number') o[el.name] = parseFloat(el.value);
    else o[el.name] = el.value;
  }
  return o;
}

/**
 * 重い映像（画面録画・4K・60コマなど）があれば「軽くして入れますか？」と聞く（src/lighten.js）。
 * items: probeGames の added。軽くするものは it.info.lite = true にする。
 * 返り値: true（進める）／false（やめる）。重いものがなければ聞かずに true
 */
async function askLighten(items) {
  if (!window.KFRLighten || !items.length) return true;
  const web = !!window.KFR_WEB;
  const s = KFRLighten.summarize(items.map((it) => it.info), web);
  if (!s.heavy.length) return true;
  const rows = items.filter((it) => s.heavy.includes(it.info)).slice(0, 6)
    .map((it) => `<li>${esc(it.title)}<span class="muted small">（${esc(KFRLighten.describe(it.info))}・${fmtSize(it.info.size)} → 約${fmtSize(KFRLighten.estimateBytes(it.info))}）</span></li>`).join('');
  const more = s.heavy.length > 6 ? `<li class="muted small">ほか ${s.heavy.length - 6}本</li>` : '';
  const mins = Math.max(1, Math.round(s.seconds / 60));
  const r = await modal('重い映像を軽くしてから入れますか？', `
    <p>画面の録画・4K・60コマのような重い映像が <b>${s.heavy.length}本</b> あります。</p>
    <ul class="small" style="margin:6px 0 10px 1.2em;padding:0">${rows}${more}</ul>
    <p>合計 <b>${fmtSize(s.before)} → 約${fmtSize(s.after)}</b>（1080p・30コマにします。変換の目安 約${mins}分）</p>
    <p class="small" style="margin:10px 0 4px"><b>よい点</b></p>
    <ul class="small" style="margin:0 0 8px 1.2em;padding:0">
      <li>Google ドライブへ送る時間・共有ドライブの容量が少なくて済みます</li>
      <li>選手のスマホやほかのメンバーの端末で、読み込みが速くなります</li>
    </ul>
    <p class="small" style="margin:10px 0 4px"><b>気をつけること</b></p>
    <ul class="small" style="margin:0 0 8px 1.2em;padding:0">
      <li>${web ? 'ブラウザの中で変換するので時間がかかります。<b>終わるまでこの画面を開いたまま</b>にしてください（iPad・スマホは画面を消すと止まります）' : '変換に時間がかかります（送る量が減るので、多くの場合は全体では早く終わります）'}</li>
      <li>スコア表示などの細かい文字が少しぼやけます。60コマの映像は30コマになり、速い動きのコマ送りが少し粗くなります</li>
      <li>チームのフォルダには軽くした映像だけが入ります（元の画質には戻せません。元のファイルは${web ? 'この端末' : 'このMac'}に残ります）</li>
    </ul>
    <p class="muted small">普通の試合映像（1080p・30コマ）は聞かずにそのまま入れます。</p>`,
  [['cancel', 'やめる', 'sec'], ['asis', 'そのまま入れる', 'sec'], ['lite', '軽くして入れる', '']], { width: 560 });
  if (r.act === 'lite') { for (const i of s.heavy) i.lite = true; return true; }
  return r.act === 'asis';
}

async function confirmBox(title, body, okLabel = '削除する', kind = 'danger') {
  const r = await modal(title, `<p class="muted">${esc(body)}</p>`, [['cancel', 'キャンセル', 'sec'], ['ok', okLabel, kind]]);
  return r.act === 'ok';
}

/**
 * 削除した試合・クリップの映像ファイルを、チームのフォルダから片付ける（Google ドライブのゴミ箱へ）。
 * 移せなかったときは、閉じるまで消えない画面で知らせる。移せたら true
 */
async function removeTeamFiles(rels) {
  // 残ったファイル名: Mac 版は返り値で、ウェブ版はエラーで届く（Mac 版のエラーは、画面に届くまでに名前が落ちる）
  let failed;
  try { failed = ((await api.teamRemove(rels)) || {}).failed || []; } catch (e) { failed = e.failed || rels; }
  if (!failed.length) return true;
  const names = failed.map((r) => `<li>${esc(r)}</li>`).join('');
  await modal('映像ファイルが残っています', `<p>画面からは削除しましたが、次のファイルを Google ドライブのゴミ箱に移せませんでした。</p>
    <ul class="small">${names}</ul>
    <p class="muted small">チームのフォルダで消す権限がないか、インターネットや Google ドライブがうまく動いていない可能性があります。管理者に、Google ドライブでこのファイルをゴミ箱に移すよう伝えてください。</p>`,
    [['ok', '閉じる', '']], { width: 520 });
  return false;
}

async function promptBox(title, labelText, value = '') {
  const r = await modal(title, `<label class="fld"><span>${esc(labelText)}</span><input type="text" name="v" value="${esc(value)}"></label>`);
  return r.act === 'ok' ? String(r.vals.v || '').trim() : null;
}

/** 読み上げの機能（VoiceOver など）を使う人にだけ伝える。画面には出ない */
let sayTimer = null;
function say(text) {
  const el = $('#say'); if (!el) return;
  el.textContent = ''; clearTimeout(sayTimer); // 同じ文でも、もう一度読むように
  sayTimer = setTimeout(() => { el.textContent = text; }, 60);
}

/** メニューで次に選ぶ番号。まだ選んでいなければ ↓ は先頭・↑ は最後。端まで行くと反対の端へ */
const menuStep = (n, i, d) => (!n ? -1 : i < 0 ? (d > 0 ? 0 : n - 1) : (i + d + n) % n);
/**
 * 開いているメニューのキー操作: ↑↓ で選び、Return で決定、Esc で閉じる。
 * Space・Tab とほかのキーは、今までどおり画面の操作（再生・停止など）に回す。やめる関数を返す
 */
function menuKeys(root, { isOpen, close }) {
  const items = () => $$('button:not(:disabled)', root);
  const mark = (b) => items().forEach((x) => x.classList.toggle('cur', x === b));
  const modals = $$('.ov').length;
  const key = (e) => {
    if (!isOpen()) return off();
    if (e.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if ($$('.ov').length > modals) return; // 後から開いた確認の画面が先
    const d = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!d && e.key !== 'Enter' && e.key !== 'Escape') return;
    e.preventDefault(); e.stopPropagation();
    if (e.key === 'Escape') { off(); close(); return; }
    const list = items(), i = list.findIndex((b) => b.classList.contains('cur'));
    if (d) {
      const b = list[menuStep(list.length, i, d)]; if (!b) return;
      mark(b); b.scrollIntoView({ block: 'nearest' }); say(b.innerText);
    } else if (i >= 0 && !e.repeat) list[i].click();
  };
  const point = (e) => mark(e.target.closest('button')); // マウスとキーで、選んでいる所を1つにする
  const leave = () => mark(null);
  const off = () => { window.removeEventListener('keydown', key, true); root.removeEventListener('mousemove', point); root.removeEventListener('mouseleave', leave); mark(null); };
  window.addEventListener('keydown', key, true); // どの画面のキー操作より先に
  root.addEventListener('mousemove', point); root.addEventListener('mouseleave', leave);
  return off;
}

/** 小さなポップアップメニュー。items: [{label, value, color, checked, sep}] */
function popMenu(anchor, items) {
  return new Promise((resolve) => {
    document.querySelectorAll('.pop').forEach((p) => p.remove());
    const m = document.createElement('div');
    m.className = 'pop'; m.setAttribute('role', 'menu');
    m.innerHTML = items.map((it, i) => it.sep ? '<div class="pop-sep"></div>' :
      it.head ? `<div class="pop-head">${esc(it.head)}</div>` :
      `<button data-i="${i}" role="menuitem"${it.danger ? ' class="pop-danger"' : ''}${it.checked ? ' aria-current="true"' : ''}${it.disabled ? ' disabled' : ''}${it.title ? ` title="${esc(it.title)}"` : ''}>${it.color ? `<i class="dot" style="background:${esc(it.color)}"></i>` : ''}${esc(it.label)}${it.sub ? `<small class="pop-sub">${esc(it.sub)}</small>` : ''}${it.checked ? '<b class="pck">✓</b>' : ''}</button>`).join('');
    document.body.appendChild(m);
    const r = anchor.getBoundingClientRect();
    const mh = m.offsetHeight, mw = m.offsetWidth;
    m.style.left = clamp(r.left, 8, innerWidth - mw - 8) + 'px';
    m.style.top = (r.bottom + mh + 8 > innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4) + 'px';
    const close = (v) => { off(); m.remove(); document.removeEventListener('mousedown', out, true); resolve(v); };
    const off = menuKeys(m, { isOpen: () => m.isConnected, close: () => close(null) });
    const out = (e) => { if (!m.contains(e.target)) close(null); };
    m.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b && !b.disabled) close(items[+b.dataset.i].value); });
    setTimeout(() => document.addEventListener('mousedown', out, true), 0);
  });
}


/**
 * ラベルをまとめて付け外しするプルダウン（1つのクリップに複数のラベルが付く前提）。
 * チェックを付けたり外したりしてから、欄外をクリック（または「完了」・Enter）で閉じると、まとめて反映する。Esc は取り消し（何も変えずに閉じる）。
 * 複数のクリップを選んでいるときは「一部に付いている」状態（−）も表示する。
 */
function labelPicker(anchor, clipIds) {
  return new Promise((resolve) => {
    const clips = clipIds.map((id) => get('clips', id)).filter(Boolean);
    if (!clips.length) return resolve(0);
    const multi = labelSets().length > 1;
    const groups = labelSets().flatMap((st) => setGroups(st.id).map((g) => [{ ...g, name: multi ? `${st.name}／${g.name}` : g.name }, S.db.labels.filter((l) => l.groupId === g.id).sort(byOrder)]));
    const loose = S.db.labels.filter((l) => !get('labelGroups', l.groupId)).sort(byOrder);
    if (loose.length) groups.push([{ id: '', name: 'その他', color: NO_COLOR }, loose]);
    if (!groups.some(([, ls]) => ls.length)) { toast('ラベルは「設定」タブで追加できます'); return resolve(0); }
    // 状態: all（全部に付ける）/ none（全部から外す）/ some（今のまま）
    const st = {};
    for (const l of S.db.labels) {
      const n = clips.filter((c) => (c.labels || []).includes(l.id)).length;
      st[l.id] = n === clips.length ? 'all' : n ? 'some' : 'none';
    }
    const start = { ...st };
    document.querySelectorAll('.pop').forEach((p) => p.remove());
    const m = document.createElement('div');
    m.className = 'pop lpick';
    const draw = () => {
      m.innerHTML = `<div class="lp-h"><b>${clips.length > 1 ? `${clips.length}本の` : ''}ラベル</b><small>欄外をクリックで反映、Esc で取り消し</small></div>
        ${groups.filter(([, ls]) => ls.length).map(([g, ls]) => `<div class="lp-g"><div class="pop-head">${esc(g.name)}${g.exclusive ? '（どれか1つ）' : ''}</div>
          <div class="lp-items">${ls.map((l) => `<button class="lp-i ${st[l.id]}" data-l="${l.id}" aria-pressed="${st[l.id] === 'all' ? 'true' : st[l.id] === 'some' ? 'mixed' : 'false'}" style="--c:${esc(g.color || NO_COLOR)}"><span class="lp-box">${st[l.id] === 'all' ? '✓' : st[l.id] === 'some' ? '−' : ''}</span>${esc(l.name)}${l.key ? `<kbd>${esc(l.key.toUpperCase())}</kbd>` : ''}</button>`).join('')}</div></div>`).join('')}
        <div class="lp-f"><button class="link" data-lp="none">すべて外す</button><div class="hspacer"></div><button class="btn sm" data-lp="done" title="欄の外を押しても同じ。Esc で取り消し">完了</button></div>`;
    };
    draw();
    document.body.appendChild(m);
    const r = anchor.getBoundingClientRect();
    const place = () => {
      const mh = m.offsetHeight, mw = m.offsetWidth;
      m.style.left = clamp(r.left, 8, innerWidth - mw - 8) + 'px';
      m.style.top = (r.bottom + mh + 8 > innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4) + 'px';
    };
    place();
    const apply = () => {
      const changed = Object.keys(st).filter((id) => st[id] !== start[id]);
      if (!changed.length) return 0;
      const ups = [];
      for (const c of clips) {
        const set = new Set(c.labels || []);
        for (const id of changed) { if (st[id] === 'all') set.add(id); if (st[id] === 'none') set.delete(id); }
        const labels = [...set];
        if (JSON.stringify(labels) !== JSON.stringify(c.labels || [])) ups.push({ id: c.id, labels, updatedAt: Date.now() });
      }
      if (ups.length) put('clips', ups);
      return ups.length;
    };
    const close = (cancel = false) => {
      m.remove();
      document.removeEventListener('mousedown', out, true);
      document.removeEventListener('keydown', key, true);
      if (cancel) return resolve(0);
      const n = apply();
      if (n) toast(`${n}本のラベルを更新しました`);
      resolve(n);
    };
    const out = (e) => { if (!m.contains(e.target)) close(); };
    const key = (e) => { if (e.isComposing) return; if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); close(e.key === 'Escape'); } };
    m.addEventListener('click', (e) => {
      const b = e.target.closest('[data-l]');
      if (b) {
        const id = b.dataset.l;
        const on = st[id] !== 'all';
        st[id] = on ? 'all' : 'none';
        const l = label(id), g = l && get('labelGroups', l.groupId);
        if (on && g && g.exclusive) for (const x of S.db.labels) if (x.groupId === g.id && x.id !== id) st[x.id] = 'none';
        draw();
        return;
      }
      const a = e.target.closest('[data-lp]');
      if (a && a.dataset.lp === 'none') { for (const id of Object.keys(st)) st[id] = 'none'; draw(); }
      if (a && a.dataset.lp === 'done') close();
    });
    setTimeout(() => { document.addEventListener('mousedown', out, true); document.addEventListener('keydown', key, true); }, 0);
  });
}

// ------------------------------------------------------------------ ジョブ表示

const JOBS = {};
/** 進んでいる・待っている処理（閉じるとき・離れるときの警告に使う。終わったものは含めない） */
const activeJobs = () => KFRJobInfo.active(JOBS);
function startJob(label, opts = {}) {
  const id = 'j' + rid();
  JOBS[id] = { id, label, state: 'queued', ratio: 0, message: '待機中…', ...opts };
  renderJobs();
  return id;
}
let jobTimer = null, jobsOpen = false;
/** 上には1つにまとめて出し（押すと全部の一覧）、いくつ動いていても「モード」の字を押しつぶさない */
function renderJobs() {
  const el = $('#jobs');
  const now = Date.now(), list = KFRJobInfo.order(Object.values(JOBS)), top = list[0], stay = KFRJobInfo.stay(list, !!window.KFR_WEB);
  if (!top) jobsOpen = false;
  el.innerHTML = !top ? '' : `<button class="job-sum ${top.state}" data-jobs aria-expanded="${jobsOpen}" title="${esc(`${top.label}\n${KFRJobInfo.text(top, now)}${stay ? `\n${stay.text}` : ''}\n（押すと一覧と中止）`)}">
      <b>${top.state === 'queued' ? '待機' : top.state === 'error' ? '失敗' : Math.round((top.ratio || 0) * 100) + '%'}</b>
      <span class="job-l">${esc(top.label)}<small>${esc(KFRJobInfo.text(top, now))}</small></span>${list.length > 1 ? `<i>${list.length}件</i>` : ''}${stay ? `<em class="job-stay${stay.front ? ' front' : ''}"><u aria-hidden="true">${stay.front ? '!' : 'i'}</u><span>${esc(stay.short)}</span></em>` : ''}</button>
    ${jobsOpen ? `<div class="job-list">${stay ? `<div class="job-note${stay.front ? ' front' : ''}">${esc(stay.text)}</div>` : ''}${list.map((j) => `<div class="job ${j.state}">
      <div class="job-l">${esc(j.label)}<small>${esc(KFRJobInfo.text(j, now))}</small><div class="job-bar"><i style="width:${Math.round((j.ratio || 0) * 100)}%"></i></div>
        ${j.state === 'error' && (j.retry || j.goto) ? `<div class="job-acts">${j.retry ? `<button type="button" class="btn xs" data-jretry="${j.id}">${esc(j.retryLabel || 'やり直す')}</button>` : ''}${j.goto ? `<button type="button" class="btn xs sec" data-jgoto="${j.id}">${esc(j.gotoLabel || '画面を開く')}</button>` : ''}</div>` : ''}
      </div>
      ${j.state === 'running' || j.state === 'queued' ? `<button class="x" data-cancel="${j.id}" title="中止" aria-label="${esc(j.label)} を中止">×</button>` : j.state === 'error' ? `<button class="x" data-jdismiss="${j.id}" title="この知らせを閉じる" aria-label="${esc(j.label)} の失敗通知を閉じる">×</button>` : ''}
    </div>`).join('')}</div>` : ''}`;
  clearTimeout(jobTimer);
  if (list.some((j) => j.state === 'running')) jobTimer = setTimeout(renderJobs, 5000); // 進み具合が届かない間も、残り時間を新しくする
}
function initJobs() {
  api.on('job', (j) => {
    JOBS[j.id] = Object.assign(JOBS[j.id] || {}, j);
    KFRJobInfo.track(JOBS[j.id], Date.now());
    if (['done', 'cancelled'].includes(j.state)) setTimeout(() => { delete JOBS[j.id]; renderJobs(); }, j.state === 'done' ? 2500 : 1200);
    // 失敗は自動では消さない（別の画面へ移っても理由とやり直しのボタンが見えるように、利用者が × で閉じるかやり直すまで残す）
    renderJobs();
  });
  $('#jobs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cancel]');
    if (b) return api.cancelJob(b.dataset.cancel);
    const d = e.target.closest('[data-jdismiss]');
    if (d) { delete JOBS[d.dataset.jdismiss]; renderJobs(); return; }
    const rt = e.target.closest('[data-jretry]');
    if (rt) { const j = JOBS[rt.dataset.jretry]; delete JOBS[rt.dataset.jretry]; jobsOpen = false; renderJobs(); if (j && j.retry) j.retry(); return; }
    const gt = e.target.closest('[data-jgoto]');
    if (gt) { const j = JOBS[gt.dataset.jgoto]; delete JOBS[gt.dataset.jgoto]; jobsOpen = false; renderJobs(); if (j && j.goto) setTab(j.goto); return; }
    if (e.target.closest('[data-jobs]')) { jobsOpen = !jobsOpen; renderJobs(); }
  });
  document.addEventListener('mousedown', (e) => { if (jobsOpen && !e.target.closest('#jobs')) { jobsOpen = false; renderJobs(); } });
}

/** ジョブ系APIのエラーを共通処理 */
function jobError(e, id) {
  if (e && e.cancelled) {
    if (id && JOBS[id]) { delete JOBS[id]; renderJobs(); }
    return toast('中止しました');
  }
  const msg = e && e.message ? e.message.split('\n')[0] : '失敗しました';
  const j = id && JOBS[id];
  if (j) { j.state = 'error'; j.message = msg; renderJobs(); }
  const action = j && j.retry
    ? [j.retryLabel || 'やり直す', () => { delete JOBS[id]; renderJobs(); j.retry(); }]
    : j && j.goto
      ? [j.gotoLabel || '画面を開く', () => { delete JOBS[id]; renderJobs(); setTab(j.goto); }]
      : null;
  toast(j && j.hint ? `${msg}（${j.hint}）` : msg, 'err', 9000, action);
}

// ------------------------------------------------------------------ サムネイル遅延読み込み

const thumbCache = {};
const thumbObserver = new IntersectionObserver((entries) => {
  for (const en of entries) {
    if (!en.isIntersecting) continue;
    const img = en.target;
    thumbObserver.unobserve(img);
    loadThumb(img);
  }
}, { rootMargin: '200px' });

/** 画像を出せないとき、空欄のままにせず理由を出す。押すと読み直す（retry がなければ理由だけ） */
function thumbFail(img, why, retry) {
  const box = img.parentElement;
  if (!box) return;
  const b = document.createElement(retry ? 'button' : 'span');
  b.className = 'thumb-err';
  b.textContent = why;
  if (retry) {
    b.type = 'button'; b.append(document.createElement('br'), '読み直す'); b.title = `${why}。押すと読み直します`;
    b.addEventListener('click', (e) => { e.stopPropagation(); b.replaceWith(img); retry(); }); // カードを開く操作にしない
  }
  img.replaceWith(b);
}
/** 画像を出せない理由（分かる範囲で） */
function thumbWhy(g) {
  if (S.offline) return 'オフラインです';
  if (g && gameRel(g) && S.present[gameRel(g)] === false) return '映像が未着です';
  return '画像を読めません';
}
// 試合映像のサムネイル（<img data-gamethumb="試合ID">）が読めなかったとき。error は上に伝わらないので capture で受ける
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!img || !img.dataset || !img.dataset.gamethumb) return;
  const src = img.getAttribute('src');
  thumbFail(img, S.offline ? 'オフラインです' : '画像を読めません', () => { img.removeAttribute('src'); img.src = src; });
}, true);

async function loadThumb(img) {
  const id = img.dataset.clipthumb;
  const c = get('clips', id);
  if (!c || (typeof isReelClip === 'function' ? isReelClip(c) : !!c.reelUrl)) return;
  const g = game(c.gameId);
  if (!g) return thumbFail(img, '試合がありません');
  const t = c.start + Math.min(1.5, (c.end - c.start) / 2);
  const key = `${id}:${t.toFixed(1)}`;
  try {
    if (!thumbCache[key]) thumbCache[key] = api.clipThumb({ clipId: id, t, gameId: g.id, rel: gameRel(g) });
    const p = await thumbCache[key];
    if (!p) throw new Error('画像がありません');
    img.onload = () => img.classList.add('ok');
    img.onerror = () => { delete thumbCache[key]; img.removeAttribute('src'); thumbFail(img, thumbWhy(g), () => loadThumb(img)); };
    img.src = fileUrl(p);
  } catch (_) { delete thumbCache[key]; thumbFail(img, thumbWhy(g), () => loadThumb(img)); }
}
function observeThumbs(root) { root.querySelectorAll('img[data-clipthumb]:not(.ok)').forEach((i) => thumbObserver.observe(i)); }

/** プレイリストに追加するメニュー（クリップ・分析タブ共通） */
// 選んだクリップの行き先（プレイリスト・プレーブック・選手に送る）。行き先がプレイリストだけの人には「プレイリストへ」のまま
const clipDests = () => [{ label: 'プレイリストへ…', value: 'pl' },
  ...(S.views.playbook && S.views.playbook.canAdd() ? [{ label: 'プレーブックへ…', value: 'pb' }] : []),
  ...(isCoach() && S.views.share ? [{ label: '選手に送る…', value: 'send' }] : [])];
const addClipsLabel = () => (clipDests().length > 1 ? '追加する ▾' : 'プレイリストへ');
async function addClipsMenu(anchor, ids, name = '', listName = name) { // listName: 新しいプレイリストの名前の最初の値
  if (!ids.length) return;
  const dests = clipDests();
  const v = dests.length > 1 ? await popMenu(anchor, [{ head: `${ids.length}本を追加` }, ...dests]) : 'pl';
  if (v === 'pl') return addToPlaylistMenu(anchor, ids, name || listName);
  if (v === 'pb' || v === 'send') document.querySelectorAll('video').forEach((x) => x.pause()); // 次の画面が前に出るので止める
  if (v === 'pb') return S.views.playbook.addFrom(ids.map((id) => ({ k: 'clip', id })));
  if (v === 'send') return S.views.share.sendClips(anchor, ids, name);
}
async function addToPlaylistMenu(anchor, clipIds, newName = '') { // newName: 新しく作るときの名前の最初の値
  if (!clipIds.length) return toast('クリップを選択してください');
  const pls = [...S.db.playlists].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const v = await popMenu(anchor, [{ label: '＋ 新しいプレイリスト…', value: '__new' }, ...(pls.length ? [{ sep: true }] : []),
    ...pls.map((p) => ({ label: `${p.name}（${(p.items || []).length}）`, value: p.id }))]);
  if (!v) return;
  let pl;
  if (v === '__new') {
    const name = await promptBox('新しいプレイリスト', '名前', newName || `プレイリスト ${S.db.playlists.length + 1}`);
    if (!name) return;
    [pl] = put('playlists', { name, items: [], visibility: defaultVisibility(), createdAt: Date.now(), updatedAt: Date.now() });
  } else pl = get('playlists', v);
  const items = [...(pl.items || [])];
  let n = 0; const dup = [];
  for (const id of clipIds) if (!items.includes(id)) { items.push(id); n++; } else dup.push(id);
  put('playlists', { id: pl.id, items, updatedAt: Date.now() });
  const step = HISTORY.commit();
  const priv = clipIds.filter((id) => isPrivate(get('clips', id))).length;
  toast(`「${pl.name}」に${n}本追加しました${n < clipIds.length ? `（${clipIds.length - n}本は追加済み）` : ''}${priv && !isPrivate(pl) ? `。うち「自分だけ」の${priv}本は、他のメンバーのプレイリストには表示されません` : ''}`, '', priv && !isPrivate(pl) ? 7000 : 3000);
  return { name: pl.name, n, dup, step };
}

/** 入力欄にフォーカスがあるか（ショートカットを無効にする判定） */
const typing = () => { const a = document.activeElement; return a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable) && a.type !== 'range' && a.type !== 'checkbox'; };

/*
 * キーの決まり（アプリ全体。利用者の指定）
 * - Space と Tab で、選んでいるボタンを押したり、隣のボタンへ移ったりしない。キーボードの入力と、キーの割り当てどおりの操作だけにする
 *   （文字を入れる欄の中の Space は空白。モーダルの中だけは例外で、Tab で入力欄・選択欄・ボタンを回れる。Space はモーダルでもボタンを押さない）
 * - 映像があるときの操作を最優先にする: マウスで押したボタン・チェック・スライダー・選択欄にフォーカスが残っていても、
 *   矢印や文字のキーはその部品を動かさず、映像・画面のキー操作に回す
 * どのキー操作より先に動くよう、ここ（core.js を読み込んだとき）で一番先に登録する。
 */
const TEXT_INPUT_TYPES = /^(text|search|number|email|password|url|tel|date|time|datetime-local|month|week)$/;
function isTextField(a) {
  return !!a && (a.tagName === 'TEXTAREA' || a.isContentEditable || (a.tagName === 'INPUT' && TEXT_INPUT_TYPES.test(a.type || 'text')));
}
document.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  const a = document.activeElement;
  const onPart = a && a !== document.body && a !== document.documentElement;
  const inModal = !!document.querySelector('.ov');
  if (e.key === ' ' || e.key === 'Tab') {
    if (e.key === 'Tab' && inModal) return; // モーダルの中は Tab で回れる（modal() の中で扱う）
    if (isTextField(a)) {
      if (e.key === ' ') return; // 文字としての空白
      e.preventDefault(); return; // 入力欄の外へは移らない
    }
    e.preventDefault(); // ボタンを押す・チェックを付ける・次のボタンへ移る、をしない
    if (onPart && !inModal && a.blur) a.blur(); // 画面のキー操作（再生・停止、次のクリップなど）に回す
    return;
  }
  if (inModal || !onPart || isTextField(a) || e.metaKey || e.ctrlKey) return;
  if (e.key === 'Enter' || e.key === 'Escape') return; // Return・Esc は各画面で扱う
  // ボタン・チェック・スライダー・選択欄などにフォーカスが残っているだけなら、部品を動かさずに画面のキー操作へ
  if (a.matches && a.matches('button, a[href], input, select, summary, [tabindex]')) { e.preventDefault(); a.blur(); }
}, true);

/** キーボードイベント → 設定で使うキー名（英字は小文字） */
/* 日本語入力がONでも効くよう、英数字は物理キー(e.code)から判定する */
function keyName(e) {
  const m = /^(?:Key([A-Z])|Digit(\d)|Numpad(\d))$/.exec(e.code || '');
  if (m) return (m[1] || m[2] || m[3]).toLowerCase();
  return e.key.length === 1 ? e.key.toLowerCase() : e.key;
}


/* ------------------------------------------------------------------ 記録の状態（画面の上の帯）
 * 保存できない・自分の記録を控えから戻した・他の人の記録が消えた/壊れた・時計のずれ を知らせる（lib/team.js health）
 */
function setHealth(h) {
  const was = S.offline, first = !S.health;
  const joined = !first && S.health.cutOff && !(h && h.cutOff); // すぐ開いた後、Google ドライブにつなぎ終わった
  S.health = h;
  if (h) SAVE.savedAt = Math.max(SAVE.savedAt, h.savedAt || 0, (h.cloud && h.cloud.savedAt) || 0);
  S.offline = !!(h && h.offline);
  renderHealth();
  if (first && h && h.cloud && h.cloud.dirty) saveBegan(0); // Mac 版: 前に送れなかった変更が残っている
  renderSaveState();
  if (!first && was === S.offline && joined) changed('offline'); // 待っていたこと（途中の送り直しなど）を始める
  if (h && h.held && h.online && !S.wasOnline && !S.goingOnline) toast('インターネットにつながりました。画面の上の「オンラインに切り替えて同期」を押すまで、このままオフラインで使えます', '', 6000);
  S.wasOnline = !!(h && h.held && h.online);
  if (first || was === S.offline) return;
  if (!S.offline) OVERLAP.online(Date.now());
  if (!S.offline) {
    const needAuth = !!(window.KFR_WEB && KFR_WEB.tokenOk && !KFR_WEB.tokenOk());
    toast(needAuth ? 'インターネットにつながりました。画面の上の「続ける」を押すと、オフラインの間の変更をチームに送れます' : S.goingOnline ? 'オンラインに切り替えました。オフラインの間の変更を、チームに送ります' : 'インターネットにつながりました。オフラインの間の変更を、チームに送ります', '', 6000);
  }
  changed('offline');
}
/** 「オンラインに切り替えて同期」（9.4）。戻れなければ、オフラインのまま続ける */
async function goOnline() {
  if (S.goingOnline) return;
  S.goingOnline = true;
  const p = api.teamGoOnline(); // ウェブ版のサインインの確認は、押した操作の中でしか出せないので、先に呼ぶ
  renderHealth();
  let r;
  try { r = await p; } catch (e) { r = { ok: false, error: e.message }; }
  S.goingOnline = false;
  renderHealth();
  if (r && r.offline) toast('つながりませんでした。オフラインのまま続けます。変更は消えません。少し待ってから、もう一度押してください', 'err', 6000);
  else if (r && r.error) toast(r.error, 'err', 8000);
}
/** オフラインのためにできない操作なら、知らせて true（映像の追加・削除・選手に送る など） */
function offlineStop(what) {
  if (!S.health || !S.health.cutOff) return false;
  if (S.health.locked) { toast(`${window.KFR_WEB ? 'ページを開き直す' : 'アプリを新しくする'}まで、${what}できません`, 'err', 6000); return true; }
  if (!S.offline) { toast('Google ドライブにつないでいるところです。数秒待ってから、もう一度試してください', '', 5000); return true; }
  if (S.health.held && S.health.online) { toast(`オフラインの間は、${what}できません。画面の上の「オンラインに切り替えて同期」を押してから、もう一度試してください`, 'err', 6000); return true; }
  toast(`オフラインの間は、${what}できません。インターネットにつながってから、もう一度試してください`, 'err', 6000);
  return true;
}
function healthWho(x) { const e = lc(x && x.email); return `${esc(S.users[e] || (x && x.name) || emailText(e) || e.split('@')[0] || '名前の分からない人')}さん`; }
/**
 * はじめの設定の手順（3-8。決まりは src/setupcheck.js）。現在の状態から判定できるものは自動で ✓ になる。
 * 鍵は入っているかどうかだけを見る（値は画面・記録に出さない）
 */
function setupSteps() {
  const db = S.db || {};
  const people = Object.keys(S.users || {}).filter((e) => !isOut(e));
  const site = (db.playerSite || []).find((x) => x.id === 'main') || {};
  return KFRSetupCheck.steps({
    role: S.role, folderOpen: !!S.team.dir, cloud: !!S.team.cloud,
    nameSet: !!S.myName && S.myName !== String(S.me || '').split('@')[0],
    memberCount: people.length,
    staffCount: people.filter((e) => e === S.owner || ['admin', 'coach'].includes((get('members', e) || {}).role)).length,
    shareKey: !!((get('shareConfig', 'main') || {}).apiKey),
    sitePublished: !!site.fileId,
    rosterCount: Array.isArray(site.roster) ? site.roster.filter(Boolean).length : 0,
    codeCount: (db.codes || []).length, labelCount: (db.labels || []).length,
  });
}
/** 未完了があるときだけ、上の帯に1行出す（閉じたら、同じ未完了の間は出さない） */
function setupBannerItems() {
  if (!S.db || !S.team.dir || !S.me) return [];
  let list;
  try { list = setupSteps(); } catch (_) { return []; }
  const todo = list.filter((x) => x.state === 'todo');
  if (!todo.length) return [];
  const key = `kfr.setupDismiss|${S.team.dir}|${S.me}`;
  try { if (localStorage.getItem(key) === todo.map((x) => x.id).join(',')) return []; } catch (_) {}
  const btn = (act, label, sec = true) => `<button class="btn sm${sec ? ' sec' : ''}" data-health="${act}">${label}</button>`;
  return [{ kind: 'info', html: `<b>はじめの設定が ${todo.length}件残っています</b>（${todo.map((x) => esc(x.title)).join('・')}）。`,
    btns: btn('setup', '手順を見る') + btn('setupDismiss', '閉じる') }];
}
function healthItems() {
  const h = S.health; if (!h) return [...handoverItems(), ...setupBannerItems()];
  const here = HERE;
  const out = [...handoverItems(), ...setupBannerItems()];
  const btn = (act, label, sec = true) => `<button class="btn sm${sec ? ' sec' : ''}" data-health="${act}">${label}</button>`;
  // オフラインの保留（9.4）: つながっても自動では戻さない。ボタンを押すまでオフラインのまま使える
  if (S.goingOnline) out.push({ kind: 'info', html: '<b>オンラインに切り替えています…</b>ほかの人の変更を受け取ってから、オフラインの間の変更を送ります。' });
  else if (h.offline && h.held && h.online) out.push({ kind: 'go', html: `<b>インターネットにつながりました。</b>いまはオフラインのまま使っています。ボタンを押すと、${here}に保存した変更をチームに送り、ほかの人の変更を受け取ります。`, btns: btn('online', 'オンラインに切り替えて同期', false) });
  else if (h.offline) out.push({ kind: 'info', html: `<b>オフラインで使っています。</b>${here}に保存した試合映像の視聴と、クリップの作成・編集ができます。変更は${here}に保存します（閉じても消えません）。インターネットにつながったら、ここに「オンラインに切り替えて同期」のボタンが出ます。` });
  if (h.saveError && !(h.offline && h.cloud)) out.push({ kind: 'err', html: `<b>チームのフォルダに保存できていません</b>（${esc(h.saveError)}）。${h.unkept ? `${here}の控えにも書けていないので、<b>保存できるまでこの画面を閉じないでください</b>。` : `変更は${here}に控えてあり、保存できしだい送ります。`}${h.cloud ? 'インターネットにつながっているか確かめてください。' : 'Google ドライブ（パソコン版）が動いているか確かめてください。'}`, btns: btn('flush', 'もう一度保存', false) });
  const upd = btn('update', window.KFR_WEB ? '開き直す' : 'アップデートを確かめる', false);
  if (h.locked) out.push({ kind: 'err', html: `<b>チームの記録が新しい形になりました。${window.KFR_WEB ? 'ページを開き直して' : 'アプリを新しくして'}ください。</b>この版ではチームに保存しません。${window.KFR_WEB ? 'この画面でのこれからの変更は残らないことがあります。' : `変更は${here}に控えてあり、新しいアプリで開くと送ります。`}`, btns: upd });
  const newer = Object.values(h.newer || {});
  if (newer.length && !h.locked) out.push({ kind: 'warn', html: `<b>${[...new Set(newer.map(healthWho))].join('、')}は、新しい版のアプリを使っています。</b>この版では、その人の新しい変更を表示できません${newer.some((x) => x.hasCopy) ? '（前に読めた分を表示しています）' : ''}。${window.KFR_WEB ? 'ページを開き直して' : 'アプリを新しくして'}ください。`, btns: upd });
  const n = h.mineNote;
  if (n) {
    const msg = n.kind === 'newer-local' ? `前回チームのフォルダに保存できなかった変更を、${here}の控えから保存しました。`
      : n.kind === 'missing' ? `自分の記録ファイルがチームのフォルダから消えていたので、${here}の控えから戻しました。`
      : n.restored ? `自分の記録ファイルが壊れていたので、「${esc(n.moved)}」という名前で残し、${here}の控えから戻しました。`
      : `自分の記録ファイルが壊れていたので、「${esc(n.moved)}」という名前で残しました。${here}に控えがなかったため、記録は空から始まっています。Google ドライブの「版を管理」から前の版に戻せることがあります。管理者に相談してください。`;
    out.push({ kind: n.kind === 'broken' && !n.restored ? 'err' : 'info', html: msg, btns: btn('note', '閉じる') });
  }
  for (const [f, x] of Object.entries(h.missing || {})) {
    out.push({ kind: 'warn', html: `<b>${healthWho(x)}の記録ファイルが、チームのフォルダから消えています。</b>いまは、${here}に残っている写しを表示しています。Google ドライブのゴミ箱から戻すか、「チームのフォルダに戻す」を押してください。`,
      btns: btn(`restore:${f}`, 'チームのフォルダに戻す', false) + btn(`forget:${f}`, '表示から外す') });
  }
  for (const [f, x] of Object.entries(h.broken || {})) {
    if (Date.now() - x.since < 60000) continue; // 同期の途中のことがあるので、1分続いたら知らせる
    out.push({ kind: 'warn', html: `<b>${healthWho(x)}の記録ファイルが読めません</b>（壊れているか、同期の途中です）。${x.hasCopy ? '前に読めた写しを表示しています。' : 'この人の記録は表示されていません。'}直ると自動で消えます。` });
  }
  for (const [f, x] of Object.entries(h.clock || {})) {
    out.push({ kind: 'warn', html: `<b>${healthWho(x)}の${window.KFR_WEB ? '端末' : ' Mac '}の時計が、${here}より約${Math.round(x.ms / 60000)}分進んでいます。</b>時計がずれていると、新しい変更が古い変更に負けることがあります。両方の${window.KFR_WEB ? '端末の設定で、日付と時刻の「自動」' : ' Mac で「システム設定 → 一般 → 日付と時刻」の「時刻と日付を自動的に設定」'}をオンにしてください。` });
  }
  return out;
}
function renderHealth() {
  const bar = $('#healthBar'); if (!bar) return;
  const items = healthItems();
  bar.classList.toggle('hidden', !items.length);
  bar.innerHTML = items.map((it) => `<div class="hb ${it.kind}"><span class="hb-t">${it.html}</span>${it.btns ? `<span class="hb-b">${it.btns}</span>` : ''}</div>`).join('');
  clearTimeout(S.healthTimer);
  if (S.health && Object.keys(S.health.broken || {}).length) S.healthTimer = setTimeout(renderHealth, 15000);
}

/* ------------------------------------------------------------------ 保存の状態（画面の右上にいつも出す小さい表示）
 * 詳しい理由とボタンは上の帯（#healthBar）。ここは「閉じてよいか」がひと目で分かるようにするだけで、記録の書き方は変えない。
 * - ウェブ版: 記録の係（webapp/records.js）の知らせ 'saving' をそのまま使う
 * - Mac 版: 変更を渡した後、チームのフォルダ（Google でサインインのときは Google ドライブ）に書き終わるまで、1秒ごとに確かめる
 */
const SAVE = { pending: false, failed: false, auth: false, at: 0, timer: 0, savedAt: 0 };
/** 時刻の短い表示（今日なら 14:32、今日でなければ 12/28 14:32） */
function fmtClock(ms, now = Date.now()) {
  if (!ms) return '';
  const d = new Date(ms), n = new Date(now);
  const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}
/**
 * 出す文を決める（画面に関係しない。test/uxstatus.test.js） → { k: 'ok'|'busy'|'off'|'err', t: 文, sub?: せまい画面では省く文, help }
 * 鮮度は、分かる範囲だけ出す: 最後に保存できた時刻（h.savedAt・h.cloud.savedAt・savedAt の新しい方）と、
 * ほかの人の変更を最後に受け取った時刻（receivedAt）。ほかのメンバーに届いたかどうかは分からないので、そう書く
 */
function saveStateOf(h, { pending, failed, auth, savedAt, receivedAt, now } = {}, here = 'この端末') {
  if (!h) return null;
  const saved = Math.max(savedAt || 0, h.savedAt || 0, (h.cloud && h.cloud.savedAt) || 0);
  const fresh = [
    saved ? `最後に保存できたのは ${fmtClock(saved, now)} です` : '',
    receivedAt ? `ほかの人の変更を最後に受け取ったのは ${fmtClock(receivedAt, now)} です（その後に受け取っていないのは、変更がないだけかもしれません）`
      : 'ほかの人の変更を受け取った時刻は、まだ分かりません（この画面を開いてから、まだ届いていません）',
  ].filter(Boolean).join('。');
  if (h.locked) return { k: 'err', t: '保存を止めています', help: '画面の上の案内を見てください' };
  if (h.unkept || failed || (h.saveError && !(h.offline && h.cloud))) return { k: 'err', t: '保存できていません', help: h.unkept || failed ? '保存できるまで、この画面を閉じないでください' : `変更は${here}に控えてあります。保存できしだい送ります` };
  if (h.offline) return { k: 'off', t: 'オフライン', sub: '（控えに保存）', help: `変更は${here}に控えてあります。閉じても消えません。${h.held && h.online ? '画面の上の「オンラインに切り替えて同期」を押すと送ります' : 'インターネットにつながったら、画面の上のボタンで送れます'}。${fresh}` };
  if (auth && (pending || h.cutOff)) return { k: 'off', t: '確認待ち', sub: '（控えに保存）', help: `変更は${here}に控えてあります。「続ける」を押すと送ります` };
  if (h.cutOff) return { k: 'busy', t: 'つないでいます…', help: `変更は${here}に控えてあります。つながったら送ります` };
  if (pending) return { k: 'busy', t: '保存中…', help: '「保存済み」になるまで、少し待ってから閉じてください' };
  return { k: 'ok', t: '保存済み', sub: saved ? `・${fmtClock(saved, now)}` : '',
    help: `記録の変更は、全部保存しました。${fresh}。ほかのメンバーに届いたかどうかは分かりません（試合映像が届いたかは、試合の「詳細」で見られます。映像の追加や書き出しは、左に出る進み具合を見てください）` };
}
function renderSaveState() {
  const el = $('#saveState'); if (!el) return;
  const s = saveStateOf(S.health, { ...SAVE, receivedAt: S.receivedAt }, HERE);
  el.className = `websave savest${s ? ' ' + s.k : ''}`;
  el.innerHTML = s ? `<i></i><b>${esc(s.t)}</b>${s.sub ? `<small>${esc(s.sub)}</small>` : ''}` : '';
  el.title = s ? `${s.t}: ${s.help}` : '';
}
function saveFailed() { SAVE.failed = true; renderSaveState(); }
document.addEventListener('click', (e) => { const el = e.target.closest('#saveState'); if (el && el.title) toast(el.title, '', 8000); });
/** Mac 版: at の後に渡した変更が、書き終わるまで「保存中…」にする（ウェブ版は 'saving' の知らせで変わる） */
function saveBegan(at) {
  if (window.KFR_WEB) return;
  Object.assign(SAVE, { pending: true, failed: false, at: Math.max(SAVE.at, at) });
  renderSaveState();
  clearTimeout(SAVE.timer); SAVE.timer = setTimeout(checkSaved, 1000);
}
/** この変更まで書き終わったか（h: lib/team.js の savedAt と、Google ドライブへ送る分が残っているか） */
const savedSince = (h, at) => !!h && !h.saveError && (h.savedAt || 0) >= at && !(h.cloud && h.cloud.dirty);
async function checkSaved() {
  const at = SAVE.at;
  const h = await api.teamHealth().catch(() => null);
  if (at !== SAVE.at) return; // 確かめている間に、次の変更があった（そちらが確かめる）
  if (savedSince(h, at)) {
    SAVE.pending = false;
    SAVE.savedAt = Math.max(SAVE.savedAt, h.savedAt || 0, (h.cloud && h.cloud.savedAt) || 0);
    return renderSaveState();
  }
  clearTimeout(SAVE.timer); SAVE.timer = setTimeout(checkSaved, 1000);
}
if (window.KFR_WEB) {
  api.on('saving', (s) => { Object.assign(SAVE, { pending: !!s.pending, failed: !!s.error && !s.auth, auth: !!s.auth }); if (s.savedAt) SAVE.savedAt = Math.max(SAVE.savedAt, s.savedAt); renderSaveState(); });
  api.on('auth', (a) => { SAVE.auth = !a.ok; renderSaveState(); });
}

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-health]'); if (!b) return;
  const [act, f] = [b.dataset.health.split(':')[0], b.dataset.health.slice(b.dataset.health.indexOf(':') + 1)];
  try {
    if (act === 'flush') { const ok = await api.teamFlush(); toast(ok ? 'チームのフォルダに保存しました' : 'まだ保存できません。しばらくして、もう一度試してください', ok ? '' : 'err'); }
    if (act === 'online') await goOnline();
    if (act === 'note') await api.teamDismissNote();
    if (act === 'setup' && S.views.settings) S.views.settings.open('setup');
    if (act === 'setupDismiss') {
      const todo = setupSteps().filter((x) => x.state === 'todo').map((x) => x.id).join(',');
      try { localStorage.setItem(`kfr.setupDismiss|${S.team.dir}|${S.me}`, todo); } catch (_) {}
      renderHealth();
    }
    if (act === 'update') { if (window.KFR_WEB) location.reload(); else checkUpdateNow(true); }
    if (act === 'restore') { await api.teamRestoreMember(f); toast('チームのフォルダに戻しました'); }
    if (act === 'forget') {
      if (!(await confirmBox('この人の記録を表示から外しますか？', `${HERE}に残っている写しを消します。その人のクリップや試合の記録が画面から消えます（Google ドライブのゴミ箱にある元のファイルは消えません）。`, '表示から外す'))) return;
      await api.teamForgetMember(f);
    }
  } catch (err) { toast(err.message, 'err', 6000); }
});


/* ------------------------------------------------------------------ 変更の記録（管理者だけ。P4-1）
 * 全員の記録ファイルから「誰が・いつ・何を変えたか」を並べる。権限がなくて無視した変更も別に出す。
 */
const COLL_NAME = { games: '試合', clips: 'クリップ', playlists: 'プレイリスト', teams: 'チーム', codeLists: 'コードリスト', codes: 'コード', labelSets: 'ラベルセット',
  labelGroups: 'ラベルのグループ', labels: 'ラベル', members: 'メンバーの権限', fr_teams: 'FILM ROOM', fr_series: 'FILM ROOM', fr_groups: 'FILM ROOM', fr_categories: 'FILM ROOM', fr_clips: 'FILM ROOM', fr_config: 'FILM ROOM',
  sharePages: '選手ページ', shares: '選手に送ったまとめ', shareConfig: '選手への共有の設定', panels: 'ボタンの配置', playerSite: '選手サイト', siteItems: '選手サイトに見せるもの', playbooks: 'プレーブック', pbBlocks: 'プレーブックの行', plays: 'プレーボードのプレー', filters: '共有した絞り込み' };
const FIELD_NAME = { title: '名前', name: '名前', note: 'メモ', labels: 'ラベル', start: '開始', end: '終了', visibility: '公開範囲', opened: 'プレーブックに入れて公開', coachOnly: 'コーチだけ', role: '権限', out: '外した印', handover: '引き継ぎ', handoverOk: '引き継ぎ', cuts: 'トリミング', items: '中身',
  cond: '条件', codeId: 'コード', period: '期', date: '日付', opponent: '対戦相手', color: '色', key: 'キー', mode: '分析のモード', video: '映像', caption: 'キャプション', text: '本文', styles: '書式', links: '映像リンク' };
const REJECT_WHY = { name: 'ファイル名とメールアドレスが食い違うファイル（なりすましの疑い）', coach: 'コーチ・管理者だけが変えられるもの', members: '管理者だけが決められる権限',
  admin: '管理者だけが決められる項目', creator: '自分以外を「作った人」にする書き換え', delete: '作った人・コーチ・管理者だけが消せるもの', own: '作った人だけが変えられるもの' };
const fmtWhen = (t) => (t ? new Date(t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

function auditItemName(k) {
  const i = k.indexOf('/'); const coll = k.slice(0, i), id = k.slice(i + 1);
  const it = S.db[coll] && get(coll, id);
  if (coll === 'members') return userName(id) || id;
  if (it) return coll === 'clips' ? clipTitle(it) : it.title || it.name || it.text || id;
  for (const d of Object.values(TEAM.files)) { const f = d && d.rec && d.rec[k]; if (f && (f.title || f.name)) return (f.title || f.name)[0] || id; }
  return `${id}（今はありません）`;
}

function auditEntries(limit = 300) {
  const out = [];
  const bad = new Set((S.rejected || []).filter((x) => x.reason !== 'name').map((x) => `${x.email}|${x.key}`));
  for (const [file, d] of Object.entries(TEAM.files)) {
    if (!d || !d.rec) continue;
    const m = /^(.+)__[^_]+\.json$/.exec(file);
    if (!m || m[1] !== KFRMerge.safeName(d.email)) continue; // なりすましの疑いのあるファイルは「無効にした変更」にだけ出す
    const who = lc(d.email);
    for (const [k, f] of Object.entries(d.rec)) {
      const byT = {};
      for (const [fld, e] of Object.entries(f)) if (Array.isArray(e)) (byT[e[1]] || (byT[e[1]] = [])).push([fld, e[0]]);
      for (const [t, flds] of Object.entries(byT)) out.push({ who, t: +t, k, flds, bad: bad.has(`${who}|${k}`) });
    }
  }
  return dropCopies(out).sort((a, b) => b.t - a.t).slice(0, limit);
}

function auditWhat(x) {
  const coll = x.k.slice(0, x.k.indexOf('/'));
  const del = x.flds.find(([f]) => f === '_del');
  const act = del ? (del[1] ? '削除' : '削除の取り消し') : x.flds.some(([f]) => f === 'createdBy') ? '追加' : '変更';
  const fl = act === '変更' ? [...new Set(x.flds.map(([f]) => (coll === 'plays' && KFRPlayCore.isFrameKey(f) ? 'フレーム' : f === 'note' && coll === 'clips' ? 'キャプション' : FIELD_NAME[f])).filter(Boolean))].join('・') : '';
  return `${COLL_NAME[coll] || coll}「${esc(auditItemName(x.k))}」を${act}${fl ? `（${esc(fl)}）` : ''}`;
}

async function openAuditLog() {
  if (!isAdmin()) return toast('変更の記録は管理者だけが見られます', 'err');
  const people = [...new Set(Object.values(TEAM.files).filter((d) => d && d.email).map((d) => lc(d.email)))].sort();
  const body = (who) => {
    const rj = (S.rejected || []).filter((x) => (!who || x.email === who) && !wasCarried(x)).sort((a, b) => b.t - a.t);
    const es = auditEntries().filter((x) => !who || x.who === who);
    return `${rj.length ? `<h4 class="aud-h err">無効にした変更 ${rj.length}件 <small>権限がないため、画面には反映していません</small></h4>
      <div class="aud">${rj.slice(0, 100).map((x) => `<div class="aud-r"><span class="mono">${fmtWhen(x.t)}</span><b>${x.reason === 'name' ? '不明' : esc(userName(x.email) || x.email)}</b><span>${x.reason === 'name'
        ? `ファイル「${esc(x.file)}」が「${esc(x.email)}」を名乗っています。${REJECT_WHY.name}なので、中身をすべて無視しました`
        : `${COLL_NAME[x.key.slice(0, x.key.indexOf('/'))] || ''}「${esc(auditItemName(x.key))}」 ・ ${REJECT_WHY[x.reason] || x.reason}`}</span></div>`).join('')}</div>` : ''}
      <h4 class="aud-h">最近の変更 <small>新しい順・最大300件</small></h4>
      <div class="aud">${es.map((x) => `<div class="aud-r"><span class="mono">${fmtWhen(x.t)}</span><b>${esc(userName(x.who) || x.who)}</b><span>${auditWhat(x)}${x.bad ? ' <em class="aud-bad">（無効）</em>' : ''}</span></div>`).join('') || '<p class="muted small">まだ変更はありません。</p>'}</div>`;
  };
  await modal('変更の記録', `
    <label class="fld"><span>人で絞り込む</span><select class="sel" id="audWho"><option value="">全員</option>${people.map((e) => `<option value="${esc(e)}">${esc(userName(e) || e)}（${esc(e)}）</option>`).join('')}</select></label>
    <div id="audBody">${body('')}</div>
    <p class="muted small">記録ファイルは、チームのフォルダを編集できる人なら書き換えられるので、この一覧は完全な証拠ではありません。気になる変更があれば、Google ドライブでチームのフォルダの「アクティビティ」を開くと、どのアカウントがファイルを変えたか確かめられます。</p>`,
  [['close', '閉じる', 'sec']], { width: 760, onOpen: (root) => { const sel = root.querySelector('#audWho'); sel.addEventListener('change', () => { root.querySelector('#audBody').innerHTML = body(sel.value); }); } });
}

/**
 * 境目の線をドラッグして、隣の欄の幅（axis: 'y' なら高さ）を変える。大きさはこのMacに覚える（key）。
 * target が線の左（上）にあれば、右（下）へ動かすと大きくなる。右（下）にあれば dir: -1。
 * 線をダブルクリックすると元の大きさに戻る。
 */
function attachSplitter(handle, target, { key, axis = 'x', dir = 1, min = 160, max = () => innerWidth * 0.75, onResize } = {}) {
  if (!handle || !target) return;
  const prop = axis === 'x' ? 'width' : 'height';
  const apply = (v) => {
    if (v) { target.style[prop] = Math.round(v) + 'px'; target.style.flex = 'none'; } else { target.style[prop] = ''; target.style.flex = ''; }
    if (onResize) onResize(v);
    window.dispatchEvent(new Event('resize')); // タイムラインなど、大きさに合わせて描き直すもののため
  };
  let saved = 0; try { saved = +localStorage.getItem(key) || 0; } catch (_) {}
  if (saved) apply(clamp(saved, min, Math.max(min, max())));
  let lastTap = 0;
  const reset = () => { try { localStorage.removeItem(key); } catch (_) {} apply(0); };
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (e.pointerType === 'touch') { const n = Date.now(); if (n - lastTap < 350) { lastTap = 0; return reset(); } lastTap = n; } // 指: 2回続けて触ると元に戻す
    try { handle.setPointerCapture(e.pointerId); } catch (_) {}
    const p0 = axis === 'x' ? e.clientX : e.clientY;
    const s0 = target.getBoundingClientRect()[prop];
    let v = s0, moved = false;
    handle.classList.add('on'); document.body.classList.add(axis === 'x' ? 'resizing-x' : 'resizing-y');
    const mv = (ev) => { moved = true; v = clamp(s0 + ((axis === 'x' ? ev.clientX : ev.clientY) - p0) * dir, min, Math.max(min, max())); apply(v); };
    const up = () => {
      handle.removeEventListener('pointermove', mv); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up);
      handle.classList.remove('on'); document.body.classList.remove('resizing-x', 'resizing-y');
      if (moved) try { localStorage.setItem(key, String(Math.round(v))); } catch (_) {} // 触っただけでは覚えない
    };
    handle.addEventListener('pointermove', mv); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
  });
  handle.addEventListener('dblclick', reset);
}

/* kfr-build:2.37.0-web-20261231-225931 */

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
  views: {},          // tab -> { render, show, hide, onKey }
  listeners: [],
};

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rid = () => Math.random().toString(16).slice(2, 10) + Date.now().toString(16).slice(-4);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** このPCのファイル → アプリ内で読めるURL（# や ? を含むファイル名でも壊れないように） */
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
/** クリップだけをアップロードしたときの入れ物（試合映像の一覧には出さない） */
const isSingle = (g) => !!g && g.kind === 'single';
const realGames = () => S.db.games.filter((g) => !isSingle(g));
const gameLabel = (g) => (!g ? '' : isSingle(g) ? `アップロード${g.opponent ? ' ・ vs ' + g.opponent : ''}` : g.title || '');
const code = (id) => get('codes', id);
const label = (id) => get('labels', id);
const isCoach = () => S.role === 'coach' || S.role === 'admin';
const isAdmin = () => S.role === 'admin';
const VIS = { all: '全員に公開', private: '自分だけ' };
const isPrivate = (x) => x && x.visibility === 'private';
const defaultVisibility = () => ((S.db && S.db.settings) || {}).defaultVisibility === 'private' ? 'private' : 'all';
const lockIcon = (x) => (isPrivate(x) ? '<span class="lock" title="自分だけ（他のメンバーには表示されません）">🔒</span>' : '');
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
const MODES = { own: '自チーム映像', scout: 'スカウティング', study: 'フィルムスタディ' };
const TEAM_COLORS = { A: '#2A7DE1', B: '#E0457B' };
const gameMode = (g) => (g && MODES[g.mode] ? g.mode : 'own');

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
  return [cd ? cd.name : c.side ? clipTeam(c) : 'クリップ', ...ls].join(' ');
}
const clipColor = (c) => (c && c.side && !code(c.codeId) ? sideColor(game(c.gameId), c.side) : (code(c.codeId) || {}).color || '#6E7891');

/** チームのフォルダ内の相対パス → このPCのパス */
const teamPath = (rel) => (rel && S.team.dir ? S.team.dir + '/' + rel : '');
const gameRel = (g) => (g && g.video && g.video.state === 'ready' ? g.video.rel || '' : '');

/** 試合映像の再生元: このPCの元ファイル → チームのフォルダ（Google ドライブ） */
function gameSource(g) {
  if (!g) return { url: '', where: '' };
  const L = S.local.games[g.id] || {};
  if (L.proxy && L.proxyOk) return { url: fileUrl(L.proxy), where: 'local' };
  if (L.file && L.fileOk && L.playable !== false) return { url: fileUrl(L.file), where: 'local' };
  const rel = gameRel(g);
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
  for (const fn of S.listeners) { try { fn(what); } catch (e) { console.error(e); } }
}
const onChange = (fn) => S.listeners.push(fn);

/*
 * チームのデータ = 全員の「変更記録ファイル」を合成したもの。
 * 項目ごとに一番新しい値を採用する（同じ試合で別の人が別の項目を同時に直しても両方残る）。
 * コード・ラベル・FILM ROOM はコーチ・管理者の記録だけ、メンバーの権限は管理者の記録だけを採用する。
 */
const TEAM_COLLS = ['games', 'clips', 'playlists', 'teams', 'codeLists', 'codes', 'labelSets', 'labelGroups', 'labels', 'members',
  'fr_teams', 'fr_series', 'fr_groups', 'fr_categories', 'fr_clips', 'fr_config'];
const COACH_ONLY = new Set(['codeLists', 'codes', 'labelSets', 'labelGroups', 'labels', 'fr_teams', 'fr_series', 'fr_groups', 'fr_categories', 'fr_clips', 'fr_config']);
const TEAM = { team: null, files: {}, mine: '', snap: {}, timer: 0 };
const coachRole = (r) => r === 'coach' || r === 'admin';
const lc = (s) => String(s || '').toLowerCase();

/** 管理者（フォルダを作った人と、その人が管理者にした人）が決めた権限 */
function computeRoles() {
  const owner = lc(TEAM.team && TEAM.team.owner);
  const pick = (allowed) => {
    const best = {};
    for (const d of Object.values(TEAM.files)) {
      if (!d || !d.rec || !allowed(lc(d.email))) continue;
      for (const [k, f] of Object.entries(d.rec)) {
        if (!k.startsWith('members/')) continue;
        const r = best[k] || (best[k] = {});
        for (const fld of ['role', '_del']) if (Array.isArray(f[fld]) && (!r[fld] || f[fld][1] > r[fld][1])) r[fld] = f[fld];
      }
    }
    const roles = {};
    for (const [k, r] of Object.entries(best)) {
      if (!r.role || (r._del && r._del[0] && r._del[1] >= r.role[1])) continue;
      roles[k.slice(8)] = r.role[0];
    }
    return roles;
  };
  const first = pick((a) => a === owner);
  const admins = new Set([owner, ...Object.keys(first).filter((e) => first[e] === 'admin')]);
  const roles = pick((a) => admins.has(a));
  if (owner) roles[owner] = 'admin';
  return { roles, admins, owner };
}

function mergeTeam() {
  const { roles, admins, owner } = computeRoles();
  const roleOf = (a) => roles[a] || 'player';
  const acc = {};
  for (const d of Object.values(TEAM.files)) {
    if (!d || !d.rec) continue;
    const a = lc(d.email);
    const coach = coachRole(roleOf(a));
    for (const [k, f] of Object.entries(d.rec)) {
      const coll = k.slice(0, k.indexOf('/'));
      if (!TEAM_COLLS.includes(coll)) continue;
      if (COACH_ONLY.has(coll) && !coach) continue;
      if (coll === 'members' && !admins.has(a)) continue;
      const r = acc[k] || (acc[k] = {});
      for (const [fld, e] of Object.entries(f)) {
        if (!Array.isArray(e)) continue;
        if (fld === 'visibility') { // 公開範囲は作った人の設定だけ有効
          const vis = r.__vis || (r.__vis = {});
          if (!vis[a] || e[1] > vis[a][1]) vis[a] = e;
          continue;
        }
        const cur = r[fld];
        if (!cur || e[1] > cur[1] || (e[1] === cur[1] && a > cur[2])) r[fld] = [e[0], e[1], a];
      }
    }
  }
  const db = Object.fromEntries(TEAM_COLLS.map((c) => [c, []]));
  for (const [k, r] of Object.entries(acc)) {
    const i = k.indexOf('/');
    const coll = k.slice(0, i);
    if (r._del && r._del[0]) {
      // 試合の削除はコーチ・管理者か、その試合を追加した人の操作だけ有効
      const by = r._del[2];
      if (coll !== 'games' || coachRole(roleOf(by)) || (r.createdBy && r.createdBy[0] === by)) continue;
    }
    const o = { id: k.slice(i + 1) };
    for (const [fld, e] of Object.entries(r)) if (fld !== '_del' && fld !== '__vis') o[fld] = e[0];
    if (coll === 'clips' || coll === 'playlists') {
      const creator = o.createdBy || '';
      const vis = creator && r.__vis && r.__vis[creator];
      o.visibility = vis ? vis[0] : 'all';
      if (o.visibility === 'private' && creator !== S.me) continue; // 「自分だけ」は作った人の画面にだけ出す
    }
    db[coll].push(o);
  }
  const users = {};
  for (const d of Object.values(TEAM.files)) {
    if (!d || !d.email) continue;
    const e = lc(d.email);
    if (!users[e] || (d.updatedAt || 0) > users[e].t) users[e] = { name: d.name || '', t: d.updatedAt || 0 };
  }
  return { db, roles, owner, users: Object.fromEntries(Object.entries(users).map(([e, x]) => [e, x.name])) };
}

/** 比較用（項目の並び・配列の順番に左右されないように） */
function canon(list) {
  return JSON.stringify([...list].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((o) => Object.keys(o).sort().map((k) => [k, o[k]])));
}

function applyMerge(first) {
  const m = mergeTeam();
  S.users = m.users;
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
  }
}

/** 自分の変更をチームのフォルダの自分のファイルに書く */
function teamWrite(ops) {
  if (!ops.length) return;
  const t = Date.now();
  const patches = ops.map((op) => ({ k: `${op.coll}/${op.id}`, f: op.del ? { _del: true } : op.data, t }));
  const mine = TEAM.files[TEAM.mine];
  if (mine) {
    for (const p of patches) {
      const r = mine.rec[p.k] || (mine.rec[p.k] = {});
      for (const [f, v] of Object.entries(p.f)) if (v !== undefined) r[f] = [JSON.parse(JSON.stringify(v)), t];
    }
  }
  api.teamWrite(patches).catch((e) => toast('チームのフォルダに保存できませんでした: ' + e.message, 'err', 6000));
}

function permissionDenied(coll) {
  if (COACH_ONLY.has(coll) && !isCoach()) {
    toast(['codeLists', 'codes', 'labelSets', 'labels', 'labelGroups'].includes(coll) ? 'コード・ラベルの設定はコーチだけが変更できます' : 'FILM ROOM の編集はコーチ・管理者だけができます', 'err', 5000);
    return true;
  }
  if (coll === 'members' && !isAdmin()) { toast('メンバーの権限は管理者だけが変更できます', 'err', 5000); return true; }
  return false;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 追加/更新。画面はすぐ更新し、記録には変わった項目だけ書く（他の人の同時編集を消さないように） */
function put(coll, items, { silent = false } = {}) {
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
    if (!old) { patch.createdBy = patch.createdBy || S.me; if (!patch.createdAt) patch.createdAt = Date.now(); }
    if (old && Object.keys(patch).length) patch.updatedBy = S.me;
    const merged = Object.assign({}, old, it, patch);
    if (i >= 0) S.db[coll][i] = merged; else S.db[coll].push(merged);
    out.push(merged);
    if (Object.keys(patch).length) ops.push({ coll, id: it.id, data: patch });
  }
  teamWrite(ops);
  if (!silent) changed(coll);
  return out;
}

function del(coll, ids) {
  if (permissionDenied(coll)) return;
  const set = new Set(ids);
  const ops = ids.map((id) => ({ coll, id, del: true }));
  const upd = (c, id, data) => ops.push({ coll: c, id, data });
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
      if (items.length !== (p.items || []).length) { p.items = items; upd('playlists', p.id, { items }); }
    }
  }
  if (coll === 'labels') {
    for (const c of S.db.clips) {
      if (c.labels && c.labels.some((id) => set.has(id))) { c.labels = c.labels.filter((id) => !set.has(id)); upd('clips', c.id, { labels: c.labels }); }
    }
  }
  if (coll === 'labelGroups') for (const l of S.db.labels) if (set.has(l.groupId)) { l.groupId = ''; upd('labels', l.id, { groupId: '' }); }
  teamWrite(ops);
  changed(coll);
}

/** チームのデータを読み込み、他の人の変更（Google ドライブの同期で届く）を受け取る */
function startSync(data, onFirstLoad) {
  TEAM.team = data.team;
  TEAM.files = data.files || {};
  TEAM.mine = data.mine;
  applyMerge(true);
  api.on('team:changed', ({ file, data: d }) => {
    if (file === TEAM.mine) return;
    if (d) TEAM.files[file] = d; else delete TEAM.files[file];
    clearTimeout(TEAM.timer);
    TEAM.timer = setTimeout(() => { applyMerge(false); changed('sync'); }, 150);
  });
  if (onFirstLoad) onFirstLoad();
}

function setSetting(patch) {
  Object.assign(S.db.settings, patch);
  api.settings(patch).catch(() => {});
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

/** 変更できる操作と初期値（このPCの設定 keymap に保存） */
const KEY_ACTIONS = [
  { id: 'shuttle3', label: '3倍速シーク（押し続けで早送り）', speed: 3, back: 'Meta+ArrowLeft', fwd: 'Meta+ArrowRight' },
  { id: 'shuttle6', label: '6倍速シーク（押し続けで早送り）', speed: 6, back: 'Meta+Shift+ArrowLeft', fwd: 'Meta+Shift+ArrowRight' },
  { id: 'shuttle10', label: '10倍速シーク（押し続けで早送り）', speed: 10, back: 'Alt+ArrowLeft', fwd: 'Alt+ArrowRight' },
  { id: 'seek1', label: '1秒 戻し / 送り', sec: 1, back: 'ArrowLeft', fwd: 'ArrowRight' },
  { id: 'seek10', label: '10秒 戻し / 送り', sec: 10, back: 'z', fwd: 'v' },
];
function keymap() {
  const saved = ((S.db && S.db.settings) || S.localSettings || {}).keymap || {};
  return KEY_ACTIONS.map((a) => ({ ...a, back: (saved[a.id] || {}).back ?? a.back, fwd: (saved[a.id] || {}).fwd ?? a.fwd }));
}
/** キーボードイベント → "Meta+Shift+ArrowLeft" のような文字列 */
function comboOf(e) {
  const k = keyName(e);
  if (['Meta', 'Shift', 'Alt', 'Control'].includes(k)) return '';
  return [e.metaKey && 'Meta', e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', k].filter(Boolean).join('+');
}
const KEY_SYMBOL = { Meta: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', ' ': 'Space', Enter: 'Return', Backspace: '⌫', Delete: 'Del', Tab: 'Tab', Escape: 'Esc' };
function comboLabel(c) { return c ? c.split('+').map((p) => KEY_SYMBOL[p] || p.toUpperCase()).join('') : '（なし）'; }

/** 押し続けている間だけ、速く進める／戻す（離すと元に戻る） */
const SHUTTLE = { on: null };
function startShuttle(P, speed, dir, key, keepRange = false) {
  stopShuttle();
  const st = { P, speed, dir, key, wasPlaying: !P.paused, rate: P.v.playbackRate, raf: 0, last: performance.now(), t0: performance.now(), started: false };
  SHUTTLE.on = st;
  // すぐ離したら「数秒とぶ」、押し続けたら速度を上げて再生（戻すときはコマを戻し続ける）
  st.timer = setTimeout(() => {
    st.started = true;
    if (!keepRange && P.clearRange) P.clearRange();
    if (dir > 0) { P.v.playbackRate = Math.min(16, speed); P.play(); }
    else {
      P.pause();
      const loop = (now) => { if (SHUTTLE.on !== st) return; const dt = (now - st.last) / 1000; st.last = now; P.scrubBy(-speed * dt); st.raf = requestAnimationFrame(loop); };
      st.last = performance.now(); st.raf = requestAnimationFrame(loop);
    }
  }, 180);
}
function stopShuttle(key) {
  const st = SHUTTLE.on;
  if (!st || (key && st.key !== key)) return;
  SHUTTLE.on = null;
  clearTimeout(st.timer); cancelAnimationFrame(st.raf);
  const P = st.P;
  if (!st.started) { P.skip(st.dir * st.speed); return; }
  P.v.playbackRate = st.rate;
  if (st.wasPlaying) P.play(); else P.pause();
}
document.addEventListener('keyup', (e) => { if (SHUTTLE.on) { const k = keyName(e); if (k === SHUTTLE.on.key || ['Meta', 'Alt', 'Shift'].includes(k)) stopShuttle(); } });
window.addEventListener('blur', () => stopShuttle());

/**
 * 映像プレイヤーの共通キー操作。処理したら true。
 *  Space / ↑ / ↓: 再生・一時停止 ／ , .: 微小シーク（ほぼコマ送り）／ 設定のキー: 1秒・10秒・3/6/10倍速シーク
 */
function handlePlayerKey(e, P, { onToggle, keepRange = false } = {}) {
  if (!P || !P.v.getAttribute('src')) return false;
  const c = comboOf(e);
  if (!c) return false;
  if (c === ' ' || c === 'ArrowUp' || c === 'ArrowDown') { e.preventDefault(); onToggle ? onToggle() : P.toggle(); return true; }
  if (c === ',' || c === '.') { e.preventDefault(); if (!keepRange && P.clearRange) P.clearRange(); P.step(c === ',' ? -1 : 1); return true; }
  for (const a of keymap()) {
    const dir = c === a.fwd ? 1 : c === a.back ? -1 : 0;
    if (!dir) continue;
    e.preventDefault();
    if (a.speed) { if (!e.repeat) startShuttle(P, a.speed, dir, keyName(e), keepRange); }
    else { if (!keepRange && P.clearRange) P.clearRange(); P.skip(dir * a.sec); }
    return true;
  }
  return false;
}
/** このキーがプレイヤー操作に割り当てられているか（コード・ラベルのキーとの重なりの確認用） */
const playerKeyUse = (k) => { k = String(k || '').toLowerCase(); if (!k) return ''; const a = keymap().find((x) => x.back === k || x.fwd === k); return a ? a.label : ''; };

// ------------------------------------------------------------------ 映像の同期状態

/** このPCでの状態の短い説明 */
function syncLabel(g) {
  const v = (g && g.video) || {};
  if (v.state === 'copying') return { cls: 'warn', text: 'チームのフォルダに準備中' };
  if (v.state === 'failed') return { cls: 'err', text: 'エラー' };
  const st = S.sync[v.rel];
  if (!v.rel || !st) return { cls: 'sub', text: '確認中…' };
  if (!st.exists) return { cls: 'warn', text: 'このMacに未着（同期待ち）' };
  if (g.uploadedBy === S.me && !st.uploaded) return { cls: 'warn', text: 'Google ドライブへアップロード中' };
  if (window.KFR_WEB) return { cls: 'ok', text: '再生できます' };
  if (st.local) return { cls: 'ok', text: 'このMacに保存済み' };
  return { cls: '', text: `クラウド（このMacに${st.cachedPct}%）` };
}
/** メンバーごとの状態（各自のアプリが自分のファイルに書いたもの） */
function memberSync(g) {
  const out = [];
  const byEmail = {};
  for (const d of Object.values(TEAM.files)) {
    if (!d || !d.email || !d.sync) continue;
    const e = lc(d.email);
    const s = d.sync[g.id];
    if (!s) continue;
    if (!byEmail[e] || (s.t || 0) > (byEmail[e].t || 0)) byEmail[e] = s;
  }
  for (const [e, s] of Object.entries(byEmail)) out.push({ email: e, name: e === S.me ? '自分' : S.users[e] || e.split('@')[0], ...s });
  return out;
}
const SYNC_TEXT = { local: '保存済み', cloud: 'クラウドで再生可', missing: '未着', uploading: 'アップロード中' };
function memberSyncText(g) {
  const ms = memberSync(g);
  if (!ms.length) return { short: '', title: '' };
  const ok = ms.filter((m) => m.s === 'local' || m.s === 'cloud').length;
  return { short: `${ok}/${ms.length}人に届いています`, title: ms.map((m) => `${m.name}: ${SYNC_TEXT[m.s] || m.s}`).join('\n'), all: ok === ms.length };
}

// ------------------------------------------------------------------ テーマ・表示の切り替え

/** テーマ: system（デバイスに合わせる）/ light / dark。main 側の nativeTheme と連動し、system のときは macOS の設定に追従 */
const darkMQ = matchMedia('(prefers-color-scheme: dark)');
function themePref() { return ((S.db && S.db.settings) || S.localSettings || {}).theme || 'dark'; }
function applyTheme() {
  const pref = themePref();
  const dark = pref === 'system' ? darkMQ.matches : pref === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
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
/** 切り替えボタンの「選択中」表示を合わせる */
function syncViewToggle(root, key) { const v = viewMode(key); $$(`[data-vtog="${key}"] button`, root).forEach((b) => b.classList.toggle('on', b.dataset.v === v)); }
function viewToggle(key) {
  const v = viewMode(key);
  return `<div class="seg sm vtog" data-vtog="${key}" title="表示の切り替え"><button data-v="grid" class="${v === 'grid' ? 'on' : ''}" title="カード表示">▦ カード</button><button data-v="list" class="${v === 'list' ? 'on' : ''}" title="リスト表示">☰ リスト</button></div>`;
}

// ------------------------------------------------------------------ UI 小物

function toast(msg, kind = '', ms = 3200) {
  const t = document.createElement('div');
  t.className = 'toast ' + kind;
  t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => t.classList.add('out'), ms);
  setTimeout(() => t.remove(), ms + 400);
}

/** モーダル。content は HTML。ボタンは data-act を持つ要素。resolve(act, root) */
function modal(title, content, buttons = [['cancel', 'キャンセル', 'sec'], ['ok', 'OK', '']], { width = 460, onOpen } = {}) {
  return new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.className = 'ov';
    ov.innerHTML = `<div class="dlg" style="width:min(${width}px,92vw)">
      <div class="dlg-h"><h3>${esc(title)}</h3></div>
      <div class="dlg-b">${content}</div>
      <div class="dlg-f">${buttons.map(([a, l, k]) => `<button class="btn ${k || ''}" data-act="${a}">${esc(l)}</button>`).join('')}</div></div>`;
    const done = (act) => { ov.remove(); document.removeEventListener('keydown', onKey, true); resolve({ act, root: ov }); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); done('cancel'); }
      if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA' && !e.isComposing) {
        e.stopPropagation(); e.preventDefault();
        const last = buttons[buttons.length - 1]; done(last[0]);
      }
    };
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) done('cancel'); });
    ov.addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b && ov.contains(b)) { const vals = collect(ov); ov._vals = vals; done(b.dataset.act); } });
    document.addEventListener('keydown', onKey, true);
    $('#layer').appendChild(ov);
    const f = ov.querySelector('input,textarea,select');
    if (f) setTimeout(() => { f.focus(); if (f.select) f.select(); }, 30);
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

async function confirmBox(title, body, okLabel = '削除する', kind = 'danger') {
  const r = await modal(title, `<p class="muted">${esc(body)}</p>`, [['cancel', 'キャンセル', 'sec'], ['ok', okLabel, kind]]);
  return r.act === 'ok';
}

async function promptBox(title, labelText, value = '') {
  const r = await modal(title, `<label class="fld"><span>${esc(labelText)}</span><input type="text" name="v" value="${esc(value)}"></label>`);
  return r.act === 'ok' ? String(r.vals.v || '').trim() : null;
}

/** 小さなポップアップメニュー。items: [{label, value, color, checked, sep}] */
function popMenu(anchor, items) {
  return new Promise((resolve) => {
    document.querySelectorAll('.pop').forEach((p) => p.remove());
    const m = document.createElement('div');
    m.className = 'pop';
    m.innerHTML = items.map((it, i) => it.sep ? '<div class="pop-sep"></div>' :
      it.head ? `<div class="pop-head">${esc(it.head)}</div>` :
      `<button data-i="${i}">${it.color ? `<i class="dot" style="background:${esc(it.color)}"></i>` : ''}${esc(it.label)}${it.checked ? '<b class="pck">✓</b>' : ''}</button>`).join('');
    document.body.appendChild(m);
    const r = anchor.getBoundingClientRect();
    const mh = m.offsetHeight, mw = m.offsetWidth;
    m.style.left = clamp(r.left, 8, innerWidth - mw - 8) + 'px';
    m.style.top = (r.bottom + mh + 8 > innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4) + 'px';
    const close = (v) => { m.remove(); document.removeEventListener('mousedown', out, true); resolve(v); };
    const out = (e) => { if (!m.contains(e.target)) close(null); };
    m.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) close(items[+b.dataset.i].value); });
    setTimeout(() => document.addEventListener('mousedown', out, true), 0);
  });
}


/**
 * ラベルをまとめて付け外しするプルダウン（1つのクリップに複数のラベルが付く前提）。
 * チェックを付けたり外したりしてから、欄外をクリック（または Esc / Enter）で閉じると、まとめて反映する。
 * 複数のクリップを選んでいるときは「一部に付いている」状態（−）も表示する。
 */
function labelPicker(anchor, clipIds) {
  return new Promise((resolve) => {
    const clips = clipIds.map((id) => get('clips', id)).filter(Boolean);
    if (!clips.length) return resolve(0);
    const multi = labelSets().length > 1;
    const groups = labelSets().flatMap((st) => setGroups(st.id).map((g) => [{ ...g, name: multi ? `${st.name}／${g.name}` : g.name }, S.db.labels.filter((l) => l.groupId === g.id).sort(byOrder)]));
    const loose = S.db.labels.filter((l) => !get('labelGroups', l.groupId)).sort(byOrder);
    if (loose.length) groups.push([{ id: '', name: 'その他', color: '#6E7891' }, loose]);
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
      m.innerHTML = `<div class="lp-h"><b>${clips.length > 1 ? `${clips.length}本の` : ''}ラベル</b><small>チェックして、欄外をクリックで閉じる</small></div>
        ${groups.filter(([, ls]) => ls.length).map(([g, ls]) => `<div class="lp-g"><div class="pop-head">${esc(g.name)}${g.exclusive ? '（どれか1つ）' : ''}</div>
          <div class="lp-items">${ls.map((l) => `<button class="lp-i ${st[l.id]}" data-l="${l.id}" style="--c:${esc(g.color || '#6E7891')}"><span class="lp-box">${st[l.id] === 'all' ? '✓' : st[l.id] === 'some' ? '−' : ''}</span>${esc(l.name)}${l.key ? `<kbd>${esc(l.key.toUpperCase())}</kbd>` : ''}</button>`).join('')}</div></div>`).join('')}
        <div class="lp-f"><button class="link" data-lp="none">すべて外す</button><div class="hspacer"></div><button class="btn sm" data-lp="done">閉じる</button></div>`;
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
    const close = () => {
      m.remove();
      document.removeEventListener('mousedown', out, true);
      document.removeEventListener('keydown', key, true);
      const n = apply();
      if (n) toast(`${n}本のラベルを更新しました`);
      resolve(n);
    };
    const out = (e) => { if (!m.contains(e.target)) close(); };
    const key = (e) => { if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); close(); } };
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
function startJob(label) {
  const id = 'j' + rid();
  JOBS[id] = { id, label, state: 'queued', ratio: 0, message: '待機中…' };
  renderJobs();
  return id;
}
function renderJobs() {
  const el = $('#jobs');
  const list = Object.values(JOBS);
  el.innerHTML = list.map((j) => `<div class="job ${j.state}" title="${esc(j.message || '')}">
      <div class="job-l">${esc(j.label)}<small>${esc(j.message || '')}</small></div>
      <div class="job-bar"><i style="width:${Math.round((j.ratio || 0) * 100)}%"></i></div>
      ${j.state === 'running' || j.state === 'queued' ? `<button class="x" data-cancel="${j.id}" title="中止">×</button>` : ''}
    </div>`).join('');
}
function initJobs() {
  api.on('job', (j) => {
    JOBS[j.id] = Object.assign(JOBS[j.id] || {}, j);
    if (['done', 'cancelled'].includes(j.state)) setTimeout(() => { delete JOBS[j.id]; renderJobs(); }, j.state === 'done' ? 2500 : 1200);
    if (j.state === 'error') setTimeout(() => { delete JOBS[j.id]; renderJobs(); }, 8000);
    renderJobs();
  });
  $('#jobs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cancel]');
    if (b) api.cancelJob(b.dataset.cancel);
  });
}

/** ジョブ系APIのエラーを共通処理 */
function jobError(e) {
  if (e && e.cancelled) toast('中止しました');
  else toast((e && e.message ? e.message.split('\n')[0] : '失敗しました'), 'err', 6000);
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

async function loadThumb(img) {
  const id = img.dataset.clipthumb;
  const c = get('clips', id);
  if (!c) return;
  const g = game(c.gameId);
  if (!g) return;
  const t = c.start + Math.min(1.5, (c.end - c.start) / 2);
  const key = `${id}:${t.toFixed(1)}`;
  try {
    if (!thumbCache[key]) thumbCache[key] = api.clipThumb({ clipId: id, t, gameId: g.id, rel: gameRel(g) });
    const p = await thumbCache[key];
    if (p) { img.src = fileUrl(p); img.classList.add('ok'); }
  } catch (_) { delete thumbCache[key]; }
}
function observeThumbs(root) { root.querySelectorAll('img[data-clipthumb]:not(.ok)').forEach((i) => thumbObserver.observe(i)); }

/** プレイリストに追加するメニュー（クリップ・分析タブ共通） */
async function addToPlaylistMenu(anchor, clipIds) {
  if (!clipIds.length) return toast('クリップを選択してください');
  const pls = [...S.db.playlists].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const v = await popMenu(anchor, [{ label: '＋ 新しいプレイリスト…', value: '__new' }, ...(pls.length ? [{ sep: true }] : []),
    ...pls.map((p) => ({ label: `${p.name}（${(p.items || []).length}）`, value: p.id }))]);
  if (!v) return;
  let pl;
  if (v === '__new') {
    const name = await promptBox('新しいプレイリスト', '名前', `プレイリスト ${S.db.playlists.length + 1}`);
    if (!name) return;
    [pl] = put('playlists', { name, items: [], visibility: defaultVisibility(), createdAt: Date.now(), updatedAt: Date.now() });
  } else pl = get('playlists', v);
  const items = [...(pl.items || [])];
  let n = 0;
  for (const id of clipIds) if (!items.includes(id)) { items.push(id); n++; }
  put('playlists', { id: pl.id, items, updatedAt: Date.now() });
  toast(`「${pl.name}」に${n}本追加しました${n < clipIds.length ? `（${clipIds.length - n}本は追加済み）` : ''}`);
}

/** 入力欄にフォーカスがあるか（ショートカットを無効にする判定） */
const typing = () => { const a = document.activeElement; return a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable) && a.type !== 'range' && a.type !== 'checkbox'; };

/** キーボードイベント → 設定で使うキー名（英字は小文字） */
/* 日本語入力がONでも効くよう、英数字は物理キー(e.code)から判定する */
function keyName(e) {
  const m = /^(?:Key([A-Z])|Digit(\d)|Numpad(\d))$/.exec(e.code || '');
  if (m) return (m[1] || m[2] || m[3]).toLowerCase();
  return e.key.length === 1 ? e.key.toLowerCase() : e.key;
}

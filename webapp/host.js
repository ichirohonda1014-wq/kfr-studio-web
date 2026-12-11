'use strict';
/**
 * Web 版（iPad の Safari）の「つなぎ役」。
 * Mac 版では Electron（main.js・lib/team.js）が担っている「チームのフォルダの読み書き」を、
 * Google ドライブ API で行い、Mac 版と同じ形の window.api を画面（src/*.js）に渡す。
 *
 * - データの形・書き方は lib/team.js と同じ（自分のファイル 1 つにだけ書く）
 * - 他の人のファイルは約20秒ごとに更新時刻を確かめ、変わったものだけ取り直す
 * - 映像・画像は sw.js（Service Worker）が合言葉を付けて Google ドライブから読む（media/<ファイルID>）
 */
(() => {
  const qs = new URLSearchParams(location.search);
  const MOCK = qs.get('mock') || '';                       // 開発用: Mac の中の「Google ドライブのまね」
  const DRIVE = MOCK || 'https://www.googleapis.com';
  const SCOPE = 'https://www.googleapis.com/auth/drive';
  const FOLDER_MIME = 'application/vnd.google-apps.folder';
  const DIRS = { data: 'データ', people: 'メンバー', games: '試合映像', singles: 'クリップ素材', thumbs: 'サムネイル', fr: 'FILM ROOM' };
  const TEAM_DIR = '/kfr-team';                           // 画面側の S.team.dir（実際のパスはない）
  const POLL_MS = 20000;

  // 配ったリンク（#client=…&folder=…）から設定を受け取り、この端末に保存する（公開ページには書かない）
  (() => {
    const h = new URLSearchParams(location.hash.slice(1));
    if (h.get('client')) localStorage.setItem('kfr.clientId', h.get('client'));
    if (h.get('folder')) localStorage.setItem('kfr.folderId', h.get('folder'));
    if (h.get('client') || h.get('folder')) history.replaceState(null, '', location.pathname + location.search);
  })();

  const H = {
    token: '', exp: 0, email: '', gisClient: null, waiting: [],
    folderId: '', dirIds: {}, rel2id: {}, team: null,
    mineName: '', mineId: '', mine: null, files: {}, seen: {},
    saveTimer: 0, saving: false, dirty: false, pollTimer: 0,
    listeners: {},
  };
  const emit = (ch, data) => (H.listeners[ch] || []).forEach((f) => { try { f(data); } catch (e) { console.error(e); } });
  const lc = (s) => String(s || '').toLowerCase();
  const safe = (s) => lc(s).replace(/[^\w@.+-]/g, '_');
  const notWeb = () => Promise.reject(new Error('この操作は Mac 版の KEIO FILM ROOM Studio で行ってください'));

  // ---------------------------------------------------------------- 設定（この端末）
  const LS = {
    get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (_) { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} },
  };
  const DEFAULT_SETTINGS = { theme: 'dark', naturalScroll: true, gestureInvert: false, defaultVisibility: 'all', keymap: {} };
  const settings = () => Object.assign({}, DEFAULT_SETTINGS, LS.get('kfr.settings', {}));
  function machineId() {
    let m = localStorage.getItem('kfr.machine');
    if (!/^[0-9a-f]{12}$/.test(m || '')) {
      const b = new Uint8Array(6); crypto.getRandomValues(b);
      m = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
      localStorage.setItem('kfr.machine', m);
    }
    return m;
  }

  // ---------------------------------------------------------------- サインイン（Google）
  function saveToken(token, sec) {
    H.token = token; H.exp = Date.now() + (sec || 3600) * 1000;
    try { sessionStorage.setItem('kfr.token', JSON.stringify({ token, exp: H.exp })); } catch (_) {}
    sendToken();
    const w = H.waiting; H.waiting = []; w.forEach((f) => f(true));
    emit('auth', { ok: true });
  }
  (() => { try { const t = JSON.parse(sessionStorage.getItem('kfr.token') || 'null'); if (t && t.exp > Date.now() + 60e3) { H.token = t.token; H.exp = t.exp; } } catch (_) {} })();
  const tokenOk = () => !!H.token && Date.now() < H.exp - 60e3;

  function gis() {
    if (MOCK) return { requestAccessToken: () => setTimeout(() => saveToken('test-token', 3600), 50) };
    const clientId = localStorage.getItem('kfr.clientId') || '';
    if (!clientId) throw new Error('ログインの設定（クライアント ID）がありません。管理者から届いたリンクを開き直してください');
    if (!window.google || !google.accounts || !google.accounts.oauth2) throw new Error('Google のサインインの部品を読み込み中です。少し待ってからもう一度押してください');
    if (H.gisClient) return H.gisClient;
    H.gisClient = google.accounts.oauth2.initTokenClient({
      client_id: clientId, scope: SCOPE,
      callback: (r) => {
        const fail = (msg) => { H.authError = msg; const w = H.waiting; H.waiting = []; w.forEach((f) => f(false)); emit('auth', { ok: false, error: msg }); };
        if (r.error) {
          return fail(r.error === 'access_denied'
            ? 'Google がサインインを止めました。確認画面で「キャンセル」を押したか、大学・会社のアカウントの決まりで止められた可能性があります。もう一度押しても止まるときは、別の Google アカウント（Gmail など）で試すか、管理者に知らせてください'
            : `サインインできませんでした（${r.error}）`);
        }
        // Google の確認画面で「Google ドライブ…」のチェックを外すと、合言葉はもらえてもドライブを使えない
        const og = google.accounts.oauth2;
        if (og.hasGrantedAllScopes && !og.hasGrantedAllScopes(r, SCOPE)) {
          return fail('Google ドライブを使う許可にチェックが入っていませんでした。もう一度「Google でサインイン」を押し、確認画面で「Google ドライブのすべてのファイルの参照、編集、作成、削除」にチェックを入れて「続行」を押してください');
        }
        H.authError = '';
        saveToken(r.access_token, +r.expires_in);
      },
      error_callback: () => { const w = H.waiting; H.waiting = []; w.forEach((f) => f(false)); emit('auth', { ok: false, error: 'closed' }); },
    });
    return H.gisClient;
  }
  /** サインイン画面を出す（ボタンを押したときなど、利用者の操作の中で呼ぶ） */
  function signIn(first) {
    return new Promise((resolve) => {
      H.waiting.push(resolve);
      try { gis().requestAccessToken({ prompt: first ? 'select_account' : '' }); } catch (e) { H.waiting = H.waiting.filter((f) => f !== resolve); emit('auth', { ok: false, error: e.message }); resolve(false); }
    });
  }
  // 合言葉の期限が近いときは、画面を触ったついでに更新する（Safari は操作の中でないと画面を出せない）
  document.addEventListener('pointerdown', () => { if (H.token && Date.now() > H.exp - 5 * 60e3 && !H.waiting.length) signIn(false); }, true);
  /** 合言葉が必要。切れていたら「続ける」をお願いして待つ */
  function needToken() {
    if (tokenOk()) return Promise.resolve(true);
    return new Promise((resolve) => { H.waiting.push(resolve); emit('auth', { ok: false, expired: true }); });
  }

  // ---------------------------------------------------------------- Service Worker（映像に合言葉を付ける係）
  function sendToken() {
    const sw = navigator.serviceWorker && navigator.serviceWorker.controller;
    if (sw) sw.postMessage({ type: 'token', token: H.token, drive: DRIVE });
  }
  async function startSW() {
    if (!('serviceWorker' in navigator)) throw new Error('この画面では動画を再生できません（Safari で https のページとして開いてください）');
    await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((res) => { const to = setTimeout(res, 5000); navigator.serviceWorker.addEventListener('controllerchange', () => { clearTimeout(to); res(); }, { once: true }); });
    }
    navigator.serviceWorker.addEventListener('message', async (e) => {
      if (e.data && e.data.type === 'needToken') {
        await needToken();
        e.ports[0] && e.ports[0].postMessage({ token: H.token });
      }
    });
    sendToken();
  }

  // ---------------------------------------------------------------- Google ドライブ API
  async function req(method, path, { params = {}, body, headers = {}, raw = false, upload = false } = {}) {
    await needToken();
    const u = new URL(DRIVE + (upload ? '/upload' : '') + path);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    const go = () => fetch(u, { method, body, headers: { ...headers, Authorization: 'Bearer ' + H.token } });
    let r = await go();
    if (r.status === 401) { H.exp = 0; await needToken(); r = await go(); }
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      // Google が返した理由（例: insufficientPermissions = ドライブの許可のチェックがない）
      let reason = ''; let gmsg = '';
      try { const j = JSON.parse(t); reason = (j.error && j.error.errors && j.error.errors[0] && j.error.errors[0].reason) || (j.error && j.error.status) || ''; gmsg = (j.error && j.error.message) || ''; } catch (_) {}
      const noScope = /insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient authentication scopes/i.test(reason + ' ' + gmsg);
      const e = new Error(r.status === 404 ? 'Google ドライブにチームのフォルダが見つかりません（サインインしたアカウントにフォルダが共有されているか確かめてください）'
        : r.status === 403 && noScope ? 'Google ドライブを使う許可にチェックが入っていません。ページを開き直して「Google でサインイン」を押し、確認画面で「Google ドライブのすべてのファイルの参照、編集、作成、削除」にチェックを入れてください'
          : r.status === 403 ? `Google ドライブで許可されていません（サインインしたアカウントにフォルダが「編集者」で共有されているか確かめてください。Google の理由: ${reason || gmsg || '不明'}）`
            : `Google ドライブとの通信に失敗しました（${r.status}）`);
      if (r.status === 403 && noScope) H.token = '';
      e.status = r.status; e.detail = t.slice(0, 300);
      throw e;
    }
    return raw ? r : r.json();
  }
  const common = { supportsAllDrives: 'true' };
  async function children(folderId) {
    const out = []; let pageToken = '';
    do {
      const r = await req('GET', '/drive/v3/files', { params: {
        ...common, includeItemsFromAllDrives: 'true', pageSize: '1000',
        q: `'${folderId}' in parents and trashed = false`,
        fields: 'nextPageToken, files(id, name, mimeType, size, modifiedTime, md5Checksum)',
        ...(pageToken ? { pageToken } : {}),
      } });
      out.push(...r.files); pageToken = r.nextPageToken || '';
    } while (pageToken);
    return out;
  }
  const readText = async (id) => (await req('GET', `/drive/v3/files/${id}`, { params: { ...common, alt: 'media' }, raw: true })).text();
  const readJson = async (id) => JSON.parse(await readText(id));
  const validRec = (d) => d && typeof d === 'object' && d.rec && typeof d.rec === 'object' && !Array.isArray(d.rec);

  /*
   * 記録の控え（Mac 版の lib/team.js と同じ考え方。改善提案書 P2-1）
   *  - 自分の記録は、Google ドライブに書く前に、この iPad（ブラウザの保存場所 IndexedDB）にも控えを書く
   *  - 自分の記録ファイルが壊れていたら上書きせず「<名前>.broken-<日時>」として残し、控えから戻す
   *  - 通信の失敗などで読めないときは、開かずにエラーにする（空で上書きしない）
   *  - 控えの方が新しければ（前回 Google ドライブに保存できなかった）控えを使う
   */
  const BK = (() => {
    let dbp = null;
    const open = () => dbp || (dbp = new Promise((res, rej) => {
      const r = indexedDB.open('kfr-backup', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('files');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
    const run = async (mode, fn) => {
      const db = await open();
      return new Promise((res, rej) => {
        const t = db.transaction('files', mode); const q = fn(t.objectStore('files'));
        t.oncomplete = () => res(q ? q.result : undefined); t.onerror = () => rej(t.error);
      });
    };
    return {
      get: (k) => run('readonly', (st) => st.get(k)).catch(() => null),
      put: (k, v) => run('readwrite', (st) => st.put(JSON.parse(JSON.stringify(v)), k)).catch((e) => console.warn('backup', e)),
    };
  })();
  const mineKey = () => `${H.folderId}|mine|${H.mineName}`;
  const stampNow = () => { const d = new Date(), z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}`; };
  /** 同じ名前が複数あるとき（Google ドライブでは起こりうる）は、いちばん新しいものを使う */
  const newest = (list) => [...list].sort((a, b) => String(b.modifiedTime).localeCompare(String(a.modifiedTime)))[0];
  const stamp = (f) => `${f.modifiedTime}|${f.size}|${f.md5Checksum || ''}`;

  async function createJson(parentId, name, data) {
    const boundary = 'kfr' + Math.random().toString(16).slice(2);
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [parentId], mimeType: 'application/json' })}\r\n`
      + `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(data)}\r\n--${boundary}--`;
    const r = await req('POST', '/drive/v3/files', { upload: true, params: { ...common, uploadType: 'multipart', fields: 'id' }, body, headers: { 'Content-Type': `multipart/related; boundary=${boundary}` } });
    return r.id;
  }
  /** 壊れていた記録ファイルを、中身そのままで別の名前で残す（.json で終わらないので読まれない） */
  async function createRaw(parentId, name, text) {
    const boundary = 'kfr' + Math.random().toString(16).slice(2);
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [parentId], mimeType: 'text/plain' })}\r\n`
      + `--${boundary}\r\nContent-Type: text/plain\r\n\r\n${text}\r\n--${boundary}--`;
    const r = await req('POST', '/drive/v3/files', { upload: true, params: { ...common, uploadType: 'multipart', fields: 'id' }, body, headers: { 'Content-Type': `multipart/related; boundary=${boundary}` } });
    return r.id;
  }
  const updateJson = (id, data) => req('PATCH', `/drive/v3/files/${id}`, { upload: true, params: { ...common, uploadType: 'media', fields: 'id' }, body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' } });

  // ---------------------------------------------------------------- チームのフォルダ
  /** 映像・画像のフォルダの中身を覚える（相対パス → ファイルID） */
  async function scanMedia() {
    const map = {};
    for (const key of ['games', 'singles', 'thumbs', 'fr']) {
      const id = H.dirIds[key]; if (!id) continue;
      for (const f of await children(id)) if (f.mimeType !== FOLDER_MIME) map[`${DIRS[key]}/${f.name}`] = f.id;
    }
    H.rel2id = map;
    return map;
  }

  async function openTeam(me) {
    const folderId = localStorage.getItem('kfr.folderId') || '';
    if (!folderId) throw new Error('チームのフォルダが設定されていません。管理者から届いたリンクを開き直してください');
    const top = await children(folderId);
    const dir = (n) => (top.find((f) => f.mimeType === FOLDER_MIME && f.name === n) || {}).id || '';
    H.dirIds = { data: dir(DIRS.data), games: dir(DIRS.games), singles: dir(DIRS.singles), thumbs: dir(DIRS.thumbs), fr: dir(DIRS.fr) };
    if (!H.dirIds.data) throw new Error('チームのフォルダではないようです（「データ」フォルダがありません）');
    const dataItems = await children(H.dirIds.data);
    const teamFile = newest(dataItems.filter((f) => f.name === 'チーム.json'));
    if (!teamFile) throw new Error('チームのフォルダではないようです（「データ/チーム.json」がありません）');
    H.team = await readJson(teamFile.id);
    H.dirIds.people = (dataItems.find((f) => f.mimeType === FOLDER_MIME && f.name === DIRS.people) || {}).id || '';
    if (!H.dirIds.people) throw new Error('「データ/メンバー」フォルダがありません');
    H.folderId = folderId;

    // 自分のファイル
    H.mineName = `${safe(me.email)}__${machineId()}.json`;
    const list = (await children(H.dirIds.people)).filter((f) => f.name.endsWith('.json') && !f.name.startsWith('.'));
    const mineF = newest(list.filter((f) => f.name === H.mineName));
    let mine = null, note = null;
    if (mineF) {
      H.mineId = mineF.id;
      let text;
      try { text = await readText(mineF.id); } catch (e) {
        throw new Error(`自分の記録ファイルを読めませんでした（${e.message}）。通信を確かめて、開き直してください。記録は書き換えていません。`);
      }
      try { mine = JSON.parse(text); if (!validRec(mine)) throw new Error('形が違います'); } catch (_) {
        mine = null;
        const moved = `${H.mineName}.broken-${stampNow()}`;
        try { await createRaw(H.dirIds.people, moved, text); } catch (e) {
          throw new Error(`自分の記録ファイルが壊れていて、退避もできませんでした（${e.message}）。記録は書き換えていません。`);
        }
        note = { kind: 'broken', moved };
      }
    }
    const bk = await BK.get(mineKey());
    const bkOk = validRec(bk) ? bk : null;
    if (!mine && bkOk) { mine = bkOk; note = note ? { ...note, restored: true } : { kind: 'missing', restored: true }; }
    else if (mine && bkOk && (bkOk.updatedAt || 0) > (mine.updatedAt || 0)) { mine = bkOk; note = { kind: 'newer-local', restored: true }; }
    else if (note) note.restored = false;
    if (!mine) mine = { v: 1, email: me.email, name: me.name, rec: {} };
    mine.email = me.email; mine.name = me.name; mine.updatedAt = Date.now();
    H.mine = mine;
    H.health = { saveError: '', savedAt: 0, mineNote: note, missing: {}, broken: {}, clock: {} };
    await BK.put(mineKey(), mine);
    if (H.mineId) await updateJson(H.mineId, mine); else H.mineId = await createJson(H.dirIds.people, H.mineName, mine);

    // 全員のファイル（同じ名前が複数あれば新しいものを使う）
    const byName = {};
    for (const f of list) if (!byName[f.name] || String(f.modifiedTime) > String(byName[f.name].modifiedTime)) byName[f.name] = f;
    const files = {};
    const names = Object.keys(byName).filter((n) => n !== H.mineName);
    for (let i = 0; i < names.length; i += 6) {
      await Promise.all(names.slice(i, i + 6).map(async (n) => {
        try { files[n] = await readJson(byName[n].id); H.seen[n] = stamp(byName[n]); } catch (_) {}
      }));
    }
    files[H.mineName] = H.mine;
    H.files = files;
    await scanMedia();
    clearInterval(H.pollTimer);
    H.pollTimer = setInterval(() => { if (!document.hidden) poll(); }, POLL_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); else flush(); });
    LS.set('kfr.me', me);
    return { dir: TEAM_DIR, team: H.team, files, mine: H.mineName, me, health: JSON.parse(JSON.stringify(H.health)) };
  }

  let polling = false, lastScan = 0;
  async function poll() {
    if (polling || !H.dirIds.people || !tokenOk()) return;
    polling = true;
    try {
      const list = (await children(H.dirIds.people)).filter((f) => f.name.endsWith('.json') && !f.name.startsWith('.') && f.name !== H.mineName);
      const byName = {};
      for (const f of list) if (!byName[f.name] || String(f.modifiedTime) > String(byName[f.name].modifiedTime)) byName[f.name] = f;
      for (const [n, f] of Object.entries(byName)) {
        if (H.seen[n] === stamp(f)) continue;
        try { const d = await readJson(f.id); H.seen[n] = stamp(f); emit('team:changed', { file: n, data: d }); } catch (_) {}
      }
      for (const n of Object.keys(H.seen)) if (!byName[n]) { delete H.seen[n]; emit('team:changed', { file: n, data: null }); }
      if (Date.now() - lastScan > 60000) { lastScan = Date.now(); await scanMedia(); emit('present'); }
      H.lastSync = Date.now();
    } catch (e) { console.warn('poll', e); } finally { polling = false; }
  }

  /** 自分の変更を記録する（lib/team.js の write と同じ） */
  function write(patches) {
    const t = Date.now();
    for (const p of patches) {
      if (!p || !/^[\w-]+\/[\w@.+-]+$/.test(p.k || '')) continue;
      const r = H.mine.rec[p.k] || (H.mine.rec[p.k] = {});
      for (const [field, value] of Object.entries(p.f || {})) {
        if (value === undefined) continue;
        r[field] = [value, p.t || t];
      }
    }
    schedule();
  }
  function schedule() { H.dirty = true; clearTimeout(H.saveTimer); H.saveTimer = setTimeout(flush, 1200); emit('saving', { pending: true }); }
  async function flush() {
    clearTimeout(H.saveTimer);
    if (!H.dirty || !H.mine || !H.mineId) return;
    if (H.saving) { H.saveTimer = setTimeout(flush, 800); return; }
    H.saving = true; H.dirty = false;
    try {
      H.mine.updatedAt = Date.now();
      await BK.put(mineKey(), H.mine); // 先にこの iPad の控えへ
      await updateJson(H.mineId, H.mine);
      emit('saving', { pending: H.dirty, savedAt: Date.now() });
    } catch (e) {
      H.dirty = true;
      emit('saving', { pending: true, error: e.message });
      H.saveTimer = setTimeout(flush, 15000); // 電波がないときなどは後でもう一度
    } finally { H.saving = false; }
  }
  window.addEventListener('pagehide', () => { if (H.dirty) flush(); });
  window.addEventListener('online', () => { if (H.dirty) flush(); });

  const relOf = (p) => (p && p.startsWith(TEAM_DIR + '/') ? p.slice(TEAM_DIR.length + 1) : '');

  // ---------------------------------------------------------------- 画面に渡す（Mac 版の window.api と同じ名前）
  window.KFR_WEB = {
    fileUrl: (p) => { const id = H.rel2id[relOf(p)]; return id ? `media/${id}` : ''; },
    signIn, flush, poll, tokenOk, needToken, startSW, authError: () => H.authError || '',
    state: () => ({ email: H.email, exp: H.exp, dirty: H.dirty, lastSync: H.lastSync, folderId: H.folderId }),
    hasConfig: () => !!localStorage.getItem('kfr.clientId') && !!localStorage.getItem('kfr.folderId'),
    async whoAmI() {
      if (MOCK) { H.email = lc(qs.get('email') || 'coach@test.kfr'); return { email: H.email, name: '' }; }
      const r = await req('GET', '/drive/v3/about', { params: { fields: 'user(emailAddress,displayName)' } });
      H.email = lc(r.user.emailAddress);
      return { email: H.email, name: r.user.displayName || '' };
    },
    savedMe: () => LS.get('kfr.me', null),
    signOut() {
      try { if (!MOCK && H.token && google.accounts.oauth2.revoke) google.accounts.oauth2.revoke(H.token, () => {}); } catch (_) {}
      sessionStorage.removeItem('kfr.token'); localStorage.removeItem('kfr.me');
      H.token = ''; H.exp = 0;
    },
  };

  window.api = {
    env: { web: true },
    on: (ch, f) => { (H.listeners[ch] || (H.listeners[ch] = [])).push(f); },
    localGet: async () => ({ games: {}, settings: settings(), paths: { root: '', exports: '', share: '', thumbs: '', app: '' }, font: false, free: null, version: window.KFR_WEB_VERSION || '', build: 'web' }),
    settings: async (patch) => { const s = { ...LS.get('kfr.settings', {}), ...patch }; LS.set('kfr.settings', s); return s; },
    setTheme: async (theme) => { const s = { ...LS.get('kfr.settings', {}), theme }; LS.set('kfr.settings', s); return theme; },
    diskFree: async () => null,

    teamOpen: async ({ me }) => openTeam(me),
    teamWrite: async (patches) => write(patches),
    // 画面の上の帯（記録の状態）から呼ばれるもの。Web 版は自分の記録の控えだけ（他の人の写しはまだない）
    teamHealth: async () => JSON.parse(JSON.stringify(H.health || {})),
    teamFlush: async () => { H.dirty = true; await flush(); return !H.dirty; },
    teamDismissNote: async () => { if (H.health) { H.health.mineNote = null; emit('team:health', JSON.parse(JSON.stringify(H.health))); } return true; },
    teamName: async (name) => { if (H.mine) { H.mine.name = name; const m = LS.get('kfr.me', {}); LS.set('kfr.me', { ...m, name }); schedule(); } },
    teamMeta: async (key, value) => { if (H.mine && key === 'sync' && JSON.stringify(H.mine.sync) !== JSON.stringify(value)) { H.mine.sync = value; schedule(); } },
    teamClose: async () => { await flush(); clearInterval(H.pollTimer); },
    teamWebUrl: async () => (H.folderId ? `https://drive.google.com/drive/folders/${H.folderId}` : ''),
    teamExists: async (rels) => Object.fromEntries(rels.map((r) => [r, !!H.rel2id[r]])),
    teamSyncState: async (rels) => Object.fromEntries(rels.map((r) => [r, H.rel2id[r] ? { exists: true, local: false, cachedPct: 0, uploaded: true } : { exists: false }])),
    teamStatus: async () => ({}),
    teamRemove: notWeb, teamCreate: notWeb, teamPick: notWeb,

    clipThumb: async ({ gameId }) => {
      const g = (window.S && S.db && S.db.games || []).find((x) => x.id === gameId);
      return g && g.thumbRel && H.rel2id[g.thumbRel] ? `${TEAM_DIR}/${g.thumbRel}` : null;
    },
    openExternal: async (url) => { window.open(url, '_blank', 'noopener'); },
    openPath: async () => { toast('iPad では開けません（Mac 版で開いてください）'); },
    reveal: async () => { toast('iPad では開けません（Mac 版で開いてください）'); },
    cancelJob: async () => {},
    checkUpdate: async () => ({ available: false, current: window.KFR_WEB_VERSION || '' }),
    dismissUpdate: async () => {}, installUpdate: notWeb,

    // Mac 版だけの操作（映像の追加・書き出し・FILM ROOM へ送る など）
    pickVideos: notWeb, pickDir: notWeb, pickSave: notWeb, pathForFile: () => '', startDrag: () => {},
    probeGames: notWeb, linkGameFile: notWeb, relinkGame: notWeb, dropLocal: notWeb, gameThumb: notWeb,
    addGame: notWeb, joinGames: notWeb, exportClips: notWeb, exportPlaylist: notWeb,
    sharePrepare: notWeb, shareRead: notWeb, shareRemove: async () => {}, frSave: notWeb, frDelete: notWeb,
  };
})();

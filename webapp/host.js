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
  const DIRS = { data: 'データ', people: 'メンバー', games: '試合映像', singles: 'クリップ素材', thumbs: 'サムネイル', fr: 'FILM ROOM', pages: '選手ページ', shareMedia: '共有用' };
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
  const notWeb = () => Promise.reject(new Error('この操作は Mac 版の Keio Film Studio で行ってください'));

  // ---------------------------------------------------------------- 設定（この端末）
  const LS = {
    get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (_) { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} },
  };
  const DEFAULT_SETTINGS = { theme: 'dark', naturalScroll: true, gestureInvert: false, keymap: {} }; // 公開範囲の既定は書かない（クリップは「自分だけ」、プレイリストは「全員」。core.js defaultVisibility）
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
  /*
   * ver2: ログインをこの端末に覚える（サーバーなしでできる範囲）
   *  - Google の合言葉（約1時間有効）を localStorage に置く。タブを閉じて開き直しても、1時間以内なら何も聞かない
   *  - それより後は、覚えた人（kfr.me）で「〇〇 として続ける」を1回押すだけ（パスワードは聞かれない。
   *    ブラウザが Google にログインしたままなら、Google の画面は一瞬出て自動で閉じる）
   *  - 何も押さずに入り直すことはできない: 長く使える合言葉（refresh token）を受け取るには、
   *    秘密の鍵を持つサーバーが必要なため（このアプリはサーバーを使わない）
   */
  function saveToken(token, sec) {
    H.token = token; H.exp = Date.now() + (sec || 3600) * 1000;
    try { localStorage.setItem('kfr.token', JSON.stringify({ token, exp: H.exp })); } catch (_) {}
    sendToken();
    const w = H.waiting; H.waiting = []; w.forEach((f) => f(true));
    emit('auth', { ok: true });
  }
  (() => {
    try {
      const t = JSON.parse(localStorage.getItem('kfr.token') || sessionStorage.getItem('kfr.token') || 'null');
      if (t && t.exp > Date.now() + 60e3) { H.token = t.token; H.exp = t.exp; }
    } catch (_) {}
  })();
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
  function signIn(first, hint) {
    const who = hint || H.email || (LS.get('kfr.me', null) || {}).email || '';
    return new Promise((resolve) => {
      H.waiting.push(resolve);
      try { gis().requestAccessToken({ prompt: first ? 'select_account' : '', ...(who && !first ? { login_hint: who, hint: who } : {}) }); } catch (e) { H.waiting = H.waiting.filter((f) => f !== resolve); emit('auth', { ok: false, error: e.message }); resolve(false); }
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
  /** 映像・画像の大きさと種類を先に教える（Service Worker が1つずつ聞き直さなくて済む。v2.1） */
  function sendMeta() {
    const sw = navigator.serviceWorker && navigator.serviceWorker.controller;
    if (sw && H.meta) sw.postMessage({ type: 'meta', meta: H.meta });
  }
  async function startSW() {
    if (!('serviceWorker' in navigator)) throw new Error('この画面では動画を再生できません（Safari で https のページとして開いてください）');
    await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((res) => { const to = setTimeout(res, 8000); navigator.serviceWorker.addEventListener('controllerchange', () => { clearTimeout(to); res(); }, { once: true }); });
    }
    // 初めて開いたとき、Service Worker がまだこのページを受け持っていないと映像を読めない（iPad の Safari で起きた）。
    // そのときは1回だけ開き直す（開き直すと受け持つ）
    if (!navigator.serviceWorker.controller && !sessionStorage.getItem('kfr.swReload')) {
      sessionStorage.setItem('kfr.swReload', '1');
      location.reload();
      await new Promise(() => {});
    }
    sessionStorage.removeItem('kfr.swReload');
    navigator.serviceWorker.addEventListener('message', async (e) => {
      if (e.data && e.data.type === 'needToken') {
        await needToken();
        e.ports[0] && e.ports[0].postMessage({ token: H.token, drive: DRIVE });
      }
      if (e.data && e.data.type === 'needMeta') e.ports[0] && e.ports[0].postMessage({ meta: H.meta || null }); // 休んでいた係が起き直したとき
    });
    // 開いている途中で新しい版の係に入れ替わったら、合言葉とファイルの情報を渡し直す（v2.1。前の版から上がったときに映像が出なかった）
    navigator.serviceWorker.addEventListener('controllerchange', () => { sendToken(); sendMeta(); });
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
      range: (prefix) => run('readonly', (st) => st.getAll(IDBKeyRange.bound(prefix, prefix + '\uffff'))).catch(() => []),
      drop: (prefix) => run('readwrite', (st) => st.delete(IDBKeyRange.bound(prefix, prefix + '\uffff'))).catch(() => {}),
    };
  })();

  /*
   * 読み込みを速くするための取り置き（v2.1）。記録の決まり・合成は変えない
   *  - 記録のファイルは、時刻・大きさ・中身の印（stamp）が前と同じなら、Google ドライブから取り直さずに取り置きを使う。
   *    どのファイルがあるかは毎回 Google ドライブに聞く（消えた人の記録を、取り置きで出し続けることはしない）
   *  - 自分の記録は安全のため取り置きを使わず、いつも読む
   *  - サインアウトすると消す
   */
  const CACHE = 'cache|';
  const cacheKey = (name) => `${CACHE}${H.folderId}|${name}`;
  async function loadCache(folderId) {
    const m = {};
    for (const x of (await BK.range(`${CACHE}${folderId}|`)) || []) if (x && x.name && x.stamp) m[x.name] = x;
    return m;
  }
  /** 取り置きと同じなら取り置き、違えば Google ドライブから（取り置きも新しくする） */
  async function readCached(f, cache) {
    const c = cache && cache[f.name];
    if (c && c.stamp === stamp(f)) return c.data;
    const data = await readJson(f.id);
    BK.put(cacheKey(f.name), { name: f.name, stamp: stamp(f), data });
    return data;
  }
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
  const MEDIA_KEYS = ['games', 'singles', 'thumbs', 'fr', 'shareMedia'];
  async function scanMedia(list = children) {
    const map = {}, meta = {};
    const keys = MEDIA_KEYS.filter((k) => H.dirIds[k]);
    const lists = await Promise.all(keys.map((k) => list(H.dirIds[k]))); // 同時に聞く（v2.1）
    keys.forEach((key, i) => {
      for (const f of lists[i]) if (f.mimeType !== FOLDER_MIME) {
        map[`${DIRS[key]}/${f.name}`] = f.id;
        meta[f.id] = { size: +f.size || 0, mimeType: f.mimeType || '', name: f.name, stamp: stamp(f) };
      }
    });
    H.rel2id = map; H.meta = meta;
    sendMeta();
    return map;
  }

  /*
   * フォルダの一覧の先読み（v2.1）: 前に開いたときのフォルダの番号を覚えておき、開くときに全部いっぺんに聞く。
   * 番号はいつも今の一覧で確かめてから使うので、フォルダが作り直されていても間違ったものは読まない。
   */
  const PRE = new Map();
  function prefetch() {
    const folderId = localStorage.getItem('kfr.folderId') || '';
    if (!folderId || !tokenOk() || PRE.size) return;
    const d = LS.get('kfr.dirs', null);
    const ids = [folderId, ...(d && d.folderId === folderId ? d.ids : [])];
    for (const id of new Set(ids)) { const p = children(id); p.catch(() => {}); PRE.set(id, p); }
    setTimeout(() => PRE.clear(), 30000); // 使わなかった古い一覧は捨てる
  }
  /** 先読みがあればそれを1回だけ使う。失敗していたら聞き直す */
  function listOnce(id) {
    const p = PRE.get(id); PRE.delete(id);
    return p ? p.catch(() => children(id)) : children(id);
  }

  async function openTeam(me) {
    const folderId = localStorage.getItem('kfr.folderId') || '';
    if (!folderId) throw new Error('チームのフォルダが設定されていません。管理者から届いたリンクを開き直してください');
    const prog = (ratio, text) => emit('team:progress', { ratio, text }); // 読み込みの割合（画面に出す。ver2）
    prog(0.05, 'Google ドライブにつないでいます…');
    prefetch();
    const cacheP = loadCache(folderId);
    const top = await listOnce(folderId);
    const dir = (n) => (top.find((f) => f.mimeType === FOLDER_MIME && f.name === n) || {}).id || '';
    H.dirIds = { data: dir(DIRS.data), games: dir(DIRS.games), singles: dir(DIRS.singles), thumbs: dir(DIRS.thumbs), pages: dir(DIRS.pages), shareMedia: dir(DIRS.shareMedia) };
    if (!H.dirIds.data) throw new Error('チームのフォルダではないようです（「データ」フォルダがありません）');
    H.folderId = folderId;
    const mediaP = scanMedia(listOnce); mediaP.catch(() => {}); // 映像の一覧は、記録を読むのと同時に
    const dataItems = await listOnce(H.dirIds.data);
    const teamFile = newest(dataItems.filter((f) => f.name === 'チーム.json'));
    if (!teamFile) throw new Error('チームのフォルダではないようです（「データ/チーム.json」がありません）');
    prog(0.1, 'チームの情報を読んでいます…');
    const cache = await cacheP;
    const teamP = readCached(teamFile, cache); teamP.catch(() => {});
    H.dirIds.people = (dataItems.find((f) => f.mimeType === FOLDER_MIME && f.name === DIRS.people) || {}).id || '';
    if (!H.dirIds.people) throw new Error('「データ/メンバー」フォルダがありません');
    LS.set('kfr.dirs', { folderId, ids: [H.dirIds.data, H.dirIds.people, ...MEDIA_KEYS.map((k) => H.dirIds[k])].filter(Boolean) });

    // 自分のファイル
    H.mineName = `${safe(me.email)}__${machineId()}.json`;
    const list = (await listOnce(H.dirIds.people)).filter((f) => f.name.endsWith('.json') && !f.name.startsWith('.'));
    H.team = await teamP;
    // 全員のファイル（同じ名前が複数あれば新しいものを使う）。自分の記録を読む・書くのと同時に読む
    const byName = {};
    for (const f of list) if (!byName[f.name] || String(f.modifiedTime) > String(byName[f.name].modifiedTime)) byName[f.name] = f;
    const files = {};
    const names = Object.keys(byName).filter((n) => n !== H.mineName);
    let done = 0;
    prog(0.2, `メンバーの記録を読んでいます（0 / ${names.length}）`);
    const othersP = (async () => {
      const q = [...names];
      const one = async () => {
        for (let n = q.shift(); n; n = q.shift()) {
          try { files[n] = await readCached(byName[n], cache); H.seen[n] = stamp(byName[n]); } catch (_) {}
          done++; prog(0.2 + 0.65 * done / names.length, `メンバーの記録を読んでいます（${done} / ${names.length}）`);
        }
      };
      await Promise.all(Array.from({ length: 8 }, one));
    })();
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

    await othersP;
    files[H.mineName] = H.mine;
    H.files = files;
    prog(0.88, '映像の一覧を読んでいます…');
    await mediaP;
    PRE.clear();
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
        try { const d = await readCached(f, null); H.seen[n] = stamp(f); emit('team:changed', { file: n, data: d }); } catch (_) {}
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
    fileUrl: (p) => { if (/^webfile:/.test(p || '')) return (LOCAL[p] || {}).url || ''; const id = H.rel2id[relOf(p)]; return id ? `media/${id}` : ''; },
    signIn, flush, poll, prefetch, tokenOk, needToken, startSW, authError: () => H.authError || '',
    state: () => ({ email: H.email, exp: H.exp, dirty: H.dirty, lastSync: H.lastSync, folderId: H.folderId }),
    hasConfig: () => !!localStorage.getItem('kfr.clientId') && !!localStorage.getItem('kfr.folderId'),
    // 貼り付けた専用のリンク（…#client=…&folder=…）から設定を覚える。ホーム画面に追加したアプリは
    // Safari と保存場所が別なので、そこでは一度リンクを貼ってもらう（iPad の決まり）
    setConfigFromLink: (text) => {
      const s = String(text || '');
      const i = s.indexOf('#');
      const h = new URLSearchParams(i >= 0 ? s.slice(i + 1) : s);
      const client = (h.get('client') || '').trim(), folder = (h.get('folder') || '').trim();
      if (!client || !folder) return false;
      localStorage.setItem('kfr.clientId', client);
      localStorage.setItem('kfr.folderId', folder);
      return true;
    },
    async whoAmI() {
      if (MOCK) { H.email = lc(qs.get('email') || 'coach@test.kfr'); return { email: H.email, name: '' }; }
      const r = await req('GET', '/drive/v3/about', { params: { fields: 'user(emailAddress,displayName)' } });
      H.email = lc(r.user.emailAddress);
      return { email: H.email, name: r.user.displayName || '' };
    },
    savedMe: () => LS.get('kfr.me', null),
    signOut() {
      try { if (!MOCK && H.token && google.accounts.oauth2.revoke) google.accounts.oauth2.revoke(H.token, () => {}); } catch (_) {}
      sessionStorage.removeItem('kfr.token'); localStorage.removeItem('kfr.token'); localStorage.removeItem('kfr.me');
      H.token = ''; H.exp = 0;
      // 取り置き（ほかの人の記録・サムネイル）は、この端末に残さない。自分の記録の控えは残す
      const sw = navigator.serviceWorker && navigator.serviceWorker.controller;
      if (sw) sw.postMessage({ type: 'forget' });
      return BK.drop(CACHE);
    },
  };


  // ---------------------------------------------------------------- この端末のファイル（試合映像・クリップの追加。利用者の指定でウェブ版でもできるように）
  // ブラウザでそのまま再生できる映像だけを、変換せずに Google ドライブへアップロードする。
  // 変換が必要な映像・複数のファイルをつなげるのは Mac 版だけ（そう案内する）。
  const LOCAL = {};   // 'webfile:<番号>' → { file, url }
  const THUMBS = {};  // 'webthumb:<番号>' → Blob（JPEG）
  let localSeq = 0;
  const JOBC = {};    // 中止を押した仕事
  function addLocal(file) { const k = `webfile:${++localSeq}`; LOCAL[k] = { file, url: URL.createObjectURL(file) }; return k; }
  function pickFiles() {
    return new Promise((resolve) => {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.multiple = true; inp.accept = 'video/*,.mp4,.mov,.m4v';
      inp.style.display = 'none'; document.body.appendChild(inp);
      let fin = false;
      const end = (list) => { if (fin) return; fin = true; inp.remove(); resolve(list); };
      inp.addEventListener('change', () => end([...inp.files].map(addLocal)), { once: true });
      inp.addEventListener('cancel', () => end([]), { once: true });
      inp.click();
    });
  }
  const sanitize = (s) => String(s || '').replace(/[\/\\:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 90) || 'clip';
  const ymd = (ms) => { const d = new Date(ms || Date.now()), z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; };
  /** ブラウザで再生できるか確かめ、長さ・大きさを読み、サムネイルを作る */
  async function probeLocal(k) {
    const L = LOCAL[k]; if (!L) throw new Error('ファイルが見つかりません');
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    const ok = await new Promise((res) => {
      const to = setTimeout(() => res(false), 30000);
      v.addEventListener('loadeddata', () => { clearTimeout(to); res(v.videoWidth > 0 && v.duration > 0); }, { once: true });
      v.addEventListener('error', () => { clearTimeout(to); res(false); }, { once: true });
      v.src = L.url;
    });
    if (!ok) throw new Error('このブラウザでは再生できない形式の映像です。Mac 版で追加してください（Mac 版は再生できる形に変換します）');
    const info = {
      duration: v.duration, width: v.videoWidth, height: v.videoHeight, fps: 0, vcodec: '', acodec: '',
      hasAudio: v.audioTracks ? v.audioTracks.length > 0 : (v.mozHasAudio != null ? v.mozHasAudio : true),
      size: L.file.size, format: (L.file.name.match(/\.([^.]+)$/) || ['', 'mp4'])[1].toLowerCase(),
    };
    let thumb = null;
    try {
      v.currentTime = Math.min(info.duration * 0.1, 600);
      await new Promise((res) => { v.addEventListener('seeked', res, { once: true }); setTimeout(res, 8000); });
      const c = document.createElement('canvas'); c.width = 480; c.height = Math.round(480 * info.height / info.width);
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.82));
      if (blob) { thumb = `webthumb:${++localSeq}`; THUMBS[thumb] = blob; }
    } catch (_) {}
    v.removeAttribute('src'); v.load();
    return { file: k, info, thumb, cloudOnly: false, duplicateOf: null, inTeam: '', title: L.file.name.replace(/\.[^.]+$/, ''), date: ymd(L.file.lastModified), asIsPossible: true };
  }
  // ---------------------------------------------------------------- 選手への共有（サインインなしの選手ページ）
  // ウェブ版は、公開用のファイルと、そこで使う映像だけを1つずつ「リンクを知っている全員（閲覧者）」にする（フォルダごとは公開しない）
  const PUBLIC_DONE = new Set();
  async function makePublic(id) {
    if (PUBLIC_DONE.has(id)) return;
    try {
      await req('POST', `/drive/v3/files/${id}/permissions`, { params: { ...common, fields: 'id' },
        body: JSON.stringify({ type: 'anyone', role: 'reader', allowFileDiscovery: false }), headers: { 'Content-Type': 'application/json' } });
    } catch (e) {
      if (e.status === 403) {
        const why = (/"reason":\s*"([^"]+)"/.exec(e.detail || '') || [])[1] || '不明';
        throw Object.assign(new Error('Google ドライブで「リンクを知っている全員」に公開できませんでした。チームのフォルダの持ち主のアカウント（大学・会社のアカウントなど）の設定で、外への公開が禁止されている可能性があります。'
          + `（Google の理由: ${why}）`), { code: 'nopublic' });
      }
      throw e;
    }
    PUBLIC_DONE.add(id);
  }
  async function sharePublish({ rel, payload }) {
    await scanMedia(); // アップロードしたばかりの映像も見つけられるように
    // まだ Google ドライブに無い映像は、今回は外して公開し、あとで足す
    const { payload: out, missing, waiting } = KFRShare.withIds(payload, H.rel2id, { dropMissing: true });
    for (const id of new Set(KFRShare.payloadRels(out))) await makePublic(id);
    if (!H.dirIds.pages) H.dirIds.pages = await createFolder(H.folderId, DIRS.pages);
    const name = rel.split('/').pop();
    const ex = newest((await children(H.dirIds.pages)).filter((f) => f.name === name));
    let fileId;
    if (ex) { fileId = ex.id; await updateJson(fileId, out); } else fileId = await createJson(H.dirIds.pages, name, out);
    await makePublic(fileId);
    return { fileId, missing, waiting };
  }
  /** 選手がこの選手ページを開けるか、鍵だけで確かめる（このページの場所から聞くので、鍵の「ウェブサイトの制限」にそのまま合う） */
  const shareCheck = ({ apiKey, fileId }) => KFRShare.checkAccess({ apiKey, fileId, fetchFn: (u, o) => fetch(u, o), base: DRIVE });
  const shareViews = ({ apiKey, sheetId }) => KFRShare.fetchViews({ apiKey, sheetId, fetchFn: (u, o) => fetch(u, o), base: DRIVE });
  /** URL を作り直すとき: 前の公開用のファイルの公開をやめて、「データ」の中へ移す（消さない） */
  async function shareUnpublish({ rel }) {
    if (!H.dirIds.pages) return false;
    const name = rel.split('/').pop();
    const ex = newest((await children(H.dirIds.pages)).filter((f) => f.name === name));
    if (!ex) return false;
    await req('DELETE', `/drive/v3/files/${ex.id}/permissions/anyoneWithLink`, { params: common, raw: true }).catch(() => {});
    await req('PATCH', `/drive/v3/files/${ex.id}`, { params: { ...common, addParents: H.dirIds.data, removeParents: H.dirIds.pages, fields: 'id' },
      body: JSON.stringify({ name: name.replace(/\.json$/, '') + '-' + Date.now() + '.json' }), headers: { 'Content-Type': 'application/json' } });
    PUBLIC_DONE.delete(ex.id);
    return true;
  }
  async function createFolder(parentId, name) {
    const r = await req('POST', '/drive/v3/files', { params: { ...common, fields: 'id' }, body: JSON.stringify({ name, parents: [parentId], mimeType: FOLDER_MIME }), headers: { 'Content-Type': 'application/json' } });
    return r.id;
  }
  /** 試合映像・クリップ素材・サムネイルのフォルダ（なければ作る） */
  async function ensureDir(key) {
    if (!H.dirIds[key]) H.dirIds[key] = await createFolder(H.folderId, DIRS[key]);
    return H.dirIds[key];
  }
  /**
   * 大きなファイルを、少しずつ（8MB ごと）Google ドライブへ送る（途切れても続きから送り直す）
   * https://developers.google.com/drive/api/guides/manage-uploads#resumable
   */
  async function uploadBlob(parentId, name, blob, onProgress = () => {}, cancelled = () => false) {
    await needToken();
    const init = await fetch(`${DRIVE}/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + H.token, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': blob.type || 'application/octet-stream', 'X-Upload-Content-Length': String(blob.size) },
      body: JSON.stringify({ name, parents: [parentId] }),
    });
    if (!init.ok) throw new Error(init.status === 403 ? 'Google ドライブで許可されていません（フォルダが「編集者」で共有されているか確かめてください）' : `アップロードを始められませんでした（${init.status}）`);
    const loc = init.headers.get('Location') || init.headers.get('location');
    if (!loc) throw new Error('アップロードを始められませんでした（Google ドライブから送り先が返ってきませんでした）');
    const CH = 8 * 1024 * 1024; // 256KB の倍数
    let off = 0;
    while (off < blob.size || blob.size === 0) {
      if (cancelled()) { fetch(loc, { method: 'DELETE' }).catch(() => {}); throw Object.assign(new Error('中止しました'), { cancelled: true }); }
      const end = Math.min(off + CH, blob.size);
      let r = null;
      for (let tries = 0; ; tries++) {
        try {
          r = await fetch(loc, { method: 'PUT', headers: { 'Content-Range': blob.size ? `bytes ${off}-${end - 1}/${blob.size}` : 'bytes */0' }, body: blob.slice(off, end) });
          if (r.status >= 500) throw new Error(String(r.status));
          break;
        } catch (e) {
          if (tries >= 6) throw new Error('通信が切れて、アップロードを続けられませんでした。もう一度追加してください');
          await new Promise((res) => setTimeout(res, 1500 * (tries + 1)));
          // どこまで届いたかを聞いてから続ける
          try {
            const q = await fetch(loc, { method: 'PUT', headers: { 'Content-Range': `bytes */${blob.size}` } });
            if (q.status === 200 || q.status === 201) { onProgress(1); return (await q.json()).id; }
            const rg = q.headers.get('Range'); if (rg) off = +rg.split('-')[1] + 1;
          } catch (_) {}
        }
      }
      if (r.status === 200 || r.status === 201) { onProgress(1); return (await r.json()).id; }
      if (r.status !== 308) throw new Error(`アップロードに失敗しました（${r.status}）`);
      const rg = r.headers.get('Range');
      off = rg ? +rg.split('-')[1] + 1 : end;
      onProgress(blob.size ? off / blob.size : 1);
    }
    throw new Error('アップロードが終わりませんでした');
  }
  function job(id, patch) { if (id) emit('job', { id, ...patch }); }

  // ---------------------------------------------------------------- 書き出し（再生しながら録画。webapp/record.js）
  const recItem = (it, extra = {}) => ({ url: H.rel2id[it.rel] ? `media/${H.rel2id[it.rel]}` : '', start: it.start, end: it.end, title: it.title, telop: it.telop, ...extra });
  async function recordJob(jobId, label, items, opts, name) {
    if (!window.KFR_REC || !KFR_REC.supported()) throw new Error('このブラウザでは書き出しができません（Safari・Chrome の新しい版で開いてください）');
    if (items.some((x) => !x.url)) throw new Error('映像がまだ Google ドライブに届いていないクリップがあります');
    job(jobId, { state: 'running', ratio: 0, message: '再生しながら録画しています（この画面を開いたままにしてください）', label });
    try {
      const r = await KFR_REC.record(items, { ...opts, cancelled: () => !!JOBC[jobId], onProgress: (x, m) => job(jobId, { ratio: x, message: `録画中 ${Math.round(x * 100)}%  ${m || ''}` }) });
      const file = sanitize(name) + r.ext;
      KFR_REC.download(r.blob, file);
      job(jobId, { state: 'done', ratio: 1, message: 'ダウンロードしました' });
      return { output: file, size: r.blob.size };
    } catch (e) {
      job(jobId, { state: e.cancelled ? 'cancelled' : 'error', message: e.message });
      throw e;
    }
  }

  window.api = {
    env: { web: true },
    on: (ch, f) => { (H.listeners[ch] || (H.listeners[ch] = [])).push(f); },
    localGet: async () => ({ games: {}, settings: settings(), paths: { root: '', exports: '', share: '', thumbs: '', app: '' }, font: true, free: null, version: window.KFR_WEB_VERSION || '', build: 'web' }),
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
      const g = ((typeof S !== 'undefined' && S.db && S.db.games) || []).find((x) => x.id === gameId); // S は window には付かない（v2.1 まで、いつも「なし」になっていた）
      return g && g.thumbRel && H.rel2id[g.thumbRel] ? `${TEAM_DIR}/${g.thumbRel}` : null;
    },
    openExternal: async (url) => { window.open(url, '_blank', 'noopener'); },
    openPath: async () => { toast('ウェブ版では開けません（Mac 版で開いてください）'); },
    reveal: async () => { toast('ダウンロードしました（ブラウザのダウンロード先に保存されています）', '', 5000); },
    cancelJob: async (id) => { JOBC[id] = true; },
    checkUpdate: async () => ({ available: false, current: window.KFR_WEB_VERSION || '' }),
    dismissUpdate: async () => {}, installUpdate: notWeb,

    // 映像の追加（ブラウザで再生できる映像を、変換せずに Google ドライブへ）
    pickVideos: () => pickFiles(),
    pathForFile: (f) => (f && f.type && /^video\//.test(f.type) || /\.(mp4|mov|m4v)$/i.test((f && f.name) || '') ? addLocal(f) : ''),
    probeGames: async (keys) => {
      const added = [], errors = [];
      for (const k of keys) {
        try { added.push(await probeLocal(k)); } catch (e) { errors.push({ file: (LOCAL[k] && LOCAL[k].file.name) || '', error: e.message }); }
      }
      return { added, errors };
    },
    linkGameFile: async () => ({}),          // ウェブ版には「この端末の元ファイル」はない
    gameThumb: async ({ gameId, thumb }) => {
      const blob = THUMBS[thumb]; if (!blob) throw new Error('サムネイルがありません');
      const name = `${gameId}.jpg`;
      const id = await uploadBlob(await ensureDir('thumbs'), name, blob);
      const rel = `${DIRS.thumbs}/${name}`; H.rel2id[rel] = id;
      return { rel, local: URL.createObjectURL(blob) };
    },
    addGame: async ({ gameId, title, file, info, jobId, folder }) => {
      const L = LOCAL[file]; if (!L) throw new Error('元のファイルが見つかりません。もう一度選んでください');
      const key = folder === 'single' ? 'singles' : 'games';
      const ext = ((L.file.name.match(/\.[^.]+$/) || ['.mp4'])[0]).toLowerCase();
      const name = `${sanitize(title)} [${gameId}]${ext}`;
      const label = `Google ドライブへ: ${title}`;
      job(jobId, { state: 'running', ratio: 0, message: 'アップロード中 0%', label });
      try {
        const id = await uploadBlob(await ensureDir(key), name, L.file, (r) => {
          job(jobId, { ratio: r, message: `アップロード中 ${Math.round(r * 100)}%（${(r * L.file.size / 1e9).toFixed(2)} / ${(L.file.size / 1e9).toFixed(2)}GB）` });
          emit('gameadd', { gameId, phase: 'copy', ratio: r });
        }, () => !!JOBC[jobId]);
        const rel = `${DIRS[key]}/${name}`; H.rel2id[rel] = id;
        job(jobId, { state: 'done', ratio: 1, message: 'アップロードしました' });
        return { rel, size: L.file.size, transcoded: false, height: info.height, copied: true };
      } catch (e) {
        job(jobId, { state: e.cancelled ? 'cancelled' : 'error', message: e.message });
        throw e;
      }
    },
    // 書き出し（再生しながら録画して、ブラウザのダウンロードに保存）
    pickDir: async () => 'download',
    pickSave: async (name) => name || 'プレイリスト',
    exportClips: async ({ items, jobId }) => {
      const outs = [];
      for (const it of items) outs.push((await recordJob(jobId, `クリップ書き出し（${items.length}本）`, [recItem(it)], { preset: '1080p' }, it.title)).output);
      return outs;
    },
    exportPlaylist: async ({ items, name, preset, gapSeconds, burnTitle, jobId }) =>
      recordJob(jobId, `プレイリスト書き出し: ${name}`, items.map((it) => recItem(it, { burnTitle })), { preset, gapSeconds }, name),

    // Mac 版だけの操作（変換が必要な映像・複数のファイルをつなげる・このMacの元ファイル）
    startDrag: () => {}, relinkGame: notWeb, dropLocal: notWeb,
    joinGames: async () => { throw new Error('複数の映像を1つの試合につなげるのは Mac 版だけです。Mac 版で追加してください'); },
    sharePublish, shareUnpublish, shareCheck, shareViews,
    shareCut: async () => { throw new Error('クリップだけを切り出して送るのは Mac 版だけです。Mac 版で送るか、「クリップだけ送る」を外してください'); },
    shareLite: async () => { throw new Error('軽い版を作るのは Mac 版だけです'); },

  };
})();

/* kfr-build:2.1.0-web-20261218-1426 */

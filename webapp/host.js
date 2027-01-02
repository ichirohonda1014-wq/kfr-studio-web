'use strict';
/**
 * Web 版（iPad の Safari）の「つなぎ役」。
 * Mac 版では Electron（main.js・lib/team.js）が担っている「チームのフォルダの読み書き」を、
 * Google ドライブ API で行い、Mac 版と同じ形の window.api を画面（src/*.js）に渡す。
 *
 * - データの形・書き方は lib/team.js と同じ（自分のファイル 1 つにだけ書く）。読み書きの決まりは webapp/records.js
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
  const ACTIVE_POLL_MS = 5000;
  const ACTIVE_WINDOW_MS = 120000;

  // 配ったリンク（#client=…&folder=…）から設定を受け取り、この端末に保存する（公開ページには書かない）
  // 自動サインイン（silentSignIn）から戻ってきたときは、# の後ろに合言葉か理由が付いてくる。すぐ消して、あとで使う
  const BACK = (() => {
    const h = new URLSearchParams(location.hash.slice(1));
    if (!h.get('state') || !(h.get('access_token') || h.get('error'))) return null;
    history.replaceState(null, '', location.pathname + location.search);
    return { state: h.get('state'), token: h.get('access_token') || '', sec: +h.get('expires_in') || 3600, scope: h.get('scope') || '', error: h.get('error') || '' };
  })();
  (() => {
    const h = new URLSearchParams(location.hash.slice(1));
    if (h.get('client')) localStorage.setItem('kfr.clientId', h.get('client'));
    if (h.get('folder')) localStorage.setItem('kfr.folderId', h.get('folder'));
    if (h.get('client') || h.get('folder')) history.replaceState(null, '', location.pathname + location.search);
  })();

  // ログインの設定とチームのフォルダ: リンクで受け取ったものが先。なければ公開ページに入っているもの
  const cfg = (k) => localStorage.getItem('kfr.' + k) || (window.KFR_DEFAULTS || {})[k] || '';

  const H = {
    token: '', exp: 0, email: '', gisClient: null, waiting: [],
    folderId: '', dirIds: {}, rel2id: {}, team: null,
    rec: null, linked: false, localGames: {}, pollTimer: 0, recent: {}, leaving: false, // rec: 記録の読み書き（records.js）
    listeners: {},
  };
  const emit = (ch, data) => (H.listeners[ch] || []).forEach((f) => { try { f(data); } catch (e) { console.error(e); } });
  const lc = (s) => String(s || '').toLowerCase();
  const safe = (s) => lc(s).replace(/[^\w@.+-]/g, '_');
  const KFR_NEWER = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
  const notWeb = () => Promise.reject(new Error('この操作は Mac 版の Keio Film Studio で行ってください'));

  // ---------------------------------------------------------------- 設定（この端末）
  const LS = {
    get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (_) { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} },
  };
  const DEFAULT_SETTINGS = { exportPreset: '1080p', gapSeconds: 0, burnTitle: true, theme: 'dark', naturalScroll: true, gestureInvert: false, keymap: {} }; // 公開範囲の既定は書かない（クリップは「自分だけ」、プレイリストは「全員」。core.js defaultVisibility）
  const settings = () => Object.assign({}, DEFAULT_SETTINGS, LS.get('kfr.settings', {}));
  /** この端末の番号。localStorage と IndexedDB の両方に覚える（片方だけ消えても、同じ記録ファイルを使い続けるため） */
  async function machineId() {
    const ok = (m) => /^[0-9a-f]{12}$/.test(m || '');
    let m = localStorage.getItem('kfr.machine');
    const kept = await BK.get('machine');
    if (!ok(m)) m = ok(kept) ? kept : [...crypto.getRandomValues(new Uint8Array(6))].map((x) => x.toString(16).padStart(2, '0')).join('');
    try { localStorage.setItem('kfr.machine', m); } catch (_) {}
    if (kept !== m) BK.put('machine', m);
    H.machine = m;
    return m;
  }

  // ---------------------------------------------------------------- サインイン（Google）
  /*
   * ver2: ログインをこの端末に覚える（サーバーなしでできる範囲）
   *  - Google の合言葉（約1時間有効）を localStorage に置く。タブを閉じて開き直しても、1時間以内なら何も聞かない
   *  - それより後は、覚えた人（kfr.me）で「〇〇 として続ける」を1回押すだけ（パスワードは聞かれない。
   *    ブラウザが Google にログインしたままなら、Google の画面は一瞬出て自動で閉じる）
   *  - v2.2: 開いたときに期限が切れていたら、ページごと Google に行って戻ってくる（prompt=none。画面は出ない）。
   *    ブラウザが Google にログインしたままなら、何も押さずに入り直せる。だめなら「〇〇 として続ける」を出す
   *    （長く使える合言葉 = refresh token は、秘密の鍵を持つサーバーが必要なので使わない）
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

  /*
   * 自動サインイン（v2.2。決まりは データ仕様書 9.3）
   *  - kfr.silent = { state, at, off }。行く前に「行った」と書き、戻ってきたら消す。
   *    戻ってこなかった（Google の画面で止まった・通信が切れた）ときや、だめだったときは off の時刻まで試さない。
   *    だから、同じ画面を行ったり来たりし続けることも、開けなくなることもない
   *  - ボタンでサインインできたら、止めていたのを解く
   *  - 戻り先（このページの場所）は、Google Cloud の「承認済みのリダイレクト URI」に登録したものと同じでないと使えない
   */
  const DAY = 864e5;
  const AUTH_URL = MOCK ? MOCK + '/o/oauth2/v2/auth' : 'https://accounts.google.com/o/oauth2/v2/auth';
  const hereUrl = () => location.origin + location.pathname.replace(/index\.html$/, '') + (MOCK ? location.search : '');
  (() => {
    if (!BACK) return;
    const s = LS.get('kfr.silent', null);
    if (!s || !s.state || s.state !== BACK.state) return; // 自分が頼んだものでなければ使わない
    if (BACK.token && BACK.scope.split(' ').includes(SCOPE)) { localStorage.removeItem('kfr.silent'); saveToken(BACK.token, BACK.sec); } else LS.set('kfr.silent', { off: Date.now() + DAY });
  })();
  /** インターネットにつながっているか（この公開ページの小さいファイルを、取り置きなしで読んでみる） */
  async function reachable() {
    if (navigator.onLine === false) return false;
    try { return (await fetch('version.json?t=' + Date.now(), { cache: 'no-store', signal: AbortSignal.timeout ? AbortSignal.timeout(6000) : undefined })).ok; } catch (_) { return false; }
  }
  /** 何も押さずに入り直す。行けるときはページを離れるので戻らない。行けないときは false */
  async function silentSignIn(email) {
    const s = LS.get('kfr.silent', null) || {};
    if (s.state) { LS.set('kfr.silent', { off: Date.now() + DAY }); return false; } // 前に行ったきり戻っていない
    if ((s.off || 0) > Date.now() || !email || (MOCK && !qs.get('silent')) || !(await reachable())) return false; // つながらないときに行くと、画面が開けなくなる
    const state = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('');
    LS.set('kfr.silent', { state, at: Date.now() });
    if ((LS.get('kfr.silent', null) || {}).state !== state) return false; // 覚えられない端末では行かない
    const u = new URL(AUTH_URL);
    for (const [k, v] of Object.entries({ client_id: cfg('clientId'), redirect_uri: hereUrl(), response_type: 'token', scope: SCOPE, prompt: 'none', login_hint: email, state })) u.searchParams.set(k, v);
    location.replace(u.href);
    await new Promise(() => {});
    return true;
  }

  function gis() {
    if (MOCK) return { requestAccessToken: () => setTimeout(() => saveToken('test-token', 3600), 50) };
    const clientId = cfg('clientId');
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
        const accept = () => { H.authError = ''; localStorage.removeItem('kfr.silent'); saveToken(r.access_token, +r.expires_in); };
        if (!H.rec) return accept();
        // 使っている途中で入り直したとき: 別の人を選んでいたら使わない（その人の名前で書かれてしまうため）
        fetch(`${DRIVE}/drive/v3/about?fields=user(emailAddress)`, { headers: { Authorization: 'Bearer ' + r.access_token } }).then((x) => x.json())
          .then((x) => (lc((x.user || {}).emailAddress) === H.email ? accept() : fail(`別のアカウントが選ばれました。${H.email} を選んでください`)))
          .catch(() => fail('サインインを確かめられませんでした。もう一度押してください'));
      },
      error_callback: () => { const w = H.waiting; H.waiting = []; w.forEach((f) => f(false)); emit('auth', { ok: false, error: 'サインインの画面が閉じられました。もう一度押してください' }); },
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
  const renewSoon = () => { if (!H.held && H.token && Date.now() > H.exp - 5 * 60e3 && !H.waiting.length && Date.now() - (H.renewAt || 0) > 60e3) { H.renewAt = Date.now(); signIn(false); } };
  document.addEventListener('pointerdown', renewSoon, true);
  document.addEventListener('keydown', (e) => { if (!e.repeat && !['Meta', 'Shift', 'Alt', 'Control'].includes(e.key)) renewSoon(); }, true);
  /** 画面のファイルを全部、この端末に取り置く（オフラインでも開けるように。sw.js の keep） */
  function keepPage() {
    const sw = navigator.serviceWorker && navigator.serviceWorker.controller; if (!sw) return;
    const urls = [...document.querySelectorAll('script[src], link[rel="stylesheet"]')].map((x) => x.src || x.href).filter((u) => u.startsWith(location.origin) && /[?&]v=/.test(u));
    if (urls.length) sw.postMessage({ type: 'keep', v: new URL(urls[0]).searchParams.get('v'), urls, page: location.origin + location.pathname, more: [new URL('webapp/vendor/mediabunny.js', location.href).href] });
  }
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
  const timeout = (ms) => (AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined);
  /**
   * noWait: サインインが切れていたら待たずにエラー（auth）にする（記録の保存・定期の受け取り）。
   * 読むだけの通信は、混んでいる・一時的な失敗のとき、間をあけて3回までやり直す（作る・書くはここではやり直さない）
   */
  async function req(method, path, { params = {}, body, headers = {}, raw = false, upload = false, noWait = false } = {}) {
    const need = async () => { if (tokenOk()) return; if (noWait) { emit('auth', { ok: false, expired: true }); throw Object.assign(new Error('サインインの確認が必要です'), { auth: true }); } await needToken(); };
    await need();
    const u = new URL(DRIVE + (upload ? '/upload' : '') + path);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    const go = async () => {
      try { return await fetch(u, { method, body, headers: { ...headers, Authorization: 'Bearer ' + H.token }, signal: timeout(raw || upload ? 120e3 : 40e3) }); }
      catch (e) { throw Object.assign(new Error('インターネットにつながりませんでした'), { network: true, detail: e.message }); }
    };
    let r, tries = 0, renewed = false;
    for (;;) {
      try { r = await go(); } catch (e) {
        if (method !== 'GET' || tries >= 2 || navigator.onLine === false) throw e;
        await new Promise((f) => setTimeout(f, 700 * 3 ** tries++)); continue;
      }
      if (r.status === 401 && !renewed) { renewed = true; H.exp = 0; await need(); continue; }
      if (method === 'GET' && tries < 2 && (r.status === 429 || r.status >= 500)) { await new Promise((f) => setTimeout(f, 700 * 3 ** tries++)); continue; }
      break;
    }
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
  async function children(folderId, opt = {}) {
    const out = []; let pageToken = '';
    do {
      const r = await req('GET', '/drive/v3/files', { ...opt, params: {
        ...common, includeItemsFromAllDrives: 'true', pageSize: '1000',
        q: `'${folderId}' in parents and trashed = false`,
        fields: 'nextPageToken, files(id, name, mimeType, size, modifiedTime, md5Checksum, shortcutDetails)',
        ...(pageToken ? { pageToken } : {}),
      } });
      out.push(...r.files); pageToken = r.nextPageToken || '';
    } while (pageToken);
    return out;
  }
  const readText = async (id, opt = {}) => (await req('GET', `/drive/v3/files/${id}`, { ...opt, params: { ...common, alt: 'media' }, raw: true })).text();
  const readJson = async (id) => JSON.parse(await readText(id));

  /*
   * 記録の控え（Mac 版の lib/team.js と同じ考え方。改善提案書 P2-1）
   *  - 自分の記録は、変えるたびにすぐ、この端末（ブラウザの保存場所 IndexedDB）に控えを書く。他の人の記録の写しもここに置く
   *  - 使い方の決まりは webapp/records.js
   */
  const BK = KFRRecords.createBox({ onLate: () => { if (H.rec) H.rec.regained(); } });

  /*
   * 読み込みを速くするための取り置き（v2.1）。記録の決まり・合成は変えない
   *  - 記録のファイルは、時刻・大きさ・中身の印（stamp）が前と同じなら、Google ドライブから取り直さずに取り置きを使う。
   *    どのファイルがあるかは毎回 Google ドライブに聞く（消えた人の記録は、写しを出しながら帯で知らせる。records.js）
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
  /** 同じ名前が複数あるとき（Google ドライブでは起こりうる）は、いちばん新しいものを使う */
  const newest = (list) => [...list].sort((a, b) => String(b.modifiedTime).localeCompare(String(a.modifiedTime)))[0];
  const stamp = (f) => `${f.modifiedTime}|${f.size}|${f.md5Checksum || ''}`;

  async function createJson(parentId, name, data, opt = {}) {
    if (typeof data !== 'string') data = JSON.stringify(data);
    const boundary = 'kfr' + Math.random().toString(16).slice(2);
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [parentId], mimeType: 'application/json' })}\r\n`
      + `--${boundary}\r\nContent-Type: application/json\r\n\r\n${data}\r\n--${boundary}--`;
    const r = await req('POST', '/drive/v3/files', { ...opt, upload: true, params: { ...common, uploadType: 'multipart', fields: 'id' }, body, headers: { 'Content-Type': `multipart/related; boundary=${boundary}` } });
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
  const updateJson = (id, data, opt = {}) => req('PATCH', `/drive/v3/files/${id}`, { ...opt, upload: true, params: { ...common, uploadType: 'media', fields: 'id' }, body: typeof data === 'string' ? data : JSON.stringify(data), headers: { 'Content-Type': 'application/json' } });

  // ---------------------------------------------------------------- チームのフォルダ
  /** 映像・画像のフォルダの中身を覚える（相対パス → ファイルID） */
  const MEDIA_KEYS = ['games', 'singles', 'thumbs', 'fr', 'shareMedia'];
  async function scanMedia(list = children) {
    const map = {}, meta = {}, t0 = Date.now();
    const keys = MEDIA_KEYS.filter((k) => H.dirIds[k]);
    const lists = await Promise.all(keys.map((k) => list(H.dirIds[k]))); // 同時に聞く（v2.1）
    keys.forEach((key, i) => {
      for (const f of lists[i]) if (f.mimeType !== FOLDER_MIME) {
        map[`${DIRS[key]}/${f.name}`] = f.id;
        meta[f.id] = { size: +f.size || 0, mimeType: f.mimeType || '', name: f.name, stamp: stamp(f) };
      }
    });
    // 一覧を聞いている間に送り終わったもの・送ったばかりでまだ一覧に出ないものを、なかったことにしない
    for (const [rel, x] of Object.entries(H.recent)) {
      if (map[rel] && x.at < t0) { delete H.recent[rel]; continue; }
      if (Date.now() - x.at > 5 * 60e3) { delete H.recent[rel]; continue; }
      map[rel] = x.id; meta[x.id] = x.meta;
    }
    // この端末に保存した映像の情報（saved-…）は一覧の取り直しで消さない
    for (const [k, v] of Object.entries(H.meta || {})) if (k.startsWith('saved-')) meta[k] = v;
    H.rel2id = map; H.meta = meta;
    sendMeta();
    return map;
  }

  /** 送ったばかりのファイルを覚える */
  function addFile(rel, id, size, mimeType) {
    const meta = { size: size || 0, mimeType: mimeType || '', name: rel.split('/').pop(), stamp: '' };
    H.recent[rel] = { id, meta, at: Date.now() };
    H.rel2id[rel] = id; (H.meta || (H.meta = {}))[id] = meta;
    sendMeta();
    return id;
  }

  /**
   * チームのフォルダの映像・画像を Google ドライブのゴミ箱に移す（完全には消さない。30日間は戻せる）。
   * 記録のフォルダ（データ）には触らない。移せなかったファイルがあれば、残りを移してからエラーで知らせる
   */
  async function teamRemove(rels) {
    const want = (rels || []).filter((r) => ['games', 'singles', 'thumbs'].some((k) => r.startsWith(`${DIRS[k]}/`)));
    if (want.some((r) => !H.rel2id[r])) await scanMedia().catch(() => {}); // 他の人が追加したばかりのファイルは、一覧を取り直して探す
    const failed = [];
    for (const rel of want) {
      try {
        const id = H.rel2id[rel];
        if (!id) { await checkGone(rel); continue; }
        await req('PATCH', `/drive/v3/files/${id}`, { params: { ...common, fields: 'id' }, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
        delete H.rel2id[rel]; delete H.recent[rel];
      } catch (e) {
        if (e.status === 404) { delete H.rel2id[rel]; delete H.recent[rel]; continue; } // もうない
        console.warn('trash', rel, e.message, e.detail || '');
        failed.push(rel);
      }
    }
    if (failed.length) throw Object.assign(new Error('Google ドライブのゴミ箱に移せませんでした'), { failed });
    return true;
  }
  /** 一覧にないファイル: 本当にないのかを確かめる（一覧が取れないときは、なかったことにしない） */
  async function checkGone(rel) {
    const key = ['games', 'singles', 'thumbs'].find((k) => rel.startsWith(`${DIRS[k]}/`));
    if (!H.dirIds[key]) return;
    const hit = (await children(H.dirIds[key])).find((f) => `${DIRS[key]}/${f.name}` === rel);
    if (hit) { H.rel2id[rel] = hit.id; throw new Error('一覧の取り直しに失敗しました'); }
  }

  /*
   * フォルダの一覧の先読み（v2.1）: 前に開いたときのフォルダの番号を覚えておき、開くときに全部いっぺんに聞く。
   * 番号はいつも今の一覧で確かめてから使うので、フォルダが作り直されていても間違ったものは読まない。
   */
  const PRE = new Map();
  function prefetch() {
    const folderId = cfg('folderId');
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

  /** 自分の記録の近道の先。先がもうなければ null。ほかの理由で確かめられなければエラー（開かない） */
  async function shortcutTarget(f) {
    const id = (f.shortcutDetails || {}).targetId;
    if (!id) return null;
    try {
      const t = await req('GET', `/drive/v3/files/${id}`, { params: { ...common, fields: 'id, modifiedTime, size, trashed' } });
      return t.trashed ? null : t;
    } catch (e) {
      if (e.status === 404) return null;
      throw Object.assign(new Error(`自分の記録ファイルを読めませんでした（${e.message}）。通信を確かめて、開き直してください。記録は書き換えていません。`), { network: e.network, auth: e.auth, status: e.status });
    }
  }
  /** チームのフォルダの中を確かめて、フォルダの番号・チームの情報・記録と映像の一覧をそろえる */
  async function findFolder(folderId, prog) {
    prog(0.05, 'Google ドライブにつないでいます…');
    prefetch();
    const cacheP = loadCache(folderId);
    const top = await listOnce(folderId);
    const dir = (n) => (top.find((f) => f.mimeType === FOLDER_MIME && f.name === n) || {}).id || '';
    H.dirIds = { data: dir(DIRS.data), games: dir(DIRS.games), singles: dir(DIRS.singles), thumbs: dir(DIRS.thumbs), pages: dir(DIRS.pages), shareMedia: dir(DIRS.shareMedia) };
    if (!H.dirIds.data) throw new Error('チームのフォルダではないようです（「データ」フォルダがありません）');
    H.folderId = folderId; H.leaving = false;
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

    const list = await listOnce(H.dirIds.people);
    H.team = await teamP;
    if (KFRMerge.tooNew(H.team)) throw KFRRecords.newerError(); // 何も書かないうちに確かめる
    return { list, mediaP };
  }
  /** 今の チーム.json（ファイルと中身） */
  async function readTeam() {
    const f = newest((await children(H.dirIds.data, { noWait: true })).filter((x) => x.name === 'チーム.json'));
    if (!f) throw new Error('「データ/チーム.json」がありません');
    return { f, team: JSON.parse(await readText(f.id, { noWait: true })) };
  }
  function noteTeam(team) {
    if (!team || !team.owner || KFRMerge.tooNew(team)) return;
    const was = H.team; H.team = team; saveSnap();
    if (was && was.owner !== team.owner) emit('team:changed', { team });
  }
  /** 一番の管理者を引き継ぐ（今の一番の管理者だけ。Mac 版の lib/team.js setOwner と同じ） */
  async function setOwner(to) {
    if (!H.linked || !H.rec || H.rec.offline) throw new Error('オフラインの間は引き継げません');
    const { f, team } = await readTeam();
    if (KFRMerge.tooNew(team)) throw KFRRecords.newerError();
    if (KFRMerge.lc(team.owner) !== KFRMerge.lc(H.email)) throw new Error('引き継げるのは、今の一番の管理者だけです');
    if (!to || !/^[^@\s]+@[^@\s]+$/.test(to.email || '') || KFRMerge.lc(to.email) === KFRMerge.lc(team.owner)) throw new Error('引き継ぐ相手を確かめてください');
    const next = KFRMerge.nextTeam(team, to, Date.now());
    await updateJson(f.id, next);
    noteTeam(next);
    return next;
  }
  async function openTeam(me) {
    const folderId = cfg('folderId');
    if (!folderId) throw Object.assign(new Error('チームのフォルダがまだ決まっていません'), { noFolder: true });
    const prog = (ratio, text) => emit('team:progress', { ratio, text }); // 読み込みの割合（画面に出す。ver2）
    const { list, mediaP } = await findFolder(folderId, prog);
    const machine = await machineId();
    prog(0.2, 'メンバーの記録を読んでいます…');
    if (H.rec) await H.rec.close().catch(() => {});
    const rec = makeRecords();
    const r = await rec.open({ me, folderId, machine, list, progress: (n, all) => prog(0.2 + 0.65 * n / Math.max(1, all), `メンバーの記録を読んでいます（${n} / ${all}）`) });
    H.rec = rec;
    prog(0.88, '映像の一覧を読んでいます…');
    await mediaP;
    PRE.clear();
    H.linked = true;
    saveSnap();
    watch();
    LS.set('kfr.me', r.me);
    // 控えを、空きが少ないときに勝手に消されないよう頼む（断られることもある）
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().then((x) => { H.persisted = x; }).catch(() => {});
    return { dir: TEAM_DIR, team: H.team, files: r.files, mine: r.mine, me: r.me, health: r.health };
  }

  /** 開いている間の定期の確認: 編集中（直近2分）は5秒ごと、待機時は20秒ごとに受け取る。つながっていないときは4秒ごとに確かめる */
  let lastPollAt = 0, lastActiveAt = 0, lastFocusPoll = 0;
  function noteActive() { lastActiveAt = Date.now(); }
  function watch() {
    clearInterval(H.pollTimer); clearInterval(H.linkTimer);
    H.pollTimer = setInterval(() => {
      if (document.hidden) return;
      const wait = document.hasFocus() && Date.now() - lastActiveAt < ACTIVE_WINDOW_MS ? ACTIVE_POLL_MS : POLL_MS;
      if (Date.now() - lastPollAt >= wait) poll();
    }, ACTIVE_POLL_MS);
    H.linkTimer = setInterval(() => {
      if (document.hidden) return;
      H.offFor = H.rec && H.rec.offline && !H.held ? (H.offFor || 0) + LINK_MS : 0; // 画面が隠れている間・スリープの間は数えない
      if (H.offFor >= HOLD_MS) startHold();
      comeBack();
    }, LINK_MS);
    if (!H.watching) {
      H.watching = true;
      document.addEventListener('visibilitychange', () => { if (!document.hidden) { noteActive(); comeBack(); poll(); } else { H.rec.keep(); flush(); } });
      window.addEventListener('focus', () => {
        noteActive();
        if (Date.now() - lastFocusPoll >= 4000) { lastFocusPoll = Date.now(); comeBack(); poll(); }
      });
      for (const ev of ['pointerdown', 'keydown', 'input']) document.addEventListener(ev, noteActive, { passive: true, capture: true });
    }
  }

  /*
   * すぐ開く・オフライン（2026-12-22。決まりはデータ仕様書 9.4。Mac 版と同じ）
   *  - 前に開いたことがあれば、この端末の控え（自分の記録・ほかの人の写し・フォルダの一覧）で先に開き、裏でつなぐ
   *  - つなぎ終わるまで（linked が false の間）は Google ドライブに何も書かない。つながったら、先に受け取ってから送る
   */
  const SNAP = 'snap|';
  /*
   * オフラインの保留（9.4。Mac 版の main.js と同じ）: オフラインが HOLD_MS 続いたら、つながっても自動では戻さず、
   * 「オンラインに切り替えて同期」を押すまでオフラインのまま使う。この端末に覚え（kfr.hold = チームのフォルダ）、開き直しても続ける。
   * 保留の間は、つながるかどうかだけを確かめる（受け取らず、送らない）
   */
  const HOLD = 'kfr.hold';
  const HOLD_MS = 15000, LINK_MS = 4000;
  const holding = () => { const v = LS.get(HOLD, ''); return !!v && v === cfg('folderId'); };
  const dropHold = () => { localStorage.removeItem(HOLD); H.held = false; H.offFor = 0; };
  function startHold() {
    if (!H.rec || H.leaving || H.rec.health().locked) return;
    H.held = true; H.offFor = 0;
    LS.set(HOLD, H.folderId);
    H.rec.setHold(true);
  }
  /** 保留をやめてつなぎ直す: 受け取ってから送る（comeBack）。つながらなければ保留に戻す */
  async function release() {
    const rec = H.rec;
    dropHold(); rec.setHold(false);
    for (let i = 0; i < 150 && coming; i++) await new Promise((r) => setTimeout(r, 100)); // 続いている確認が終わるのを待つ
    await comeBack();
    if (rec.offline || rec.standin) { startHold(); return { ok: false, offline: true }; }
    return { ok: await flush() };
  }
  /** 「オンラインに切り替えて同期」（利用者の操作の中で呼ぶ。サインインの期限が切れていれば、ここで確認の画面を出す） */
  let goingOnline = null;
  const goOnline = () => (goingOnline = goingOnline || (async () => {
    if (!H.rec || !H.held) return { ok: true };
    if (!tokenOk() && !(await signIn(false))) return { ok: false, error: H.authError || 'サインインを確かめられませんでした。少し待ってから、もう一度押してください' };
    return release();
  })().finally(() => { goingOnline = null; }));
  // 同じブラウザのほかのタブで保留になった・ボタンで戻した
  window.addEventListener('storage', (e) => {
    if (e.key !== HOLD || !H.rec || H.leaving) return;
    if (holding()) { if (!H.held) startHold(); } else if (H.held) release();
  });
  const saveSnap = () => BK.put(SNAP + H.folderId, { email: H.email, dirIds: H.dirIds, team: H.team, rel2id: H.rel2id, meta: H.meta });
  /** 控えで開く。開けなければ null */
  async function openKept(me, offline) {
    const folderId = cfg('folderId'); if (!folderId) return null;
    const s = await BK.get(SNAP + folderId);
    if (!s || !s.team || s.email !== lc(me.email)) return null;
    const machine = await machineId();
    Object.assign(H, { dirIds: s.dirIds, team: s.team, rel2id: s.rel2id || {}, meta: s.meta || {}, folderId, email: lc(me.email), leaving: false, linked: false });
    if (H.rec) await H.rec.close().catch(() => {});
    const rec = makeRecords();
    const r = await rec.openKept({ me, folderId, machine, offline });
    if (!r) return null;
    H.rec = rec;
    H.held = holding(); H.offFor = 0;
    if (H.held) { rec.setHold(true); r.health = rec.health(); }
    sendMeta();
    return { dir: TEAM_DIR, team: H.team, files: r.files, mine: r.mine, me: r.me, health: r.health };
  }
  /** 通信に失敗した: 本当につながらないのかを確かめて、オフラインの形にする */
  async function netDown() { if (H.rec && !H.rec.offline && !(await reachable())) H.rec.setOffline(true); }
  /** つながっていないとき・まだつないでいないとき: つながったら、受け取ってから送る */
  let coming = false;
  async function comeBack() {
    if (coming || !H.rec || H.leaving || (H.linked && !H.rec.offline)) return;
    coming = true;
    const rec = H.rec;
    try {
      if (H.held) {
        const ok = await reachable();
        if (ok) loadGis(); // ボタンを押したときに、サインインの確認をすぐ出せるように
        if (H.held) rec.setHold(true, ok);
        return;
      }
      if (!(await reachable())) return rec.setOffline(true);
      loadGis();
      if (!tokenOk()) { if (rec.standin) rec.setOffline(false); if (!H.waiting.length) emit('auth', { ok: false, expired: true }); return; }
      if (!H.linked) {
        const me = H.email, who = await window.KFR_WEB.whoAmI();
        if (who.email !== me) { H.email = me; localStorage.removeItem('kfr.token'); return await openFully(); } // 別の人の合言葉では書かない
        const was = H.team;
        const { list, mediaP } = await findFolder(H.folderId, () => {});
        await rec.rejoin({ list });
        if (was && was.owner !== H.team.owner) emit('team:changed', { team: H.team }); // 控えで開いている間に引き継がれていた
        await mediaP;
        PRE.clear(); H.linked = true; saveSnap(); H.lastSync = Date.now();
      } else {
        await rec.poll();
        rec.setOffline(false);
        flush();
      }
    } catch (e) {
      console.warn('link', e.message);
      if (e.network) await netDown();
      else if (!e.auth && !H.linked && !(e.status === 429 || e.status >= 500)) await openFully(); // フォルダが見えないなど: 最初の画面で理由を出す
    } finally { coming = false; }
  }
  /** 控えを使わずに開き直す（変更は控えに残っている） */
  async function openFully() {
    await H.rec.keep();
    sessionStorage.setItem('kfr.full', '1'); H.leaving = true; location.reload();
    return new Promise(() => {});
  }
  /** オフラインで開いたときは Google のサインインの部品が読めていないので、つながったら読む */
  function loadGis() {
    if (MOCK || window.google || H.gisLoading) return;
    H.gisLoading = true;
    const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.onload = s.onerror = () => { H.gisLoading = false; };
    document.head.appendChild(s);
  }

  /** 記録の読み書き（records.js）に、Google ドライブ・この端末の控え・ほかのタブとのやり取りを渡す */
  function makeRecords() {
    const N = { noWait: true };
    const dir = () => H.dirIds.people;
    let post = null;
    const rec = KFRRecords.createRecords({
      drive: {
        list: () => children(dir(), N), readText: (f) => readText(f.id, N),
        create: (name, text) => createJson(dir(), name, text, N), createRaw: (name, text) => createRaw(dir(), name, text),
        update: (id, text) => updateJson(id, text, N), shortcutTarget,
      },
      bk: BK, stamp, emit, ready: tokenOk, needAuth: () => emit('auth', { ok: false, expired: true }), lock: withLock, netDown, post: (m) => { if (post) post(m); },
    });
    if (window.BroadcastChannel) {
      if (H.chan) H.chan.close();
      H.chan = new BroadcastChannel('kfr-rec-' + H.folderId);
      H.chan.onmessage = (e) => rec.onPost(e.data);
      post = (m) => H.chan.postMessage(m);
    }
    return rec;
  }
  /** 同じブラウザのほかのタブと順番に行う。止まったままのタブが鍵を持ち続けていたら、40秒で引き継ぐ（書く前に合わせるので安全） */
  async function withLock(name, fn) {
    if (!navigator.locks) return fn();
    let got = false;
    try { return await navigator.locks.request(name, { signal: timeout(40e3) }, () => { got = true; return fn(); }); }
    catch (e) {
      if (got || (e.name !== 'TimeoutError' && e.name !== 'AbortError')) throw e;
      return navigator.locks.request(name, { steal: true }, fn);
    }
  }

  let polling = false, lastScan = 0;
  async function poll() {
    if (polling || !H.rec || !H.linked || H.rec.offline) return; // つながっていないときは comeBack が確かめる
    if (!tokenOk()) { if (!H.waiting.length) emit('auth', { ok: false, expired: true, idle: true }); return; } // 他の人の変更が届かなくなっていることを知らせる
    polling = true;
    lastPollAt = Date.now();
    try {
      await H.rec.poll();
      if (Date.now() - lastScan > 60000) { lastScan = Date.now(); await scanMedia((id) => children(id, { noWait: true })); noteTeam((await readTeam()).team); emit('present'); saveSnap(); }
      H.lastSync = Date.now();
    } catch (e) { console.warn('poll', e); if (e.network) netDown(); } finally { polling = false; }
  }
  const flush = () => (H.rec ? H.rec.flush() : Promise.resolve(true));
  H.listeners.auth = [(a) => { if (a.ok && H.rec) { if (H.linked && !H.rec.offline) { flush(); poll(); } else comeBack(); } }]; // 入り直したら、待っていた分をすぐ送り・受け取る
  window.addEventListener('pagehide', () => { if (H.rec && H.rec.dirty) { H.rec.keep(); flush(); } });
  window.addEventListener('online', () => { if (H.rec) { if (H.linked && !H.rec.offline) { flush(); poll(); } else comeBack(); } });
  window.addEventListener('offline', () => netDown());
  // 送れていない変更があるまま閉じようとしたら確かめる（変更はこの端末の控えにあり、次に開いたとき送る）
  window.addEventListener('beforeunload', (e) => {
    if (H.leaving) return; // アプリが自分で開き直すとき（サインアウト・フォルダ変更など）は聞かない
    let busy = false;
    try { busy = typeof activeJobs === 'function' && activeJobs().length > 0; } catch (_) {} // 画面の読み込み途中は JOBS がまだない
    if (busy || (H.rec && H.rec.dirty && !(H.rec.offline && !H.rec.health().unkept))) { e.preventDefault(); e.returnValue = ''; }
  });

  /** サインインしたアカウントで見えるチームのフォルダを探す（Mac 版 lib/cloud.js findTeams と同じ探し方。読むだけ） */
  async function findTeams() {
    const r = await req('GET', '/drive/v3/files', { params: { ...common, includeItemsFromAllDrives: 'true', corpora: 'allDrives', pageSize: '100', q: "name = 'チーム.json' and trashed = false", fields: 'files(id, name, parents)' } });
    const get = (id, fields) => req('GET', `/drive/v3/files/${id}`, { params: { ...common, fields } });
    const seen = new Set();
    const out = await Promise.all((r.files || []).map(async (f) => {
      try {
        const data = await get(f.parents[0], 'id, name, parents'); if (data.name !== DIRS.data) return null;
        const id = data.parents[0]; if (seen.has(id)) return null; seen.add(id);
        const t = await get(id, 'id, name, driveId');
        const dr = t.driveId ? await req('GET', `/drive/v3/drives/${t.driveId}`, { params: { fields: 'name' } }).catch(() => ({})) : null;
        return { folderId: id, name: t.name || 'チームのフォルダ', shared: !!dr, where: dr ? `共有ドライブ${dr.name ? `「${dr.name}」` : ''}` : 'マイドライブ・共有アイテム' };
      } catch (_) { return null; }
    }));
    return out.filter(Boolean).sort((a, b) => (b.shared - a.shared) || a.name.localeCompare(b.name));
  }

  /** 新しいチームのフォルダを置ける共有ドライブ（書き込めるものだけ） */
  async function sharedDrives() {
    const out = []; let pageToken = '';
    do {
      const r = await req('GET', '/drive/v3/drives', { params: { pageSize: '100', fields: 'nextPageToken, drives(id, name, capabilities(canAddChildren))', ...(pageToken ? { pageToken } : {}) } });
      out.push(...(r.drives || [])); pageToken = r.nextPageToken || '';
    } while (pageToken);
    return out.filter((d) => (d.capabilities || {}).canAddChildren).map((d) => ({ id: d.id, name: d.name }));
  }
  /** 新しいチームのフォルダを作る（決まりは webapp/teammake.js）。2つのタブで同時に押しても、1つずつ進める */
  function makeTeam({ parentId, name, me }) {
    const io = {
      children, createFolder, createJson, readJson: async (id) => (await req('GET', `/drive/v3/files/${id}`, { params: { ...common, alt: 'media' } })),
      making, wait: (ms) => new Promise((r) => setTimeout(r, ms)), version: KFRMerge.DATA_VERSION,
    };
    const go = () => KFRTeamMake.make(io, { parentId, name, me });
    return navigator.locks ? navigator.locks.request('kfr-make-team', go) : go();
  }
  /** 作っている途中の印（この端末）。値を渡すと書き、null で消す */
  function making(v) { if (v === undefined) return LS.get('kfr.making', null); if (v) LS.set('kfr.making', v); else localStorage.removeItem('kfr.making'); return v; }

  const relOf = (p) => (p && p.startsWith(TEAM_DIR + '/') ? p.slice(TEAM_DIR.length + 1) : '');

  // ---------------------------------------------------------------- 画面に渡す（Mac 版の window.api と同じ名前）
  window.KFR_WEB = {
    fileUrl: (p) => { if (/^blob:/.test(p || '')) return p; if (/^webthumb:/.test(p || '')) return THUMBS[p] ? THUMB_URL[p] || (THUMB_URL[p] = URL.createObjectURL(THUMBS[p])) : ''; if (/^webfile:/.test(p || '')) return (LOCAL[p] || {}).url || ''; const id = H.rel2id[relOf(p)]; return id ? `media/${id}` : ''; },
    signIn, silentSignIn, flush, poll, prefetch, tokenOk, needToken, startSW, authError: () => H.authError || '',
    state: () => ({ email: H.email, exp: H.exp, dirty: !!H.rec && H.rec.dirty, lastSync: H.lastSync, folderId: H.folderId }),
    hasConfig: () => !!cfg('clientId'), // チームのフォルダは、分からなければサインインの後に探す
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
    emit, canPick: () => canPick(), findTeams, sharedDrives, makeTeam, making, openKept, holding, dropHold, reachable, keepPage,
    /** 控えで開いた画面が出そろった後に、裏でつなぎ始める（先に始めると、届いた変更を画面が受け取れない） */
    link: () => { watch(); comeBack(); },
    /** 開くチームのフォルダを変える（この端末に覚える） */
    setFolder: (id) => { dropHold(); localStorage.setItem('kfr.folderId', id); H.folderId = ''; },
    folderId: () => cfg('folderId'),
    /** 違うアカウントでサインインしたとき: その合言葉だけを忘れる */
    forgetToken: () => { H.token = ''; H.exp = 0; H.email = ''; localStorage.removeItem('kfr.token'); sessionStorage.removeItem('kfr.token'); },
    /** 選手サイトの住所（前にこの端末で開いたもの） */
    playerUrl: (s) => `p.html${MOCK ? '?mock=' + encodeURIComponent(MOCK) : ''}#k=${encodeURIComponent(s.k)}&p=${encodeURIComponent(s.p)}`,
    machine: () => H.machine || '', canTrim,
    leaving: () => { H.leaving = true; },
    /** この試合の映像が、もう Google ドライブに届いているか（名前に [試合の番号] を付けている。届き終わったものだけが一覧に出る） */
    uploaded(gameId) {
      const hit = Object.keys(H.rel2id).filter((r) => (r.startsWith(DIRS.games + '/') || r.startsWith(DIRS.singles + '/')) && r.includes(`[${gameId}].`)).map((rel) => ({ rel, size: ((H.meta || {})[H.rel2id[rel]] || {}).size || 0 })).filter((x) => x.size > 0);
      return hit[0] || null;
    },
    /** 途中で止まった追加の続き: null か { made（選び直さずに送れる）, ratio（どこまで送ったか） } */
    resumable(gameId) { const r = upGet(gameId); if (!r) return null; return { made: !!r.made, ratio: r.to && r.to.size ? r.to.off / r.to.size : 0 }; },
    forgetUpload: (gameId) => { if (localStorage.getItem(UP + gameId)) upDrop(gameId); },
    /** 別のタブでこの試合を送っている途中か */
    async sending(gameId) { if (!navigator.locks || !navigator.locks.query) return false; const q = await navigator.locks.query(); return q.held.some((l) => l.name === 'kfr-up-' + gameId); },
    signOut() {
      // この端末のサインインだけを消す（2026-12-22 本多の決定）。Google の許可まで取り消すと、同じ人のほかの端末や Mac 版まで切れることがあるため
      H.leaving = true; dropHold();
      sessionStorage.removeItem('kfr.token'); localStorage.removeItem('kfr.token'); localStorage.removeItem('kfr.me');
      H.token = ''; H.exp = 0;
      // 取り置き（ほかの人の記録・サムネイル）は、この端末に残さない。自分の記録の控えは残す
      const sw = navigator.serviceWorker && navigator.serviceWorker.controller;
      if (sw) sw.postMessage({ type: 'forget' });
      return Promise.all([BK.drop(CACHE), BK.drop(CTHUMB), BK.drop(SNAP), dropSaved(), ...upIds().map(upDrop)]);
    },
  };


  // ---------------------------------------------------------------- この端末のファイル（試合映像・クリップの追加。利用者の指定でウェブ版でもできるように）
  // どの端末でも再生できる形（mp4/mov の H.264・HEVC と AAC）はそのまま、ほかはブラウザの中で mp4 に変換して送る（webapp/convert.js。v2.2）。
  // AVI・WMV など、ブラウザで読めない古い形式は Mac 版で追加してもらう。
  const LOCAL = {};   // 'webfile:<番号>' → { file, url }
  const THUMBS = {};  // 'webthumb:<番号>' → Blob（JPEG）
  const THUMB_URL = {};
  let localSeq = 0;
  const JOBC = {};    // 中止を押した仕事
  function addLocal(file) { const k = `webfile:${++localSeq}`; LOCAL[k] = { file, url: URL.createObjectURL(file) }; return k; }
  /** この端末にある、その試合の映像（選んだ元のファイル・保存したもの） */
  const localFile = (gameId) => { const L = H.localGames[gameId]; return (L && L.fileOk && L.playable && LOCAL[L.file] && LOCAL[L.file].file) || null; };

  const LIVE = KFRLiveStore.createLiveStore(KFRLiveStore.idbBox(), { version: 1 }); // 版は src/livecore.js の VERSION と同じ（test/weblive.test.js で確かめる）
  window.addEventListener('beforeunload', (e) => { if (LIVE.unsaved()) { e.preventDefault(); e.returnValue = ''; } });

  // ---------------------------------------------------------------- 試合映像を「この端末に保存」（Mac 版の「このMacに保存」と同じ。オフラインでも使える）
  // 端末の中の置き場所（OPFS の kfr-saved）に置く。どの試合のものかは localStorage の kfr.saved = { 試合: { rel, name, size, title } }
  const savedInfo = () => LS.get('kfr.saved', {}) || {};
  const savedDir = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('kfr-saved', { create: true });
  let savedP = null;
  /** 前に保存した映像を使えるようにする（開いたときに1回。ブラウザが消していたものは、なかったことにする） */
  const loadSaved = () => savedP || (savedP = (async () => {
    // 途中で閉じたときの書きかけを消す（保存の途中・変換の途中）
    KFR_WRITE.sweep('kfr-saved', (n) => Object.values(savedInfo()).some((x) => x.name === n));
    if (window.KFR_CONV) KFR_CONV.clean();
    const all = savedInfo(); if (!Object.keys(all).length) return;
    const dir = await savedDir();
    for (const [id, x] of Object.entries(all)) {
      const f = await dir.getFileHandle(x.name).then((h) => h.getFile()).catch(() => null);
      if (f && f.size === x.size) useSaved(id, x, f); else { delete all[id]; dir.removeEntry(x.name).catch(() => {}); }
    }
    LS.set('kfr.saved', all);
  })().catch((e) => console.warn('saved', e)));
  function useSaved(id, x, f) {
    const k = addLocal(new File([f], x.name, { type: 'video/mp4' })); // .mov も mp4 として渡す（sw.js と同じ理由）
    // 再生はblob URLでなく、Service WorkerがOPFSからRangeで渡す形にする（Safariは大きなblobの途中再生・シークが遅い）
    H.meta = H.meta || {};
    H.meta[`saved-${id}`] = { size: x.size, mimeType: 'video/mp4', name: x.name, savedName: x.name };
    LOCAL[k].url = `media/saved-${id}`;
    LOCAL[k].asIs = true;
    return (H.localGames[id] = { file: k, fileOk: true, playable: true, savedFrom: x.rel });
  }
  async function saveGameLocal({ id, rel, title, jobId }) {
    return runJob(jobId, `${HERE}に保存（${title || ''}）`, (cancelled) => (window.KFR_CONV ? KFR_CONV.hold : (f) => f())(async () => {
      const src = await driveSrc(rel);
      if (navigator.storage.persist) await navigator.storage.persist().catch(() => {});
      const est = await navigator.storage.estimate().catch(() => null);
      if (est && est.quota && est.quota - est.usage < src.size * 1.02) throw new Error(`この端末の空き容量が足りません（${(src.size / 1e9).toFixed(1)}GB 必要です）`);
      const name = KFR_WRITE.nameOf(`${id}-${Date.now()}`), w = await KFR_WRITE.open('kfr-saved', name);
      if (!w) throw new Error('このブラウザでは保存できません。ブラウザ（iPad は iPadOS）を新しくしてください');
      try {
        // 8MB ずつ、3つ先まで同時に受け取り、順番に書く
        const STEP = 8 * 1024 * 1024, wait = [];
        let at = 0, got = 0;
        const next = () => { if (at < src.size) { const p = src.read(at, Math.min(at + STEP, src.size)); p.catch(() => {}); wait.push(p); at += STEP; } };
        next(); next(); next();
        while (wait.length) {
          const b = await wait.shift(); stopIf(cancelled); next();
          await w.write(b, got); got += b.length;
          job(jobId, { ratio: got / src.size, message: `${Math.round(got / 1e6)} / ${Math.round(src.size / 1e6)} MB（${KEEP}）` });
        }
        await w.close();
        const old = savedInfo()[id], x = { rel, name, size: src.size, title: title || '' }, f = await w.file();
        LS.set('kfr.saved', { ...savedInfo(), [id]: x });
        w.release();
        if (old) (await savedDir()).removeEntry(old.name).catch(() => {});
        return useSaved(id, x, f);
      } catch (e) { await w.drop(); throw e; }
    }));
  }
  async function removeGameLocal(id) {
    const all = savedInfo(), x = all[id]; if (!x) throw new Error('この端末に保存した映像ではありません');
    await (await savedDir()).removeEntry(x.name).catch(() => {});
    delete all[id]; LS.set('kfr.saved', all);
    delete H.localGames[id];
    return {};
  }
  /** 保存した映像を全部消す（サインアウトのとき。人に渡す端末に試合映像を残さない） */
  async function dropSaved() {
    localStorage.removeItem('kfr.saved');
    await (await navigator.storage.getDirectory()).removeEntry('kfr-saved', { recursive: true }).catch(() => {});
  }
  /** この端末の使い具合（設定の「データと保存」） */
  async function webStorage() {
    const est = await navigator.storage.estimate().catch(() => ({}));
    let seen = 0; try { seen = (await (await caches.open('kfr-vid-1')).keys()).length * 2 * 1024 * 1024; } catch (_) {}
    return { free: est.quota ? est.quota - est.usage : null, seen, persisted: !!H.persisted, saved: Object.entries(savedInfo()).map(([id, x]) => ({ id, title: x.title, size: x.size })) };
  }
  let warming = false;
  const warmed = new Set();
  /** 上から数本の映像の最初と最後（目次）を先に読んで、取り置く（sw.js）。通信量を抑える設定のときはしない */
  async function warmVideos(rels) {
    if (warming || !tokenOk() || !H.linked || window.KFR_PHONE || (navigator.connection && navigator.connection.saveData)) return false;
    warming = true;
    try {
      const B = 2 * 1024 * 1024;
      for (const rel of rels) {
        const id = H.rel2id[rel], size = id && ((H.meta || {})[id] || {}).size;
        if (!size || warmed.has(id)) continue;
        warmed.add(id);
        const tail = Math.floor((size - 1) / B) * B;
        for (const [s, e] of tail ? [[0, B - 1], [tail, size - 1]] : [[0, size - 1]]) await fetch(`media/${id}`, { headers: { Range: `bytes=${s}-${e}` } }).then((r) => r.arrayBuffer());
      }
      return true;
    } catch (_) { return false; } finally { warming = false; }
  }

  function pickFiles(multiple = true) {
    return new Promise((resolve) => {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.multiple = multiple; inp.accept = 'video/*,.mp4,.mov,.m4v,.mkv,.webm,.ts,.mts,.m2ts';
      inp.style.display = 'none'; document.body.appendChild(inp);
      let fin = false;
      const end = (list) => { if (fin) return; fin = true; inp.remove(); resolve(list); };
      inp.addEventListener('change', () => end([...inp.files].map(addLocal)), { once: true });
      inp.addEventListener('cancel', () => end([]), { once: true });
      inp.click();
    });
  }
  const sanitize = (s) => String(s || '').replace(/[\/\\:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 90) || 'clip';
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
    const p = window.KFR_CONV ? await KFR_CONV.probe(L.file).catch(() => null) : null; // 形式・コマ数（読めない形式は null）
    const conv = !!window.KFR_CONV && await KFR_CONV.supported();
    const copyable = !!p && ['h264', 'hevc'].includes(p.vcodec); // 入れ物を mp4 に替えるだけで済む
    if (!ok) {
      if (!p) throw new Error('この形式の映像は、ウェブ版では読めません（AVI・WMV などの古い形式）。Mac 版で追加してください');
      if (!conv) throw new Error('この映像は変換が必要ですが、このブラウザではできません。ブラウザを新しくするか、Mac 版で追加してください');
      if (!p.canDecodeAudio) throw new Error('この映像の音声の形式（AC-3 など）は、このブラウザでは変換できません。Mac 版で追加してください');
      if (!copyable && !p.canDecode) throw new Error('この映像は、このブラウザでは変換できません。Mac 版で追加してください');
    }
    // どの端末でも再生できる形ならそのまま送る。変換できないブラウザでは、ここで再生できればそのまま送る（前の版と同じ）
    const asIs = ok && (!p || !conv || (p.mp4 && copyable && ['aac', 'mp3', ''].includes(p.acodec)));
    const info = {
      duration: ok && Number.isFinite(v.duration) ? v.duration : p.duration, width: ok ? v.videoWidth : p.width, height: ok ? v.videoHeight : p.height,
      fps: p ? p.fps : 0, vcodec: p ? p.vcodec : '', acodec: p ? p.acodec : '', asIs, mp4: !!p && p.mp4,
      hasAudio: p ? p.hasAudio : v.audioTracks ? v.audioTracks.length > 0 : (v.mozHasAudio != null ? v.mozHasAudio : true),
      size: L.file.size, format: p && /transport/i.test(p.format) ? 'mpegts' : (L.file.name.match(/\.([^.]+)$/) || ['', 'mp4'])[1].toLowerCase(),
    };
    L.asIs = ok; // この端末でそのまま再生できるか
    let thumb = null;
    if (!ok) {
      const blob = await KFR_CONV.thumb(L.file, Math.min(info.duration * 0.1, 600));
      if (blob) { thumb = `webthumb:${++localSeq}`; THUMBS[thumb] = blob; }
    } else try {
      v.currentTime = Math.min(info.duration * 0.1, 600);
      await new Promise((res) => { v.addEventListener('seeked', res, { once: true }); setTimeout(res, 8000); });
      const c = document.createElement('canvas'); c.width = 480; c.height = Math.round(480 * info.height / info.width);
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.82));
      if (blob) { thumb = `webthumb:${++localSeq}`; THUMBS[thumb] = blob; }
    } catch (_) {}
    v.removeAttribute('src'); v.load();
    return { file: k, info, thumb, cloudOnly: false, duplicateOf: null, inTeam: '', title: L.file.name.replace(/\.[^.]+$/, ''), date: KFRGameSearch.fileDate(L.file.name, L.file.lastModified), asIsPossible: info.asIs };
  }
  // ---------------------------------------------------------------- 選手への共有（サインインなしの選手ページ）
  // ウェブ版は、公開用のファイルと、そこで使う映像だけを1つずつ「リンクを知っている全員（閲覧者）」にする（フォルダごとは公開しない）
  const PUBLIC_DONE = new Set();
  async function makePublic(id) {
    if (PUBLIC_DONE.has(id)) return;
    for (let tries = 0; ; tries++) try {
      await req('POST', `/drive/v3/files/${id}/permissions`, { params: { ...common, fields: 'id' },
        body: JSON.stringify({ type: 'anyone', role: 'reader', allowFileDiscovery: false }), headers: { 'Content-Type': 'application/json' } });
      break;
    } catch (e) {
      // 続けて公開しすぎたとき（Google の一時的な制限）は、少し待ってやり直す
      if (tries < 4 && (e.status === 429 || (e.status === 403 && /rateLimitExceeded/i.test(e.detail || '')))) { await new Promise((f) => setTimeout(f, 1500 * 2 ** tries)); continue; }
      if (e.status === 403) {
        const why = (/"reason":\s*"([^"]+)"/.exec(e.detail || '') || [])[1] || '不明';
        throw Object.assign(new Error('Google ドライブで「リンクを知っている全員」に公開できませんでした。チームのフォルダの持ち主のアカウント（大学・会社のアカウントなど）の設定で、外への公開が禁止されている可能性があります。'
          + `（Google の理由: ${why}）`), { code: 'nopublic' });
      }
      throw e;
    }
    PUBLIC_DONE.add(id);
  }
  const MIN_SHARE_BYTES = 20000; // Mac 版（main.js）と同じ
  const shareBroken = (rel) => rel.startsWith(DIRS.shareMedia + '/') && !!H.rel2id[rel] && !!(H.meta || {})[H.rel2id[rel]] && H.meta[H.rel2id[rel]].size < MIN_SHARE_BYTES;
  async function sharePublish({ rel, payload }) {
    await scanMedia(); // アップロードしたばかりの映像も見つけられるように
    // まだ Google ドライブに無い映像は、今回は外して公開し、あとで足す
    // 送る用に作った映像が空・途中までのものは、外して公開し、画面で作り直す（Mac 版と同じ）
    const broken = KFRShare.payloadRels(payload).filter((r) => shareBroken(r));
    const { payload: out, missing, waiting } = KFRShare.withIds(payload, Object.fromEntries(Object.entries(H.rel2id).filter(([r]) => !broken.includes(r))), { dropMissing: true });
    await KFRShare.pooled(KFRShare.payloadRels(out), 4, makePublic);
    if (!H.dirIds.pages) H.dirIds.pages = await createFolder(H.folderId, DIRS.pages);
    const name = rel.split('/').pop();
    const ex = newest((await children(H.dirIds.pages)).filter((f) => f.name === name));
    let fileId;
    if (ex) { fileId = ex.id; await updateJson(fileId, out); } else fileId = await createJson(H.dirIds.pages, name, out);
    await makePublic(fileId);
    return { fileId, missing, waiting, broken };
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
    if (!H.dirIds[key]) { // 作る前に、ほかの人が作っていないか確かめる（同じ名前のフォルダを2つ作らない）
      const hit = (await children(H.folderId)).find((f) => f.mimeType === FOLDER_MIME && f.name === DIRS[key]);
      H.dirIds[key] = hit ? hit.id : await createFolder(H.folderId, DIRS[key]);
    }
    return H.dirIds[key];
  }
  /** 大きなファイルを少しずつ送る（webapp/upload.js）。keepId: 試合の番号。渡すと、閉じても続きから送れるよう端末に覚える */
  async function uploadBlob(parentId, name, blob, onProgress, cancelled, replaceId = '', keepId = '') {
    const work = () => KFRUpload.send({
      drive: DRIVE, blob, name, parentId, replaceId, onProgress, cancelled,
      token: async () => { await needToken(); return H.token; }, expired: () => { H.exp = 0; },
      keep: keepId ? { get: () => (upGet(keepId) || {}).to, set: (to) => upSet(keepId, { to }), clear: () => upSet(keepId, { to: null }) } : null,
    });
    return window.KFR_CONV ? KFR_CONV.hold(work) : work(); // 送り終わるまで画面を暗くせず、閉じようとしたら知らせる
  }
  /*
   * 途中で止まった追加の続き（段階2。データ仕様書 9.5）: localStorage の kfr.up.<試合の番号> に
   *   { email, folderId, at, src: 選んだファイルの印, made: 変換が終わって端末に残してある動画, to: 送り先と、どこまで送ったか }
   * 送り終えた・中止した・試合を消した・サインアウトしたときに消す。約6日で使わなくなる
   */
  const UP = 'kfr.up.';
  function upGet(id) { const r = LS.get(UP + id, null); return KFRUpload.fresh(r, { email: H.email, folderId: H.folderId }) ? r : null; }
  function upSet(id, patch) { LS.set(UP + id, { ...(upGet(id) || { email: H.email, folderId: H.folderId, at: Date.now() }), ...patch }); }
  async function upDrop(id) {
    const r = LS.get(UP + id, null); localStorage.removeItem(UP + id);
    if (r && r.made && window.KFR_CONV) await KFR_CONV.dropKept(r.made.tmp);
  }
  const upIds = () => Object.keys(localStorage).filter((k) => k.startsWith(UP)).map((k) => k.slice(UP.length));
  function job(id, patch) { if (id) emit('job', { id, ...patch }); }

  // ---------------------------------------------------------------- 変換・つなげる・送る用の切り出し（webapp/convert.js。v2.2）
  const KEEP = 'タブを閉じると止まります';
  const pct = (r) => Math.round(r * 100) + '%';
  /** Google ドライブの映像を、必要な所だけ読む（convert.js の読み込み元） */
  async function driveSrc(rel) {
    const id = H.rel2id[rel]; if (!id) throw new Error('映像がまだ Google ドライブに届いていません');
    const size = ((H.meta || {})[id] || {}).size || +(await req('GET', `/drive/v3/files/${id}`, { params: { ...common, fields: 'size' } })).size;
    const read = async (s, e) => {
      for (let tries = 0; ; tries++) {
        try {
          const b = new Uint8Array(await (await req('GET', `/drive/v3/files/${id}`, { params: { ...common, alt: 'media' }, headers: { Range: `bytes=${s}-${e - 1}` }, raw: true })).arrayBuffer());
          if (b.length !== e - s) throw new Error('映像を最後まで読めませんでした');
          return b;
        } catch (err) {
          if (tries >= 5 || [403, 404].includes(err.status)) throw err;
          await new Promise((r) => setTimeout(r, 1500 * (tries + 1)));
        }
      }
    };
    return { size, read };
  }
  /** 仕事の進み具合・中止・失敗の知らせをまとめる */
  async function runJob(jobId, label, fn) {
    job(jobId, { state: 'running', ratio: 0, message: '準備しています…', label });
    try {
      const r = await fn(() => !!JOBC[jobId]);
      job(jobId, { state: 'done', ratio: 1, message: 'できました' });
      return r;
    } catch (e) { job(jobId, { state: e.cancelled ? 'cancelled' : 'error', message: e.message }); throw e; }
  }
  /** 変換の順番を待つ。待っている間は「あと何件」を出す */
  const inLine = (jobId, fn) => KFR_CONV.queue(fn, (n) => { if (!JOBC[jobId]) job(jobId, { ahead: n, ...(n ? {} : { message: '始めています…' }) }); }, () => !!JOBC[jobId]);
  const stopIf = (c) => { if (c()) throw Object.assign(new Error('中止しました'), { cancelled: true }); };
  // ---------------------------------------------------------------- クリップごとのサムネイル（プレイリストの一覧など）
  const CTHUMB = 'cthumb|', CTHUMB_MAX = 400;
  let thumbQ = Promise.resolve();
  /** その場面の絵を1枚読んで、この端末に取り置く。作れないときは null（試合のサムネイルを出す） */
  async function clipThumb(clipId, t, gameId, rel) {
    const key = `${CTHUMB}${H.folderId}|${clipId}|${(+t).toFixed(1)}`;
    let blob = await BK.get(key);
    if (!blob) {
      if (!window.KFR_CONV || typeof VideoDecoder === 'undefined' || !tokenOk()) return null;
      const f = localFile(gameId); if (!f && !H.rel2id[rel]) return null;
      const p = thumbQ.then(() => KFR_CONV.clipThumb(f ? 'l:' + gameId : rel, async () => f || driveSrc(rel), +t, 360)); // 1枚ずつ
      thumbQ = p.catch(() => {});
      blob = await p; if (!blob) return null;
      if (await BK.count(CTHUMB) > CTHUMB_MAX) await BK.drop(CTHUMB); // たまりすぎたら一度空にする
      BK.putBlob(key, blob);
    }
    const k = `webthumb:${++localSeq}`; THUMBS[k] = blob; return k;
  }
  /** できた動画を送り、端末の中の一時的なファイルを消す */
  async function sendMade(made, key, name, onProgress, cancelled, keepId = '') {
    let kept = false;
    try {
      const rel = `${DIRS[key]}/${name}`;
      if (keepId && made.tmp) upSet(keepId, { made: { tmp: made.tmp, key, name, size: made.blob.size, height: made.height, duration: made.duration, transcoded: made.transcoded } });
      const id = await uploadBlob(await ensureDir(key), name, made.blob, onProgress, cancelled, H.rel2id[rel], keepId);
      addFile(rel, id, made.blob.size, 'video/mp4');
      return { rel, size: made.blob.size };
    } catch (e) { kept = !!keepId && !!made.tmp && !e.cancelled; throw e; } finally { if (!kept) { await made.drop(); if (keepId) await upDrop(keepId); } } // 通信などで止まったら、続きから送れるように残す
  }
  /** 変換が終わっていた動画を、続きから送る（元のファイルを選び直さなくてよい） */
  async function sendKept({ gameId, title, jobId }) {
    return runJob(jobId, `続きを送る: ${title}`, async (cancelled) => {
      const m = (upGet(gameId) || {}).made, k = m && await KFR_CONV.kept(m.tmp, m.size);
      if (!k) { await upDrop(gameId); throw new Error('変換した動画がこの端末に残っていませんでした。「編集 ▾」から、もう一度やり直してください'); }
      const show = (r) => { job(jobId, { ratio: r, message: `アップロード中 ${pct(r)}（${KEEP}）` }); emit('gameadd', { gameId, phase: 'copy', ratio: r }); };
      const up = await sendMade({ ...m, blob: k.blob, drop: k.drop }, m.key, m.name, show, cancelled, gameId);
      return { ...up, transcoded: m.transcoded, height: m.height, duration: m.duration, copied: true };
    });
  }
  /** 選手に送る映像を、送る前に確かめる（映像が入っていて、長さが合うか）。だめなら送らない */
  async function checkMade(made, sec) {
    const p = await KFR_CONV.probe(made.blob);
    if (p && p.width && made.blob.size >= MIN_SHARE_BYTES && (!sec || p.duration > Math.min(sec * 0.8, sec - 1.5))) return;
    await made.drop();
    throw new Error('送る用の映像をうまく作れませんでした。もう一度試してください');
  }
  const canPlay = (blob) => new Promise((res) => {
    const v = document.createElement('video'), url = URL.createObjectURL(blob);
    const fin = (ok) => { clearTimeout(to); v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); res(ok); };
    const to = setTimeout(() => fin(true), 20000); // 分からないときは止めない
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    v.addEventListener('loadeddata', () => fin(v.videoWidth > 0), { once: true });
    v.addEventListener('error', () => fin(false), { once: true });
    v.src = url;
  });
  async function joinGames({ gameId, title, items, jobId }) {
    const srcs = items.map((it) => { const L = LOCAL[it.file]; if (!L) throw new Error('元のファイルが見つかりません。もう一度選んでください'); return L.file; });
    return runJob(jobId, `${items.length}本をつなげる: ${title}`, async (cancelled) => {
      const show = (r, m, phase) => { job(jobId, { ratio: r, message: m }); emit('gameadd', { gameId, phase, ratio: r }); };
      const made = await inLine(jobId, () => { stopIf(cancelled); return KFR_CONV.join(srcs, items.map((it) => it.info), { cancelled, onProgress: (r) => show(r * 0.7, `つなげています ${pct(r)}（${KEEP}）`, 'join') }); });
      const up = await sendMade(made, 'games', `${sanitize(title)} [${gameId}].mp4`, (r) => show(0.7 + r * 0.3, `アップロード中 ${pct(r)}（${KEEP}）`, 'join'), cancelled, gameId);
      return { ...up, transcoded: made.transcoded, height: made.height, duration: made.duration };
    });
  }
  /** 選手に送るクリップを、送る範囲だけ 720p で切り出す。前に作ったものがあれば使い回す */
  async function shareCut({ items, jobId }) {
    return runJob(jobId, `送るクリップを切り出し（${items.length}本）`, async (cancelled) => {
      await scanMedia();
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (H.rel2id[it.out] && !shareBroken(it.out)) continue;
        const at = (r, m) => job(jobId, { ratio: (i + r) / items.length, message: `${i + 1}/${items.length}本目: ${m}（${KEEP}）` });
        const made = await inLine(jobId, async () => { stopIf(cancelled); return KFR_CONV.cut(await driveSrc(it.rel), it.start, it.end, { cancelled, onProgress: (r) => at(r * 0.7, '切り出し中') }); });
        await checkMade(made, it.end - it.start);
        await sendMade(made, 'shareMedia', it.out.split('/').pop(), (r) => at(0.7 + r * 0.3, 'アップロード中'), cancelled);
      }
      return true;
    });
  }
  /** 試合まるごとの、選手用の軽い版（720p） */
  async function shareLite({ rel, out, title, duration, jobId }) {
    return runJob(jobId, `選手用の軽い版: ${title}`, async (cancelled) => {
      await scanMedia();
      if (H.rel2id[out] && !shareBroken(out)) return { rel: out };
      const made = await inLine(jobId, async () => { stopIf(cancelled); return KFR_CONV.lite(await driveSrc(rel), { cancelled, onProgress: (r) => job(jobId, { ratio: r * 0.8, message: `軽くしています ${pct(r)}（${KEEP}）` }) }); });
      await checkMade(made, +duration || 0);
      return sendMade(made, 'shareMedia', out.split('/').pop(), (r) => job(jobId, { ratio: 0.8 + r * 0.2, message: `アップロード中 ${pct(r)}` }), cancelled);
    });
  }

  // ---------------------------------------------------------------- トリミングした部分を映像から削除（Mac 版 main.js の game:trimDelete と同じ役。データ仕様書 4.2）
  /*
   * 新しい映像を「別のファイル」として置くまで。元の映像にはさわらない（切り替えとゴミ箱は src/library.js finishTrims）。
   * 途中で閉じたときのために、kfr.up.trim-<試合の番号> に trim: { from（元の映像）, name, removed, size, rel（送り終えたら） } と、できた動画（made）・送り先（to）を覚える
   */
  const trimKey = (gameId) => 'trim-' + gameId;
  function canTrim() { return ['chrome', 'edge'].includes(KFR_INSTALL.browserOf(navigator)) && !!window.KFR_CONV && !!navigator.locks; } // iPad は、本物で確かめてから
  async function trimDelete({ gameId, title, rel, ranges, jobId }) {
    if (!canTrim() || !(await KFR_CONV.supported())) throw new Error('パソコンの Chrome か Edge の新しい版で開くか、Mac 版で削除してください');
    return navigator.locks.request('kfr-up-' + trimKey(gameId), { ifAvailable: true }, (lock) => {
      if (!lock) throw new Error('この試合は、別のタブで削除の作業をしているところです');
      return runJob(jobId, `トリミングした部分を削除: ${title}`, (cancelled) => trimNow({ gameId, rel, ranges, jobId, cancelled }));
    });
  }
  async function trimNow({ gameId, rel, ranges, jobId, cancelled }) {
    const id = trimKey(gameId), had = upGet(id), show = (ratio, message) => job(jobId, { ratio, message: `${message}（${KEEP}）` });
    let t = had && had.trim && had.trim.from === rel ? had.trim : null, made = null;
    if (t && t.rel) return { rel: t.rel, size: t.size, removed: t.removed };
    if (t && had.made) made = await KFR_CONV.kept(had.made.tmp, had.made.size);
    if (!made) {
      await upDrop(id);
      if (!ranges.length) throw new Error('小さくした映像がこの端末に残っていませんでした。元の映像はそのままです。もう一度「編集 ▾」→「トリミング」から始めてください');
      const L = H.localGames[gameId], own = L && L.savedFrom === rel ? localFile(gameId) : null; // この端末に保存した同じ映像があれば、それを読む
      const src = own || await driveSrc(rel);
      const base = rel.split('/').pop().replace(/\.[^.]+$/, '').replace(/（削除済み \d+）$/, '');
      upSet(id, { trim: { from: rel } });
      try {
        made = await inLine(jobId, () => { stopIf(cancelled); return KFR_CONV.trim(src, ranges, { cancelled, onProgress: (r) => show(r * 0.5, `${own ? '' : '映像を受け取りながら、'}トリミングした部分を抜いています ${pct(r)}`) }); });
        if (made.blob.size >= src.size) { await made.drop(); throw new Error('小さくなりませんでした。元の映像はそのままです'); }
      } catch (e) { await upDrop(id); throw e; }
      t = { from: rel, name: `${base}（削除済み ${Date.now()}）.mp4`, removed: made.removed, size: made.blob.size };
      upSet(id, { trim: t, ...(made.tmp ? { made: { tmp: made.tmp, size: t.size } } : {}) });
    }
    const key = Object.keys(DIRS).find((k) => DIRS[k] === rel.split('/')[0]), to = `${DIRS[key]}/${t.name}`;
    try {
      await scanMedia();
      if (!H.rel2id[to]) addFile(to, await uploadBlob(await ensureDir(key), t.name, made.blob, (r) => show(0.5 + r * 0.5, `小さくした映像を送っています ${pct(r)}`), cancelled, '', id), t.size, 'video/mp4'); // もうあれば、送り終えた直後に閉じていた
    } catch (e) {
      if (e.cancelled || !made.tmp) { await made.drop(); await upDrop(id); throw e; }
      throw new Error('小さくした映像を送れませんでした。元の映像はそのままです。もう一度「トリミングした部分を映像から削除…」を押すと、続きから送れます');
    }
    upSet(id, { trim: { ...t, rel: to }, made: null }); // 記録に書き終わるまでは覚えておく（trimForget で消す）
    await made.drop();
    return { rel: to, size: t.size, removed: t.removed };
  }
  /** 途中で閉じた作業: [{ gameId, from, removed, ready（作り終えていて、続きから送れる・送り終えている） }]。別のタブで作業中のものは入れない */
  async function trimPending() {
    const ids = upIds().filter((k) => k.startsWith('trim-') && upGet(k)); if (!ids.length || !navigator.locks) return [];
    const held = new Set((await navigator.locks.query()).held.map((l) => l.name));
    return ids.filter((k) => !held.has('kfr-up-' + k)).map((k) => { const r = upGet(k), t = r.trim || {}; return { gameId: k.slice(5), from: t.from, removed: t.removed || [], rel: t.rel || '', ready: !!(t.rel || r.made) }; });
  }

  // ---------------------------------------------------------------- 書き出し（convert.js の compose。だめなときは再生しながら録画 = record.js）
  const recItem = (it, extra = {}) => ({ url: H.rel2id[it.rel] ? `media/${H.rel2id[it.rel]}` : '', start: it.start, end: it.end, title: it.title, telop: it.telop, ...extra });
  // 書き出し先: Chrome・Edge は場所を選べる。ほかのブラウザ（Safari・iPad）はダウンロードに入る
  const canPick = () => !!window.showSaveFilePicker && !!window.showDirectoryPicker;
  const aborted = (e) => { if (e.name === 'AbortError') return null; throw new Error('保存する場所を開けませんでした（' + e.message + '）'); };
  const pickSave = async (name) => (canPick() ? showSaveFilePicker({ suggestedName: sanitize(name || 'プレイリスト') + '.mp4', types: [{ description: '動画（mp4）', accept: { 'video/mp4': ['.mp4'] } }] }).then((file) => ({ file }), aborted) : 'download');
  const pickDir = async () => (canPick() ? showDirectoryPicker({ mode: 'readwrite' }).then((dir) => ({ dir }), aborted) : 'download');
  let savedTo = 'download';
  /** できた動画を、選んだ場所かダウンロードに保存する。名前が重なれば (2) などを付ける */
  async function saveOut(blob, name, ext, to) {
    let fh = to && to.file, file = sanitize(name) + ext;
    if (to && to.dir) {
      for (let n = 2; await to.dir.getFileHandle(file).then(() => true, () => false); n++) file = `${sanitize(name)} (${n})${ext}`;
      fh = await to.dir.getFileHandle(file, { create: true });
    }
    savedTo = fh ? 'picked' : 'download';
    if (!fh) { KFR_REC.download(blob, file); return file; }
    const w = await fh.createWritable(); await blob.stream().pipeTo(w);
    return fh.name;
  }
  /** 書き出しの元の映像: この端末にあればそれ、なければ Google ドライブ */
  async function exportSrc(it, seen) {
    const key = it.gameId || it.rel;
    if (!seen[key]) { const f = localFile(it.gameId); seen[key] = f || await driveSrc(it.rel); }
    return seen[key];
  }
  /** 直接 mp4 を作れるか（作れないブラウザ・形式では、前からの「再生しながら録画」にする） */
  async function canCompose(items, seen) {
    if (!window.KFR_CONV || !(await KFR_CONV.supported())) return false;
    for (const it of items) { const s = await exportSrc(it, seen); if (s.ok == null) s.ok = await KFR_CONV.readable(s); if (!s.ok) return false; }
    return true;
  }
  async function exportPlaylist({ items, name, output, preset, gapSeconds, burnTitle, jobId }) {
    const label = `プレイリスト書き出し: ${name}`, seen = {};
    const list = items.map((it) => ({ ...it, burnTitle }));
    job(jobId, { state: 'running', ratio: 0, message: '準備しています…', label });
    let direct = false;
    try { direct = await canCompose(list, seen); } catch (e) { job(jobId, { state: 'error', message: e.message }); throw e; }
    if (!direct) return recordJob(jobId, label, list.map((it) => recItem(it, { burnTitle })), { preset, gapSeconds }, name, output);
    return runJob(jobId, label, async (cancelled) => {
      const [w, h] = KFR_REC.PRESETS[preset] || KFR_REC.PRESETS['1080p'];
      for (const it of list) it.src = seen[it.gameId || it.rel];
      const made = await inLine(jobId, () => { stopIf(cancelled); return KFR_CONV.compose(list, { w, h, gap: gapSeconds, draw: KFR_REC.drawText, cancelled, onProgress: (r) => job(jobId, { ratio: r * 0.98, message: `書き出し中 ${pct(r)}（${KEEP}）` }) }); });
      return saveMade(made, name, output);
    });
  }
  async function saveMade(made, name, to) {
    const file = await saveOut(made.blob, name, '.mp4', to);
    if (savedTo === 'picked') await made.drop(); else setTimeout(() => made.drop(), 10 * 60e3); // ダウンロードが終わるまでは消さない
    return { output: file, size: made.blob.size };
  }
  /** 選んだクリップを1本ずつ mp4 に（元の大きさのまま）。1つの仕事として進み具合を出す */
  async function exportClips({ items, dir, jobId }) {
    const label = `クリップ書き出し（${items.length}本）`, seen = {}, outs = [];
    return runJob(jobId, label, async (cancelled) => {
      const direct = await canCompose(items, seen);
      for (let i = 0; i < items.length; i++) {
        const it = items[i], show = (r, m) => job(jobId, { ratio: (i + r) / items.length, message: `${i + 1}/${items.length}  ${it.title}${m ? '  ' + m : ''}（${KEEP}）`, ...(direct ? {} : { keep: 'front' }) });
        if (!direct) { stopIf(cancelled); const r = await recordOne([recItem(it)], { preset: '1080p', cancelled, onProgress: (x) => show(x, '録画中') }); outs.push(await saveOut(r.blob, it.title, r.ext, dir)); continue; }
        const made = await inLine(jobId, async () => { stopIf(cancelled); return KFR_CONV.master(await exportSrc(it, seen), it.start, it.end, { cancelled, onProgress: show }); });
        outs.push((await saveMade(made, it.title, dir)).output);
      }
      return outs;
    });
  }
  async function recordOne(items, opts) {
    if (!window.KFR_REC || !KFR_REC.supported()) throw new Error('このブラウザでは書き出しができません（Safari・Chrome の新しい版で開いてください）');
    if (items.some((x) => !x.url)) throw new Error('映像がまだ Google ドライブに届いていないクリップがあります');
    return KFR_REC.record(items, opts);
  }
  async function recordJob(jobId, label, items, opts, name, to) {
    job(jobId, { state: 'running', ratio: 0, message: '再生しながら録画しています', label, keep: 'front' });
    try {
      const r = await recordOne(items, { ...opts, cancelled: () => !!JOBC[jobId], onProgress: (x, m) => job(jobId, { ratio: x, message: `録画中 ${Math.round(x * 100)}%  ${m || ''}` }) });
      const file = await saveOut(r.blob, name, r.ext, to);
      job(jobId, { state: 'done', ratio: 1, message: 'できました' });
      return { output: file, size: r.blob.size };
    } catch (e) {
      job(jobId, { state: e.cancelled ? 'cancelled' : 'error', message: e.message });
      throw e;
    }
  }

  /** 送っている試合の印（別のタブが「途中で止まった」と間違えないように） */
  const upLock = (gameId, fn) => (navigator.locks ? navigator.locks.request('kfr-up-' + gameId, fn) : fn());
  async function addGameNow({ gameId, title, file, info, playable, jobId, folder }) {
    const had = upGet(gameId);
    if (had && had.made && !file) return sendKept({ gameId, title, jobId });
    const L = LOCAL[file]; if (!L) throw new Error('元のファイルが見つかりません。もう一度選んでください');
    const sig = await KFRUpload.sigOf(L.file);
    if (had && had.src !== sig) await upDrop(gameId); // 別のファイルに替えたときは、最初から
    else if (had && had.made && await KFR_CONV.kept(had.made.tmp, had.made.size)) return sendKept({ gameId, title, jobId });
    upSet(gameId, { src: sig });
    const key = folder === 'single' ? 'singles' : 'games';
    if ((!info.asIs || playable === false || info.lite) && window.KFR_CONV && await KFR_CONV.supported()) {
      return runJob(jobId, `チームのフォルダへ: ${title}`, async (cancelled) => {
        const what = info.lite ? '軽くしています' : '再生できる形式（mp4）に変換中';
        const show = (r) => { job(jobId, { ratio: r * 0.6, message: `${what} ${pct(r)}（${KEEP}）` }); emit('gameadd', { gameId, phase: 'convert', ratio: r }); };
        // lite: 重い録画を軽くする（短い辺 1080・30コマ・約5Mbps。src/lighten.js）
        const lp = info.lite && window.KFRLighten ? KFRLighten.litePlan(info) : null;
        const liteOpt = lp ? { maxHeight: lp.height, vbps: lp.vbps, ...(lp.fps ? { fps: lp.fps } : {}) } : {};
        const made = await inLine(jobId, async () => {
          stopIf(cancelled);
          const force = !!lp || (info.mp4 && playable === false); // mp4 なのに再生できないときは、入れ物を替えても直らない
          let r = await KFR_CONV.convert(L.file, { force, cancelled, onProgress: show, ...liteOpt });
          if (!r.transcoded && !(await canPlay(r.blob))) { await r.drop(); r = await KFR_CONV.convert(L.file, { force: true, cancelled, onProgress: show, ...liteOpt }); }
          return r;
        });
        const up = await sendMade(made, key, `${sanitize(title)} [${gameId}].mp4`, (r) => { job(jobId, { ratio: 0.6 + r * 0.4, message: `アップロード中 ${pct(r)}（${KEEP}）` }); emit('gameadd', { gameId, phase: 'copy', ratio: r }); }, cancelled, gameId);
        return { ...up, transcoded: true, height: made.height, copied: true };
      });
    }
    const ext = ((L.file.name.match(/\.[^.]+$/) || ['.mp4'])[0]).toLowerCase();
    const cont = (upGet(gameId) || {}).to; // 続きから送るときは、始めたときの名前のまま（途中で試合の名前を変えていても）
    const name = (cont && cont.name) || `${sanitize(title)} [${gameId}]${ext}`;
    const label = `Google ドライブへ: ${title}`;
    job(jobId, { state: 'running', ratio: 0, message: 'アップロード中 0%', label });
    try {
      const id = await uploadBlob(await ensureDir(key), name, L.file, (r) => {
        job(jobId, { ratio: r, message: `アップロード中 ${Math.round(r * 100)}%（${KEEP}・${(r * L.file.size / 1e9).toFixed(2)} / ${(L.file.size / 1e9).toFixed(2)}GB）` });
        emit('gameadd', { gameId, phase: 'copy', ratio: r });
      }, () => !!JOBC[jobId], '', gameId);
      await upDrop(gameId);
      const rel = `${DIRS[key]}/${name}`; addFile(rel, id, L.file.size, L.file.type || 'video/mp4');
      job(jobId, { state: 'done', ratio: 1, message: 'アップロードしました' });
      return { rel, size: L.file.size, transcoded: false, height: info.height, copied: true };
    } catch (e) {
      if (e.cancelled) await upDrop(gameId);
      job(jobId, { state: e.cancelled ? 'cancelled' : 'error', message: e.message });
      throw e;
    }
  }

  window.api = {
    env: { web: true },
    on: (ch, f) => { (H.listeners[ch] || (H.listeners[ch] = [])).push(f); },
    localGet: async () => (await loadSaved(), { games: { ...H.localGames }, settings: settings(), paths: { root: '', exports: '', share: '', thumbs: '', app: '' }, font: true, free: null, version: window.KFR_WEB_VERSION || '', build: 'web' }),
    settings: async (patch) => { const s = { ...LS.get('kfr.settings', {}), ...patch }; LS.set('kfr.settings', s); return s; },
    setTheme: async (theme) => { const s = { ...LS.get('kfr.settings', {}), theme }; LS.set('kfr.settings', s); return theme; },
    diskFree: async () => (await webStorage()).free,
    webStorage, saveGameLocal, removeGameLocal, warmVideos,
    /** 見た映像の取り置きを消す（保存した試合はそのまま） */
    clearSeen: () => caches.delete('kfr-vid-1'),

    teamOpen: async ({ me }) => openTeam(me),
    teamWrite: async (patches) => H.rec.write(patches),
    teamSetOwner: setOwner,
    // 画面の上の帯（記録の状態）から呼ばれるもの（records.js）
    teamHealth: async () => (H.rec ? H.rec.health() : null),
    teamGoOnline: () => goOnline(),
    teamFlush: async () => (H.rec ? H.rec.sendNow() : true),
    teamDismissNote: async () => H.rec.dismissNote(),
    teamRestoreMember: async (f) => H.rec.restoreMember(f),
    teamForgetMember: async (f) => H.rec.forgetMember(f),
    teamName: async (name) => { const m = LS.get('kfr.me', {}); LS.set('kfr.me', { ...m, name }); if (H.rec) H.rec.setName(name); },
    teamMeta: async (key, value) => { if (H.rec) H.rec.setMeta(key, value); },
    teamClose: async () => { clearInterval(H.pollTimer); return H.rec ? H.rec.close() : true; },
    teamWebUrl: async () => (H.folderId ? `https://drive.google.com/drive/folders/${H.folderId}` : ''),
    teamExists: async (rels) => Object.fromEntries(rels.map((r) => [r, !!H.rel2id[r]])),
    teamSyncState: async (rels) => Object.fromEntries(rels.map((r) => [r, H.rel2id[r] ? { exists: true, local: Object.values(H.localGames).some((x) => x.savedFrom === r), cachedPct: 0, uploaded: true, size: ((H.meta || {})[H.rel2id[r]] || {}).size || 0 } : { exists: false }])),
    teamStatus: async () => ({}),
    teamRemove, teamCreate: notWeb, teamPick: notWeb,

    clipThumb: async ({ clipId, t, gameId, rel }) => {
      const own = await clipThumb(clipId, t, gameId, rel).catch((e) => { console.warn('thumb', e.message); return null; });
      if (own) return own;
      const g = ((typeof S !== 'undefined' && S.db && S.db.games) || []).find((x) => x.id === gameId); // S は window には付かない（v2.1 まで、いつも「なし」になっていた）
      return g && g.thumbRel && H.rel2id[g.thumbRel] ? `${TEAM_DIR}/${g.thumbRel}` : null;
    },
    openExternal: async (url) => { window.open(url, '_blank', 'noopener'); },
    openPath: async () => { toast('ウェブ版では開けません（Mac 版で開いてください）'); },
    reveal: async (p) => {
      const id = H.rel2id[relOf(p)];
      if (id) return void window.open(`https://drive.google.com/file/d/${id}/view`, '_blank', 'noopener'); // Finder の代わり
      toast(savedTo === 'picked' ? '選んだ場所に保存しました' : 'ダウンロードしました（ブラウザのダウンロード先に保存されています）', '', 5000);
    },
    cancelJob: async (id) => { JOBC[id] = true; job(id, { ahead: 0, message: '中止します…' }); if (window.KFR_CONV) KFR_CONV.tell(); },
    /** 新しい版があるか: 公開ページの version.json（make-web が置く）と、いま開いている画面の版を比べる */
    checkUpdate: async () => {
      const cur = window.KFR_WEB_VERSION || '', [v, built = ''] = cur.split('-web-');
      const r = await fetch('version.json', { cache: 'no-store' }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
      if (!r || !r.version) throw new Error('新しい版があるか、確かめられませんでした。インターネット接続を確かめてください');
      const available = r.version !== v ? KFR_NEWER(r.version, v) : r.built > built;
      return { available, current: v, latest: r.version, notes: r.notes || '', manifest: available ? { web: true } : null, checkedAt: Date.now() };
    },
    dismissUpdate: async () => {},
    /** 新しい版にする = 変更を送ってから、画面を開き直す */
    installUpdate: async () => {
      if (!(await window.api.teamFlush())) throw new Error('送れていない変更があります。インターネット接続を確かめて、保存できてからもう一度押してください');
      H.leaving = true; location.reload(); return new Promise(() => {});
    },

    // 映像の追加（どの端末でも再生できる形ならそのまま、ほかは mp4 に変換して Google ドライブへ）
    pickVideos: () => pickFiles(),
    fileTypes: 'mp4・mov・mkv・webm・ts',
    pathForFile: (f) => (f && f.type && /^video\//.test(f.type) || /\.(mp4|mov|m4v|mkv|webm|ts|mts|m2ts)$/i.test((f && f.name) || '') ? addLocal(f) : ''),
    probeGames: async (keys) => {
      const added = [], errors = [];
      for (const k of keys) {
        try { added.push(await probeLocal(k)); } catch (e) { errors.push({ file: (LOCAL[k] && LOCAL[k].file.name) || '', error: e.message }); }
      }
      return { added, errors };
    },
    // この画面を開いている間は、選んだ元のファイルでそのまま再生できる（送り終わる前から分析できる。閉じると忘れる）
    linkGameFile: async (id, file) => (H.localGames[id] = { ...(H.localGames[id] || {}), file, savedFrom: '', fileOk: true, playable: !!(LOCAL[file] && LOCAL[file].asIs) }),
    async relinkGame(id, title, duration, size) {
      const [k] = await pickFiles(false); if (!k) return null;
      const it = await probeLocal(k);
      const had = size ? upGet(id) : null;
      if (size && (LOCAL[k].file.size !== size || (had && had.src && had.src !== await KFRUpload.sigOf(LOCAL[k].file)))) throw new Error(`追加しようとしたときと違うファイルです。同じファイルを選んでください${title ? `（「${title}」の映像）` : ''}`);
      if (duration && Math.abs(it.info.duration - duration) > 5 && !(await confirmBox('長さが共有されている映像と違います', 'クリップの時間位置がずれる可能性があります。このファイルを使いますか？', 'このファイルを使う', ''))) return null;
      const v = await window.api.linkGameFile(id, k);
      return { ...v, info: it.info };
    },
    gameThumb: async ({ gameId, thumb }) => {
      const blob = THUMBS[thumb]; if (!blob) throw new Error('サムネイルがありません');
      const name = `${gameId}.jpg`;
      const rel = `${DIRS.thumbs}/${name}`;
      addFile(rel, await uploadBlob(await ensureDir('thumbs'), name, blob, undefined, undefined, H.rel2id[rel]), blob.size, 'image/jpeg');
      return { rel, local: URL.createObjectURL(blob) };
    },
    addGame: (o) => upLock(o.gameId, () => addGameNow(o)),
    // 書き出し（直接 mp4 を作る。できないブラウザでは再生しながら録画）
    pickDir, pickSave, exportClips, exportPlaylist,
    exportPlaybookPdf: async ({ html } = {}) => new Promise((resolve, reject) => {
      const fr = document.createElement('iframe');
      fr.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
      const done = () => { setTimeout(() => { try { fr.remove(); } catch (_) {} }, 1000); resolve('printed'); };
      fr.onload = () => {
        try {
          const w = fr.contentWindow;
          w.addEventListener('afterprint', done, { once: true });
          w.focus();
          w.print();
          setTimeout(done, 4000);
        } catch (err) {
          try { fr.remove(); } catch (_) {}
          reject(err);
        }
      };
      fr.srcdoc = String(html || '');
      document.body.appendChild(fr);
    }),

    // Mac 版だけの操作（このMacの元ファイル）
    startDrag: () => {}, dropLocal: async (id) => { if (savedInfo()[id]) await removeGameLocal(id); await upDrop(id); delete H.localGames[id]; },
    // ライブコーディング（この端末だけに保存。webapp/livestore.js）
    liveList: async () => LIVE.list(), liveTrash: async (id) => LIVE.trash(id), liveRestore: async (id) => LIVE.restore(id),
    liveSave: async (s) => { if (navigator.storage && navigator.storage.persist && !H.persisted) navigator.storage.persist().then((x) => { H.persisted = x; }).catch(() => {}); return LIVE.save(s); },
    // AI チーム判定（Gemini API・キーはこの端末の localStorage のみに保存し、チームの記録には書かない）
    aiConfigGet: async () => {
      const AI = window.KFRAiTeam;
      const g = LS.get('kfr.geminiAi', {}) || {};
      const key = String(g.key || '').trim();
      const model = AI && AI.MODELS.some((m) => m.id === g.model) ? g.model : (AI ? AI.DEFAULT_MODEL : 'gemini-helium');
      return { hasKey: !!key, keyMask: key ? (g.keyMask || (AI ? AI.maskKey(key) : '')) : '', model };
    },
    aiConfigSet: async ({ apiKey, model, clearKey } = {}) => {
      const AI = window.KFRAiTeam;
      const prev = LS.get('kfr.geminiAi', {}) || {};
      const useModel = AI && AI.MODELS.some((m) => m.id === model) ? model : (prev.model || (AI ? AI.DEFAULT_MODEL : 'gemini-helium'));
      const next = { ...prev, model: useModel, at: Date.now() };
      if (clearKey) { delete next.key; delete next.keyMask; }
      else if (typeof apiKey === 'string' && apiKey.trim()) { next.key = apiKey.trim(); next.keyMask = AI ? AI.maskKey(next.key) : ''; }
      LS.set('kfr.geminiAi', next);
      return window.api.aiConfigGet();
    },
    aiTestKey: async ({ apiKey, model } = {}) => {
      const AI = window.KFRAiTeam;
      const g = LS.get('kfr.geminiAi', {}) || {};
      const key = (typeof apiKey === 'string' && apiKey.trim()) ? apiKey.trim() : String(g.key || '').trim();
      if (!key) throw new Error('Gemini の API キーを入力してください');
      const useModel = AI.MODELS.some((m) => m.id === model) ? model : (g.model || AI.DEFAULT_MODEL);
      const url = new URLSearchParams(location.search).get('mockGemini') || AI.DEFAULT_ENDPOINT;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 15000);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({ model: useModel, store: false, input: 'OKとだけ返してください。' }),
          signal: ctl.signal,
        });
        const text = await res.text().catch(() => '');
        if (!res.ok) throw new Error(AI.formatApiError(res.status, text).split(key).join('***'));
        return { ok: true, model: useModel, keyMask: AI.maskKey(key) };
      } catch (e) {
        if (e && e.name === 'AbortError') throw new Error('AI からの返答が時間内に届きませんでした。もう一度試してください');
        throw new Error(String((e && e.message) || 'Gemini への通信に失敗しました').split(key).join('***'));
      } finally { clearTimeout(timer); }
    },
    aiAnalyzeClips: async ({ items = [], targetSide = 'offense', existingTeams = [], existingLabels = [], model, jobId } = {}) => {
      const AI = window.KFRAiTeam;
      const g = LS.get('kfr.geminiAi', {}) || {};
      const key = String(g.key || '').trim();
      if (!key) throw new Error('Gemini の API キーが設定されていません。設定 → AI判定 でキーを登録してください');
      const useModel = AI.MODELS.some((m) => m.id === model) ? model : (g.model || AI.DEFAULT_MODEL);
      const url = new URLSearchParams(location.search).get('mockGemini') || AI.DEFAULT_ENDPOINT;
      const prompt = AI.buildPrompt({ existingTeams, existingLabels, targetSide });
      const scrub = (m) => String(m || '').split(key).join('***');
      const blobToB64 = (blob) => new Promise((res, rej) => {
        const rd = new FileReader();
        rd.onload = () => res(String(rd.result || '').replace(/^data:[^;]+;base64,/, ''));
        rd.onerror = () => rej(new Error('画像の変換に失敗しました'));
        rd.readAsDataURL(blob);
      });
      const grabViaVideo = async (srcUrl, ts) => {
        const v = document.createElement('video');
        v.muted = true; v.playsInline = true; v.crossOrigin = 'anonymous'; v.src = srcUrl;
        const waitEv = (ev) => new Promise((res, rej) => {
          const ok = () => { off(); res(); };
          const ng = () => { off(); rej(new Error('映像を読み込めませんでした')); };
          const tm = setTimeout(() => { off(); rej(new Error('映像の読み込みが時間切れになりました')); }, 15000);
          const off = () => { clearTimeout(tm); v.removeEventListener(ev, ok); v.removeEventListener('error', ng); };
          v.addEventListener(ev, ok, { once: true }); v.addEventListener('error', ng, { once: true });
        });
        try {
          await waitEv('loadedmetadata');
          const out = [];
          const w = Math.min(960, v.videoWidth || 960);
          const h = Math.max(1, Math.round(w * (v.videoHeight || 540) / (v.videoWidth || 960)));
          const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
          const ctx = cv.getContext('2d');
          for (const t of ts) {
            v.currentTime = Math.min(Math.max(0, t), Math.max(0, (v.duration || 0) - 0.05));
            await waitEv('seeked');
            ctx.drawImage(v, 0, 0, w, h);
            const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.85));
            if (blob) out.push({ time: t, mimeType: 'image/jpeg', base64: await blobToB64(blob) });
          }
          return out;
        } finally { v.removeAttribute('src'); v.load(); }
      };
      const grabFrames = async (it) => {
        const ts = AI.sampleTimestamps(it.start, it.end, 5);
        const f = localFile(it.gameId);
        if (!f && !H.rel2id[it.rel]) throw new Error('映像ファイルが見つかりませんでした');
        if (window.KFR_CONV && typeof VideoDecoder !== 'undefined' && (f || tokenOk())) {
          const out = [];
          for (const t of ts) {
            try {
              const p = thumbQ.then(() => KFR_CONV.clipThumb(f ? 'l:' + it.gameId : it.rel, async () => f || driveSrc(it.rel), t, 960));
              thumbQ = p.catch(() => {});
              const blob = await p;
              if (blob) out.push({ time: t, mimeType: 'image/jpeg', base64: await blobToB64(blob) });
            } catch (_) {}
          }
          if (out.length) return out;
        }
        const tmpUrl = f ? URL.createObjectURL(f) : `media/${H.rel2id[it.rel]}`;
        try { return await grabViaVideo(tmpUrl, ts); } finally { if (f) URL.revokeObjectURL(tmpUrl); }
      };
      const postOnce = async (body, isCancelled) => {
        const ctl = new AbortController();
        let timedOut = false;
        const tm = setTimeout(() => { timedOut = true; ctl.abort(); }, 45000);
        const watch = setInterval(() => { if (isCancelled()) ctl.abort(); }, 300);
        try {
          const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body), signal: ctl.signal });
          return { ok: res.ok, status: res.status, text: await res.text().catch(() => '') };
        } catch (e) {
          if (timedOut) throw new Error('AI からの返答が時間内に届きませんでした');
          if (isCancelled() || (e && e.name === 'AbortError')) throw Object.assign(new Error('中止しました'), { cancelled: true });
          throw new Error('Gemini への通信に失敗しました。インターネット接続を確かめてください');
        } finally { clearTimeout(tm); clearInterval(watch); }
      };
      return runJob(jobId, `AIチーム判定（${items.length}本）`, async (isCancelled) => {
        const results = [];
        let cancelled = false, fatalError = '';
        for (let i = 0; i < items.length; i++) {
          if (isCancelled()) { cancelled = true; break; }
          const it = items[i];
          job(jobId, { ratio: i / Math.max(1, items.length), message: `AI判定中 ${i + 1}/${items.length}本` });
          try {
            const frames = await grabFrames(it);
            if (!frames.length) { results.push({ clipId: it.clipId, team: '', opponent: '', confidence: 'low', reason: '', thumbDataUrl: '', error: '映像から静止画を取り出せませんでした' }); continue; }
            const mid = frames[Math.floor(frames.length / 2)];
            const thumbDataUrl = mid ? `data:image/jpeg;base64,${mid.base64}` : '';
            const body = AI.buildInteractionBody({ model: useModel, frames, prompt });
            let r = await postOnce(body, isCancelled);
            if (!r.ok && r.status === 429 && !isCancelled()) {
              await new Promise((res) => setTimeout(res, 2000));
              if (!isCancelled()) r = await postOnce(body, isCancelled);
            }
            if (!r.ok) {
              const msg = scrub(AI.formatApiError(r.status, r.text));
              const fatal = r.status === 401 || r.status === 403;
              results.push({ clipId: it.clipId, team: '', opponent: '', confidence: 'low', reason: '', thumbDataUrl, error: msg, fatal });
              if (fatal) { fatalError = msg; break; }
              continue;
            }
            let json = null; try { json = JSON.parse(r.text); } catch (_) {}
            results.push({ clipId: it.clipId, ...AI.parseAiResponse(json), thumbDataUrl, error: '', usage: AI.parseUsage(json) });
          } catch (e) {
            if (e && e.cancelled) { cancelled = true; break; }
            results.push({ clipId: it.clipId, team: '', opponent: '', confidence: 'low', reason: '', thumbDataUrl: '', error: scrub((e && e.message) || '判定に失敗しました') });
          }
          job(jobId, { ratio: (i + 1) / Math.max(1, items.length), message: `AI判定中 ${i + 1}/${items.length}本` });
        }
        return { results, cancelled, fatalError, usage: AI.sumUsage(results.map((r) => r.usage)) };
      });
    },
    trimDelete, trimPending, trimForget: (gameId) => upDrop(trimKey(gameId)),
    canConvert: () => (window.KFR_CONV ? KFR_CONV.supported() : Promise.resolve(false)), joinGames: (o) => upLock(o.gameId, () => joinGames(o)), shareCut, shareLite,
    sharePublish, shareUnpublish, shareCheck, shareViews, teamRefresh: poll,

  };
})();

/* kfr-build:2.41.0-web-20270103-004446 */

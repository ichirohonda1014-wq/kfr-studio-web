'use strict';
/**
 * Web 版の記録の読み書き（Mac 版の lib/team.js に当たる部分）。決まりは データ仕様書 第7節・第9節。
 * 通信（Google ドライブ）と控えの置き場所（IndexedDB）は外から受け取るので、自動テスト（test/webrecords.test.js）でも動く。
 *
 * 記録を消さないための決まり
 *  - 変更は、送信やサインインを待たずに、すぐこの端末の控えに書く。送るのはその後
 *  - 控えと Google ドライブの自分の記録は、どちらかを選ばず、項目ごとに新しい方で合わせる
 *  - 同じブラウザの2つのタブは同じ記録ファイルを使う。変更を伝え合い、送る前に鍵（lock）の中で控えと合わせる
 *  - 他の人の記録は、読めたものの写しを残す。消えた・壊れた・読めないときは写しを出し続けて知らせる（health）
 */
const KFRRecords = (() => {
  const CLOCK_SKEW_MS = 2 * 60 * 1000; // これ以上未来の時刻の記録があれば「時計のずれ」として知らせる
  const M = typeof module !== 'undefined' ? require('../src/merge.js') : null; // 画面では KFRMerge（後から読まれるので、使うときに見る）
  const tooNew = (x) => (M || window.KFRMerge).tooNew(x);
  /** 新しい版の記録で、いま開いている版では読めない（データ仕様書 第8節） */
  const newerError = () => Object.assign(new Error('このチームの記録は、新しい版で作られています。この版では正しく読めないので、開いていません（記録は書き換えていません）。ページを開き直してください。'), { code: 'newer' });
  const RETRY_MS = 10000;              // 保存できないときのやり直し（Mac 版と同じ）
  const safe = (s) => String(s || '').toLowerCase().replace(/[^\w@.+-]/g, '_');
  const validRec = (d) => !!d && typeof d === 'object' && !!d.rec && typeof d.rec === 'object' && !Array.isArray(d.rec);
  /** ファイル名（<メール>__<端末>.json）と中のメールアドレスが合うか（lib/team.js と同じ） */
  const nameMatches = (f, d) => { const m = /^(.+)__[^_]+\.json$/.exec(f); return !!m && m[1] === safe(d && d.email); };
  /** from の項目のうち、新しいものを into に入れる。何か入れたら true */
  function mergeRec(into, from) {
    let n = false;
    for (const [k, r] of Object.entries(from || {})) {
      if (!r || typeof r !== 'object') continue;
      const my = into[k] || (into[k] = {});
      for (const [f, e] of Object.entries(r)) if (Array.isArray(e) && (!Array.isArray(my[f]) || e[1] > my[f][1])) { my[f] = e; n = true; }
    }
    return n;
  }
  /** 中身がおかしい（読み直しても同じ）か、通信の都合で今は読めないだけか */
  const isNetwork = (e) => !!e && (e.auth || e.network || e.status === 401 || e.status === 408 || e.status === 429 || e.status >= 500);

  /**
   * この端末の控えの置き場所（IndexedDB の kfr-backup）。
   * ブラウザ（とくに iPhone の Safari）は、エラーも返さず黙ったままになることがある。待ち続けると画面が開かず、送ることもできないので、
   * openMs・runMs で見切ってエラーにする（読むものは「ない」扱い = Google ドライブから読む）。黙っている間は、次からは待たずにエラーにする。
   * 後から返事が来たら onLate で知らせ、控えに残っていた変更を合わせて送る（R.regained）
   */
  function createBox({ idb, openMs = 5000, runMs = 15000, onLate = () => {} } = {}) {
    let dbp = null, silent = 0;
    const silentError = () => new Error('この端末の控えの置き場所が返事をしません');
    const within = (p, ms) => new Promise((res, rej) => {
      let late = false;
      const t = setTimeout(() => { late = true; silent++; console.warn('backup', 'no answer'); rej(silentError()); }, ms);
      const end = (f) => (v) => { clearTimeout(t); if (!late) f(v); else if (!--silent) onLate(); };
      p.then(end(res), end(rej));
    });
    const open = () => dbp || (dbp = new Promise((res, rej) => {
      const r = (idb || indexedDB).open('kfr-backup', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('files');
      r.onsuccess = () => { r.result.onclose = () => { dbp = null; }; res(r.result); }; // ブラウザに閉じられたら、次に開き直す
      r.onerror = () => { dbp = null; rej(r.error); };
    }));
    const run = async (mode, fn) => {
      if (silent) throw silentError();
      const db = await within(open(), openMs);
      return within(new Promise((res, rej) => {
        const t = db.transaction('files', mode); const q = fn(t.objectStore('files'));
        t.oncomplete = () => res(q ? q.result : undefined); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('控えを書けませんでした'));
      }), runMs);
    };
    const all = (prefix) => IDBKeyRange.bound(prefix, prefix + '\uffff');
    return {
      get: (k) => run('readonly', (st) => st.get(k)).catch(() => null),
      put: (k, v) => run('readwrite', (st) => st.put(JSON.parse(JSON.stringify(v)), k)).catch((e) => console.warn('backup', e)),
      putBlob: (k, v) => run('readwrite', (st) => st.put(v, k)).catch(() => {}),
      count: (prefix) => run('readonly', (st) => st.count(all(prefix))).catch(() => 0),
      del: (k) => run('readwrite', (st) => st.delete(k)).catch(() => {}),
      /** 読んで書き換える（1つの取引の中で行うので、別のタブの書き込みと混ざらない）。書けなければエラー */
      update: (k, fn) => run('readwrite', (st) => { const q = st.get(k); q.onsuccess = () => st.put(JSON.parse(JSON.stringify(fn(q.result))), k); }),
      range: (prefix) => run('readonly', (st) => st.getAll(all(prefix))).catch(() => []),
      drop: (prefix) => run('readwrite', (st) => st.delete(all(prefix))).catch(() => {}),
    };
  }

  /**
   * d: {
   *   drive: { list(), readText(f), create(name, data) → 番号, createRaw(name, text), update(id, data), shortcutTarget(f) }  … メンバーのフォルダ
   *   bk: { get(k), put(k, v), update(k, fn), del(k), range(prefix) }   … この端末の控え
   *   ready() … 今 Google ドライブに送れるか, needAuth() … サインインのお願いを出す
   *   lock(name, fn), post(msg) … 同じブラウザのほかのタブとのやり取り
   *   emit(ch, data), stamp(f), now()
   * }
   */
  function createRecords(d) {
    const now = d.now || Date.now;
    const R = {
      me: null, folderId: '', mineName: '', mineId: '', mine: null, seen: {}, health: null,
      dirty: false, sending: null, saveTimer: 0, keeping: null, keepAgain: false, keepError: '',
      unread: new Set(), mineSeen: false, gone: 0, owed: 0, closed: false,
      standin: false, offline: false, // standin: この端末の控えだけで開いている（まだ Google ドライブにつないでいない） / offline: つながらない
    };
    /** Google ドライブに書いてはいけない間（控えだけで開いた・オフライン）。つなぎ直して、先に受け取ってから送る（データ仕様書 9.4） */
    const blocked = () => R.standin || R.offline || (R.health && R.health.locked);
    const mineKey = () => `${R.folderId}|mine|${R.mineName}`;
    const copyKey = (n) => `cache|${R.folderId}|${n}`;
    const emptyHealth = () => ({ saveError: '', savedAt: 0, mineNote: null, missing: {}, broken: {}, clock: {}, newer: {}, locked: false, cloud: true, cutOff: false, offline: false, held: false, online: false });
    const health = () => JSON.parse(JSON.stringify(R.health || emptyHealth()));
    let lastHealth = '';
    function healthChanged() {
      if (!R.health) return;
      const s = JSON.stringify(R.health);
      if (s === lastHealth) return;
      lastHealth = s;
      d.emit('team:health', health());
    }

    // ---------------------------------------------------------------- 自分の記録: 控え
    /** 今の自分の記録を控えに書く。ほかのタブが書いた新しい項目があれば、それも取り込む */
    async function keepOnce() {
      let took = false;
      await d.bk.update(mineKey(), (old) => {
        if (tooNew(old)) { R.health.locked = R.health.cutOff = true; healthChanged(); return old; } // 新しい版のタブが書いた控え: 古い形で上書きしない
        if (validRec(old)) took = mergeRec(R.mine.rec, old.rec);
        R.mine.updatedAt = Math.max(now(), (R.mine.updatedAt || 0) + 1, ((old && old.updatedAt) || 0) + 1);
        return R.mine;
      });
      if (took) d.emit('team:changed', { file: R.mineName, data: R.mine, self: true });
    }
    /** すぐ控えに書く。書いている間に増えた分は、続けてもう一度書く */
    function keep() {
      if (R.keeping) { R.keepAgain = true; return R.keeping; }
      R.keeping = (async () => {
        do {
          R.keepAgain = false;
          try { await keepOnce(); R.keepError = ''; } catch (e) { R.keepError = (e && e.message) || '控えを書けません'; console.warn('backup', e); }
        } while (R.keepAgain);
        R.keeping = null;
        if (R.health && !!R.health.unkept !== !!R.keepError) { R.health.unkept = !!R.keepError; healthChanged(); }
        return !R.keepError;
      })();
      return R.keeping;
    }

    // ---------------------------------------------------------------- 自分の記録: 書く・送る
    function write(patches, t = now()) {
      if (!R.mine) throw new Error('チームのフォルダが開かれていません');
      const rec = {};
      for (const p of patches) {
        if (!p || !/^[\w-]+\/[\w@.+:-]+$/.test(p.k || '')) continue;
        for (const [field, value] of Object.entries(p.f || {})) {
          if (value === undefined) continue;
          const v = JSON.parse(JSON.stringify(value)); // 画面が後で中身を直しても、記録は変わらないように
          (rec[p.k] || (rec[p.k] = {}))[field] = [v, p.t || t];
          (R.mine.rec[p.k] || (R.mine.rec[p.k] = {}))[field] = [v, p.t || t];
        }
      }
      if (d.post) d.post({ n: R.mineName, rec });
      touched();
    }
    /** 変わった: 控えはすぐ、送るのは少しためてから */
    function touched(wait = 1200) {
      R.dirty = true;
      keep();
      clearTimeout(R.saveTimer);
      R.saveTimer = setTimeout(flush, wait);
      d.emit('saving', { pending: true });
    }
    /** 黙っていた控えの置き場所が、後から返事をした: 控えに残っていた変更を合わせて送る */
    function regained() { if (R.mine && !R.closed) touched(); }
    function setName(name) { if (R.mine) { R.mine.name = name; R.me = { ...R.me, name }; if (d.post) d.post({ n: R.mineName, name }); touched(); } }
    function setMeta(key, value) {
      if (!R.mine || key !== 'sync' || JSON.stringify(R.mine.sync) === JSON.stringify(value)) return;
      R.mine.sync = value; touched();
    }

    async function findMine() {
      const f = pick(await d.drive.list())[R.mineName];
      return f && !isShortcut(f) ? f.id : '';
    }
    async function send() {
      R.dirty = false;
      try {
        if (!d.ready()) { d.needAuth(); throw Object.assign(new Error('サインインの確認が必要です'), { auth: true }); }
        await d.lock(`kfr-rec-${R.folderId}-${R.mineName}`, async () => {
          await keep(); // ほかのタブが控えに書いた分も合わせてから送る
          if (R.health.locked) throw newerError();
          R.dirty = false;
          const snap = JSON.stringify(R.mine);
          if (R.mineId) {
            try { await d.drive.update(R.mineId, snap); return; } catch (e) { if (e.status !== 404) throw e; R.mineId = ''; } // 消されていた: 作り直す
          }
          R.mineId = await findMine(); // 別のタブが先に作っていれば、それに書く（同じ名前を2つ作らない）
          if (R.mineId) await d.drive.update(R.mineId, snap); else R.mineId = await d.drive.create(R.mineName, snap);
          R.mineSeen = false; R.gone = 0;
        });
        R.health.saveError = ''; R.health.savedAt = now();
        clearTimeout(R.owed);
        if (d.post) d.post({ n: R.mineName, sent: true });
        d.emit('saving', { pending: R.dirty, savedAt: now() });
        healthChanged();
        return true;
      } catch (e) {
        R.dirty = true;
        // サインインが切れただけなら「続ける」の帯が出ているので、保存できない帯は重ねない
        R.health.saveError = e.auth || e.code === 'newer' ? '' : (e.message || '通信できません');
        d.emit('saving', { pending: true, error: e.message, auth: !!e.auth });
        healthChanged();
        if (e.network && d.netDown) d.netDown(); // オフラインかどうかを確かめてもらう
        clearTimeout(R.saveTimer);
        if (!R.closed) R.saveTimer = setTimeout(flush, RETRY_MS);
        return false;
      }
    }
    /** 自分の記録を送る。全部送れたら true（送っている途中なら、終わるのを待つ） */
    async function flush() {
      clearTimeout(R.saveTimer);
      if (!R.mine) return true;
      if (R.sending) { const ok = await R.sending; if (!ok) return false; }
      if (!R.dirty) return true;
      if (blocked()) { d.emit('saving', { pending: true, local: true }); return false; } // 控えにはもう書いてある。つながったら送る
      if (!R.sending) R.sending = send().finally(() => { R.sending = null; });
      const ok = await R.sending;
      if (ok && R.dirty && !R.closed) { clearTimeout(R.saveTimer); R.saveTimer = setTimeout(flush, 1200); return false; }
      return ok;
    }
    /** ほかのタブからの知らせ */
    function onPost(m) {
      if (!m || !R.mine || m.n !== R.mineName) return;
      if (m.sent) { clearTimeout(R.owed); return; }
      if (m.name) { R.mine.name = m.name; R.me = { ...R.me, name: m.name }; }
      if (m.rec && mergeRec(R.mine.rec, m.rec)) d.emit('team:changed', { file: R.mineName, data: R.mine, self: true });
      // 送るのは変えた方のタブ。送り終わる前に閉じられたときのために、しばらく知らせがなければこちらが送る
      clearTimeout(R.owed);
      R.owed = setTimeout(() => touched(0), 30000);
    }

    // ---------------------------------------------------------------- 他の人の記録
    const SHORTCUT = 'application/vnd.google-apps.shortcut';
    const isShortcut = (f) => f.mimeType === SHORTCUT;
    // 同じ名前の記録ファイルは、本体をショートカット（近道）より優先して選ぶ（近道は中身を読めない）
    const better = (f, cur) => !cur || (isShortcut(f) !== isShortcut(cur) ? isShortcut(cur) : String(f.modifiedTime) > String(cur.modifiedTime));
    const pick = (list) => { const m = {}; for (const f of list) if (f.name.endsWith('.json') && !f.name.startsWith('.') && better(f, m[f.name])) m[f.name] = f; return m; };
    const who = (x) => ({ email: (x && x.email) || '', name: (x && x.name) || '', since: now() });
    function noteClock(n, x) {
      const skew = (x.updatedAt || 0) - now();
      if (skew > CLOCK_SKEW_MS) R.health.clock[n] = { email: x.email || '', name: x.name || '', ms: skew }; else delete R.health.clock[n];
    }
    /** 読んだ。写しは、名前の合う（信頼できる）ファイルだけ残す。good の印のある写しだけを「消えた人」として出す */
    function noteGood(n, x, st, save = true) {
      if (save) { if (nameMatches(n, x)) d.bk.put(copyKey(n), { name: n, stamp: st, data: x, good: 1 }); else d.bk.del(copyKey(n)); }
      R.seen[n] = st; R.unread.delete(n);
      delete R.health.broken[n]; delete R.health.missing[n]; delete R.health.newer[n];
      noteClock(n, x);
    }
    /**
     * 他の人の記録を1つ読む。中身が変わっていなければ写しを使う。
     * 返すもの: { data, fresh } … 読めなければ data は写し（なければ null）
     */
    async function readOther(f, copy) {
      const st = d.stamp(f), n = f.name;
      if (copy && copy.stamp === st && validRec(copy.data)) { noteGood(n, copy.data, st, !copy.good); return { data: copy.data, fresh: true }; }
      let x = null;
      try {
        const text = await d.drive.readText(f);
        try { x = JSON.parse(text); } catch (_) {}
        if (!validRec(x)) x = null;
      } catch (e) {
        if (isNetwork(e)) { R.unread.add(n); return { data: (copy && copy.data) || null, fresh: false }; } // 通信の都合。次の回に読み直す
      }
      if (x && tooNew(x)) { // 新しい版で書いた記録: 読まずに、前に読めた写しを出し続ける
        R.unread.delete(n); R.seen[n] = st;
        delete R.health.broken[n]; delete R.health.missing[n];
        R.health.newer[n] = { ...who(x), hasCopy: !!copy };
        return { data: (copy && copy.data) || null, fresh: false };
      }
      if (x) { noteGood(n, x, st); return { data: x, fresh: true }; }
      R.unread.delete(n);
      R.seen[n] = st;
      R.health.broken[n] = { ...who(copy && copy.data), ...(R.health.broken[n] ? { since: R.health.broken[n].since } : {}), hasCopy: !!copy, tried: now() };
      return { data: (copy && copy.data) || null, fresh: false };
    }
    /** 写しもなく、まだ読めていない人がいる間は「全員そろっていない」（最初のコードの登録などをしない） */
    const checkCutOff = (hasCopy) => { R.health.cutOff = blocked() || [...R.unread].some((n) => !hasCopy(n)); };
    let copies = {};

    // ---------------------------------------------------------------- 開く
    async function loadMine(f) {
      let mine = null, note = null;
      const bk = await d.bk.get(mineKey());
      if (tooNew(bk)) throw newerError();
      const via = !!f && isShortcut(f);
      if (via) f = await d.drive.shortcutTarget(f);
      R.mineId = f && !via ? f.id : ''; // 近道の先には書かない（チームのフォルダに本体を新しく作る）
      if (f) {
        let text;
        try { text = await d.drive.readText(f); } catch (e) {
          throw Object.assign(new Error(`自分の記録ファイルを読めませんでした（${e.message}）。通信を確かめて、開き直してください。記録は書き換えていません。`), { network: isNetwork(e), auth: e.auth });
        }
        try { mine = JSON.parse(text); if (!validRec(mine)) throw new Error('形が違います'); } catch (_) {
          mine = null;
          const moved = `${R.mineName}.broken-${stampNow()}`;
          try { await d.drive.createRaw(moved, text); } catch (e) {
            throw new Error(`自分の記録ファイルが壊れていて、退避もできませんでした（${e.message}）。記録は書き換えていません。`);
          }
          note = { kind: 'broken', moved };
        }
        if (tooNew(mine)) throw newerError();
      }
      if (validRec(bk)) {
        if (!mine) { mine = bk; note = note ? { ...note, restored: true } : { kind: 'missing', restored: true }; }
        else {
          if (mergeRec(mine.rec, bk.rec)) note = { kind: 'newer-local', restored: true }; // 前回 Google ドライブに送れなかった分
          mine.updatedAt = Math.max(mine.updatedAt || 0, bk.updatedAt || 0);
        }
      } else if (note) note.restored = false;
      return { mine: mine || { v: 1, email: R.me.email, name: R.me.guessed ? '' : R.me.name, rec: {} }, note };
    }
    const stampNow = () => { const x = new Date(now()), z = (n) => String(n).padStart(2, '0'); return `${x.getFullYear()}${z(x.getMonth() + 1)}${z(x.getDate())}-${z(x.getHours())}${z(x.getMinutes())}`; };

    async function loadCopies() {
      copies = {};
      for (const x of (await d.bk.range(`cache|${R.folderId}|`)) || []) if (x && x.name && x.data && !tooNew(x.data) && nameMatches(x.name, x.data)) copies[x.name] = x;
    }
    /**
     * この端末の控えだけで開く（すぐ開く・オフライン）。前に開いたことがなければ null。
     * 空の記録で始めると、つながったとき前の記録を消してしまうため、自分の控えがなければ開かない
     */
    async function openKept({ me, folderId, machine, offline }) {
      Object.assign(R, { me, folderId, mineName: `${safe(me.email)}__${machine}.json`, mineId: '', mine: null, seen: {}, health: emptyHealth(), dirty: false, unread: new Set(), mineSeen: false, gone: 0, closed: false, standin: true, offline: !!offline });
      const bk = await d.bk.get(mineKey());
      if (!validRec(bk) || !nameMatches(R.mineName, bk) || tooNew(bk)) return null;
      await loadCopies();
      R.mine = bk; R.dirty = true;
      R.me = me = { email: me.email, name: bk.name || me.name || me.email.split('@')[0] };
      R.health.cutOff = true; R.health.offline = !!offline;
      lastHealth = JSON.stringify(R.health);
      const files = { [R.mineName]: R.mine };
      for (const [n, c] of Object.entries(copies)) if (n !== R.mineName) files[n] = c.data;
      return { files, mine: R.mineName, me, health: health() };
    }
    /** 控えだけで開いた後、つながったとき: 先に全員の記録を受け取り、自分のファイルを確かめてから、自分の記録を送る */
    async function rejoin({ list }) {
      const byName = pick(list), q = Object.keys(byName).filter((n) => n !== R.mineName && !isShortcut(byName[n]));
      await Promise.all(Array.from({ length: 8 }, async () => {
        for (let n = q.shift(); n; n = q.shift()) {
          const same = copies[n] && copies[n].stamp === d.stamp(byName[n]);
          const r = await readOther(byName[n], copies[n]);
          if (r.fresh && !same) d.emit('team:changed', { file: n, data: r.data });
        }
      }));
      const { mine, note } = await loadMine(byName[R.mineName]);
      if (mergeRec(R.mine.rec, mine.rec)) d.emit('team:changed', { file: R.mineName, data: R.mine, self: true });
      R.mine.updatedAt = Math.max(R.mine.updatedAt || 0, mine.updatedAt || 0);
      if (note && note.kind !== 'newer-local') R.health.mineNote = note;
      for (const [n, c] of Object.entries(copies)) if (!byName[n] && n !== R.mineName) { if (c.good) R.health.missing[n] = who(c.data); else d.emit('team:changed', { file: n, data: null }); }
      R.standin = false; R.offline = false; R.health.offline = false; R.dirty = true;
      checkCutOff((n) => !!copies[n]);
      healthChanged();
      return flush();
    }
    /** オフラインになった・戻った。戻すのは、他の人の記録を受け取ってから（host.js） */
    function setOffline(v) {
      if (R.health && R.health.held) v = true; // 保留の間は、ボタンを押すまで戻さない
      if (!R.health || (R.offline === !!v && R.health.offline === !!v)) return;
      R.offline = !!v; R.health.offline = !!v;
      if (v) { R.health.saveError = ''; if (R.dirty) d.emit('saving', { pending: true, local: true }); }
      checkCutOff(() => true);
      healthChanged();
    }

    /** 保留（9.4）: held = ボタンを押すまでオフラインのまま使う / online = いまつながるようになっている（ボタンを出す）。やめても、受け取り終わるまではオフラインのまま */
    function setHold(held, online = false) {
      if (!R.health) return;
      R.health.held = !!held; R.health.online = !!(held && online);
      if (held) setOffline(true);
      healthChanged();
    }

    /** opt: { me, folderId, machine, list（先に聞いた一覧）, progress(読めた数, 全部) } */
    async function open({ me, folderId, machine, list, progress = () => {} }) {
      Object.assign(R, { me, folderId, mineName: `${safe(me.email)}__${machine}.json`, mineId: '', mine: null, seen: {}, health: emptyHealth(), dirty: false, unread: new Set(), mineSeen: false, gone: 0, closed: false, standin: false, offline: false });
      const byName = pick(list);
      await loadCopies();
      const names = Object.keys(byName).filter((n) => n !== R.mineName && !isShortcut(byName[n])); // 他の人の近道は読めないので読まない
      const files = {};
      let done = 0;
      const othersP = (async () => {
        const q = [...names];
        const one = async () => {
          for (let n = q.shift(); n; n = q.shift()) {
            const r = await readOther(byName[n], copies[n]);
            if (r.data) files[n] = r.data;
            progress(++done, names.length);
          }
        };
        await Promise.all(Array.from({ length: 8 }, one));
      })();
      othersP.catch(() => {});
      const { mine, note } = await loadMine(byName[R.mineName]);
      await othersP;
      // 名前を決めていない（初めての端末）: 同じ人が前に使っていた名前（Mac 版の knownName と同じ）
      if (!me.name || me.guessed) {
        const known = Object.entries(files).filter(([n, x]) => nameMatches(n, x) && safe(x.email) === safe(me.email) && x.name).sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0))[0];
        me = { email: me.email, name: mine.name || (known && known[1].name) || me.name || me.email.split('@')[0] };
        R.me = me;
      }
      R.mine = mine;
      R.mine.email = me.email; R.mine.name = me.name;
      R.health.mineNote = note;
      R.dirty = true;
      await keep();
      // 前に読めたのに、今はチームのフォルダにない人の記録: 写しを出し続けて知らせる
      for (const [n, c] of Object.entries(copies)) {
        if (byName[n] || n === R.mineName || !c.good) continue;
        files[n] = c.data;
        R.health.missing[n] = who(c.data);
      }
      checkCutOff((n) => !!files[n]);
      files[R.mineName] = R.mine;
      if (!(await flush()) && !R.mineId) throw new Error(`自分の記録ファイルを作れませんでした（${R.health.saveError || 'サインインを確かめてください'}）。もう一度開いてください。`);
      lastHealth = JSON.stringify(R.health);
      return { files, mine: R.mineName, me, health: health() };
    }

    // ---------------------------------------------------------------- 他の人の変更を受け取る
    async function poll() {
      if (!R.mine || R.standin) return;
      const list = await d.drive.list();
      const byName = pick(list);
      for (const [n, f] of Object.entries(byName)) {
        if (n === R.mineName || isShortcut(f)) continue;
        const b = R.health.broken[n];
        if (R.seen[n] === d.stamp(f) && !(b && now() - (b.tried || b.since) > 60000)) continue;
        const copy = await d.bk.get(copyKey(n));
        const r = await readOther(f, b ? copy && { ...copy, stamp: '' } : copy);
        if (r.fresh) d.emit('team:changed', { file: n, data: r.data });
      }
      for (const n of Object.keys(R.seen)) {
        if (byName[n]) continue;
        delete R.seen[n]; delete R.health.broken[n]; delete R.health.newer[n]; R.unread.delete(n);
        const c = await d.bk.get(copyKey(n)); // 消えた: 表示からは消さず（写しのまま）、画面に知らせる
        if (c && c.data) R.health.missing[n] = who(c.data); else d.emit('team:changed', { file: n, data: null });
      }
      // 自分の記録ファイルが消された・ゴミ箱に入った: 2回続けて見えなければ作り直す（作った直後は一覧に遅れて出るため、一度見えてから数える）
      if (R.mineId && list.some((f) => f.id === R.mineId)) { R.mineSeen = true; R.gone = 0; }
      else if (R.mineId && R.mineSeen && ++R.gone >= 2) { R.mineId = ''; R.mineSeen = false; R.gone = 0; touched(0); }
      const kept = new Set(R.unread.size ? (await d.bk.range(`cache|${R.folderId}|`) || []).map((x) => x && x.name) : []);
      checkCutOff((n) => kept.has(n));
      healthChanged();
    }

    /** 消えた人の記録を、この端末の写しからチームのフォルダに戻す */
    async function restoreMember(n) {
      if (!R.health || !R.health.missing[n] || n === R.mineName || !/^[\w@.+-]+\.json$/.test(n)) throw new Error('戻せる記録ではありません');
      const c = await d.bk.get(copyKey(n));
      if (!c || !validRec(c.data)) throw new Error('この端末に写しがありません');
      if (pick(await d.drive.list())[n]) throw new Error('すでにチームのフォルダにあります');
      await d.drive.create(n, JSON.stringify(c.data));
      delete R.health.missing[n];
      healthChanged();
      return true;
    }
    /** 消えた人の記録を、表示から外す（この端末の写しも消す） */
    async function forgetMember(n) {
      if (!R.health || !R.health.missing[n]) throw new Error('外せる記録ではありません');
      await d.bk.del(copyKey(n));
      delete R.health.missing[n];
      d.emit('team:changed', { file: n, data: null });
      healthChanged();
      return true;
    }
    function dismissNote() { if (R.health) { R.health.mineNote = null; healthChanged(); } return true; }
    async function close() {
      const ok = await flush();
      R.closed = true; clearTimeout(R.saveTimer); clearTimeout(R.owed);
      return ok;
    }

    return { open, openKept, rejoin, setOffline, setHold, write, setName, setMeta, flush, keep, regained, poll, onPost, restoreMember, forgetMember, dismissNote, health, close,
      /** 今ある変更を必ず送る（帯の「もう一度保存」） */
      get standin() { return R.standin; }, get offline() { return R.offline; },
      sendNow: () => { R.dirty = true; return flush(); },
      get dirty() { return R.dirty || !!R.sending; }, get unread() { return [...R.unread]; }, get mineId() { return R.mineId; }, get mineName() { return R.mineName; } };
  }
  return { createRecords, createBox, newerError, mergeRec, validRec, nameMatches, safe };
})();
if (typeof module !== 'undefined') module.exports = KFRRecords; else window.KFRRecords = KFRRecords;

/* kfr-build:2.38.2-web-20270101-142044 */

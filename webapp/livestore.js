'use strict';
/**
 * ウェブ版のライブコーディングの保存（Mac 版の lib/live.js と同じ約束。データ仕様書 12.1）。
 *  - この端末のブラウザの中（IndexedDB の kfr-live）に、操作のたびに書く。1つ前の版も残す。サインアウトしても消さない
 *  - 2つのタブで同じ記録を開くと、後から書いた方が前の分を消してしまう。読んだときの番号（rev）から
 *    進んでいたら書かずに知らせる
 *  - ゴミ箱へ移したものは30日残し、一覧から戻せる
 */
(function (root) {
  const KEEP_MS = 30 * 24 * 3600 * 1000;
  const ok = (s) => !!s && s.format === 'kfr-live' && Array.isArray(s.records);

  /** box: { all(), update(id, fn) }。fn は今の中身を受けて次の中身を返す（投げたら何も書かない。undefined なら消す） */
  function createLiveStore(box, { version, now = () => Date.now() }) {
    const base = new WeakMap(); // 読んだ・書いた記録 → そのときの rev
    const failed = new Set(); let busy = 0;

    async function save(session) {
      const id = session.sessionId; busy++;
      try {
        const rev = session.rev;
        await box.update(id, (old) => {
          const cur = old && ok(old.cur) ? old.cur : null;
          if (cur && cur.v > version) throw new Error('新しい版で作った記録なので、この版では書き換えません。ページを開き直してください');
          if (old && (old.gone || (cur && cur.rev !== base.get(session)))) {
            // conflict の印: 何度やり直しても書けないので、画面側はやり直さない
            throw Object.assign(new Error('別のタブ（ウィンドウ）で、この記録が変わっています。このページを開き直してください'), { conflict: true });
          }
          return { id, cur: JSON.parse(JSON.stringify(session)), bak: cur };
        });
        base.set(session, rev); failed.delete(id);
        return true;
      } catch (e) { failed.add(id); throw e; } finally { busy--; }
    }
    function read(x) {
      const good = ok(x.cur) ? x.cur : ok(x.bak) ? x.bak : null;
      if (!good) return null;
      base.set(good, ok(x.cur) ? x.cur.rev : undefined);
      return { session: good, note: good === x.cur ? '' : '記録が壊れていたので、1つ前の版に戻しました。直前の操作を確かめてください。', readOnly: good.v > version };
    }
    async function list() {
      const sessions = [], broken = [], trashed = [];
      for (const x of await box.all()) {
        if (x.gone && now() - x.gone > KEEP_MS) { await box.update(x.id, (y) => (y && y.gone === x.gone ? undefined : y)); continue; }
        const r = read(x);
        if (x.gone) { if (r) trashed.push(r.session); } else if (r) sessions.push(r); else broken.push(x.id);
      }
      sessions.sort((a, b) => b.session.createdAt - a.session.createdAt);
      return { sessions, broken, trashed };
    }
    const setGone = (id, gone) => box.update(id, (x) => { if (!x) throw new Error('記録が見つかりません'); return { ...x, gone }; });
    return {
      save, list,
      trash: async (id) => { await setGone(id, now()); failed.delete(id); return true; },
      restore: async (id) => { await setGone(id, 0); return true; },
      unsaved: () => busy > 0 || failed.size > 0,
    };
  }

  /** ブラウザの置き場所。1つの update は1つの取引で行う（別のタブの書き込みと混ざらない） */
  function idbBox() {
    let dbp = null;
    const open = () => dbp || (dbp = new Promise((res, rej) => {
      const r = indexedDB.open('kfr-live', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('sessions', { keyPath: 'id' });
      r.onsuccess = () => { r.result.onclose = () => { dbp = null; }; res(r.result); };
      r.onerror = () => { dbp = null; rej(r.error); };
    }));
    const run = async (mode, fn) => {
      const db = await open();
      return new Promise((res, rej) => {
        const t = db.transaction('sessions', mode, { durability: 'strict' }); let err = null, out;
        t.oncomplete = () => res(out); t.onabort = () => rej(err || t.error || new Error('この端末に書けませんでした'));
        fn(t.objectStore('sessions'), (v) => { out = v; }, (e) => { err = e; t.abort(); });
      });
    };
    return {
      all: () => run('readonly', (st, done) => { const q = st.getAll(); q.onsuccess = () => done(q.result); }),
      update: (id, fn) => run('readwrite', (st, done, fail) => {
        const q = st.get(id);
        q.onsuccess = () => { try { const v = fn(q.result); if (v === undefined) st.delete(id); else st.put(v); } catch (e) { fail(e); } };
      }),
    };
  }

  const KFRLiveStore = { createLiveStore, idbBox };
  if (typeof module === 'object' && module.exports) module.exports = KFRLiveStore;
  else root.KFRLiveStore = KFRLiveStore;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.33.0-web-20261230-210344 */

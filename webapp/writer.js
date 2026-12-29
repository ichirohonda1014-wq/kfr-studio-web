'use strict';
/*
 * ウェブ版: 端末の中の置き場所（OPFS）に、大きな映像を書く係。変換（convert.js）と「この端末に保存」（host.js）で使う。
 *  - 裏の係（Worker）の createSyncAccessHandle で、ファイルへ直接書く。createWritable で書くと、iPad の Safari は
 *    同じ大きさの見えない一時ファイルを作り、書き終わっても・Safari を開き直しても残す（2026-12-27 に iPadOS 27.2 のシミュレーターで確かめた）
 *  - 直接書けないブラウザでは、前からの createWritable で書く
 *  - 直接書くと、途中で閉じたときに書きかけが残る。書いている間は印（Web Locks）を付け、印のない書きかけを sweep で消す
 * このファイルは、画面と裏の係の両方で読む（下の importScripts の分かれ目）。
 */
(() => {
  const FULL = 'この端末の空きが足りません。不要なものを消してから、もう一度やり直してください';
  const dirOf = async (dir, opt) => (await navigator.storage.getDirectory()).getDirectoryHandle(dir, opt);

  if (typeof importScripts === 'function') { // ---- 裏の係: { dir, name } で開く → { at, data } を書く → { end } で閉じる
    let h = null;
    self.onmessage = async ({ data: m }) => {
      try {
        if (m.dir) h = await (await (await dirOf(m.dir)).getFileHandle(m.name)).createSyncAccessHandle();
        else if (m.data) { if (h.write(m.data, { at: m.at }) !== m.data.byteLength) throw new DOMException(FULL, 'QuotaExceededError'); }
        else if (h) { const x = h; h = null; try { await x.flush(); } finally { await x.close(); } } // 古い Safari では flush・close が待つ形
        self.postMessage({});
      } catch (e) { self.postMessage({ name: e.name || 'Error', message: e.name === 'QuotaExceededError' ? FULL : e.message }); }
    };
    return;
  }

  // ---------------------------------------------------------------- 画面の側
  const SRC = document.currentScript.src; // 版の印（?v=）もそのまま使う
  const LOCK = 'kfr-write-', DAY = 864e5;

  /** 直接書く口。使えなければ失敗する */
  async function direct(dir, name) {
    const k = new Worker(SRC);
    let dead = null, no = null, tail = Promise.resolve();
    const die = (e) => { dead = dead || e; k.terminate(); if (no) no(dead); };
    k.onerror = (e) => { if (e.preventDefault) e.preventDefault(); die(new Error('映像を書き込む係が止まりました。もう一度やり直してください')); };
    /** 1つずつ、終わるのを待ってから次を渡す */
    const send = (m) => {
      const p = tail.then(() => new Promise((res, rej) => {
        if (dead) return rej(dead);
        no = rej;
        k.onmessage = ({ data: e }) => { no = null; if (e.name) rej(Object.assign(new Error(e.message), { name: e.name })); else res(); };
        k.postMessage(m);
      }));
      tail = p.catch(() => {});
      return p;
    };
    const to = setTimeout(() => die(new Error('timeout')), 10000);
    try { await send({ dir, name }); } catch (e) { k.terminate(); throw e; } finally { clearTimeout(to); }
    const end = async () => { try { await send({ end: 1 }); } finally { die(new Error('もう閉じています')); } };
    return { write: (data, at) => send({ data, at }), close: end, abort: end };
  }
  /** 前からの書き方 */
  async function writable(fh) {
    const w = await fh.createWritable();
    return { write: (data, position) => w.write({ type: 'write', data, position }), close: () => w.close(), abort: () => w.abort() };
  }
  /** 書いている印。ページが閉じるとブラウザが外す。返す関数で外す */
  const mark = (dir, name) => (navigator.locks ? new Promise((res) => {
    navigator.locks.request(`${LOCK}${dir}/${name}`, () => new Promise((off) => res(off))).catch(() => res(() => {}));
  }) : Promise.resolve(() => {}));

  /**
   * 端末の中の dir/name（新しく作る。名前は nameOf で）に書く口を開く。どの書き方もできなければ null
   *  write(中身, 位置)・close()・file()・release()（使い終わった印）・drop()（やめて消す。何度呼んでもよい）
   */
  async function open(dir, name) {
    const release = await mark(dir, name); // 先に印を付けてからファイルを作る（作ってすぐ、別のタブの sweep に消されないように）
    let d = null, w = null, ended = null;
    const drop = async () => {
      if (w && !ended) ended = w.abort();
      await Promise.resolve(ended).catch(() => {});
      for (let i = 0; d && i < 10; i++) { try { await d.removeEntry(name); break; } catch (e) { if (e.name === 'NotFoundError') break; await new Promise((r) => setTimeout(r, 200)); } } // 書き込みが片づくまで少し待つ
      release();
    };
    try {
      d = await dirOf(dir, { create: true });
      const fh = await d.getFileHandle(name, { create: true });
      w = await direct(dir, name).catch(() => writable(fh));
      return { write: w.write, close: () => ended || (ended = w.close()), file: () => fh.getFile(), release, drop };
    } catch (_) { await drop(); return null; }
  }
  /** 印を付けて書くファイルの名前（-w が付いていれば、印がない＝もう使っていない、と分かる） */
  const nameOf = (head) => `${head}-w.mp4`;

  /** 前に途中で閉じたときの書きかけを消す。keep(名前) が true のもの・別のタブで書いているものは残す */
  async function sweep(dir, keep) {
    try {
      const d = await dirOf(dir), names = [];
      for await (const n of d.keys()) names.push(n);
      if (!names.length) return;
      // 順番が大事: 名前 → 印 → 残すもの。この順なら、書いている途中・書き終えたばかりのものを間違えて消さない
      const used = navigator.locks ? new Set((await navigator.locks.query()).held.map((l) => l.name)) : null;
      for (const n of names) {
        if (keep(n)) continue;
        const t = /^(\d{13})-|-(\d{13})(?:-w)?\.mp4$/.exec(n);
        const old = Date.now() - (t ? +(t[1] || t[2]) : 0) > DAY; // 印のない前の版のタブで使っているかもしれないので、1日より古いものだけ
        if (used && /-w\.mp4$/.test(n) ? !used.has(`${LOCK}${dir}/${n}`) : old) await d.removeEntry(n).catch(() => {});
      }
    } catch (_) {} // 置き場所がまだない・使えないブラウザ
  }

  window.KFR_WRITE = { open, sweep, nameOf };
})();

/* kfr-build:2.26.1-web-20261229-095559 */

'use strict';
/**
 * ウェブ版で新しいチームのフォルダを作る（段階2。Mac 版の lib/team.js create と同じ形）。
 * 画面にも通信にも関係しない部分だけ。Google ドライブの操作は host.js が渡す（test/teammake.test.js）。
 *
 * 二重に作らないための決まり
 *  - 作る前に、同じ場所の同じ名前のフォルダを調べる。もうチームなら作らず、開くか別の名前かを選んでもらう
 *  - 「データ/チーム.json」は最後に作る。だから、途中で止まったものがチームとして見つかることはない
 *  - 途中で止まったもの（中が空か、このアプリの作るフォルダだけ）は、新しく作らずに続きから作る
 */
const KFRTeamMake = (() => {
  const DEFAULT_NAME = 'KEIO FILM ROOM Studio'; // Mac 版と同じ
  const DATA = 'データ', PEOPLE = 'メンバー', TEAM = 'チーム.json';
  const SUBS = [DATA, '試合映像', 'クリップ素材', 'サムネイル', 'FILM ROOM'];
  const FOLDER = 'application/vnd.google-apps.folder';
  const isDir = (f) => f.mimeType === FOLDER;
  const cleanName = (s) => String(s || '').trim().replace(/[/\\:]/g, '_') || DEFAULT_NAME;
  /** まだ使っていない名前（「〇〇 2」「〇〇 3」…） */
  function freeName(name, names) { let n = 2; while (names.includes(`${name} ${n}`)) n++; return `${name} ${n}`; }

  /**
   * io: { children(id), createFolder(parentId, name), createJson(parentId, name, data), readJson(id), making(値?)（途中の印を読む・書く・null で消す）, wait(ms), version }
   * 返す値: { folderId } か、同じ名前があって作らなかったとき { exists: true, folderId（チームでなければ ''）, name, free }
   */
  async function make(io, { parentId, name, me, now = Date.now() }) {
    name = cleanName(name);
    const mark = io.making() || {};
    const top = await io.children(parentId);
    const same = top.filter((f) => isDir(f) && f.name === name);
    const taken = (folderId) => ({ exists: true, folderId, name, free: freeName(name, top.map((f) => f.name)) });
    let half = '', other = false;
    for (const f of same) {
      const kids = await io.children(f.id), data = kids.find((k) => isDir(k) && k.name === DATA);
      const team = data && (await io.children(data.id)).find((k) => k.name === TEAM);
      if (team) {
        // 前の続きで、チーム.json まで届いていた（返事だけが届かなかった）: できている
        if (mark.folderId === f.id && ((await io.readJson(team.id)) || {}).owner === me.email) { io.making(null); return { folderId: f.id }; }
        return taken(f.id);
      }
      if (kids.every((k) => isDir(k) && SUBS.includes(k.name))) half = half || f.id; else other = true;
    }
    if (!half && other) return taken('');
    const folderId = half || await io.createFolder(parentId, name);
    io.making({ parentId, name, folderId, email: me.email });
    const ensure = async (parent, list, n) => { const hit = list.find((f) => isDir(f) && f.name === n); return hit ? hit.id : io.createFolder(parent, n); };
    const kids = await io.children(folderId);
    let dataId = '';
    for (const n of SUBS) { const id = await ensure(folderId, kids, n); if (n === DATA) dataId = id; }
    await ensure(dataId, await io.children(dataId), PEOPLE);
    await io.createJson(dataId, TEAM, { app: 'kfr-studio', v: io.version, owner: me.email, ownerName: me.name, createdAt: now });
    // 作った直後は、一覧にまだ出ないことがある。そろってから開く
    for (let i = 0; i < 8; i++) {
      const d = await io.children(dataId);
      if (d.some((f) => f.name === TEAM) && d.some((f) => f.name === PEOPLE) && (await io.children(folderId)).some((f) => f.id === dataId)) break;
      await io.wait(700);
    }
    io.making(null);
    return { folderId };
  }
  return { make, freeName, cleanName, DEFAULT_NAME };
})();
if (typeof module !== 'undefined') module.exports = KFRTeamMake;

/* kfr-build:2.26.2-web-20261229-101842 */

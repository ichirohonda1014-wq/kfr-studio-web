'use strict';
/*
 * チームのデータの合成（全員の「変更記録ファイル」→ 画面に出すデータ）。
 * 画面（src/core.js）と自動テスト（test/）で同じものを使う。画面の状態や DOM には触らない。
 *
 * 記録の形: files[ファイル名] = { email, name, updatedAt, rec: { "<コレクション>/<id>": { 項目: [値, 時刻ms] } } }
 *           削除は _del: [true, 時刻ms]
 * 決まり（詳しくは docs/データ仕様書.md）
 *   - 項目ごとに時刻の新しい値を採用。同じ時刻ならメールアドレスの大きい方
 *   - コード・ラベル・FILM ROOM（COACH_ONLY）はコーチ・管理者の記録だけ
 *   - メンバーの権限（members）は管理者の記録だけ
 *   - 公開範囲（visibility）は、そのクリップ・プレイリストを作った人の設定だけ
 *     （例外: コーチ・管理者がプレーブックに入れたプレイリストの中のクリップは、clips の opened で「みんな」になる。後から作った人が決めた公開範囲が勝つ）
 *   - 「自分だけ」のクリップ・プレイリストは作った人にだけ出す
 *   - 試合・クリップ・プレイリストの削除（と、削除の取り消し）は、作った人かコーチ・管理者の操作だけ有効。
 *     クリップは、その試合を追加した人も消せる（試合ごと消すときにクリップも消すため）
 *   - チームに共有した絞り込み（filters）の名前・条件は、作った人が書いたものだけ有効。削除は作った人かコーチ・管理者。
 *     COACH_ONLY にはしない（コーチから選手に変わった人の「作った人」が無効になり、誰が作ったか分からなくなるため）
 *   - 試合映像の「トリミング」（games の cuts）は管理者の記録だけ
 *   - クリップの「止める印」（clips の marks）はコーチ・管理者の記録だけ
 *   - プレーブック（playbooks / pbBlocks）とプレーボード（plays）はコーチ・管理者の記録だけ
 *   - 選手ページ・まとめ・選手サイト（sharePages / shares / playerSite / siteItems）はコーチ・管理者の記録だけ。選手への共有の設定（shareConfig）は管理者の記録だけ
 *   - 「作った人」（createdBy）は、その人自身が書いたものだけ有効（他の人が書き換えても無視）。一番早いものを使う
 *   - 権限を下げる・管理者を引き継ぐときは、無効になる記録を先に管理者の記録へ写す（carry。書いた人の「今の」権限で決めるため）
 *   - ファイル名（<メール>__<PC>.json）と中のメールアドレスが食い違うファイルは、まるごと無視する
 *   - 無視した変更は rejected に入れて返す（管理者の「変更の記録」に出す）
 *   - 分析タブのタイムラインの印は各自のもの（作った人のタイムラインにだけ出す。timelineClips。合成の結果は変えない）
 */
(function (root) {
  const TEAM_COLLS = ['games', 'clips', 'playlists', 'teams', 'codeLists', 'codes', 'labelSets', 'labelGroups', 'labels', 'members',
    'fr_teams', 'fr_series', 'fr_groups', 'fr_categories', 'fr_clips', 'fr_config', 'sharePages', 'shares', 'shareConfig', 'panels',
    'playerSite', 'siteItems', 'playbooks', 'pbBlocks', 'plays', 'filters'];
  const COACH_ONLY = new Set(['codeLists', 'codes', 'labelSets', 'labelGroups', 'labels', 'fr_teams', 'fr_series', 'fr_groups', 'fr_categories', 'fr_clips', 'fr_config',
    'sharePages', 'shares', 'panels', 'playerSite', 'siteItems', 'playbooks', 'pbBlocks', 'plays']);
  /** 管理者だけが書けるコレクション（members は権限の計算で別に扱う） */
  const ADMIN_COLLS = new Set(['shareConfig']);
  const coachRole = (r) => r === 'coach' || r === 'admin';
  const lc = (s) => String(s || '').toLowerCase();
  /** 削除できる人が決まっているコレクション */
  const GUARDED_DEL = new Set(['games', 'clips', 'playlists', 'filters']);
  /** 作った人が書いたものだけを使う項目 */
  const CREATOR_FIELDS = { filters: new Set(['name', 'cond']) };
  /** 管理者だけが決められる項目 */
  const ADMIN_FIELDS = { games: new Set(['cuts']) };
  /** コーチ・管理者だけが決められる項目（クリップの「止める印」と、プレーブックに入れて公開した印） */
  const COACH_FIELDS = { clips: new Set(['marks', 'opened']) };
  /**
   * 記録の形の版（チーム.json と記録ファイルの v）。項目を足すだけなら上げない。上げるときの手順はデータ仕様書 第8節。
   * これより新しい版の記録は、この版のアプリでは正しく読めないので、開かず・書き換えない
   */
  const DATA_VERSION = 1;
  const tooNew = (d) => Number(d && d.v) > DATA_VERSION;
  /** ファイル名に使うメールアドレスの形（lib/team.js・webapp/host.js の safe と同じ） */
  const safeName = (s) => lc(s).replace(/[^\w@.+-]/g, '_');
  const MAX_REJECTED = 500;

  /** ファイル名と中のメールアドレスが合うファイルだけにする */
  function trustedFiles(files, rejected) {
    const out = {};
    for (const [name, d] of Object.entries(files || {})) {
      if (!d || !d.rec) continue;
      const m = /^(.+)__[^_]+\.json$/.exec(name);
      if (!m || m[1] !== safeName(d.email)) {
        if (rejected) rejected.push({ file: name, email: lc(d.email), key: '', field: '', reason: 'name', t: d.updatedAt || 0 });
        continue;
      }
      out[name] = d;
    }
    return out;
  }

  /**
   * 試合の映像が、メンバーのだれに届いているか。users はアプリを開いたことのある人（mergeTeam の users）で、全員を返す。
   * 各自のアプリがまだ状態を書いていない人は s: ''（未確認）。同じ人の端末がいくつもあれば、一番新しいものを使う
   */
  function syncOf(files, users, gameId) {
    const best = {};
    for (const d of Object.values(trustedFiles(files))) {
      const s = d.sync && d.sync[gameId], e = lc(d.email);
      if (s && (!best[e] || (s.t || 0) > (best[e].t || 0))) best[e] = s;
    }
    return Object.entries(users || {}).map(([email, name]) => ({ email, name: name || email.split('@')[0], s: '', ...best[email] }));
  }

  /**
   * 今の「一番の管理者」（最初はフォルダを作った人。引き継ぐと変わる）。
   * 引き継いだ直後、新しい管理者の記録（権限の写し）がまだこの端末に届いていなければ、届くまでは前の人のままにする
   * （全員の権限が一時的に消えて見えないように）
   */
  function ownerOf(team, files) {
    const owner = lc(team && team.owner), prev = lc(team && team.prevOwner);
    if (!prev || prev === owner) return owner;
    const here = Object.values(trustedFiles(files)).some((d) => lc(d.email) === owner && d.rec[`members/${prev}`]);
    return here ? owner : prev;
  }
  /** 引き継いだ後の チーム.json。founder は控えの置き場所の名前に使う（引き継いでも変えない） */
  const nextTeam = (team, to, at) => ({ ...team, owner: lc(to.email), ownerName: to.name || '', founder: team.founder || team.owner, prevOwner: lc(team.owner), handedAt: at });

  /** 管理者（フォルダを作った人と、その人が管理者にした人）が決めた権限 */
  function computeRoles(team, files) {
    files = trustedFiles(files);
    const owner = ownerOf(team, files);
    const pick = (allowed) => {
      const best = {};
      for (const d of Object.values(files || {})) {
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

  /** 有効な記録だけを項目ごとに選ぶ（公開範囲と「作った人」の扱いは mergeTeam）。acc["<coll>/<id>"][項目] = [値, 時刻, 書いた人] */
  function resolve(team, files) {
    const rejected = [];
    const reject = (file, a, key, field, reason, t) => { if (rejected.length < MAX_REJECTED) rejected.push({ file, email: a, key, field, reason, t }); };
    files = trustedFiles(files, rejected);
    const { roles, admins, owner } = computeRoles(team, files);
    const roleOf = (a) => roles[a] || 'player';
    const acc = {};
    const lastTs = (f) => Math.max(0, ...Object.values(f).filter(Array.isArray).map((e) => e[1] || 0));
    for (const [file, d] of Object.entries(files)) {
      const a = lc(d.email);
      const coach = coachRole(roleOf(a));
      for (const [k, f] of Object.entries(d.rec)) {
        const coll = k.slice(0, k.indexOf('/'));
        if (!TEAM_COLLS.includes(coll)) continue;
        if (COACH_ONLY.has(coll) && !coach) { reject(file, a, k, '', 'coach', lastTs(f)); continue; }
        if (coll === 'members' && !admins.has(a)) { reject(file, a, k, '', 'members', lastTs(f)); continue; }
        if (ADMIN_COLLS.has(coll) && !admins.has(a)) { reject(file, a, k, '', 'admin', lastTs(f)); continue; }
        const r = acc[k] || (acc[k] = {});
        for (const [fld, e] of Object.entries(f)) {
          if (!Array.isArray(e) || fld.startsWith('__')) continue; // __ で始まる名前は、合成の途中の置き場所（__own など）。記録にあっても読まない
          if (ADMIN_FIELDS[coll] && ADMIN_FIELDS[coll].has(fld) && !admins.has(a)) { reject(file, a, k, fld, 'admin', e[1]); continue; }
          if (COACH_FIELDS[coll] && COACH_FIELDS[coll].has(fld) && !coach) { reject(file, a, k, fld, 'coach', e[1]); continue; }
          if (fld === 'createdBy') { // 「作った人」は本人が書いたものだけ。一番早いもの
            if (lc(e[0]) !== a) { reject(file, a, k, fld, 'creator', e[1]); continue; }
            if (!r.createdBy || e[1] < r.createdBy[1]) r.createdBy = [e[0], e[1], a];
            continue;
          }
          if (fld === '_del' && GUARDED_DEL.has(coll)) { // 削除は人ごとにためて、あとで消してよい人の分だけ見る
            const ds = r.__dels || (r.__dels = {});
            if (!ds[a] || e[1] > ds[a][1]) ds[a] = e;
            continue;
          }
          if (fld === 'visibility') { // 公開範囲は作った人の設定だけ有効
            const vis = r.__vis || (r.__vis = {});
            if (!vis[a] || e[1] > vis[a][1]) vis[a] = e;
            continue;
          }
          if (CREATOR_FIELDS[coll] && CREATOR_FIELDS[coll].has(fld)) { // 作った人が決まってから、その人の分だけ見る
            const own = r.__own || (r.__own = {}), my = own[a] || (own[a] = {});
            if (!my[fld] || e[1] > my[fld][1]) my[fld] = [e[0], e[1], a];
            continue;
          }
          const cur = r[fld];
          if (!cur || e[1] > cur[1] || (e[1] === cur[1] && (a > cur[2] || (a === cur[2] && file > cur[3])))) r[fld] = [e[0], e[1], a, file];
        }
      }
    }
    /** この人がこの項目を削除してよいか（作った人・コーチ・管理者。クリップはその試合を追加した人も） */
    const canDelete = (coll, r, by) => {
      if (coachRole(roleOf(by))) return true;
      if (r.createdBy && lc(r.createdBy[0]) === by) return true;
      if (coll === 'clips' && r.gameId) {
        const g = acc[`games/${r.gameId[0]}`];
        if (g && g.createdBy && lc(g.createdBy[0]) === by) return true;
      }
      return false;
    };
    for (const [k, r] of Object.entries(acc)) {
      const coll = k.slice(0, k.indexOf('/'));
      if (r.__dels) { // 消してよい人の削除（取り消し）のうち、一番新しいものを使う
        let best = null;
        for (const [by, e] of Object.entries(r.__dels)) {
          if (!canDelete(coll, r, by)) { reject('', by, k, '_del', 'delete', e[1]); continue; }
          if (!best || e[1] > best[1] || (e[1] === best[1] && by > best[2])) best = [e[0], e[1], by];
        }
        if (best) r._del = best;
      }
      if (r.__own && r.createdBy) {
        Object.assign(r, r.__own[r.createdBy[2]]);
        for (const [by, o] of Object.entries(r.__own)) if (by !== r.createdBy[2]) for (const [f, e] of Object.entries(o)) reject('', by, k, f, 'own', e[1]);
      }
    }
    return { acc, roles, admins, owner, rejected, files };
  }

  /**
   * 全員の記録を合成する。me = 画面を見ている人のメールアドレス（「自分だけ」の判定に使う）
   * withPrivate: 他の人の「自分だけ」も含める（トリミングした部分を映像から消すとき、そこにクリップがないかを確かめるためだけ。画面には出さない）
   */
  function mergeTeam(team, all, me, { withPrivate = false } = {}) {
    const { acc, roles, owner, rejected, files } = resolve(team, all);
    const db = Object.fromEntries(TEAM_COLLS.map((c) => [c, []]));
    for (const [k, r] of Object.entries(acc)) {
      const i = k.indexOf('/');
      const coll = k.slice(0, i);
      if (r._del && r._del[0]) continue;
      const o = { id: k.slice(i + 1) };
      for (const [fld, e] of Object.entries(r)) if (fld !== '_del' && fld !== '__vis' && fld !== '__dels' && fld !== '__own' && fld !== 'opened') o[fld] = e[0];
      if (coll === 'clips' || coll === 'playlists') {
        const creator = o.createdBy || '';
        const vis = creator && r.__vis && r.__vis[creator];
        o.visibility = vis ? vis[0] : 'all';
        if (coll === 'clips' && o.visibility === 'private' && r.opened && r.opened[0] === true && r.opened[1] > vis[1]) o.visibility = 'all';
        if (o.visibility === 'private' && creator !== me && !withPrivate) continue; // 「自分だけ」は作った人の画面にだけ出す
      }
      db[coll].push(o);
    }
    const users = {};
    for (const d of Object.values(files)) {
      if (!d || !d.email) continue;
      const e = lc(d.email);
      if (!users[e] || (d.updatedAt || 0) > users[e].t) users[e] = { name: d.name || '', t: d.updatedAt || 0 };
    }
    return { db, roles, owner, rejected, users: Object.fromEntries(Object.entries(users).map(([e, x]) => [e, x.name])) };
  }

  /**
   * 最近削除した試合（新しい順）。記録は消した後も残っているので、削除の印を取り消せば戻せる。
   * 映像ファイルは Google ドライブのゴミ箱にあり、30日で消えるので、days より前のものは出さない。
   * clips は試合と一緒に消えたクリップ（同じ人が同じときに消したもの。先に1本ずつ消したものは入れない）
   */
  const TOGETHER_MS = 5000;
  function deletedGames(team, all, me, { now = Date.now(), days = 30 } = {}) {
    const { acc, roles } = resolve(team, all);
    const out = new Map();
    const val = (r, f) => (r[f] ? r[f][0] : undefined);
    for (const [k, r] of Object.entries(acc)) {
      if (!k.startsWith('games/') || !r._del || !r._del[0] || val(r, 'kind') === 'single' || now - r._del[1] > days * 86400000) continue;
      if (!coachRole(roles[lc(me)] || 'player') && lc(val(r, 'createdBy')) !== lc(me)) continue; // 戻せる人（削除と同じ決まり）にだけ
      out.set(k.slice(6), { id: k.slice(6), title: val(r, 'title') || '', date: val(r, 'date') || '', video: val(r, 'video') || {}, thumbRel: val(r, 'thumbRel') || '', gone: val(r, 'gone') || {}, by: r._del[2], t: r._del[1], clips: [] });
    }
    for (const [k, r] of Object.entries(acc)) {
      const g = k.startsWith('clips/') && r._del && r._del[0] && out.get(val(r, 'gameId'));
      if (g && r._del[2] === g.by && Math.abs(r._del[1] - g.t) < TOGETHER_MS) g.clips.push(k.slice(6));
    }
    return [...out.values()].sort((a, b) => b.t - a.t);
  }
  /** 消えて外れたクリップ（ids）を、前の並び（prev）の元の位置に近い所へ戻した並び */
  function reinsert(cur, prev, ids) {
    const out = [...cur], back = new Set(ids);
    prev.forEach((id, i) => {
      if (!back.has(id) || out.includes(id)) return;
      let at = 0;
      for (let j = i - 1; j >= 0; j--) { const p = out.indexOf(prev[j]); if (p >= 0) { at = p + 1; break; } }
      out.splice(at, 0, id);
    });
    return out;
  }

  /**
   * 権限や一番の管理者を変える前に: 変えると無効になる記録（その人が書いたコード・ラベル・トリミング・削除など）を、
   * 変える人（管理者）の記録へ写す分を求める。時刻は元のまま写すので、ほかの人の新しい変更は消えない。
   *   mine … 変える人の記録ファイルの名前と email / extra … 一緒に書く変更 [{ k, f, t }] / after … 変えた後の チーム.json（引き継ぎのとき）
   * 返すもの: patches（extra の後に書く写し）、lost（写しても守れない記録。1つでもあれば変えない）、roles（変えた後の権限）
   */
  function carry(team, all, { mine, email, extra = [], after = team }) {
    const before = resolve(team, all).acc;
    const old = (all || {})[mine] || { email, rec: {} };
    const my = { ...old, rec: { ...old.rec } };
    const files = { ...all, [mine]: my };
    const own = new Set(); // extra で変える項目は、写しで元に戻さない
    const add = (p) => { my.rec[p.k] = { ...my.rec[p.k], ...Object.fromEntries(Object.entries(p.f).map(([f, v]) => [f, [v, p.t]])) }; };
    for (const p of extra) { add(p); for (const f of Object.keys(p.f)) own.add(`${p.k} ${f}`); }
    const patches = [];
    let now = resolve(after, files), lost = [];
    for (let i = 0; i < 3; i++) {
      lost = [];
      for (const [k, r] of Object.entries(before)) {
        for (const [f, e] of Object.entries(r)) {
          if (f === 'createdBy' || f.startsWith('__') || own.has(`${k} ${f}`)) continue; // 作った人・公開範囲は権限で変わらない
          const a = (now.acc[k] || {})[f];
          if (!a || a[1] < e[1]) lost.push({ k, f: { [f]: e[0] }, t: e[1] });
          else if (JSON.stringify(a[0]) !== JSON.stringify(e[0])) lost.push({ k, f: { [f]: e[0] }, t: a[1] + 1 }); // 前は無効だった新しい値が効いてしまう
        }
      }
      if (!lost.length || i === 2) break;
      for (const p of lost) { add(p); patches.push(p); }
      now = resolve(after, files);
    }
    return { patches, lost, roles: now.roles, owner: now.owner };
  }

  /*
   * 分析タブのタイムライン（ver2）: タイムラインの印は各自のもの。
   * 記録の形は変えず、合成した clips のうち「作った人」（createdBy）がその人のものだけを、その人のタイムラインに出す。
   * クリップタブ・プレイリストでは今までどおり全員で共有する（公開範囲の決まりはそのまま）。
   * 前の版で作ったクリップも、作った人のタイムラインに入る。作った人の欄がない古いクリップは UNKNOWN_OWNER（'?'）にまとめる。
   */
  const UNKNOWN_OWNER = '?';
  /** このクリップが誰のタイムラインの印か（メールアドレス。作った人が分からなければ '?'） */
  const timelineOwner = (c) => lc(c && c.createdBy) || UNKNOWN_OWNER;
  /** その人のタイムラインに出すクリップ（開始の早い順） */
  const timelineClips = (clips, gameId, who) => (clips || []).filter((c) => c.gameId === gameId && timelineOwner(c) === lc(who)).sort((a, b) => a.start - b.start);
  /** この試合で、タイムラインを持っている人と本数（自分の分も含む）。{ メール: 本数 } */
  const timelineOwners = (clips, gameId) => {
    const out = {};
    for (const c of clips || []) if (c.gameId === gameId) { const w = timelineOwner(c); out[w] = (out[w] || 0) + 1; }
    return out;
  };
  /** 他の人のタイムラインの印を自分のタイムラインに複製するときの中身（新しい ID・作った人は自分になる。止める印は coach のときだけ） */
  const COPY_FIELDS = ['gameId', 'start', 'end', 'codeId', 'teamId', 'team', 'side', 'period', 'labels', 'title', 'note', 'mode'];
  function copyForTimeline(c, { id, visibility, now, coach } = {}) {
    const o = { id };
    for (const f of COPY_FIELDS) if (c[f] !== undefined) o[f] = Array.isArray(c[f]) ? c[f].slice() : c[f];
    if (coach && Array.isArray(c.marks) && c.marks.length) o.marks = JSON.parse(JSON.stringify(c.marks));
    o.copiedFrom = c.id;
    o.visibility = visibility === 'all' ? 'all' : 'private';
    o.createdAt = now; o.updatedAt = now;
    return o;
  }

  const KFRMerge = { TEAM_COLLS, COACH_ONLY, ADMIN_COLLS, ADMIN_FIELDS, COACH_FIELDS, coachRole, lc, safeName, computeRoles, mergeTeam, deletedGames, reinsert, carry, nextTeam, syncOf, DATA_VERSION, tooNew,
    UNKNOWN_OWNER, timelineOwner, timelineClips, timelineOwners, copyForTimeline };
  if (typeof module === 'object' && module.exports) module.exports = KFRMerge;
  else root.KFRMerge = KFRMerge;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.38.2-web-20270101-142044 */

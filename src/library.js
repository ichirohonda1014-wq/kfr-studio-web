'use strict';
/**
 * 試合映像タブ: 取り込み・一覧・情報編集
 * 取り込んだ試合映像はチームのフォルダ（Google ドライブ）に置き（大きさの上限なし。再生できない形式だけ mp4 に変換）、
 * メンバー全員が同じ試合を再生し、クリップを作れるようにする。複数の映像を1つの試合につなげて追加することもできる。
 */

S.views.library = (() => {
  const el = $('#tab-library');
  const live = {};      // gameId → { phase, ratio }（このPCで変換・コピー中の進み具合）
  const pendingThumb = {};

  /** 実際に読み込んでみて、このアプリで再生できるか判定 */
  /** このPCでそのまま再生できるか。30秒で分からなければ、映像の形式（H.264 なら再生できる）で決める */
  function checkPlayable(file, vcodec = '') {
    return new Promise((resolve) => {
      const v = document.createElement('video');
      v.muted = true; v.preload = 'auto';
      let settled = false;
      const fin = (ok) => { if (settled) return; settled = true; v.removeAttribute('src'); v.load(); resolve(ok); };
      v.addEventListener('loadeddata', () => fin(v.videoWidth > 0));
      v.addEventListener('error', () => fin(false));
      setTimeout(() => fin(/^(h264|avc)/i.test(vcodec || '')), 30000); // クラウドからの取得待ちなどで遅いとき。H.264 以外は変換する側に倒す
      v.src = fileUrl(file);
    });
  }

  async function importFiles(files) {
    files = files.filter(Boolean);
    if (!files.length || offlineStop('試合映像の追加は')) return;
    let r;
    try { r = await api.probeGames(files); } catch (e) { return toast(e.message, 'err'); }
    for (const e of r.errors) toast(`${e.file}: ${e.error}`, 'err', 6000);
    // 2本以上を一緒に選んだときは、1つの試合につなげるか聞く
    const canJoin = !window.KFR_WEB || (r.added.length > 1 && await api.canConvert());
    if (r.added.length > 1 && !canJoin) toast('このブラウザではつなげられないので、別々の試合として追加します', '', 6000);
    if (r.added.length > 1 && canJoin) {
      const dups = r.added.filter((it) => (it.duplicateOf && game(it.duplicateOf)) || sameGame(it));
      if (dups.length && !(await confirmBox('すでにチームにある映像が含まれています', `${dups.map((it) => it.title).join('、')} は、すでに追加されている映像と同じようです。このまま進めると、同じ映像が二重に入ります。`, 'このまま進める', ''))) return;
      const ch = await joinDialog(r.added);
      if (!ch) return;
      if (ch.join) { await addJoined(ch.items, ch.title); render(); return; }
    }
    // 重い録画（4K・60コマなど）は、軽くしてから入れるか聞く（src/lighten.js）
    if (!(await askLighten(r.added.filter((it) => !(it.duplicateOf && game(it.duplicateOf)) && !sameGame(it))))) return;
    let n = 0;
    for (const it of r.added) {
      if (it.duplicateOf && game(it.duplicateOf)) { toast(`${it.title} はすでに追加されています`); continue; }
      // 同じ映像がすでにチームにある（他の人が追加した）なら、このPCの元ファイルとして結び付けるだけ
      const same = sameGame(it);
      if (same) {
        const r2 = await modal('同じ試合の映像のようです', `<p>「${esc(it.title)}」は、チームにある「<b>${esc(same.title)}</b>」（${esc(same.date || '')}）と大きさ・長さが同じです。</p>
          <p class="muted small">同じ試合なら、${HERE}ではこのファイルで再生するように結び付けます（チームの記録は増えません${window.KFR_WEB ? '。この画面を開いている間だけです' : ''}）。別の試合なら、新しく追加します。</p>`,
        [['cancel', '追加しない', 'sec'], ['new', '別の試合として追加', 'sec'], ['link', '同じ試合として結び付ける', '']]);
        if (r2.act === 'link') {
          setLocal(same.id, await api.linkGameFile(same.id, it.file));
          toast(`「${same.title}」を、${HERE}の元ファイルで再生するようにしました。`, '', 6000);
          continue;
        }
        if (r2.act !== 'new') continue;
      }
      await addGame(it);
      n++;
    }
    if (n) toast(`${n}本の試合映像を追加しました。${window.KFR_WEB ? 'アップロードが終わる' : 'チームのフォルダに置かれ、Google ドライブの同期が終わる'}とメンバー全員が見られます。`, '', 7000);
    if (r.added.some((g) => g.cloudOnly)) toast('OneDrive などでクラウド上のみのファイルがあります。コピーに時間がかかることがあります。', '', 8000);
    render();
  }

  /** 大きさ（バイト）が同じで長さの差が1秒未満の、チームにある試合 */
  function sameGame(it) { return realGames().find((g) => g.originalSize === it.info.size && Math.abs((g.duration || 0) - it.info.duration) < 1) || null; }

  async function addGame(it) {
    const id = rid();
    setLocal(id, await api.linkGameFile(id, it.file));
    const playable = await checkPlayable(it.file, it.info.vcodec);
    setLocal(id, { ...S.local.games[id], playable, ...(window.KFR_WEB ? { info: it.info } : {}) });
    if (it.thumb) pendingThumb[id] = it.thumb;
    put('games', {
      id, title: it.title, date: it.date, opponent: '', series: '', memo: '',
      duration: it.info.duration, width: it.info.width, height: it.info.height, fps: it.info.fps,
      vcodec: it.info.vcodec, hasAudio: it.info.hasAudio, originalSize: it.info.size,
      uploadedBy: S.me, uploaderName: S.myName, thumbRel: '',
      video: { state: 'copying', transcoded: !it.asIsPossible || !playable || !!it.info.lite, startedAt: Date.now(), ...upDev() },
    });
    if (it.thumb) {
      api.gameThumb({ gameId: id, thumb: it.thumb })
        .then((t) => { pendingThumb[id] = t.local; put('games', { id, thumbRel: t.rel }, { silent: true }); })
        .catch((e) => console.warn('thumb', e));
    }
    startCopy(id, it.file, it.info, playable);
  }

  // ---------------------------------------------------------------- 複数の映像を1つの試合につなげる
  const natural = (a, b) => a.localeCompare(b, 'ja', { numeric: true });
  /** そろっていれば変換せずにつなげられる（main 側と同じ判定） */
  function joinableInfos(infos) {
    const a = infos[0];
    return infos.every((i) => ['h264', 'hevc'].includes(i.vcodec) && i.vcodec === a.vcodec && i.width === a.width && i.height === a.height &&
      Math.abs((i.fps || 0) - (a.fps || 0)) < 0.02 && (i.acodec || '') === (a.acodec || '') && ['aac', 'mp3', ''].includes(i.acodec || '') && /mp4|mov|mpegts/.test(i.format || ''));
  }
  /** 前半・後半・1Q〜4Q・延長 などの言葉から、試合の中での順番を決める */
  function partRank(t) {
    t = String(t || '');
    if (/延長|OT|オーバータイム/i.test(t)) return 90;
    if (/前半|first\s*half|1st\s*half/i.test(t)) return 10;
    if (/後半|second\s*half|2nd\s*half/i.test(t)) return 30;
    const q = /(?:第\s*)?([1-4１-４])\s*(?:Q|ｑ|クォーター|ピリオド|P\b)/i.exec(t);
    if (q) return 10 + ('１２３４'.includes(q[1]) ? '１２３４'.indexOf(q[1]) + 1 : +q[1]) * 5;
    return 50;
  }
  function commonTitle(items) {
    const ts = items.map((it) => it.title);
    let p = ts[0] || '';
    for (const t of ts) while (p && !t.startsWith(p)) p = p.slice(0, -1);
    p = p.replace(/[\s_\-（(]+$/, '').trim();
    return p.length >= 2 ? p : ts[0];
  }
  /** 複数の映像を選んだとき: つなげるか・順番・試合名を決める */
  async function joinDialog(added) {
    let order = added.map((_, i) => i).sort((a, b) => partRank(added[a].title) - partRank(added[b].title) || natural(added[a].title, added[b].title));
    const rows = () => order.map((i, k) => {
      const it = added[i];
      return `<div class="jrow" data-k="${k}"><span class="jn">${k + 1}</span><div class="jt"><b>${esc(it.title)}</b><small>${fmtTime(it.info.duration)} ・ ${it.info.width}×${it.info.height} ・ ${esc(it.info.vcodec || '')} ・ ${fmtSize(it.info.size || 0)}</small></div>
        <button class="ib" data-mv="-1" ${k === 0 ? 'disabled' : ''}>↑</button><button class="ib" data-mv="1" ${k === order.length - 1 ? 'disabled' : ''}>↓</button></div>`;
    }).join('');
    const total = added.reduce((t, it) => t + (it.info.duration || 0), 0);
    const ok = joinableInfos(added.map((it) => it.info));
    const r = await modal(`${added.length}本の映像を選びました`, `
      <label class="ck"><input type="radio" name="how" value="join" checked> <b>1つの試合につなげる</b>（前半・後半やクォーターごとに分かれた映像など）</label>
      <label class="ck"><input type="radio" name="how" value="sep"> 別々の試合として追加する</label>
      <div class="jbox">
        <label class="fld"><span>試合の名前</span><input type="text" name="title" value="${esc(commonTitle(added))}"></label>
        <div class="fld"><span>つなげる順番（↑↓で並べ替え。ファイル名の順に並べています）</span><div class="jlist">${rows()}</div></div>
        <p class="muted small">合計 ${fmtTime(total)} ・ ${ok ? '形式がそろっているので、画質を落とさずにすぐつなげます。' : '形式・解像度が違うので、1本目にそろえて変換しながらつなげます（少し時間がかかります）。'}元のファイルはそのまま残ります。</p>
      </div>`,
    [['cancel', 'キャンセル', 'sec'], ['ok', '追加する', '']], {
      width: 620,
      onOpen: (ov) => {
        const list = ov.querySelector('.jlist');
        ov.addEventListener('click', (e) => {
          const b = e.target.closest('[data-mv]'); if (!b) return;
          e.stopPropagation();
          const k = +b.closest('[data-k]').dataset.k, j = k + +b.dataset.mv;
          if (j < 0 || j >= order.length) return;
          [order[k], order[j]] = [order[j], order[k]];
          list.innerHTML = rows();
        }, true);
        ov.addEventListener('change', (e) => { if (e.target.name === 'how') ov.querySelector('.jbox').classList.toggle('dim', e.target.value !== 'join'); });
      },
    });
    if (r.act !== 'ok') return null;
    if (r.vals.how === 'sep') return { join: false };
    return { join: true, items: order.map((i) => added[i]), title: String(r.vals.title || '').trim() || commonTitle(added) };
  }

  /** つなげた1本を1つの試合として追加 */
  async function addJoined(items, title) {
    const id = rid();
    const infos = items.map((it) => it.info);
    const total = infos.reduce((t, i) => t + (i.duration || 0), 0);
    if (items[0].thumb) pendingThumb[id] = items[0].thumb;
    put('games', {
      id, title, date: items[0].date, opponent: '', series: '', memo: '',
      duration: total, width: infos[0].width, height: infos[0].height, fps: infos[0].fps, vcodec: joinableInfos(infos) ? infos[0].vcodec : 'h264',
      hasAudio: infos.some((i) => i.hasAudio), originalSize: infos.reduce((t, i) => t + (i.size || 0), 0),
      parts: items.map((it) => ({ name: it.title, duration: it.info.duration })),
      uploadedBy: S.me, uploaderName: S.myName, thumbRel: '',
      video: { state: 'copying', transcoded: !joinableInfos(infos), startedAt: Date.now(), ...upDev() },
    });
    if (items[0].thumb) {
      api.gameThumb({ gameId: id, thumb: items[0].thumb })
        .then((t) => { pendingThumb[id] = t.local; put('games', { id, thumbRel: t.rel }, { silent: true }); })
        .catch((e) => console.warn('thumb', e));
    }
    live[id] = { phase: 'join', ratio: 0 };
    render();
    const jobId = startJob('映像をつなげる', { goto: 'library', gotoLabel: '試合映像を見る', hint: '元のファイルは消えていません。もう一度選んでやり直せます' });
    try {
      const r = await api.joinGames({ gameId: id, title, items: items.map((it) => ({ file: it.file, info: it.info })), jobId });
      put('games', { id, ...(r.transcoded ? { vcodec: 'h264' } : {}), duration: r.duration, video: { state: 'ready', rel: r.rel, size: r.size, height: r.height, transcoded: r.transcoded, readyAt: Date.now() } });
      S.present[r.rel] = true;
      toast(`${items.length}本をつなげて「${title}」を追加しました。${window.KFR_WEB ? '' : 'Google ドライブの同期が終わると'}全員が見られます。`, '', 7000);
    } catch (e) {
      if (game(id)) put('games', { id, video: { ...(game(id).video || {}), state: 'failed', error: e.cancelled ? '中断されました' : e.message.split('\n')[0] } });
      jobError(e, jobId);
    }
    delete live[id];
    if (S.tab === 'library') render();
  }

  /** チームのフォルダに置く（再生できない形式なら mp4 に変換してから） */
  async function startCopy(id, file, info, playable, folder) {
    const g = game(id);
    if (!g) return;
    live[id] = { phase: 'waiting', ratio: 0 };
    const jobId = startJob('チームのフォルダへ', { goto: 'library', gotoLabel: '試合映像を見る', hint: '試合映像の一覧から続きから送るか、やり直せます' });
    try {
      const r = await api.addGame({ gameId: id, title: g.title, file, info, playable, folder, jobId });
      put('games', { id, ...(r.duration && (g.parts || []).length ? { duration: r.duration } : {}), video: { state: 'ready', rel: r.rel, size: r.size, height: r.height, transcoded: r.transcoded, readyAt: Date.now() } });
      S.present[r.rel] = true;
      delete live[id];
      toast(`「${g.title}」をチームのフォルダに置きました。${window.KFR_WEB ? '' : 'Google ドライブの同期が終わると'}全員が見られます。`, '', 6000);
    } catch (e) {
      delete live[id];
      if (!game(id)) return;
      put('games', { id, video: { ...(game(id).video || {}), state: 'failed', error: e.cancelled ? '中断されました' : e.message.split('\n')[0] } });
      jobError(e, jobId);
    }
    if (S.tab === 'library') render();
  }

  const infoOf = (g) => ({ duration: g.duration, width: g.width, height: g.height, fps: g.fps, vcodec: g.vcodec, hasAudio: g.hasAudio, size: g.originalSize, format: (g.video || {}).transcoded ? '' : 'mp4', acodec: '' });

  /** ウェブ版: 送っている途中で閉じた試合を確かめる。もう届いていれば使えるようにし、この端末で止まったものだけを「失敗」にする */
  async function webStuck(g) {
    const v = g.video || {};
    if (v.state === 'ready') return KFR_WEB.forgetUpload(g.id); // 送り終えているのに残っていた「続きから」の印
    if (g.uploadedBy !== S.me || !['copying', 'failed'].includes(v.state) || live[g.id]) return;
    const hit = KFR_WEB.uploaded(g.id);
    if (hit) return void put('games', { id: g.id, video: { state: 'ready', rel: hit.rel, size: hit.size, height: g.height, transcoded: !!v.transcoded, readyAt: Date.now() } });
    // 別の端末（Mac 版など）で追加している最中のものには触らない
    if (v.state !== 'copying' || v.dev !== KFR_WEB.machine()) return;
    const left = 60e3 - (Date.now() - (v.startedAt || 0));
    if (left > 0) return void setTimeout(() => { const n = game(g.id); if (n) webStuck(n); }, left + 1000); // 閉じてすぐ開き直したときも、1分たったら確かめる
    if (await KFR_WEB.sending(g.id) || live[g.id]) return;
    const c = KFR_WEB.resumable(g.id), sent = c && c.ratio ? `（${Math.floor(c.ratio * 100)}%まで送れています）` : '';
    const how = c && c.made ? '「編集 ▾」の「続きから送る」で続けられます' : (g.parts || []).length ? '消して、もう一度追加してください' : '「編集 ▾」から同じファイルを選ぶと、続けられます';
    put('games', { id: g.id, video: { ...v, state: 'failed', error: `途中で止まりました${sent}。${how}` } });
    toast(`「${g.title}」の追加が途中で止まっています${sent}。${how}`, 'err', 10000);
  }
  /** 前回途中で止まった自分のコピーをやり直す */
  function resumeUploads() {
    if (S.health && S.health.cutOff) return; // つながったらやり直す
    for (const g of S.db.games) {
      const v = g.video || {};
      const L = S.local.games[g.id] || {};
      if (window.KFR_WEB) { webStuck(g); continue; }
      if (g.uploadedBy !== S.me || v.state !== 'copying' || live[g.id] || !L.fileOk) continue;
      toast(`「${g.title}」のチームのフォルダへのコピーをやり直します`);
      startCopy(g.id, L.file, infoOf(g), L.playable);
    }
  }

  api.on('gameadd', ({ gameId, phase, ratio }) => {
    if (!live[gameId]) return; // 終わった後に遅れて届いた知らせ。入れると「コピー中」に戻ったままになる
    live[gameId] = { phase, ratio };
    const bar = el.querySelector(`[data-gid="${gameId}"] .upbar i`);
    if (bar) bar.style.width = Math.round(ratio * 100) + '%';
    const lab = el.querySelector(`[data-gid="${gameId}"] .uplab`);
    if (lab) lab.textContent = statusText(game(gameId));
  });

  /**
   * トリミングした部分を消した映像への切り替え（作業は src/gamesettings.js purgeTrim）。始めた管理者のアプリが、確かめながら進める:
   *   1. 新しい映像（video.next）が Google ドライブに届くのを待つ → 2. 記録を新しい映像に切り替える（前の映像は video.prev）
   *   → 3. 公開中の選手ページを公開し直す → 4. 前の映像をゴミ箱へ。途中でアプリを閉じても、次に開いたとき続きから
   */
  let finishing = false;
  const reopened = new Set();
  /** ウェブ版: 画面を閉じて止まっていた削除を、開き直したときに続ける（作り終えていたものだけ。1つの試合につき1回） */
  async function reopenTrims() {
    for (const x of await api.trimPending()) {
      if (reopened.has(x.gameId)) continue;
      reopened.add(x.gameId);
      if (x.ready) resumeTrim(x.gameId).then((ok) => { if (!ok) stopped(x.gameId); }, (e) => console.warn('trim', e.message));
      else { await api.trimForget(x.gameId); stopped(x.gameId); }
    }
    function stopped(id) {
      const g = game(id);
      if (g) toast(`「${g.title}」のトリミングした部分の削除は、途中で止まりました。元の映像はそのままです。もう一度「編集 ▾」→「トリミング」から始めてください`, 'err', 12000);
    }
  }
  async function finishTrims() {
    if (finishing || !isAdmin() || !S.health || S.health.cutOff || S.offline) return;
    finishing = true;
    try {
      if (window.KFR_WEB) await reopenTrims();
      for (const { id } of [...S.db.games]) {
        let v = (game(id) || {}).video || {};
        let n = v.next;
        if (n && n.by === S.me && window.KFR_WEB) { // 切り替える前に、ほかの人が作ったばかりのクリップを受け取る
          await latestClips();
          v = (game(id) || {}).video || {}; n = v.next;
        }
        if (n && n.by === S.me) {
          const { next, ...rest } = v;
          const clash = allClipsOf(id).some((c) => KFRTrim.overlaps(KFRTrim.subtract(n.removed, gameRemoved(game(id))), { s: c.start, e: c.end }));
          if (n.from !== v.rel || clash) {
            put('games', { id, video: rest });
            await removeTeamFiles([n.rel]);
            toast(clash ? `「${game(id).title}」は、作業の間に消す部分へクリップが作られたので、映像からの削除をやめました` : '試合映像が変わったので、映像からの削除をやめました', 'err', 10000);
            continue;
          }
          const st = (await api.teamSyncState([n.rel]))[n.rel] || {};
          if (!st.exists || !st.uploaded || !game(id)) continue; // まだ届いていない。次の回に
          if (window.KFR_WEB && st.size !== n.size) { console.warn('trim size', n.rel, st.size, n.size); continue; } // 大きさが合わないものには切り替えない
          S.present[n.rel] = true; S.sync[n.rel] = st;
          v = { ...rest, rel: n.rel, size: n.size, removed: n.removed, prev: { rel: v.rel, by: S.me } };
          put('games', { id, video: v });
        }
        if (v.prev && v.prev.by === S.me) {
          if (!(await S.views.share.republishGame(id, v.prev.rel)) || !game(id)) continue;
          if (window.KFR_WEB && !(await api.teamFlush())) continue; // 切り替えた記録が届く前に、元の映像を動かさない（次の回に）
          const moved = await removeTeamFiles([v.prev.rel]);
          if (!game(id)) continue;
          const { prev, ...rest } = game(id).video;
          put('games', { id, video: rest }); // 移せなかったときも印は外す（知らせは removeTeamFiles が出す。何度も出さない）
          if (moved) toast(`「${game(id).title}」のトリミングした部分を映像から削除しました。今の大きさは ${fmtSize(rest.size)} です`, '', 8000);
        }
      }
    } catch (e) { console.warn('trim', e.message); } finally { finishing = false; }
  }

  /** チームのフォルダの映像の同期状態を確かめ、自分の状態をメンバーにも知らせる */
  async function refreshPresent() {
    finishTrims();
    const games = S.db.games.filter((g) => gameRel(g));
    const rels = games.map(gameRel);
    if (!rels.length) return;
    try {
      const r = await api.teamSyncState(rels);
      let diff = false;
      for (const [k, v] of Object.entries(r)) {
        if (S.present[k] !== v.exists || JSON.stringify(S.sync[k]) !== JSON.stringify(v)) diff = true;
        S.present[k] = v.exists; S.sync[k] = v;
      }
      // メンバーに知らせる状態（自分の記録ファイルの sync 欄）。オフラインの間は確かめられないので、前の状態のまま
      if (!S.offline) {
        const mine = {};
        const old = ((TEAM.files[TEAM.mine] || {}).sync) || {};
        for (const g of games) {
          const st = r[gameRel(g)] || {};
          const s = !st.exists ? 'missing' : g.uploadedBy === S.me && !st.uploaded ? 'uploading' : st.local ? 'local' : 'cloud';
          mine[g.id] = old[g.id] && old[g.id].s === s ? old[g.id] : { s, t: Date.now() };
        }
        if (TEAM.files[TEAM.mine]) TEAM.files[TEAM.mine].sync = mine;
        api.teamMeta('sync', mine).catch(() => {});
      }
      if (diff && S.tab === 'library') render();
    } catch (_) {}
  }

  const broken = (g) => KFRGameSearch.brokenVideo(g, S.sync[gameRel(g)]);
  const brokenBadge = (g) => (broken(g) ? '<span class="bdg warn">映像が途中で切れています</span>' : '');

  function statusText(g) {
    if (!g) return '';
    const v = g.video || {};
    const lv = live[g.id];
    const pct = (r) => Math.round((r || 0) * 100) + '%';
    if (lv) return lv.phase === 'convert' ? `mp4に変換中 ${pct(lv.ratio)}` : lv.phase === 'copy' ? `チームのフォルダにコピー中 ${pct(lv.ratio)}` : lv.phase === 'join' ? `映像をつなげています ${pct(lv.ratio)}` : '待機中';
    const who = g.uploadedBy === S.me ? '' : `（${g.uploaderName || userName(g.uploadedBy) || '追加した人'}のPC）`;
    if (v.state === 'copying') return `チームのフォルダに準備中${who}`;
    if (v.state === 'failed') return `チームのフォルダに置けませんでした${who}: ${v.error || ''}`;
    if (S.offline) return '';
    if (broken(g)) return 'Google ドライブの映像が途中で切れています。元の映像で送り直してください';
    if (v.next && v.next.from === v.rel) return 'トリミングした部分を削除した映像を、Google ドライブに送っています';
    if (v.state === 'ready' && S.present[v.rel] === false && !(S.local.games[g.id] || {}).fileOk) return 'Google ドライブの同期を待っています（届くと再生できます）';
    return '';
  }

  /** 並べ替え（ver2。このMacに覚える）と、キーワード検索。決まりは src/gamesearch.js */
  const SORTS = KFRGameSearch.SORTS;
  let query = '';
  let onlyAttention = false;
  function sortKey() { try { const k = localStorage.getItem('kfr.libSort'); return SORTS.some(([v]) => v === k) ? k : 'date-desc'; } catch (_) { return 'date-desc'; } }
  function setSort(k) { try { localStorage.setItem('kfr.libSort', k); } catch (_) {} }
  /** 一覧に出す項目（このMacに覚える）。スマホは選べず、今までの形（カードの追加日まで）のまま */
  function libCols() {
    if (window.KFR_PHONE) return ['date', 'dur', 'added'];
    let raw = null; try { raw = localStorage.getItem('kfr.libCols'); } catch (_) {}
    return KFRGameSearch.parseCols(raw);
  }
  async function pickCols(anchor) {
    const cols = libCols();
    const k = await popMenu(anchor, KFRGameSearch.LIB_COLS.map(([value, label]) => ({ value, label, checked: cols.includes(value) })));
    if (!k) return;
    try { localStorage.setItem('kfr.libCols', JSON.stringify(KFRGameSearch.toggleCol(cols, k))); } catch (_) {}
    render();
    const next = $('#libCols'); if (next) await pickCols(next); // 続けて選べるように、開いたままにする（欄の外を押すと閉じる）
  }
  const searchWords = (g) => {
    const t = studyTeams(g);
    const added = addedDay(g);
    return [
      modeText(g),
      gameTeamName(g, 'teamA') && t.A,
      gameTeamName(g, 'teamB') && t.B,
      gameTeamName(g, 'scoutTeam'),
      g.opponent ? `vs ${g.opponent}` : '',
      ...(added && added !== '—' ? KFRGameSearch.dateWords(added) : []),
      g.uploadedBy === S.me ? S.myName : g.uploaderName || userName(g.uploadedBy),
    ];
  };
  const gameNeedsAttention = (g) => {
    const L = S.local.games[g.id] || {};
    const playable = !!gameSource(g).url;
    return KFRGameSearch.needsAttention(g, {
      broken: broken(g),
      playable,
      hasLocalMissing: !!localFileNotice(L, playable, HERE),
    });
  };
  function deletedCount() {
    try { return typeof KFRMerge !== 'undefined' && TEAM && TEAM.team && TEAM.files ? KFRMerge.deletedGames(TEAM.team, TEAM.files, S.me).length : 0; } catch (_) { return 0; }
  }

  /** 上の段は最初に1回だけ作る（検索の欄を作り直すと、日本語の変換の途中で文字が消えるため） */
  function buildBar() {
    if ($('#libBody')) return;
    el.innerHTML = `
      <div class="pagebar">
        <h2>試合映像</h2>
        <span id="libSitePending"></span>
        <span class="muted" id="libCount"></span>
        <div class="hspacer"></div>
        <input type="search" class="inp" id="libQ" placeholder="名前・相手・日付・試合のメモで検索" aria-label="試合映像を検索" autocomplete="off">
        <span id="libTools"></span>
        <button class="btn" id="libAdd" title="チームのフォルダ（Google ドライブ）で共有します。複数のファイルを一緒に選ぶと、1つの試合につなげられます">＋ 試合映像を追加</button>
      </div>
      <div class="lib-dropbar" id="libDropBar" aria-hidden="true">ここにドロップして試合映像を追加（複数選ぶと1つの試合につなげられます）</div>
      <div class="recent" id="libRecent" role="group" aria-label="最近開いた試合"></div>
      <div id="libBody"></div>`;
    const qEl = $('#libQ');
    qEl.value = query;
    let qt = null; // 1文字ごとに全部を探し直さないよう、打ち終わりを少し待つ
    qEl.addEventListener('input', (e) => { clearTimeout(qt); qt = setTimeout(() => { query = e.target.value; render(); }, 150); });
    qEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); query = ''; qEl.value = ''; render(); }
    });
  }
  function openGame(id) {
    const g = game(id); if (!g) return;
    if (!gameUrl(g)) return toast('チームのフォルダに届くと再生できます');
    keys.select(id, false); // 戻ったときに、どれを見ていたか分かるように
    return openAnalyze(id);
  }
  const keys = KFRListKeys.create({ box: el, search: '#libQ', items: '#libBody [data-gid]', id: (n) => n.dataset.gid, open: openGame, apply: (v) => { query = v; render(); } });
  let toolsHtml = '';
  function render() {
    buildBar();
    const counts = {};
    for (const c of S.db.clips) counts[c.gameId] = (counts[c.gameId] || 0) + 1;
    const all = realGames();
    const sk = sortKey();
    const att = S.offline ? [] : all.filter(gameNeedsAttention);
    if (!att.length && onlyAttention) onlyAttention = false;
    const base = onlyAttention ? att : all;
    const games = KFRGameSearch.sort(base.filter((g) => KFRGameSearch.matches(g, query, searchWords(g))), sk, counts);
    const hasQuery = !!query.trim() && !!all.length;
    const filtered = hasQuery || onlyAttention;
    $('#libCount').textContent = filtered ? `${all.length}本のうち ${games.length}本` : `${all.length}本`;
    $('#libQ').hidden = !all.length;
    $('#libSitePending').innerHTML = sitePendingHtml();
    recentRow($('#libRecent'), filtered ? [] : KFRRecent.pick(recentAll().games, (id) => all.some((g) => g.id === id)).map((id) => { const g = game(id), d = g.date ? ' ' + g.date.slice(5).replace('-', '/') : ''; return { v: id, label: g.title + d, title: `「${g.title}」を開く` }; }));
    const tools = `${all.length > 1 ? `<label class="sortsel" title="並べ替え"><span>並べ替え</span><select class="sel sm" id="libSort">${SORTS.map(([v, n]) => `<option value="${v}"${v === sk ? ' selected' : ''}>${n}</option>`).join('')}</select></label>` : ''}${all.length && !window.KFR_PHONE ? '<button type="button" class="btn sm sec" id="libCols" aria-haspopup="menu">表示項目 ▾</button>' : ''}${all.length ? viewToggle('library') : ''}`;
    if (tools !== toolsHtml) { $('#libTools').innerHTML = tools; toolsHtml = tools; }
    const dups = dupNotes(all); // 重複の判定は、検索で絞る前の全部で見る
    const cols = libCols();
    const noticeHtml = att.length ? `<div class="lib-notice" id="libNotice" role="status"><span class="bdg warn">要確認 ${att.length}本</span><span class="small">追加に失敗した試合や、再生できない試合があります</span><div class="hspacer"></div><button type="button" class="btn xs ${onlyAttention ? '' : 'sec'}" id="libAttToggle" aria-pressed="${onlyAttention}">${onlyAttention ? 'すべて表示に戻す' : '確認が必要な試合だけ表示'}</button></div>` : '';
    const fbarHtml = filtered ? `<div class="lib-fbar" id="libFilterBar"><span class="muted small">${all.length}本のうち <b>${games.length}本</b> を表示中${hasQuery ? `（検索「${esc(query.trim())}」）` : ''}${onlyAttention ? '（確認が必要な試合）' : ''}</span><button type="button" class="btn xs sec" id="libClearAll">${hasQuery && onlyAttention ? '条件をすべて解除' : hasQuery ? '検索を解除' : '絞り込みを解除'}</button></div>` : '';
    const contentHtml = games.length ? (viewMode('library') === 'list' ? table(games, dups, cols, counts) : `<div class="ggrid">${games.map((g) => card(g, dups, cols, counts)).join('')}</div>`)
      : filtered ? `<div class="empty"><h3>${hasQuery ? `「${esc(query.trim())}」に合う試合映像がありません` : '条件に合う試合映像がありません'}</h3><p>${hasQuery ? '言葉を減らすか、別の言葉で試してください。' : '絞り込みを解除すると、すべての試合映像が表示されます。'}</p><button class="btn sec" id="libClear">${hasQuery && onlyAttention ? '条件をすべて解除' : hasQuery ? '検索をやめる' : '絞り込みを解除'}</button></div>` : `
        <div class="empty big" id="libDrop">
          ${window.KFR_WEB ? `<h3>まだ試合映像がありません</h3><p>試合の映像（mp4・mov・mkv・ts など）を選ぶと、必要なら再生できる形に変換して、Google ドライブのチームのフォルダにアップロードします。大きい映像は時間がかかるので、終わるまでこの画面を開いたままにしてください。<br>前半・後半などに分かれた映像は、まとめて選ぶと1つの試合につなげられます。AVI・WMV などの古い形式は Mac 版で追加してください。</p>
          <button class="btn" id="libAdd2">ファイルを選ぶ</button>` : `<h3>試合のフル映像をここにドラッグ＆ドロップ</h3>
          <p>mp4 / mov / mts / mkv など。追加するとチームのフォルダ（Google ドライブ）にコピーされ、メンバー全員がクリップ作りやラベル付けをできるようになります。<br>大きさの上限はありません。前半・後半などに分かれた映像は、まとめて選ぶと1つの試合につなげられます。元のファイルはそのまま残ります。</p>
          <button class="btn" id="libAdd2">ファイルを選ぶ</button>`}
        </div>`;
    $('#libBody').innerHTML = noticeHtml + fbarHtml + contentHtml;
    keys.mark();
    if (!filtered) {
      const gn = deletedCount();
      $('#libBody').insertAdjacentHTML('beforeend', `<p class="libgone"><button class="link" id="libGone">最近削除した試合${gn ? `（${gn}本）` : ''}</button></p>`);
    }
    warmSoon(games);
  }

  /** 最近削除した試合: 記録（試合・クリップ・プレイリストの中身）はアプリで戻し、映像は Google ドライブのゴミ箱から手で戻してもらう */
  async function openDeleted() {
    const list = KFRMerge.deletedGames(TEAM.team, TEAM.files, S.me);
    let pick = null;
    await modal('最近削除した試合', list.length ? `
      <p class="muted small">30日以内に削除した試合です。「戻す」で、試合の情報と一緒に消えたクリップが戻ります。映像は、そのあと Google ドライブのゴミ箱から戻します。</p>
      <div class="mlist">${list.map((x, i) => `<div class="mrow"><div class="mem"><b>${esc(x.title || '名前のない試合')}</b><small>${esc(x.date)}${x.date ? ' ・ ' : ''}クリップ ${x.clips.length}本 ・ ${esc(userName(x.by))}が ${fmtWhen(x.t)} に削除</small></div><button class="btn sm sec" data-back="${i}">戻す</button></div>`).join('')}</div>`
      : `<p>30日以内に削除した試合はありません。</p>${isCoach() ? '' : '<p class="muted small">自分が追加した試合だけが出ます。ほかの試合は、コーチか管理者が戻せます。</p>'}`,
    [['cancel', '閉じる', 'sec']], { width: 560, onOpen: (ov) => ov.addEventListener('click', (e) => {
      const b = e.target.closest('[data-back]'); if (!b) return;
      pick = list[+b.dataset.back]; ov.querySelector('[data-act="cancel"]').click();
    }) });
    if (!pick || offlineStop('試合を戻すことは')) return;
    restoreGame(pick); render(); refreshPresent();
    const v = pick.video, rels = [v.rel, (v.next || {}).rel, (v.prev || {}).rel, pick.thumbRel].filter(Boolean);
    const names = rels.map((r) => `<li>${esc(r.split('/').pop())}</li>`).join('');
    const r = await modal(`「${pick.title || '試合'}」の記録を戻しました`, rels.length ? `
      <p>クリップ ${pick.clips.length}本も戻しました。<b>映像は、Google ドライブのゴミ箱から戻してください。</b></p>
      <ol class="small steps"><li>Google ドライブで、チームのフォルダがある共有ドライブを開き、名前の横の ▼ から「ゴミ箱を表示」を選びます（マイドライブなら、左の「ゴミ箱」）。</li>
        <li>次のファイルを探して右クリックし、「復元」を選びます。<ul>${names}</ul></li></ol>
      <p class="muted small">元のフォルダに戻ると、自動で再生できるようになります。削除から30日たつと、映像は戻せません。「復元」が出ないときは、共有ドライブの管理者に頼んでください。</p>`
      : `<p>クリップ ${pick.clips.length}本も戻しました。この試合の映像は、削除したときにまだチームのフォルダに置かれていませんでした。</p>`,
    [['cancel', '閉じる', 'sec'], ...(rels.length ? [['open', 'Google ドライブを開く', '']] : [])], { width: 560 });
    if (r.act === 'open') api.openExternal((await api.teamWebUrl().catch(() => '')) || 'https://drive.google.com/drive/trash');
  }

  /** 上から数本の映像の「目次」を先に読んでおく（開いたときすぐ始まるように。画面が落ち着いてから） */
  let warmT = 0;
  function warmSoon(games) {
    if (!api.warmVideos || S.offline) return;
    clearTimeout(warmT);
    warmT = setTimeout(() => {
      const rels = games.filter((g) => gameSource(g).where === 'team').slice(0, 6).map(gameRel).filter(Boolean);
      if (rels.length) api.warmVideos(rels).catch(() => {});
    }, 2500);
  }

  /** 追加した日（記録を作った日）。古い記録で分からないときは「—」 */
  const addedDay = (g) => { if (!g.createdAt) return '—'; const d = new Date(g.createdAt); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const uploaderText = (g) => (g.uploadedBy === S.me ? '自分' : g.uploaderName || userName(g.uploadedBy) || '');
  /** 元ファイルを選び直す（「編集 ▾」と、警告の行のボタンで共通） */
  async function relinkGame(g) {
    try {
      const nv = await api.relinkGame(g.id, g.title, g.duration);
      if (nv && window.KFR_WEB && !nv.playable) toast('このファイルの形式は、このブラウザではそのまま再生できません。チームのフォルダの映像で再生します', 'err', 7000);
      else if (nv) { setLocal(g.id, nv); render(); toast(`${HERE}の元ファイルで再生するようにしました${window.KFR_WEB ? '（この画面を開いている間）' : ''}`); }
    } catch (e) { toast(e.message, 'err'); }
  }

  /**
   * 重複の可能性（既存の記録だけで言える範囲だけ出す。断定しない）
   * - 大きさ（元のファイル）が同じで長さの差が1秒未満: 同じ映像を2回入れた可能性が高い
   * - 名前と日付が同じ: 同じ対戦の別映像のこともあるので、その旨だけ
   */
  function dupNotes(games) {
    const notes = new Map();
    for (const g of games) {
      const strong = games.some((x) => x.id !== g.id && g.originalSize && x.originalSize === g.originalSize && Math.abs((x.duration || 0) - (g.duration || 0)) < 1);
      const sameName = games.some((x) => x.id !== g.id && String(x.title || '').trim() === String(g.title || '').trim() && (x.date || '') === (g.date || ''));
      if (strong) notes.set(g.id, '重複の可能性（大きさと長さが同じ試合があります）');
      else if (sameName) notes.set(g.id, '同じ名前・同じ日付の試合があります');
    }
    return notes;
  }
  const dupBadge = (notes, g) => (notes.get(g.id) ? `<span class="bdg warn" title="同じ映像を2回入れていないか、「編集 ▾」→「詳細」で長さ・大きさを比べてください">${esc(notes.get(g.id))}</span>` : '');

  /** 一覧に出すのは気づいてほしい状態だけ（問題なく使える状態は「詳細」で見る） */
  function noticeBadges(g) {
    const L = S.local.games[g.id] || {};
    const v = g.video || {};
    const s = syncLabel(g);
    const playable = !!gameSource(g).url;
    const lf = localFileNotice(L, playable, HERE);
    return [
      pubBadge('game', g, { compact: true }),
      brokenBadge(g),
      s.cls === 'warn' || s.cls === 'err' || S.offline ? `<span class="bdg ${s.cls}">${esc(s.text)}</span>` : '',
      // 元ファイルが見つからない: 再生できないときだけ一覧に出す（再生できるなら「編集 ▾」→「詳細」へ寄せる）
      lf && !playable ? `<span class="bdg ${lf.cls} local-missing" title="${esc(lf.help)}">${esc(lf.text)}</span>`
        + (window.KFR_PHONE ? '' : '<button class="btn xs sec" data-act="relink" title="この端末にある元ファイルを選び直して、そのファイルで再生します">元ファイルを選び直す</button>')
        + '<button class="btn xs sec" data-act="detail" title="映像の状態と、みんなに届いているかを見ます">詳細</button>' : '',
      !playable && !lf && v.state !== 'ready' ? '<span class="bdg warn">まだ再生できません</span>' : '',
      v.state === 'failed' && g.uploadedBy === S.me && !window.KFR_PHONE ? (
        window.KFR_WEB && (KFR_WEB.resumable(g.id) || {}).made
          ? '<button class="btn xs sec" data-act="resume">続きから送る</button>'
          : window.KFR_WEB && !(g.parts || []).length
            ? '<button class="btn xs sec" data-act="reselect">続きから送る…</button>'
            : L.fileOk ? '<button class="btn xs sec" data-act="retry">やり直す</button>' : ''
      ) : '',
    ].join('');
  }

  /** 選べる項目の中身（一覧とカードで共通） */
  const colText = (k, g, counts) => ({
    date: () => g.date || '—',
    dur: () => fmtTime(g.duration),
    added: () => addedDay(g),
    clips: () => `${counts[g.id] || 0}本`,
    size: () => fmtSize(KFRGameSearch.sizeOf(g)),
  })[k]();

  function card(g, dups, cols, counts) {
    const v = g.video || {};
    const src = gameSource(g);
    const st = statusText(g);
    const busy = !!live[g.id] || v.state === 'copying';
    const badges = noticeBadges(g) + dupBadge(dups || new Map(), g);
    const thumb = pendingThumb[g.id] ? fileUrl(pendingThumb[g.id]) : g.thumbRel ? fileUrl(teamPath(g.thumbRel)) : '';
    const line1 = [cols.includes('date') && colText('date', g, counts), g.opponent && `vs ${g.opponent}`].filter(Boolean).join(' ・ ');
    const line2 = [cols.includes('added') && `追加日 ${addedDay(g)}`, cols.includes('clips') && `クリップ ${colText('clips', g, counts)}`, cols.includes('size') && colText('size', g, counts)].filter(Boolean).join(' ・ ');
    return `<div class="gcard" data-gid="${g.id}">
      <div class="gthumb${src.url ? '' : ' disabled'}" data-act="open"${src.url ? '' : ' aria-disabled="true"'}>${thumb ? `<img src="${esc(thumb)}" alt="" data-gamethumb="${g.id}">` : '<span class="thumb-err">画像なし</span>'}${cols.includes('dur') ? `<span class="dur">${fmtTime(g.duration)}</span>` : ''}</div>
      <div class="gbody">
        <div class="gtitle" title="${esc(g.title)}">${esc(g.title)}</div>
        ${line1 ? `<div class="muted small">${esc(line1)}</div>` : ''}
        ${line2 ? `<div class="muted small">${esc(line2)}</div>` : ''}
        ${badges ? `<div class="badges">${badges}</div>` : ''}
        ${busy || st ? `<div class="upst"><div class="uplab small">${esc(st)}</div>${busy ? `<div class="upbar"><i style="width:${Math.round(((live[g.id] || {}).ratio || 0) * 100)}%"></i></div>` : ''}</div>` : ''}
        <div class="gacts">
          <button class="btn sm sec row-go" data-act="open" ${src.url ? '' : 'disabled'}>${window.KFR_PHONE ? '見る' : '分析する'}</button>
          <button class="btn sm sec" data-act="more">編集 ▾</button>
        </div>
      </div>
    </div>`;
  }

  /** リスト表示 */
  function table(games, dups, cols, counts) {
    const sk = sortKey();
    const head = (col, name) => {
      const on = KFRGameSearch.HEADS[col].includes(sk);
      const down = /-desc$/.test(sk);
      const tip = on ? `${KFRGameSearch.sortLabel(sk)}で並べ替え中。もう一度押すと${KFRGameSearch.sortLabel(KFRGameSearch.nextSort(col, sk))}` : `${KFRGameSearch.sortLabel(KFRGameSearch.HEADS[col][0])}で並べ替え`;
      return `<span><button type="button" class="thsort${on ? ' on' : ''}" data-sort="${col}"${on ? ` aria-current="true" aria-label="${esc(tip)}"` : ''} title="${esc(tip)}">${name}${on ? (down ? ' ▼' : ' ▲') : ''}</button></span>`;
    };
    const tracks = KFRGameSearch.colTracks(cols);
    const colName = (k) => KFRGameSearch.LIB_COLS.find(([c]) => c === k)[1];
    // 見出しと行は、同じ cols から同じ順で作る（列がずれないように）
    return `<div class="gtable" style="--gmid:${tracks.mid};--gmin:${tracks.min}px;--gminn:${tracks.narrow}px">
      <div class="gtr head"><span></span>${head('title', '試合')}${cols.map((k) => head(k, colName(k))).join('')}<span>状態</span><span></span></div>
      ${games.map((g) => {
        const v = g.video || {};
        const src = gameSource(g);
        const st = statusText(g);
        const busy = !!live[g.id] || v.state === 'copying';
        const thumb = pendingThumb[g.id] ? fileUrl(pendingThumb[g.id]) : g.thumbRel ? fileUrl(teamPath(g.thumbRel)) : '';
        const badges = noticeBadges(g) + dupBadge(dups || new Map(), g);
        return `<div class="gtr" data-gid="${g.id}">
          <div class="gthumb sm${src.url ? '' : ' disabled'}" data-act="open"${src.url ? '' : ' aria-disabled="true"'}>${thumb ? `<img src="${esc(thumb)}" alt="" data-gamethumb="${g.id}">` : '<span class="thumb-err">画像なし</span>'}</div>
          <div class="gt"><b title="${esc(g.title)}">${esc(g.title)}</b><small title="${g.opponent ? 'vs ' + esc(g.opponent) : ''}">${g.opponent ? 'vs ' + esc(g.opponent) : ''}</small></div>
          ${cols.map((k) => `<span class="gnum${k === 'date' ? ' gdate' : ''}">${esc(colText(k, g, counts))}</span>`).join('')}
          <div class="gst">${badges}${busy || st ? `<div class="uplab small">${esc(st)}</div>${busy ? `<div class="upbar"><i style="width:${Math.round(((live[g.id] || {}).ratio || 0) * 100)}%"></i></div>` : ''}` : ''}</div>
          <div class="gacts">
            <button class="btn sm sec row-go" data-act="open" ${src.url ? '' : 'disabled'}>${window.KFR_PHONE ? '見る' : '分析する'}</button>
          <button class="btn sm sec" data-act="more">編集 ▾</button>
          </div>
        </div>`;
      }).join('')}
    </div>`;
  }

  async function editGame(g) {
    const L = S.local.games[g.id] || {};
    const lf = localFileNotice(L, !!gameSource(g).url, HERE);
    const r = await modal('試合の情報', `<section class="gedit">
      <h4>基本の情報 ${pubBadge('game', g)}</h4>
      <label class="fld"><span>タイトル</span><input type="text" name="title" value="${esc(g.title)}"></label>
      <div class="row2">
        <label class="fld"><span>日付</span><input type="date" name="date" value="${esc(g.date || '')}"></label>
        <label class="fld"><span>対戦相手</span><input type="text" name="opponent" value="${esc(g.opponent || '')}" placeholder="例：明治大学"></label>
      </div>
      <label class="fld"><span>試合のメモ</span><textarea name="memo" rows="3">${esc(g.memo || '')}</textarea></label>
      </section>
      <section class="gedit">
        <h4>映像</h4>
        <p class="small">長さ ${fmtTime(g.duration)}</p>
        <p class="muted small">${lf
          ? `${esc(lf.text)}。${esc(lf.help)}。`
          : L.savedFrom && L.fileOk
          ? `${HERE}に保存してあります（${esc(window.KFR_WEB ? 'ブラウザの中' : shortPath(L.file))}）。読み込みを待たずに再生できます。`
          : L.file && L.fileOk ? `${HERE}の元ファイルで再生しています（${esc(window.KFR_WEB ? 'ブラウザの中' : shortPath(L.file))}）。読み込みの待ちはありません。`
          : `いまは Google ドライブから少しずつ取り寄せて再生しています。<b>${HERE}に保存すると、読み込みの待ち時間がなくなり、オフラインでも使えます</b>（${HERE}の容量を使います）。${window.KFR_WEB ? '空きが少なくなると、ブラウザが自動で消すことがあります。' : ''}`}</p>
        <div class="addrow">${lf && !window.KFR_PHONE ? '<button class="btn sm sec" data-act="relink">元ファイルを選び直す</button>' : ''}${L.savedFrom && L.fileOk ? '<button class="btn sm sec" data-act="unsave">' + HERE + 'から消す</button>'
          : (!L.file || !L.fileOk) && g.video && g.video.rel ? `<button class="btn sm" data-act="save">${HERE}に保存（${fmtSize(g.video.size || g.originalSize || 0)}）</button>` : ''}</div>
      </section>`, [['cancel', 'キャンセル', 'sec'], ['ok', '保存', '']], { width: 520 });
    const patch = KFRGameSearch.gameEditPatch(g, r.vals);
    if (r.act === 'save' || r.act === 'unsave' || r.act === 'relink') {
      if (patch) { put('games', patch); toast('試合の情報を保存しました', 'ok'); g = game(g.id) || { ...g, ...patch }; }
      if (r.act === 'save') return saveLocal(g);
      if (r.act === 'unsave') return unsaveLocal(g);
      return relinkGame(g);
    }
    if (r.act !== 'ok') return;
    if (patch) { put('games', patch); toast('試合の情報を保存しました', 'ok'); }
  }

  /** 試合映像をこのMacに保存（読み込みの待ちをなくす） */
  async function saveLocal(g) {
    const jobId = startJob(`${HERE}に保存`, { retry: () => saveLocal(g), retryLabel: 'やり直す', hint: '空き容量や通信を確かめてやり直せます' });
    try {
      toast(`「${g.title}」を${HERE}に保存しています。上の進み具合で確かめられます`);
      const v = await api.saveGameLocal({ id: g.id, rel: g.video.rel, title: g.title, jobId });
      setLocal(g.id, v);
      toast(`「${g.title}」を${HERE}に保存しました。これからは待たずに再生でき、オフラインでも使えます`, '', 6000);
      render();
    } catch (e) { jobError(e, jobId); }
  }
  async function unsaveLocal(g) {
    if (!(await confirmBox(`「${g.title}」を${HERE}から消しますか？`, HERE + 'に保存した映像だけを消します。チームのフォルダの映像はそのままで、これからは Google ドライブから取り寄せて再生します。', HERE + 'から消す'))) return;
    try { setLocal(g.id, await api.removeGameLocal(g.id)); toast(HERE + 'から消しました'); render(); } catch (e) { toast(e.message, 'err', 6000); }
  }

  const canRemove = (g) => isCoach() || g.uploadedBy === S.me;

  /** 一覧に出さない項目をまとめて見る（画質・サイズ・モード・追加した人・クリップの数・届いている人） */
  async function showDetail(g) {
    const v = g.video || {};
    const L = S.local.games[g.id] || {};
    const st = S.sync[v.rel] || {};
    const ms = memberSync(g);
    const msOk = ms.filter((m) => m.s === 'local' || m.s === 'cloud').length;
    const msUnseen = ms.filter((m) => !m.s).length;
    const shared = v.size && v.transcoded && !(v.removed || []).length ? `（共有用 ${fmtSize(v.size)}・${v.height || ''}p）` : '';
    const rows = [
      ['日付', g.date || '—'],
      ['相手', g.opponent || '—'],
      ['追加日', addedDay(g)],
      ['追加した人', uploaderText(g) || '—'],
      ['長さ', fmtTime(g.duration)],
      ['クリップ', `${S.db.clips.filter((c) => c.gameId === g.id).length}本`],
      ['分析のモード', modeText(g)],
      ['画質', g.width ? `${g.width}×${g.height}` : '—'],
      ['サイズ', fmtSize(KFRGameSearch.sizeOf(g)) + shared],
    ];
    if ((g.parts || []).length) rows.push(['つなげた映像', `${g.parts.length}本`]);
    rows.push([HERE, `${syncLabel(g).text}${L.fileOk ? '・元ファイルあり' : ''}${st.exists ? `（${fmtSize(st.size || 0)}・Google ドライブ ${st.uploaded ? 'アップロード済み' : 'アップロード待ち'}）` : ''}`]);
    const lf = localFileNotice(L, !!gameSource(g).url, HERE);
    if (lf) rows.push(['元ファイル', `${lf.text}。${lf.help}`]);
    const ready = v.state === 'ready' && v.rel;
    const r = await modal(`詳細: ${g.title}`, `
      <dl class="gdetail">${rows.map(([k, x]) => `<dt>${esc(k)}</dt><dd>${esc(x)}</dd>`).join('')}</dl>
      <h4>みんなに届いているか</h4>
      ${ms.length ? `<p class="muted small" style="margin:0 0 8px">これまでにアプリを開いたメンバー ${ms.length}人中、届いているのは ${msOk}人です。${msUnseen ? `「未確認」の${msUnseen}人は、この試合を追加してからまだアプリを開いていません（異常ではありません）。` : ''}</p>` : ''}
      <div class="mlist">${ms.map((m) => `<div class="mrow"><div class="mem"><b>${esc(m.name)}</b><small>${esc(emailText(m.email))}</small></div><span class="bdg ${m.s === 'local' || m.s === 'cloud' ? 'ok' : m.s ? 'warn' : 'sub'}">${esc(SYNC_TEXT[m.s] || m.s || '未確認')}</span><small class="muted">${m.t ? new Date(m.t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}</small></div>`).join('') || '<p class="muted small">まだメンバーの情報がありません（各自がアプリを開くと届きます）。</p>'}</div>
      <p class="muted small">「クラウド」は、再生したところから読み込む状態です（ネット接続が必要）。${window.KFR_WEB ? '' : '速く・ネットなしで見たいときは Finder で映像を右クリック →「オフラインで使用可能にする」。'}メンバーの状態は、各自のアプリが開いているときに更新されます。</p>`,
    [['close', '閉じる', 'sec'],
      ...(lf && !window.KFR_PHONE ? [['relink', '元ファイルを選び直す', 'sec']] : []),
      ...(ready ? [['reveal', window.KFR_WEB ? 'Google ドライブで表示' : 'Finder で表示', '']] : [])], { width: 560 });
    if (r.act === 'reveal') api.reveal(teamPath(v.rel));
    if (r.act === 'relink') return relinkGame(g);
  }

  async function more(g, anchor) {
    const n = S.db.clips.filter((c) => c.gameId === g.id).length;
    const L = S.local.games[g.id] || {};
    const v = g.video || {};
    // ver2: 「編集」と「…」を1つにまとめた。まとまりに見出しを付ける。分析の設定は分析タブからも開ける。トリミングはここからだけ変える
    const cn = gameCuts(g).length;
    const send = []; // 困っているときの操作。あるときは先頭
    if (window.KFR_WEB && g.uploadedBy === S.me && v.state === 'failed' && (KFR_WEB.resumable(g.id) || {}).made) send.push({ label: '続きから送る', value: 'resume' });
    else if (g.uploadedBy === S.me && v.state === 'failed' && L.fileOk) send.push({ label: 'コピーをやり直す', value: 'retry' });
    else if (window.KFR_WEB && g.uploadedBy === S.me && v.state === 'failed' && !(g.parts || []).length) send.push({ label: '同じファイルを選んで続きから送る…', value: 'reselect' });
    else if (broken(g) && !window.KFR_PHONE && canRemove(g)) {
      if (!window.KFR_WEB && L.fileOk && !L.savedFrom) send.push({ label: '元の映像で送り直す', value: 'retry' });
      else send.push({ label: '元の映像を選び直して送り直す…', value: 'reupload' });
    }
    const info = [
      { label: '試合の情報を編集…', value: 'edit' },
      { label: '分析の設定…', value: 'gameSettings' },
      { label: '詳細…', value: 'detail' },
    ];
    const video = [];
    if (isAdmin()) video.push({ label: `トリミング${cn ? `（${cn}か所）` : ''}…`, value: 'trim' });
    if (L.savedFrom && L.fileOk) video.push({ label: `${HERE}から消す…`, value: 'unsave' });
    else if (!L.fileOk && v.state === 'ready' && v.rel && !S.offline) video.push({ label: `${HERE}に保存（${fmtSize(v.size || g.originalSize || 0)}）`, value: 'save' });
    if (!window.KFR_PHONE) video.push({ label: window.KFR_WEB ? 'この端末の元ファイルで再生…' : L.file ? '元ファイルを選び直す…' : '元ファイルを使う…', value: 'relink' });
    if (v.state === 'ready' && v.rel) video.push({ label: window.KFR_WEB ? 'Google ドライブで表示' : 'チームのフォルダで表示', value: 'revealTeam' });
    if (L.fileOk && !window.KFR_WEB) video.push({ label: '元ファイルを Finder で表示', value: 'reveal' });
    const site = isCoach() ? [S.views.share.site.menuItem('game', g.id)] : [];
    const items = [['送信', send], ['試合', info], ['映像', video], ['選手サイト', site]]
      .flatMap(([head, list]) => (list.length ? [{ head }, ...list] : []));
    if (canRemove(g)) items.push({ sep: true }, { label: 'チームから削除…', value: 'remove' });
    const a = await popMenu(anchor, items);
    if (a === 'detail') return showDetail(g);
    if (a === 'edit') return editGame(g);
    if (a === 'site') return S.views.share.site.toggle('game', g.id);
    if (a === 'gameSettings') { await openGameSettings(g.id); render(); return; }
    if (a === 'trim') { await openTrimEditor(g.id); render(); return; }
    if (a === 'save') return saveLocal(g);
    if (a === 'unsave') return unsaveLocal(g);
    if (a === 'revealTeam') api.reveal(teamPath(v.rel));
    if (a === 'reveal') api.reveal(L.file);
    if (a === 'relink') return relinkGame(g);
    if (a === 'reselect') return reselectGame(g);
    if (a === 'reupload') return reuploadGame(g);
    if (a === 'resume') return resumeGame(g);
    if (a === 'retry') return retryGame(g);
    if (a === 'remove') {
      if (offlineStop('試合の削除は')) return;
      const ok = await confirmBox(`「${g.title}」をチームから削除しますか？`,
        `チームのフォルダの映像と、この試合のクリップ ${n}本 が全員から削除されます（プレイリストからも外れます）。映像ファイルは Google ドライブのゴミ箱に入り、30日間は「最近削除した試合」から戻せます。⌘Z では戻せません。各自のPCにある元ファイルは削除しません。`, '削除する');
      if (!ok) return;
      const moved = removeTeamFiles([v.rel, (v.next || {}).rel, (v.prev || {}).rel, g.thumbRel].filter(Boolean));
      del('games', [g.id]);
      setLocal(g.id, null);
      api.dropLocal(g.id, 'all').catch(() => {});
      if (await moved) toast(`「${g.title}」を削除しました（⌘Z では戻せません。30日以内なら一覧下の「最近削除した試合」から記録を戻せます）`, '', 8000, ['戻したいとき', openDeleted]);
    }
  }

  async function reselectGame(g) { // ウェブ版: 閉じた後は元のファイルを読めないので、選び直してもらい、同じ試合のまま続ける
    if (offlineStop('映像を置くことは')) return;
    try {
      const nv = await api.relinkGame(g.id, g.title, g.duration, g.originalSize); if (!nv) return;
      const { info } = nv; setLocal(g.id, nv);
      put('games', { id: g.id, video: { state: 'copying', transcoded: !info.asIs || !nv.playable, startedAt: Date.now(), ...upDev() } });
      startCopy(g.id, nv.file, info, nv.playable, isSingle(g) ? 'single' : undefined);
    } catch (e) { toast(e.message, 'err', 7000); }
  }
  async function reuploadGame(g) { // 途中で切れた映像を、元の映像を選び直して送り直す（同じ試合のままクリップを保つ）
    if (offlineStop('映像を置くことは')) return;
    try {
      const nv = await api.relinkGame(g.id, g.title, g.duration, g.originalSize); if (!nv) return;
      const info = nv.info || infoOf(g); setLocal(g.id, nv);
      put('games', { id: g.id, video: { state: 'copying', transcoded: !info.asIs || (window.KFR_WEB && !nv.playable), startedAt: Date.now(), ...upDev() } });
      startCopy(g.id, nv.file, info, nv.playable, isSingle(g) ? 'single' : undefined);
    } catch (e) { toast(e.message, 'err', 7000); }
  }
  function resumeGame(g) { // ウェブ版: 変換は終わっているので、元のファイルを選び直さずに送る
    if (offlineStop('映像を置くことは')) return;
    const v = g.video || {};
    put('games', { id: g.id, video: { ...v, state: 'copying', error: '', startedAt: Date.now(), ...upDev() } });
    startCopy(g.id, '', infoOf(g), true, isSingle(g) ? 'single' : undefined);
  }
  function retryGame(g) {
    if (offlineStop('映像を置くことは')) return;
    const v = g.video || {}; const L = S.local.games[g.id] || {};
    put('games', { id: g.id, video: { ...v, state: 'copying', error: '', startedAt: Date.now(), ...upDev() } });
    startCopy(g.id, L.file, L.info || infoOf(g), L.playable);
  }

  el.addEventListener('change', (e) => {
    if (e.target.id !== 'libSort') return;
    setSort(e.target.value);
    e.target.blur(); render();
  });
  el.addEventListener('click', async (e) => {
    if (e.target.closest('#libAdd, #libAdd2')) {
      try { return importFiles(await api.pickVideos()); } catch (err) { return toast('ファイルを選ぶ画面を開けませんでした: ' + err.message, 'err', 6000); }
    }
    const colBtn = e.target.closest('#libCols');
    if (colBtn) return pickCols(colBtn);
    if (e.target.closest('#libGone')) return openDeleted();
    const rc = e.target.closest('[data-recent]');
    if (rc) return openGame(rc.dataset.recent);
    if (e.target.closest('#libAttToggle')) { onlyAttention = !onlyAttention; return render(); }
    const th = e.target.closest('[data-sort]');
    if (th) { setSort(KFRGameSearch.nextSort(th.dataset.sort, sortKey())); return render(); }
    if (e.target.closest('#libClear, #libClearAll')) { query = ''; onlyAttention = false; const qEl = $('#libQ'); if (qEl) qEl.value = ''; return render(); }
    const card = e.target.closest('[data-gid]');
    const act = e.target.closest('[data-act]');
    if (!card || !act) return;
    const g = game(card.dataset.gid);
    if (!g) return;
    if (act.dataset.act === 'open') return openGame(g.id);
    if (act.dataset.act === 'edit') return editGame(g);
    if (act.dataset.act === 'relink') return relinkGame(g);
    if (act.dataset.act === 'detail') return showDetail(g);
    if (act.dataset.act === 'resume') return resumeGame(g);
    if (act.dataset.act === 'reselect') return reselectGame(g);
    if (act.dataset.act === 'retry') return retryGame(g);
    if (act.dataset.act === 'more') return more(g, act);
  });

  // ウィンドウのどこにドロップしても取り込めるように（ドラッグ中は分かりやすく枠を出す）
  let dragDepth = 0;
  const hasFiles = (e) => !!(e.dataTransfer && [...e.dataTransfer.types].includes('Files'));
  const clearDrag = () => { dragDepth = 0; el.classList.remove('lib-dragover'); };
  document.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    dragDepth++;
    el.classList.add('lib-dragover');
  });
  document.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); el.classList.add('lib-dragover'); } });
  document.addEventListener('dragleave', (e) => {
    if (!dragDepth) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) el.classList.remove('lib-dragover');
  });
  window.addEventListener('blur', clearDrag);
  document.addEventListener('drop', (e) => {
    clearDrag();
    if (!e.dataTransfer || !e.dataTransfer.files.length) return;
    e.preventDefault();
    const files = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
    const bad = e.dataTransfer.files.length - files.length;
    if (bad && window.KFR_WEB) toast(`${bad}個のファイルは、追加できる形式ではありません（追加できるのは ${api.fileTypes}）。AVI・WMV などの古い形式は Mac 版で追加してください`, 'err', 8000);
    if (files.length) { setTab('library'); importFiles(files); }
  });

  async function refreshLocal() {
    try { const r = await api.localGet(); S.local.games = r.games; } catch (_) {}
    if (S.tab === 'library') render();
  }

  onChange((w) => {
    if (w === 'games' || w === 'offline') refreshPresent();
    if (w === 'offline' && !S.offline) resumeUploads();
    if (['games', 'clips', 'role', 'sync', 'offline', 'siteItems', 'playerSite', 'playlists', 'playbooks', 'pbBlocks'].includes(w) && S.tab === 'library') render();
  });
  setInterval(() => { if (!S.db) return; if (S.tab === 'library' || S.tab === 'analyze') refreshPresent(); else if (S.db.games.some((g) => g.video && (g.video.next || g.video.prev))) finishTrims(); }, 15000);
  api.on('menu', (m) => { if (m === 'import') api.pickVideos().then(importFiles, (err) => toast('ファイルを選ぶ画面を開けませんでした: ' + err.message, 'err', 6000)); });

  return { render, show: () => { render(); keys.select(keys.current()); refreshLocal(); refreshPresent(); }, onKey: keys.onKey, find: keys.find, importFiles, resumeUploads, refreshPresent, finishTrims };
})();

/* kfr-build:2.37.0-web-20261231-225931 */

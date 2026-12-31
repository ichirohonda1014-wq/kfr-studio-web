'use strict';
/*
 * 試合ごとの「分析の設定」と「トリミング」の画面。
 * 試合映像タブの各試合の「編集 ▾」と、分析の画面のモード名のボタン（「チーム・コードリストなどの設定…」）から開く（同じ画面を共用）。
 */

/** フィルムスタディのチームボタンの作り方（試合に保存。なければこのPCの以前の設定、なければ「開始/終了」） */
function studyHowOf(g, side) {
  const p = gamePref(g.id);
  return { how: g['studyHow' + side] || p.studyHow || 'toggle', pre: g['studyPre' + side] ?? p.studyPre ?? 8, post: g['studyPost' + side] ?? p.studyPost ?? 4 };
}

const MODE_DESC = {
  study: '2つのチームボタンで、両チームのプレーをすばやくクリップにします',
  own: 'コードリストのボタンで、自チームのプレーを細かく分類します',
  scout: '選んだ相手チームを、コードリストのボタンで分析します',
};

// ---------------------------------------------------------------- 分析の設定（モード・チーム・コードリスト・ラベルセット）
/** この試合の分析のモードを変える（この画面と、分析の画面のモード名のボタンで共用）。変えたら true */
function setGameMode(gid, m) {
  const g = game(gid);
  if (!g || gameMode(g) === m) return false;
  const patch = { id: g.id, mode: m };
  const byName = (n) => teamsSorted().find((t) => t.name === n);
  if (m === 'scout' && !g.scoutTeamId && byName(g.opponent)) { patch.scoutTeamId = byName(g.opponent).id; patch.scoutTeam = g.opponent; }
  if (m === 'study' && !g.teamAId && !g.teamBId && byName(g.opponent)) { patch.teamBId = byName(g.opponent).id; patch.teamB = g.opponent; }
  put('games', patch);
  return true;
}

async function openGameSettings(gid) {
  let saved = false;
  let savedT = 0;
  const html = () => {
    const g = game(gid); if (!g) return '<p class="muted">この試合は削除されました。</p>';
    const m = gameMode(g);
    const t = studyTeams(g);
    const sameTeam = m === 'study' && g.teamAId && g.teamBId && g.teamAId === g.teamBId;
    const teamSel = (which, label, color) => {
      const id = g[which + 'Id'] || '';
      const legacy = !id && g[which] ? g[which] : '';
      return `<label class="fld"><span>${color ? `<i class="dot" style="background:${color}"></i> ` : ''}${label}</span>
        <select data-gs-team="${which}">
          <option value="">${legacy ? esc(legacy) + '（未登録）' : '選んでください'}</option>
          ${teamsSorted().map((x) => `<option value="${x.id}"${x.id === id ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}
          <option value="__new">＋ 新しいチームを登録…</option>
        </select></label>`;
    };
    const lists = codeLists();
    const howRows = ['A', 'B'].map((side) => {
      const sh = studyHowOf(g, side);
      const sum = Math.round((sh.pre + sh.post) * 10) / 10;
      return `<div class="howrow"><i class="dot" style="background:${esc(sideColor(g, side))}"></i><b>${esc(t[side])}</b>
        <select class="sel sm" data-gs-sh="how:${side}"><option value="toggle"${sh.how === 'toggle' ? ' selected' : ''}>押して開始・もう一度押して終了</option><option value="window"${sh.how === 'window' ? ' selected' : ''}>押した位置の前後</option></select>
        ${sh.how === 'window' ? `<span>前<input type="number" class="inp num" data-gs-sh="pre:${side}" min="0" max="60" step="0.5" value="${sh.pre}">秒 後<input type="number" class="inp num" data-gs-sh="post:${side}" min="0" max="60" step="0.5" value="${sh.post}">秒 <small class="muted">（計 ${sum}秒）</small>${sum <= 0 ? ' <span class="bdg warn">前後どちらかに1秒以上を入れてください</span>' : ''}</span>` : ''}</div>`;
    }).join('');
    return `
      <p class="muted small" style="margin-top:0">${esc(g.date || '')} ${esc(g.title)} ・ この試合の設定です（変えると自動で保存され、チームで共有されます）。<span class="bdg ok" id="gsSaved"${saved ? '' : ' hidden'}>保存しました</span></p>
      <div class="fld"><span>分析のモード</span><div class="seg mseg">${Object.entries(MODES).map(([k, n]) => `<button type="button" data-gs-mode="${k}" class="${m === k ? 'on' : ''}" aria-pressed="${m === k}">${n}</button>`).join('')}</div><small class="muted">${esc(MODE_DESC[m] || '')}</small>${window.KFR_PHONE ? '' : '<div><button type="button" class="btn sm sec" data-act="live" title="この設定を閉じて、試合を見ながら記録する画面を開きます">ライブコーディング（ベータ版）</button></div>'}</div>
      ${m === 'scout' ? teamSel('scoutTeam', 'スカウティングするチーム') : ''}
      ${m === 'study' ? `<div class="row2">${teamSel('teamA', 'チームA', sideColor(g, 'A'))}${teamSel('teamB', 'チームB', sideColor(g, 'B'))}</div>
        ${sameTeam ? '<p class="muted small" style="margin:0 0 8px"><span class="bdg warn">確認</span> チームAとチームBに同じチームが選ばれています</p>' : ''}
        <div class="fld"><span>チームボタンの作り方</span>${howRows}</div>` : ''}
      ${m !== 'study' ? `<label class="fld"><span>コードリスト</span><select data-gs-g="codeListId">${lists.map((l) => `<option value="${l.id}"${l.id === gameList(g) ? ' selected' : ''}>${esc(l.name)}（${listCodes(l.id).length}）</option>`).join('')}</select></label>` : ''}
      <label class="fld"><span>ラベルセット</span><select data-gs-g="labelSetId"><option value="">分析のモードの既定（${esc(labelSetName(modeLabelSet(m)))}）</option>${labelSets().map((s) => `<option value="${s.id}"${s.id === g.labelSetId ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
      ${m !== 'own' && !S.db.teams.length ? '<p class="muted small">チームは「設定」の「コード設定」→「チーム」でまとめて登録できます。</p>' : ''}`;
  };
  const r = await modal('分析の設定', `<div id="gsBody">${html()}</div>`, [['close', '閉じる', '']], {
    width: 560,
    onOpen: (ov) => {
      const body = ov.querySelector('#gsBody');
      const markSaved = () => {
        saved = true;
        clearTimeout(savedT);
        savedT = setTimeout(() => {
          saved = false;
          const b = body.querySelector('#gsSaved');
          if (b) b.hidden = true;
        }, 2500);
      };
      const redraw = () => { body.innerHTML = html(); };
      body.addEventListener('click', (e) => {
        const b = e.target.closest('[data-gs-mode]'); if (!b) return;
        const m = b.dataset.gsMode;
        if (!setGameMode(gid, m)) return;
        markSaved();
        toast(`「${MODES[m]}」にしました`);
        redraw();
      });
      body.addEventListener('change', async (e) => {
        const el = e.target; const g = game(gid); if (!g) return;
        if (el.dataset.gsTeam) {
          const which = el.dataset.gsTeam; let id = el.value;
          if (id === '__new') {
            const name = await promptBox('チームを登録', 'チーム名（例：明治大学）', which === 'scoutTeam' || which === 'teamB' ? g.opponent || '' : '');
            if (!name) return redraw();
            const hit = teamsSorted().find((t) => t.name === name);
            id = hit ? hit.id : put('teams', { name, color: TEAM_PALETTE[S.db.teams.length % TEAM_PALETTE.length], order: S.db.teams.length })[0].id;
          }
          const t = teamById(id);
          const n = S.db.clips.filter((c) => c.gameId === g.id && (which === 'scoutTeam' ? c.mode === 'scout' && !c.team : c.side === (which === 'teamA' ? 'A' : 'B'))).length;
          put('games', { id: g.id, [which + 'Id']: id || '', [which]: t ? t.name : '' });
          markSaved();
          if (n) toast(`この試合のクリップ ${n}本のチームを「${t ? t.name : '未設定'}」にしました`);
          return redraw();
        }
        if (el.dataset.gsG) { put('games', { id: g.id, [el.dataset.gsG]: el.value.trim() }); markSaved(); return redraw(); }
        if (el.dataset.gsSh) {
          const [f, side] = el.dataset.gsSh.split(':');
          const v = f === 'how' ? el.value : clamp(parseFloat(el.value) || 0, 0, 60);
          put('games', { id: g.id, ['study' + f[0].toUpperCase() + f.slice(1) + side]: v });
          markSaved();
          return redraw();
        }
      });
    },
  });
  clearTimeout(savedT);
  if (r.act === 'live') setTab('live');
}

// ---------------------------------------------------------------- トリミング（管理者だけ。映像を見ながら決める）
const TRIM_RATES = [1, 2, 4];
async function openTrimEditor(gid) {
  if (!isAdmin()) return toast('トリミングは管理者だけが決められます', 'err');
  const g0 = game(gid); if (!g0) return;
  const st = { start: null, show: false, rate: 1, P: null };
  const now = () => (st.P ? st.P.time : 0);
  const dur = () => { const g = game(gid) || {}; return g.duration || (st.P && st.P.duration) || 0; };

  function save(list) {
    const d = dur();
    const xs = list.map((c) => ({ s: clamp(+c.s || 0, 0, d), e: clamp(+c.e || 0, 0, d) }))
      .map((c) => (c.s <= c.e ? c : { s: c.e, e: c.s })).filter((c) => c.e - c.s >= 1).sort((a, b) => a.s - b.s);
    const out = [];
    for (const c of xs) { const last = out[out.length - 1]; if (last && c.s <= last.e + 0.5) last.e = Math.max(last.e, c.e); else out.push({ ...c }); }
    for (const c of out) { c.s = Math.round(c.s * 10) / 10; c.e = Math.round(c.e * 10) / 10; }
    // 映像から消してある部分は、取り消しても見られないので、いつもトリミングのまま
    put('games', { id: gid, cuts: out });
  }
  const goneIn = (c) => KFRTrim.overlaps(gameRemoved(game(gid)), c);

  const listHtml = () => {
    const cs = gameCuts(game(gid));
    const d = dur();
    const total = cs.reduce((a, c) => a + (c.e - c.s), 0);
    const pend = st.start !== null;
    const pLen = pend ? Math.abs(now() - st.start) : 0;
    return `
      <div class="cutbtns">
        ${pend ? `<button type="button" class="btn sm" data-tr="end">ここまでトリミング（${fmtTime(st.start)}〜<span data-tr-plen>${pLen >= 1 ? '・' + fmtTime(pLen) : ''}</span>）</button><button type="button" class="btn sec sm" data-tr="cancel">やめる</button>`
          : '<button type="button" class="btn sec sm" data-tr="start" title="今の位置からトリミングを始めます。終わりの位置で「ここまでトリミング」を押します">ここからトリミング</button>'}
        <button type="button" class="btn sec sm" data-tr="head" title="映像の最初から今の位置までをトリミングします">最初〜今の位置</button>
        <button type="button" class="btn sec sm" data-tr="tail" title="今の位置から映像の最後までをトリミングします">今の位置〜最後</button>
      </div>
      <div class="ph" style="margin:10px 0 4px">トリミング <small>${cs.length ? `${cs.length}か所・計 ${fmtTime(total)} を飛ばします${d > 0 ? `（再生の長さ ${fmtTime(Math.max(0, d - total))}）` : ''}` : 'まだありません'}</small></div>
      ${!cs.length ? '' : window.KFR_WEB && !KFR_WEB.canTrim() ? '<p class="muted small">トリミングした部分を映像から削除して、ドライブの容量を減らすのは、パソコンの Chrome・Edge か Mac 版でできます。</p>' : `<div class="cutbtns"><button type="button" class="btn danger sm" data-tr="purge" title="トリミングした部分を、Google ドライブの映像のファイルから消して、小さくします">トリミングした部分を映像から削除…</button></div>`}
      ${cs.length ? `<div class="cutlist">${cs.map((c, i) => `<div class="cutrow">
        <span class="mono">${fmtTime(c.s)} 〜 ${fmtTime(c.e)}</span><small class="muted">${fmtTime(c.e - c.s)}${goneIn(c) ? ' ・ 映像から削除済み' : ''}</small><div class="hspacer"></div>
        <button type="button" class="btn sec xs" data-tr="check:${i}" title="少し前から再生して、飛ばし方を確かめます">▶ 確かめる</button>
        ${goneIn(c) ? '' : `<button type="button" class="btn sec xs" data-tr="del:${i}" title="このトリミングを取り消します">✕</button>`}</div>`).join('')}</div>` : ''}
      <label class="ck sm"><input type="checkbox" data-tr-show${st.show ? ' checked' : ''}> トリミングした部分も表示する（この画面だけ）</label>`;
  };
  const barCss = () => { // シークバーの背景に、トリミングした部分を灰色、選択中の仮範囲を金色で描く
    const d = dur() || 1;
    const cs = gameCuts(game(gid));
    const layers = [];
    if (st.start !== null) {
      const a = Math.min(st.start, now()), b = Math.max(st.start, now());
      const p1 = (a / d) * 100, p2 = Math.min(100, Math.max((b / d) * 100, p1 + 0.6));
      layers.push(`linear-gradient(90deg, transparent ${p1}%, color-mix(in srgb, var(--gold) 65%, transparent) ${p1}%, color-mix(in srgb, var(--gold) 65%, transparent) ${p2}%, transparent ${p2}%)`);
    }
    const stops = cs.map((c) => `transparent ${(c.s / d) * 100}%, rgba(120,120,135,.55) ${(c.s / d) * 100}%, rgba(120,120,135,.55) ${(c.e / d) * 100}%, transparent ${(c.e / d) * 100}%`).join(', ');
    if (stops) layers.push(`linear-gradient(90deg, ${stops})`);
    return layers.length ? layers.join(', ') : 'none';
  };

  await modal(`トリミング: ${g0.title}`, `
    <p class="muted small" style="margin-top:0">ハーフタイム・タイムアウト・前後の余計な部分など、チームの全員が見るときに表示しない部分（トリミング）を決めます。決めただけでは、映像のファイルやクリップはそのままです（いつでも取り消せます）。</p>
    <div class="vwrap tr-video"><video preload="auto"></video><div class="vmsg hidden"></div></div>
    <div class="tr-ctl" style="flex-wrap:wrap">
      <button type="button" class="btn sec sm" data-tr="b30" title="30秒戻る">«30</button>
      <button type="button" class="btn sec sm" data-tr="b5" title="5秒戻る">«5</button>
      <button type="button" class="btn sm" data-tr="play" aria-pressed="false" title="再生・停止（Space）">▶ 再生</button>
      <button type="button" class="btn sec sm" data-tr="f5" title="5秒進む">5»</button>
      <button type="button" class="btn sec sm" data-tr="f30" title="30秒進む">30»</button>
      <div class="seg sm" data-tr-rates title="再生の速さ">${TRIM_RATES.map((r) => `<button type="button" data-tr="rate:${r}" class="${r === 1 ? 'on' : ''}" aria-pressed="${r === 1}">${r}x</button>`).join('')}</div>
      <input type="range" class="tr-bar" min="0" max="1000" step="1" value="0" aria-label="再生位置" style="min-width:160px">
      <span class="mono tr-time">0:00 / 0:00</span>
    </div>
    <p class="muted small" style="margin:-4px 0 8px">Space：再生・停止 ／ ← →：1秒移動（Shift＋← →：5秒移動）</p>
    <div id="trList">${listHtml()}</div>`,
  [['close', '閉じる', '']], {
    width: 880,
    onOpen: (ov) => {
      const v = ov.querySelector('video'), bar = ov.querySelector('.tr-bar'), time = ov.querySelector('.tr-time'), box = ov.querySelector('#trList');
      const playBtn = ov.querySelector('[data-tr="play"]');
      const P = new Player(v, { getCuts: () => skipCuts(game(gid), st.show), onError: (g) => { const m = ov.querySelector('.vmsg'); m.innerHTML = playErrorHtml(g); m.classList.remove('hidden'); } });
      st.P = P;
      v.addEventListener('click', () => P.toggle());
      attachScrub(ov.querySelector('.tr-video'), { getPlayer: () => P });
      const syncPlay = () => {
        const playing = !v.paused && !v.ended;
        playBtn.textContent = playing ? '❚❚ 停止' : '▶ 再生';
        playBtn.setAttribute('aria-pressed', playing ? 'true' : 'false');
      };
      for (const ev of ['play', 'playing', 'pause', 'ended']) v.addEventListener(ev, syncPlay);
      const redraw = () => { box.innerHTML = listHtml(); bar.style.backgroundImage = barCss(); };
      const tick = () => {
        const d = dur();
        time.textContent = `${fmtTime(now(), true)} / ${fmtTime(d)}`;
        if (!st.drag && d) bar.value = Math.round((now() / d) * 1000);
        if (st.start !== null) {
          bar.style.backgroundImage = barCss();
          const pl = box.querySelector('[data-tr-plen]');
          if (pl) { const len = Math.abs(now() - st.start); pl.textContent = len >= 1 ? '・' + fmtTime(len) : ''; }
        }
      };
      v.addEventListener('timeupdate', tick); v.addEventListener('seeked', tick); v.addEventListener('loadedmetadata', () => { tick(); redraw(); });
      bar.addEventListener('pointerdown', () => { st.drag = true; });
      const onUp = () => { st.drag = false; };
      addEventListener('pointerup', onUp);
      st.onUp = onUp;
      bar.addEventListener('input', () => { P.clearRange(); v.currentTime = (bar.value / 1000) * dur(); });
      setTimeout(() => bar.blur(), 60); // 開いたときにシークバーへフォーカスが行かないように（← → は映像の操作）
      P.load(gid, (gameCuts(game(gid))[0] || {}).s === 0 ? gameCuts(game(gid))[0].e : 0);
      redraw();
      const act = (a) => {
        const cs = gameCuts(game(gid)); const t = now(); const d = dur();
        if (a === 'purge') { st.purge = true; ov.querySelector('[data-act="close"]').click(); return; } // 映像を閉じてから、確認の画面を出す
        if (a === 'play') return P.toggle();
        if (a === 'b30') return P.skip(-30);
        if (a === 'b5') return P.skip(-5);
        if (a === 'f5') return P.skip(5);
        if (a === 'f30') return P.skip(30);
        if (a === 'start') { st.start = t; return redraw(); }
        if (a === 'cancel') { st.start = null; return redraw(); }
        if (a === 'end') {
          const s = st.start; st.start = null;
          if (Math.abs(t - s) < 1) { redraw(); return toast('開始と終わりが近すぎます。再生を進めてから「ここまでトリミング」を押してください'); }
          save([...cs, { s, e: t }]); redraw(); return toast(`${fmtTime(Math.min(s, t))}〜${fmtTime(Math.max(s, t))} をトリミングしました`);
        }
        if (a === 'head') { if (t < 1) return toast('再生を進めてから押してください'); save([...cs, { s: 0, e: t }]); redraw(); return toast(`最初〜${fmtTime(t)} をトリミングしました`); }
        if (a === 'tail') { if (d - t < 1) return toast('もう少し前の位置で押してください'); save([...cs, { s: t, e: d }]); redraw(); return toast(`${fmtTime(t)}〜最後 をトリミングしました`); }
        const [k, i] = a.split(':');
        if (k === 'rate') {
          st.rate = +i || 1;
          P.rate(st.rate);
          ov.querySelectorAll('[data-tr^="rate:"]').forEach((b) => pressBtn(b, +b.dataset.tr.split(':')[1] === st.rate));
          return;
        }
        const c = cs[+i]; if (!c) return;
        if (k === 'del') { save(cs.filter((_, j) => j !== +i)); redraw(); return toast(`${fmtTime(c.s)}〜${fmtTime(c.e)} のトリミングを取り消しました`); }
        if (k === 'check') { st.show = false; P.clearRange(); P.rate(st.rate); P.seek(c.s > 3 ? c.s - 3 : c.e).then(() => P.play()); redraw(); }
      };
      ov.addEventListener('click', (e) => { const b = e.target.closest('[data-tr]'); if (b) { b.blur(); act(b.dataset.tr); } });
      ov.addEventListener('change', (e) => { if (e.target.matches('[data-tr-show]')) { st.show = e.target.checked; e.target.blur(); } });
      // Space は再生・停止だけ（ボタンを押さない）
      const onKey = (e) => {
        if (!ov.isConnected) { document.removeEventListener('keydown', onKey, true); P.unload(); return; }
        if (e.key === ' ' && !typing()) { e.preventDefault(); e.stopPropagation(); if (!e.repeat) P.toggle(); }
        if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !typing() && document.activeElement !== bar) {
          e.preventDefault(); e.stopPropagation();
          const step = e.shiftKey ? 5 : 1;
          P.skip(e.key === 'ArrowLeft' ? -step : step);
        }
      };
      document.addEventListener('keydown', onKey, true);
      st.onKey = onKey;
    },
  });
  if (st.onUp) removeEventListener('pointerup', st.onUp);
  if (st.onKey) document.removeEventListener('keydown', st.onKey, true);
  if (st.P) st.P.unload();
  if (st.purge) await purgeTrim(gid);
}

// ---------------------------------------------------------------- トリミングした部分を映像から削除（管理者だけ。Mac 版と、パソコンの Chrome・Edge のウェブ版）
/** この試合のクリップ全部（他の人の「自分だけ」も）。そこを消してしまわないためだけに使う（中身・本数の内訳は画面に出さない） */
const allClipsOf = (gid) => KFRMerge.mergeTeam(TEAM.team, TEAM.files, S.me, { withPrivate: true }).db.clips.filter((c) => c.gameId === gid);
const TRIMMING = new Set();
async function purgeTrim(gid) {
  if (!isAdmin()) return toast('映像から削除できるのは管理者だけです', 'err');
  const g = game(gid); const rel = gameRel(g);
  if (!g || !rel) return toast('この試合の映像は、まだチームのフォルダに届いていません', 'err');
  if (offlineStop('映像からの削除は')) return;
  if (TRIMMING.has(gid) || (g.video.next && g.video.next.from === rel)) return toast('この試合は、いま削除の作業をしているところです');
  if (window.KFR_WEB) {
    if ((await api.trimPending()).some((x) => x.gameId === gid && x.ready && x.from === rel) && await resumeTrim(gid)) return;
    await latestClips(); // ほかの人が作ったばかりのクリップを受け取ってから、消す範囲を決める
  }
  // 途中で切れた映像から作り直すと、欠けたまま切り替わるおそれがあるので始めない
  const st = (await api.teamSyncState([rel]))[rel];
  if (KFRGameSearch.brokenVideo(g, st)) return toast('Google ドライブの映像が途中で切れているので、削除できません。先に元の映像で送り直してください', 'err', 9000);
  const removed = gameRemoved(g);
  const p = KFRTrim.plan({ cuts: gameCuts(g), removed, clips: allClipsOf(gid) });
  if (!p.ranges.length) return toast(p.kept ? 'トリミングした部分にはクリップがあるため、消せる部分がありません' : '消せる部分がありません（もう削除してあるか、短すぎます）', '', 7000);
  const sec = KFRTrim.total(p.ranges), size = g.video.size || g.originalSize || 0;
  const live = Math.max(1, (g.duration || 0) - KFRTrim.total(removed));
  const ok = await confirmBox(`「${g.title}」のトリミングした部分を映像から削除しますか？`,
    `${p.ranges.length}か所・計 ${fmtTime(sec)} を、Google ドライブの映像から消します（${fmtSize(size)} のうち 約${fmtSize(size * Math.min(1, sec / live))} 減る見込み）。`
    + '消した部分は、トリミングを取り消しても見られなくなります。アプリからは元に戻せません。'
    + (p.kept ? ` トリミングした部分にクリップが ${p.kept}本 あるので、その前後は残します。` : '')
    + ' クリップ・プレイリストの位置は変わりません。元の映像は Google ドライブのゴミ箱に入り、ゴミ箱から消えたとき（最大30日後）に空き容量が増えます。'
    + (window.KFR_WEB ? ' 映像を一度受け取って、小さくしてから送り直すので、長い試合では時間がかかります。終わるまで、この画面を開いたままにしてください。' : ' 終わるまでアプリを開いたままにしてください。'), '映像から削除する');
  if (!ok) return;
  await makeTrimmed(gid, p.ranges);
}
/** ウェブ版: ほかの人の変更を受け取る（つながっていなければ、今あるもののまま） */
async function latestClips() { try { await api.teamRefresh(); await new Promise((r) => setTimeout(r, 400)); } catch (_) {} }
/** ウェブ版: 途中で閉じた削除の続き。消した所に後からクリップが作られていたら、できた映像は使わずに捨てる。続けたら true */
async function resumeTrim(gid) {
  await latestClips();
  const x = (await api.trimPending()).find((q) => q.gameId === gid), g = game(gid);
  if (!x) return false;
  if (!isAdmin() || !g || gameRel(g) !== x.from || g.video.next || allClipsOf(gid).some((c) => KFRTrim.overlaps(x.removed, { s: c.start, e: c.end }))) {
    if (x.rel && !(g && gameRel(g) === x.rel) && !(g && g.video.next && g.video.next.rel === x.rel)) await removeTeamFiles([x.rel]);
    await api.trimForget(gid);
    return false;
  }
  if (!x.rel) toast(`「${g.title}」のトリミングした部分の削除を、続きから進めます`, '', 6000);
  await makeTrimmed(gid, []);
  return true;
}
/** 小さくした映像を作って送り、記録に「次の映像」として書く。切り替えは library.js の finishTrims */
async function makeTrimmed(gid, ranges) {
  const g = game(gid), rel = gameRel(g), removed = gameRemoved(g);
  if (TRIMMING.has(gid)) return;
  TRIMMING.add(gid);
  const jobId = startJob('トリミングした部分を削除', { retry: () => openTrimEditor(gid), retryLabel: 'トリミングを開く', hint: '元の映像はそのまま残っています' });
  try {
    const r = await api.trimDelete({ gameId: gid, title: g.title, rel, ranges, jobId });
    const cur = game(gid);
    if (!cur || gameRel(cur) !== rel) { removeTeamFiles([r.rel]); if (window.KFR_WEB) api.trimForget(gid); return toast('作業の間に試合映像が変わったので、削除をやめました', 'err', 8000); }
    put('games', { id: gid, video: { ...cur.video, next: { rel: r.rel, size: r.size, removed: KFRTrim.union(removed, r.removed), from: rel, by: S.me } } });
    if (window.KFR_WEB) await api.trimForget(gid);
    else toast('小さくした映像を Google ドライブに送っています。届いたら自動で切り替えます（アプリを開いたままにしてください）', '', 8000);
    S.views.library.finishTrims();
  } catch (e) { jobError(e, jobId); } finally { TRIMMING.delete(gid); }
}

/* kfr-build:2.35.0-web-20261231-164329 */

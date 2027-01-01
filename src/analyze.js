'use strict';
/* 分析タブ: 試合映像を再生しながらコード（またはチーム）ボタンでクリップを作り、ラベルを付ける。
   モード: 自チーム映像（コードリスト）／スカウティング（チーム名＋コードリスト）／フィルムスタディ（チーム2つ） */

/* タイムラインは絵（canvas）なので、読み上げの機能には中身が伝わらない。その代わりの文を作る（画面に関係しない。test/stage4.test.js） */
/** 3723秒 → 「1時間2分3秒」 */
function spokenTime(sec) {
  const t = Math.max(0, Math.round(sec || 0)), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60;
  return `${h ? h + '時間' : ''}${h || m ? m + '分' : ''}${t % 60}秒`;
}
/** 選んだクリップ。i は何本目か（0から） */
function spokenClip({ i, n, title, team = '', period = '', start, end }) {
  return [`${n}本中${i + 1}本目`, title, title.includes(team) ? '' : team, period, `${spokenTime(start)}から${spokenTime(end)}まで`].filter(Boolean).join('、');
}
/** タイムライン全体の説明 */
function spokenTimeline({ who, n, sel = '' }) {
  return `${who}のタイムライン。クリップ${n}本。${n ? 'Tab で同じ行の次、Shift と Tab で前のクリップを選びます。' : ''}${sel ? `選択中: ${sel}` : ''}`;
}
/** 今の表示幅に対応するズームボタンのキー（'all' / '600' / '120' / '30' / ''） */
function activeZoomKey(viewDur, totalDur) {
  if (!totalDur || totalDur <= 0 || !viewDur || viewDur >= totalDur - 0.5) return 'all';
  for (const sec of [600, 120, 30]) {
    const target = Math.min(sec, totalDur);
    if (target < totalDur - 0.5 && Math.abs(viewDur - target) <= Math.max(1, target * 0.04)) return String(sec);
  }
  return '';
}
/** 記録中に付いているラベルの表示文（3個まで出して残りは件数） */
function formatRecPending(names) {
  const xs = (names || []).filter(Boolean);
  if (!xs.length) return '';
  return xs.length <= 3 ? xs.join('・') : `${xs.slice(0, 2).join('・')} ほか${xs.length - 2}個`;
}
/** クリップの開始・終了の妥当性。問題なければ ''、だめなら理由の文 */
function validateClipRange(start, end) {
  if (end <= start) return '終了時刻が開始時刻より前になっています';
  if (end - start < 0.3) return '開始と終了は 0.3秒以上あけてください';
  return '';
}
const NUDGE_SEC = 0.5;
/** [ ] 開始を前・後へ、⇧[ ⇧] 終了を前・後へ。文字で見分けるので、日本語配列・英語配列のどちらでも、かな入力でも働く */
function nudgeKey(e) {
  if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return null;
  const d = { '[': -1, '{': -1, '「': -1, '『': -1, ']': 1, '}': 1, '」': 1, '』': 1 }[e.key];
  return d ? { edge: e.shiftKey ? 'end' : 'start', d: d * NUDGE_SEC } : null;
}
/** 動かした後の { start } か { end }。試合の端・短すぎる手前で止め、動けなければ null */
function nudgeRange(clip, edge, d, max) {
  const GAP = 0.301; // validateClipRange の 0.3秒（小数の誤差で断られないよう、わずかに広く）
  const [lo, hi] = edge === 'start' ? [0, clip.end - GAP] : [clip.start + GAP, max];
  const v = Math.round(Math.min(hi, Math.max(lo, clip[edge] + d)) * 1000) / 1000;
  return (v - clip[edge]) * d > 0 ? { [edge]: v } : null; // 反対向きには動かさない
}
/** 「この試合のクリップ」の絞り込み（'' = すべて、'__unlabeled' = ラベルなしのみ、その他 = 行キー一致） */
function filterGameClips(clips, filterVal, rowKeyFn) {
  if (!filterVal) return clips;
  if (filterVal === '__unlabeled') return clips.filter((c) => !(c.labels && c.labels.length));
  return clips.filter((c) => rowKeyFn(c) === filterVal);
}
/** 拡大表示中のタイムラインで、選んだクリップが範囲外なら見える位置へ移動する（表示秒） */
function panViewToRange(viewStart, viewDur, totalDur, clipStart, clipEnd) {
  if (!totalDur || viewDur >= totalDur - 0.5) return 0;
  const pad = Math.min(viewDur * 0.15, 10);
  if (clipEnd >= viewStart + pad * 0.25 && clipStart <= viewStart + viewDur - pad * 0.25) return viewStart;
  return Math.max(0, Math.min(totalDur - viewDur, clipStart - pad));
}

S.views.analyze = (() => {
  const el = $('#tab-analyze');
  const PERIODS = ['1Q', '2Q', '3Q', '4Q', 'OT'];
  const RATES = [0.25, 0.5, 1, 1.5, 2];
  const A = {
    gameId: null, player: null,
    who: null,           // 見ているタイムライン（null = 自分。ほかはメンバーのメールアドレス、'?' は作った人が分からないもの。見るだけ）
    active: {},          // codeId -> 開始秒（トグル式コードの記録中）
    selId: null, period: '1Q',
    view: { start: 0, dur: 0 },
    raf: null, built: false, rowsCache: [],
    drag: null, lastSave: 0,
    sel: new Set(),      // 複数選択（⇧クリック・⌘A）
    pending: {},         // 「開始/終了」で記録中のクリップ（記録の ID）ごとに付けるラベル { id: Set }
    cutStart: null,      // トリミング: 「ここからトリミング」を押した位置（管理者）
    showCuts: false,     // トリミングも再生する（管理者が自分の画面で確かめるとき）
    tlh: (() => { try { return +localStorage.getItem('kfr.tlh') || 200; } catch (_) { return 200; } })(), // タイムラインの高さ
    manualView: 0, lastNow: 0, hover: null, zoomKey: null,
  };

  // ---------------------------------------------------------------- 骨組み
  // 右の欄のチーム・ラベルはたためる（高さが低い画面で「この試合のクリップ」を出すため。このMacに覚える）
  const foldState = () => { try { return JSON.parse(localStorage.getItem('kfr.anFold') || '{}'); } catch (_) { return {}; } };
  const folded = (k) => (foldState()[k] ? ' folded' : '');
  const foldBtn = (k, name) => `<button type="button" class="foldbtn" data-fold="${k}" aria-expanded="${!foldState()[k]}" title="${name}の欄をたたむ・開く" aria-label="${name}の欄をたたむ・開く">▾</button>`;
  function toggleFold(btn) {
    const k = btn.dataset.fold, st = foldState();
    st[k] = !st[k];
    try { localStorage.setItem('kfr.anFold', JSON.stringify(st)); } catch (_) {}
    btn.closest('[data-foldp]').classList.toggle('folded', st[k]);
    btn.setAttribute('aria-expanded', String(!st[k]));
  }
  /** 中の部品から、欄（カード）全体を指す。見出しは .phrow の中にあるので、すぐ上の親は欄ではない */
  const panelOf = (part) => part.closest('.panel');
  function build() {
    el.innerHTML = `
      <div class="an">
        <div class="an-main">
          <div class="an-bar">
            <select id="anGame" class="sel"></select>
            <button class="btn sm sec" id="anModeBtn" title="分析のモードと設定" aria-haspopup="menu"></button>
            <div class="seg" id="anPeriod">${PERIODS.map((p) => `<button data-p="${p}" aria-pressed="false">${p}</button>`).join('')}</div>
          </div>
          <div class="an-other hidden" id="anOtherBar"></div>
          <div class="vwrap">
            <video id="anVideo" preload="auto"></video>
            <div class="vmsg hidden" id="anMsg"></div>
            <div class="recs" id="anRecs"></div>
          </div>
          <div class="transport" id="anTr">
            <button data-t="b5" title="5秒戻る (Z)">«5</button>
            <button data-t="b1" title="1秒戻る (⇧←)">‹1</button>
            <button data-t="fb" title="1コマ戻る (,)">◁|</button>
            <button data-t="play" class="play" title="再生/停止 (Space)">▶</button>
            <button data-t="ff" title="1コマ進む (.)">|▷</button>
            <button data-t="f1" title="1秒進む (⇧→)">1›</button>
            <button data-t="f5" title="5秒進む (V)">5»</button>
            <div class="seg sm" id="anRate" title="再生の速さ">${RATES.map((r) => `<button data-r="${r}" aria-pressed="${r === 1}">${r}x</button>`).join('')}</div>
            <span class="tc" id="anTime">0:00.0 / 0:00</span>
          </div>
          <div class="tl-split" id="anSplit" title="ドラッグで映像とタイムラインの比率を変更（⌘⇧, / ⌘⇧.）"></div>
          <div class="tl-wrap" id="anTLWrap">
            <div class="tl-tools">
              <select id="anWho" class="sel sm" title="チームのメンバーのタイムラインを見る（見るだけ。自分のタイムラインに複製できます）"></select>
              <span class="muted small" id="anTLHint"></span>
              <button type="button" class="link" id="anHelp" title="キーボード操作の早見表（タイムラインの操作も書いてあります）">操作の説明（?）</button>
              <div class="hspacer"></div>
              <div class="seg sm" id="anZoom" title="タイムラインの表示範囲"><button data-z="all" class="on" aria-pressed="true">全体</button><button data-z="600" aria-pressed="false">10分</button><button data-z="120" aria-pressed="false">2分</button><button data-z="30" aria-pressed="false">30秒</button></div>
            </div>
            <div class="tl-scroll"><canvas id="anTL" role="img" aria-label="タイムライン"></canvas></div>
          </div>
        </div>
        ${window.KFR_WEB ? '<div class="hsplit an-hsplit" id="anHSplit" title="上下になぞって、映像とカードの大きさを変える（2回続けて触ると元に戻す）"></div>' : ''}
        <div class="vsplit" id="anVSplit" title="ドラッグで幅を変える（ダブルクリックで元に戻す）"></div>
        <aside class="an-side">
          <!-- 分析のモードと設定は上のモード名のボタンから（試合映像タブの「編集 ▾」からも設定は開ける。src/gamesettings.js）。トリミングは試合映像タブから -->
          <!-- 右の欄の順番: クリップ（チーム・コード）とラベルの枠 → 選択中のクリップ → この試合のクリップ（2026-12-30 本多の指定） -->
          <div class="panel an-pad${folded('codes')}" data-foldp="codes">
            <div class="an-sec">
              <div class="phrow">${foldBtn('codes', 'クリップとラベル')}<div class="ph" id="anCodesH"></div><button type="button" class="btn xs sec an-more" id="anPadMenu" aria-haspopup="menu" aria-label="ボタンの表示と編集" title="ボタンの表示と編集">⋯</button></div>
              <div class="padbar" id="anPadBar"></div>
              <div class="codegrid" id="anCodes"></div>
            </div>
            <div class="an-sec">
              <div class="ph">ラベル <small id="anLabelsH"></small><div class="hspacer"></div><label class="ck sm" id="anContCk" title="ラベルを付けたら次のクリップへ自動で進みます"><input type="checkbox" id="anCont"> 続けて登録</label></div>
              <div class="contbar hidden" id="anContBar"></div>
              <div id="anLabels"></div>
            </div>
          </div>
          <div class="panel hidden padout" id="anPadOut">ボタンは別ウィンドウに出しています<div class="hspacer"></div><button class="btn xs sec" data-padin>ここに戻す</button></div>
          <div class="panel" id="anSel"></div>
          <div class="panel grow" id="anListPanel">
            <div class="ph an-list-ph">この試合のクリップ <span class="muted small" id="anCount"></span><span id="anSitePending"></span><div class="hspacer"></div>
              <span class="muted small" id="anPriv" title="この試合で、自分が作った「自分だけ」のクリップの数です。他のメンバーの画面には出ていません"></span>
              <button class="btn xs sec hidden" id="anPub" title="この試合の、自分が作った「自分だけ」のクリップを、まとめて全員に公開します">🔒 まとめて公開</button>
              <select id="anListCode" class="sel sm"><option value="">すべて</option></select></div>
            <div class="clist" id="anList"></div>
          </div>
        </aside>
      </div>
      <div class="empty big hidden" id="anEmpty"><h3>分析する試合を選んでください</h3><p>「試合映像」タブで試合を追加し、「分析する」を押してください。</p><button class="btn" data-goto="library">試合映像へ</button>${window.KFR_PHONE ? '' : ' <button class="btn sec" data-goto="live">ライブコーディング（ベータ版）</button>'}</div>`;

    A.player = new Player($('#anVideo'), {
      getCuts: () => skipCuts(curGame(), A.showCuts),
      onCutSkip: () => A.player.showHud('✂ トリミング部分を飛ばしました', 1600),
      onError: (g) => { const m = $('#anMsg'); m.innerHTML = playErrorHtml(g); m.classList.remove('hidden'); },
    });
    const v = $('#anVideo');
    v.addEventListener('loadeddata', () => $('#anMsg').classList.add('hidden'));
    v.addEventListener('play', updatePlayBtn);
    v.addEventListener('pause', () => { updatePlayBtn(); savePos(true); });
    v.addEventListener('ratechange', updateRate);
    v.addEventListener('click', () => A.player.toggle());
    attachScrub($('.vwrap', el), { getPlayer: () => A.player });

    // コード・ラベルの欄は別ウィンドウへ移すことがあるので、探し直さずに覚えておく（src/pads.js）
    A.ui = Object.fromEntries(['anCodesH', 'anPadBar', 'anCodes', 'anPadMenu', 'anLabelsH', 'anCont', 'anContCk', 'anContBar', 'anLabels'].map((id) => [id, $('#' + id)]));
    bindEvents();
    new ResizeObserver(() => sizeCanvas()).observe($('#anTLWrap'));
    const side = A.ui.anCodes.closest('.an-side'); let padW = 0;
    new ResizeObserver(() => {
      const w = side.clientWidth; if (w === padW || KFRPads.isOut()) return; // 高さだけの変化では動かさない
      padW = w; requestAnimationFrame(() => { if (!KFRPads.isOut()) KFRPads.fit(A.ui.anCodes); });
    }).observe(side); // 右の欄の幅を変えたら、配置の大きさも合わせる
    A.built = true;
    attachSplitter($('#anVSplit'), $('#tab-analyze .an-side'), { key: 'kfr.split.anSide', dir: -1, min: 280, max: () => innerWidth - (window.KFR_WEB ? 420 : 640) });
    if (window.KFR_WEB) {
      // iPad: 縦向きでは映像とカードの上下の割合を、カードは1枚ずつ高さを変えられる（この端末に覚える。v2.1）
      attachSplitter($('#anHSplit'), $('#tab-analyze .an-main'), { key: 'kfr.split.anMainY', axis: 'y', min: 260, max: () => innerHeight - 220 });
      [['codes', panelOf(A.ui.anCodesH)], ['sel', $('#anSel')], ['list', panelOf($('#anList'))]].forEach(([k, card]) => {
        const h = document.createElement('div');
        h.className = 'hsplit card-split'; h.dataset.card = k; h.title = '上下になぞって、このカードの高さを変える（2回続けて触ると元に戻す）';
        card.after(h);
        attachSplitter(h, card, { key: 'kfr.split.anCard.' + (k === 'codes' ? 'codesPanel' : k), axis: 'y', min: 72, max: () => 1200, onResize: (v) => card.classList.toggle('sized', !!v) });
      });
    }
  }

  // ---------------------------------------------------------------- 試合読み込み
  /** auto: 画面を開いたときに選んだ試合（利用者が開いたのではないので「最近」に入れない） */
  async function load(gameId, t, auto) {
    if (!A.built) build();
    const g = game(gameId);
    if (!g) return;
    if (!auto) recentPush('games', gameId);
    if (A.gameId && A.gameId !== gameId) savePos(true);
    const changedGame = A.gameId !== gameId;
    A.gameId = gameId;
    if (changedGame) {
      A.who = null; A.active = {}; A.pending = {}; A.selId = null;
      A.period = gamePref(gameId).period || '1Q';
      A.view = { start: 0, dur: 0 }; A.viewKey = null; A.zoomKey = null; A.hover = null; // 次に描くとき、トリミングを詰めた長さに合わせる（fitView）
    }
    renderAll();
    $('#anMsg').classList.add('hidden');
    if (changedGame) A.cutStart = null;
    let at = t !== undefined ? t : (changedGame ? gamePref(gameId).lastPos || 0 : A.player.time);
    const cut = A.player.cutAt(at);
    if (cut && cut.e < g.duration - 0.2) at = cut.e; // トリミングからは始めない
    const ok = await A.player.load(gameId, at);
    if (!ok) { const m = $('#anMsg'); m.innerHTML = playErrorHtml(g); m.classList.remove('hidden'); }
  }

  function savePos(force) {
    if (!A.gameId || !A.player) return;
    const now = Date.now();
    if (!force && now - A.lastSave < 10000) return;
    A.lastSave = now;
    const g = game(A.gameId);
    if (g && Math.abs((gamePref(g.id).lastPos || 0) - A.player.time) > 1) setGamePref(g.id, { lastPos: A.player.time });
  }

  // ---------------------------------------------------------------- 描画
  function renderAll() {
    const has = !!game(A.gameId);
    $('.an', el).classList.toggle('hidden', !has);
    $('#anEmpty').classList.toggle('hidden', has);
    const gs = realGames().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    $('#anGame').innerHTML = (has ? '' : '<option value="">試合を選択</option>') +
      gs.map((g) => `<option value="${g.id}"${g.id === A.gameId ? ' selected' : ''}>${esc(g.date || '')} ${esc(g.title)}</option>`).join('');
    if (!has) { KFRPads.setUsable(false); return; }
    // 設定の画面などでモードが変わったら、前のモードの記録中は取り消して知らせる（黙って残さない）
    if (Object.keys(A.active).length && A.recMode !== mode()) {
      A.active = {}; A.pending = {}; A.recMode = mode();
      toast('分析のモードを変えたので、記録中のクリップは取り消しました', '', 6000);
    }
    $$('#anPeriod button').forEach((b) => pressBtn(b, b.dataset.p === A.period));
    $('#anPeriod').classList.toggle('hidden', mode() === 'study'); // フィルムスタディでは期を選ばない
    renderWho(); fillListFilter(); renderCodes(); renderLabels(); renderSel(); renderList(); updateRate(); updatePlayBtn(); updateZoomBtns(); renderCont();
  }

  function fillListFilter() {
    const sel = $('#anListCode'); if (!sel || document.activeElement === sel) return;
    const cur = sel.value;
    const all = gameClips();
    const used = new Set(all.map(rowKey));
    const nUnlabeled = all.filter((c) => !(c.labels && c.labels.length)).length;
    const opts = rows().filter((r) => used.has(r.id) || r.id.startsWith('team:'));
    sel.innerHTML = '<option value="">すべて</option>' +
      (nUnlabeled ? `<option value="__unlabeled">ラベルなしのみ（${nUnlabeled}本）</option>` : '') +
      opts.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('');
    sel.value = (cur === '__unlabeled' && nUnlabeled) || opts.some((r) => r.id === cur) ? cur : '';
  }

  // ---- タイムラインは各自のもの（ver2。決まりは src/merge.js の timelineClips・データ仕様書 5.9）
  const meLc = () => lc(S.me);
  /** 今見ているタイムラインの人（自分なら自分のメール） */
  const viewWho = () => A.who || meLc();
  const viewingMine = () => !A.who || A.who === meLc();
  /** 自分のタイムラインのクリップか（自分が作ったもの） */
  const isMine = (c) => !!c && KFRMerge.timelineOwner(c) === meLc();
  /** 今見ているタイムラインのクリップ（タイムライン・「この試合のクリップ」・キー操作で使う） */
  const gameClips = () => KFRMerge.timelineClips(S.db.clips, A.gameId, viewWho());
  /** 自分のタイムラインのクリップ（コードボタンの本数など） */
  const myClips = () => KFRMerge.timelineClips(S.db.clips, A.gameId, meLc());
  const whoName = (w) => (w === KFRMerge.UNKNOWN_OWNER ? '作った人が分からないもの' : w === meLc() ? '自分' : `${userName(w)}さん`);
  /** タイムラインの横のプルダウン（自分・この試合にクリップがあるメンバー） */
  function renderWho() {
    const sel = $('#anWho'); if (!sel) return;
    const owners = KFRMerge.timelineOwners(S.db.clips, A.gameId);
    const me = meLc();
    const others = Object.keys(owners).filter((w) => w !== me).sort((a, b) => (a === KFRMerge.UNKNOWN_OWNER) - (b === KFRMerge.UNKNOWN_OWNER) || whoName(a).localeCompare(whoName(b), 'ja'));
    if (A.who && A.who !== me && !others.includes(A.who)) others.push(A.who);
    if (document.activeElement !== sel) {
      sel.innerHTML = `<option value="">自分のタイムライン（${owners[me] || 0}本）</option>` +
        (others.length ? `<optgroup label="メンバーのタイムライン（見るだけ）">${others.map((w) => `<option value="${esc(w)}"${w === A.who ? ' selected' : ''}>${esc(whoName(w))}（${owners[w] || 0}本）</option>`).join('')}</optgroup>` : '');
      sel.value = viewingMine() ? '' : A.who;
    }
    sel.classList.toggle('other', !viewingMine());
    const h = $('#anTLHint');
    if (h) {
      // 操作の説明は初回だけ出す（覚えた人の画面をうるさくしない）。あとは「操作の説明（?）」の早見表で見る
      let seen = false; try { seen = localStorage.getItem('kfr.anHintSeen') === '1'; } catch (_) {}
      h.innerHTML = !viewingMine()
        ? esc(`${whoName(A.who)}のタイムラインです（見るだけ）。クリップを選んで「自分のタイムラインに複製」できます`)
        : seen ? '' : `${window.KFR_WEB && matchMedia('(pointer: coarse)').matches ? 'タイムライン: 指で横になぞる: 表示を移動／2本指でつまむ: 拡大縮小' : 'タイムライン: 2本指で横: 表示を移動／縦・ピンチ: 拡大縮小／⇧クリック: 複数選択'} <button type="button" class="link" data-hintok>分かった</button>`;
    }
    $('#anTLWrap').classList.toggle('other', !viewingMine());
    const ob = $('#anOtherBar');
    if (ob) {
      ob.classList.toggle('hidden', viewingMine());
      if (!viewingMine()) ob.innerHTML = `<span><b>${esc(whoName(A.who))}</b> のタイムラインを表示中（見るだけ）</span><button type="button" class="btn xs sec" data-backmine>自分のタイムラインに戻る</button>`;
    }
  }
  /** 見るタイムラインを替える（null = 自分） */
  function setWho(w) {
    w = w && w !== meLc() ? w : null;
    if (A.who === w) return;
    A.who = w;
    A.sel = new Set(); A.selId = null;
    renderWho(); fillListFilter(); renderLabels(); renderSel(); renderList(); sizeCanvas();
  }
  /** 他の人のタイムラインを見ているときに、記録の操作をしたら自分のタイムラインに戻す */
  function backToMine() {
    if (viewingMine()) return;
    setWho(null);
    toast('自分のタイムラインに戻しました（印は自分のタイムラインに付きます）');
  }
  const readOnlyToast = () => toast('他の人のタイムラインは見るだけです。「自分のタイムラインに複製」すると編集できます', 'err', 5000);
  /** 他の人の印を自分のタイムラインに複製する */
  function copyToMine(ids) {
    const srcs = ids.map((id) => get('clips', id)).filter((c) => c && !isMine(c));
    const mine = myClips();
    const fresh = srcs.filter((c) => !mine.some((m) => m.copiedFrom === c.id));
    const skip = srcs.length - fresh.length;
    if (!fresh.length) return toast(skip ? 'もう自分のタイムラインに複製してあります' : '複製するクリップを選んでください');
    const now = Date.now();
    const out = put('clips', fresh.map((c) => KFRMerge.copyForTimeline(c, { id: rid(), visibility: defaultVisibility('clips'), now, coach: isCoach() })));
    renderWho();
    undoToast(`${out.length}本を自分のタイムラインに複製しました${skip ? `（${skip}本はもう複製してあります）` : ''}。上のプルダウンの「自分のタイムライン」で編集できます`);
  }
  const curGame = () => game(A.gameId);
  const mode = () => gameMode(curGame());
  /** 今のモードで使うコードボタン（フィルムスタディはチームのボタンなので空） */
  const activeCodes = () => (mode() === 'study' ? [] : listCodes(gameList(curGame())));
  /** フィルムスタディのチームボタンの作り方（ボタンごと。試合に保存してチームで共有） */
  function studyHow(side) {
    const g = curGame() || {}, p = gamePref(A.gameId);
    return { how: g['studyHow' + side] || p.studyHow || 'toggle', pre: g['studyPre' + side] ?? p.studyPre ?? 8, post: g['studyPost' + side] ?? p.studyPost ?? 4 };
  }
  /** タイムラインの行・一覧の絞り込みで使うキー（チームのクリップは team:A / team:B） */
  const rowKey = (c) => (c.side && !code(c.codeId) ? 'team:' + c.side : code(c.codeId) ? c.codeId : '');
  function activeInfo(id) {
    if (id.startsWith('team:')) { const side = id.slice(5); return { name: studyTeams(curGame())[side], color: sideColor(curGame(), side) }; }
    const c = code(id); return c ? { name: c.name, color: c.color } : null;
  }
  /** レーンの編集で選んだチームを、この試合のチームA / Bにする */
  function chooseTeam(which, id) {
    const g = curGame(); if (!g) return;
    const t = teamById(id);
    const n = S.db.clips.filter((c) => c.gameId === g.id && (which === 'scoutTeam' ? c.mode === 'scout' && !c.team : c.side === (which === 'teamA' ? 'A' : 'B'))).length;
    put('games', { id: g.id, [which + 'Id']: id || '', [which]: t ? t.name : '' });
    if (n) toast(`この試合のクリップ ${n}本のチームを「${t ? t.name : '未設定'}」にしました`);
    renderAll();
  }

  async function setMode(m) {
    const g = curGame(); if (!g || mode() === m) return;
    const cancel = Object.keys(A.active).length > 0;
    if (cancel && !(await confirmBox(`記録中のクリップ（${Object.keys(A.active).length}本）があります`, 'モードを切り替えると、記録中のクリップは取り消されます。このまま切り替えますか？', '取り消して切り替える'))) return;
    if (!setGameMode(g.id, m)) return; // 試合の設定の画面と同じ処理（src/gamesettings.js）
    if (cancel) { A.active = {}; A.pending = {}; }
    toast(cancel ? '記録中のクリップは取り消しました' : `「${MODES[m]}」にしました`);
    renderAll();
  }

  /** 上のモード名のボタン: 分析のモードを選ぶ・ライブコーディング・試合の設定（2026-12-30 本多の指定）。選手にはライブコーディングだけ */
  async function modeMenu(btn) {
    btn.blur();
    const g = curGame(); if (!g) return;
    const cur = mode(), player = S.role === 'player';
    const live = window.KFR_PHONE ? [] : [{ label: 'ライブコーディング（ベータ版）', value: 'live' }];
    const v = await popMenu(btn, player ? live : [{ head: '分析のモード' },
      ...Object.entries(MODES).map(([k, n]) => ({ label: n, value: 'mode:' + k, checked: k === cur })),
      ...live, { sep: true }, { label: 'チーム・コードリストなどの設定…', value: 'settings' }]);
    if (v === 'live') return setTab('live');
    if (v === 'settings') return openGameSettings(g.id, { section: 'analysis' }).then(() => { if (S.tab === 'analyze') renderAll(); });
    if (v) setMode(v.slice(5));
  }

  /** 右の欄の「⋯」: ボタンの並び・ラベルやコードの編集・別ウィンドウ */
  async function padMenu(btn) {
    btn.blur();
    const g = curGame(); if (!g) return;
    const edit = [...(isCoach() ? [{ label: 'ラベルを編集…', value: 'labels' }] : []), ...(isCoach() && mode() !== 'study' ? [{ label: 'コードを編集…', value: 'codes' }] : [])];
    const v = await popMenu(btn, [...KFRPads.menuItems(g), ...(edit.length ? [{ head: '編集' }, ...edit] : []),
      ...(KFRPads.canOut() ? [{ sep: true }, { label: '別ウィンドウで開く', value: 'out' }] : [])]);
    if (v === null) return;
    if (v.startsWith('pick:')) { KFRPads.pick(g, v.slice(5)); renderCodes(); renderLabels(); return; }
    if (v === 'new' || v === 'edit') return editPad(v === 'edit');
    if (v === 'labels') return editLabels();
    if (v === 'codes') return S.views.settings.open('lists', 'codes'); // 設定の「コードリスト」の所へ
    if (v === 'out') padOut();
  }
  async function editPad(current) {
    const p = current ? KFRPads.current(curGame()) : null;
    if (current && !p) return;
    A.barHTML = '';
    if (!(await KFRPads.edit(curGame(), p ? p.id : undefined))) renderCodes();
  }

  /** 別ウィンドウの上の帯を最新の状態にそろえる */
  function syncPadStatus() {
    const g = curGame(); if (!g) return;
    const recIds = Object.keys(A.active);
    const recNames = recIds.map((id) => (activeInfo(id) || {}).name).filter(Boolean);
    const c = get('clips', A.selId);
    const selText = A.sel.size > 1 ? `選択中: ${A.sel.size}本` : c ? `選択中: ${clipTitle(c)}` : 'クリップ未選択';
    KFRPads.status(gameLabel(g), recIds.length, { recNames, selText });
  }

  /** 押して作る方法（見出しの横の一文。ボタンごとの詳しい作り方は title） */
  function howNote(hows) {
    const t = hows.includes('toggle'), w = hows.includes('window');
    return t && w ? '押して作成（開始と終了を押すボタンもあります）' : t ? '押して開始、もう一度押して終了' : w ? '押して作成' : '';
  }

  function renderCodes() {
    const g = curGame();
    if (!g) return;
    const counts = {};
    for (const c of myClips()) { const k = rowKey(c); counts[k] = (counts[k] || 0) + 1; }
    const bar = KFRPads.barHTML(g);
    if (A.barHTML !== bar) { A.barHTML = bar; A.ui.anPadBar.innerHTML = bar; } // 選んでいる途中の欄を作り直さない
    KFRPads.setUsable(S.tab === 'analyze');
    syncPadStatus();
    A.ui.anPadMenu.classList.toggle('hidden', KFRPads.isOut()); // メニューは分析の画面にしか出せないので、別ウィンドウでは上の欄を使う
    $('#anModeBtn').textContent = `${MODES[mode()]} ▾`;
    $('#anModeBtn').classList.toggle('hidden', S.role === 'player' && !!window.KFR_PHONE); // メニューに出すものがない
    const pad = KFRPads.current(g);
    A.ui.anCodes.classList.toggle('haspad', !!pad);
    const study = mode() === 'study';
    const head = (team, hows) => {
      const note = [team, howNote(hows)].filter(Boolean).join(' ・ ');
      A.ui.anCodesH.innerHTML = `クリップ <small title="${esc(note)}">${esc(note)}</small>`;
    };
    // チームもコードも同じ1行のボタン（色の点・名前・記録中・キー）。本数と作り方は title に（2026-12-30 本多の指定）
    const button = ({ attr, id, name, color, key, detail, team }) => {
      const rec = A.active[id] !== undefined;
      const title = `${name}：${rec ? '記録中。もう一度押して終了' : detail}${counts[id] ? `（この試合で自分が作った ${counts[id]}本）` : ''}`;
      return `<button class="code${team ? ' team' : ''}${rec ? ' rec' : ''}" ${attr} aria-pressed="${rec}" style="--c:${esc(color)}" title="${esc(title)}"><i class="cdot"></i><span class="cn">${esc(name)}</span>${rec ? '<span class="recl">● 押して終了</span>' : ''}${key ? `<kbd>${esc(key)}</kbd>` : ''}</button>`;
    };
    if (study) {
      const t = studyTeams(g);
      head('', ['A', 'B'].map((side) => studyHow(side).how));
      if (!pad) A.ui.anCodes.innerHTML = ['A', 'B'].map((side) => {
        const sh = studyHow(side);
        return button({ attr: `data-team="${side}"`, id: 'team:' + side, name: t[side], color: sideColor(g, side), key: side === 'A' ? '1' : '2', team: true,
          detail: sh.how === 'toggle' ? '押して開始・もう一度押して終了' : `押して作成（押した位置の${sh.pre}秒前〜${sh.post}秒後）` });
      }).join('');
    } else {
      const cs = activeCodes();
      head(mode() === 'scout' ? gameTeamName(g, 'scoutTeam') : '', cs.map((c) => (c.mode === 'toggle' ? 'toggle' : 'window')));
      if (!pad) A.ui.anCodes.innerHTML = cs.map((c) => button({ attr: `data-code="${c.id}"`, id: c.id, name: c.name, color: c.color, key: c.key ? c.key.toUpperCase() : '',
        detail: c.mode === 'toggle' ? '押して開始・もう一度押して終了' : `押して作成（押した位置の${c.pre}秒前〜${c.post}秒後）` })).join('')
        || '<p class="muted small">このコードリストにはコードがありません。「設定」タブの「コードリスト」で追加してください。</p>';
    }
    if (pad) { // 作った配置: コードとラベルのボタンを1枚に描く
      const c = get('clips', A.selId), rec = recording();
      const note = rec ? `<div class="recnote">● 記録中のクリップに付けるラベル（終了を押すと付きます）${Object.keys(A.active).length > 1 ? '。記録中のクリップが複数あるので、全部に付きます' : ''}</div>` : '';
      KFRPads.paint(A.ui.anCodes, note + KFRPads.gridHTML(g, pad, { counts, rec: new Set(Object.keys(A.active)), on: rec ? pendingUnion() : new Set(c ? c.labels || [] : []), can: rec || isMine(c) }));
    }
    renderRecs();
  }

  function renderRecs() {
    const ids = Object.keys(A.active);
    $('#anRecs').innerHTML = ids.map((id) => {
      const c = activeInfo(id);
      if (!c) return '';
      const pNames = [...(A.pending[id] || [])].map((lid) => (label(lid) || {}).name).filter(Boolean);
      const pText = formatRecPending(pNames);
      return `<span style="--c:${esc(c.color)}">● ${esc(c.name)} <b data-recsince="${esc(id)}"></b>${pText ? `<em class="rec-lbls" title="終了すると付くラベル: ${esc(pNames.join('・'))}">🏷 ${esc(pText)}</em>` : ''}<button type="button" class="rec-stop" data-recstop="${esc(id)}" title="ここで記録を終了してクリップを作成" aria-label="${esc(c.name)}の記録を終了してクリップを作成">■ 終了</button><button type="button" class="rec-x" data-reccancel="${esc(id)}" title="この記録を取り消す（クリップを作りません）" aria-label="${esc(c.name)}の記録を取り消す">×</button></span>`;
    }).join('');
  }
  function finishRec(id) {
    if (!(id in A.active)) return;
    endRec(id, A.player.time);
    renderCodes(); renderLabels();
  }
  function cancelRec(id) {
    if (!(id in A.active)) return;
    const c = activeInfo(id);
    delete A.active[id];
    delete A.pending[id];
    renderCodes(); renderLabels();
    toast(`「${c ? c.name : '記録'}」の記録を取り消しました`);
  }

  const recording = () => Object.keys(A.active).length > 0;
  /** 記録中のどれかに付いているラベル（ボタンの表示用） */
  const pendingUnion = () => new Set(Object.keys(A.active).flatMap((id) => [...(A.pending[id] || [])]));
  /** この試合で使うラベル（ラベルセット） */
  const activeLabels = () => setLabels(gameLabelSet(curGame()));
  // ラベルが多いと下の欄が押し出されるので、20個以上ならまとまりごとに折りたためる（この端末に覚える）
  const LG_KEY = 'kfr.lgClosed';
  const closedGroups = () => { try { return new Set(JSON.parse(localStorage.getItem(LG_KEY) || '[]')); } catch (_) { return new Set(); } };
  function foldGroup(id) {
    const s = closedGroups(); if (!s.delete(id)) s.add(id);
    try { localStorage.setItem(LG_KEY, JSON.stringify([...s])); } catch (_) {}
    renderLabels();
  }
  function renderLabels() {
    const rec = recording();
    const c = get('clips', A.selId);
    const have = rec ? pendingUnion() : new Set(c ? c.labels || [] : []);
    const sid = gameLabelSet(curGame());
    const blocks = setGroups(sid).map((g) => [g, S.db.labels.filter((l) => l.groupId === g.id).sort(byOrder)]);
    const loose = sid === DEFAULT_LSET ? S.db.labels.filter((l) => !get('labelGroups', l.groupId)).sort(byOrder) : [];
    if (loose.length) blocks.push([{ name: 'その他', color: NO_COLOR }, loose]);
    const can = rec || isMine(c); // 他の人のタイムラインのクリップには付けられない（見るだけ）
    const hasPad = !!KFRPads.current(curGame());
    if (rec && !hasPad) renderRecs();
    // ラベルのボタンはいつも全部出す。付けられないときは押せないまま、理由を一文で（2026-12-30 本多の指定）
    A.ui.anLabelsH.textContent = can ? (labelSets().length > 1 ? labelSetName(sid) : '') : c ? '他の人のクリップには付けられません' : `${mode() === 'study' ? 'チーム' : 'コード'}を押すか、クリップを選ぶと付けられます`;
    // 「続けて登録」は、働くとき（記録中でなく、自分のクリップを1本選んでいる）だけ出す
    const cont = !rec && isMine(c) && A.sel.size <= 1;
    A.ui.anContCk.classList.toggle('hidden', !cont);
    A.ui.anContBar.classList.toggle('off', !cont);
    // 作った配置ではラベルのボタンは配置の中。見出し（付けられない理由・続けて登録）は残す
    if (hasPad) { A.ui.anLabels.innerHTML = ''; return renderCodes(); }
    const fold = blocks.reduce((n, [, ls]) => n + ls.length, 0) >= 20;
    const closed = closedGroups();
    const gid = (g) => g.id || 'loose';
    const shut = (g) => fold && closed.has(gid(g));
    const head = (g, ls) => {
      const sub = g.exclusive ? '<small>どれか1つ</small>' : '';
      if (!fold) return `<div class="lgh">${esc(g.name)}${sub}</div>`;
      const on = ls.filter((l) => have.has(l.id)).length;
      return `<button type="button" class="lgh lgfold" data-lgfold="${esc(gid(g))}" aria-expanded="${!shut(g)}">${shut(g) ? '▸' : '▾'} ${esc(g.name)}${sub}${shut(g) ? `<small>${ls.length}個${on ? `（付いている ${on}）` : ''}</small>` : ''}</button>`;
    };
    A.ui.anLabels.innerHTML = (rec ? `<div class="recnote">● 記録中のクリップに付けるラベル（終了を押すと付きます）${Object.keys(A.active).length > 1 ? '。記録中のクリップが複数あるので、全部に付きます' : ''}</div>` : '') + (blocks.filter(([, ls]) => ls.length).map(([g, ls]) => `
      <div class="lgrp${shut(g) ? ' closed' : ''}">${head(g, ls)}
        <div class="lbtns">${ls.map((l) => `<button class="lbl${have.has(l.id) ? ' on' : ''}" data-label="${l.id}" aria-pressed="${have.has(l.id)}" style="--c:${esc(g.color || NO_COLOR)}" ${can ? '' : 'disabled'}>${esc(l.name)}${l.key ? (playerKeyUse(l.key) ? `<kbd class="clash" title="このキー（${esc(l.key.toUpperCase())}）は映像の操作「${esc(playerKeyUse(l.key))}」に使われているので、キーでは付けられません。「設定」タブでラベルのキーを変えてください">${esc(l.key.toUpperCase())}!</kbd>` : ['1', '2'].includes(l.key.toLowerCase()) ? `<kbd class="clash" title="このキー（${esc(l.key.toUpperCase())}）はフィルムスタディのチームボタンと同じです。ラベルが優先され、チームボタンはキーで押せなくなります">${esc(l.key.toUpperCase())}!</kbd>` : `<kbd>${esc(l.key.toUpperCase())}</kbd>`) : ''}</button>`).join('')}</div>
      </div>`).join('') || (isCoach() ? '<p class="muted small">このラベルセットにはラベルがありません。「⋯」の「ラベルを編集…」で追加できます。</p>' : '<p class="muted small">このラベルセットにはラベルがありません。</p>'));
  }
  /** 記録が終わったクリップに付けるラベルを取り出す（その記録の分だけ） */
  function takePending(id) {
    const ls = [...(A.pending[id] || [])];
    delete A.pending[id];
    return ls;
  }

  /** 選択中クリップのコード（またはチーム）の選び直し */
  function selCode(c) {
    const parts = [];
    if (mode() === 'study' || c.side) {
      const t = studyTeams(curGame());
      parts.push(`<select class="sel sm" data-f="side" aria-label="チーム"><option value="">（チームなし）</option>${['A', 'B'].map((x) => `<option value="${x}"${c.side === x ? ' selected' : ''}>${esc(t[x])}</option>`).join('')}</select>`);
    }
    if (mode() !== 'study' || c.codeId) {
      const cs = activeCodes();
      const extra = c.codeId && code(c.codeId) && !cs.some((x) => x.id === c.codeId) ? [code(c.codeId)] : [];
      parts.push(`<select class="sel sm" data-f="codeId" aria-label="コード"><option value="">（コードなし）</option>${[...cs, ...extra].map((x) => `<option value="${x.id}"${x.id === c.codeId ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`);
    }
    return parts.join('');
  }

  /** 前・次ボタンでたどるクリップの並び（絞り込み中で選択クリップが含まれればその並び） */
  function navList() {
    const f = $('#anListCode') ? $('#anListCode').value : '';
    const filtered = filterGameClips(gameClips(), f, rowKey);
    return filtered.some((x) => x.id === A.selId) ? filtered : gameClips();
  }

  function renderSel() {
    const box = $('#anSel');
    for (const id of [...A.sel]) if (!get('clips', id)) A.sel.delete(id);
    box.classList.remove('unusable');
    syncPadStatus();
    if (A.sel.size > 1) {
      const ids = [...A.sel];
      const dur = ids.reduce((t, id) => { const c = get('clips', id); return t + (c ? c.end - c.start : 0); }, 0);
      if (!viewingMine()) {
        box.innerHTML = `<div class="ph">${ids.length}本を選択中<small>${esc(whoName(A.who))}のタイムライン ・ 合計 ${fmtTime(dur)}</small><div class="hspacer"></div><button class="link" data-s="none">選択解除 (Esc)</button></div>
          <div class="selacts wrap">
            <button class="btn sm sec" data-s="copymany" title="選んだクリップを自分のタイムラインに複製します">自分のタイムラインに複製</button>
            <button class="btn sm sec" data-s="addmany" title="⌘⌥V でプレイリストへ">${addClipsLabel()}</button>
          </div>
          <p class="muted small">他の人のタイムラインは見るだけです。⌘A で全部を選んでまとめて複製できます。</p>`;
        return;
      }
      box.innerHTML = `<div class="ph">${ids.length}本を選択中<small>合計 ${fmtTime(dur)}</small><div class="hspacer"></div><button class="link" data-s="none">選択解除 (Esc)</button></div>
        <div class="selacts wrap">
          <button class="btn sm sec" data-s="addmany" title="⌘⌥V でプレイリストへ">${addClipsLabel()}</button>
          <button class="btn sm sec" data-s="labelsmany" title="⌘E">ラベルをまとめて編集</button>
          <div class="hspacer"></div>
          <button class="btn sm danger" data-s="delmany" title="Delete キーでも削除できます">削除</button>
        </div>
        <p class="muted small">タイムラインや一覧を ⇧クリック（または ⌘クリック）で追加・解除、⌘A で全部を選択できます。</p>`;
      return;
    }
    const c = get('clips', A.selId);
    const navHtmlFor = (clip) => {
      const list = navList(), idx = list.findIndex((x) => x.id === clip.id);
      return list.length > 1 && idx >= 0
        ? `<span class="an-nav"><button type="button" data-s="prev" title="前のクリップへ"${idx <= 0 ? ' disabled' : ''} aria-label="前のクリップへ">‹</button><small>${idx + 1}/${list.length}</small><button type="button" data-s="next" title="次のクリップへ"${idx >= list.length - 1 ? ' disabled' : ''} aria-label="次のクリップへ">›</button></span>`
        : '';
    };
    if (c && !isMine(c)) { // 他の人のタイムラインのクリップ: 見るだけ。複製できる
      const ls0 = (c.labels || []).map(label).filter(Boolean);
      const cd = code(c.codeId);
      const what = [c.side ? studyTeams(curGame())[c.side] : '', cd ? cd.name : '', c.period || ''].filter(Boolean).join(' ・ ');
      const done = myClips().some((m) => m.copiedFrom === c.id);
      box.innerHTML = `
        <div class="ph">選択中のクリップ<small>${esc(whoName(KFRMerge.timelineOwner(c)))}のタイムライン ・ ${esc(fmtDur(c.end - c.start))}</small><div class="hspacer"></div>${navHtmlFor(c)}<button class="link" data-s="play" title="P キーでも再生できます">▶ 再生</button></div>
        <div class="selro"><b>${esc(clipTitle(c))} ${pubBadge('clip', c)}</b>${what ? `<small>${esc(what)}</small>` : ''}</div>
        ${c.note ? `<p class="selnote">${esc(c.note)}</p>` : ''}
        ${ls0.length ? `<div class="chips">${ls0.map((l) => `<span class="chip ro">${esc(l.name)}</span>`).join('')}</div>` : ''}
        <div class="selacts">
          <button class="btn sm sec" data-s="copy" title="このクリップを自分のタイムラインに複製します（自分のものとして編集できます）"${done ? ' disabled' : ''}>${done ? '✓ 複製済み' : '自分のタイムラインに複製'}</button>
          <button class="btn sm sec" data-s="add" title="⌘⌥V でプレイリストへ">${addClipsLabel()}</button>
        </div>
        <p class="muted small">他の人のタイムラインは見るだけです（ラベル・名前・削除は変えられません）。</p>`;
      return;
    }
    if (!c) { // 選んでいないときは、見出し1行と使える条件だけ
      box.classList.add('unusable');
      box.innerHTML = '<div class="ph">選択中のクリップ<small>クリップを選ぶと編集できます</small></div>';
      return;
    }
    const ls = (c.labels || []).map(label).filter(Boolean);
    const nMarks = KFRMarks.marksIn(c).length;
    const more = [isCoach() ? `<button class="btn sm sec" data-s="marks" title="映像を止める場面に、止める印のコメントや矢印を置きます">止める印・描画${nMarks ? `<small class="an-nmark" title="印の数">${nMarks}</small>` : ''}</button>` : ''].join('');
    box.innerHTML = `
      <div class="ph">選択中のクリップ<small>${esc(fmtDur(c.end - c.start))}</small><div class="hspacer"></div>${navHtmlFor(c)}<button class="link" data-s="play" title="P キーでも再生できます">▶ 再生</button></div>
      <input type="text" class="inp" data-f="title" value="${esc(c.title || '')}" placeholder="${esc(clipTitle({ ...c, title: '' }))}" aria-label="クリップの名前">
      <div class="selrow">
        ${selCode(c)}
        ${c.createdBy === S.me ? `<select class="sel sm" data-f="visibility" aria-label="公開範囲" title="${esc(visHelp(c.visibility || 'all'))}">${Object.entries(VIS).map(([k, n]) => `<option value="${k}"${(c.visibility || 'all') === k ? ' selected' : ''}>${k === 'private' ? '🔒 ' : ''}${n}</option>`).join('')}</select>` : ''}
        <select class="sel sm${mode() === 'study' && !c.period ? ' hidden' : ''}" data-f="period" title="期" aria-label="期">${['', ...PERIODS].map((p) => `<option value="${p}"${(c.period || '') === p ? ' selected' : ''}>${p || '期なし'}</option>`).join('')}</select>
      </div>
      <div class="rng"><span>開始</span><button type="button" data-s="s-" title="開始を0.5秒前へ">−0.5</button><button type="button" class="rng-t" data-s="seekS" title="この開始位置へ映像を移動">${fmtTime(c.start, true)}</button><button type="button" data-s="s+" title="開始を0.5秒後ろへ">+0.5</button><button type="button" class="link" data-s="sNow" title="今の再生位置を開始にする（⇧I）">今の位置</button></div>
      <div class="rng"><span>終了</span><button type="button" data-s="e-" title="終了を0.5秒前へ">−0.5</button><button type="button" class="rng-t" data-s="seekE" title="この終了位置へ映像を移動">${fmtTime(c.end, true)}</button><button type="button" data-s="e+" title="終了を0.5秒後ろへ">+0.5</button><button type="button" class="link" data-s="eNow" title="今の再生位置を終了にする（⇧O）">今の位置</button></div>
      <textarea class="inp" data-f="note" rows="2" placeholder="キャプション（コーチのポイント。プレイリストで再生すると映像に小さい文字で出ます）" aria-label="キャプション">${esc(c.note || '')}</textarea>
      <div class="chips">${ls.map((l) => `<span class="chip">${esc(l.name)}<button data-unlabel="${l.id}" aria-label="${esc(l.name)}を外す">×</button></span>`).join('')}<button class="link" data-s="labels" title="⌘E">＋ ラベルを編集</button></div>
      <div class="selacts wrap">
        ${more}
        <button class="btn sm sec" data-s="add" title="⌘⌥V でプレイリストへ">${addClipsLabel()}</button>
        <div class="hspacer"></div>
        <button class="btn sm danger" data-s="del" title="Delete キーでも削除できます（⌘Z で元に戻せます）">削除</button>
      </div>`;
  }

  /** 選んでいるクリップを読み上げの文に。いくつも選んでいれば本数 */
  function selText() {
    if (A.sel.size > 1) return `${A.sel.size}本を選択中`;
    const list = gameClips(), i = list.findIndex((c) => c.id === A.selId), c = list[i];
    return c ? spokenClip({ i, n: list.length, title: clipTitle(c), team: clipTeam(c) || '', period: c.period || '', start: c.start, end: c.end }) : '';
  }
  const tellTimeline = () => { const cv = $('#anTL'); if (cv) cv.setAttribute('aria-label', spokenTimeline({ who: viewingMine() ? '自分' : whoName(A.who), n: gameClips().length, sel: selText() })); };

  function renderList() {
    tellTimeline();
    const f = $('#anListCode').value;
    const all = gameClips();
    const total = all.length;
    const list = filterGameClips(all, f, rowKey);
    const panel = $('#anListPanel');
    if (panel) panel.classList.toggle('is-empty', total === 0);
    $('#anListCode').classList.toggle('hidden', total === 0);
    const countStr = f ? `${list.length} / ${total}本` : `${total}本`;
    $('#anCount').textContent = viewingMine() ? countStr : `${whoName(A.who)} ・ ${countStr}`;
    const nPriv = myClips().filter(isPrivate).length; // ほかの人のタイムラインを見ている間も、自分の分を出す
    $('#anPriv').textContent = `🔒 自分だけ ${nPriv}本`;
    $('#anPub').classList.toggle('hidden', !nPriv);
    $('#anPub').textContent = `${nPriv}本を公開`;
    $('#anSitePending').innerHTML = sitePendingHtml();
    const otherTotal = S.db.clips.length;
    const emptyMine = `<div class="an-list-empty"><p class="muted small">まだこの試合のクリップはありません。映像を再生しながら${mode() === 'study' ? 'チームのボタン（1・2キー）' : 'コードボタン（またはキー）'}を押すと作れます。</p>${otherTotal ? `<button type="button" class="btn xs sec" data-goto="clips">ほかの試合のクリップを見る（全${otherTotal}本）</button>` : ''}</div>`;
    const emptyHtml = total > 0
      ? '<div class="an-list-empty"><p class="muted small">この条件のクリップはありません。</p><button type="button" class="link" data-an-allcode>すべて表示に戻す</button></div>'
      : viewingMine() ? emptyMine : '<p class="muted small pad">このタイムラインには、見られるクリップがありません。</p>';
    $('#anList').innerHTML = list.map((c) => `<div class="crow${A.sel.has(c.id) || c.id === A.selId ? ' on' : ''}" data-cid="${c.id}">
        <i class="dot" style="background:${esc(clipColor(c))}"></i>
        <div class="ct"><div>${esc(clipTitle(c))} ${pubBadge('clip', c, { compact: true })}</div><small>${clipTeam(c) && !c.side ? esc(clipTeam(c)) + ' ・ ' : ''}${c.period ? esc(c.period) + ' ・ ' : ''}${fmtTime(c.start)} ・ ${fmtDur(c.end - c.start)}${c.note ? ' ・ 📝' : ''}</small></div>
      </div>`).join('') || emptyHtml;
  }

  /** この試合の、自分の「自分だけ」のクリップをまとめて全員に公開する（v2.1。公開し忘れを防ぐ） */
  async function publishMine() {
    const ids = myClips().filter(isPrivate).map((c) => c.id);
    if (!ids.length) return;
    if (!(await confirmBox(`この試合の ${ids.length}本を全員に公開しますか？`, '自分が作った「自分だけ」のクリップが、チームの全員のクリップタブに出るようになります。', '全員に公開する', ''))) return;
    put('clips', ids.map((id) => ({ id, visibility: 'all' })));
    const step = HISTORY.commit();
    toast(`${ids.length}本を全員に公開しました`, 'ok', 8000, ['元に戻す', () => runHistory(true, step)]);
  }

  function updatePlayBtn() { const b = $('[data-t="play"]', el); if (b) b.textContent = A.player && !A.player.paused ? '❚❚' : '▶'; }
  function updateRate() { const r = A.player ? A.player.v.playbackRate : 1; $$('#anRate button').forEach((b) => pressBtn(b, +b.dataset.r === r)); }
  function updateZoomBtns() {
    const g = game(A.gameId);
    const key = g ? activeZoomKey(A.view.dur, tlDur(g)) : 'all';
    if (A.zoomKey === key) return;
    A.zoomKey = key;
    $$('#anZoom button').forEach((b) => pressBtn(b, b.dataset.z === key));
  }

  // ---------------------------------------------------------------- タイムライン
  const GUT = 128, RULER = 22, ROW = 18;
  function rows() {
    const used = new Set(gameClips().map(rowKey));
    for (const id of Object.keys(A.active)) used.add(id);
    const r = [];
    const study = mode() === 'study';
    const t = studyTeams(curGame());
    for (const side of ['A', 'B']) if (study || used.has('team:' + side)) r.push({ id: 'team:' + side, name: t[side], color: sideColor(curGame(), side) });
    const cs = activeCodes();
    const inList = new Set(cs.map((c) => c.id));
    for (const c of cs) if (used.has(c.id)) r.push({ id: c.id, name: c.name, color: c.color });
    for (const c of sorted('codes')) if (!inList.has(c.id) && used.has(c.id)) r.push({ id: c.id, name: c.name, color: c.color });
    if (used.has('')) r.push({ id: '', name: '（コードなし）', color: NO_COLOR });
    return r;
  }
  /** タイムラインの色（テーマに合わせる） */
  const TLC = { rev: -1 };
  function tlColors() {
    if (TLC.rev === S.themeRev) return TLC;
    Object.assign(TLC, { rev: S.themeRev, bg: cssVar('--bg2'), ruler: cssVar('--field'), line: cssVar('--line'), line2: cssVar('--line2'), muted: cssVar('--muted'), text: cssVar('--text'), text2: cssVar('--text2'), gutter: cssVar('--panel'), stripe: cssVar('--soft'),
      cut: document.documentElement.dataset.theme === 'light' ? 'rgba(60,60,70,.22)' : 'rgba(0,0,0,.5)', cutLine: 'rgba(140,140,150,.35)' });
    return TLC;
  }
  function sizeCanvas() {
    const cv = $('#anTL'); if (!cv) return;
    const wrap = cv.parentElement;
    const rs = rows();
    const h = Math.max(A.tlh, RULER + Math.max(rs.length, 3) * ROW + 8);
    wrap.style.height = A.tlh + 'px';
    const w = wrap.clientWidth;
    const dpr = devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      cv.style.width = w + 'px'; cv.style.height = h + 'px';
    }
  }
  // タイムラインは既定で、トリミングした部分を詰めて表示する（「トリミングした部分も表示する」のときだけ全部出す）。
  // A.view は「表示の時間」（詰めた後の秒）。toD: 映像の秒 → 表示の秒、toR: 表示の秒 → 映像の秒
  const tlCuts = (g) => (A.showCuts || A.cutStart !== null ? [] : gameCuts(g).slice().sort((a, b) => a.s - b.s));
  const toD = (t, cs = tlCuts(curGame())) => { let d = t; for (const c of cs) { if (t >= c.e) d -= c.e - c.s; else if (t > c.s) { d -= t - c.s; break; } else break; } return d; };
  const toR = (d, cs = tlCuts(curGame())) => { let t = d; for (const c of cs) { if (t >= c.s) t += c.e - c.s; else break; } return t; };
  const tlDur = (g) => Math.max(1, (g.duration || 0) - tlCuts(g).reduce((a, c) => a + (c.e - c.s), 0));
  const tx = (t, W) => GUT + ((toD(t) - A.view.start) / A.view.dur) * (W - GUT);
  const xt = (x, W) => toR(A.view.start + ((x - GUT) / (W - GUT)) * A.view.dur);
  /** 詰め方が変わった（トリミングの追加・表示の切り替え）ら、見ている位置を保ったまま表示の範囲を直す */
  function fitView(g) {
    const key = JSON.stringify(tlCuts(g)) + '|' + g.duration;
    if (A.viewKey !== key) {
      const real = A.viewKey ? toR(A.view.start, A.viewCuts || []) : 0;
      A.viewKey = key; A.viewCuts = tlCuts(g);
      A.view.start = toD(real);
    }
    const D = tlDur(g);
    if (!A.view.dur || A.view.dur > D) A.view.dur = D;
    A.view.start = clamp(A.view.start, 0, Math.max(0, D - A.view.dur));
    return D;
  }

  function draw() {
    const cv = $('#anTL'); const g = game(A.gameId);
    if (!cv || !g || !g.duration) return;
    fitView(g);
    const rs = rows();
    if (rs.length !== A.rowsCache.length) sizeCanvas();
    A.rowsCache = rs;
    const dpr = devicePixelRatio || 1;
    const W = cv.width / dpr, H = cv.height / dpr;
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const now = A.player.time;
    const D = fitView(g), nowD = toD(now);

    // 再生中に表示範囲から出たら追従
    const moved = Math.abs(now - A.lastNow) > 0.0005; A.lastNow = now;
    if (!A.drag && moved && performance.now() - A.manualView > 1500 && A.view.dur < D - 0.5 && (nowD > A.view.start + A.view.dur || nowD < A.view.start)) {
      A.view.start = clamp(nowD - A.view.dur * 0.1, 0, D - A.view.dur);
    }

    const K = tlColors();
    ctx.fillStyle = K.bg; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = K.ruler; ctx.fillRect(0, 0, W, RULER);
    // 目盛り
    const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
    const pps = (W - GUT) / A.view.dur;
    const step = steps.find((s) => s * pps >= 70) || 3600;
    ctx.font = '10px -apple-system, sans-serif'; ctx.textBaseline = 'middle';
    const cs0 = tlCuts(g);
    const r0 = toR(A.view.start), r1 = toR(A.view.start + A.view.dur);
    let lastX = -1e9;
    for (let t = Math.ceil(r0 / step) * step; t <= r1; t += step) {
      if (cs0.some((c) => t > c.s && t < c.e)) continue;
      const x = tx(t, W);
      if (x - lastX < 40) continue; // 詰めたところで目盛りが重ならないように
      lastX = x;
      ctx.fillStyle = K.line; ctx.fillRect(x, RULER, 1, H - RULER);
      ctx.fillStyle = K.muted; ctx.fillText(fmtTime(t), x + 3, RULER / 2);
    }
    // 行
    rs.forEach((r, i) => {
      const y = RULER + i * ROW;
      if (i % 2) { ctx.fillStyle = K.stripe; ctx.fillRect(GUT, y, W - GUT, ROW); }
    });
    // クリップ
    const idx = Object.fromEntries(rs.map((r, i) => [r.id, i]));
    for (const c of gameClips()) {
      const i = idx[rowKey(c)];
      if (i === undefined) continue;
      const x1 = tx(c.start, W), x2 = tx(c.end, W);
      if (x2 < GUT || x1 > W) continue;
      const y = RULER + i * ROW + 3;
      ctx.fillStyle = clipColor(c);
      const isSel = A.sel.has(c.id) || c.id === A.selId;
      const isHov = A.hover && A.hover.clipId === c.id;
      const bx = Math.max(GUT, x1), bw = Math.max(2, Math.min(W, x2) - bx);
      ctx.globalAlpha = isSel || isHov ? 1 : 0.85;
      ctx.fillRect(bx, y, bw, ROW - 6);
      ctx.globalAlpha = 1;
      if (isSel) { ctx.strokeStyle = K.text; ctx.lineWidth = 2; ctx.strokeRect(bx - 1, y - 1, bw + 2, ROW - 4); }
      else if (isHov) { ctx.strokeStyle = K.text2; ctx.lineWidth = 1.5; ctx.strokeRect(bx - 0.5, y - 0.5, bw + 1, ROW - 5); }
    }
    // 詰めたトリミングの位置（細い線と ✂）
    for (const c of cs0) {
      const x = tx(c.s, W);
      if (x < GUT || x > W) continue;
      ctx.fillStyle = K.cutLine; ctx.fillRect(x - 1, 0, 2, H);
      ctx.fillStyle = K.text2; ctx.font = '10px -apple-system, sans-serif'; ctx.fillText('✂', x + 3, RULER / 2);
    }
    // トリミング（灰色の斜線。「トリミングした部分も表示する」のとき）
    const cuts = cs0.length ? [] : gameCuts(g);
    if (cuts.length || A.cutStart !== null) {
      for (const c of cuts) {
        const x1 = Math.max(GUT, tx(c.s, W)), x2 = Math.min(W, tx(c.e, W));
        if (x2 <= GUT || x1 >= W) continue;
        ctx.save();
        ctx.beginPath(); ctx.rect(x1, 0, x2 - x1, H); ctx.clip();
        ctx.fillStyle = K.cut; ctx.fillRect(x1, 0, x2 - x1, H);
        ctx.strokeStyle = K.cutLine; ctx.lineWidth = 1;
        for (let x = x1 - H; x < x2; x += 8) { ctx.beginPath(); ctx.moveTo(x, H); ctx.lineTo(x + H, 0); ctx.stroke(); }
        if (x2 - x1 > 70) { ctx.fillStyle = K.text2; ctx.font = '11px -apple-system, sans-serif'; ctx.fillText('✂ トリミング', x1 + 6, RULER / 2); }
        ctx.restore();
      }
      if (A.cutStart !== null) {
        const x1 = tx(A.cutStart, W), x2 = tx(now, W);
        ctx.fillStyle = K.cut; ctx.fillRect(Math.min(x1, x2), 0, Math.abs(x2 - x1), H);
        ctx.fillStyle = K.text2; ctx.fillRect(x1 - 1, 0, 2, H);
      }
    }
    // 記録中
    for (const [id, st] of Object.entries(A.active)) {
      const i = idx[id]; if (i === undefined) continue;
      const x1 = tx(st, W), x2 = tx(now, W);
      ctx.fillStyle = (activeInfo(id) || {}).color || K.text;
      ctx.globalAlpha = 0.45 + 0.25 * Math.sin(Date.now() / 200);
      ctx.fillRect(Math.max(GUT, Math.min(x1, x2)), RULER + i * ROW + 3, Math.abs(x2 - x1), ROW - 6);
      ctx.globalAlpha = 1;
    }
    // 行ラベル（左の帯）
    ctx.fillStyle = K.gutter; ctx.fillRect(0, RULER, GUT, H - RULER);
    rs.forEach((r, i) => {
      const y = RULER + i * ROW;
      ctx.fillStyle = r.color; ctx.fillRect(6, y + 5, 8, 8);
      ctx.fillStyle = K.text2; ctx.font = '11px -apple-system, sans-serif';
      ctx.fillText(r.name.length > 11 ? r.name.slice(0, 10) + '…' : r.name, 20, y + ROW / 2);
    });
    if (!rs.length) { ctx.fillStyle = K.muted; ctx.font = '12px -apple-system, sans-serif'; ctx.fillText(viewingMine() ? `${mode() === 'study' ? 'チーム' : 'コード'}のボタンを押すと、ここにクリップが並びます` : 'このタイムラインには、見られるクリップがありません', GUT + 12, RULER + 30); }
    // 全体位置バー（拡大時）
    if (A.view.dur < D - 0.5) {
      ctx.fillStyle = K.line; ctx.fillRect(GUT, RULER - 3, W - GUT, 3);
      ctx.fillStyle = K.line2; ctx.fillRect(GUT + (A.view.start / D) * (W - GUT), RULER - 3, Math.max(4, (A.view.dur / D) * (W - GUT)), 3);
    }
    // ホバー中のカーソル線と時刻
    if (A.hover && A.hover.x >= GUT && A.hover.x <= W) {
      const hx = A.hover.x;
      ctx.fillStyle = K.line2; ctx.fillRect(hx, RULER, 1, H - RULER);
      const labelTxt = fmtTime(A.hover.time);
      ctx.font = '600 10px ui-monospace, Menlo, monospace';
      const tw = ctx.measureText(labelTxt).width + 8;
      const lx = clamp(hx - tw / 2, GUT + 2, W - tw - 2);
      ctx.fillStyle = K.gutter; ctx.fillRect(lx, 2, tw, RULER - 4);
      ctx.strokeStyle = K.line2; ctx.lineWidth = 1; ctx.strokeRect(lx + 0.5, 2.5, tw - 1, RULER - 5);
      ctx.fillStyle = K.text; ctx.fillText(labelTxt, lx + 4, RULER / 2);
    }
    // 再生位置
    const px = tx(now, W);
    if (px >= GUT) {
      ctx.fillStyle = '#FF3B4E'; ctx.fillRect(px - 1, 0, 2, H);
      ctx.beginPath(); ctx.moveTo(px - 4, 0); ctx.lineTo(px + 4, 0); ctx.lineTo(px, 6); ctx.closePath(); ctx.fill();
    }
    updateZoomBtns();
  }

  function clipAt(x, y, W) {
    const i = Math.floor((y - RULER) / ROW);
    const r = A.rowsCache[i];
    if (!r || x < GUT) return null;
    const t = xt(x, W), tol = (A.view.dur / (W - GUT)) * 3; // 詰めたところでは少しずれるが、つかむ範囲としては十分
    return gameClips().find((c) => rowKey(c) === r.id && t >= c.start - tol && t <= c.end + tol) || null;
  }

  function loop() {
    if (S.tab !== 'analyze' || !A.player) { A.raf = null; return; }
    draw();
    const g = game(A.gameId);
    if (g) {
      $('#anTime').textContent = `${fmtTime(A.player.time, true)} / ${fmtTime(g.duration)}`;
      $$('[data-recsince]', el).forEach((b) => { b.textContent = fmtDur(A.player.time - A.active[b.dataset.recsince]); });
      if (!A.player.paused) savePos(false);
    }
    A.raf = requestAnimationFrame(loop);
  }

  // ---------------------------------------------------------------- 操作
  function select(id, { play = false, scroll = true, add = false } = {}) {
    const was = A.selId;
    if (add && id) {
      if (A.sel.has(id) && A.sel.size > 1) { A.sel.delete(id); id = [...A.sel].pop(); } else A.sel.add(id);
    } else A.sel = new Set(id ? [id] : []);
    A.selId = id;
    renderSel(); renderLabels(); tellTimeline();
    if (id && (add || id !== was)) say(selText());
    $$('#anList .crow').forEach((r) => r.classList.toggle('on', A.sel.has(r.dataset.cid)));
    // 一覧の中だけをスクロール（右パネル全体が動いてコードボタンが隠れないように）
    if (scroll) {
      const r = $(`#anList [data-cid="${id}"]`), box = $('#anList');
      if (r) {
        const top = r.offsetTop; // .clist は position:relative なので行の位置は一覧基準
        if (top < box.scrollTop) box.scrollTop = top;
        else if (top + r.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = top + r.offsetHeight - box.clientHeight;
      }
    }
    const c = get('clips', id);
    const g = game(A.gameId);
    if (c && g && g.duration) {
      const D = fitView(g);
      const nextStart = panViewToRange(A.view.start, A.view.dur, D, toD(c.start), toD(c.end));
      if (nextStart !== A.view.start) { A.view.start = nextStart; A.manualView = performance.now(); }
    }
    if (c && play) A.player.playRange(c.gameId, c.start, c.end);
  }

  function createClip(codeId, start, end, extra = {}) {
    const g = game(A.gameId);
    start = clamp(start, 0, g.duration); end = clamp(end, 0, g.duration);
    if (end - start < 0.3) { toast('クリップが短すぎます（0.3秒未満）'); return null; }
    const m = gameMode(g);
    const data = { id: rid(), gameId: g.id, codeId: codeId || '', start, end, labels: [], period: m === 'study' ? '' : A.period, note: '', title: '', mode: m, visibility: defaultVisibility('clips'), createdAt: Date.now(), updatedAt: Date.now(), ...extra };
    const [c] = put('clips', data);
    select(c.id);
    const cd = code(codeId);
    const info = cd ? { name: cd.name, color: cd.color } : data.side ? { name: studyTeams(g)[data.side], color: sideColor(g, data.side) } : { name: 'クリップ', color: '#F2C811' };
    flash(info.color, `${info.name}  ${fmtTime(start)}〜${fmtTime(end)}`);
    return c;
  }

  function flash(color, text) {
    const f = document.createElement('div');
    f.className = 'vflash'; f.style.setProperty('--c', color); f.textContent = '＋ ' + text;
    $('.vwrap', el).appendChild(f);
    setTimeout(() => f.remove(), 1300);
  }

  /** 記録中のもの（コードの番号か team:A / team:B）を終わらせて、クリップにする */
  function endRec(id, now) {
    const st = A.active[id]; if (st === undefined) return;
    delete A.active[id];
    const side = id.startsWith('team:') ? id.slice(5) : '';
    createClip(side ? '' : id, Math.min(st, now), Math.max(st, now), { ...(side ? { side } : {}), labels: takePending(id) });
  }
  /** 配置で「ほかの記録を終わらせる」と決めたボタンのとき、記録中のものを終わらせる（決めていなければ同時に記録する） */
  function stopOthers(id, now) { for (const x of KFRPads.stops(curGame(), id, Object.keys(A.active))) endRec(x, now); }

  function pressCode(id) {
    const cd = code(id); if (!cd || !A.gameId) return;
    backToMine();
    const now = A.player.time;
    if (cd.mode === 'toggle') {
      if (A.active[id] !== undefined) endRec(id, now);
      else { stopOthers(id, now); A.active[id] = now; A.pending[id] = new Set(); A.recMode = mode(); }
      renderLabels();
    } else {
      stopOthers(id, now);
      createClip(id, now - (cd.pre ?? 5), now + (cd.post ?? 3));
    }
    renderCodes();
  }

  function pressTeam(side) {
    if (!A.gameId) return;
    backToMine();
    const id = 'team:' + side, now = A.player.time, sh = studyHow(side);
    if (sh.how === 'toggle') {
      if (A.active[id] !== undefined) endRec(id, now);
      else { stopOthers(id, now); A.active[id] = now; A.pending[id] = new Set(); A.recMode = mode(); }
      renderLabels();
    } else { stopOthers(id, now); createClip('', now - sh.pre, now + sh.post, { side }); }
    renderCodes();
  }

  // ---- 続けて登録: ラベルを付けたら次のクリップへ自動で進む（このPCの設定）
  function contPref() { try { return Object.assign({ on: false, when: 'any', onlyUnlabeled: false }, JSON.parse(localStorage.getItem('kfr.cont') || '{}')); } catch (_) { return { on: false, when: 'any', onlyUnlabeled: false }; } }
  function setContPref(p) { try { localStorage.setItem('kfr.cont', JSON.stringify({ ...contPref(), ...p })); } catch (_) {} renderCont(); }
  function renderCont() {
    const p = contPref();
    const cb = A.ui.anCont; if (cb) cb.checked = p.on;
    const bar = A.ui.anContBar; if (!bar) return;
    bar.classList.toggle('hidden', !p.on);
    if (!p.on) return;
    const groups = sorted('labelGroups');
    bar.innerHTML = `<span>次へ進む:</span>
      <select class="sel sm" data-cont="when"><option value="any"${p.when === 'any' ? ' selected' : ''}>ラベルを付けるたび</option>${groups.map((g) => `<option value="${g.id}"${p.when === g.id ? ' selected' : ''}>「${esc(g.name)}」を付けたら</option>`).join('')}</select>
      <label class="ck sm"><input type="checkbox" data-cont="onlyUnlabeled" ${p.onlyUnlabeled ? 'checked' : ''}> ラベルのないクリップだけ</label>`;
  }
  function contNext(fromId) {
    const p = contPref();
    const list = gameClips();
    const cur = get('clips', fromId);
    const i = list.findIndex((c) => c.id === fromId);
    const rest = list.slice(i + 1).filter((c) => !p.onlyUnlabeled || !(c.labels || []).length);
    const n = rest[0];
    if (!n) { toast(p.onlyUnlabeled ? 'ラベルのないクリップはもうありません' : 'この試合の最後のクリップです'); return; }
    setTimeout(() => {
      select(n.id, { play: true });
      flash(clipColor(n), `次: ${clipTitle(n)}  ${fmtTime(n.start)}`);
    }, 250);
    return cur;
  }

  function pressLabel(id) {
    if (recording()) {
      // 記録中のクリップ全部に付ける（すでに付いていれば全部から外す）
      const l = label(id); if (!l) return;
      const on = !pendingUnion().has(id);
      const g = get('labelGroups', l.groupId);
      for (const aid of Object.keys(A.active)) {
        const set = A.pending[aid] || (A.pending[aid] = new Set());
        if (!on) { set.delete(id); continue; }
        if (g && g.exclusive) for (const x of [...set]) if ((label(x) || {}).groupId === g.id) set.delete(x);
        set.add(id);
      }
      return renderLabels();
    }
    const c = get('clips', A.selId);
    if (!c) return toast('先にクリップを選択してください');
    if (!isMine(c)) return readOnlyToast();
    const adding = !(c.labels || []).includes(id);
    put('clips', toggleLabel(c, id));
    const p = contPref(), l = label(id);
    if (p.on && adding && A.sel.size <= 1 && (p.when === 'any' || (l && l.groupId === p.when))) contNext(c.id);
  }

  function updateSel(patch) {
    const c = get('clips', A.selId); if (!c) return false;
    if (!isMine(c)) { readOnlyToast(); return false; }
    const n = { ...c, ...patch, updatedAt: Date.now() };
    const err = validateClipRange(n.start, n.end);
    if (err) { toast(err); return false; }
    put('clips', n);
    return true;
  }

  /** 選んでいるクリップの開始・終了を少し動かす。続けて動かした分は ⌘Z の1回で戻る */
  function nudgeSel({ edge, d }) {
    const c = get('clips', A.selId), g = game(A.gameId);
    if (!c) return toast('先にクリップを選択してください');
    if (!isMine(c)) return readOnlyToast();
    const patch = nudgeRange(c, edge, d, g.duration || Infinity); if (!patch) return;
    HISTORY.commit(); // その前の操作とは別の1回にする
    if (updateSel(patch)) HISTORY.commit(`nudge:${c.id}:${edge}`);
  }
  /** この試合で最後に作った自分のクリップを選んで再生する */
  function playLast() {
    const c = S.db.clips.filter((x) => x.gameId === A.gameId && isMine(x)).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0];
    if (!c) return toast('この試合で作ったクリップがまだありません');
    backToMine();
    select(c.id, { play: true });
  }

  async function deleteSel() {
    if (!viewingMine()) return readOnlyToast();
    if (A.sel.size > 1) {
      const picked = [...A.sel].filter((id) => get('clips', id)), plan = bulkPlan('del', picked);
      if (!plan.ok.length) { deletable('clips', picked); return; } // 1本も消せない理由を知らせる
      if (!(await okToDelete('clips', plan.ok, `${plan.ok.length}本のクリップを削除しますか？`, plan.out.length ? `${KFRBulkPlan.outText(plan)}は残ります。` : '', plan.out.length > 0))) return;
      const ids = bulkPlan('del', plan.ok).ok; // 確かめている間に変わっていることがあるので、数え直す
      if (!ids.length) return toast('消せるクリップが、もうありません', 'err');
      for (const id of ids) A.sel.delete(id);
      A.selId = null;
      del('clips', ids);
      undoToast(`${ids.length}本を削除しました${plan.out.length ? `。${KFRBulkPlan.outText(plan)}は残しました` : ''}`);
      return;
    }
    const c = get('clips', A.selId); if (!c) return;
    if (!deletable('clips', [c.id]).length) return;
    A.selId = null;
    del('clips', [c.id]);
    undoToast('クリップを削除しました');
  }


  function zoom(z) {
    const g = game(A.gameId); if (!g) return;
    const D = fitView(g);
    if (z === 'all') A.view = { start: 0, dur: D };
    else { const d = Math.min(+z, D); A.view = { dur: d, start: clamp(toD(A.player.time) - d / 2, 0, D - d) }; }
    A.zoomKey = null;
    updateZoomBtns();
  }

  function manualSeek(fn) { A.player.clearRange(); fn(); }

  /** コード・ラベルの欄を別ウィンドウへ出す */
  function padOut() {
    const again = () => { if (game(A.gameId)) { renderCodes(); renderLabels(); } };
    const ok = KFRPads.popOut([panelOf(A.ui.anCodesH)], curGame(), {
      onClick, onChange: onChangeEv, onKey, onDock: () => { $('#anPadOut').classList.add('hidden'); again(); },
    });
    if (ok) { $('#anPadOut').classList.remove('hidden'); again(); }
  }
  async function pickPad(sel) {
    const v = sel.value; sel.blur();
    if (v === '__new') return editPad(false);
    KFRPads.pick(curGame(), v); renderCodes(); renderLabels();
  }

  function onClick(e) {
      const fb = e.target.closest('[data-fold]'); if (fb) return toggleFold(fb);
      const mb = e.target.closest('#anModeBtn'); if (mb) return modeMenu(mb);
      const pm = e.target.closest('#anPadMenu'); if (pm) return padMenu(pm);
      if (e.target.closest('#anPub')) return publishMine();
      if (e.target.closest('[data-backmine]')) return setWho(null);
      if (e.target.closest('[data-hintok]')) { try { localStorage.setItem('kfr.anHintSeen', '1'); } catch (_) {} return renderWho(); }
      if (e.target.closest('#anHelp')) return openKeyGuide();
      if (e.target.closest('[data-an-allcode]')) { $('#anListCode').value = ''; renderList(); renderSel(); return; }
      const rs = e.target.closest('[data-recstop]'); if (rs) { e.stopPropagation(); rs.blur(); return finishRec(rs.dataset.recstop); }
      const rc = e.target.closest('[data-reccancel]'); if (rc) { e.stopPropagation(); return cancelRec(rc.dataset.reccancel); }
      if (e.target.closest('[data-padout]')) return padOut();
      if (e.target.closest('[data-padin]')) return KFRPads.dock();
      if (e.target.closest('[data-padedit]')) return editPad(true);
      const t = e.target.closest('[data-t]');
      if (t) {
        const P = A.player;
        ({
          b5: () => manualSeek(() => P.skip(-5)), b1: () => manualSeek(() => P.skip(-1)), fb: () => manualSeek(() => P.step(-1)),
          play: () => P.toggle(), ff: () => manualSeek(() => P.step(1)), f1: () => manualSeek(() => P.skip(1)), f5: () => manualSeek(() => P.skip(5)),
        }[t.dataset.t] || (() => {}))();
        return;
      }
      const r = e.target.closest('[data-r]'); if (r) { A.player.rate(+r.dataset.r); return; }
      const p = e.target.closest('[data-p]');
      if (p) { A.period = p.dataset.p; setGamePref(A.gameId, { period: A.period }); $$('#anPeriod button').forEach((b) => pressBtn(b, b.dataset.p === A.period)); return; }
      const z = e.target.closest('[data-z]'); if (z) return zoom(z.dataset.z);
      const tm = e.target.closest('[data-team]'); if (tm) { pressTeam(tm.dataset.team); tm.blur(); return; }
      const cd = e.target.closest('[data-code]'); if (cd) { pressCode(cd.dataset.code); cd.blur(); return; }
      const lf = e.target.closest('[data-lgfold]'); if (lf) return foldGroup(lf.dataset.lgfold);
      const lb = e.target.closest('[data-label]'); if (lb) { pressLabel(lb.dataset.label); lb.blur(); return; }
      const ul = e.target.closest('[data-unlabel]'); if (ul) return pressLabel(ul.dataset.unlabel);
      const row = e.target.closest('[data-cid]');
      if (row) return (e.shiftKey || cmdKey(e)) ? select(row.dataset.cid, { add: true, scroll: false }) : select(row.dataset.cid, { play: true, scroll: false });
      const s = e.target.closest('[data-s]');
      if (s && ['none', 'addmany', 'labelsmany', 'delmany', 'copymany'].includes(s.dataset.s)) {
        const ids = [...A.sel];
        if (s.dataset.s === 'none') return select(null);
        if (s.dataset.s === 'copymany') return copyToMine(ids);
        if (s.dataset.s === 'addmany') return addClipsMenu(s, ids);
        if (s.dataset.s === 'labelsmany') return labelPicker(s, ids);
        if (s.dataset.s === 'delmany') return deleteSel();
      }
      if (s) {
        const c = get('clips', A.selId); if (!c) return;
        const step = 0.5, dur = (game(c.gameId) || {}).duration || Infinity;
        const nudge = (patch, targetTime) => { if (updateSel(patch) && A.player && A.player.paused) manualSeek(() => A.player.seek(targetTime)); };
        ({
          prev: () => moveSel(-1),
          next: () => moveSel(1),
          play: () => select(c.id, { play: true }),
          seekS: () => manualSeek(() => A.player.seek(c.start)),
          seekE: () => manualSeek(() => A.player.seek(c.end)),
          's-': () => { const t = Math.max(0, c.start - step); nudge({ start: t }, t); },
          's+': () => { const t = c.start + step; nudge({ start: t }, t); },
          'e-': () => { const t = c.end - step; nudge({ end: t }, t); },
          'e+': () => { const t = Math.min(dur, c.end + step); nudge({ end: t }, t); },
          sNow: () => updateSel({ start: A.player.time }), eNow: () => updateSel({ end: A.player.time }),
          add: () => addClipsMenu(s, [c.id]),
          marks: () => { if (!isMine(c)) return readOnlyToast(); A.player.pause(); return openMarkEditor(c.id); }, // 保存すると onChange で数も描き直す
          copy: () => { copyToMine([c.id]); renderSel(); },
          labels: () => (isMine(c) ? labelPicker(s, [c.id]) : readOnlyToast()),
          del: deleteSel,
        }[s.dataset.s] || (() => {}))();
      }
  }
  function onChangeEv(e) {
      if (e.target.matches('[data-padpick]')) return pickPad(e.target);
      if (e.target.id === 'anGame' && e.target.value) {
        const nextId = e.target.value;
        if (nextId !== A.gameId && recording()) {
          const n = Object.keys(A.active).length;
          confirmBox(`記録中のクリップ（${n}本）があります`, '別の試合に切り替えると、記録中のクリップは取り消されます。このまま切り替えますか？', '取り消して切り替える').then((ok) => {
            if (ok) load(nextId);
            else e.target.value = A.gameId || '';
          });
          return;
        }
        return load(nextId);
      }
      if (e.target.id === 'anWho') { const v = e.target.value; e.target.blur(); return setWho(v || null); }
      if (e.target.id === 'anListCode') { renderList(); renderSel(); return; }
      if (e.target.id === 'anCont') return setContPref({ on: e.target.checked });
      const cf = e.target.dataset.cont;
      if (cf) return setContPref({ [cf]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
      const f = e.target.dataset.f;
      const text = ['title', 'note', 'team'].includes(f);
      if (f) updateSel({ [f]: text ? e.target.value.trim() : e.target.value }, !text);
      if (f === 'visibility') visToast(e.target.value, 'クリップを');
  }

  function bindEvents() {
    el.addEventListener('click', onClick);
    el.addEventListener('change', onChangeEv);

    // 映像とタイムラインの境目をドラッグして比率を変える
    $('#anSplit').addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const y0 = e.clientY, h0 = A.tlh;
      const mv = (ev) => { A.tlh = clamp(h0 - (ev.clientY - y0), 90, Math.round(innerHeight * 0.7)); sizeCanvas(); };
      const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); try { localStorage.setItem('kfr.tlh', String(A.tlh)); } catch (_) {} };
      addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up);
    });

    // タイムライン操作
    const cv = $('#anTL');
    const W = () => cv.width / (devicePixelRatio || 1);
    cv.addEventListener('mousedown', (e) => {
      const r = cv.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
      if (x < GUT) return;
      const c = y > RULER ? clipAt(x, y, W()) : null;
      if (c) { if (e.shiftKey || cmdKey(e)) { select(c.id, { add: true }); return; } select(c.id); manualSeek(() => A.player.seek(c.start)); return; }
      if (y > RULER && (A.selId || A.sel.size)) select(null, { scroll: false }); // クリップのない所を押すと選択を解除（再生位置も動かす）
      A.drag = true;
      const seekTo = (cx) => manualSeek(() => { A.player.v.currentTime = clamp(xt(cx - r.left, W()), 0, game(A.gameId).duration); });
      seekTo(e.clientX);
      const mv = (ev) => seekTo(ev.clientX);
      const up = () => { A.drag = false; removeEventListener('mousemove', mv); removeEventListener('mouseup', up); };
      addEventListener('mousemove', mv); addEventListener('mouseup', up);
    });
    cv.addEventListener('mousemove', (e) => {
      const r = cv.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top, Wd = W();
      const c = mx >= GUT && my > RULER ? clipAt(mx, my, Wd) : null;
      const g = game(A.gameId);
      A.hover = mx >= GUT && g ? { x: mx, time: clamp(xt(mx, Wd), 0, g.duration || 0), clipId: c ? c.id : null } : null;
      cv.title = c ? `${clipTitle(c)}  ${fmtTime(c.start)}〜${fmtTime(c.end)}` : '';
      cv.style.cursor = c ? 'pointer' : mx >= GUT ? 'col-resize' : 'default';
    });
    cv.addEventListener('mouseleave', () => { A.hover = null; });
    cv.addEventListener('wheel', (e) => {
      const g = game(A.gameId); if (!g) return;
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      const Wd = W();
      if (!e.ctrlKey && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))) {
        // 2本指で横（または ⇧スクロール）: タイムラインの表示を左右に移動
        const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
        const D = fitView(g);
        if (A.view.dur >= D - 0.5) { A.view.dur = Math.max(30, D * 0.5); A.view.start = clamp(toD(A.player.time) - A.view.dur / 2, 0, D - A.view.dur); }
        A.view.start = clamp(A.view.start + (dx / (Wd - GUT)) * A.view.dur, 0, Math.max(0, D - A.view.dur));
        A.manualView = performance.now();
      } else {
        // 縦スクロール・ピンチ: 拡大・縮小
        const D = fitView(g);
        const t = toD(xt(e.clientX - r.left, Wd));
        const nd = clamp(A.view.dur * Math.exp(e.deltaY * 0.003), Math.min(5, D), D);
        const ratio = (t - A.view.start) / A.view.dur;
        A.view.dur = nd;
        A.view.start = clamp(t - ratio * nd, 0, Math.max(0, D - nd));
      }
    }, { passive: false });
  }

  // ---------------------------------------------------------------- キーボード（映像・タイムラインは PlayCut と同じ割り当て）
  function selIds() { const ids = [...A.sel].filter((id) => get('clips', id)); return ids.length ? ids : A.selId && get('clips', A.selId) ? [A.selId] : []; }
  function selectAll() {
    const list = gameClips(); if (!list.length) return;
    A.sel = new Set(list.map((c) => c.id)); A.selId = list[0].id;
    renderSel(); renderLabels(); renderList();
    toast(`${list.length}本を選択しました`);
  }
  /** 同じレーン（タイムラインの行）の次 / 前のクリップへ */
  function laneStep(d) {
    const cur = get('clips', A.selId);
    const lane = cur ? rowKey(cur) : (rows().find((r) => gameClips().some((c) => rowKey(c) === r.id)) || {}).id;
    if (lane === undefined) return;
    const list = gameClips().filter((c) => rowKey(c) === lane);
    if (!list.length) return;
    const i = cur ? list.findIndex((c) => c.id === cur.id) : -1;
    const n = list[clamp(i < 0 ? (d > 0 ? 0 : list.length - 1) : i + d, 0, list.length - 1)];
    select(n.id, { play: true });
  }
  /** 選択中のクリップのレーン（コード / チーム）を編集 */
  async function openLaneEdit() {
    const c = get('clips', A.selId);
    if (!c) return toast('クリップを選ぶと、そのレーン（コード・チーム）を編集できます');
    const key = rowKey(c);
    if (key.startsWith('team:')) {
      const which = key === 'team:A' ? 'teamA' : 'teamB';
      const g = curGame();
      const side = key.slice(5), sh = studyHow(side);
      const r = await modal(`レーンを編集: ${studyTeams(g)[side]}`, `
        <label class="fld"><span>このレーンのチーム（クリップのチーム名に反映されます）</span><select name="team" class="sel"><option value="">（変えない）</option>${teamsSorted().map((t) => `<option value="${t.id}"${t.id === g[which + 'Id'] ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
        <label class="fld"><span>作り方</span><select name="how"><option value="window"${sh.how === 'window' ? ' selected' : ''}>押した位置の前後</option><option value="toggle"${sh.how === 'toggle' ? ' selected' : ''}>開始/終了を押す</option></select></label>
        <div class="row2"><label class="fld"><span>前（秒）</span><input type="number" name="pre" min="0" max="60" step="0.5" value="${sh.pre}"></label><label class="fld"><span>後（秒）</span><input type="number" name="post" min="0" max="60" step="0.5" value="${sh.post}"></label></div>`,
      [['cancel', 'キャンセル', 'sec'], ['ok', '保存', '']], { width: 460 });
      if (r.act !== 'ok') return;
      put('games', { id: g.id, ['studyHow' + side]: r.vals.how, ['studyPre' + side]: isNaN(r.vals.pre) ? sh.pre : r.vals.pre, ['studyPost' + side]: isNaN(r.vals.post) ? sh.post : r.vals.post });
      if (r.vals.team && r.vals.team !== g[which + 'Id']) chooseTeam(which, r.vals.team); else renderCodes();
      return;
    }
    const cd = code(key);
    if (!cd) return toast('「コードなし」のレーンは編集できません');
    if (!isCoach()) return toast('コードの編集はコーチ・管理者だけができます', 'err');
    const r = await modal(`レーンを編集: ${cd.name}`, `
      <div class="row2"><label class="fld"><span>名前</span><input type="text" name="name" value="${esc(cd.name)}"></label>
      <label class="fld"><span>色</span><input type="color" name="color" value="${esc(cd.color)}"></label></div>
      <div class="row2"><label class="fld"><span>キー（英数字1文字）</span><input type="text" name="key" maxlength="1" value="${esc(cd.key || '')}"></label>
      <label class="fld"><span>作り方</span><select name="mode"><option value="window"${cd.mode === 'window' ? ' selected' : ''}>押した位置の前後</option><option value="toggle"${cd.mode === 'toggle' ? ' selected' : ''}>開始/終了を押す</option></select></label></div>
      <div class="row2"><label class="fld"><span>前（秒）</span><input type="number" name="pre" min="0" max="120" step="0.5" value="${cd.pre ?? 5}"></label>
      <label class="fld"><span>後（秒）</span><input type="number" name="post" min="0" max="120" step="0.5" value="${cd.post ?? 3}"></label></div>
      <p class="muted small">コードリスト「${esc(listName(listOf(cd)))}」のコードです。変更はこのコードを使う全試合に反映されます。</p>`, [['cancel', 'キャンセル', 'sec'], ['ok', '保存', '']], { width: 480 });
    if (r.act !== 'ok') return;
    const v = r.vals;
    const newKey = String(v.key || '').toLowerCase().slice(0, 1);
    put('codes', { id: cd.id, name: String(v.name || '').trim() || cd.name, color: v.color, key: newKey, mode: v.mode, pre: isNaN(v.pre) ? cd.pre : v.pre, post: isNaN(v.post) ? cd.post : v.post });
    const clash = newKey && playerKeyUse(newKey);
    toast(clash ? `レーンを更新しました。キー「${newKey.toUpperCase()}」は映像の操作「${clash}」と重なるので、キーでは使えません` : 'レーンを更新しました', clash ? '' : 'ok', clash ? 9000 : 3200);
  }
  /** 「⋯」の「ラベルを編集…」: 設定に行かずに、この試合のラベルセットのラベルを編集する（コーチ・管理者。ラベルはチームで共有） */
  async function editLabels() {
    if (!isCoach()) return toast('ラベルの編集はコーチ・管理者だけができます', 'err');
    const sid = gameLabelSet(curGame());
    const blocks = setGroups(sid).map((g) => [g, S.db.labels.filter((l) => l.groupId === g.id).sort(byOrder)]);
    const loose = sid === DEFAULT_LSET ? S.db.labels.filter((l) => !get('labelGroups', l.groupId)).sort(byOrder) : [];
    if (loose.length) blocks.push([{ id: '', name: 'その他', color: NO_COLOR }, loose]);
    const row = (l) => `<div class="lerow">
        <input type="text" name="n:${l.id}" value="${esc(l.name)}" placeholder="ラベルの名前">
        <input type="text" class="lekey" name="k:${l.id}" maxlength="1" value="${esc(l.key || '')}" placeholder="キー" title="キー（英数字1文字）">
        <label class="ck sm" title="このラベルを消します（付いているクリップから外れます）"><input type="checkbox" name="d:${l.id}"> 消す</label></div>`;
    const html = `<div class="ledit">${blocks.map(([g, ls]) => `<div class="legrp">
        <div class="legh"><i class="dot" style="background:${esc(g.color || NO_COLOR)}"></i>${g.id ? `<input type="text" name="g:${g.id}" value="${esc(g.name)}" placeholder="グループの名前" title="グループの名前">` : `<b>${esc(g.name)}</b>`}${g.exclusive ? '<small class="muted">どれか1つ</small>' : ''}</div>
        ${ls.map(row).join('')}
        ${g.id ? `<div class="lerow"><input type="text" name="new:${g.id}" placeholder="＋ 新しいラベル（名前を入れると追加）"></div>` : ''}
      </div>`).join('')}
      <div class="legrp"><div class="legh"><b>＋ 新しいグループ</b></div><div class="lerow"><input type="text" name="newgroup" placeholder="グループの名前（例：ディフェンス評価）"></div></div></div>
      <p class="muted small">ラベルセット「${esc(labelSetName(sid))}」のラベルです（チームで共有。このラベルセットを使う全部の試合に反映されます）。キーは英数字1文字です。色・並べ替え・「どれか1つ」は「設定」の「コード設定」で変えられます。</p>`;
    const r = await modal(`ラベルを編集（${labelSetName(sid)}）`, html, [['cancel', 'キャンセル', 'sec'], ['ok', '保存', '']], { width: 540 });
    if (r.act !== 'ok') return;
    const v = r.vals;
    const all = blocks.flatMap(([, ls]) => ls);
    const gone = all.filter((l) => v['d:' + l.id]);
    const used = S.db.clips.filter((c) => (c.labels || []).some((id) => gone.some((l) => l.id === id))).length; // 消すラベルが付いていたクリップ
    if (!get('labelSets', sid)) put('labelSets', { id: sid, name: labelSetName(sid) || '基本', order: 0 }, { silent: true, history: false });
    const upd = [];
    for (const l of all) {
      if (v['d:' + l.id]) continue;
      const name = String(v['n:' + l.id] || '').trim() || l.name;
      const key = String(v['k:' + l.id] || '').trim().toLowerCase().slice(0, 1).replace(/[^a-z0-9]/, '');
      if (name !== l.name || key !== (l.key || '')) upd.push({ id: l.id, name, key });
    }
    for (const [g] of blocks) {
      if (!g.id) continue;
      const gn = String(v['g:' + g.id] || '').trim();
      if (gn && gn !== g.name) put('labelGroups', { id: g.id, name: gn }, { silent: true });
      const nn = String(v['new:' + g.id] || '').split(/[、,]/).map((x) => x.trim()).filter(Boolean);
      const ls = S.db.labels.filter((l) => l.groupId === g.id);
      let order = Math.max(0, ...ls.map((l) => l.order || 0));
      for (const name of nn) if (!ls.some((l) => l.name === name)) upd.push({ name, groupId: g.id, key: '', order: ++order });
    }
    if (upd.length) put('labels', upd, { silent: true });
    const ng = String(v.newgroup || '').trim();
    if (ng) put('labelGroups', { name: ng, setId: sid, color: TEAM_PALETTE[S.db.labelGroups.length % TEAM_PALETTE.length], exclusive: false, order: Math.max(0, ...S.db.labelGroups.map((g) => g.order || 0)) + 1 }, { silent: true });
    if (gone.length) del('labels', gone.map((l) => l.id));
    changed('labels'); changed('labelGroups');
    // キーの重なりは、保存したうえで知らせる（勝手に書き換えない）
    const warns = upd.filter((u) => u.key).flatMap((u) => playerKeyUse(u.key)
      ? [`「${u.name}」のキー ${u.key.toUpperCase()} は映像の操作「${playerKeyUse(u.key)}」と重なり、キーでは付けられません`]
      : ['1', '2'].includes(u.key) ? [`「${u.name}」のキー ${u.key} はチームボタンと同じで、チームボタンはキーで押せなくなります`] : []);
    const warnText = warns.length ? `。${warns.join('。')}` : '';
    if (gone.length && !ng) undoToast(`ラベルを保存し、${gone.length}個を削除しました${used ? `。${used}本のクリップから外れました` : ''}${warnText}`);
    else toast((ng ? `ラベルを保存しました。グループ「${ng}」のラベルは「⋯」の「ラベルを編集…」から足せます` : 'ラベルを保存しました') + warnText, warns.length ? '' : 'ok', warns.length ? 9000 : 3200);
  }
  function resizeSplit(d) {
    A.tlh = clamp(A.tlh + d, 90, Math.round(innerHeight * 0.7));
    try { localStorage.setItem('kfr.tlh', String(A.tlh)); } catch (_) {}
    sizeCanvas();
  }

  function onKey(e) {
    if (!game(A.gameId)) return;
    const k = keyName(e);
    const c = comboOf(e);
    const P = A.player;
    // ---- タイムライン
    if (historyKey(e)) return; // 別ウィンドウ（コード・ラベルの欄）からのキーもここに来る
    if (c === 'Meta+e') { e.preventDefault(); const ids = selIds(); if (ids.length && !viewingMine()) return readOnlyToast(); return ids.length ? labelPicker($('#anSel'), ids) : toast('先にクリップを選択してください'); }
    if (c === 'Meta+a') { e.preventDefault(); return selectAll(); }
    if (c === 'Meta+Alt+v') { e.preventDefault(); const ids = selIds(); return ids.length ? addToPlaylistMenu($('#anSel'), ids) : toast('先にクリップを選択してください'); }
    if (cmdKey(e) && e.shiftKey && (e.code === 'Comma' || e.code === 'Period')) { e.preventDefault(); return resizeSplit(e.code === 'Comma' ? 40 : -40); }
    if (c === 'Tab' || c === 'Shift+Tab') { e.preventDefault(); return laneStep(c === 'Tab' ? 1 : -1); } // 選んでいないときは、最初のレーンの最初（⇧Tab は最後）のクリップから
    if (c === 'Enter') { e.preventDefault(); return openLaneEdit(); }
    if (c === 'Delete' || c === 'Backspace') { e.preventDefault(); return deleteSel(); }
    if (c === 'Escape') { if (A.selId || A.sel.size) select(null); renderList(); return; }
    // ---- 映像（設定で変更できる）
    if (handlePlayerKey(e, P)) return;
    if (e.metaKey || e.ctrlKey) return;
    const nudge = nudgeKey(e);
    if (nudge) { e.preventDefault(); return nudgeSel(nudge); } // 押し続けると続けて動く
    const fixed = {
      j: () => { const i = RATES.indexOf(P.v.playbackRate); P.rate(RATES[Math.max(0, (i < 0 ? 2 : i) - 1)]); },
      k: () => P.pause(),
      l: () => { const i = RATES.indexOf(P.v.playbackRate); if (P.paused) { P.rate(1); P.play(); } else P.rate(RATES[Math.min(RATES.length - 1, (i < 0 ? 2 : i) + 1)]); },
      // I・O キーの範囲指定（IN点・OUT点）は ver2 でなくした。⇧I / ⇧O は選択中のクリップの開始・終了を今の位置に
      i: e.shiftKey ? () => updateSel({ start: P.time }) : null,
      o: e.shiftKey ? () => updateSel({ end: P.time }) : null,
      p: e.shiftKey ? () => playLast() : () => { if (A.selId) select(A.selId, { play: true }); },
    };
    if (fixed[k] && !(hotkeyOwner(k))) { e.preventDefault(); fixed[k](); return; }
    if (e.repeat) return; // コード・チーム・ラベルのキーは、押し続けても1回だけ（記録の開始と終了・ラベルの付け外しを繰り返さない）
    if (mode() === 'study' && (k === '1' || k === '2') && !activeLabels().some((l) => (l.key || '').toLowerCase() === k)) { e.preventDefault(); pressTeam(k === '1' ? 'A' : 'B'); return; }
    const cd = activeCodes().find((x) => x.key && x.key.toLowerCase() === k);
    if (cd) { e.preventDefault(); pressCode(cd.id); return; }
    const lb = activeLabels().find((l) => l.key && l.key.toLowerCase() === k);
    if (lb) { e.preventDefault(); pressLabel(lb.id); }
  }
  /** 設定でコード/ラベルに割り当てたキーは、標準ショートカットより優先 */
  const hotkeyOwner = (k) => activeCodes().some((c) => (c.key || '').toLowerCase() === k) || activeLabels().some((l) => (l.key || '').toLowerCase() === k);

  function moveSel(d) {
    const list = navList();
    if (!list.length) return;
    const i = list.findIndex((c) => c.id === A.selId);
    const n = list[clamp(i < 0 ? (d > 0 ? 0 : list.length - 1) : i + d, 0, list.length - 1)];
    select(n.id, { play: true });
  }

  onChange((w) => {
    if (S.tab !== 'analyze' || !A.built) return;
    if (w === 'games' && A.gameId && !game(A.gameId)) { A.gameId = null; A.player.unload(); }
    if (A.selId && !get('clips', A.selId)) A.selId = null;
    if (w === 'clips' || w === 'users') renderWho();
    if (['siteItems', 'playerSite', 'playlists', 'playbooks', 'pbBlocks'].includes(w)) renderList(); // 「選手には未反映」の印を合わせる
    const ed = $('#anSel'); const focusInEditor = ed && ed.contains(document.activeElement) && typing();
    if (['clips', 'codeLists', 'codes', 'labelSets', 'labels', 'labelGroups', 'games', 'fr_config', 'panels', 'role'].includes(w)) {
      if (['clips', 'games', 'codeLists', 'labelSets', 'fr_config'].includes(w)) fillListFilter();
      if (['games', 'codeLists', 'labelSets', 'fr_config'].includes(w)) $('#anPeriod').classList.toggle('hidden', mode() === 'study');
      renderCodes(); renderLabels(); renderList(); if (!focusInEditor) renderSel(); sizeCanvas();
      if (w === 'games') { const gs = realGames().sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))); const sel = $('#anGame'); if (sel && document.activeElement !== sel) sel.innerHTML = gs.map((g) => `<option value="${g.id}"${g.id === A.gameId ? ' selected' : ''}>${esc(g.date || '')} ${esc(g.title)}</option>`).join(''); }
    }
  });

  return {
    show() {
      if (!A.built) build();
      if (!A.gameId && S.db.games.length) {
        const last = realGames().filter((g) => gameUrl(g)).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0];
        if (last) load(last.id, undefined, true); else renderAll();
      } else renderAll();
      sizeCanvas();
      if (!A.raf) A.raf = requestAnimationFrame(loop);
    },
    hide() { KFRPads.setUsable(false); if (A.player) { A.player.pause(); savePos(true); } },
    onKey, load,
    showRestored: (id) => select(id),
    // クリップタブの「分析で開く」: 他の人のクリップなら、その人のタイムライン（見るだけ）で開く
    selectClip: (id) => { const c = get('clips', id); if (c) openAnalyze(c.gameId, c.start).then(() => { setWho(isMine(c) ? null : KFRMerge.timelineOwner(c)); select(id); renderList(); }); },
  };
})();

/* load は await 前に gameId を確定させるので、先に呼んでからタブを切り替える */
function openAnalyze(gameId, t) { if (window.KFR_PHONE) return KFRPhone.openGame(gameId, t); const p = S.views.analyze.load(gameId, t); setTab('analyze'); return p; }

/* kfr-build:2.38.2-web-20270101-142044 */

'use strict';
/**
 * ライブコーディング（上のモードの最後と、分析の画面のボタンから入る。スマホでは出さない）: 映像なしで記録 → 確認・補正 → 映像のタイムラインに割り当て → クリップに確定。
 * 状態と計算は src/livecore.js、保存は Mac 版が lib/live.js、ウェブ版が webapp/livestore.js。
 */
S.views.live = (() => {
  const el = $('#tab-live');
  const L = window.KFRLive;
  const V = { stage: 'list', s: null, readOnly: false, selId: null, timer: 0, player: null, gameId: '', zoom: 1, list: [], broken: [], trashed: [], q: '', tlSpan: 0, tlPeriod: '', statP: '', flag: '', stFilter: '', last: null, drag: null, cascade: null };
  const dirty = new Map(); // まだ保存できていないセッション
  let saving = false; let retry = 0; let saveError = '';
  const stuck = new WeakSet(); // 別のタブで変わったため、もう保存できない記録（開き直すと新しく読み直す）

  const TARGET = { own: '自チーム分析', scout: 'スカウティング' };
  const REASON = { open: '記録中', unassigned: '映像に置いていない', nogame: '映像が見つからない', order: '合わせた点の順番が逆', outOfVideo: '映像の範囲の外', short: '短すぎる' };
  const WARN = { outside: '合わせた範囲の外', missing: '開始か終了を合わせていない', drift: 'ずれが大きい（映像を止めた所を合わせてください）', clamped: '映像の端で切った', borrowed: '時計から推定（ずれているかもしれません）', crossing: '区間をまたいでいる' };
  const NOTE = { noStart: '開始を合わせていません', noEnd: '終了を合わせていません', drift: 'ずれが大きいです。映像を止めた所を合わせてください', order: '合わせた点の順番が逆です。直してください', borrowed: '時計から推定しています（休憩で映像を止めていると大きくずれます）' };
  const STATUS = { open: '記録中', unassigned: '未割り当て', error: '要確認', warn: '注意あり', synced: '割り当て済み', confirmed: '確定済み', changed: '確定後に変更あり' };
  const OPS = { periodStart: 'クォーター開始', periodEnd: 'クォーター終了', periodReopen: '終了を取り消し', periodCancel: '開始を取り消し', start: '記録を開始', end: '記録を終了', window: '記録', delete: '取消', restore: '元に戻す', edit: '補正', label: 'ラベル', mark: '目印', markRemove: '目印を削除', place: '映像に置く', anchor: '位置合わせ', anchorRemove: '位置合わせを削除', assign: '映像を割り当て', split: '区間を分ける', join: '区間をつなげる', confirm: '確定', unconfirm: '確定を解除', flag: '振り返りの印', spot: '打点', side: '攻守の切り替え', add: '後から追加', poss: '攻撃の項目', coverage: '相手の守り方' };

  const fmtT = (ms) => { if (ms == null) return ''; const t = Math.max(0, Math.round(ms / 100) / 10); const m = Math.floor(t / 60); return `${m}:${(t - m * 60).toFixed(1).padStart(4, '0')}`; };
  const parseT = (v) => { const m = /^\s*(?:(\d+):)?(\d+(?:\.\d+)?)\s*$/.exec(v || ''); return m ? Math.round(((+m[1] || 0) * 60 + +m[2]) * 1000) : null; };
  const codeName = (s, id) => (L.codeDef(s, id) || {}).name || '（コードなし）';
  const codeColor = (s, id) => (L.codeDef(s, id) || {}).color || NO_COLOR;
  const labelNames = (s, ids) => ids.map((id) => (L.labelDef(s, id) || {}).name).filter(Boolean).join('・');
  const pName = (s, id) => (L.period(s, id) || {}).name || '';
  const sortedRecords = (s) => { const order = new Map(s.periods.map((p, i) => [p.id, i])); return L.live(s).sort((a, b) => order.get(a.periodId) - order.get(b.periodId) || a.startMs - b.startMs); };
  const gameMap = () => Object.fromEntries(S.db.games.map((g) => [g.id, g]));
  const videoGames = () => realGames().filter((g) => gameUrl(g)).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  const flagNames = (r) => L.FLAGS.filter((f) => (r.flags || []).includes(f.id)).map((f) => f.short).join('・');
  const noteLast = (text, id = '') => { V.last = { id, text, at: Date.now() }; };
  const isJust = (id) => !!V.last && V.last.id === id && Date.now() - V.last.at < 3500;
  const stored = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (_) { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };

  // ---- ひな形のコードリスト（コーチ・管理者が押したときだけ、チームに作る）
  const PRESET_NAME = 'ライブコーディング（ひな形）';
  const PRESET = [
    ['of', 'セット', 'toggle', '#3D6BD6', [['Horns', '1'], ['Delay', '2'], ['5-Out', '3'], ['Spain', '4'], ['Flex', '5'], ['Quick', '6']]],
    ['of', 'アクション', 'toggle', '#2E8B8B', [['PnR', 'q'], ['DHO', 'w'], ['Off-Ball', 'e'], ['Post Up', '7'], ['ISO', '8'], ['Drive & Kick', '9']]],
    ['df', '守備の評価', 'window', '#C8702E', [['Good D', '1'], ['Screenミス', '2'], ['Closeout遅れ', '3'], ['Rotationミス', '4'], ['Boxout漏れ', '5'], ['戻り遅れ', '6'], ['1on1被突破', '7']]],
  ];
  async function makePreset() {
    const old = codeLists().find((l) => l.name === PRESET_NAME);
    if (old) return old.id;
    const [l] = put('codeLists', { name: PRESET_NAME, order: Math.max(0, ...codeLists().map((x) => x.order || 0)) + 1 });
    let order = 0;
    put('codes', PRESET.flatMap(([side, section, mode, color, rows]) => rows.map(([name, key]) => ({ listId: l.id, name, key, color, mode, pre: 8, post: 2, side, section, order: ++order }))));
    return l.id;
  }
  const combo = (k) => (k ? `<kbd>⇧${esc(k.toUpperCase())}</kbd>` : '');

  // ---- ハーフコート（上がエンドライン。150×140 = 15m×14m）
  function court(dots, { pick = false } = {}) {
    return `<svg class="lv-court${pick ? ' pick' : ''}" viewBox="0 0 150 140"${pick ? ' data-court="1"' : ''} role="img" aria-label="ハーフコート">
      <rect x="0.5" y="0.5" width="149" height="139"/><path d="M9 0 V29.9 A67.5 67.5 0 0 0 141 29.9 V0"/>
      <rect x="50.5" y="0.5" width="49" height="57.5"/><circle cx="75" cy="58" r="18"/><path d="M66 12 H84"/><circle cx="75" cy="15.8" r="2.3"/><path d="M57 140 A18 18 0 0 1 93 140"/>
      ${dots.map((d) => { const x = (d.x * 150).toFixed(1); const y = (d.y * 140).toFixed(1); return d.missed ? `<path class="miss" d="M${x - 3} ${y - 3} l6 6 m0 -6 l-6 6"/>` : `<circle class="${d.made ? 'made' : 'dot'}" cx="${x}" cy="${y}" r="3.4"/>`; }).join('')}
    </svg>`;
  }

  // ---------------------------------------------------------------- 保存（操作のたび）
  function persist(s = V.s) {
    if (stuck.has(s)) return;
    s.rev += 1;
    dirty.set(s.sessionId, s);
    flush();
  }
  async function flush() {
    if (saving) return;
    saving = true; clearTimeout(retry);
    try {
      for (const [id, s] of [...dirty]) {
        const rev = s.rev;
        try { await api.liveSave(s); } catch (e) {
          if (!e.conflict) throw e;
          stuck.add(s); dirty.delete(id);
          toast(e.message, 'err', 10000);
          continue;
        }
        if (s.rev === rev) dirty.delete(id);
      }
      if (saveError) toast('ライブコーディングを保存できました');
      saveError = '';
    } catch (e) {
      if (!saveError) toast('ライブコーディングを保存できません: ' + e.message, 'err', 10000);
      saveError = e.message;
      retry = setTimeout(flush, 3000);
    } finally { saving = false; }
    banner();
    if (!saveError && dirty.size) flush();
  }
  function banner() {
    const b = $('#lvSaveErr', el); if (!b) return;
    const lost = !!V.s && stuck.has(V.s);
    b.classList.toggle('hidden', !saveError && !lost);
    b.textContent = lost ? '別のタブ（ウィンドウ）でこの記録が変わったため、このタブでは保存できません。このページを開き直してください（このタブで最後に押した分は残りません）' : saveError ? `${HERE}に保存できていません（3秒ごとにやり直しています。この画面を閉じないでください）: ${saveError}` : '';
  }
  /** 操作 → 保存 → 描き直し（1つ前に戻せるよう、操作の前の状態を覚えておく） */
  function act(fn, { redraw = true } = {}) {
    if (!V.s) return;
    if (V.readOnly) return toast('新しい版のアプリで作った記録です。この版では変えられません', 'err', 6000);
    if (stuck.has(V.s)) return toast('別のタブで変わったため、このタブでは操作できません。ページを開き直してください', 'err', 6000);
    try {
      if (L.clockWentBack(V.s, Date.now())) toast(HERE + 'の時計が前の操作より戻っています。時刻を確かめてください', 'err', 8000);
      const before = JSON.stringify(V.s);
      const r = fn(V.s);
      pushUndo(before);
      persist();
      if (redraw) render();
      return r;
    } catch (e) { toast(e.message, 'err', 5000); render(); }
  }
  // 試合中の押し間違いを1つ前に戻す（記録の画面だけ。この画面を開いている間の操作が対象。30回まで）
  const UNDO = { id: '', past: [], future: [] };
  function pushUndo(before) {
    if (UNDO.id !== (V.s && V.s.sessionId)) { UNDO.id = V.s.sessionId; UNDO.past = []; UNDO.future = []; }
    if (before === JSON.stringify(V.s)) return;
    UNDO.past.push(before); if (UNDO.past.length > 30) UNDO.past.shift();
    UNDO.future = [];
  }
  function undoLive(redo = false) {
    if (!V.s || V.stage !== 'record' || V.readOnly) return;
    const from = redo ? UNDO.future : UNDO.past, to = redo ? UNDO.past : UNDO.future;
    if (UNDO.id !== V.s.sessionId || !from.length) return toast(redo ? 'やり直す操作はありません' : '元に戻す操作はありません');
    to.push(JSON.stringify(V.s));
    const snap = JSON.parse(from.pop()); const rev = V.s.rev;
    for (const k of Object.keys(V.s)) delete V.s[k];
    Object.assign(V.s, snap, { rev });
    V.cascade = null;
    noteLast(redo ? 'やり直しました' : '1つ前の状態に戻しました');
    persist(); render();
    toast(redo ? 'やり直しました' : '1つ前の状態に戻しました');
  }

  // ---------------------------------------------------------------- 一覧と開始
  async function loadList() {
    try {
      const r = await api.liveList();
      V.list = r.sessions.map((x) => (dirty.has(x.session.sessionId) ? { ...x, session: dirty.get(x.session.sessionId) } : x));
      V.broken = r.broken; V.trashed = r.trashed || [];
    } catch (e) { toast('ライブコーディングを読めません: ' + e.message, 'err', 10000); }
    tabDot();
  }
  /** 記録中は、入り口（分析のタブ・モード名のボタン。分析のタブがない人は試合映像のタブ）に ● を出す */
  function tabDot() {
    document.body.classList.toggle('lv-running', V.list.some((x) => L.running(x.session)) || (!!V.s && !!L.running(V.s)));
  }
  const toAnalyze = () => (S.role === 'player' ? '' : '<button class="btn sm sec" data-goto="analyze">← 映像で分析</button>');
  function open(x, stage) {
    V.s = x.session; V.readOnly = x.readOnly; V.selId = null; V.gameId = ''; V.tlPeriod = ''; V.statP = ''; V.flag = ''; V.stFilter = ''; V.last = null;
    V.stage = stage || (L.running(V.s) || !V.s.records.length ? 'record' : 'check');
    if (x.note) toast(x.note, 'err', 12000);
    render();
  }
  function renderList() {
    if (!$('#lvListBody', el)) {
      el.innerHTML = `<div class="lv-page">
        <div class="lv-head">${toAnalyze()}<h2>ライブコーディング <small>ベータ版</small></h2><div class="hspacer"></div>
          <input type="search" class="inp" id="lvQ" placeholder="日時・対象・相手・メモ・記録者で検索" aria-label="記録を検索" autocomplete="off">
          <button class="btn" id="lvNewBtn" data-lv="new">＋ 新しい記録</button></div>
        <div class="lv-alert hidden" id="lvSaveErr" role="alert"></div>
        <p class="lv-local-note small">記録は${HERE}の中だけに保存され、インターネットは要りません。<b>ほかの端末へ移すことはできません</b>（Mac 版とウェブ版の間も移せません）。映像に割り当ててクリップに確定するとチームに共有されます。${window.KFR_WEB ? '<br>この端末のこのブラウザ内だけにあります。ブラウザのデータを消すと消えるため、試合後は早めに確定してください。' : ''}</p>
        <div id="lvListBody"></div>
      </div>`;
      const qEl = $('#lvQ', el);
      qEl.value = V.q;
      qEl.addEventListener('input', (e) => { if (!e.isComposing) { V.q = qEl.value; renderListBody(); } });
      qEl.addEventListener('compositionend', () => { V.q = qEl.value; renderListBody(); });
    }
    renderListBody();
  }
  function renderListBody() {
    const qEl = $('#lvQ', el); if (qEl) { qEl.hidden = !V.list.length; if (document.activeElement !== qEl) qEl.value = V.q; }
    const nb = $('#lvNewBtn', el); if (nb) nb.hidden = !V.list.length;
    const find = KFRGameSearch.finder(V.q);
    const fmtWhen = (ms) => new Date(ms).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const rows = V.list.map((x, i) => ({ x, i })).filter(({ x }) => {
      if (!find) return true;
      const s = x.session;
      return find([fmtWhen(s.createdAt), TARGET[s.target], s.defs.scoutTeam, s.memo, s.recorder.name, s.recorder.email]);
    });
    const listHtml = !V.list.length
      ? '<div class="empty big"><h3>まだ記録がありません</h3><p>試合会場で、映像なしでプレーを記録できます。記録はこの端末内だけに保存されます。</p><button class="btn" data-lv="new">＋ 新しい記録</button></div>'
      : rows.length ? rows.map(({ x, i }) => { const s = x.session; const done = Object.keys(s.confirmed).length; return `<div class="panel lv-card">
        <div class="lv-card-main"><b>${esc(fmtWhen(s.createdAt))} ・ ${TARGET[s.target]}${s.defs.scoutTeam ? '：' + esc(s.defs.scoutTeam) : ''}</b>
          <div class="muted small">${esc(s.memo || '')}${s.memo ? ' ・ ' : ''}記録した人: ${esc(s.recorder.name || s.recorder.email || '')} ・ ${s.periods.map((p) => esc(p.name)).join(' ') || 'まだ始めていません'} ・ ${L.live(s).length}本${done ? ` ・ 確定 ${done}本` : ''}${L.running(s) ? ' ・ <b class="lv-live">● 記録中</b>' : ''}</div></div>
        <div class="hspacer"></div>
        <button class="btn sm" data-lv="open" data-i="${i}">開く</button>
        <button class="btn sm sec" data-lv="trash" data-i="${i}">ゴミ箱へ</button></div>`; }).join('')
      : '<div class="empty"><h3>条件に合う記録がありません</h3><p>検索の言葉を変えてください。</p><button class="btn sm sec" data-lv="clearq">検索を消す</button></div>';
    $('#lvListBody', el).innerHTML = `
      ${V.broken.length ? `<div class="lv-alert">読めない記録があります（ファイルは残してあります）: ${esc(V.broken.join('、'))}</div>` : ''}
      ${listHtml}
      ${V.trashed.length ? `<div class="panel"><div class="ph">ゴミ箱 <small>30日たつと消えます</small></div>${V.trashed.map((s) => `<div class="lv-row gone"><div class="lv-grow">${esc(fmtWhen(s.createdAt))} <small class="muted">${esc(s.memo || '')} ${L.live(s).length}本</small></div><button class="btn xs sec" data-lv="untrash" data-id="${s.sessionId}">元に戻す</button></div>`).join('')}</div>` : ''}`;
  }
  /** コードごとの「攻撃・守備・両方」。前に選んだものを覚える */
  function sidePick(listId) {
    const saved = stored('kfr.live.sides', {});
    return listCodes(listId).map((c) => {
      const v = saved[c.id] ?? c.side ?? L.guessSide(c.name);
      return `<label><span>${esc(c.name)}</span><select class="sel sm" name="side_${c.id}">${[['', '両方'], ['of', '攻撃'], ['df', '守備']].map(([k, n]) => `<option value="${k}"${v === k ? ' selected' : ''}>${n}</option>`).join('')}</select></label>`;
    }).join('');
  }
  async function newSession() {
    const lists = codeLists(); const sets = labelSets(); const teams = teamsSorted();
    if (!lists.length || !sets.length) return toast('コードの設定がまだありません。コーチに「設定」で登録してもらってください', 'err', 6000);
    const opt = (xs, sel) => xs.map((x) => `<option value="${x.id}"${x.id === sel ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
    const r = await modal('新しいライブコーディング', `
      <p class="sp-note" style="margin-top:0">記録は${HERE}の中だけに保存されます。ほかの端末へ移すことはできません。記録する端末を決めてから始めてください。</p>
      <div class="fld"><span>対象（あとから変えられません）</span>
        <label class="ck"><input type="radio" name="target" value="own" checked> 自チーム分析</label>
        <label class="ck"><input type="radio" name="target" value="scout"> スカウティング</label></div>
      <label class="fld"><span>コードリスト</span><select name="list">${opt(lists, DEFAULT_LIST)}</select></label>
      ${isCoach() && !lists.some((l) => l.name === PRESET_NAME) ? '<div class="fld"><button type="button" class="btn sm sec" id="lvPreset">ひな形のコードリストを作る</button><small class="muted">セット・アクション・守備の評価のコードを、チームの設定に足します（全員に見えます。設定で直せます）</small></div>' : ''}
      <label class="fld"><span>ラベルセット</span><select name="lset">${opt(sets, modeLabelSet('own'))}</select></label>
      <label class="fld"><span>相手チーム（スカウティングのとき）</span><select name="team"><option value="">（なし）</option>${opt(teams, '')}</select></label>
      <label class="fld"><span>記録中がこの秒数を超えたら知らせる</span><input type="number" name="warn" min="5" max="3600" value="${(() => { try { return +localStorage.getItem('kfr.live.warn') || 60; } catch (_) { return 60; } })()}"></label>
      <label class="fld"><span>記録のメモ（任意）</span><input type="text" name="memo" maxlength="80" placeholder="例: 秋リーグ 第3戦"></label>
      <div class="fld"><label class="ck"><input type="checkbox" name="useSides"${stored('kfr.live.useSides', true) ? ' checked' : ''}> 攻撃と守備を切り替えて記録する（出るコードが変わり、1回あたりの点が出ます）</label>
        <div class="lv-sidepick" id="lvSidePick">${sidePick(DEFAULT_LIST)}</div></div>`,
    [['cancel', 'キャンセル', 'sec'], ['ok', '始める', '']], {
      onOpen: (ov) => { const pb = $('#lvPreset', ov); if (pb) pb.addEventListener('click', async () => {
        pb.disabled = true;
        const id = await makePreset();
        const sel = $('[name=list]', ov); sel.add(new Option(PRESET_NAME, id)); sel.value = id;
        $('#lvSidePick', ov).innerHTML = sidePick(id);
        toast('ひな形のコードリストを作りました');
      }); ov.addEventListener('change', (e) => {
        if (e.target.name === 'target') $('[name=lset]', ov).value = modeLabelSet(e.target.value);
        if (e.target.name === 'list') $('#lvSidePick', ov).innerHTML = sidePick(e.target.value);
      }); },
    });
    if (r.act !== 'ok') return;
    const v = r.vals;
    const useSides = !!v.useSides;
    const codes = listCodes(v.list).map(({ id, name, color, key, mode, pre, post, section, cascade }) => ({ id, name, color, key, mode, pre, post, section: section || '', cascade: !!cascade, side: useSides ? v['side_' + id] || '' : '' }));
    store('kfr.live.useSides', useSides);
    if (useSides) store('kfr.live.sides', { ...stored('kfr.live.sides', {}), ...Object.fromEntries(codes.map((c) => [c.id, c.side])) });
    if (!codes.length) return toast('このコードリストにはコードがありません', 'err', 5000);
    const warnSec = v.warn >= 5 ? v.warn : 60;
    try { localStorage.setItem('kfr.live.warn', String(warnSec)); } catch (_) {}
    const scoutTeamId = v.target === 'scout' ? v.team : '';
    V.s = L.create({
      id: rid(), target: v.target, now: Date.now(), memo: String(v.memo || '').trim(),
      recorder: { email: S.me, name: S.myName || S.me },
      defs: {
        useSides, codeListId: v.list, labelSetId: v.lset, scoutTeamId, scoutTeam: (teamById(scoutTeamId) || {}).name || '', warnSec, codes,
        labelGroups: setGroups(v.lset).map(({ id, name, color, exclusive }) => ({ id, name, color, exclusive: !!exclusive })),
        labels: setLabels(v.lset).sort(byOrder).map(({ id, name, key, groupId }) => ({ id, name, key, groupId })),
      },
    });
    V.readOnly = false; V.selId = null; V.stage = 'record'; V.tlPeriod = ''; V.statP = ''; V.flag = ''; V.stFilter = ''; V.last = null;
    persist(); render();
  }

  // ---------------------------------------------------------------- 共通の見出し
  function head(s) {
    const tab = (k, n) => `<button data-lv="stage" data-stage="${k}" class="${V.stage === k ? 'on' : ''}">${n}</button>`;
    return `<div class="lv-head">
      ${toAnalyze()}<button class="btn sm sec" data-lv="back">記録の一覧</button><span class="muted small">ライブコーディング（ベータ版）</span>
      <b>${TARGET[s.target]}${s.defs.scoutTeam ? '：' + esc(s.defs.scoutTeam) : ''}</b><span class="muted small">${esc(s.memo || '')}</span>
      <div class="hspacer"></div>
      <button type="button" class="link kguide-link" data-keyguide title="この画面のキーボード操作（?）">⌨ キー操作 (?)</button>
      <div class="seg">${tab('record', '記録')}${tab('stats', '集計')}${tab('check', '記録の確認')}${tab('assign', '映像に割り当て')}</div></div>
      <div class="lv-alert hidden" id="lvSaveErr" role="alert"></div>`;
  }

  // ---------------------------------------------------------------- 記録
  // 画面は4つの区画: 左上=時計と点、右=コードとラベル、左下=記録中・打点・直近の記録、下=タイムライン
  const keyCap = (k) => (k ? `<kbd>${esc(k.toUpperCase())}</kbd>` : '');
  function renderRecord() {
    const s = V.s; const p = L.running(s); const now = Date.now();
    const scroll = Object.fromEntries(['#lvLTL', '#lvOpen', '#lvHist', '#lvCodes'].map((k) => [k, ($(k, el) || {}).scrollTop || 0]));
    const open = L.openRecords(s);
    const counts = {};
    for (const r of L.live(s)) counts[r.codeId] = (counts[r.codeId] || 0) + 1;
    const last = s.periods[s.periods.length - 1];
    const sel = L.record(s, V.selId);
    const targets = L.targetsOf(s, V.selId);
    const have = new Set(targets.flatMap((r) => r.labels));
    const flagged = new Set(targets.flatMap((r) => r.flags || []));
    const canCancel = p && !s.records.some((r) => r.periodId === p.id && !r.deleted) && !s.marks.some((m) => m.periodId === p.id);
    const groups = s.defs.labelGroups.map((g) => [g, s.defs.labels.filter((l) => l.groupId === g.id)]);
    const loose = s.defs.labels.filter((l) => !s.defs.labelGroups.some((g) => g.id === l.groupId));
    if (loose.length) groups.push([{ name: 'その他' }, loose]);
    const side = s.defs.useSides ? s.side || 'of' : '';
    const t = L.stats(s);
    const poss = side ? L.possOf(s, V.selId) : null;
    const nth = side ? L.possessions(s).filter((e) => e.side === side).length : 0;
    const casc = cascadeTarget();
    const clashes = keyClashes(s);
    const chip = (attr, item, on, cap = keyCap(item.key)) => `<button class="lbl${on ? ' on' : ''}" ${attr}="${item.id}" style="--c:#8A93AD">${esc(item.name)}${cap}</button>`;
    const shown = s.defs.codes.filter((c) => L.codeShown(s, c));
    const sections = [...new Set(shown.map((c) => c.section || ''))];
    const codeBtn = (c) => `<button class="code${open.some((r) => r.codeId === c.id) ? ' rec' : ''}" data-lvcode="${c.id}" style="--c:${esc(c.color)}" title="${c.mode === 'toggle' ? '押して開始・もう一度押して終了' : `押した時刻の${c.pre}秒前〜${c.post}秒後`}">
            <span class="cn">${esc(c.name)}</span><span class="cm">${keyCap(c.key)}${c.mode === 'toggle' ? '<em>⏯</em>' : ''}<b>${counts[c.id] || ''}</b></span>
            ${open.some((r) => r.codeId === c.id) ? '<span class="recl">● 記録中</span>' : ''}</button>`;
    const score = side ? [['得点', t.sides.of.points], ['失点', t.sides.df.points]] : [['得点', t.total.points]];
    const target = open.length ? `記録中の${open.length}本に付きます` : sel && !sel.deleted ? `選んだ「${esc(codeName(s, sel.codeId))}」に付きます` : '記録中か、「直近の記録」で選んだ記録に付きます';
    const nextQ = L.nextName(s);
    const lastText = !p ? `先に「${nextQ} を開始」を押すと記録できます` : V.last && V.last.text ? `直前: ${V.last.text}` : `記録済み ${L.live(s).length}本`;
    el.innerHTML = `<div class="lv-page lv-rec4${side ? ' side-' + side : ''}${side && s.dead ? ' dead' : ''}${p ? '' : ' idle'}">${head(s)}
      ${p && L.longPeriod(s, now) ? `<div class="lv-alert">${esc(p.name)} が30分を超えています。終了の押し忘れではありませんか？ <button class="btn sm" data-lv="endAt">終わった時刻を入れて終了</button></div>` : ''}
      ${clashes.length ? `<div class="lv-warn lv-clash">⚠ キーが重なっています（コード・ラベルの方が効きます）: ${esc(clashes.join('、'))}</div>` : ''}
      <div class="lv-zones">
        <div class="panel lv-za"><div class="lv-clockrow">
          <div><div class="muted small">${p ? esc(p.name) + ' 進行中（時計は止めません）' : last ? esc(last.name) + ` 終了（全${L.live(s).length}本）` : '開始前'}</div><div class="lv-time" id="lvTime">${fmtT(p ? L.elapsed(p, now) : 0)}</div></div>
          <div class="lv-score" title="記録した成功シュートから数えた点（フリースローは入りません）">${score.map(([n, v]) => `<div><small>${n}</small><b>${v}</b></div>`).join('')}<small class="muted">記録から</small></div>
          <div class="hspacer"></div>
          <div class="lv-za-btns">${UNDO.id === s.sessionId && UNDO.past.length ? `<button class="btn sm sec" data-lv="undo" title="1つ前の操作を元に戻す（⌘Z）">↶ 元に戻す</button>` : ''}${p ? `<button class="btn sm sec" data-lv="mark" title="⌘Return">⚑ 目印（⌘Return）</button>
            ${canCancel ? '<button class="btn sm sec" data-lv="cancelQ">開始を取り消す</button>' : ''}
            <button class="btn danger" data-lv="endQ">${esc(p.name)} を終了</button>`
    : `${last ? `<button class="btn sm sec" data-lv="reopen">${esc(last.name)} の終了を取り消す</button>` : ''}
            ${s.periods.length >= 4 ? '<button class="btn sm sec" data-lv="startOT">延長（OT）を開始</button>' : ''}
            <button class="btn" data-lv="startQ">▶ ${esc(nextQ)} を開始</button>`}</div>
        </div>
          <div class="lv-last${p ? '' : ' idle-hint'}" id="lvLast" role="status" aria-live="polite">${esc(lastText)}</div>
          ${side ? `<div class="lv-sidehead"><div class="seg lv-sides">${Object.entries(L.SIDES).map(([k, n]) => `<button data-lv="side" data-side="${k}" class="${side === k && !s.dead ? 'on' : ''}" aria-pressed="${side === k && !s.dead}">${n}</button>`).join('')}<button data-lv="dead" class="${s.dead ? 'on dead' : ''}" aria-pressed="${!!s.dead}">${s.dead ? '再開' : '止まった'}</button></div>${keyCap(L.SIDE_KEY)}${keyCap(L.DEAD_KEY)}<b>${s.dead ? '<span class="lv-dead-pill">停止中</span> ' : ''}${L.SIDES[side]}${nth ? ` ${nth}回目` : ''}</b></div>
          <div class="lv-tagrow"><span>始まり方</span><div class="lbtns">${L.SITUATIONS.map((x) => chip('data-lvsit', x, (poss || {}).situation === x.id)).join('')}</div></div>` : ''}
        </div>
        <div class="panel lv-zb">
          ${side === 'df' ? `<div class="lv-tagrow"><span>守り方</span><div class="lbtns">${L.DEFENSES.map((x) => chip('data-lvdef', x, (poss || {}).defense === x.id)).join('')}</div></div>`
    : `<div class="lv-tagrow lv-cov${casc && casc.hot ? ' hot' : ''}"><span>相手の守り</span><div class="lbtns">${L.COVERAGES.map((x) => chip('data-lvcov', x, casc && casc.r.coverage === x.id, casc && casc.hot ? keyCap(x.key) : '')).join('')}<small class="muted">${casc ? esc(codeName(s, casc.r.codeId)) + (casc.hot ? ' に、数字キーで付けられます' : ' に付きます') : 'PnR・DHO を押すと付けられます'}</small></div></div>`}
          <div class="lv-codes" id="lvCodes">${sections.length > 1 || sections[0]
    ? sections.map((n) => `<div class="lv-sec">${esc(n || 'その他')}</div><div class="codegrid flat">${shown.filter((c) => (c.section || '') === n).map(codeBtn).join('')}</div>`).join('')
    : `<div class="codegrid">${shown.map(codeBtn).join('')}</div>`}</div>
          <div class="lv-tags"><div class="muted small">ラベルと印：${target}</div>
            ${groups.filter(([, ls]) => ls.length).map(([g, ls]) => `<div class="lv-tagrow"><span>${esc(g.name)}</span><div class="lbtns">${ls.map((l) => `<button class="lbl${have.has(l.id) ? ' on' : ''}" data-lvlabel="${l.id}" style="--c:${esc(g.color || NO_COLOR)}">${esc(l.name)}${keyCap(l.key)}</button>`).join('')}</div></div>`).join('')}
            ${side ? `<div class="lv-tagrow"><span>打った形</span><div class="lbtns">${L.QUALITIES.map((x) => chip('data-lvqual', x, (poss || {}).quality === x.id, combo(x.key))).join('')}</div></div>
            <div class="lv-tagrow"><span>終わり方</span><div class="lbtns">${L.ENDS.map((x) => chip('data-lvend', x, (poss || {}).end === x.id, combo(x.key))).join('')}</div></div>` : ''}
            <div class="lv-tagrow flags"><span>振り返り</span><div class="lbtns">${L.FLAGS.map((f) => `<button class="lbl${flagged.has(f.id) ? ' on' : ''}" data-lvflag="${f.id}" style="--c:#C9A227">★ ${f.name}${keyCap(f.key)}</button>`).join('')}</div></div>
          </div>
        </div>
        <div class="lv-zc">
          <div class="panel lv-list"><div class="ph">記録中 <small>${open.length}本</small></div><div class="lv-scroll" id="lvOpen">
            ${open.map((r) => `<div class="lv-item pick${r.id === V.selId ? ' on' : ''}${isJust(r.id) ? ' just' : ''}" data-over="${r.id}" data-lv="select" data-id="${r.id}" style="--c:${esc(codeColor(s, r.codeId))}">
              <b>${esc(codeName(s, r.codeId))}</b><small><span data-since="${r.id}"></span> ${esc(labelNames(s, r.labels))}</small>
              <span class="lv-acts"><button class="btn xs" data-lv="endRec" data-id="${r.id}">終了</button><button class="btn xs sec" data-lv="del" data-id="${r.id}">取消</button></span></div>`).join('') || '<p class="muted small">ありません。</p>'}</div></div>
          <div class="panel lv-courtbox"><div class="ph">打点 <small>打った場所を押す</small><div class="hspacer"></div>${targets.some((r) => r.spot) ? '<button class="link" data-lv="noSpot">消す</button>' : ''}</div>
            <div class="lv-courtfit">${court(targets.filter((r) => r.spot).map((r) => ({ ...r.spot, ...L.shotOf(s, r) })), { pick: true })}</div></div>
          <div class="panel lv-list"><div class="ph">直近の記録</div><div class="lv-scroll" id="lvHist">
            ${[...s.records].filter((r) => r.endMs != null || r.deleted).reverse().slice(0, 40).map((r) => `<div class="lv-item pick${r.id === V.selId ? ' on' : ''}${r.deleted ? ' gone' : ''}${isJust(r.id) ? ' just' : ''}" data-lv="select" data-id="${r.id}" style="--c:${esc(codeColor(s, r.codeId))}">
              <b>${esc(codeName(s, r.codeId))}</b><small>${esc(pName(s, r.periodId))} ${fmtT(r.startMs)} ${esc(labelNames(s, r.labels))}${flagNames(r) ? ' ★' + flagNames(r) : ''}</small>
              <span class="lv-acts"><button class="btn xs sec" data-lv="${r.deleted ? 'undel' : 'del'}" data-id="${r.id}">${r.deleted ? '戻す' : '取消'}</button></span></div>`).join('') || '<p class="muted small">まだありません。</p>'}</div></div>
        </div>
        ${timelinePanel()}
      </div></div>`;
    for (const [k, v] of Object.entries(scroll)) if ($(k, el)) $(k, el).scrollTop = v;
    tick();
    layoutTimeline();
  }

  /** コード・ラベルのキーが、この画面の決まったキーと重なっている所（コード・ラベルが優先なので、決まった方はキーで押せない） */
  function keyClashes(s) {
    const fixed = new Map(L.FLAGS.map((x) => [x.key, `振り返りの「${x.name}」`]));
    if (s.defs.useSides) {
      fixed.set(L.SIDE_KEY, '攻守の切り替え'); fixed.set(L.DEAD_KEY, '「止まった」');
      for (const x of L.SITUATIONS) fixed.set(x.key, `始まり方の「${x.name}」`);
      for (const x of L.DEFENSES) fixed.set(x.key, `守り方の「${x.name}」`);
    }
    return [...s.defs.codes, ...s.defs.labels].filter((x) => x.key && fixed.has(x.key.toLowerCase()))
      .map((x) => `${x.key.toUpperCase()}（「${x.name}」と${fixed.get(x.key.toLowerCase())}）`);
  }

  // ---- タイマーに連動したタイムライン（横はクォーター開始からの時間。上の帯=攻守、下=コードごと）
  const tlPeriod = () => L.period(V.s, V.tlPeriod) || L.running(V.s) || V.s.periods[V.s.periods.length - 1] || null;
  function timelinePanel() {
    const s = V.s; const p = tlPeriod();
    const chips = s.periods.length > 1 ? `<div class="seg sm">${s.periods.map((x) => `<button data-lv="tlq" data-id="${x.id}" class="${p && x.id === p.id ? 'on' : ''}">${esc(x.name)}</button>`).join('')}</div>` : '';
    const spans = [[0, '全体'], [300, '5分'], [60, '1分'], ...(s.defs.useSides ? [[-1, '直近3回']] : [])];
    const zoom = `<div class="seg sm">${spans.map(([v, n]) => `<button data-lv="tlspan" data-v="${v}" class="${V.tlSpan === v ? 'on' : ''}">${n}</button>`).join('')}</div>`;
    const recs = p ? L.live(s).filter((r) => r.periodId === p.id) : [];
    // 記録のあるコードを上に。ないコードの段も出しておく（後から足せるように）
    const has = (id) => recs.some((r) => r.codeId === id);
    const ids = [...new Set([...s.defs.codes.map((c) => c.id), ...recs.map((r) => r.codeId)])];
    const rows = p ? [...ids.filter(has), ...ids.filter((id) => !has(id))] : [];
    const poss = p && s.defs.useSides ? (s.sides || []).filter((e) => e.periodId === p.id) : [];
    const nth = (e) => L.possessions(s).filter((x) => x.side === e.side).indexOf(e) + 1;
    const tagText = (e) => [[L.SITUATIONS, e.situation], [L.DEFENSES, e.defense], [L.ENDS, e.end]].map(([d, v]) => (d.find((x) => x.id === v) || {}).name).filter(Boolean).join('・');
    return `<div class="panel lv-zd"><div class="ph">タイムライン <small>${p ? esc(p.name) + '・帯を押すと選び、端をドラッグで長さを直せます。段を2回押すと後から足せます' : ''}</small><div class="hspacer"></div>${chips}${zoom}</div>
      <div class="lv-ltl" id="lvLTL"><div class="lv-ltl-top"><div class="lv-ltl-ruler"><span></span><div class="lv-ltl-lane" id="lvRuler"></div></div>
        ${poss.length ? `<div class="lv-ltl-row"><span>攻守</span><div class="lv-ltl-lane">${poss.map((e, i) => `<i class="lv-poss ${e.side}" data-from="${e.atMs}" data-to="${poss[i + 1] ? poss[i + 1].atMs : ''}">${e.side === 'dead' || e.resume ? '' : `${L.SIDES[e.side]} ${nth(e)}${tagText(e) ? '・' + tagText(e) : ''}`}</i>`).join('')}</div></div>` : ''}</div>
        ${rows.map((id) => `<div class="lv-ltl-row${has(id) ? '' : ' none'}"><span style="--c:${esc(codeColor(s, id))}">${esc(codeName(s, id))}</span><div class="lv-ltl-lane" data-code="${id}">
          ${recs.filter((r) => r.codeId === id).map((r) => `<i class="lv-ltl-block${r.id === V.selId ? ' on' : ''}${r.endMs == null ? ' rec' : ''}" data-lv="select" data-id="${r.id}" style="--c:${esc(codeColor(s, id))}" title="${esc(codeName(s, id))}">${flagNames(r) ? '★' : ''}${esc(labelNames(s, r.labels))}${r.id === V.selId ? `<s class="lv-h l"></s>${r.endMs == null ? '' : '<s class="lv-h r"></s>'}` : ''}</i>`).join('')}</div></div>`).join('') || '<p class="muted small pad">クォーターを開始すると、ここに出ます。</p>'}
        <div class="lv-ltl-over"><div class="lv-ltl-lane">${p ? s.marks.filter((m) => m.periodId === p.id).map((m) => `<i class="lv-ltl-mark" data-at="${m.atMs}" title="目印 ${fmtT(m.atMs)} ${esc(m.name)}">⚑</i>`).join('') : ''}<b class="lv-ltl-now" id="lvNow"></b></div></div>
      </div></div>`;
  }
  /** 今の時刻に合わせて位置と幅だけ直す（押している途中のものが作り直されないように） */
  function layoutTimeline() {
    const s = V.s; const p = s && tlPeriod(); const box = $('#lvLTL', el);
    if (!p || !box) return;
    const now = L.elapsed(p, Date.now());
    const recs = L.live(s).filter((r) => r.periodId === p.id);
    const end = Math.max(now, ...recs.map((r) => r.endMs || 0));
    let len; let from = 0;
    if (V.tlSpan > 0) { len = V.tlSpan * 1000; from = Math.max(0, now - len * 0.9); } // 今を右の方に置いて追いかける
    else if (V.tlSpan < 0) { // 直近3回の攻守
      const e = L.possessions(s, p.id).slice(-3)[0];
      from = e ? e.atMs : 0; len = Math.max(20000, (now - from) * 1.08);
    } else len = Math.max(60000, end * 1.05);
    // ドラッグしている間は、目盛りを動かさない
    if (V.drag) ({ from, len } = V.drag);
    box.dataset.from = from; box.dataset.len = len;
    const pct = (ms) => ((ms - from) / len) * 100;
    const put_ = (x, a, b) => { x.style.left = pct(a) + '%'; x.style.width = Math.max(0.4, pct(b) - pct(a)) + '%'; };
    for (const x of $$('.lv-ltl-block', box)) {
      const r = L.record(s, x.dataset.id); if (!r) continue;
      const d = V.drag && V.drag.id === r.id ? V.drag : null;
      put_(x, d && d.edge === 'l' ? d.ms : r.startMs, d && d.edge === 'r' ? d.ms : r.endMs == null ? now : r.endMs);
    }
    for (const x of $$('.lv-poss', box)) put_(x, +x.dataset.from, x.dataset.to === '' ? now : +x.dataset.to);
    for (const x of $$('.lv-ltl-mark', box)) x.style.left = pct(+x.dataset.at) + '%';
    $('#lvNow', box).style.left = pct(now) + '%';
    const step = [5, 10, 30, 60, 120, 300, 600].find((v) => (v * 1000) / len >= 0.09) || 1200;
    let ticks = '';
    for (let t = Math.ceil(from / (step * 1000)) * step * 1000; t < from + len; t += step * 1000) ticks += `<u style="left:${pct(t)}%">${fmtTime(t / 1000)}</u>`;
    $('#lvRuler', box).innerHTML = ticks;
  }
  /** 選んだ帯の端をドラッグして、始まり・終わりを直す */
  function edgeDown(e) {
    const h = e.target.closest('.lv-h'); if (!h || V.readOnly) return;
    e.preventDefault();
    const block = h.closest('.lv-ltl-block'); const box = $('#lvLTL', el);
    const r = L.record(V.s, block.dataset.id); const p = L.period(V.s, r.periodId);
    const width = block.parentElement.getBoundingClientRect().width;
    const edge = h.classList.contains('l') ? 'l' : 'r';
    const from = +box.dataset.from; const len = +box.dataset.len;
    const base = edge === 'l' ? r.startMs : r.endMs; const x0 = e.clientX;
    const limit = (ms) => Math.round(edge === 'l'
      ? clamp(ms, 0, (r.endMs == null ? L.elapsed(p, Date.now()) : r.endMs) - 300)
      : clamp(ms, r.startMs + 300, Math.max(r.endMs, L.elapsed(p, Date.now()))));
    V.drag = { id: r.id, edge, ms: base, from, len };
    dragging((ev) => { V.drag.ms = limit(base + ((ev.clientX - x0) / width) * len); layoutTimeline(); }, (ev) => {
      const ms = V.drag.ms; V.drag = null;
      if (ev.type === 'pointercancel' || ms === base) return layoutTimeline();
      act((s) => L.editRecord(s, r.id, edge === 'l' ? { startMs: ms } : { endMs: ms }, Date.now()));
    });
  }
  /** 段の空いている所を2回押すと、そのコードを後から足す */
  function laneDouble(e) {
    if (V.stage !== 'record' || e.target.closest('.lv-ltl-block')) return;
    const lane = e.target.closest('.lv-ltl-lane[data-code]'); const p = V.s && tlPeriod();
    if (!lane || !p) return;
    const box = $('#lvLTL', el); const rc = lane.getBoundingClientRect();
    const ms = +box.dataset.from + ((e.clientX - rc.left) / rc.width) * +box.dataset.len;
    if (ms > L.elapsed(p, Date.now())) return toast('今より後には足せません');
    act((s) => { const r = L.addRecord(s, p.id, lane.dataset.code, ms, Date.now()); V.selId = r.id; noteLast(`後から追加: ${codeName(s, r.codeId)}（${fmtT(r.startMs)}）`, r.id); });
  }
  /** 相手の守り方を付ける先: 押した直後のコード（1.5秒は数字キー）か、選んでいる PnR・DHO の記録 */
  function cascadeTarget() {
    const hot = V.cascade && Date.now() < V.cascade.until;
    const id = hot ? V.cascade.id : V.selId || (V.cascade || {}).id;
    const r = id && L.record(V.s, id);
    return r && !r.deleted && L.isCascade(L.codeDef(V.s, r.codeId)) ? { r, hot } : null;
  }
  function tick() {
    if (V.stage !== 'record' || !V.s) return;
    if (V.cascade && V.cascade.hot && Date.now() >= V.cascade.until) { V.cascade.hot = false; return render(); }
    if (V.last && V.last.id && Date.now() - V.last.at >= 3500) {
      V.last.id = '';
      for (const x of $$('.lv-item.just', el)) x.classList.remove('just');
    }
    const s = V.s; const p = L.running(s); if (!p) return;
    layoutTimeline();
    const now = Date.now();
    const t = $('#lvTime', el); if (t) t.textContent = fmtT(L.elapsed(p, now));
    const over = new Set(L.overdue(s, now));
    for (const x of $$('[data-since]', el)) { const r = L.record(s, x.dataset.since); if (r) x.textContent = fmtT(L.elapsed(p, now) - r.startMs) + (over.has(r.id) ? ` ⚠ ${s.defs.warnSec}秒を超えています` : ''); }
    for (const x of $$('[data-over]', el)) x.classList.toggle('over', over.has(x.dataset.over));
  }

  // ---------------------------------------------------------------- 集計
  function breakdownPanels(b) {
    const table = (title, rows, head, cells) => (rows.length ? `<div class="panel"><div class="ph">${title}</div><div class="lv-tscroll"><table class="lv-table"><thead><tr><th></th>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>
      ${rows.map((x) => `<tr><td>${esc(x.name)}</td>${cells(x).map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>` : '');
    const per = (x) => [x.n, x.points, (x.points / x.n).toFixed(2)];
    const shot = (x) => [x.n, x.shot ? `${x.made}/${x.shot}` : '—', x.points];
    const all = [
      table('攻撃の始まり方', b.situationOf, ['回数', '点', '1回あたり'], per),
      table('守備の始まり方', b.situationDf, ['回数', '失点', '1回あたり'], per),
      table('守り方ごと', b.defense, ['回数', '失点', '1回あたり'], per),
      table('相手の守りごと（PnR・DHO）', b.coverage, ['回数', '成功/本', '点'], shot),
      table('打った形', b.quality, ['回数', '成功/本', '点'], shot),
      table('終わり方', b.end, ['回数'], (x) => [x.n]),
    ].join('');
    return all ? `<div class="lv-breakdown">${all}</div>` : '';
  }
  function renderStats() {
    const s = V.s; const t = L.stats(s, V.statP);
    const rate = (m, a) => (a ? Math.round((m / a) * 100) + '%' : '—');
    const frac = (m, a) => (a ? `${m}/${a}` : '—');
    const per = (x) => (x.possessions ? (x.points / x.possessions).toFixed(2) : '—');
    const hasResult = s.defs.labels.some((l) => l.name === '成功' || l.name === '失敗');
    const openN = L.openRecords(s).filter((r) => !V.statP || r.periodId === V.statP).length;
    const card = (name, value, sub = '') => `<div class="lv-stat"><span>${name}</span><b>${value}</b><small>${sub}</small></div>`;
    const periods = [['', '全部'], ...s.periods.map((p) => [p.id, p.name])];
    const p = L.running(s);
    if (!t.total.count && !V.statP) {
      el.innerHTML = `<div class="lv-page">${head(s)}
        ${p ? `<div class="lv-alert">${esc(p.name)} は記録中です。この画面ではキーで記録できません。 <button class="btn sm" data-lv="stage" data-stage="record">記録に戻る</button></div>` : ''}
        <div class="empty big"><h3>まだ記録がありません</h3><p>「記録」でプレーを記録すると、ここに成功率・攻撃/守備ごとの集計・ショットチャートが自動で出ます。</p><button class="btn" data-lv="stage" data-stage="record">${p ? '記録に戻る' : '記録を始める'}</button></div></div>`;
      return;
    }
    el.innerHTML = `<div class="lv-page">${head(s)}
      ${p ? `<div class="lv-alert">${esc(p.name)} は記録中です。この画面ではキーで記録できません。 <button class="btn sm" data-lv="stage" data-stage="record">記録に戻る</button></div>` : ''}
      ${s.periods.length > 1 ? `<div class="seg sm">${periods.map(([id, n]) => `<button data-lv="statP" data-id="${id}" class="${V.statP === id ? 'on' : ''}">${esc(n)}</button>`).join('')}</div>` : ''}
      <div class="lv-stats">
        ${card('記録した本数', `${t.total.count}本`, openN ? `記録中 ${openN}本` : V.statP ? pName(s, V.statP) : '全クォーター')}
        ${card('シュート', frac(t.total.made, t.total.made + t.total.missed), rate(t.total.made, t.total.made + t.total.missed))}
        ${card('2P', frac(t.total.p2m, t.total.p2a), rate(t.total.p2m, t.total.p2a))}
        ${card('3P', frac(t.total.p3m, t.total.p3a), rate(t.total.p3m, t.total.p3a))}
        ${s.defs.useSides ? card('攻撃1回あたりの点', per(t.sides.of), `${t.sides.of.points}点 ／ ${t.sides.of.possessions}回`) + card('守備1回あたりの失点', per(t.sides.df), `${t.sides.df.points}点 ／ ${t.sides.df.possessions}回`) : card('点', t.total.points)}
      </div>
      <p class="muted small">ラベルの「成功」「失敗」「2P」「3P」「レイアップ」の名前で数えます（フリースローは点に入りません）。同時に付いた結果は1本として数えます。${hasResult ? '' : '<br><b class="lv-warn">この記録のラベルには「成功」「失敗」がないので、成功率と点は出ません。</b>'}</p>
      ${s.defs.useSides ? breakdownPanels(t.breakdown) : ''}
      <div class="panel"><div class="ph">コードごと</div>
        <div class="lv-tscroll"><table class="lv-table"><thead><tr><th>コード</th><th>回数</th><th>成功 / 失敗</th><th>成功率</th><th>2P</th><th>3P</th><th>点</th></tr></thead><tbody>
        ${t.codes.map((c) => `<tr><td><i class="dot" style="background:${esc(codeColor(s, c.codeId))}"></i> ${esc(codeName(s, c.codeId))}</td><td>${c.count}</td><td>${c.made} / ${c.missed}</td><td>${rate(c.made, c.made + c.missed)}</td><td>${frac(c.p2m, c.p2a)}</td><td>${frac(c.p3m, c.p3a)}</td><td>${c.points}</td></tr>`).join('')}
        </tbody></table></div>${t.codes.length ? '' : '<p class="muted small">このクォーターの記録はまだありません。</p>'}</div>
      <div class="lv-cols">
        <div class="panel"><div class="ph">ショットチャート <small><b class="lv-ok">●</b> 成功　<b class="lv-warn">✕</b> 失敗</small></div>${court(t.shots)}${t.shots.length ? '' : '<p class="muted small">打点を押した記録がまだありません。</p>'}</div>
        <div class="panel"><div class="ph">振り返りの印 <small>押すと「記録の確認」で絞り込んで開きます</small></div>
          ${L.FLAGS.map((f) => `<button type="button" class="lv-row pick lv-flagrow" data-lv="seeFlag" data-id="${f.id}" title="記録の確認で「${f.name}」を見る"><span class="lv-grow">★ ${f.name}</span><b>${t.flags[f.id]}本</b><span class="lv-chev" aria-hidden="true">›</span></button>`).join('')}</div>
      </div></div>`;
  }

  // ---------------------------------------------------------------- 記録の確認
  const matchStatusFilter = (st, f) => !f || (f === 'hold' ? st === 'open' || st === 'unassigned' || st === 'error' : st === f);
  function renderCheck() {
    const s = V.s; const games = gameMap();
    const sc = L.statusCounts(s, games);
    const allSorted = sortedRecords(s);
    const list = allSorted.filter((r) => (!V.flag || (r.flags || []).includes(V.flag)) && matchStatusFilter(L.status(s, r, games), V.stFilter));
    const gone = s.records.filter((r) => r.deleted);
    const stTabs = [['', `すべて ${sc.total}`], ['hold', `要対応 ${sc.hold}`], ['warn', `注意あり ${sc.warn}`], ['synced', `割り当て済み ${sc.synced}`], ['confirmed', `確定済み ${sc.confirmed}`], ['changed', `変更あり ${sc.changed}`]]
      .filter(([k]) => !k || k === V.stFilter || (k === 'hold' ? sc.hold > 0 : sc[k] > 0));
    el.innerHTML = `<div class="lv-page">${head(s)}
      <div class="panel"><div class="ph">記録 <small>${sc.total}本 ・ ${HERE}に${saveError ? '保存できていません' : '保存済み'}。時刻はクォーター開始からの分:秒</small><div class="hspacer"></div><button class="link" data-lv="history">直した履歴</button>${sc.total ? '<button class="btn sm sec" data-lv="stage" data-stage="assign">映像に割り当て →</button>' : ''}</div>
        ${sc.total ? `<div class="lv-filterbar"><div class="seg sm lv-stbar">${stTabs.map(([k, n]) => `<button data-lv="stFilter" data-id="${k}" class="${V.stFilter === k ? 'on' : ''}">${n}</button>`).join('')}</div>
          <div class="seg sm">${[['', '全印'], ...L.FLAGS.map((f) => [f.id, '★ ' + f.name])].map(([id, n]) => `<button data-lv="flagFilter" data-id="${id}" class="${V.flag === id ? 'on' : ''}">${n}</button>`).join('')}</div></div>` : ''}
        <div class="lv-tscroll"><table class="lv-table"><thead><tr><th>期</th><th>コード</th><th>開始</th><th>終了</th><th>ラベル</th><th>印</th><th>メモ</th><th>状態</th><th></th></tr></thead><tbody>
        ${list.map((r) => { const conv = L.convert(s, r, games); const st = L.status(s, r, games); const sub = conv.error && st !== 'open' ? REASON[conv.error] : st === 'warn' && conv.warnings.length ? conv.warnings.map((w) => WARN[w]).join('・') : ''; return `<tr data-id="${r.id}">
          <td>${esc(pName(s, r.periodId))}</td>
          <td><select class="sel sm" data-ed="codeId">${s.defs.codes.map((c) => `<option value="${c.id}"${c.id === r.codeId ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</select></td>
          <td><input class="inp lv-t" data-ed="startMs" value="${fmtT(r.startMs)}"></td>
          <td>${r.endMs == null ? '記録中' : `<input class="inp lv-t" data-ed="endMs" value="${fmtT(r.endMs)}">`}</td>
          <td><button class="link" data-lv="labels" data-id="${r.id}">${esc(labelNames(s, r.labels)) || '＋ ラベル'}</button></td>
          <td class="lv-flags">${L.FLAGS.map((f) => `<button class="lbl${(r.flags || []).includes(f.id) ? ' on' : ''}" data-lv="rowFlag" data-id="${r.id}" data-flag="${f.id}" title="${f.name}" style="--c:#C9A227">${f.short}</button>`).join('')}</td>
          <td><input class="inp" data-ed="note" value="${esc(r.note)}" maxlength="200"></td>
          <td class="small lv-stcell"><span class="lv-st st-${st}">${STATUS[st]}</span>${sub ? `<div class="lv-st-sub">${esc(sub)}</div>` : ''}</td>
          <td><button class="btn xs sec" data-lv="del" data-id="${r.id}">取消</button></td></tr>`; }).join('')}
        </tbody></table></div>
        ${list.length ? '' : sc.total ? `<p class="muted small">条件に合う記録はありません。 <button class="link" data-lv="clearFilter">絞り込みを解除</button></p>` : '<p class="muted small">記録はまだありません。</p>'}</div>
      ${gone.length ? `<div class="panel"><div class="ph">取り消した記録</div>${gone.map((r) => `<div class="lv-row gone"><div class="lv-grow">${esc(codeName(s, r.codeId))} <small class="muted">${esc(pName(s, r.periodId))} ${fmtT(r.startMs)}</small></div><button class="btn xs sec" data-lv="undel" data-id="${r.id}">元に戻す</button></div>`).join('')}</div>` : ''}
      ${s.marks.length ? `<div class="panel"><div class="ph">目印 <small>タイムアウトなど。映像に合わせるときに使います</small></div>${s.marks.map((m) => `<div class="lv-row"><span>${esc(pName(s, m.periodId))} ${fmtT(m.atMs)}</span><input class="inp lv-grow" data-mark="${m.id}" value="${esc(m.name)}" placeholder="名前（例: タイムアウト）" maxlength="40"><button class="btn xs sec" data-lv="delMark" data-id="${m.id}">削除</button></div>`).join('')}</div>` : ''}
    </div>`;
  }
  async function editLabelsOf(id) {
    const s = V.s; const r = L.record(s, id); if (!r) return;
    const res = await modal('ラベル', s.defs.labelGroups.map((g) => `<div class="fld"><span>${esc(g.name)}${g.exclusive ? '（どれか1つ）' : ''}</span>${s.defs.labels.filter((l) => l.groupId === g.id).map((l) => `<label class="ck"><input type="checkbox" name="${l.id}"${r.labels.includes(l.id) ? ' checked' : ''}> ${esc(l.name)}</label>`).join('')}</div>`).join(''), [['cancel', 'キャンセル', 'sec'], ['ok', '保存', '']]);
    if (res.act !== 'ok') return;
    let next = [...r.labels];
    for (const l of s.defs.labels) if (res.vals[l.id] !== undefined && res.vals[l.id] !== r.labels.includes(l.id)) next = L.withLabel(s, next, l.id, res.vals[l.id]);
    act((x) => L.editRecord(x, id, { labels: next }, Date.now()));
  }
  function history() {
    const s = V.s;
    const what = (e) => { const r = L.record(s, e.id); return r ? `${codeName(s, r.codeId)}（${pName(s, r.periodId)} ${fmtT(r.startMs)}）` : ''; };
    modal('直した履歴', `<div class="lv-log">${[...s.log].reverse().slice(0, 300).map((e) => `<div class="small">${new Date(e.at).toLocaleTimeString('ja-JP')} ・ ${OPS[e.op] || e.op} ${esc(what(e))}${e.op === 'edit' ? ' ' + esc(Object.keys(e.after).map((k) => `${{ startMs: '開始', endMs: '終了', codeId: 'コード', labels: 'ラベル', note: 'メモ' }[k]}: ${k.endsWith('Ms') ? `${fmtT(e.before[k])}→${fmtT(e.after[k])}` : '変更'}`).join('、')) : ''}</div>`).join('')}</div>`, [['ok', '閉じる', '']], { width: 560 });
  }

  // ---------------------------------------------------------------- 映像に割り当て
  function buildAssign() {
    el.innerHTML = `<div class="lv-page lv-assign">${head(V.s)}
      <ol class="lv-steps" id="lvSteps"></ol>
      <div class="lv-cols wide">
        <div class="lv-col">
          <div class="lv-row"><span>映像</span><select class="sel lv-grow" id="lvGame"></select></div>
          <div class="vwrap"><video id="lvVideo" preload="auto"></video><div class="vmsg hidden" id="lvMsg"></div></div>
          <div class="transport"><button data-seek="-10">«10</button><button data-seek="-1">‹1</button><button data-seek="play" class="play">▶</button><button data-seek="1">1›</button><button data-seek="10">10»</button>
            <button data-seek="f-1" title="1コマ戻る（, キー）">◂コマ</button><button data-seek="f1" title="1コマ進む（. キー）">コマ▸</button>
            <span class="tc" id="lvTc"></span><div class="hspacer"></div>
            <div class="seg sm" id="lvRate" title="再生の速さ">${[0.5, 1, 2, 3].map((r) => `<button data-rate="${r}"${r === 1 ? ' class="on"' : ''} aria-pressed="${r === 1}">${r}x</button>`).join('')}</div>
            <div class="seg sm" id="lvZoom"><button data-zoom="1">全体</button><button data-zoom="4">4倍</button><button data-zoom="16">16倍</button></div></div>
          <div class="panel"><div class="ph">タイムライン <small>クォーターを下からドラッグして置きます。置いたものはドラッグで動かせます</small></div>
            <div class="lv-tl" id="lvTL"><div class="lv-track" id="lvTrack"></div></div>
            <div class="lv-tray" id="lvTray"></div></div>
        </div>
        <div class="lv-col" id="lvSide"></div>
      </div></div>`;
    V.player = new Player($('#lvVideo'), { onError: () => { const m = $('#lvMsg'); m.textContent = '映像を開けませんでした。「試合映像」で確かめてください。'; m.classList.remove('hidden'); } });
    const v = $('#lvVideo');
    v.addEventListener('click', () => V.player.toggle());
    v.addEventListener('timeupdate', playhead);
    v.addEventListener('seeked', playhead);
    attachScrub($('.vwrap', el), { getPlayer: () => V.player });
    $('#lvTrack').addEventListener('pointerdown', trackDown);
    $('#lvTray').addEventListener('pointerdown', trayDown);
  }
  async function loadGame(id, t = 0) {
    V.gameId = id;
    renderAssignParts();
    $('#lvMsg').classList.add('hidden');
    if (id) await V.player.load(id, t);
    playhead();
  }
  const duration = () => (game(V.gameId) || {}).duration || (V.player && V.player.duration) || 0;
  function playhead() {
    if (V.stage !== 'assign' || !V.player) return;
    const h = $('#lvHead', el); const d = duration();
    if (h && d) h.style.left = (V.player.time / d) * 100 + '%';
    const tc = $('#lvTc', el); if (tc) tc.textContent = `${fmtTime(V.player.time, true)} / ${fmtTime(d)}`;
    const b = $('[data-seek="play"]', el); if (b) b.textContent = V.player.paused ? '▶' : '❚❚';
  }
  /** この映像に置いてある区間: [{ g, from, to }]（映像の秒） */
  function placed() {
    const s = V.s;
    const out = [];
    for (const p of s.periods) for (const g of L.segments(s, p.id)) {
      const a = L.anchorsOf(s, g);
      if (g.gameId !== V.gameId || !a.length) continue;
      out.push({ g, p, from: L.mapMs(a, g.fromMs).sec, to: L.mapMs(a, L.segmentEnd(s, g)).sec });
    }
    return out;
  }
  function renderAssignParts() {
    const s = V.s; const games = gameMap(); const d = duration();
    const videos = videoGames();
    const sel = $('#lvGame');
    sel.innerHTML = `<option value="">${videos.length ? '映像を選んでください' : '再生できる映像がありません'}</option>` + videos.map((g) => `<option value="${g.id}"${g.id === V.gameId ? ' selected' : ''}>${esc(g.date || '')} ${esc(g.title)}</option>`).join('');
    $$('#lvZoom button').forEach((b) => b.classList.toggle('on', +b.dataset.zoom === V.zoom));
    const track = $('#lvTrack');
    track.style.width = V.zoom * 100 + '%';
    const pct = (sec) => (d ? (sec / d) * 100 : 0);
    const step = [10, 30, 60, 300, 600, 1800].find((x) => d / x <= 8 * V.zoom) || 3600;
    const placedList = placed();
    track.innerHTML = d ? [...Array(Math.floor(d / step) + 1)].map((_, i) => `<span class="lv-tick" style="left:${pct(i * step)}%">${fmtTime(i * step)}</span>`).join('')
      + placedList.map(({ g, p, from, to }) => {
        const w = Math.max(to - from, 1);
        const inside = (sec) => ((sec - from) / w) * 100;
        const a = L.anchorsOf(s, g);
        return `<div class="lv-block${g.anchors.length ? '' : ' guess'}" data-seg="${g.id}" style="left:${pct(from)}%;width:${pct(w)}%"><b>${esc(p.name)}</b>
          ${L.live(s).filter((r) => r.periodId === p.id && L.segmentAt(s, p.id, r.startMs) === g && r.endMs != null).map((r) => `<i class="lv-rec-mark${r.id === V.selId ? ' on' : ''}" style="left:${inside(L.mapMs(a, r.startMs).sec)}%;width:${Math.max(0.3, ((r.endMs - r.startMs) / 1000 / w) * 100)}%;background:${esc(codeColor(s, r.codeId))}"></i>`).join('')}
          ${g.anchors.map((x) => `<i class="lv-pin" style="left:${inside(x.videoSec)}%" title="合わせた点">▼</i>`).join('')}</div>`;
      }).join('') + '<div class="lv-head-line" id="lvHead"></div>' : `<p class="muted small pad">${videos.length ? '上で映像を選んでください。' : 'まだ再生できる映像がありません。「試合映像」で映像を登録してから割り当ててください。'}</p>`;
    const free = s.periods.flatMap((p) => L.segments(s, p.id).map((g) => ({ g, p }))).filter(({ g }) => g.gameId !== V.gameId || !L.anchorsOf(s, g).length);
    const hint = V.gameId && !placedList.length && free.length ? '<span class="muted small lv-tray-hint">下のクォーターをタイムラインへドラッグするか、右の「開始を今の位置に」を押してください：</span>' : '';
    $('#lvTray').innerHTML = hint + free.map(({ g, p }) => `<span class="lv-chip" data-seg="${g.id}">⠿ ${esc(p.name)}${g.fromMs ? ` ${fmtT(g.fromMs)}〜` : ''}${g.gameId && games[g.gameId] && g.gameId !== V.gameId ? '（別の映像に置き済み）' : ''}</span>`).join('');
    renderSide();
    playhead();
  }
  /** 進み具合の表示: 映像を選ぶ → クォーターの位置を合わせる → 確定 */
  function renderSteps() {
    const box = $('#lvSteps', el); if (!box) return;
    const s = V.s;
    const segs = s.periods.flatMap((p) => L.segments(s, p.id));
    const set = segs.filter((g) => g.gameId && L.anchorsOf(s, g).length).length;
    const done = [!!V.gameId || set > 0, segs.length > 0 && set === segs.length, Object.keys(s.confirmed).length > 0];
    const now = done.indexOf(false);
    box.innerHTML = ['映像を選ぶ', `クォーターの位置を合わせる（${set}/${segs.length}）`, 'クリップに確定する']
      .map((n, i) => `<li class="${done[i] ? 'done' : ''}${i === now ? ' now' : ''}">${done[i] ? '✓' : i + 1} ${n}</li>`).join('');
  }
  function renderSide() {
    const s = V.s; const games = gameMap(); const here = !!V.gameId;
    renderSteps();
    const anySet = s.periods.some((p) => L.segments(s, p.id).some((g) => g.gameId && L.anchorsOf(s, g).length));
    const segPanel = s.periods.flatMap((p) => L.segments(s, p.id).map((g) => ({ g, p }))).map(({ g, p }) => {
      const notes = L.segmentNotes(s, g);
      const mine = g.gameId && g.gameId === V.gameId;
      const b = (k, n, extra = '') => `<button class="btn xs sec" data-lv="${k}" data-seg="${g.id}" ${extra}>${n}</button>`;
      return `<div class="lv-seg"><div><b>${esc(p.name)}</b>${g.fromMs || g.toMs != null ? ` <small>${fmtT(g.fromMs)}〜${g.toMs != null ? fmtT(g.toMs) : ''}</small>` : ''} <small class="muted">${g.gameId ? esc((games[g.gameId] || {}).title || '映像が見つかりません') : '未割り当て'}</small></div>
        ${notes.map((n) => `<div class="lv-warn">⚠ ${NOTE[n]}</div>`).join('')}
        <div class="lv-btns">${here ? b('aStart', '開始を今の位置に') + (mine ? b('aEnd', '終了を今の位置に') : b('guess', '時計から推定して置く')) : ''}
          ${g.gameId ? b('unassign', '割り当てを外す') : ''}${g.fromMs ? b('join', '前の区間とつなげる') : ''}</div>
        ${g.anchors.map((a) => `<div class="lv-anchor"><button class="link" data-lv="goto" data-seg="${g.id}" data-sec="${a.videoSec}">${{ start: '開始', end: '終了', pin: '固定', mark: '目印' }[a.kind]} ${fmtT(a.liveMs)} → 映像 ${fmtT(a.videoSec * 1000)}</button>
          <input class="inp lv-t" data-anchor="${g.id}" data-live="${a.liveMs}" data-kind="${a.kind}" value="${fmtT(a.videoSec * 1000)}" title="映像の時刻（分:秒）を直せます"><button class="x" data-lv="delAnchor" data-seg="${g.id}" data-live="${a.liveMs}" aria-label="この位置合わせを削除" title="この位置合わせを削除">×</button></div>`).join('')}</div>`;
    }).join('') || '<p class="muted small">クォーターの記録がありません。</p>';
    const marks = s.marks.map((m) => `<div class="lv-row"><span class="lv-grow">⚑ ${esc(pName(s, m.periodId))} ${fmtT(m.atMs)} ${esc(m.name)}</span>${here ? `<button class="btn xs sec" data-lv="aMark" data-id="${m.id}">今の位置に合わせる</button>` : ''}</div>`).join('');
    const recs = sortedRecords(s).map((r) => {
      const c = L.convert(s, r, games);
      return `<div class="lv-row pick${r.id === V.selId ? ' on' : ''}" data-lv="select" data-id="${r.id}"><i class="dot" style="background:${esc(codeColor(s, r.codeId))}"></i>
        <div class="lv-grow"><b>${esc(codeName(s, r.codeId))}</b> <small class="muted">${esc(pName(s, r.periodId))} ${fmtT(r.startMs)}${c.error ? ` ・ ${REASON[c.error]}` : ` → 映像 ${fmtTime(c.start)}〜${fmtTime(c.end)}`}</small>${c.warnings.length ? `<small class="lv-warn">⚠ ${c.warnings.map((w) => WARN[w]).join('、')}</small>` : ''}</div>
        ${c.error ? '' : `<button class="btn xs sec" data-lv="play" data-id="${r.id}">▶</button>`}</div>`;
    }).join('');
    const side = $('#lvSide');
    const sc = L.statusCounts(s, games);
    const scroll = $('#lvRecs', side) ? $('#lvRecs', side).scrollTop : 0;
    side.innerHTML = `
      <div class="lv-confirm-box"><button class="btn lv-confirm${anySet && sc.ready ? '' : ' sec'}" data-lv="confirm">クリップに確定する…</button>
        <div class="lv-ready small">確定できる記録 <b>${sc.ready}本</b>${sc.warn ? ` ・ 注意あり <b class="lv-warn-inline">${sc.warn}本</b>` : ''}${sc.hold ? ` ・ 保留 <b>${sc.hold}本</b>` : ''}</div></div>
      <div class="panel"><div class="ph">クォーターと位置合わせ</div>${segPanel}${marks}</div>
      <div class="panel"><div class="ph">記録 <small>押して選び、ずれていれば合わせる</small></div>
        ${V.selId && here ? '<div class="lv-btns"><button class="btn xs" data-lv="pin">選んだ記録の開始を今の位置に合わせる</button><button class="btn xs sec" data-lv="split">選んだ記録の前で区間を分ける</button></div>' : ''}
        <div class="lv-recs" id="lvRecs">${recs}</div></div>`;
    $('#lvRecs', side).scrollTop = scroll;
  }
  const secAt = (clientX) => { const r = $('#lvTrack').getBoundingClientRect(); return ((clientX - r.left) / r.width) * duration(); };
  function dragging(move, up) {
    const done = (e) => { removeEventListener('pointermove', move); removeEventListener('pointerup', done); removeEventListener('pointercancel', done); up(e); };
    addEventListener('pointermove', move); addEventListener('pointerup', done); addEventListener('pointercancel', done);
  }
  /** 置いてある区間のドラッグ（ずらす）。動かさずに離したら、その場面へ */
  function trackDown(e) {
    if (!duration()) return;
    e.preventDefault();
    const block = e.target.closest('.lv-block');
    const x0 = e.clientX; const t0 = secAt(x0); let moved = false;
    dragging((ev) => {
      if (Math.abs(ev.clientX - x0) > 3) moved = true;
      if (moved && block) block.style.transform = `translateX(${ev.clientX - x0}px)`;
      else if (moved) V.player.seek(secAt(ev.clientX));
    }, (ev) => {
      if (!moved) return V.player.seek(t0);
      if (!block || ev.type === 'pointercancel') return renderAssignParts();
      const s = V.s; const g = L.segment(s, block.dataset.seg);
      const from = L.mapMs(L.anchorsOf(s, g), g.fromMs).sec;
      act((x) => L.place(x, g.id, V.gameId, from + secAt(ev.clientX) - t0, Date.now()));
    });
  }
  /** 下の一覧からタイムラインへドラッグして置く */
  function trayDown(e) {
    const chip = e.target.closest('.lv-chip'); if (!chip) return;
    if (!duration()) return toast('先に映像を選んでください');
    e.preventDefault();
    const ghost = chip.cloneNode(true); ghost.classList.add('ghost'); document.body.appendChild(ghost);
    const at = (ev) => { ghost.style.left = ev.clientX + 'px'; ghost.style.top = ev.clientY - 12 + 'px'; };
    at(e);
    dragging(at, async (ev) => {
      ghost.remove();
      const r = $('#lvTL').getBoundingClientRect();
      if (ev.type === 'pointercancel' || ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top - 10 || ev.clientY > r.bottom + 10) return;
      const sec = clamp(secAt(ev.clientX), 0, duration());
      if (await mayMove(chip.dataset.seg)) act((x) => L.place(x, chip.dataset.seg, V.gameId, sec, Date.now()));
    });
  }
  /** 別の映像に置いた区間を移すと、合わせた点が消えるので確かめる */
  async function mayMove(segId) {
    const g = L.segment(V.s, segId);
    if (!g.gameId || g.gameId === V.gameId || !g.anchors.length) return true;
    return confirmBox('この映像に置き直しますか？', '別の映像で合わせた位置は消えます。', '置き直す');
  }

  // ---------------------------------------------------------------- 確定（クリップにする）
  const possTags = (r) => { const e = r.poss && L.possessions(V.s).find((x) => L.possId(x) === r.poss); return e ? { situation: e.situation || '', defense: e.defense || '' } : {}; };
  const flagLists = (items) => L.FLAGS.map((flag) => ({ flag, list: items.filter((i) => i.want && (i.record.flags || []).includes(flag.id)) })).filter((x) => x.list.length);
  const playlistName = (flag) => {
    const d = new Date(V.s.createdAt);
    return `${flag.name}（${d.getMonth() + 1}/${d.getDate()}${V.s.memo ? ' ' + V.s.memo : ''}）`;
  };
  /** 印の付いたクリップをプレイリストに入れる。2回目は足りない分だけ足す（並べ替えた順は変えない） */
  function fillPlaylist(flag, list, now) {
    const s = V.s;
    const ids = list.map((i) => i.clipId).filter((id) => S.db.clips.some((c) => c.id === id));
    if (!ids.length) return 0;
    s.playlists = s.playlists || {};
    const cur = s.playlists[flag.id] ? get('playlists', s.playlists[flag.id]) : null;
    if (cur) {
      const rows = plRows(cur);
      const have = new Set(rows.flatMap((r) => r.items));
      const add = ids.filter((id) => !have.has(id));
      if (!add.length) return 0;
      rows[rows.length - 1].items.push(...add);
      savePlRows(cur.id, rows);
    } else {
      s.playlists[flag.id] = rid();
      put('playlists', { id: s.playlists[flag.id], name: playlistName(flag), items: ids, rows: [{ id: rid(), name: '1', color: '', items: ids, showTitle: false }], visibility: defaultVisibility('clips'), createdAt: now, updatedAt: now });
    }
    return 1;
  }
  async function confirm() {
    if (V.readOnly) return toast('新しい版のアプリで作った記録です。この版では確定できません', 'err', 6000);
    const s = V.s; const games = gameMap();
    // 他の人の「自分だけ」も含めて調べる（二重に作らないため。画面には出さない）
    const all = KFRMerge.mergeTeam(TEAM.team, TEAM.files, S.me, { withPrivate: true }).db.clips;
    const { items, removes } = L.plan(s, { games, clips: Object.fromEntries(all.map((c) => [c.id, c])), me: S.me });
    const by = (a) => items.filter((i) => i.action === a);
    const line = (i) => `${esc(codeName(s, i.record.codeId))}（${esc(pName(s, i.record.periodId))} ${fmtT(i.record.startMs)}）`;
    const checks = (list, on) => list.map((i) => `<label class="ck"><input type="checkbox" name="c_${i.record.id}"${on ? ' checked' : ''}> ${line(i)}</label>`).join('');
    const block = (title, list, body) => (list.length ? `<div class="fld"><span>${title}（${list.length}本）</span>${body}</div>` : '');
    const gone = removes.filter((x) => x.cur);
    const targets = [...new Set(items.filter((i) => i.want).map((i) => i.want.gameId))].map((id) => game(id)).filter(Boolean);
    const differs = targets.filter((g) => gameMode(g) !== s.target || gameList(g) !== s.defs.codeListId || gameLabelSet(g) !== s.defs.labelSetId || (s.target === 'scout' && s.defs.scoutTeamId && g.scoutTeamId !== s.defs.scoutTeamId));
    const fresh = (g) => !g.mode && !S.db.clips.some((c) => c.gameId === g.id);
    const warned = items.filter((i) => i.want && i.warnings.length);
    const missingCodes = items.filter((i) => i.want && !code(i.record.codeId));
    const res = await modal('クリップに確定する', `
      ${Object.keys(s.confirmed).length ? '<div class="lv-alert">この記録は、前に取り込んだ分があります。同じクリップを書き換えるので、二重には増えません。</div>' : ''}
      <p>新しく作る <b>${by('create').length}</b>本 ・ 書き換える <b>${by('update').length}</b>本 ・ 変わらない <b>${by('same').length}</b>本</p>
      ${by('foreign').length ? `<div class="lv-alert">別の人・別の端末がすでに取り込んだクリップがあります（重複）。そのままにします。書き換える場合はチェックしてください。</div>${block('取り込み済み', by('foreign'), checks(by('foreign'), false))}` : ''}
      ${block('分析タブで直してあるクリップ（チェックすると、ライブコーディングの内容で上書き）', by('conflict'), checks(by('conflict'), false))}
      ${block('前に作って、消されたクリップ（チェックすると、もう一度作る）', by('recreate'), checks(by('recreate'), false))}
      ${block('記録を取り消したので要らないクリップ（チェックすると削除）', gone, gone.map((x) => `<label class="ck"><input type="checkbox" name="r_${x.recordId}" checked> ${esc(clipTitle(x.cur))} ${fmtTime(x.cur.start)}</label>`).join(''))}
      ${block('保留（確定しません）', by('hold'), by('hold').map((i) => `<div class="small">${line(i)} … ${REASON[i.conv.error]}</div>`).join(''))}
      ${warned.length ? `<div class="lv-alert">位置に注意がある記録が ${warned.length}本あります。先に「映像に割り当て」で確かめることをおすすめします。</div>` : ''}
      ${missingCodes.length ? `<div class="lv-alert">今のチームにないコードの記録が ${missingCodes.length}本あります（「コードなし」と表示されます）。</div>` : ''}
      ${differs.length ? `<div class="fld"><span>試合の分析の設定が記録と違います（チェックすると、チーム全員の設定を記録に合わせます）</span>${differs.map((g) => `<label class="ck"><input type="checkbox" name="g_${g.id}"${fresh(g) ? ' checked' : ''}> ${esc(g.title)}（今: ${esc(modeText(g))}）</label>`).join('')}</div>` : ''}
      ${flagLists(items).length ? `<div class="fld"><span>振り返りの印のプレイリスト</span>${flagLists(items).map(({ flag, list }) => `<label class="ck"><input type="checkbox" name="p_${flag.id}" checked> 「${esc(playlistName(flag))}」に ${list.length}本を入れる</label>`).join('')}</div>` : ''}
      <p class="muted small">作るクリップの公開範囲は「${VIS[defaultVisibility('clips')]}」です。あなたのタイムラインに出ます。</p>`,
    [['cancel', 'キャンセル', 'sec'], ['ok', '確定する', '']], { width: 600 });
    if (res.act !== 'ok') return;
    const v = res.vals;
    const delItems = gone.filter((x) => v['r_' + x.recordId]);
    if (delItems.length && !(await confirmBox(`${delItems.length}本のクリップを削除しますか？`, '取り消した記録から前に作ったクリップです。⌘Z では戻せません。', '削除して確定する'))) return;

    const now = Date.now();
    let made = 0; let changedN = 0;
    for (const i of items) {
      if (!i.want) continue;
      const chosen = !!v['c_' + i.record.id];
      const isNew = i.action === 'create' || (i.action === 'recreate' && chosen);
      const over = i.action === 'update' || (chosen && (i.action === 'conflict' || i.action === 'foreign'));
      if (isNew || over) {
        const data = { id: i.clipId, ...i.want, live: { session: s.sessionId, records: [i.record.id], capture: s.capture, flags: i.record.flags || [], spot: i.record.spot || null, coverage: i.record.coverage || '', ...possTags(i.record) }, updatedAt: now };
        if (isNew) Object.assign(data, { mode: s.target, visibility: defaultVisibility('clips'), title: '', note: i.record.note, createdAt: now });
        put('clips', data, { silent: true });
        if (isNew) made++; else changedN++;
        L.markConfirmed(s, i.record.id, i.want, S.me, now);
      } else if (i.action === 'same' || i.action === 'conflict') L.markConfirmed(s, i.record.id, i.want, S.me, now);
    }
    changed('clips');
    for (const x of removes) {
      if (!x.cur) { L.unconfirm(s, x.recordId, now); continue; }
      if (!v['r_' + x.recordId]) continue;
      // 削除できるのは作った人とコーチ・管理者。できなければ知らせて、対応は残す
      const [ok] = deletable('clips', S.db.clips.some((c) => c.id === x.clipId) ? [x.clipId] : []);
      if (ok) { del('clips', [ok]); L.unconfirm(s, x.recordId, now); }
      else toast('削除できないクリップがありました（他の人が作ったクリップです）', 'err', 8000);
    }
    for (const g of differs) {
      if (!v['g_' + g.id]) continue;
      const patch = { id: g.id, mode: s.target, codeListId: s.defs.codeListId, labelSetId: s.defs.labelSetId };
      if (s.target === 'scout' && s.defs.scoutTeamId) Object.assign(patch, { scoutTeamId: s.defs.scoutTeamId, scoutTeam: s.defs.scoutTeam });
      put('games', patch);
    }
    let lists = 0;
    for (const { flag, list } of flagLists(items)) if (v['p_' + flag.id]) lists += fillPlaylist(flag, list, now);
    persist(); render();
    let saved = false;
    try { saved = await api.teamFlush(); } catch (_) {}
    if (!saved) return toast(`クリップは作りましたが、チームのフォルダにはまだ保存できていません（${HERE}に控えてあります）`, 'err', 10000);
    const first = items.find((i) => i.want);
    toast(`クリップに確定しました（新しく${made}本・書き換え${changedN}本${lists ? `・プレイリスト${lists}件` : ''}）`, '', 8000, first ? ['分析で開く', () => openAnalyze(first.want.gameId, first.want.start)] : null);
  }

  // ---------------------------------------------------------------- 操作
  function render() {
    if (S.tab !== 'live') return;
    if (V.stage !== 'assign' && V.player) { V.player.pause(); V.player = null; }
    if (V.stage === 'list' || !V.s) { V.stage = 'list'; renderList(); }
    else if (V.stage === 'record') renderRecord();
    else if (V.stage === 'stats') renderStats();
    else if (V.stage === 'check') renderCheck();
    else {
      if (!V.player || !$('#lvVideo', el)) {
        buildAssign();
        if (!V.gameId) V.gameId = (V.s.sync.segments.find((g) => g.gameId) || {}).gameId || '';
        loadGame(V.gameId);
      } else renderAssignParts();
    }
    banner(); tabDot();
  }

  async function click(b) {
    const k = b.dataset.lv; const id = b.dataset.id; const segId = b.dataset.seg; const now = Date.now;
    const t = () => V.player.time;
    if (k === 'new') return newSession();
    if (k === 'clearq') { V.q = ''; return renderListBody(); }
    if (k === 'open') return open(V.list[+b.dataset.i]);
    if (k === 'trash') {
      const s = V.list[+b.dataset.i].session;
      if (!(await confirmBox('この記録をゴミ箱へ移しますか？', `${L.live(s).length}本の記録があります。${window.KFR_WEB ? '30日の間は、一覧の下のゴミ箱から戻せます。' : '完全には消えません（このMacの FilmRoomLibrary/live/ゴミ箱 に残ります）。'}⌘Z では戻せません。確定したクリップは残ります。`, 'ゴミ箱へ移す'))) return;
      try { await api.liveTrash(s.sessionId); dirty.delete(s.sessionId); } catch (e) { return toast('移せませんでした: ' + e.message, 'err', 8000); }
      await loadList(); render();
      return toast('記録をゴミ箱へ移しました（⌘Z では戻せません。30日以内なら下の「ゴミ箱」から元に戻せます）', '', 7000);
    }
    if (k === 'untrash') { try { await api.liveRestore(id); } catch (e) { return toast('戻せませんでした: ' + e.message, 'err', 8000); } await loadList(); return render(); } // ウェブ版だけ
    if (k === 'back') { V.stage = 'list'; V.s = null; V.last = null; V.stFilter = ''; await loadList(); return render(); }
    if (k === 'stage') { V.stage = b.dataset.stage; return render(); }
    if (k === 'tlspan') { V.tlSpan = +b.dataset.v; return render(); }
    if (k === 'tlq') { V.tlPeriod = id; return render(); }
    if (k === 'side') return act((s) => { L.setSide(s, b.dataset.side, now()); noteLast(`${L.SIDES[b.dataset.side]}に切り替えました`); });
    if (k === 'dead') return act((s) => { L.toggleDead(s, now()); noteLast(s.dead ? '停止中にしました' : '再開しました'); });
    if (k === 'statP') { V.statP = id; return render(); }
    if (k === 'flagFilter') { V.flag = id; return render(); }
    if (k === 'stFilter') { V.stFilter = id; return render(); }
    if (k === 'clearFilter') { V.stFilter = ''; V.flag = ''; return render(); }
    if (k === 'seeFlag') { V.flag = id; V.stFilter = ''; V.stage = 'check'; return render(); }
    if (k === 'rowFlag') return act((s) => { const r = L.record(s, id); const f = b.dataset.flag; r.flags = (r.flags || []).includes(f) ? r.flags.filter((x) => x !== f) : [...(r.flags || []), f]; });
    if (k === 'noSpot') return act((s) => L.setSpot(s, null, V.selId, now()));
    if (k === 'startQ' || k === 'startOT') { V.tlPeriod = ''; return act((s) => L.startPeriod(s, now(), { overtime: k === 'startOT' })); }
    if (k === 'undo') return undoLive();
    if (k === 'endQ') {
      const p = L.running(V.s); const at = now();
      const n = L.openRecords(V.s).length;
      if (!(await confirmBox(`${p.name} を終了しますか？`, n ? `記録中の${n}本も、ここで終了します。` : 'タイマーを止めます。', '終了する'))) return;
      return act((s) => L.endPeriod(s, at)); // 終了の時刻は、ボタンを押した時
    }
    if (k === 'endAt') {
      const p = L.running(V.s);
      const r = await promptBox('終わった時刻', `${p.name} の開始から何分:何秒で終わりましたか`, '10:00');
      if (r === null) return;
      const ms = parseT(r);
      if (ms === null) return toast('「12:30」の形で入れてください', 'err');
      return act((s) => L.endPeriod(s, now(), p.startedAt + ms));
    }
    if (k === 'reopen') return act((s) => { const p = L.reopenPeriod(s, now()); noteLast(`${p.name} の終了を取り消しました`); });
    if (k === 'cancelQ') return act((s) => { L.cancelPeriod(s, now()); noteLast('開始を取り消しました'); });
    if (k === 'mark') return act((s) => { L.addMark(s, now()); noteLast('目印を残しました'); toast('目印を残しました'); });
    if (k === 'endRec') return act((s) => { const r = L.endRecord(s, id, now()); if (r) noteLast(`記録終了: ${codeName(s, r.codeId)}`, r.id); });
    if (k === 'del') {
      const sid = V.s && V.s.sessionId;
      const targetRec = V.s && L.record(V.s, id);
      const nm = targetRec ? codeName(V.s, targetRec.codeId) : '記録';
      act((s) => { L.setDeleted(s, id, true, now()); noteLast(`取消: ${nm}`, id); });
      if (targetRec && V.stage !== 'check') toast(`「${nm}」を取り消しました`, '', 6000, ['元に戻す', () => {
        if (V.s && V.s.sessionId === sid && (L.record(V.s, id) || {}).deleted) act((x) => { L.setDeleted(x, id, false, now()); noteLast(`元に戻しました: ${nm}`, id); });
      }]);
      return;
    }
    if (k === 'undel') return act((s) => { L.setDeleted(s, id, false, now()); const r = L.record(s, id); if (r) noteLast(`元に戻しました: ${codeName(s, r.codeId)}`, r.id); });
    if (k === 'delMark') return act((s) => L.removeMark(s, id, now()));
    if (k === 'select') { V.selId = V.selId === id ? null : id; return V.stage === 'assign' ? renderAssignParts() : render(); }
    if (k === 'labels') return editLabelsOf(id);
    if (k === 'history') return history();
    if (k === 'confirm') return confirm();
    // ---- 映像に割り当て
    if (k === 'play') { const c = L.convert(V.s, L.record(V.s, id), gameMap()); if (c.gameId !== V.gameId) await loadGame(c.gameId, c.start); return V.player.playRange(c.gameId, c.start, c.end); }
    if (k === 'goto') { const g = L.segment(V.s, segId); if (g.gameId !== V.gameId) return loadGame(g.gameId, +b.dataset.sec); return V.player.seek(+b.dataset.sec); }
    if (k === 'aStart') {
      const g = L.segment(V.s, segId); const at = t();
      if (g.gameId === V.gameId && g.anchors.length) return act((s) => L.setAnchor(s, segId, { kind: 'start', liveMs: g.fromMs, videoSec: at }, now()));
      if (await mayMove(segId)) act((s) => L.place(s, segId, V.gameId, at, now()));
      return;
    }
    if (k === 'aEnd') { const g = L.segment(V.s, segId); const at = t(); return act((s) => L.setAnchor(s, segId, { kind: 'end', liveMs: L.segmentEnd(s, g), videoSec: at }, now())); }
    if (k === 'guess') {
      if (!(await mayMove(segId))) return;
      act((s) => L.assignGame(s, segId, V.gameId, now()));
      if (!L.anchorsOf(V.s, L.segment(V.s, segId)).length) toast('この映像に合わせた区間がまだないので、推定できません。先にどれか1つを置いてください', 'err', 6000);
      return;
    }
    if (k === 'unassign') return act((s) => L.assignGame(s, segId, '', now()));
    if (k === 'join') return act((s) => L.joinSegment(s, segId, now()));
    if (k === 'delAnchor') return act((s) => L.removeAnchor(s, segId, +b.dataset.live, now()));
    if (k === 'aMark' || k === 'pin') {
      const at = t();
      const item = k === 'pin' ? L.record(V.s, V.selId) : V.s.marks.find((m) => m.id === id);
      if (!item) return;
      const liveMs = k === 'pin' ? item.startMs : item.atMs;
      const g = L.segmentAt(V.s, item.periodId, liveMs);
      if (g.gameId !== V.gameId) return toast('先に、このクォーターをこの映像に置いてください');
      return act((s) => L.setAnchor(s, g.id, { liveMs, videoSec: at, kind: k === 'pin' ? 'pin' : 'mark', markId: k === 'pin' ? null : id }, now()));
    }
    if (k === 'split') { const r = L.record(V.s, V.selId); if (r) return act((s) => { L.splitSegment(s, r.periodId, r.startMs, now()); toast('区間を分けました。後ろの区間を、映像に置いてください'); }); }
  }

  /** 印・打点: 付ける先がないときは知らせる */
  const mark = (fn, label = '') => act((s) => { const ts = fn(s); if (!ts.length) toast('記録中か、「直近の記録」で選んだ記録に付きます'); else if (label) noteLast(`${label}（${ts.length}本）`, ts[0].id); });
  /** コードを押す。今の攻守で出していないコードは、押し間違いを防ぐために記録しない */
  function code_(id) {
    const c = L.codeDef(V.s, id);
    if (c && !L.codeShown(V.s, c)) return toast(`「${c.name}」は${L.SIDES[c.side]}のコードです。${L.SIDE_KEY.toUpperCase()} で切り替えてください`, '', 4000);
    act((s) => {
      const r = L.pressCode(s, id, Date.now());
      if (r.type === 'start') noteLast(`記録開始: ${c.name}`, r.record.id);
      else if (r.type === 'end') noteLast(`記録終了: ${c.name}（${fmtT(r.record.endMs - r.record.startMs)}）`, r.record.id);
      else noteLast(`記録: ${c.name}（${fmtT(r.record.startMs)}〜）`, r.record.id);
      // 始めた直後は、数字キーで相手の守り方を付けられる
      if (r.type !== 'end') V.cascade = L.isCascade(c) ? { id: r.record.id, until: Date.now() + 1500, hot: true } : null;
    });
  }
  const possTag = (key, value) => act((s) => {
    const e = L.setPossTag(s, key, value, V.selId, Date.now());
    if (!e) return toast('クォーターを開始してから付けてください');
    const defs = { situation: L.SITUATIONS, defense: L.DEFENSES, quality: L.QUALITIES, end: L.ENDS }[key] || [];
    const nm = (defs.find((x) => x.id === value) || {}).name || value;
    noteLast(e[key] === value ? `攻撃項目: ${nm}` : `解除: ${nm}`);
  });
  const coverage = (value) => act((s) => {
    const t = cascadeTarget();
    if (!t) return toast('PnR・DHO を記録するか、選んでから押してください');
    const r = L.setCoverage(s, t.r.id, value, Date.now());
    const nm = (L.COVERAGES.find((x) => x.id === value) || {}).name || value;
    noteLast(`${codeName(s, t.r.codeId)}: ${r && r.coverage === value ? nm : nm + 'を解除'}`, t.r.id);
    if (V.cascade) V.cascade.until = 0;
  });
  const POSS_ATTR = { lvsit: 'situation', lvdef: 'defense', lvqual: 'quality', lvend: 'end' };

  el.addEventListener('pointerdown', edgeDown);
  let laneAt = { t: 0, x: 0, lane: null }; // 段を2回押したか（iPad では dblclick が届かないことがあるので、自分で数える）
  el.addEventListener('click', (e) => {
    if (e.target.closest('.lv-h')) return;
    const lane = !e.target.closest('.lv-ltl-block') && e.target.closest('.lv-ltl-lane[data-code]');
    if (lane) {
      const twice = laneAt.lane === lane.dataset.code && Date.now() - laneAt.t < 500 && Math.abs(e.clientX - laneAt.x) < 24;
      laneAt = { t: twice ? 0 : Date.now(), x: e.clientX, lane: lane.dataset.code };
      if (twice) laneDouble(e);
      return;
    }
    const code = e.target.closest('[data-lvcode]');
    if (code) { code.blur(); return code_(code.dataset.lvcode); }
    const lb = e.target.closest('[data-lvlabel]');
    if (lb) {
      lb.blur();
      return act((s) => {
        const ts = L.pressLabel(s, lb.dataset.lvlabel, V.selId, Date.now());
        if (!ts.length) toast('記録中か、「直近の記録」で選んだ記録に付きます');
        else noteLast(`ラベル「${(L.labelDef(s, lb.dataset.lvlabel) || {}).name || ''}」`, ts[0].id);
      });
    }
    const fl = e.target.closest('[data-lvflag]');
    if (fl) { fl.blur(); return mark((s) => L.pressFlag(s, fl.dataset.lvflag, V.selId, Date.now()), `印「${(L.FLAGS.find((f) => f.id === fl.dataset.lvflag) || {}).name || ''}」`); }
    const cv = e.target.closest('[data-lvcov]');
    if (cv) { cv.blur(); return coverage(cv.dataset.lvcov); }
    for (const [attr, key] of Object.entries(POSS_ATTR)) {
      const x = e.target.closest(`[data-${attr}]`);
      if (x) { x.blur(); return possTag(key, x.dataset[attr]); }
    }
    const ct = e.target.closest('[data-court]');
    if (ct) {
      const r = ct.getBoundingClientRect();
      // viewBox の縦横比に合わせて、余白を除いた中の位置にする
      const k = Math.min(r.width / 150, r.height / 140);
      const x = (e.clientX - r.left - (r.width - 150 * k) / 2) / (150 * k);
      const y = (e.clientY - r.top - (r.height - 140 * k) / 2) / (140 * k);
      return mark((s) => L.setSpot(s, { x, y }, V.selId, Date.now()), '打点を記録しました');
    }
    const seek = e.target.closest('[data-seek]');
    if (seek && V.player) { seek.blur(); V.player.clearRange(); const to = seek.dataset.seek; if (to[0] === 'f') return V.player.step(+to.slice(1)); return to === 'play' ? (V.player.toggle(), setTimeout(playhead, 50)) : V.player.skip(+to); }
    const rb = e.target.closest('[data-rate]');
    if (rb && V.player) { rb.blur(); V.player.rate(+rb.dataset.rate); $$('[data-rate]', el).forEach((b) => pressBtn(b, b === rb)); return; }
    const z = e.target.closest('[data-zoom]');
    if (z) { z.blur(); V.zoom = +z.dataset.zoom; return renderAssignParts(); }
    const b = e.target.closest('[data-lv]');
    if (b) { if (b.blur) b.blur(); click(b); }
  });
  el.addEventListener('change', (e) => {
    const x = e.target;
    if (x.id === 'lvGame') { x.blur(); return loadGame(x.value); }
    if (x.dataset.mark) return act((s) => { s.marks.find((m) => m.id === x.dataset.mark).name = x.value.trim(); }, { redraw: false });
    if (x.dataset.anchor) {
      const ms = parseT(x.value);
      if (ms === null) { toast('「12:30.5」の形で入れてください', 'err'); return renderAssignParts(); }
      return act((s) => L.setAnchor(s, x.dataset.anchor, { liveMs: +x.dataset.live, videoSec: ms / 1000, kind: x.dataset.kind }, Date.now()));
    }
    const ed = x.dataset.ed; const tr = x.closest('tr[data-id]');
    if (!ed || !tr) return;
    let value = x.value;
    if (ed.endsWith('Ms')) { value = parseT(x.value); if (value === null) { toast('「1:23.4」の形で入れてください', 'err'); return render(); } }
    // メモは描き直さない（次の欄に移った直後に消えないように）
    act((s) => L.editRecord(s, tr.dataset.id, { [ed]: value }, Date.now()), { redraw: ed !== 'note' });
  });

  onChange((w) => { if (S.tab === 'live' && V.stage === 'assign' && w === 'games' && V.player) renderAssignParts(); });

  return {
    async show() {
      clearInterval(V.timer); V.timer = setInterval(tick, 200);
      await loadList();
      // 記録中のまま閉じていたら、その記録の画面から
      if (!V.s) { const x = V.list.find((y) => L.running(y.session)); if (x) return open(x); }
      render();
    },
    hide() { clearInterval(V.timer); if (V.player) V.player.pause(); },
    /** 起動したとき: 記録中のものがあれば知らせる */
    async restore() {
      await loadList();
      if (S.tab !== 'live' && V.list.some((x) => L.running(x.session))) toast('ライブコーディングが記録中のままです', 'err', 15000, ['開く', () => setTab('live')]);
    },
    onKey(e) {
      if (!V.s) return;
      if (V.stage === 'assign') { if (V.player && handlePlayerKey(e, V.player)) setTimeout(playhead, 50); return; }
      if (V.stage !== 'record') return;
      if (e.repeat) { e.preventDefault(); return; } // 押しっぱなしで開始・終了が繰り返されないように
      { const cb = comboOf(e); if (cb === 'Meta+z' || cb === 'Meta+Shift+z') { e.preventDefault(); return undoLive(cb === 'Meta+Shift+z'); } }
      if (comboOf(e) === 'Meta+Enter') { e.preventDefault(); return act((s) => { L.addMark(s, Date.now()); noteLast('目印を残しました'); toast('目印を残しました'); }); }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = keyName(e);
      const sides = V.s.defs.useSides;
      // 押した直後の数字キーは、相手の守り方
      if (V.cascade && Date.now() < V.cascade.until) {
        const cov = L.COVERAGES.find((x) => x.key === k);
        if (cov && !e.shiftKey) { e.preventDefault(); return coverage(cov.id); }
        if (k === 'Escape') { V.cascade = null; return render(); }
      }
      if (e.shiftKey && sides) {
        const q = L.QUALITIES.find((x) => x.key === k); const end = L.ENDS.find((x) => x.key === k);
        if (q || end) { e.preventDefault(); return possTag(q ? 'quality' : 'end', (q || end).id); }
      }
      // 攻撃と守備で同じキーを使うコードは、今出ている方
      const same = V.s.defs.codes.filter((x) => x.key && x.key.toLowerCase() === k);
      const c = same.find((x) => L.codeShown(V.s, x)) || same[0];
      if (c) { e.preventDefault(); return code_(c.id); }
      const l = V.s.defs.labels.find((x) => x.key && x.key.toLowerCase() === k);
      if (l) {
        e.preventDefault();
        return act((s) => {
          const ts = L.pressLabel(s, l.id, V.selId, Date.now());
          if (!ts.length) toast('記録中か、「直近の記録」で選んだ記録に付きます');
          else noteLast(`ラベル「${l.name}」`, ts[0].id);
        });
      }
      // ここから下のキーは、チームがコード・ラベルに使っていないときだけ
      const f = L.FLAGS.find((x) => x.key === k);
      if (f) { e.preventDefault(); return mark((s) => L.pressFlag(s, f.id, V.selId, Date.now()), `印「${f.name}」`); }
      if (!sides) return;
      if (k === L.SIDE_KEY) { e.preventDefault(); return act((s) => { const next = s.side === 'df' ? 'of' : 'df'; L.setSide(s, next, Date.now()); noteLast(`${L.SIDES[next]}に切り替えました`); }); }
      if (k === L.DEAD_KEY) { e.preventDefault(); return act((s) => { L.toggleDead(s, Date.now()); noteLast(s.dead ? '停止中にしました' : '再開しました'); }); }
      const sit = L.SITUATIONS.find((x) => x.key === k);
      if (sit) { e.preventDefault(); return possTag('situation', sit.id); }
      const df = L.DEFENSES.find((x) => x.key === k);
      if (df && V.s.side === 'df') { e.preventDefault(); return possTag('defense', df.id); }
    },
  };
})();

/* kfr-build:2.40.0-web-20270103-002049 */

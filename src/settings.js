'use strict';
/* 設定タブ: 自分・チームのフォルダ・メンバー、コードリスト・ラベルの編集、表示（テーマ）、FILM ROOM 共有設定、保存場所 */

/**
 * ver2: カラーテーマ（選んだボタン・モード・リンクの色）。明るさ（ダーク・ライト）とは別に選ぶ。
 * このMacに覚える（localStorage の kfr.accent。ほかの人には影響しない）。CSS は styles.css の [data-accent]
 */
const COLOR_THEMES = [
  ['keio', 'ネイビー', '標準', '#174A86'],
  ['crimson', 'クリムゾン', '赤', '#B3162F'],
  ['court', 'コート', '緑', '#15663B'],
  ['ocean', 'オーシャン', '青緑', '#0A6370'],
  ['violet', 'バイオレット', '紫', '#6438C0'],
  ['sunset', 'サンセット', 'オレンジ', '#8F3D08'],
  ['sakura', 'さくら', 'ピンク', '#A32862'],
  ['rainbow', 'カラフル', 'モードごとに色が変わる', ''],
];
function accentPref() { try { const v = localStorage.getItem('kfr.accent') || 'keio'; return COLOR_THEMES.some(([k]) => k === v) ? v : 'keio'; } catch (_) { return 'keio'; } }
function applyAccent() {
  const v = accentPref();
  if (v === 'keio') delete document.documentElement.dataset.accent; else document.documentElement.dataset.accent = v;
  S.themeRev = (S.themeRev || 0) + 1; // 分析タブのタイムラインの色を読み直す
}
function setAccent(v) { try { localStorage.setItem('kfr.accent', v); } catch (_) {} applyAccent(); }
applyAccent();

S.views.settings = (() => {
  const el = $('#tab-settings');
  const RESERVED = KFRKeyboardMap.STANDARD;

  const ST = { list: null, lset: null, q: '', hit: '', ai: { loaded: false, hasKey: false, keyMask: '', model: KFRAiTeam.DEFAULT_MODEL, status: '', statusKind: '' } };   // 表示中のコードリスト・ラベルセット、設定の検索の言葉、検索で飛んだ先、AI設定状態
  const curLSet = () => { const ls = labelSets(); if (!ST.lset || !ls.some((l) => l.id === ST.lset)) ST.lset = (ls[0] || {}).id || DEFAULT_LSET; return ST.lset; };
  const curList = () => { const ls = codeLists(); if (!ST.list || !ls.some((l) => l.id === ST.list)) ST.list = (ls[0] || {}).id || DEFAULT_LIST; return ST.list; };

  // ---------------------------------------------------------------- キーボードの図（決まりは src/keyboardmap.js。見るだけで、割り当ては下の表・コード・ラベルの設定で変える）
  const KB = { shift: false, key: '', list: null, lset: null };
  const KB_KIND = { player: '映像の操作', code: 'コード', label: 'ラベル', team: 'チームボタン', std: '標準の操作', fixed: '固定の操作' };
  function kbHtml() {
    const ls = codeLists(), ss = labelSets();
    if (!ls.some((l) => l.id === KB.list)) KB.list = curList();
    if (!ss.some((l) => l.id === KB.lset)) KB.lset = curLSet();
    const map = KFRKeyboardMap.build({ actions: keymap(), codes: listCodes(KB.list), labels: setLabels(KB.lset) }, KB.shift);
    const all = map.rows.flat();
    const up = KB.shift ? '⇧' : '';
    const cellBtn = (c) => {
      const tip = c.uses.length ? c.uses.map((u) => u.name).join(' → ') : c.name;
      return `<button type="button" class="kbk k-${c.kind}${c.key === ' ' ? ' wide' : ''}${KB.key === c.key ? ' on' : ''}" data-kbk="${esc(c.key)}" aria-pressed="${KB.key === c.key}" title="${esc(tip)}"><b>${up}${esc(c.cap)}${c.clash ? '<i>!</i>' : ''}</b><span>${esc(c.name)}</span></button>`;
    };
    const sel = (key, list, cur, label) => `<label class="kb-sel"><span class="muted">${label}</span> <select class="sel sm" data-kbsel="${key}">${list.map((l) => `<option value="${esc(l.id)}"${l.id === cur ? ' selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label>`;
    const cur = all.find((c) => c.key === KB.key);
    let info = '<span class="muted">キーを押すと、使い道がここに出ます（図では割り当ては変わりません）</span>';
    if (cur) {
      const li = (u, i) => `<li><b>${esc(u.name)}</b> <span class="muted">${KB_KIND[u.kind]}・${esc(u.where)}${i && cur.clash && !u.apart ? '（上のものが優先されます）' : ''}</span></li>`;
      const lose = cur.kind === 'std' && !cur.uses[0].apart && !KB.shift ? '<p class="muted">コードやラベルに割り当てると、標準の操作は使えなくなります</p>' : '';
      const none = cur.kind === 'none' ? '使い道はありません' : KB.shift ? '空いています（⇧ と一緒のキーは、映像の操作に使えます）' : '空いています（コード・ラベル・映像の操作に使えます）';
      info = `<b class="kb-cap">${up}${esc(cur.cap)}</b>${cur.uses.length ? `<ol>${cur.uses.map(li).join('')}</ol>${lose}` : `<span>${none}</span>`}`;
    }
    const lg = (k, n) => `<span><i class="kb-dot k-${k}"></i>${n}</span>`;
    const group = (title, list) => (list.length ? `<h5>${title}（${list.length}個）</h5><div class="kb-lst">${list.map(cellBtn).join('')}</div>` : '');
    return `<div class="kb" id="kbMap">
      <div class="kb-h">
        <div class="seg sm" role="group" aria-label="⇧（Shift）と一緒に押すか"><button type="button" data-kbshift="0" class="${KB.shift ? '' : 'on'}" aria-pressed="${!KB.shift}">そのまま</button><button type="button" data-kbshift="1" class="${KB.shift ? 'on' : ''}" aria-pressed="${KB.shift}">⇧と一緒</button></div>
        ${sel('list', ls, KB.list, 'コード')}${sel('lset', ss, KB.lset, 'ラベル')}
        <span class="kb-n"><b>空き ${map.free}個</b>${map.clash ? `<b class="kb-w">! 重なり ${map.clash}個</b>` : ''}</span>
      </div>
      <div class="kb-rows">${map.rows.map((r) => `<div class="kb-r">${r.map(cellBtn).join('')}</div>`).join('')}</div>
      <div class="kb-narrow">${group('! 重なっている', all.filter((c) => c.clash))}${group('空き', all.filter((c) => c.kind === 'free'))}${group('使っている', all.filter((c) => c.uses.length && !c.clash))}</div>
      <div class="kb-info" aria-live="polite">${info}</div>
      <div class="kb-lg">${lg('player', '映像の操作')}${lg('code', 'コード・チームボタン')}${lg('label', 'ラベル')}${lg('fixed', '固定・標準の操作')}${lg('free', '空き')}<span><b class="kb-w">!</b> 重なり</span></div>
      <p class="muted small">試合の分析やクリップなどで使うキーです。ライブコーディングのキーは別に割り当てるので、ここには出ません。</p>
    </div>`;
  }
  /** 図だけを描き直す（設定全体を描き直すと、見ている位置が変わるため） */
  function kbDraw() { const b = $('#kbMap', el); if (b) b.outerHTML = kbHtml(); }

  function keyUse(k, self) {
    k = (k || '').toLowerCase();
    if (!k) return '';
    const me = get('codes', self);
    const lid = me ? listOf(me) : curList();
    const c = S.db.codes.find((x) => x.id !== self && listOf(x) === lid && (x.key || '').toLowerCase() === k);
    if (c) return `コード「${c.name}」と重複`;
    const meL = get('labels', self);
    const sid = meL ? setOfLabel(meL) : null;
    const l = S.db.labels.find((x) => x.id !== self && (x.key || '').toLowerCase() === k && (!sid || setOfLabel(x) === sid));
    if (l) return `ラベル「${l.name}」と重複`;
    const pk = playerKeyUse(k); if (pk) return `映像の操作「${pk}」と重複（映像の操作が優先され、キーでは使えません）`;
    if ((k === '1' || k === '2') && meL) return 'フィルムスタディのチームボタンと同じキーです（ラベルが優先され、チームボタンはキーで押せなくなります）';
    if (k === 'i' || k === 'o') return `⇧${k.toUpperCase()} の「選択中クリップの${k === 'i' ? '開始' : '終了'}を今の位置に」より優先され、そちらは使えなくなります`;
    if (k === 'm') return '⇧M は「音を消す / 出す」に使われます（M だけなら、こちらが優先されます）';
    if (RESERVED[k]) return `標準の「${RESERVED[k]}」より優先されます（標準の操作は使えなくなります）`;
    return '';
  }

  // ---------------------------------------------------------------- ラベルのコピー・カット・貼り付け（決め方は src/labelclip.js）
  const LS = { kind: '', ids: new Set(), anchor: '', set: '', clip: null }; // 選んでいるもの（set のラベルセットの中）と、コピー・カットしたもの
  const what = (kind, n) => (kind === 'group' ? `${n}列` : `ラベル${n}個`);
  const groupLabels = (gid) => S.db.labels.filter((l) => (gid ? l.groupId === gid : !get('labelGroups', l.groupId))).sort(byOrder);
  /** 画面に並んでいる順の番号（Shift の範囲と、貼り付けの順番に使う） */
  function shownOrder(kind) {
    const sid = curLSet(), gs = setGroups(sid);
    if (kind === 'group') return gs.map((g) => g.id);
    return [...gs.map((g) => g.id), ...(sid === DEFAULT_LSET ? [''] : [])].flatMap((gid) => groupLabels(gid).map((l) => l.id));
  }
  function clearPick() { LS.kind = ''; LS.ids.clear(); LS.anchor = ''; }
  function pick(kind, id, e) {
    if (LS.kind !== kind || LS.set !== curLSet()) { clearPick(); LS.kind = kind; LS.set = curLSet(); }
    if (e.shiftKey && LS.anchor) for (const x of KFRLabelClip.rangeOf(shownOrder(kind), LS.anchor, id)) LS.ids.add(x);
    else { LS.ids.has(id) ? LS.ids.delete(id) : LS.ids.add(id); LS.anchor = id; }
    render();
  }
  /** 選ぶ操作なら処理して true。□ を押すか、Shift・⌘ を押しながら行を押す */
  function pickClick(e) {
    if (!isCoach()) return false;
    let b = e.target.closest('[data-lsel]');
    if (!b) {
      if (!(e.shiftKey || cmdKey(e)) || e.target.closest('button, label, input[type="color"]')) return false;
      const row = e.target.closest('.lrow[data-coll="labels"], .lbox-h[data-coll="labelGroups"]');
      b = row && row.querySelector('[data-lsel]');
      if (!b) return false;
    }
    e.preventDefault();
    const row = b.closest('[data-coll]');
    pick(row.dataset.coll === 'labelGroups' ? 'group' : 'label', row.dataset.id, e);
    return true;
  }
  function takePick(cut) {
    const ids = shownOrder(LS.kind).filter((id) => LS.ids.has(id));
    if (!ids.length) return;
    LS.clip = { kind: LS.kind, cut, ids };
    clearPick();
    toast(`${what(LS.clip.kind, ids.length)}を${cut ? 'カット' : 'コピー'}しました。${LS.clip.kind === 'group' ? '貼り付けたいラベルセットを開いて「ここに貼り付け」を押してください' : '貼り付けたい列の「ここに貼り付け」を押してください'}`, '', 5000);
    render();
  }
  function pasteClip(groupId) {
    const c = LS.clip; if (!c) return;
    const sid = curLSet();
    const r = KFRLabelClip.planPaste({ ...c, groups: S.db.labelGroups, labels: S.db.labels, setId: sid, groupId, newId: rid });
    if (!r.count) return toast(c.kind === 'group' ? 'このラベルセットにある列です。別のラベルセットを開いて貼り付けてください' : '同じ名前のラベルがもうあります', 'err', 5000);
    if (!get('labelSets', sid)) put('labelSets', { id: sid, name: labelSetName(sid) || '基本', order: 0 }, { silent: true, history: false });
    if (r.groups.length) put('labelGroups', r.groups, { silent: true });
    if (r.labels.length) put('labels', r.labels, { silent: true });
    changed('labelGroups'); changed('labels');
    if (c.cut) LS.clip = null;
    clearPick();
    render();
    undoToast(`${what(c.kind, r.count)}を貼り付けました${r.skipped ? `（同じ名前の${r.skipped}個は飛ばしました）` : ''}`);
  }
  /** ラベルの欄の上の帯（選んでいる数・コピーしたもの） */
  function clipBar() {
    if (!isCoach()) return '';
    const n = LS.ids.size, c = LS.clip;
    const sel = n ? `<b>${what(LS.kind, n)}を選択中</b><button class="btn sm sec" data-lclip="copy">コピー</button><button class="btn sm sec" data-lclip="cut">カット</button><button class="link" data-lclip="none">選択解除</button>` : '';
    const held = c ? `<span>${c.cut ? 'カット' : 'コピー'}中: <b>${what(c.kind, c.ids.length)}</b></span>${c.kind === 'group' ? '<button class="btn sm" data-lclip="paste">ここに貼り付け</button>' : '<span class="muted small">貼り付ける列の下の「ここに貼り付け」を押してください</span>'}<button class="link" data-lclip="drop">やめる</button>` : '';
    const help = sel || held ? '' : '<span class="muted small">□ を押して列やラベルを選ぶと、コピー・カットして別のラベルセットに貼り付けられます（Shift でまとめて、⌘ で1つずつ追加）</span>';
    return `<div class="lclip">${sel}${sel && held ? '<span class="hspacer"></span>' : ''}${held}${help}</div>`;
  }
  function clipAction(a, b) {
    if (a === 'copy' || a === 'cut') return takePick(a === 'cut');
    if (a === 'paste') return pasteClip(b.dataset.gid);
    if (a === 'none') clearPick();
    if (a === 'drop') LS.clip = null;
    render();
  }
  function onKey(e) {
    if (stMenu() !== 'lists' || !isCoach()) return;
    const c = comboOf(e);
    if ((c === 'Meta+c' || c === 'Meta+x') && LS.ids.size) { e.preventDefault(); return takePick(c === 'Meta+x'); }
    if (c === 'Meta+v' && LS.clip) {
      e.preventDefault();
      if (LS.clip.kind === 'group') return pasteClip();
      if (LS.kind === 'group' && LS.ids.size === 1) return pasteClip([...LS.ids][0]);
      return toast('貼り付ける列の下の「ここに貼り付け」を押してください');
    }
    if (c === 'Escape' && (LS.ids.size || LS.clip)) { if (LS.ids.size) clearPick(); else LS.clip = null; render(); }
  }

  // 設定のメニュー（押した項目の欄だけを右に出す。選んだ項目はこのMacに覚える）
  const ST_MENU = [
    ['setup', 'はじめの設定', '最初の準備ができているか、手順で確かめる'],
    ['admin', '管理者用', 'チームのフォルダ・メンバーと権限'],
    ['lists', 'コード設定', 'コードリスト・ラベル・チーム'],
    ['ui', '見た目・操作', '見た目（明るさ・カラーテーマ）・公開範囲の初期値・2本指の操作'],
    ['data', 'データと保存', window.KFR_WEB ? 'この端末に保存した映像・空き' : 'このPCの保存場所'],
    ['ai', 'AI判定（Gemini）', 'クリップのチーム自動判定に使う Gemini の設定'],
    ['keys', 'キーボード操作', 'キーボードの操作と速さ'],
    ['about', 'アプリの情報', 'バージョン・アプリの更新'],
  ];
  const menuItems = () => ST_MENU;
  // 設定の検索（3-6）: [名前, メニュー, 飛ぶ先の欄 data-stfind, 探す言葉]。保存の形は変えない（画面だけ）
  const ST_FIND = [
    ['はじめの設定', 'setup', 'setup', 'はじめ 最初 セットアップ 手順 共有 メンバー 鍵 準備'],
    ['明るさ・カラーテーマ', 'ui', 'ui', '明るさ ダーク ライト 色 テーマ カラー 見た目'],
    ['公開範囲の初期値', 'ui', 'ui', '公開 自分だけ 全員 初期値 既定 クリップ'],
    ['2本指の操作', 'ui', 'ui', 'トラックパッド ジェスチャー 向き スクロール'],
    ['キーボード操作', 'keys', 'keys', 'キー ショートカット 速さ 秒数 早送り 戻し'],
    ['コードリスト', 'lists', 'codes', 'コード ボタン キー リスト'],
    ['ラベル', 'lists', 'labels', 'ラベル キー グループ セット'],
    ['チーム', 'lists', 'teams', 'チーム 対戦相手 登録 名前'],
    ['メンバーと権限', 'admin', 'members', 'メンバー 権限 管理者 コーチ 選手'],
    ['あなた・チームのフォルダ', 'admin', 'account', '名前 フォルダ 共有 アカウント'],
    ['データと保存', 'data', 'data', '保存場所 空き オフライン この端末 ディスク'],
    ['AI判定（Gemini API キー）', 'ai', 'ai', 'ai gemini チーム 自動 ラベル 判定 キー api'],
    ['アプリの情報・更新', 'about', 'about', 'バージョン アップデート 更新 情報'],
  ];
  const ST_MENU_LABEL = Object.fromEntries(ST_MENU.map(([k, n]) => [k, n]));
  const stNorm = (s) => String(s || '').toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  function stFindMatches(qRaw) {
    const q = stNorm(qRaw).trim();
    const all = ST_FIND.filter(([, sg]) => sg !== 'admin' || isAdmin());
    return { q, hits: q ? all.filter(([n, , , words]) => stNorm(n + ' ' + words).includes(q)) : [] };
  }
  function stFindHtml() {
    const { q, hits } = stFindMatches(ST.q);
    const btn = ([n, sg, find]) => `<button type="button" class="stfind-hit" data-stfind-go="${sg}:${find}">${esc(n)}<small>${esc(ST_MENU_LABEL[sg] || '')}</small></button>`;
    const found = !q ? '' : hits.length ? `<span class="muted small">見つかった設定（${hits.length}件・Enterで先頭へ）</span>${hits.map(btn).join('')}` : '<span class="muted small stfind-empty">見つかりませんでした。別の言葉で試してください。</span>';
    return `<div class="stfind">
      <div class="stfind-row">
        <input type="search" class="inp" id="stFind" placeholder="設定を探す（例: 色、キー、公開）" aria-label="設定を探す" value="${esc(ST.q)}" autocomplete="off">
        ${ST.q ? '<button type="button" class="stfind-clr" data-stfind-clr aria-label="検索をクリア" title="検索をクリア">×</button>' : ''}
      </div>
      ${found ? `<div class="stfind-list">${found}</div>` : ''}
    </div>`;
  }
  /** ウェブ版: この端末に保存した映像と、取り置きの量 */
  async function drawWebData() {
    const w = await api.webStorage(); const el = $('#stWeb'); if (!el) return;
    el.innerHTML = `${w.saved.map((x) => `<div class="addrow"><span>${esc((game(x.id) || {}).title || x.title || '（消えた試合）')} <small class="muted">${fmtSize(x.size)}</small></span><div class="hspacer"></div><button class="btn sm sec" data-webdata="${esc(x.id)}">この端末から消す</button></div>`).join('') || '<p class="small">まだありません。「試合映像」の「編集 ▾」→「この端末に保存」で、オフラインでも使えるようになります。</p>'}
      <div class="addrow"><span class="small">見た映像の取り置き: 約${fmtSize(w.seen)}（3GB まで。2回目から速く始まります）</span><div class="hspacer"></div><button class="btn sm sec" data-webdata="">取り置きを消す</button></div>
      <p class="small">ブラウザで使える空き: <b>${w.free == null ? '不明' : '約' + fmtSize(w.free)}</b></p>`;
  }
  /** id があればその試合の保存した映像、なければ見た映像の取り置きを消す（チームのフォルダの映像はそのまま） */
  async function webDataClear(id) {
    try {
      if (id) { setLocal(id, await api.removeGameLocal(id)); toast('この端末から消しました'); } else { await api.clearSeen(); toast('見た映像の取り置きを消しました'); }
    } catch (e) { toast(e.message, 'err'); }
    drawWebData();
  }
  function stMenu() { let v = ''; try { v = localStorage.getItem('kfr.stMenu') || ''; } catch (_) {} const m = menuItems(); return m.some(([k]) => k === v) ? v : (isAdmin() ? 'admin' : isCoach() ? 'lists' : 'setup'); }

  function setupSummaryText() {
    const s = KFRSetupCheck.summary(setupSteps());
    if (s.complete) return s.ask ? `必要な準備は完了（確認 ${s.ask}件）` : '必要な準備はできています';
    return `必須あと ${s.todo}件（✓ ${s.done}完了${s.ask ? `・確認 ${s.ask}件` : ''}）`;
  }
  function setupProgHtml() {
    const s = KFRSetupCheck.summary(setupSteps());
    const req = s.done + s.todo;
    const pct = req ? Math.round((s.done / req) * 100) : 100;
    return `<div class="st-setup-prog" aria-label="はじめの設定の進み具合"><div class="st-setup-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${req}" aria-valuenow="${s.done}"><i style="width:${pct}%"></i></div><small>${req ? `必須 ${s.done}/${req} 完了（${pct}%）` : '確認のみ'}</small></div>`;
  }
  function customKeyCount() {
    const km = (S.db.settings && S.db.settings.keymap) || {};
    let n = 0;
    for (const a of (typeof KEY_ACTIONS !== 'undefined' ? KEY_ACTIONS : [])) {
      const o = km[a.id]; if (!o) continue;
      for (const k of Object.keys(o)) if (k in a && o[k] !== undefined && o[k] !== a[k]) n++;
    }
    return n;
  }
  function render() {
    const s = S.db.settings;
    const lid = curList();
    const lists = codeLists();
    const codes = listCodes(lid);
    const lsid = curLSet();
    if (LS.set !== lsid) clearPick(); // ラベルセットを切り替えたら選択は外す（コピーしたものは残す）
    for (const id of [...LS.ids]) if (!get(LS.kind === 'group' ? 'labelGroups' : 'labels', id)) LS.ids.delete(id);
    const groups = setGroups(lsid);
    const loose = S.db.labels.filter((l) => !get('labelGroups', l.groupId));
    const acfg = get('fr_config', 'analysis') || {};
    const coach = isCoach();
    const roleName = { admin: '管理者', coach: 'コーチ', player: '選手' }[S.role] || S.role;
    const used = (id) => S.db.games.filter((g) => gameList(g) === id && gameMode(g) !== 'study').length;
    const cur = stMenu();
    const prevSt = $('.st', el);
    const keepTop = prevSt && prevSt.dataset.show === cur ? prevSt.scrollTop : 0;
    el.innerHTML = `
      <div class="stwrap">
      <nav class="stmenu" aria-label="設定のメニュー">
        <div class="ph"><span>設定</span>${S.prevTab ? '<button class="btn sm sec stback" data-stback>← 戻る</button>' : ''}</div>
        ${stFindHtml()}
        <div class="stmenu-items">
        ${menuItems().filter(([k]) => k !== 'admin' || isAdmin()).map(([k, n, d]) => `<button class="stm${k === cur ? ' on' : ''}" data-stm="${k}"${k === cur ? ' aria-current="page"' : ''}><b>${n}</b><small>${d}</small></button>`).join('')}
        </div>
      </nav>
      <div class="st${coach ? '' : ' ro'}" data-show="${cur}">
        <section class="panel wide" data-sg="setup" data-stfind="setup">
          <div class="ph">はじめの設定 <small>${setupSummaryText()}</small></div>
          ${setupProgHtml()}
          <p class="muted small">現在の状態から判定できるものは自動で ✓ になります。Google ドライブの共有など、アプリの外の作業は手順に書いてあります。${isAdmin() ? '管理者の手順を出しています。' : isCoach() ? 'コーチの手順を出しています。' : '選手の手順を出しています。'}</p>
          ${KFRSetupCheck.html(setupSteps())}
        </section>
        <section class="panel" data-sg="admin" data-stfind="account">
          <div class="ph">あなた・チームのフォルダ</div>
          <div class="addrow"><input type="text" class="inp" id="stName" value="${esc(S.myName)}" placeholder="名前"><button class="btn sm sec" data-acct="name">名前を変更</button></div>
          <p class="small">${esc(S.me)} ・ ${esc(roleName)}</p>
          <p class="small">チームのフォルダ: <code>${esc(shortPath(S.team.dir))}</code></p>
          <div class="addrow">
            ${window.KFR_WEB ? '' : '<button class="btn sm sec" data-acct="finder">Finder で開く</button>'}
            <button class="btn sm sec" data-acct="web">Google ドライブで共有設定を開く</button>
            <button class="btn sm sec" data-acct="change">フォルダを変更…</button>
          </div>
          <p class="muted small">試合映像・クリップ・コード・ラベル・プレイリストはこのフォルダに保存され、${window.KFR_WEB ? 'Google ドライブを通してメンバーに' : 'Google ドライブ（パソコン版）の同期でメンバーのPCに'}届きます（数十秒〜数分）。試合の追加・クリップ作り・ラベル付けは全員、コードリスト・ラベルの設定はコーチ・管理者ができます。</p>
        </section>
        <section class="panel" data-sg="admin" data-stfind="members">
          <div class="ph">メンバー <small>${isAdmin() ? '権限を決められます（管理者）' : '権限の変更は管理者が行います'}</small></div>
          ${membersHTML()}
        </section>
        ${coach ? '' : '<div class="note-ro" data-sg="lists">コードリスト・ラベルの設定はコーチ・管理者だけが変更できます（ここでは確認のみ）。</div>'}
        <section class="panel wide" data-sg="lists" data-stfind="codes">
          <div class="ph">コードリスト <small>分析タブで押すとクリップを作るボタンのまとまり。試合ごとに使うリストを選べます（自チーム映像・スカウティング）</small></div>
          <div class="cltabs">
            ${lists.map((l) => `<button class="fchip${l.id === lid ? ' on' : ''}" aria-pressed="${l.id === lid}" data-list="${l.id}">${esc(l.name)}<small>${listCodes(l.id).length}</small></button>`).join('')}
            <button class="fchip add" data-lact="new">＋ 新しいリスト</button>
          </div>
          <div class="clbar">
            <b>${esc(listName(lid))}</b><span class="muted small">${codes.length}個のコード・${used(lid)}試合で使用中</span>
            <div class="hspacer"></div>
            <button class="btn sm" data-lact="bulk">まとめて編集（コピー＆貼り付け）</button>
            <button class="btn sm sec" data-lact="copy">表としてコピー</button>
            <button class="btn sm sec" data-lact="rename">名前を変更</button>
            <button class="btn sm sec" data-lact="dup">複製</button>
            <button class="btn sm danger" data-lact="del" ${lists.length > 1 ? '' : 'disabled title="最後の1つは削除できません"'}>削除</button>
          </div>
          <div class="tblwrap"><table class="tbl">
            <thead><tr><th></th><th>名前</th><th>キー</th><th>作り方</th><th>前</th><th>後</th><th></th></tr></thead>
            <tbody>${codes.map((c, i) => `<tr data-coll="codes" data-id="${c.id}">
              <td><input type="color" data-k="color" value="${esc(c.color)}"></td>
              <td><input type="text" class="inp" data-k="name" value="${esc(c.name)}"></td>
              <td><div class="kcell-key"><span class="kcell-top"><input type="text" class="inp key" data-k="key" maxlength="1" value="${esc(c.key || '')}" title="${esc(keyUse(c.key, c.id))}">${keyUse(c.key, c.id) ? `<i class="warn" title="${esc(keyUse(c.key, c.id))}">!</i>` : ''}</span>${keyUse(c.key, c.id) ? `<small class="kclash">${esc(keyUse(c.key, c.id))}</small>` : ''}</div></td>
              <td><select class="sel sm" data-k="mode"><option value="window"${c.mode === 'window' ? ' selected' : ''}>押した位置の前後</option><option value="toggle"${c.mode === 'toggle' ? ' selected' : ''}>開始/終了を押す</option></select></td>
              <td><input type="number" class="inp num" data-k="pre" min="0" max="120" step="0.5" value="${c.pre ?? 5}" ${c.mode === 'toggle' ? 'disabled' : ''}>秒</td>
              <td><input type="number" class="inp num" data-k="post" min="0" max="120" step="0.5" value="${c.post ?? 3}" ${c.mode === 'toggle' ? 'disabled' : ''}>秒</td>
              <td class="ops"><button data-mv="-1" ${i === 0 ? 'disabled' : ''}>↑</button><button data-mv="1" ${i === codes.length - 1 ? 'disabled' : ''}>↓</button><button class="del" data-del>×</button></td>
            </tr>`).join('') || '<tr><td colspan="7" class="muted small pad">まだコードがありません。下で追加するか、「まとめて編集」で貼り付けてください。</td></tr>'}</tbody>
          </table></div>
          <div class="addrow"><input type="text" class="inp" id="newCode" placeholder="新しいコード名（例：ピック&ポップ）"><button class="btn sm" data-add="codes">追加</button></div>
          <p class="muted small">キーはリストの中で重ならないようにしてください（別のリストとは同じキーでも大丈夫です）。フィルムスタディの試合では、コードの代わりにチームのボタン（キー 1・2）を使います。</p>
        </section>

        <section class="panel wide" data-sg="lists" data-stfind="teams">
          <div class="ph">チーム <small>フィルムスタディ・スカウティングで選ぶチーム。名前を変えると、そのチームのクリップにも反映されます（メンバー全員が登録できます）</small><div class="hspacer"></div><button class="btn sm sec" data-tact="bulk">まとめて登録</button></div>
          <div class="tgrid">${teamsSorted().map((t) => `<div class="trow" data-team-id="${t.id}">
              <input type="color" data-tk="color" value="${esc(t.color || '#2A7DE1')}">
              <input type="text" class="inp" data-tk="name" value="${esc(t.name)}">
              <span class="muted small">${teamUse(t.id)}試合</span>
              <button class="ib del" data-tact="del" title="削除">×</button>
            </div>`).join('') || '<p class="muted small">まだ登録されていません。</p>'}</div>
          <div class="addrow"><input type="text" class="inp" id="newTeam" placeholder="チーム名（例：明治大学）"><button class="btn sm" data-tact="add">登録</button></div>
        </section>

        <section class="panel wide" data-sg="lists" data-stfind="labels">
          <div class="ph">ラベル <small>クリップに付ける説明。ラベルセットごとに作り、分析のモードや試合ごとに切り替えます。「どれか1つ」のグループは自動で入れ替わります</small></div>
          <div class="cltabs">
            ${labelSets().map((l) => `<button class="fchip${l.id === lsid ? ' on' : ''}" aria-pressed="${l.id === lsid}" data-lset="${l.id}">${esc(l.name)}<small>${setLabels(l.id).length}</small></button>`).join('')}
            <button class="fchip add" data-lsact="new">＋ 新しいラベルセット</button>
          </div>
          <div class="clbar">
            <b>${esc(labelSetName(lsid))}</b>
            <span class="muted small">既定にする分析のモード:</span>
            ${Object.entries(MODES).map(([m, n]) => `<label class="ck sm"><input type="checkbox" data-lsdef="${m}" ${modeLabelSet(m) === lsid ? 'checked' : ''}> ${n}</label>`).join('')}
            <div class="hspacer"></div>
            <button class="btn sm sec" data-add="labelGroups">＋ グループ</button>
            <button class="btn sm sec" data-lsact="rename">名前を変更</button>
            <button class="btn sm sec" data-lsact="dup">複製</button>
            <button class="btn sm danger" data-lsact="del" ${labelSets().length > 1 ? '' : 'disabled title="最後の1つは削除できません"'}>削除</button>
          </div>
          ${clipBar()}
          <div class="lgrid">
          ${groups.map((g, gi) => groupBox(g, gi, groups.length)).join('')}
          ${loose.length ? groupBox({ id: '', name: 'グループなし', color: NO_COLOR }, -1, 0) : ''}
          </div>
        </section>

        <section class="panel wide" data-sg="ui" data-stfind="ui">
          <div class="ph">表示 <small>${HERE}の設定</small></div>
          <div class="fld"><span>明るさ</span>
            <div class="seg" id="stTheme">${[['system', 'デバイスに合わせる'], ['light', 'ライト'], ['dark', 'ダーク']].map(([v, n]) => `<button data-theme-set="${v}" class="${themePref() === v ? 'on' : ''}" aria-pressed="${themePref() === v}">${n}</button>`).join('')}</div>
          </div>
          <p class="muted small">「デバイスに合わせる」は、${window.KFR_WEB ? '端末の設定' : 'Mac の「システム設定 → 外観」'}に合わせて自動で切り替わります。</p>
          <div class="fld" style="margin-top:10px"><span>カラーテーマ（選んだボタン・モード・リンクの色）</span>
            <div class="accgrid" id="stAccent">${COLOR_THEMES.map(([k, n, d, c]) => `<button class="accopt${accentPref() === k ? ' on' : ''}" aria-pressed="${accentPref() === k}" data-accent-set="${k}"><i class="sw${c ? '' : ' rainbow'}"${c ? ` style="background:${c}"` : ''}></i><span>${esc(n)}<small>${esc(d)}</small></span></button>`).join('')}</div>
          </div>
          <p class="muted small">明るさ（ダーク・ライト）と組み合わせて使えます。${HERE}だけの設定で、ほかの人の画面は変わりません。</p>
          <label class="fld" style="margin-top:10px"><span>新しく作るクリップの公開範囲</span>
            <select class="sel" data-set="defaultVisibility">${Object.entries(VIS).map(([k, n]) => `<option value="${k}"${defaultVisibility('clips') === k ? ' selected' : ''}>${k === 'private' ? '🔒 ' : ''}${n}</option>`).join('')}</select></label>
          <p class="muted small">最初は「自分だけ」です。「自分だけ」のクリップは他のメンバーの画面に表示されません（チームのフォルダの記録には残るので、完全な秘密にはなりません）。あとから1本ずつ変えられます。プレイリストは、ここで「自分だけ」を選んだときだけ最初から自分だけになります。</p>
          <div class="fld" style="margin-top:10px"><span>トラックパッドの2本指ドラッグ（映像・タイムライン）</span>
            <label class="ck"><input type="checkbox" data-set="gestureInvert" ${s.gestureInvert ? 'checked' : ''}> 向きを反対にする（右へ動かすと戻る）</label>
          </div>
          <p class="muted small">映像やタイムラインの上で2本指を右へ動かすと進み、左へ動かすと戻ります。速く動かすほど大きく動きます。</p>
        </section>

        <section class="panel" data-sg="data" data-stfind="data">
          ${window.KFR_WEB ? `<div class="ph">この端末に保存した映像</div>
          <div id="stWeb"><p class="muted small">確認中…</p></div>
          <p class="muted small">試合・クリップ・ラベルはチームのフォルダに保存されます。この端末には、「この端末に保存」した試合映像と、見た映像・サムネイルの取り置きだけが残ります。<b>端末の空きが少なくなったり、長い間（7日以上）開かなかったりすると、ブラウザが自動で消すことがあります</b>（チームのフォルダの映像はそのままです）。ホーム画面に追加して使うと消えにくくなります。</p>
        </section>` : `<div class="ph">このPCの保存場所</div>
          <p class="small">ライブラリ: <code>${esc(S.paths.root)}</code> <button class="link" data-open="root">開く</button></p>
          <p class="muted small">試合・クリップ・ラベルはチームのフォルダに保存されます。このPCには、元の映像ファイルの場所・サムネイル・書き出した動画だけが残ります。内蔵ディスクの空き: <b id="stFree">確認中…</b></p>
        </section>`}

        <section class="panel wide" data-sg="ai" data-stfind="ai">
          <div class="ph">AI判定（Gemini） <small>${HERE}だけの設定（チームや Google ドライブには共有しません）</small><div class="hspacer"></div><span class="bdg ${ST.ai.hasKey ? 'ok' : 'sub'}" id="stAiState">${ST.ai.hasKey ? `設定済み（末尾 ${esc(ST.ai.keyMask.slice(-4) || '••••')}）` : '未設定'}</span></div>
          <p class="small">クリップ一覧の「編集 ▾」→「AIでチーム判定・連番付け…」で、映像から抜いた静止画（最大5枚）を Gemini に見せて、チーム欄・ラベル・連番タイトルの候補を作ります。</p>
          <label class="fld" style="margin-top:10px"><span>Gemini の API キー</span>
            <input type="password" class="inp" id="stAiKey" placeholder="${ST.ai.hasKey ? `設定済み（${esc(ST.ai.keyMask)}）。変更するときだけ入力` : 'AIza…'}" autocomplete="off" spellcheck="false">
          </label>
          <div class="ai-st-acts">
            <button type="button" class="btn sm" data-ai="save">キーを保存</button>
            <button type="button" class="btn sm sec" data-ai="test">接続をテスト</button>
            <button type="button" class="btn sm sec" data-ai="clear"${ST.ai.hasKey ? '' : ' disabled'}>キーを削除</button>
            <div class="hspacer"></div>
            <button type="button" class="link" data-ai="openkey">Google AI Studio でキーを取得 ↗</button>
          </div>
          ${ST.ai.status ? `<p class="small ai-st-msg ${esc(ST.ai.statusKind)}" id="stAiMsg" role="status" aria-live="polite">${esc(ST.ai.status)}</p>` : '<p class="small ai-st-msg muted" id="stAiMsg" role="status" aria-live="polite"></p>'}
          <label class="fld" style="margin-top:10px"><span>使う AI モデル</span>
            <select class="sel" id="stAiModel">${KFRAiTeam.MODELS.map((m) => `<option value="${esc(m.id)}"${ST.ai.model === m.id ? ' selected' : ''}>${esc(m.label)}</option>`).join('')}</select>
          </label>
          <p class="muted small" style="margin-top:10px">
            ・API キーは${window.KFR_WEB ? 'このブラウザの中だけ' : 'このMacの中だけ（キーチェーンで暗号化）'}に保存します。チームの共有フォルダや公開ページには保存しません。<br>
            ・送信するのは判定用の静止画（最大5枚）と登録済みのチーム・ラベル名だけです。動画ファイル全体は送らず、サーバー側にも保存しない設定（store: false）で呼び出します。<br>
            ・API の利用量や料金は、ご自身の Google AI Studio 契約に準じます。
          </p>
        </section>

        <section class="panel" data-sg="about" data-stfind="about">
          <div class="ph">アプリの情報</div>
          <p class="small">Keio Film Studio <b>v${esc(S.version || '')}</b>${window.KFR_WEB ? '（ウェブ版）' : S.build ? `（${esc(S.build)} 作成の配布版）` : '（このMacの開発版）'}</p>
          <p class="muted small">慶應義塾体育会バスケットボール部の試合映像を分析・クリップ化・共有するアプリです。データはチームの Google ドライブのフォルダに保存されます。</p>
        </section>
        ${updatePanelHTML().replace('<section class="panel">', '<section class="panel" data-sg="about">')}

        <section class="panel wide" data-sg="keys" data-stfind="keys">
          <div class="ph">キーボード操作 <small>キーの欄を押してから新しいキーを押すと変えられます。速さ・秒数も変えられます。自分だけの設定で、他の人には影響しません（${HERE}に保存）</small><div class="hspacer"></div>${(() => { const ck = customKeyCount(); return `<button class="btn sm sec" data-kact="reset"${ck ? '' : ' disabled title="まだ変更はありません"'}>${ck ? `初期設定に戻す（${ck}件変更中）` : '初期設定のままです'}</button>`; })()}</div>
          ${kbHtml()}
          <div class="kgrid">
            <div>
              <h4>映像プレイヤー</h4>
              <table class="tbl ktbl">
                <tr><td><span class="kfix">Space</span> / <span class="kfix">↑</span> / <span class="kfix">↓</span></td><td colspan="2"><b>再生・一時停止</b><small class="muted">クリップの一覧では、↑・↓ は前後のクリップを選びます</small></td></tr>
                <tr><td><span class="kfix">,</span> / <span class="kfix">.</span></td><td colspan="2"><b>微小シーク</b><small class="muted">ほぼコマ送り</small></td></tr>
                <tr><td colspan="3" class="muted small">Space と Tab で画面のボタンを押したり、ボタンの間を移ったりはしません（Space はいつでも再生・停止）。ボタンや選択欄を押した後でも、キーは映像の操作に使われます。</td></tr>
                ${keymap().map((k) => 'key' in k ? `<tr><td><button class="kcap" data-krec="${k.id}:key" aria-label="${esc(k.name)}のキー">${esc(comboLabel(k.key))}</button>${keyClash(k)}</td>
                  <td colspan="2"><b>${esc(k.name)}</b><small class="muted">映像の右下のボタンと同じ</small></td></tr>` : `<tr><td><button class="kcap" data-krec="${k.id}:back" aria-label="${esc(k.name)}（戻る）のキー">${esc(comboLabel(k.back))}</button> / <button class="kcap" data-krec="${k.id}:fwd" aria-label="${esc(k.name)}（進む）のキー">${esc(comboLabel(k.fwd))}</button>${keyClash(k)}</td>
                  <td><b>${esc(/\d/.test(k.name) ? k.label : k.name)}</b><small class="muted">${k.speed ? `押している間 ${k.speed}倍で${k.speed < 1 ? 'ゆっくり' : '速く'}進む（戻る）。離すと止まる` : '1回押すごとに1回とぶ（押し続けても1回）'}</small></td>
                  <td class="kv"><label class="kval">${k.speed ? `<input type="number" class="inp num" data-kval="${k.id}:speed" min="0.1" max="16" step="0.1" value="${k.speed}"> 倍` : `<input type="number" class="inp num" data-kval="${k.id}:sec" min="0.1" max="600" step="0.1" value="${k.sec}"> 秒`}</label></td></tr>`).join('')}
              </table>
              <p class="muted small">「倍速」の操作は、押している間だけその速さで進み（戻り）、離すとその場で止まります（再生中に押したときも。続きは Space で再生）。キーが「（なし）」の操作は、欄を押してキーを割り当てると使えます。入力欄に文字を入れているときは、文字入力が優先されます。</p>
            </div>
            <div>
              <h4>タイムライン（分析タブ）</h4>
              <table class="tbl ktbl">
                <tr><td><span class="kfix">⌘E</span></td><td>選択中クリップのラベル編集を開く</td></tr>
                <tr><td><span class="kfix">Tab</span> / <span class="kfix">⇧Tab</span></td><td>レーン内の次 / 前のクリップへ（クリップを選んでいるとき。Esc で選択を外せます）</td></tr>
                <tr><td><span class="kfix">⌘A</span></td><td>自分のタイムラインのクリップを全部選択</td></tr>
                <tr><td><span class="kfix">⌘⌥V</span></td><td>選択クリップをプレイリストへ送る</td></tr>
                <tr><td><span class="kfix">Return</span></td><td>選択中レーンのレーン編集を開く</td></tr>
                <tr><td><span class="kfix">Delete</span> / <span class="kfix">Backspace</span></td><td>選択中のクリップを削除</td></tr>
                <tr><td><span class="kfix">⌘⇧,</span> / <span class="kfix">⌘⇧.</span></td><td>映像とタイムラインの分割比率を調整</td></tr>
                <tr><td><span class="kfix">⇧クリック</span></td><td>クリップを複数選択</td></tr>
                <tr><td><span class="kfix">⇧I</span> / <span class="kfix">⇧O</span></td><td>選択中クリップの開始 / 終了を現在位置に</td></tr>
                <tr><td><span class="kfix">[</span> / <span class="kfix">]</span></td><td>選択中クリップの開始を 0.5秒 前 / 後へ（⇧ を付けると終了。押し続けると続けて動く）</td></tr>
                <tr><td><span class="kfix">⌘Z</span> / <span class="kfix">⌘⇧Z</span></td><td>元に戻す / やり直す（分析・クリップ・プレイリストで共通）</td></tr>
                <tr><td><span class="kfix">Esc</span></td><td>選択解除</td></tr>
                <tr><td><span class="kfix">1</span> / <span class="kfix">2</span></td><td>フィルムスタディのチームA / B</td></tr>
                <tr><td><span class="kfix">J</span> / <span class="kfix">K</span> / <span class="kfix">L</span></td><td>遅くする / 止める / 速くする（止まっているときの L は再生）</td></tr>
                <tr><td><span class="kfix">P</span></td><td>選択中のクリップを最初から再生</td></tr>
                <tr><td><span class="kfix">⇧P</span></td><td>最後に作ったクリップを選んで再生</td></tr>
                <tr><td><span class="kfix">⌘F</span></td><td>その画面の検索欄へ（↓ か Return で結果を選び、↑↓・Return・Esc で選ぶ・開く・やめる。分析のほかの一覧の画面）</td></tr>
                <tr><td><span class="kfix">⌘⇧←</span> / <span class="kfix">⌘⇧→</span></td><td>プレイリストの中: クリップを行の中で前 / 後ろへ（⌘⇧↑ / ⌘⇧↓ は行を上 / 下へ）</td></tr>
                <tr><td>コードのキー</td><td>コードボタンを押すのと同じ（キーはコードリストの表で決める）</td></tr>
                <tr><td>ラベルのキー</td><td>選択中（記録中）のクリップにラベルを付ける・外す（キーはラベルの欄で決める）</td></tr>
                <tr><td colspan="2" class="muted small">キーが重なったときは「映像の操作 → コード → ラベル」の順に優先します。J/K/L・P にコードやラベルを割り当てると、そちらが優先されます。重なっているキーには「!」が付きます。</td></tr>
              </table>
            </div>
          </div>
        </section>
      </div>
      </div>`;
    $$('.st > [data-sg]', el).forEach((x) => { x.hidden = x.dataset.sg !== cur; });
    if (ST.hit) { const t = $(`[data-stfind="${ST.hit}"]`, el); ST.hit = ''; if (t && !t.hidden) { t.classList.add('st-hit'); t.scrollIntoView({ block: 'start' }); } }
    if (keepTop) { const ns = $('.st', el); if (ns) ns.scrollTop = keepTop; }
    if (!coach) $$('[data-coll] input, [data-coll] select, [data-coll] button, #newCode, [data-add], [data-addlabel], [data-newlabel], [data-lact], [data-lsact], [data-lsdef]', el).forEach((x) => { x.disabled = true; });
    if (window.KFR_WEB) drawWebData();
    else api.diskFree().then((b) => { const f = $('#stFree'); if (f) f.textContent = b == null ? '不明' : fmtSize(b); }).catch(() => {});
    if (cur === 'ai' && !ST.ai.loaded && api.aiConfigGet) loadAiConfig();
  }

  async function loadAiConfig() {
    ST.ai.loaded = true;
    try {
      const cfg = await api.aiConfigGet();
      Object.assign(ST.ai, { hasKey: !!cfg.hasKey, keyMask: cfg.keyMask || '', model: cfg.model || KFRAiTeam.DEFAULT_MODEL });
      if (S.tab === 'settings') render();
    } catch (_) {}
  }

  async function aiAction(act, btn) {
    if (act === 'openkey') return api.openExternal('https://aistudio.google.com/apikey');
    const keyInp = $('#stAiKey', el), modelSel = $('#stAiModel', el);
    const model = modelSel ? modelSel.value : ST.ai.model;
    const setMsg = (msg, kind = 'muted') => {
      ST.ai.status = msg; ST.ai.statusKind = kind;
      const p = $('#stAiMsg', el);
      if (p) { p.textContent = msg; p.className = `small ai-st-msg ${kind}`; }
    };
    if (act === 'save') {
      const k = keyInp ? keyInp.value.trim() : '';
      if (!k) return setMsg('API キーを入力してください', 'sp-warn');
      if (btn) btn.disabled = true;
      try {
        const cfg = await api.aiConfigSet({ apiKey: k, model });
        Object.assign(ST.ai, { loaded: true, hasKey: !!cfg.hasKey, keyMask: cfg.keyMask || '', model: cfg.model || model, status: `API キーを保存しました（${cfg.keyMask}）`, statusKind: 'ok' });
        toast('Gemini の API キーを保存しました', 'ok');
        render();
      } catch (e) { setMsg(e.message || '保存できませんでした', 'sp-warn'); }
      finally { if (btn) btn.disabled = false; }
      return;
    }
    if (act === 'test') {
      const k = keyInp ? keyInp.value.trim() : '';
      if (!k && !ST.ai.hasKey) return setMsg('先に API キーを入力して保存してください', 'sp-warn');
      if (btn) btn.disabled = true;
      setMsg('接続を確かめています…', 'muted');
      try {
        const r = await api.aiTestKey({ ...(k ? { apiKey: k } : {}), model });
        setMsg(`✓ 接続できました（モデル: ${r.model}）`, 'ok');
        toast('Gemini に接続できました', 'ok');
      } catch (e) {
        setMsg(e.message || '接続できませんでした', 'sp-warn');
      } finally { if (btn) btn.disabled = false; }
      return;
    }
    if (act === 'clear') {
      if (!(await confirmBox('保存した API キーを削除しますか？', `${HERE}に保存している Gemini の API キーを消します。あとからもう一度登録できます。`, '削除する', 'danger'))) return;
      try {
        const cfg = await api.aiConfigSet({ clearKey: true, model });
        Object.assign(ST.ai, { loaded: true, hasKey: false, keyMask: '', model: cfg.model || model, status: 'API キーを削除しました', statusKind: 'muted' });
        toast('API キーを削除しました');
        render();
      } catch (e) { setMsg(e.message || '削除できませんでした', 'sp-warn'); }
    }
  }

  // ---------------------------------------------------------------- キー操作の割り当て
  /** プレイヤーのキーが、コード・ラベルのキーと重なっていないか */
  function keyClashList(k) {
    const hits = [];
    for (const c of [k.back, k.fwd, k.key]) {
      if (!c || c.includes('+')) continue;
      const l = S.db.labels.find((x) => (x.key || '').toLowerCase() === c);
      const cd = S.db.codes.find((x) => (x.key || '').toLowerCase() === c);
      if (l) hits.push(`ラベル「${l.name}」`);
      if (cd) hits.push(`コード「${cd.name}」`);
      if (c === '1' || c === '2') hits.push('フィルムスタディのチームボタン');
      if (RESERVED[c]) hits.push(`標準の「${RESERVED[c]}」`);
    }
    return hits;
  }
  function keyClash(k) {
    const hits = keyClashList(k);
    if (!hits.length) return '';
    const msg = `${hits.join('・')}と重複（映像の操作が優先）`;
    return `<i class="warn" title="${esc(hits.join('・'))}のキーと重なっています。映像の操作が優先されます">!</i><small class="kclash">${esc(msg)}</small>`;
  }
  function saveKeymap(id, side, combo) {
    const km = { ...(S.db.settings.keymap || {}) };
    km[id] = { ...(km[id] || {}), [side]: combo };
    setSetting({ keymap: km });
  }
  /** 速さ・秒数を変える（自分だけの設定） */
  function saveKeyValue(inp) {
    const [id, what] = inp.dataset.kval.split(':');
    const [lo, hi] = what === 'speed' ? SPEED_RANGE : SEC_RANGE;
    const v = Math.round(clamp(parseFloat(inp.value) || 0, lo, hi) * 10) / 10;
    if (!(parseFloat(inp.value) > 0)) { toast('0より大きい数を入れてください', 'err'); return render(); }
    const km = { ...(S.db.settings.keymap || {}) };
    km[id] = { ...(km[id] || {}), [what]: v };
    setSetting({ keymap: km });
    toast(what === 'speed' ? `${v}倍速にしました` : `${v}秒にしました`);
    render();
  }
  function recordKey(btn) {
    const [id, side] = btn.dataset.krec.split(':');
    btn.classList.add('rec'); btn.textContent = 'キーを押す…';
    const onKey = (e) => {
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Escape') return done();
      const c = comboOf(e);
      if (!c) return; // 修飾キーだけ
      if (c in KFRKeyboardMap.FIXED) { toast('このキーは固定の操作に使われています', 'err'); return; }
      const other = keymap().find((k) => (k.back === c || k.fwd === c || k.key === c) && !(k.id === id && k[side] === c));
      if (other) { toast(`「${other.label}」と重なっていたので、そちらを外しました`, '', 4000); saveKeymap(other.id, other.key === c ? 'key' : other.back === c ? 'back' : 'fwd', ''); }
      saveKeymap(id, side, c);
      if (c.length === 1) { // コード・ラベル・チームボタン・標準の操作と重なったら、保存したうえで知らせる（勝手に書き換えない）
        const hits = [...S.db.labels.filter((x) => (x.key || '').toLowerCase() === c).map((x) => `ラベル「${x.name}」`),
          ...S.db.codes.filter((x) => (x.key || '').toLowerCase() === c).map((x) => `コード「${x.name}」`),
          ...(c === '1' || c === '2' ? ['フィルムスタディのチームボタン'] : []), ...(RESERVED[c] ? [`標準の「${RESERVED[c]}」`] : [])];
        if (hits.length) toast(`キー「${c.toUpperCase()}」は${hits.join('・')}と重なっています。映像の操作が優先され、そちらはキーで使えなくなります`, '', 9000);
      }
      done();
    };
    // キーボードがない端末でもやめられるように、どこかを押したら取り消す
    const onTap = () => done();
    const done = () => { document.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', onTap, true); render(); };
    document.addEventListener('keydown', onKey, true);
    setTimeout(() => { if (btn.isConnected) document.addEventListener('pointerdown', onTap, true); }, 0);
    btn.textContent = 'キーを押す…（やめるには画面を押す）';
  }

  // ---------------------------------------------------------------- チーム
  const teamUse = (id) => S.db.games.filter((g) => g.teamAId === id || g.teamBId === id || g.scoutTeamId === id).length;
  function addTeams(names) {
    const have = new Set(S.db.teams.map((t) => t.name));
    const add = [...new Set(names.map((n) => n.trim()).filter((n) => n && !have.has(n)))];
    if (!add.length) return toast('新しく登録するチームはありません');
    put('teams', add.map((name, i) => ({ name, color: TEAM_PALETTE[(S.db.teams.length + i) % TEAM_PALETTE.length], order: S.db.teams.length + i })));
    toast(`${add.length}チームを登録しました`);
    render();
  }
  async function teamAction(a, row) {
    if (a === 'add') { const inp = $('#newTeam'); if (!inp.value.trim()) return inp.focus(); return addTeams([inp.value]); }
    if (a === 'bulk') {
      const r = await modal('チームをまとめて登録', '<p class="muted small" style="margin:0 0 8px">1行に1チーム。リーグの一覧などをそのまま貼り付けられます（登録済みの名前は飛ばします）。</p><textarea class="inp" name="names" rows="12" placeholder="明治大学&#10;早稲田大学&#10;白鷗大学"></textarea>', [['cancel', 'キャンセル', 'sec'], ['ok', '登録', '']], { width: 480 });
      if (r.act === 'ok') addTeams(String(r.vals.names || '').split(/\r?\n|[,，、\t]/));
      return;
    }
    if (a === 'del' && row) {
      const t = get('teams', row.dataset.teamId); if (!t) return;
      const n = teamUse(t.id);
      if (!(await confirmBox(`「${t.name}」を削除しますか？`, n ? `${n}試合で使われています。その試合ではチーム名「${t.name}」が文字として残ります。⌘Z では戻せません。` : '⌘Z では戻せません。'))) return;
      del('teams', [t.id]);
      render();
    }
  }

  const noCode = (n) => `。${n}本のクリップは「コードなし」になりました`;

  // ---------------------------------------------------------------- ラベルセット
  async function labelSetAction(a) {
    const sid = curLSet();
    const sets = labelSets();
    const nextOrder = () => Math.max(0, ...sets.map((x) => x.order || 0)) + 1;
    if (!get('labelSets', sid) && a !== 'new') put('labelSets', { id: sid, name: labelSetName(sid) || '基本', order: 0 }, { silent: true, history: false });
    if (a === 'new') {
      const name = await promptBox('新しいラベルセット', '名前（例：スカウティング用）');
      if (!name) return;
      const [l] = put('labelSets', { name, order: nextOrder() });
      if (l) { ST.lset = l.id; render(); }
      return;
    }
    if (a === 'rename') {
      const name = await promptBox('ラベルセットの名前', '名前', labelSetName(sid));
      if (name) { put('labelSets', { id: sid, name }); render(); }
      return;
    }
    if (a === 'dup') {
      const name = await promptBox('ラベルセットを複製', '新しいラベルセットの名前', `${labelSetName(sid)} のコピー`);
      if (!name) return;
      const [l] = put('labelSets', { name, order: nextOrder() });
      if (!l) return;
      for (const g of setGroups(sid)) {
        const [ng] = put('labelGroups', { name: g.name, setId: l.id, color: g.color, exclusive: !!g.exclusive, order: g.order }, { silent: true });
        const ls = S.db.labels.filter((x) => x.groupId === g.id);
        if (ls.length) put('labels', ls.map((x) => ({ name: x.name, groupId: ng.id, key: x.key || '', order: x.order })), { silent: true });
      }
      changed('labels');
      ST.lset = l.id;
      toast(`「${name}」を作りました`);
      return render();
    }
    if (a === 'del') {
      if (sets.length <= 1) return;
      const gs = setGroups(sid), ls = setLabels(sid), name = `ラベルセット「${labelSetName(sid)}」`;
      const n = S.db.clips.filter((c) => (c.labels || []).some((id) => ls.some((x) => x.id === id))).length;
      if (ls.length) del('labels', ls.map((x) => x.id));
      if (gs.length) del('labelGroups', gs.map((x) => x.id));
      if (get('labelSets', sid)) del('labelSets', [sid]);
      ST.lset = null;
      undoToast(`${name}を削除しました${n ? `。${n}本のクリップからラベルが外れました` : ''}`);
      return render();
    }
  }

  // ---------------------------------------------------------------- コードリスト
  const MODE_OUT = { window: '前後', toggle: '開始/終了' };
  const HEADER = ['名前', 'キー', '作り方', '前(秒)', '後(秒)', '色'];

  function listTSV(lid) {
    return [HEADER, ...listCodes(lid).map((c) => [c.name, (c.key || '').toUpperCase(), MODE_OUT[c.mode] || '前後', c.mode === 'toggle' ? '' : c.pre ?? 5, c.mode === 'toggle' ? '' : c.post ?? 3, c.color])]
      .map((r) => r.join('\t')).join('\n');
  }

  /** 貼り付けた表を読む（src/codetable.js）。読めない値・重なるキーは problems に入る */
  function parseTSV(text) {
    const reservedKeys = {};
    for (const a of keymap()) for (const c of [a.back, a.fwd, a.key]) if (c && !c.includes('+')) reservedKeys[c] = `映像の操作「${a.label}」に使われているので、押してもこのコードになりません`;
    for (const l of S.db.labels) if (l.key && !reservedKeys[l.key.toLowerCase()]) reservedKeys[l.key.toLowerCase()] = `ラベル「${l.name}」と重なっています（押すとコードが優先され、ラベルはキーで付けられなくなります）`;
    return KFRCodeTable.parseCodeTable(text, { reservedKeys });
  }

  function bulkDiff(cur, rows) {
    const left = [...cur];
    let added = 0, kept = 0;
    for (const row of rows) {
      const j = left.findIndex((c) => c.name === row.name);
      if (j >= 0) { left.splice(j, 1); kept++; } else added++;
    }
    return { added, kept, removed: left };
  }
  function renderBulkPreview(lid, text) {
    const { rows, problems } = parseTSV(text);
    const cur = listCodes(lid);
    const d = bulkDiff(cur, rows);
    const hitClips = d.removed.length ? S.db.clips.filter((c) => d.removed.some((x) => x.id === c.codeId)).length : 0;
    const warn = problems.length > 0 || d.removed.length > 0;
    const shownProbs = problems.slice(0, 8);
    return `<div class="bulk-prev${warn ? ' has-warn' : ''}" role="status" aria-live="polite">
      <div class="bulk-sum"><b>変更の予定</b>
        <span>新規 <b>${d.added}</b>件</span>
        <span>更新 <b>${d.kept}</b>件</span>
        <span${d.removed.length ? ' class="errt"' : ''}>削除 <b>${d.removed.length}</b>件</span>
        ${problems.length ? `<span class="bdg warn">確認 ${problems.length}件</span>` : '<span class="bdg ok">問題なし</span>'}
      </div>
      ${d.removed.length ? `<div class="small muted">削除予定: ${esc(d.removed.map((x) => x.name).join('、'))}${hitClips ? `（${hitClips}本のクリップは「コードなし」になります）` : ''}</div>` : ''}
      ${shownProbs.length ? `<ul class="bulk-probs">${shownProbs.map((x) => `<li><span class="mono">${x.line}行目</span>: ${esc(x.what)}</li>`).join('')}${problems.length > shownProbs.length ? `<li>ほか ${problems.length - shownProbs.length}件あります</li>` : ''}</ul>` : ''}
    </div>`;
  }
  async function bulkEdit(lid, text) {
    const init = text ?? listTSV(lid);
    const r = await modal(`「${listName(lid)}」をまとめて編集`, `
      <p class="muted small" style="margin:0 0 8px;line-height:1.7">1行に1つのコード。Excel・スプレッドシートからそのまま貼り付けられます（タブ区切り。カンマ区切りや「名前だけ」でもOK）。<br>
      列: <b>名前</b> ・ キー（英数字1文字）・ 作り方（前後 / 開始/終了）・ 前(秒) ・ 後(秒) ・ 色（#RRGGBB）。行の順番がボタンの並びになります。<br>
      同じ名前のコードは今のコードを書き換えるので、作ったクリップとのつながりは残ります。表から消したコードは削除されます。</p>
      <textarea class="inp mono" name="tsv" rows="14" spellcheck="false">${esc(init)}</textarea>
      <div id="bulkPrev">${renderBulkPreview(lid, init)}</div>`,
    [['cancel', 'キャンセル', 'sec'], ['copy', '表をコピー', 'sec'], ['ok', '保存', '']], {
      width: 760,
      onOpen: (ov) => {
        const ta = ov.querySelector('textarea[name="tsv"]');
        const prev = ov.querySelector('#bulkPrev');
        if (ta && prev) ta.addEventListener('input', () => { prev.innerHTML = renderBulkPreview(lid, ta.value); });
      },
    });
    if (r.act === 'copy') {
      try { await navigator.clipboard.writeText(r.vals.tsv); toast('コピーしました。スプレッドシートに貼り付けられます'); } catch (_) {}
      return bulkEdit(lid, r.vals.tsv);
    }
    if (r.act === 'ok') return applyBulk(lid, r.vals.tsv);
  }

  async function applyBulk(lid, text) {
    const { rows, problems } = parseTSV(text);
    if (problems.length) {
      // 黙って置き換えずに、何をどうするかを見せて選んでもらう
      const r = await modal('表に直したほうがよいところがあります', `
        <p class="muted small">このまま保存すると、下のように読み替えて保存します。</p>
        <div class="aud">${problems.map((x) => `<div class="aud-r" style="grid-template-columns:64px 1fr"><span class="mono">${x.line}行目</span><span>${esc(x.what)}</span></div>`).join('')}</div>`,
      [['back', '戻って直す', 'sec'], ['ok', 'このまま保存', '']], { width: 640 });
      if (r.act === 'back' || r.act === 'cancel') return bulkEdit(lid, text);
    }
    const cur = listCodes(lid);
    const left = [...cur];
    const updates = rows.map((row, i) => {
      const j = left.findIndex((c) => c.name === row.name);
      const base = j >= 0 ? left.splice(j, 1)[0] : null;
      return { ...(base ? { id: base.id } : {}), listId: lid, name: row.name, key: row.key, mode: row.mode, pre: row.pre, post: row.post,
        color: row.color || (base && base.color) || PALETTE[(cur.length + i) % PALETTE.length], order: i };
    });
    const keys = updates.map((u) => u.key).filter(Boolean);
    const dup = [...new Set(keys.filter((k, i) => keys.indexOf(k) !== i))];
    let hit = [];
    if (left.length) {
      hit = S.db.clips.filter((c) => left.some((x) => x.id === c.codeId));
      if (hit.length) put('clips', hit.map((c) => ({ id: c.id, codeId: '' })), { silent: true });
      del('codes', left.map((x) => x.id));
    }
    if (updates.length) put('codes', updates);
    if (left.length && !dup.length) undoToast(`${updates.length}個のコードを保存し、${left.length}個を削除しました${hit.length ? noCode(hit.length) : ''}`);
    else toast(`${updates.length}個のコードを保存しました${dup.length ? `（キー ${dup.join(', ').toUpperCase()} が重なっています。押すと上の行のコードになります）` : ''}`, dup.length ? 'err' : '', 5000);
    render();
  }

  async function listAction(a) {
    const lid = curList();
    const lists = codeLists();
    const nextOrder = () => Math.max(0, ...lists.map((x) => x.order || 0)) + 1;
    const ensure = () => { if (!get('codeLists', lid)) put('codeLists', { id: lid, name: listName(lid) || '基本', order: 0 }, { silent: true, history: false }); };
    if (a === 'new') {
      const name = await promptBox('新しいコードリスト', 'リストの名前（例：スカウティング用）');
      if (!name) return;
      const [l] = put('codeLists', { name, order: nextOrder() });
      if (l) { ST.list = l.id; render(); bulkEdit(l.id); }
      return;
    }
    if (a === 'bulk') { ensure(); return bulkEdit(lid); }
    if (a === 'copy') {
      try { await navigator.clipboard.writeText(listTSV(lid)); toast('コピーしました。スプレッドシートや別のリストの「まとめて編集」に貼り付けられます'); } catch (_) { toast('コピーできませんでした', 'err'); }
      return;
    }
    if (a === 'rename') {
      const name = await promptBox('コードリストの名前', '名前', listName(lid));
      if (!name) return;
      put('codeLists', { id: lid, name, order: (get('codeLists', lid) || {}).order ?? 0 });
      return render();
    }
    if (a === 'dup') {
      const name = await promptBox('コードリストを複製', '新しいリストの名前', `${listName(lid)} のコピー`);
      if (!name) return;
      const [l] = put('codeLists', { name, order: nextOrder() });
      if (!l) return;
      const cs = listCodes(lid);
      if (cs.length) put('codes', cs.map((c) => ({ listId: l.id, name: c.name, key: c.key || '', mode: c.mode, pre: c.pre, post: c.post, color: c.color, order: c.order })));
      ST.list = l.id;
      toast(`「${name}」を作りました`);
      return render();
    }
    if (a === 'del') {
      if (lists.length <= 1) return;
      const cs = listCodes(lid), name = listName(lid);
      const hit = S.db.clips.filter((c) => cs.some((x) => x.id === c.codeId));
      if (hit.length) put('clips', hit.map((c) => ({ id: c.id, codeId: '' })), { silent: true });
      if (cs.length) del('codes', cs.map((x) => x.id));
      if (get('codeLists', lid)) del('codeLists', [lid]);
      ST.list = null;
      undoToast(`コードリスト「${name}」を削除しました${hit.length ? noCode(hit.length) : ''}`);
      return render();
    }
  }

  const ROLE = { admin: '管理者', coach: 'コーチ', player: '選手' };
  /** メンバー = チームのフォルダに記録を書いたことがある人 ＋ 管理者が権限を決めた人 */
  function membersHTML() {
    const people = new Map();
    for (const [email, name] of Object.entries(S.users)) people.set(email, { email, name, joined: true });
    for (const m of S.db.members) if (!people.has(m.id)) people.set(m.id, { email: m.id, name: m.name || '', joined: false });
    const roleOf = (e) => (e === S.owner ? 'admin' : (get('members', e) || {}).role || 'player');
    const order = { admin: 0, coach: 1, player: 2 };
    const list = [...people.values()].filter((p) => !isOut(p.email)).sort((a, b) => order[roleOf(a.email)] - order[roleOf(b.email)] || a.email.localeCompare(b.email));
    const counts = { admin: 0, coach: 0, player: 0 };
    for (const p of list) counts[roleOf(p.email)] = (counts[roleOf(p.email)] || 0) + 1;
    const admin = isAdmin();
    return `<div class="mstats"><span>全 <b>${list.length}人</b></span><span>管理者 <b>${counts.admin}</b></span><span>コーチ <b>${counts.coach}</b></span><span>選手 <b>${counts.player}</b></span></div>
      <div class="mlist">${list.map((p) => `<div class="mrow" data-member="${esc(p.email)}">
        <div class="mem"><b>${esc(p.name || p.email.split('@')[0])}${p.email === S.me ? ' <span class="bdg sub">自分</span>' : ''}</b><small>${esc([emailText(p.email), p.email === S.owner && '一番の管理者', !p.joined && 'まだアプリで開いていません'].filter(Boolean).join(' ・ '))}</small></div>
        ${admin && p.email !== S.owner && p.email !== S.me
          ? `<select class="sel sm" data-mrole aria-label="${esc(p.name || p.email.split('@')[0])}さんの権限">${['player', 'coach', 'admin'].map((r) => `<option value="${r}"${roleOf(p.email) === r ? ' selected' : ''}>${ROLE[r]}</option>`).join('')}</select>`
          : `<span class="bdg sub">${ROLE[roleOf(p.email)]}</span>`}
        ${admin && p.email !== S.owner && p.email !== S.me ? '<button class="btn sm sec" data-mact="out">外す</button>' : ''}
      </div>`).join('')}</div>
      <details class="mrole-help"><summary>権限の違い（管理者・コーチ・選手）</summary><ul>
        <li><b>管理者</b>: すべての操作と、メンバーの権限変更・トリミング設定ができます。</li>
        <li><b>コーチ</b>: 分析・クリップ・選手に送る・コードとラベルの編集・他の人のクリップ削除ができます。</li>
        <li><b>選手</b>: 試合映像・プレイリストの視聴と、自分のクリップ作りができます。</li>
      </ul></details>
      ${admin ? outHTML([...people.values()].filter((p) => isOut(p.email))) : ''}
      ${handoverHTML()}
      ${admin ? `<div class="addrow"><button class="btn sm sec" data-acct="audit" title="誰が・いつ・何を変えたか（権限がなくて無視した変更も）">変更の記録を見る</button></div>` : ''}
      ${admin ? `<div class="addrow"><input type="text" class="inp" id="mEmail" placeholder="メールアドレス（先に権限を決めておく）"><select class="sel sm" id="mRole"><option value="coach">コーチ</option><option value="player">選手</option><option value="admin">管理者</option></select><button class="btn sm sec" data-acct="addMember">追加</button></div>` : ''}
      <p class="muted small">メンバーになるには、Google ドライブでチームのフォルダを共有（編集者）してもらい、このアプリでそのフォルダを選びます。権限を決めていない人は「選手」です。「外す」は一覧から除くだけなので、Google ドライブの共有も解除してください。</p>`;
  }

  const picked = (kind, id) => LS.kind === kind && LS.ids.has(id);
  const isCut = (kind, id) => !!LS.clip && LS.clip.cut && LS.clip.kind === kind && LS.clip.ids.includes(id);
  const pickBox = (kind, id, name) => (isCoach() ? `<button class="lsel" data-lsel aria-pressed="${picked(kind, id)}" title="選ぶ（Shift でまとめて）" aria-label="${esc(name)}を選ぶ">${picked(kind, id) ? '✓' : ''}</button>` : '');

  function groupBox(g, gi, n) {
    const ls = S.db.labels.filter((l) => (g.id ? l.groupId === g.id : !get('labelGroups', l.groupId))).sort(byOrder);
    const held = LS.clip && LS.clip.kind === 'label' && g.id && isCoach();
    return `<div class="lbox${picked('group', g.id) ? ' picked' : ''}${isCut('group', g.id) ? ' cut' : ''}">
      ${g.id ? `<div class="lbox-h" data-coll="labelGroups" data-id="${g.id}">
        ${pickBox('group', g.id, g.name)}
        <input type="color" data-k="color" value="${esc(g.color)}">
        <input type="text" class="inp" data-k="name" value="${esc(g.name)}">
        <label class="ck sm"><input type="checkbox" data-k="exclusive" ${g.exclusive ? 'checked' : ''}>どれか1つ</label>
        <span class="ops"><button data-mv="-1" ${gi === 0 ? 'disabled' : ''}>↑</button><button data-mv="1" ${gi === n - 1 ? 'disabled' : ''}>↓</button><button class="del" data-del>×</button></span>
      </div>` : `<div class="lbox-h"><b>${esc(g.name)}</b></div>`}
      ${ls.map((l, i) => `<div class="lrow${picked('label', l.id) ? ' picked' : ''}${isCut('label', l.id) ? ' cut' : ''}" data-coll="labels" data-id="${l.id}">
        ${pickBox('label', l.id, l.name)}
        <input type="text" class="inp" data-k="name" value="${esc(l.name)}">
        <input type="text" class="inp key" data-k="key" maxlength="1" value="${esc(l.key || '')}" placeholder="キー" title="${esc(keyUse(l.key, l.id))}">${keyUse(l.key, l.id) ? `<i class="warn" title="${esc(keyUse(l.key, l.id))}">!</i>` : ''}
        <span class="ops"><button data-mv="-1" ${i === 0 ? 'disabled' : ''}>↑</button><button data-mv="1" ${i === ls.length - 1 ? 'disabled' : ''}>↓</button><button class="del" data-del>×</button></span>
      </div>${keyUse(l.key, l.id) ? `<small class="kclash">${esc(keyUse(l.key, l.id))}</small>` : ''}`).join('')}
      ${g.id ? `<div class="addrow"><input type="text" class="inp" data-newlabel="${g.id}" placeholder="${g.name === '選手' ? '例：#4 田中' : '新しいラベル'}"><button class="btn sm sec" data-addlabel="${g.id}">追加</button></div>` : ''}
      ${held ? `<button class="btn sm sec lpaste" data-lclip="paste" data-gid="${g.id}">ここに貼り付け（${LS.clip.ids.length}個）</button>` : ''}
    </div>`;
  }

  const PALETTE = ['#0B2A5B', '#C8102E', '#F2C811', '#2A7DE1', '#0E9AA7', '#7B4FD6', '#1A7F37', '#F08A24', '#E0457B', '#6E6E73'];

  function addCode() {
    const inp = $('#newCode'); const name = inp.value.trim(); if (!name) return inp.focus();
    const lid = curList();
    if (!get('codeLists', lid)) put('codeLists', { id: lid, name: listName(lid) || '基本', order: 0 }, { silent: true, history: false });
    const cs = listCodes(lid);
    put('codes', { listId: lid, name, color: PALETTE[cs.length % PALETTE.length], key: '', mode: 'toggle', pre: 5, post: 3, order: Math.max(0, ...cs.map((c) => c.order || 0)) + 1 }); // 新しいコードは「押して開始・もう一度押して終了」
    render(); $('#newCode').focus();
  }
  function addLabel(gid) {
    const inp = $(`[data-newlabel="${gid}"]`); const name = inp.value.trim(); if (!name) return inp.focus();
    const ls = S.db.labels.filter((l) => l.groupId === gid);
    if (ls.some((l) => l.name === name)) return toast('同じ名前のラベルがあります');
    put('labels', { name, groupId: gid, key: '', order: Math.max(0, ...ls.map((l) => l.order || 0)) + 1 });
    render(); const n = $(`[data-newlabel="${gid}"]`); if (n) n.focus();
  }
  async function addGroup() {
    const name = await promptBox('ラベルのグループを追加', 'グループ名（例：ディフェンス評価）');
    if (!name) return;
    const sid = curLSet();
    if (!get('labelSets', sid)) put('labelSets', { id: sid, name: labelSetName(sid) || '基本', order: 0 }, { silent: true, history: false });
    put('labelGroups', { name, setId: sid, color: PALETTE[S.db.labelGroups.length % PALETTE.length], exclusive: false, order: Math.max(0, ...S.db.labelGroups.map((g) => g.order || 0)) + 1 });
    render();
  }

  function move(coll, id, dir) {
    const item = get(coll, id);
    let arr = sorted(coll);
    if (coll === 'labels') arr = arr.filter((l) => l.groupId === item.groupId);
    if (coll === 'codes') arr = arr.filter((c) => listOf(c) === listOf(item));
    if (coll === 'labelGroups') arr = setGroups(curLSet()); // 列の並べ替えは、開いているラベルセットの中で
    const i = arr.findIndex((x) => x.id === id), j = i + dir;
    if (j < 0 || j >= arr.length) return;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    put(coll, arr.map((x, k) => ({ id: x.id, order: k })));
    render();
  }

  /** コード・ラベル・グループを消す。⌘Z で戻せるので確認は出さず、影響した数を知らせる */
  function remove(coll, id) {
    const it = get(coll, id);
    let note = '';
    if (coll === 'codes') {
      const hit = S.db.clips.filter((c) => c.codeId === id);
      if (hit.length) { put('clips', hit.map((c) => ({ id: c.id, codeId: '' })), { silent: true }); note = noCode(hit.length); }
    }
    if (coll === 'labels') {
      const n = S.db.clips.filter((c) => (c.labels || []).includes(id)).length;
      if (n) note = `。${n}本のクリップから外れました`;
    }
    if (coll === 'labelGroups') {
      const n = S.db.labels.filter((l) => l.groupId === id).length;
      if (n) note = `。中の${n}個のラベルは「グループなし」に移りました`;
    }
    del(coll, [id]);
    undoToast(`${{ codes: 'コード', labels: 'ラベル', labelGroups: 'グループ' }[coll] || ''}「${it.name}」を削除しました${note}`);
    render();
  }

  el.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.kval) return saveKeyValue(t);
    if (t.dataset.kbsel) { KB[t.dataset.kbsel] = t.value; return kbDraw(); }
    if (t.dataset.lsdef) {
      const m = t.dataset.lsdef;
      if (!t.checked) { t.checked = true; return toast('別のラベルセットで「既定」にすると切り替わります'); }
      const sid = curLSet();
      if (!get('labelSets', sid)) put('labelSets', { id: sid, name: labelSetName(sid) || '基本', order: 0 }, { silent: true, history: false });
      put('fr_config', { id: 'analysis', ['labelSet_' + m]: sid });
      toast(`${MODES[m]}の既定のラベルセットを「${labelSetName(sid)}」にしました`);
      return render();
    }
    if (t.dataset.tk) {
      const id = t.closest('[data-team-id]').dataset.teamId;
      const v = t.value.trim();
      if (t.dataset.tk === 'name' && !v) return render();
      put('teams', { id, [t.dataset.tk]: v });
      if (t.dataset.tk === 'name') toast('チーム名を変更しました（このチームのクリップにも反映されます）');
      return;
    }
    if (t.hasAttribute('data-mrole')) {
      const em = t.closest('[data-member]').dataset.member;
      const before = (get('members', em) || {}).role || 'player';
      const role = t.value;
      const what = { admin: 'メンバーの権限・トリミングの設定など、すべての操作ができるようになります', coach: 'コード・ラベルを編集でき、他の人のクリップも削除できるようになります', player: 'コード・ラベルの編集や、他の人のクリップの削除ができなくなります。この人が作ったコードなどは残ります' }[role];
      confirmBox(`${userName(em) || em} さんを「${ROLE[role]}」にしますか？`, `${what}。すぐにチーム全員の画面に反映されます（変更の記録に残ります）。`, `${ROLE[role]}にする`, role === 'admin' ? 'danger' : '').then((ok) => {
        if (!ok) { t.value = before; return; }
        changeMember(em, { role }).then((done) => {
          if (done) toast(`${userName(em) || em} さんを${ROLE[role]}にしました`); else t.value = before;
        });
      });
      return;
    }
    if (t.id === 'stAiModel' && api.aiConfigSet) {
      ST.ai.model = t.value;
      api.aiConfigSet({ model: t.value }).then(() => toast('AI モデルを保存しました', 'ok')).catch((e) => toast(e.message || '保存できませんでした', 'err'));
      return;
    }
    if (t.dataset.set) {
      const v = t.type === 'checkbox' ? t.checked : ['shareMaxMB', 'shareHeight'].includes(t.dataset.set) ? +t.value : t.value.trim();
      setSetting({ [t.dataset.set]: v });
      toast('保存しました', 'ok');
      return;
    }
    const row = t.closest('[data-coll]'); const k = t.dataset.k;
    if (!row || !k) return;
    let v = t.type === 'checkbox' ? t.checked : t.type === 'number' ? Math.max(0, parseFloat(t.value) || 0) : t.value.trim();
    if (k === 'key') v = String(v).toLowerCase().slice(0, 1);
    if (k === 'name' && !v) { render(); return; }
    put(row.dataset.coll, { id: row.dataset.id, [k]: v });
    if (k === 'key' && v && keyUse(v, row.dataset.id)) toast(`キー「${String(v).toUpperCase()}」: ${keyUse(v, row.dataset.id)}`, '', 9000); // 保存はする。重なりだけ知らせる
    if (k === 'key' || k === 'mode') render();
  });
  // キー欄は押したキーをそのまま入れる（日本語入力でも英字になるように）
  el.addEventListener('keydown', (e) => {
    if (e.target.id === 'stFind') {
      if (e.isComposing || e.keyCode === 229) return; // 日本語の変換中の Return・Esc は変換の操作
      if (e.key === 'Enter') {
        const { hits } = stFindMatches(e.target.value);
        if (hits.length) { e.preventDefault(); const [, sg, find] = hits[0]; try { localStorage.setItem('kfr.stMenu', sg); } catch (_) {} ST.hit = find; render(); }
      } else if (e.key === 'Escape' && ST.q) {
        e.preventDefault(); e.stopPropagation(); ST.q = ''; render(); const inp = $('#stFind', el); if (inp) inp.focus();
      }
      return;
    }
    if (e.key === 'Enter' && e.target.id === 'newTeam') { e.preventDefault(); return teamAction('add'); }
    if (e.target.dataset.k !== 'key') { if (e.key === 'Enter' && e.target.id === 'newCode') addCode(); if (e.key === 'Enter' && e.target.dataset.newlabel !== undefined) addLabel(e.target.dataset.newlabel); return; }
    if (e.key === 'Tab') return;
    e.preventDefault();
    const k = e.key === 'Backspace' || e.key === 'Delete' ? '' : keyName(e);
    if (k.length > 1 || k === ' ') return toast('キーは英数字1文字にしてください');
    e.target.value = k;
    e.target.dispatchEvent(new Event('change', { bubbles: true }));
  });
  // 画面を描き直すと日本語の変換が切れるので、変換中は待って、決まってから探す
  const findNow = (input) => {
    if (input.id !== 'stFind' || ST.q === input.value) return;
    ST.q = input.value;
    const pos = input.selectionStart;
    render();
    const inp = $('#stFind', el); if (inp) { inp.focus(); try { inp.setSelectionRange(pos, pos); } catch (_) {} }
  };
  el.addEventListener('input', (e) => { if (!e.isComposing) findNow(e.target); });
  el.addEventListener('compositionend', (e) => findNow(e.target));
  // Shift・⌘ を押しながら行を押したときは、文字の選択にしない
  el.addEventListener('mousedown', (e) => { if ((e.shiftKey || cmdKey(e)) && e.target.closest('.lrow[data-coll="labels"], .lbox-h[data-coll="labelGroups"]')) e.preventDefault(); });
  el.addEventListener('click', (e) => {
    if (pickClick(e)) return;
    const kbs = e.target.closest('[data-kbshift]'); if (kbs) { KB.shift = kbs.dataset.kbshift === '1'; return kbDraw(); }
    const kbk = e.target.closest('[data-kbk]'); if (kbk) { KB.key = KB.key === kbk.dataset.kbk ? '' : kbk.dataset.kbk; return kbDraw(); }
    const lcb = e.target.closest('[data-lclip]'); if (lcb) return clipAction(lcb.dataset.lclip, lcb);
    if (e.target.closest('[data-stback]')) { setTab(S.prevTab || 'library'); return; }
    if (e.target.closest('[data-stfind-clr]')) { ST.q = ''; render(); const inp = $('#stFind', el); if (inp) inp.focus(); return; }
    const fg = e.target.closest('[data-stfind-go]');
    if (fg) { const [sg, find] = fg.dataset.stfindGo.split(':'); try { localStorage.setItem('kfr.stMenu', sg); } catch (_) {} ST.hit = find; render(); return; }
    const sa = e.target.closest('[data-setup-act]');
    if (sa) {
      const a = sa.dataset.setupAct;
      if (a === 'profile') return editProfile();
      if (a === 'share') return api.teamWebUrl().then((u) => (u ? api.openExternal(u) : toast('Google ドライブの中のフォルダではないか、まだ同期されていません', 'err')));
      if (a === 'members') return openSection('admin');
      if (a === 'codes') return openSection('lists');
      if (a === 'key' || a === 'site') { if (S.views.share && S.views.share.openSite) S.views.share.openSite(); else setTab('share'); return; }
      return;
    }
    const m = e.target.closest('[data-stm]');
    if (m) { try { localStorage.setItem('kfr.stMenu', m.dataset.stm); } catch (_) {} render(); el.scrollTop = 0; return; }
    const t = e.target;
    const ac = t.closest('[data-acct]');
    if (ac) {
      const a = ac.dataset.acct;
      if (a === 'finder') return api.openPath(S.team.dir);
      if (a === 'web') return api.teamWebUrl().then((u) => (u ? api.openExternal(u) : toast('Google ドライブの中のフォルダではないか、まだ同期されていません', 'err')));
      if (a === 'change') return changeTeamConfirm();
      if (a === 'name') {
        const n = $('#stName').value.trim(); if (!n) return toast('名前を入力してください');
        return api.teamName(n).then(() => { S.myName = n; S.users[S.me] = n; renderAccount(); toast('名前を変更しました'); });
      }
      if (a === 'audit') return openAuditLog();
      if (a === 'addMember') {
        const em = $('#mEmail').value.trim().toLowerCase();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) return toast('メールアドレスを確認してください');
        const role = $('#mRole').value;
        if (em === S.owner || em === S.me) return toast('一番の管理者と自分の権限は、ここでは変えられません');
        return changeMember(em, { role, out: false }).then((done) => {
          if (done) { toast(`${em} を${ROLE[role]}にしました。Google ドライブでフォルダの共有も忘れずに。`, '', 6000); render(); }
        });
      }
    }
    const ma = t.closest('[data-mact]'); if (ma) return memberAction(ma.dataset.mact, (ma.closest('[data-member]') || { dataset: {} }).dataset.member);
    const aib = t.closest('[data-ai]'); if (aib) return aiAction(aib.dataset.ai, aib);
    const lc = t.closest('[data-list]'); if (lc) { ST.list = lc.dataset.list; return render(); }
    const la = t.closest('[data-lact]'); if (la) return listAction(la.dataset.lact);
    const ta = t.closest('[data-tact]'); if (ta) return teamAction(ta.dataset.tact, t.closest('[data-team-id]'));
    const kr = t.closest('[data-krec]'); if (kr) return recordKey(kr);
    const lsb = t.closest('[data-lset]'); if (lsb) { ST.lset = lsb.dataset.lset; return render(); }
    const lsa = t.closest('[data-lsact]'); if (lsa) return labelSetAction(lsa.dataset.lsact);
    if (t.closest('[data-kact="reset"]')) { confirmBox('キー操作を初期設定に戻しますか？', '自分で変えたキーと、速さ・秒数がすべて初期設定に戻ります。', '初期設定に戻す').then((ok) => { if (ok) { setSetting({ keymap: {} }); toast('キー操作を初期設定に戻しました'); render(); } }); return; }
    // テーマのボタン（<html> にも data-theme があるので、別の名前の属性で見分ける）
    const th = t.closest('[data-theme-set]'); if (th) { const v = th.dataset.themeSet; setTheme(v).then(() => { $$('#stTheme button').forEach((x) => pressBtn(x, x.dataset.themeSet === v)); toast('テーマを変更しました', 'ok'); }); return; }
    const ac2 = t.closest('[data-accent-set]'); if (ac2) { const v = ac2.dataset.accentSet; setAccent(v); $$('#stAccent .accopt').forEach((x) => pressBtn(x, x.dataset.accentSet === v)); ac2.blur(); toast('カラーテーマを変更しました', 'ok'); return; }
    if (t.closest('[data-add="codes"]')) return addCode();
    if (t.closest('[data-add="labelGroups"]')) return addGroup();
    const al = t.closest('[data-addlabel]'); if (al) return addLabel(al.dataset.addlabel);
    const wd = t.closest('[data-webdata]');
    if (wd) return webDataClear(wd.dataset.webdata);
    if (t.closest('[data-open="root"]')) return api.openPath(S.paths.root);
    const row = t.closest('[data-coll]'); if (!row || !row.dataset.id) return;
    const mv = t.closest('[data-mv]'); if (mv) return move(row.dataset.coll, row.dataset.id, +mv.dataset.mv);
    if (t.closest('[data-del]')) return remove(row.dataset.coll, row.dataset.id);
  });

  onChange((w) => { if (S.tab === 'settings' && ['teams', 'codeLists', 'codes', 'labelSets', 'labels', 'labelGroups', 'members', 'role', 'games', 'fr_config', 'shareConfig', 'playerSite', 'siteItems'].includes(w) && !el.contains(document.activeElement)) render(); });

  /** 右上の名前のメニューから、設定の項目を指定して開く */
  function openSection(k, find) { try { localStorage.setItem('kfr.stMenu', k); } catch (_) {} if (find) ST.hit = find; if (S.tab === 'settings') render(); else setTab('settings'); }
  return { show: render, open: openSection, menu: menuItems, onKey };
})();

/* kfr-build:2.41.0-web-20270103-004446 */

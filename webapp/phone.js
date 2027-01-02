'use strict';
/**
 * スマホ（iPhone など）の画面（v2.1。本多の指定: 分析は使わず、試合映像・クリップ・プレイリストを見やすく）
 *  - 幅がせまいときだけ <html class="phone"> と window.KFR_PHONE を付ける（見た目は web.css の「スマホ」の所）。iPad・Mac は変わらない
 *  - 分析タブの代わりに、試合を見るだけの画面（上に映像、下にその試合のクリップ）を出す
 */
(() => {
  const MQ = matchMedia('(max-width: 640px), (max-height: 500px) and (max-width: 960px)');
  const sync = () => {
    window.KFR_PHONE = MQ.matches;
    document.documentElement.classList.toggle('phone', MQ.matches);
    if (!MQ.matches) { close(); closeSheet(); }
    if (window.S_READY) { applyRoleModes(); const v = S.views[S.tab]; if (v && v.show) v.show(); }
  };
  MQ.addEventListener('change', () => sync());

  let V = null; // { ov, P, gameId, cid, saved, drag }
  const gameClips = (gid) => S.db.clips.filter((c) => c.gameId === gid).sort((a, b) => a.start - b.start);
  function syncRate() {
    if (!V) return;
    const b = V.ov.querySelector('[data-v=rate]');
    const v = V.ov.querySelector('video');
    const r = (v && v.playbackRate) || 1;
    if (b) { b.textContent = r + 'x'; b.setAttribute('aria-label', `再生の速さ ${r}x`); }
  }
  function build() {
    const ov = document.createElement('div');
    ov.className = 'phv hidden';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.setAttribute('aria-label', '試合を見る');
    ov.innerHTML = `
      <div class="phv-h"><button type="button" class="btn sm sec" data-v="close">← 戻る</button><b class="phv-t"></b><span class="phv-pos muted small" aria-live="polite"></span></div>
      <div class="vwrap phv-v"><video preload="auto" playsinline></video><div class="vmsg hidden"></div></div>
      <div class="phv-seek"><span class="phv-mode bdg sub">全体</span><input type="range" min="0" max="1000" value="0" aria-label="再生位置"><span class="mono phv-time"></span></div>
      <div class="phv-c">
        <button type="button" data-v="b10" aria-label="10秒戻る">«10</button><button type="button" data-v="b5" aria-label="5秒戻る">‹5</button>
        <button type="button" data-v="play" class="play" aria-label="再生・停止">▶</button>
        <button type="button" data-v="f5" aria-label="5秒進む">5›</button><button type="button" data-v="f10" aria-label="10秒進む">10»</button>
        <button type="button" data-v="rate" aria-label="再生の速さ 1x">1x</button>
      </div>
      <div class="phv-mk"></div>
      <div class="phv-l"></div>`;
    document.body.appendChild(ov);
    const v = ov.querySelector('video'), range = ov.querySelector('input');
    const P = new Player(v, { getCuts: () => (V && V.cid ? null : gameCuts(game(V && V.gameId))), onError: (g) => { const m = ov.querySelector('.vmsg'); m.innerHTML = playErrorHtml(g); m.classList.remove('hidden'); } });
    attachScrub(ov.querySelector('.phv-v'), { getPlayer: () => P });
    V = { ov, P, gameId: '', cid: '', saved: 0, mk: newMk() };
    KFRMarks.attachMarks(P, ov.querySelector('.phv-v'), () => (V.cid ? KFRMarks.marksIn(get('clips', V.cid)) : []));
    const bar = () => {
      const d = P.duration || 1;
      if (document.activeElement !== range || !V.drag) range.value = String(Math.round(P.time / d * 1000));
      ov.querySelector('.phv-time').textContent = `${fmtTime(P.time)} / ${fmtTime(d)}`;
      ov.querySelector('[data-v=play]').textContent = P.paused ? '▶' : '❚❚';
      ov.querySelector('[data-v=play]').setAttribute('aria-label', P.paused ? '再生' : '一時停止');
      if (!V.cid && Math.abs(P.time - V.saved) > 10) keep();
    };
    for (const e of ['timeupdate', 'play', 'pause', 'loadedmetadata', 'seeked']) v.addEventListener(e, bar);
    v.addEventListener('ratechange', syncRate);
    v.addEventListener('loadeddata', () => ov.querySelector('.vmsg').classList.add('hidden'));
    v.addEventListener('click', () => P.toggle());
    range.addEventListener('input', () => { V.drag = true; whole(); v.currentTime = range.value / 1000 * (P.duration || 0); });
    range.addEventListener('change', () => { V.drag = false; range.blur(); });
    ov.addEventListener('click', (e) => {
      const c = e.target.closest('[data-pc]'); if (c) return playClip(c.dataset.pc);
      const k = e.target.closest('[data-mk]'); if (k) return mkAct(k.dataset.mk, k.dataset.id);
      const b = e.target.closest('[data-v]'); if (!b) return;
      const a = b.dataset.v;
      if (a === 'close') return close();
      if (a === 'play') return P.toggle();
      if (a === 'whole') { whole(); return P.play(); }
      if (a === 'prevclip' || a === 'nextclip') return stepClip(a === 'nextclip' ? 1 : -1);
      if (a === 'rate') { const rs = [1, 1.5, 2, 0.5]; const r = rs[(rs.indexOf(v.playbackRate) + 1) % rs.length]; P.rate(r); syncRate(); return; }
      const s = { b10: -10, b5: -5, f5: 5, f10: 10 }[a];
      if (s) { if (V.cid) P.scrubBy(s, { clampToRange: true }); else P.skip(s); }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && V && !V.ov.classList.contains('hidden')) { e.preventDefault(); close(); }
    });
  }
  // ---------------------------------------------------------------- クリップを作る（簡単な版。本多の指定: 開始・終了＋チーム・ラベル）
  // 名前・公開の範囲などは、あとで iPad・Mac の分析で直す
  const newMk = () => ({ start: null, end: null, code: '', side: '', labels: new Set(), period: '' });
  function codeChoices(g) {
    if (gameMode(g) === 'study') { const t = studyTeams(g); return ['A', 'B'].map((s) => ({ key: s, name: t[s], color: sideColor(g, s), side: s, code: '' })); }
    return listCodes(gameList(g)).map((c) => ({ key: c.id, name: c.name, color: c.color, side: '', code: c.id }));
  }
  function paintMk() {
    const box = V.ov.querySelector('.phv-mk'), g = game(V.gameId), m = V.mk;
    V.ov.classList.toggle('forming', !!g && m.end !== null); // 選ぶ間は、下の一覧をしまって広く使う
    if (!g || S.role === 'player') { box.innerHTML = ''; return; } // 選手は作らない（分析を使うのはコーチ・管理者）
    if (m.start === null) { box.innerHTML = '<button type="button" class="btn sec phv-big" data-mk="start">● ここから開始（クリップを作る）</button>'; return; }
    if (m.end === null) {
      box.innerHTML = `<div class="phv-rec"><span class="rec">● ${fmtTime(m.start)} から</span><button type="button" class="btn phv-big" data-mk="end">■ ここで終了</button><button type="button" class="btn sec" data-mk="cancel">取り消し</button></div>`;
      return;
    }
    const chip = (kind, id, name, on, color) => `<button type="button" class="phv-chip${on ? ' on' : ''}" data-mk="${kind}" data-id="${esc(id)}" aria-pressed="${on}">${color ? `<i class="dot" style="background:${esc(color)}"></i>` : ''}${esc(name)}</button>`;
    const cs = codeChoices(g), study = gameMode(g) === 'study';
    const labels = setLabels(gameLabelSet(g));
    const groups = [...setGroups(gameLabelSet(g)).map((x) => ({ name: x.name, list: labels.filter((l) => l.groupId === x.id).sort(byOrder) })),
      { name: '', list: labels.filter((l) => !get('labelGroups', l.groupId)).sort(byOrder) }].filter((x) => x.list.length);
    box.innerHTML = `<div class="phv-form">
      <b class="mono">${fmtTime(m.start)}〜${fmtTime(m.end)}（${fmtDur(m.end - m.start)}）</b>
      ${cs.length ? `<div class="phv-grp"><small>${study ? 'チーム' : 'コード'}</small>${cs.map((c) => chip('code', c.key, c.name, (m.side || m.code) === c.key, c.color)).join('')}</div>` : ''}
      ${study ? '' : `<div class="phv-grp"><small>期</small>${['', '1Q', '2Q', '3Q', '4Q', 'OT'].map((p) => chip('period', p, p || '期なし', m.period === p)).join('')}</div>`}
      ${groups.map((x) => `<div class="phv-grp">${x.name ? `<small>${esc(x.name)}</small>` : ''}${x.list.map((l) => chip('label', l.id, l.name, m.labels.has(l.id))).join('')}</div>`).join('')}
      <div class="phv-rec phv-save"><button type="button" class="btn phv-big" data-mk="save"${cs.length && !m.side && !m.code ? ' disabled' : ''}>クリップを保存</button><button type="button" class="btn sec" data-mk="cancel">やめる</button></div>
      ${cs.length && !m.side && !m.code ? `<small class="muted">${study ? 'チーム' : 'コード'}を選ぶと保存できます</small>` : ''}
    </div>`;
  }
  function mkAct(a, id) {
    const g = game(V.gameId), m = V.mk; if (!g) return;
    if (a === 'start') { whole(); V.mk = newMk(); V.mk.start = V.P.time; V.mk.period = gamePref(g.id).period || '1Q'; V.P.play(); }
    else if (a === 'cancel') V.mk = newMk();
    else if (a === 'end') {
      const end = V.P.time;
      if (end - m.start < 0.3) return toast('クリップが短すぎます（開始より先で「ここで終了」を押してください）');
      m.end = Math.min(end, g.duration || end); V.P.pause();
    } else if (a === 'code') { const c = codeChoices(g).find((x) => x.key === id); if (c) { m.side = c.side; m.code = c.code; } }
    else if (a === 'period') m.period = id;
    else if (a === 'label') {
      if (!m.labels.delete(id)) {
        const l = label(id), x = l && get('labelGroups', l.groupId);
        if (x && x.exclusive) for (const y of [...m.labels]) if ((label(y) || {}).groupId === x.id) m.labels.delete(y);
        m.labels.add(id);
      }
    } else if (a === 'save') return saveMk(g);
    paintMk();
  }
  function saveMk(g) {
    const m = V.mk, mode = gameMode(g), now = Date.now();
    const [c] = put('clips', { id: rid(), gameId: g.id, codeId: m.code, ...(m.side ? { side: m.side } : {}), start: m.start, end: m.end, labels: [...m.labels], period: mode === 'study' ? '' : m.period, note: '', title: '', mode, visibility: defaultVisibility('clips'), createdAt: now, updatedAt: now });
    if (!c) return;
    V.mk = newMk(); paintMk(); list();
    toast(`クリップを作りました（${c.visibility === 'all' ? '全員に公開' : '自分だけ'}）`, '', 7000, ['取り消す', () => { del('clips', [c.id]); if (V.cid === c.id) whole(); list(); }]);
  }

  /** 見ていた位置を覚える（分析タブと同じもの） */
  function keep() { if (V && V.gameId && !V.cid && V.P.time > 1) { V.saved = V.P.time; setGamePref(V.gameId, { lastPos: V.P.time }); } }
  /** クリップだけの再生をやめて、試合を通しで見る */
  function whole() { if (!V.cid) return; V.cid = ''; V.P.clearRange(); list(); }
  function stepClip(dir) {
    if (!V || !V.gameId) return;
    const cs = gameClips(V.gameId);
    if (!cs.length) return;
    const i = cs.findIndex((c) => c.id === V.cid);
    const next = i < 0 ? (dir > 0 ? 0 : cs.length - 1) : i + dir;
    if (next >= 0 && next < cs.length) playClip(cs[next].id);
  }
  async function playClip(id) {
    const c = get('clips', id); if (!c) return;
    keep(); V.cid = id; list();
    const cur = V.ov.querySelector('.phv-i.on');
    if (cur && cur.scrollIntoView) try { cur.scrollIntoView({ block: 'nearest' }); } catch (_) {}
    await V.P.playRange(c.gameId, c.start, c.end);
  }
  function list() {
    const cs = gameClips(V.gameId);
    const idx = V.cid ? cs.findIndex((c) => c.id === V.cid) : -1;
    const curClip = idx >= 0 ? cs[idx] : null;
    const posEl = V.ov.querySelector('.phv-pos');
    if (posEl) posEl.textContent = curClip ? `${idx + 1} / ${cs.length}` : (cs.length ? `通し再生` : '');
    const modeEl = V.ov.querySelector('.phv-mode');
    if (modeEl) { modeEl.textContent = curClip ? 'クリップ' : '全体'; modeEl.className = `phv-mode bdg ${curClip ? 'warn' : 'sub'}`; }
    const nowBar = curClip ? `<div class="phv-now">
        <span class="phv-now-t"><b>${esc(clipTitle(curClip))}</b><small>${idx + 1} / ${cs.length}本目・${fmtTime(curClip.start)}〜${fmtTime(curClip.end)}</small></span>
        <div class="phv-now-acts">
          <button type="button" class="btn xs sec" data-v="prevclip" aria-label="前のクリップ"${idx <= 0 ? ' disabled' : ''}>‹ 前</button>
          <button type="button" class="btn xs sec" data-v="nextclip" aria-label="次のクリップ"${idx >= cs.length - 1 ? ' disabled' : ''}>次 ›</button>
          <button type="button" class="btn xs sec" data-v="whole">全体へ</button>
        </div>
      </div>` : '';
    V.ov.querySelector('.phv-l').innerHTML = `${nowBar}<div class="ph">この試合のクリップ <small>${cs.length}本</small></div>`
      + (cs.map((c) => `<button type="button" class="phv-i${c.id === V.cid ? ' on' : ''}"${c.id === V.cid ? ' aria-current="true"' : ''} data-pc="${c.id}"><i class="dot" style="background:${esc(clipColor(c))}"></i><span><b>${esc(clipTitle(c))} ${pubBadge('clip', c, { compact: true })}</b>${c.note ? `<small>${esc(c.note)}</small>` : ''}</span><em class="mono">${fmtTime(c.start)}</em></button>`).join('')
        || '<p class="muted small">この試合のクリップはまだありません。「全体」で試合を通しで見られます。</p>');
  }
  async function openGame(id, t) {
    const g = game(id); if (!g) return;
    recentPush('games', id);
    if (!V) build();
    V.gameId = id; V.cid = ''; V.mk = newMk(); V.P.clearRange();
    paintMk();
    V.ov.classList.remove('hidden');
    V.ov.querySelector('.phv-t').textContent = g.title || '';
    syncRate();
    list();
    let at = t != null ? t : gamePref(id).lastPos || 0;
    const cut = V.P.cutAt(at); if (cut && cut.e < g.duration - 0.2) at = cut.e;
    V.saved = at;
    const auto = Player.autoplayOk();
    if (!(await V.P.load(id, at, auto))) { const m = V.ov.querySelector('.vmsg'); m.innerHTML = playErrorHtml(g); m.classList.remove('hidden'); } else if (!auto) V.P.offerPlay();
  }
  function close() { if (!V || V.ov.classList.contains('hidden')) return; keep(); V.ov.classList.add('hidden'); V.P.unload(); V.gameId = ''; V.cid = ''; }

  /* 横にスクロールできる段は、右に続きがあるときだけ端を薄くする（スクロールバーは出していないので） */
  const SCROLLERS = '.stmenu-items, .cl-acts, .cl-prev .pctl';
  let marking = false;
  const mark = () => {
    if (marking) return;
    marking = true;
    requestAnimationFrame(() => {
      marking = false;
      if (!window.KFR_PHONE) return;
      for (const el of document.querySelectorAll(SCROLLERS)) el.classList.toggle('more-r', el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
    });
  };
  document.addEventListener('scroll', mark, true);
  addEventListener('resize', mark);
  new MutationObserver(mark).observe(document.body, { childList: true, subtree: true });

  // ---------------------------------------------------------------- プレーブック・プレーボード（見るだけ。本多の指定。書くのは iPad・Mac）
  let bookId = '';
  /** その画面に、スマホ用の見るだけの欄を1つ置く（元の画面は web.css で隠す） */
  function reader(tabId) {
    const sec = document.getElementById(tabId);
    let box = sec.querySelector(':scope > .phread');
    if (!box) {
      box = document.createElement('div'); box.className = 'phread'; sec.appendChild(box);
      box.addEventListener('click', (e) => {
        const b = e.target.closest('[data-ph]'); if (b) act(b.dataset.ph, b.dataset.id);
      });
    }
    return box;
  }
  const PB = () => window.KFRPlaybook;
  /** 映像・図・リールのボタン1つ。m: { k, id, url, title } */
  function mediaName(m) {
    const name = m.title || '';
    if (m.k === 'clip') { const c = get('clips', m.id); return c ? clipTitle(c) : name; }
    if (m.k === 'playlist') return (get('playlists', m.id) || {}).name || name;
    if (m.k === 'play') return (get('plays', m.id) || {}).title || name || 'プレーの図';
    return name || (PB().parseReelUrl(m.url) ? PB().reelLabel(PB().parseReelUrl(m.url)) : 'Instagram リール');
  }
  function mediaButton(m, indent = 0) {
    const name = mediaName(m);
    return `<button type="button" class="phv-i${indent ? ` phr-i${indent}` : ''}" data-ph="media:${m.k}" data-id="${esc(m.k === 'reel' ? m.url : m.id)}"><span><b>${m.k === 'play' ? '🏀' : '▶'} ${esc(name)}</b></span></button>`;
  }
  function styledTextHtml(text, styles) {
    if (!styles || !styles.length) return esc(text);
    let h = '', i = 0;
    for (const r of styles) {
      const s = Math.max(r.s, i), e = Math.min(r.e, text.length);
      if (e <= s) continue;
      const cls = ['pb-s', r.b && 'pb-b', r.u && 'pb-u', r.c && `pb-tc-${r.c}`, r.bg && `pb-bg-${r.bg}`].filter(Boolean).join(' ');
      h += esc(text.slice(i, s)) + `<span class="${cls}">${esc(text.slice(s, e))}</span>`;
      i = e;
    }
    return h + esc(text.slice(i));
  }
  function rowHtml(b) {
    const P = PB();
    if (P.isMedia(b)) return mediaButton(P.mediaOf(b), P.indentOf(b));
    if (!P.isText(b)) return '';
    const links = P.linksOf(b).map((l) => mediaButton(l)).join('');
    const body = styledTextHtml(b.text || '', P.stylesOf(b));
    if (P.isHead(b)) return `<h3 class="phr-h phr-h${P.lvOf(b)}">${body}</h3>${links}`;
    return `<p class="phr-p phr-i${P.indentOf(b)}">${P.listOf(b) ? '・' : ''}${body}</p>${links}`;
  }
  /** 映像・図のまとまりを開いているもの（まとまりの最初の行の ID。スマホの読む画面。2027-01-02 川野辺の指定で、1つでもたたむ） */
  const phOpen = new Set();
  function runRows(list) {
    const P = PB(), runs = P.mediaRuns(list), at = new Map(runs.map((r) => [r.start, r]));
    let h = '';
    for (let i = 0; i < list.length; i++) {
      const r = at.get(i);
      if (!r) { h += rowHtml(list[i]); continue; }
      const rows = list.slice(r.start, r.end), open = phOpen.has(r.ids[0]), one = rows.length === 1;
      const m = P.mediaOf(rows[0]), ind = P.indentOf(rows[0]);
      // 1つだけのまとまりは、押したらすぐ開く（映像を再生・図を出す）。2つ以上は開いて中を見せる
      const act = one ? `data-ph="media:${m.k}" data-id="${esc(m.k === 'reel' ? m.url : m.id)}"` : `data-ph="mgrp" data-id="${esc(r.ids[0])}" aria-expanded="${open}"`;
      const names = one ? mediaName(m) : rows.map((b) => mediaName(P.mediaOf(b))).filter(Boolean).join('、');
      h += `<button type="button" class="phv-i phr-mgrp${ind ? ` phr-i${ind}` : ''}" ${act}><span><b>${one ? '' : `${open ? '▾' : '▸'} `}${m.k === 'play' && one ? '🏀' : '▶'} ${esc(P.runLabel(r))}</b><small>${esc(names)}</small></span></button>`;
      if (open && !one) h += rows.map(rowHtml).join('');
      i = r.end - 1;
    }
    return h;
  }
  function showBooks() {
    const box = reader('tab-playbook'), P = PB();
    const books = [...S.db.playbooks].sort(P.byOrder);
    const cur = books.find((b) => b.id === bookId);
    if (!cur) {
      bookId = '';
      box.innerHTML = '<div class="pagebar"><h2>プレーブック</h2></div>'
        + (books.map((b) => `<button type="button" class="phv-i" data-ph="book" data-id="${esc(b.id)}"><span><b>${esc(b.name || '名前のない冊')}</b></span></button>`).join('')
          || '<p class="muted">まだ冊がありません。iPad か Mac で作れます。</p>');
      return;
    }
    box.innerHTML = `<div class="pagebar"><button type="button" class="btn sm sec" data-ph="books">← 一覧</button><h2>${esc(cur.name || '名前のない冊')}</h2></div>`
      + (runRows(P.blocksOf(S.db.pbBlocks, cur.id)) || '<p class="muted">まだ中身がありません。</p>');
  }
  function showPlays() {
    const box = reader('tab-playboard');
    const rows = [...S.db.plays].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    box.innerHTML = '<div class="pagebar"><h2>プレーボード</h2></div>'
      + (rows.map((r) => `<button type="button" class="phv-i" data-ph="media:play" data-id="${esc(r.id)}"><span><b>${esc(r.title || '名前のないプレー')}</b>${r.series || (r.tags || []).length ? `<small>${esc([r.series, ...(r.tags || [])].filter(Boolean).join(' ・ '))}</small>` : ''}</span></button>`).join('')
        || '<p class="muted">まだプレーがありません。iPad か Mac で作れます。</p>');
  }

  /** 図・プレイリストを出す、画面いっぱいの欄 */
  let sheet = null;
  function closeSheet() { if (!sheet) return; if (sheet.pv) sheet.pv.stop(); sheet.ov.remove(); sheet = null; }
  function openSheet(title) {
    closeSheet();
    const ov = document.createElement('div');
    ov.className = 'phv phsheet'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', title);
    ov.innerHTML = `<div class="phv-h"><button type="button" class="btn sm sec" data-ph="shut">← 戻る</button><b class="phv-t">${esc(title)}</b></div><div class="phv-l"></div>`;
    ov.addEventListener('click', (e) => { const b = e.target.closest('[data-ph]'); if (b) act(b.dataset.ph, b.dataset.id); });
    document.body.appendChild(ov);
    sheet = { ov, body: ov.querySelector('.phv-l'), pv: null };
    return sheet;
  }
  const GONE = 'この映像は見つかりません（消されたか、公開されていません）';
  async function openClip(id) {
    const c = get('clips', id); if (!c) return toast(GONE);
    const rl = PB().clipReel(c);
    if (rl) {
      const s = openSheet(clipTitle(c));
      s.body.innerHTML = `<div class="ph-reel"><iframe src="${esc(rl.embed)}" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen loading="lazy" title="Instagram"></iframe></div>`
        + (c.note ? `<div class="coach"><b>キャプション</b>${esc(c.note)}</div>` : '')
        + `<div style="text-align:center;margin-top:8px"><button type="button" class="btn sm sec" data-ph="media:reel" data-id="${esc(rl.url)}">Instagram で開く ↗</button></div>`;
      return;
    }
    if (!game(c.gameId)) return toast(GONE);
    closeSheet();
    await openGame(c.gameId, c.start);
    await playClip(id);
  }
  function act(a, id) {
    if (a === 'shut') return closeSheet();
    if (a === 'book') { bookId = id; return showBooks(); }
    if (a === 'books') { bookId = ''; return showBooks(); }
    if (a === 'mgrp') { if (phOpen.has(id)) phOpen.delete(id); else phOpen.add(id); return showBooks(); }
    if (a === 'media:clip') return openClip(id);
    if (a === 'media:reel') { const r = PB().parseReelUrl(id); return r && api.openExternal(r.url); }
    if (a === 'media:playlist') {
      const pl = get('playlists', id); if (!pl) return toast(GONE);
      const items = (pl.items || []).map((x) => get('clips', x)).filter(Boolean);
      openSheet(pl.name || 'プレイリスト').body.innerHTML = items.map((c) => `<button type="button" class="phv-i" data-ph="media:clip" data-id="${esc(c.id)}"><i class="dot" style="background:${esc(clipColor(c))}"></i><span><b>${esc(clipTitle(c))}</b></span></button>`).join('') || '<p class="muted">見られるクリップがありません。</p>';
      return;
    }
    if (a === 'media:play') {
      const rec = get('plays', id); if (!rec) return toast('このプレーの図は見つかりません（消された可能性があります）');
      const s = openSheet(rec.title || 'プレーの図');
      s.pv = KFRPlayView.make(KFRPlayCore, KFRPlayDraw, KFRPlayCore.toBoard(rec));
      s.body.appendChild(s.pv.el); s.pv.play();
    }
  }
  onChange((w) => {
    if (!window.KFR_PHONE) return;
    if (S.tab === 'playbook' && (!w || ['playbooks', 'pbBlocks', 'clips', 'playlists', 'plays'].includes(w))) showBooks();
    if (S.tab === 'playboard' && (!w || w === 'plays')) showPlays();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheet && (!V || V.ov.classList.contains('hidden'))) { e.preventDefault(); closeSheet(); } });

  window.KFRPhone = { openGame, close, showBooks, showPlays };
  window.KFR_PHONE = MQ.matches;
  document.documentElement.classList.toggle('phone', MQ.matches);
})();

/* kfr-build:2.41.0-web-20270103-004446 */

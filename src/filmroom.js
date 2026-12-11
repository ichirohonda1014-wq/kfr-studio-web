'use strict';
/**
 * FILM ROOM タブ: アプリに搭載した FILM ROOM（web/index.html と同じもの）を表示し、
 * 作ったクリップを書き出して FILM ROOM の「クリップを追加」画面へ渡す（容量の上限なし）。
 * 最後の「アップロード」はコーチが内容を確認して押す（元の FILM ROOM と同じ流れ）。
 * FILM ROOM のデータはチームのフォルダ（Google ドライブ）に保存し、メンバーはこのアプリの中で見る。
 */

/* FILM ROOM のページ（iframe）から使う窓口: データはアプリと同じチームの記録、動画はチームのフォルダの「FILM ROOM」 */
const FR_COLL = { teams: 'fr_teams', series: 'fr_series', groups: 'fr_groups', categories: 'fr_categories', clips: 'fr_clips', config: 'fr_config' };
const frc = (n) => FR_COLL[n] || 'fr_' + n;
const frSubs = new Set();
const frFire = (s) => setTimeout(() => { try { s.fn(); } catch (_) { frSubs.delete(s); } }, 0);
onChange((w) => { for (const s of [...frSubs]) if (s.coll === w) frFire(s); });
const frDenied = () => Object.assign(new Error('FILM ROOM の編集はコーチ・管理者だけができます'), { code: 'invalid_argument' });
const own = (x) => JSON.parse(JSON.stringify(x || {}));
window.KFRHost = {
  list: (n) => S.db[frc(n)] || [],
  get: (n, id) => get(frc(n), id) || null,
  subscribe(n, fn) { const s = { coll: frc(n), fn }; frSubs.add(s); frFire(s); return () => frSubs.delete(s); },
  add(n, data) { const [o] = put(frc(n), own(data)); if (!o) throw frDenied(); return o.id; },
  update(n, id, data) { if (!put(frc(n), { ...own(data), id }).length) throw frDenied(); },
  remove(n, id) { if (!isCoach()) throw frDenied(); del(frc(n), [id]); },
  saveAsset: (bytes, type) => api.frSave({ bytes, type }),
  deleteAsset: (id) => api.frDelete(id),
  fileUrl: (id) => (/^https?:/.test(id) ? id : fileUrl(teamPath(id))),
  canEdit: () => isCoach() && !window.KFR_WEB, // Web 版（iPad）は見るだけ
  me: () => S.me,
  role: () => S.role,
  profiles: (ids) => Object.fromEntries(ids.map((id) => [id, { name: id === S.me ? S.myName || '自分' : userName(id) }])),
};

S.views.filmroom = (() => {
  const el = $('#tab-filmroom');
  const F = {
    built: false, frame: null,
    queue: [],       // { id, clipIds, files:[{clipId,path,name,size}], meta, state, msg }
    busy: false, autoNext: true,
  };

  const frUrl = () => (window.KFR_WEB ? 'web/index.html?embed=1' : 'app://kfr/web/index.html?embed=1');
  const fr = () => { try { return F.frame && F.frame.contentWindow && F.frame.contentWindow.KFR_FR; } catch (_) { return null; } };

  function build() {
    el.innerHTML = `
      <div class="fr">
        <div class="fr-main">
          <div class="fr-bar">
            <span class="frst" id="frStatus">${isCoach() ? 'コーチとして接続中（クリップの追加・編集ができます）' : '閲覧モード（FILM ROOM への投稿はコーチだけができます）'}</span>
            <button class="btn sm sec" data-f="reload">再読み込み</button>
          </div>
          <iframe id="frView" src="${esc(frUrl())}"></iframe>
        </div>
        <aside class="fr-side">
          <div class="ph">送信待ちのクリップ<div class="hspacer"></div><button class="link" data-f="folder">フォルダ</button></div>
          <p class="muted small">「FILM ROOMへ送る」を押したクリップは、ここで書き出されてから FILM ROOM の「クリップを追加」画面に入ります。<b>対象・シリーズ・カテゴリーを確認して「アップロード」を押してください。</b></p>
          <div id="frQueue"></div>
          <label class="ck"><input type="checkbox" id="frAuto" checked> アップロード画面を閉じたら次のまとまりを自動で開く</label>
          <p class="muted small">FILM ROOM に追加したクリップは、チームのフォルダの「FILM ROOM」フォルダに保存され、メンバー全員がこのアプリの FILM ROOM タブで見られます。</p>
        </aside>
      </div>`;
    F.frame = $('#frView');
    el.addEventListener('click', onClick);
    el.addEventListener('change', (e) => { if (e.target.id === 'frAuto') F.autoNext = e.target.checked; });
    F.built = true;
  }

  function markShared(ids) {
    put('clips', ids.map((id) => get('clips', id)).filter(Boolean).map((c) => ({ id: c.id, sharedAt: Date.now() })));
  }

  function renderQueue() {
    const box = $('#frQueue'); if (!box) return;
    if (!F.queue.length) { box.innerHTML = '<div class="empty sm"><p>送信待ちはありません</p></div>'; return; }
    const stLabel = { preparing: '書き出し中…', ready: '渡す準備OK', sent: 'FILM ROOM で「アップロード」を押してください', done: '完了', skipped: 'アップロードせずに閉じました', error: 'エラー' };
    box.innerHTML = F.queue.map((q) => `
      <div class="frq ${q.state}">
        <div class="frq-h"><b>${q.files.length || q.clipIds.length}本</b><span>${esc(stLabel[q.state] || '')}</span>
          ${['ready', 'error', 'skipped'].includes(q.state) && q.files.length ? `<button class="btn sm" data-f="push" data-q="${q.id}">FILM ROOMに渡す</button>` : ''}
          ${q.state === 'sent' ? '' : `<button class="x" data-f="drop" data-q="${q.id}" title="一覧から外す">×</button>`}</div>
        ${q.meta && q.meta.names.length ? `<div class="muted small">ラベル: ${esc(q.meta.names.join(' / '))}</div>` : ''}
        ${q.msg ? `<div class="small ${q.state === 'error' ? 'errt' : 'muted'}">${esc(q.msg)}</div>` : ''}
        ${q.files.map((f) => `<div class="frf"><span class="ph"></span><div><div class="nm">${esc(f.name.replace(/\.mp4$/, ''))}</div><small>${fmtSize(f.size)}</small></div></div>`).join('')}
      </div>`).join('');
  }

  /** ラベル構成・メモ・試合が同じクリップごとにまとめる（FILM ROOM の追加画面は1回につき共通の設定になるため） */
  function groupClips(ids) {
    const groups = new Map();
    for (const id of ids) {
      const c = get('clips', id); if (!c) continue;
      const g = game(c.gameId) || {};
      const names = [...new Set([(code(c.codeId) || {}).name, clipTeam(c), ...(c.labels || []).map((l) => (label(l) || {}).name)].filter(Boolean))];
      const meta = {
        names,
        tags: [c.period, g.opponent ? 'vs' + g.opponent : ''].filter(Boolean),
        note: c.note || '',
        series: [g.series, g.title, g.opponent].filter(Boolean),
      };
      const key = JSON.stringify(meta);
      if (!groups.has(key)) groups.set(key, { meta, ids: [] });
      groups.get(key).ids.push(id);
    }
    return [...groups.values()];
  }

  async function share(ids) {
    if (!isCoach()) return toast('FILM ROOM への投稿はコーチ（または管理者）のアカウントだけができます', 'err', 5000);
    if (!F.built) build();
    ids = ids.filter((id) => get('clips', id));
    if (!ids.length) return toast('送るクリップがありません');
    const priv = ids.filter((id) => isPrivate(get('clips', id))).length;
    if (priv && !(await confirmBox(`「自分だけ」のクリップが${priv}本あります`, `FILM ROOM には公開範囲がないので、送るとチームの全員が見られるようになります。${priv < ids.length ? `（全部で${ids.length}本を送ります）` : ''}`, '全員に見えてよいので送る', ''))) return;
    if (ids.length > 30 && !(await confirmBox(`${ids.length}本を送りますか？`, 'FILM ROOM の保存容量を多く使います。', '送る', ''))) return;
    let items;
    try { items = clipItems(ids); } catch (e) { return toast(e.message, 'err'); }
    const byId = Object.fromEntries(items.map((x) => [x.clipId, x]));
    const groups = groupClips(ids);
    const entries = groups.map((g) => ({ id: rid(), clipIds: g.ids, files: [], meta: g.meta, state: 'preparing', msg: '' }));
    F.queue.push(...entries);
    setTab('filmroom');
    renderQueue();
    for (const q of entries) {
      try {
        q.jobId = startJob('FILM ROOM 用に書き出し');
        q.files = await api.sharePrepare({ items: q.clipIds.map((id) => byId[id]), jobId: q.jobId });
        if (q.dropped) { api.shareRemove(q.files.map((x) => x.path)); continue; } // 書き出し中に一覧から外したもの
        q.state = 'ready';
      } catch (e) {
        q.state = 'error'; q.msg = e.cancelled ? '中止しました' : e.message.split('\n')[0];
      }
      renderQueue();
      if (!F.busy) pushNext();
    }
  }

  function pushNext() {
    if (F.busy) return;
    const q = F.queue.find((x) => x.state === 'ready');
    if (q) push(q);
  }

  async function waitReady() {
    for (let i = 0; i < 60; i++) {
      const api_ = fr();
      if (api_ && api_.ready()) return api_;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('FILM ROOM の読み込みが終わりませんでした。「再読み込み」を押してからもう一度お試しください。');
  }

  async function push(q) {
    if (F.busy) return;
    F.busy = true;
    try {
      q.msg = 'FILM ROOM に渡しています…'; renderQueue();
      const frApi = await waitReady();
      const items = [];
      for (const f of q.files) items.push({ name: f.name, type: 'video/mp4', bytes: await api.shareRead(f.path) });
      const r = await frApi.openUpload(items, q.meta);
      q.state = 'sent';
      q.msg = [r.matched.length ? `自動で選択: ${r.matched.join('、')}` : 'カテゴリー・対象は FILM ROOM の画面で選んでください',
        r.series ? `シリーズ: ${r.series}` : r.newSeries ? `シリーズ「${r.newSeries}」はまだないので、画面の「＋ 作成」で作れます` : ''].filter(Boolean).join(' ／ ');
      renderQueue();
      const n = await r.done; // アップロード画面が閉じるまで待つ
      q.state = n ? 'done' : 'skipped';
      q.msg = n ? `${n}本を FILM ROOM に追加しました` : '';
      if (n) { markShared(q.clipIds); api.shareRemove(q.files.map((x) => x.path)); }
    } catch (e) {
      q.state = 'error';
      q.msg = e.message;
    }
    F.busy = false;
    renderQueue();
    if (F.autoNext && q.state === 'done') setTimeout(pushNext, 500);
  }

  async function onClick(e) {
    const b = e.target.closest('[data-f]'); if (!b) return;
    const q = F.queue.find((x) => x.id === b.dataset.q);
    const f = b.dataset.f;
    if (f === 'reload') F.frame.src = frUrl();
    if (f === 'folder') api.openPath(S.paths.share);
    if (f === 'push' && q) push(q);
    if (f === 'drop' && q) {
      F.queue = F.queue.filter((x) => x !== q);
      q.dropped = true;
      if (q.state === 'preparing' && q.jobId) api.cancelJob(q.jobId); // 書き出しを止める（終わっていたら、できたファイルを消す）
      if (q.files.length) api.shareRemove(q.files.map((x) => x.path));
      renderQueue();
    }
  }

  // 権限が変わったら FILM ROOM を読み込み直す（投稿ボタン・管理タブの表示が変わるため）
  onChange((w) => {
    if (w !== 'role' || !F.built) return;
    F.frame.src = frUrl();
    const st = $('#frStatus'); if (st) st.textContent = isCoach() ? 'コーチとして接続中（クリップの追加・編集ができます）' : '閲覧モード（FILM ROOM への投稿はコーチだけができます）';
  });

  return {
    show() { if (!F.built) build(); renderQueue(); },
    hide() {},
    share,
  };
})();

/** どのタブからでも呼べる「FILM ROOMへ送る」 */
function shareClips(ids) { return S.views.filmroom.share(ids); }

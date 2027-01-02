'use strict';
/*
 * クリップ一覧の「AIでチーム判定・連番付け…」の画面（3段階モーダル）。
 * 1) 開始設定（キー未設定ならその場で保存可・判定する側・対象ラベルグループ・番号の振り方・モデル）
 * 2) 判定中（進捗表示と中止）
 * 3) 確認・手直し・まとめて反映（⇄ 相手側へ、チーム名補完、連番ライブプレビュー、⌘Z 一括取り消し）
 */
const KFRAiTeamUI = (() => {
  const GROUP_KEY = 'kfr.aiTeamGroup';
  const CONF_LABEL = { high: '高', medium: '中', low: '低' };

  // 判定はモーダルを閉じて裏で進める（その間ほかの操作ができる。進み具合は画面上部のジョブ表示に出る）
  let running = null; // 判定中: { jobId }
  let pending = null; // 判定が終わって確認待ちの結果: { clips, state, opts, show }

  const loadPrefGroup = () => { try { return localStorage.getItem(GROUP_KEY) || ''; } catch (_) { return ''; } };
  const savePrefGroup = (id) => { try { if (id) localStorage.setItem(GROUP_KEY, id); } catch (_) {} };

  function labelGroupOptions(selectedId) {
    const groups = sorted('labelGroups');
    const hasNew = selectedId === '__new__';
    const opts = groups.map((g) => `<option value="${esc(g.id)}"${g.id === selectedId ? ' selected' : ''}>${esc(g.name)}${g.exclusive ? '（1つ選択）' : ''}</option>`);
    opts.push(`<option value="__new__"${hasNew ? ' selected' : ''}>＋ 新しく「チーム」グループを作成</option>`);
    return opts.join('');
  }

  function makeDialog(title, width = 620) {
    const ov = document.createElement('div');
    ov.className = 'ov';
    ov.innerHTML = `<div class="dlg" style="width:${width}px;max-width:95vw" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="dlg-h">${esc(title)}</div>
      <div class="dlg-b"></div>
      <div class="dlg-f"></div>
    </div>`;
    const body = ov.querySelector('.dlg-b');
    const foot = ov.querySelector('.dlg-f');
    const head = ov.querySelector('.dlg-h');
    const onKey = (e) => {
      if (!ov.isConnected || ov !== $$('.ov').pop()) return;
      if (e.key === ' ' && !isTextField(e.target)) { e.preventDefault(); e.stopPropagation(); return; }
      if (e.key === 'Tab') {
        e.preventDefault(); e.stopPropagation();
        const fs = $$('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href]', ov)
          .filter((x) => x.type !== 'hidden' && x.offsetParent !== null);
        if (!fs.length) return;
        const i = fs.indexOf(document.activeElement);
        const n = e.shiftKey ? (i <= 0 ? fs.length - 1 : i - 1) : (i < 0 || i === fs.length - 1 ? 0 : i + 1);
        fs[n].focus();
      }
    };
    const onKeyUp = (e) => { if (e.key === ' ' && ov.isConnected && ov === $$('.ov').pop() && !isTextField(e.target)) { e.preventDefault(); e.stopPropagation(); } };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('keyup', onKeyUp, true);
    $('#layer').appendChild(ov);
    const close = () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('keyup', onKeyUp, true);
      ov.remove();
    };
    return { ov, head, body, foot, close };
  }

  /** 自動登録とクリップ一括更新を1つの ⌘Z 操作で実行する */
  function applyPlan({ plan, targetGroupId, items }) {
    const now = Date.now();
    let gid = targetGroupId === '__new__' ? '' : targetGroupId;
    let madeGroup = false;
    let madeTeams = 0;
    let madeLabels = 0;
    let updatedCount = 0;

    together(() => {
      if (!gid && plan.needGroup) {
        const sets = labelSets();
        const sid = (sets[0] && sets[0].id) || DEFAULT_LSET;
        const [g] = put('labelGroups', {
          name: 'チーム',
          setId: sid,
          color: TEAM_PALETTE[S.db.labelGroups.length % TEAM_PALETTE.length],
          exclusive: true,
          order: Math.max(0, ...S.db.labelGroups.map((x) => x.order || 0)) + 1,
        });
        gid = g.id;
        madeGroup = true;
      }

      const teamMap = new Map(S.db.teams.map((t) => [KFRAiTeam.normName(t.name), t]));
      for (const name of plan.newTeams) {
        const key = KFRAiTeam.normName(name);
        if (teamMap.has(key)) continue;
        const [t] = put('teams', {
          name,
          color: TEAM_PALETTE[S.db.teams.length % TEAM_PALETTE.length],
          order: Math.max(0, ...S.db.teams.map((x) => x.order || 0)) + 1,
        });
        teamMap.set(key, t);
        madeTeams += 1;
      }

      const labelMap = new Map(
        S.db.labels.filter((l) => l.groupId === gid).map((l) => [KFRAiTeam.normName(l.name), l])
      );
      let nextOrder = Math.max(0, ...S.db.labels.map((l) => l.order || 0)) + 1;
      for (const name of plan.newLabels) {
        const key = KFRAiTeam.normName(name);
        if (labelMap.has(key)) continue;
        const [l] = put('labels', { name, groupId: gid, key: '', order: nextOrder++ });
        labelMap.set(key, l);
        madeLabels += 1;
      }

      const grp = gid ? get('labelGroups', gid) : null;
      const exclusive = grp ? !!grp.exclusive : true;
      const allLabels = S.db.labels.slice();
      const clipUpdates = [];
      for (const u of plan.updates) {
        const c = get('clips', u.clipId);
        if (!c) continue;
        const t = teamMap.get(KFRAiTeam.normName(u.teamName));
        const l = labelMap.get(KFRAiTeam.normName(u.teamName));
        const labels = l
          ? KFRAiTeam.applyLabelsToClip(c.labels || [], l.id, gid, allLabels, exclusive)
          : (c.labels || []).slice();
        const patch = { id: c.id, title: u.title, labels, updatedAt: now };
        if (t) patch.teamId = t.id;
        clipUpdates.push(patch);
      }
      if (clipUpdates.length) {
        put('clips', clipUpdates);
        updatedCount = clipUpdates.length;
      }
    });

    if (gid) savePrefGroup(gid);
    const step = HISTORY.commit();
    return { madeGroup, madeTeams, madeLabels, updatedCount, skippedCount: items.length - updatedCount, step };
  }

  /** メイン入口: 選んだクリップ ID の配列に対して AI 判定ダイアログを開く */
  async function open(ids, opts = {}) {
    if (!isCoach()) return toast('AI チーム判定はコーチ・管理者だけが使えます', 'err');
    if (running) return toast('AI判定を実行中です。終わるまでお待ちください（進み具合は画面の上に出ています）', '', 6000);
    if (pending) {
      const r = await modal('AI判定の結果が確認待ちです', `<p class="muted">前回の判定結果（${pending.state.rows.length}本）が、まだ反映されていません。</p>`,
        [['cancel', '閉じる', 'sec'], ['new', '新しく判定する', 'sec'], ['review', '結果を確認する', '']]);
      if (r.act === 'review' && pending) return pending.show();
      if (r.act !== 'new') return;
      pending = null;
    }
    const clips = (ids || []).map((id) => get('clips', id)).filter((c) => c && !isReelClip(c));
    if (!clips.length) return toast('判定できる動画クリップがありません（Instagram のクリップは対象外です）', 'err');

    let cfg = { hasKey: false, keyMask: '', model: KFRAiTeam.DEFAULT_MODEL };
    try { cfg = await api.aiConfigGet(); } catch (_) {}

    const pickedGroup = KFRAiTeam.pickTeamLabelGroup(sorted('labelGroups'), loadPrefGroup());
    const state = {
      targetSide: 'offense',
      groupId: pickedGroup ? pickedGroup.id : '__new__',
      numberMode: 'continue',
      model: cfg.model || KFRAiTeam.DEFAULT_MODEL,
      hasKey: !!cfg.hasKey,
      keyMask: cfg.keyMask || '',
      rows: [],
      jobId: '',
      fatalError: '',
      cancelled: false,
      usage: null,
    };

    let dlg = null;
    let escHandler = null;
    const finish = () => {
      if (escHandler) document.removeEventListener('keydown', escHandler, true);
      escHandler = null;
      if (dlg) dlg.close();
      dlg = null;
    };
    /** 画面（モーダル）を開く。判定中は閉じているので、確認画面を出すときにも開き直す */
    function openDialog() {
      finish();
      const d = makeDialog(`AIでチーム判定・連番付け（${clips.length}本）`, 620);
      dlg = d;
      escHandler = (e) => {
        if (e.key !== 'Escape' || !d.ov.isConnected || d.ov !== $$('.ov').pop()) return;
        e.preventDefault(); e.stopPropagation();
        finish();
      };
      document.addEventListener('keydown', escHandler, true);
      d.ov.addEventListener('click', onDialogClick);
      // 外を押して閉じるのは設定の画面だけ（判定結果は、確認待ちの間は手違いで消さない）
      d.ov.addEventListener('mousedown', (e) => { if (e.target === d.ov && !pending) finish(); });
    }

    function renderStart() {
      dlg.head.textContent = `AIでチーム判定・連番付け（${clips.length}本）`;
      dlg.ov.querySelector('.dlg').style.width = '620px';
      const outNote = opts.outText ? `<p class="small sp-warn" style="margin:0 0 10px">${esc(opts.outText)}は対象外のため判定しません。</p>` : '';
      const keyBlock = state.hasKey
        ? `<div class="ai-keybar"><span class="bdg ok">API キー設定済み（${esc(state.keyMask)}）</span><button type="button" class="link" data-aiui="settings">設定を開く</button></div>`
        : `<div class="ai-keybox">
            <p class="small" style="margin:0 0 6px"><b>まだ Gemini の API キーが設定されていません。</b>ここで入力して保存すると、このまま判定に進めます（この端末だけに保存されます）。</p>
            <div class="ai-keyrow">
              <input type="password" class="inp" id="aiQuickKey" placeholder="AIza…" autocomplete="off" spellcheck="false">
              <button type="button" class="btn sm sec" data-aiui="savekey">キーを保存</button>
            </div>
            <div class="ai-keylinks">
              <button type="button" class="link" data-aiui="openkey">Google AI Studio で取得 ↗</button>
              <button type="button" class="link" data-aiui="settings">設定 → AI判定を開く</button>
            </div>
            <p class="small sp-warn" id="aiQuickMsg" style="margin:4px 0 0"></p>
          </div>`;

      dlg.body.innerHTML = `${outNote}${keyBlock}
        <div class="fld" style="margin-top:10px"><span>判定する側</span>
          <div class="seg" id="aiSideSeg">
            <button type="button" data-aiside="offense" class="${state.targetSide === 'offense' ? 'on' : ''}" aria-pressed="${state.targetSide === 'offense'}">オフェンス側（攻めているチーム）</button>
            <button type="button" data-aiside="defense" class="${state.targetSide === 'defense' ? 'on' : ''}" aria-pressed="${state.targetSide === 'defense'}">ディフェンス側（守っているチーム）</button>
          </div>
        </div>
        <div class="row2" style="margin-top:10px">
          <label class="fld"><span>付けるラベルのグループ</span>
            <select class="sel" id="aiGroupSel">${labelGroupOptions(state.groupId)}</select>
          </label>
          <label class="fld"><span>番号の振り方</span>
            <select class="sel" id="aiNumMode">
              <option value="continue"${state.numberMode === 'continue' ? ' selected' : ''}>チームごとに連番（既存の続きから）</option>
              <option value="perTeam"${state.numberMode === 'perTeam' ? ' selected' : ''}>チームごとに 1 から振り直す</option>
              <option value="global"${state.numberMode === 'global' ? ' selected' : ''}>選んだ順に通し番号</option>
            </select>
          </label>
        </div>
        <label class="fld" style="margin-top:10px"><span>使う AI モデル</span>
          <select class="sel" id="aiModelSel">${KFRAiTeam.MODELS.map((m) => `<option value="${esc(m.id)}"${state.model === m.id ? ' selected' : ''}>${esc(m.label)}</option>`).join('')}</select>
        </label>
        <p class="muted small" style="margin:10px 0 0">各クリップから静止画（最大5枚）を抜き出して Gemini に送り、<b>チーム欄</b>・<b>ラベル</b>・<b>「ラベルのチーム名＋番号」のタイトル</b>の候補を作ります。反映前に必ず確認・手直しでき、未登録チームは既存名の形式に合わせて自動登録されます。</p>`;

      dlg.foot.innerHTML = `<button type="button" class="btn sec" data-aiui="cancel">キャンセル</button>
        <button type="button" class="btn" id="aiStartBtn" data-aiui="start"${state.hasKey ? '' : ' disabled'}>判定を始める（${clips.length}本）</button>`;

      dlg.body.querySelectorAll('[data-aiside]').forEach((b) => b.addEventListener('click', () => {
        state.targetSide = b.dataset.aiside;
        dlg.body.querySelectorAll('[data-aiside]').forEach((x) => {
          const on = x.dataset.aiside === state.targetSide;
          x.classList.toggle('on', on); pressBtn(x, on);
        });
      }));
      $('#aiGroupSel', dlg.body).addEventListener('change', (e) => { state.groupId = e.target.value; });
      $('#aiNumMode', dlg.body).addEventListener('change', (e) => { state.numberMode = e.target.value; });
      $('#aiModelSel', dlg.body).addEventListener('change', (e) => { state.model = e.target.value; });
      const quick = $('#aiQuickKey', dlg.body);
      if (quick) setTimeout(() => quick.focus(), 30);
    }

    async function runAnalyze() {
      // 画面は閉じて裏で進める。進み具合は画面上部のジョブ表示（押すと一覧と中止）に出る
      finish();
      const jobId = startJob(`AIチーム判定（${clips.length}本）`, { hint: 'クリップは変更されていません' });
      state.jobId = jobId;
      running = { jobId };
      toast(`AI判定を始めました（${clips.length}本）。終わるまで、ほかの操作を続けられます`, '', 5000);

      let items;
      try {
        items = clipItems(clips.map((c) => c.id));
      } catch (e) {
        running = null;
        jobError(e, jobId);
        toast(e.message || 'クリップの情報を準備できませんでした', 'err', 7000);
        return reopenStart();
      }

      const existingTeams = S.db.teams.map((t) => t.name);
      const existingLabels = state.groupId && state.groupId !== '__new__'
        ? S.db.labels.filter((l) => l.groupId === state.groupId).map((l) => l.name)
        : [];

      let res;
      try {
        res = await api.aiAnalyzeClips({
          items,
          targetSide: state.targetSide,
          existingTeams,
          existingLabels,
          model: state.model,
          jobId,
        });
      } catch (e) {
        running = null;
        jobError(e, jobId);
        toast(e.message || 'AI 判定に失敗しました', 'err', 8000);
        return reopenStart();
      }
      running = null;

      state.cancelled = !!res.cancelled;
      state.fatalError = res.fatalError || '';
      state.usage = res.usage && res.usage.total ? res.usage : null;
      const byId = new Map((res.results || []).map((r) => [r.clipId, r]));
      state.rows = clips.map((c) => {
        const r = byId.get(c.id) || { team: '', opponent: '', confidence: 'low', reason: '', thumbDataUrl: '', error: state.cancelled ? '中止しました' : '結果を取得できませんでした' };
        return {
          clipId: c.id,
          origTitle: clipTitle(c),
          teamName: r.team || '',
          opponent: r.opponent || '',
          confidence: r.confidence || 'low',
          reason: r.reason || '',
          thumbDataUrl: r.thumbDataUrl || '',
          error: r.error || '',
          enabled: !!r.team && !r.error,
        };
      });

      if (state.fatalError && !state.rows.some((r) => r.teamName)) {
        toast(state.fatalError, 'err', 8000);
        return reopenStart();
      }

      // 確認待ちにして知らせる（確認画面を勝手に開かない。「結果を確認」かメニューの選び直しで開く）
      const show = () => {
        if (pending !== mine) return; // 反映・破棄したあと、または新しい判定が確認待ちになったあとの古い「結果を確認」は何もしない
        state.rows = state.rows.filter((r) => get('clips', r.clipId)); // 判定している間に消えたクリップは外す
        if (!state.rows.length) { pending = null; return toast('判定したクリップは、もうありません', 'err'); }
        openDialog();
        renderReview();
      };
      const mine = { clips, state, opts, show };
      pending = mine;
      const tok = KFRAiTeam.formatUsage(state.usage);
      toast(`AI判定が${state.cancelled ? '中止されました（途中まで）' : '終わりました'}（${state.rows.length}本${tok ? ` ・ ${tok}` : ''}）`, 'ok', 180000, ['結果を確認', show]);
    }

    /** 判定を始められなかったとき、設定の画面に戻す */
    function reopenStart() { openDialog(); renderStart(); }

    function currentPlan() {
      const gid = state.groupId === '__new__' ? '' : state.groupId;
      const grp = gid ? get('labelGroups', gid) : null;
      return KFRAiTeam.planApply({
        items: state.rows,
        existingClips: S.db.clips,
        existingTeams: S.db.teams,
        existingLabels: S.db.labels,
        targetGroupId: gid,
        targetGroupExclusive: grp ? !!grp.exclusive : true,
        numberMode: state.numberMode,
      });
    }

    function updateReviewSummary() {
      const plan = currentPlan();
      const byClip = new Map(plan.updates.map((u) => [u.clipId, u]));
      dlg.body.querySelectorAll('.ai-row').forEach((tr) => {
        const cid = tr.dataset.cid;
        const u = byClip.get(cid);
        const nt = tr.querySelector('.ai-newtitle');
        const bdg = tr.querySelector('.ai-newbdg');
        if (nt) nt.textContent = u ? u.title : '（スキップ）';
        if (bdg) {
          const msgs = [];
          if (u && u.isNewTeam) msgs.push('チーム新規');
          if (u && u.isNewLabel) msgs.push('ラベル新規');
          bdg.textContent = msgs.join('・');
          bdg.hidden = !msgs.length;
        }
      });
      const sum = $('#aiRevSum', dlg.body);
      if (sum) {
        const parts = [`反映対象 <b>${plan.updates.length}本</b>`];
        if (plan.needGroup) parts.push('「チーム」グループを新規作成');
        if (plan.newTeams.length) parts.push(`新規チーム ${plan.newTeams.length}件（${esc(plan.newTeams.join('・'))}）`);
        if (plan.newLabels.length) parts.push(`新規ラベル ${plan.newLabels.length}件`);
        if (plan.skipped.length) parts.push(`スキップ ${plan.skipped.length}本`);
        sum.innerHTML = parts.join(' ・ ');
      }
      const applyBtn = $('#aiApplyBtn', dlg.foot);
      if (applyBtn) {
        applyBtn.textContent = `${plan.updates.length}本にまとめて反映`;
        applyBtn.disabled = plan.updates.length === 0;
      }
    }

    function renderReview() {
      dlg.head.textContent = `判定結果の確認・修正（${state.rows.length}本）`;
      dlg.ov.querySelector('.dlg').style.width = '900px';
      const suggestions = [...new Set([
        ...S.db.teams.map((t) => t.name),
        ...S.db.labels.filter((l) => l.groupId === state.groupId).map((l) => l.name),
      ])].filter(Boolean);

      const warn = state.fatalError
        ? `<p class="small sp-warn" style="margin:0 0 8px">${esc(state.fatalError)}（途中までの結果を表示しています）</p>`
        : state.cancelled ? `<p class="small muted" style="margin:0 0 8px">途中で中止しました。判定が済んだ分だけ先に反映できます。</p>` : '';

      dlg.body.innerHTML = `${warn}
        <div class="ai-rev-top">
          <label class="fld"><span>付けるラベルのグループ</span>
            <select class="sel sm" id="aiRevGroup">${labelGroupOptions(state.groupId)}</select>
          </label>
          <label class="fld"><span>番号の振り方</span>
            <select class="sel sm" id="aiRevNum">
              <option value="continue"${state.numberMode === 'continue' ? ' selected' : ''}>チームごとに連番（既存の続きから）</option>
              <option value="perTeam"${state.numberMode === 'perTeam' ? ' selected' : ''}>チームごとに 1 から振り直す</option>
              <option value="global"${state.numberMode === 'global' ? ' selected' : ''}>選んだ順に通し番号</option>
            </select>
          </label>
        </div>
        <p class="small ai-rev-sum" id="aiRevSum"></p>
        ${state.usage ? `<p class="muted small ai-usage" style="margin:0 0 6px">今回使ったトークン: ${esc(KFRAiTeam.formatUsage(state.usage))}（${esc(state.usage.calls)}回の送信・${esc(state.model)}）</p>` : ''}
        <datalist id="aiTeamList">${suggestions.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
        <div class="ai-table-wrap">
          <table class="tbl ai-table">
            <thead><tr>
              <th class="ai-c-ck"><input type="checkbox" id="aiAllCk" aria-label="すべて選択"${state.rows.every((r) => r.enabled) ? ' checked' : ''}></th>
              <th class="ai-c-clip">クリップ</th>
              <th class="ai-c-team">判定チーム（チーム欄・ラベル）</th>
              <th class="ai-c-conf">確信度・根拠</th>
              <th class="ai-c-new">反映後のタイトル</th>
            </tr></thead>
            <tbody>
              ${state.rows.map((r, i) => `
                <tr class="ai-row${r.error || r.confidence === 'low' ? ' low' : ''}" data-idx="${i}" data-cid="${esc(r.clipId)}">
                  <td class="ai-c-ck"><input type="checkbox" data-aick="${i}" aria-label="${esc(r.origTitle)}を反映する"${r.enabled ? ' checked' : ''}></td>
                  <td class="ai-c-clip">
                    <div class="ai-clip">
                      ${r.thumbDataUrl ? `<img class="ai-thumb" src="${r.thumbDataUrl}" alt="">` : '<div class="ai-thumb ai-thumb-empty"></div>'}
                      <span class="ai-orig" title="${esc(r.origTitle)}">${esc(r.origTitle)}</span>
                    </div>
                  </td>
                  <td class="ai-c-team">
                    <div class="ai-team-edit">
                      <input type="text" class="inp" list="aiTeamList" data-ainame="${i}" value="${esc(r.teamName)}" placeholder="チーム名を入力">
                      ${r.opponent ? `<button type="button" class="btn xs sec" data-aiswap="${i}" title="相手チーム「${esc(r.opponent)}」と入れ替える">⇄ ${esc(r.opponent)}</button>` : ''}
                    </div>
                    <span class="bdg sub ai-newbdg" hidden></span>
                  </td>
                  <td class="ai-c-conf">
                    ${r.error ? `<span class="small sp-warn">${esc(r.error)}</span>`
                      : `<span class="bdg ${r.confidence === 'high' ? 'ok' : r.confidence === 'medium' ? 'sub' : 'warn'}">${CONF_LABEL[r.confidence] || '低'}</span><small class="ai-reason">${esc(r.reason || '')}</small>`}
                  </td>
                  <td class="ai-c-new"><b class="ai-newtitle"></b></td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>`;

      dlg.foot.innerHTML = `<button type="button" class="btn sec" data-aiui="back" title="この判定結果は使わず、設定からやり直します">設定に戻る</button>
        <button type="button" class="btn sec" data-aiui="cancel" title="結果は残しておき、あとでクリップ一覧のメニューから開けます">あとで確認</button>
        <button type="button" class="btn" id="aiApplyBtn" data-aiui="apply">まとめて反映</button>`;

      $('#aiRevGroup', dlg.body).addEventListener('change', (e) => { state.groupId = e.target.value; updateReviewSummary(); });
      $('#aiRevNum', dlg.body).addEventListener('change', (e) => { state.numberMode = e.target.value; updateReviewSummary(); });
      $('#aiAllCk', dlg.body).addEventListener('change', (e) => {
        const on = e.target.checked;
        state.rows.forEach((r, i) => {
          r.enabled = on && !!r.teamName.trim();
          const cb = dlg.body.querySelector(`[data-aick="${i}"]`);
          if (cb) cb.checked = r.enabled;
        });
        updateReviewSummary();
      });
      dlg.body.querySelectorAll('[data-aick]').forEach((cb) => cb.addEventListener('change', () => {
        state.rows[+cb.dataset.aick].enabled = cb.checked;
        updateReviewSummary();
      }));
      dlg.body.querySelectorAll('[data-ainame]').forEach((inp) => inp.addEventListener('input', () => {
        const i = +inp.dataset.ainame;
        state.rows[i].teamName = inp.value;
        if (inp.value.trim() && !state.rows[i].enabled && !state.rows[i].error) {
          state.rows[i].enabled = true;
          const cb = dlg.body.querySelector(`[data-aick="${i}"]`);
          if (cb) cb.checked = true;
        }
        updateReviewSummary();
      }));
      dlg.body.querySelectorAll('[data-aiswap]').forEach((btn) => btn.addEventListener('click', () => {
        const i = +btn.dataset.aiswap;
        const r = state.rows[i];
        if (!r || !r.opponent) return;
        const prevTeam = r.teamName;
        r.teamName = r.opponent;
        r.opponent = prevTeam;
        r.enabled = !!r.teamName.trim();
        const inp = dlg.body.querySelector(`[data-ainame="${i}"]`);
        const cb = dlg.body.querySelector(`[data-aick="${i}"]`);
        if (inp) inp.value = r.teamName;
        if (cb) cb.checked = r.enabled;
        btn.textContent = r.opponent ? `⇄ ${r.opponent}` : '';
        btn.hidden = !r.opponent;
        btn.title = r.opponent ? `相手チーム「${r.opponent}」と入れ替える` : '';
        updateReviewSummary();
      }));
      updateReviewSummary();
    }

    async function onDialogClick(e) {
      const b = e.target.closest('[data-aiui]');
      if (!b) return;
      const act = b.dataset.aiui;
      if (act === 'cancel') {
        if (pending) toast('判定結果は残してあります。クリップ一覧の「AIでチーム判定…」からいつでも開けます', '', 6000);
        return finish();
      }
      if (act === 'openkey') return api.openExternal('https://aistudio.google.com/apikey');
      if (act === 'settings') { finish(); if (S.views.settings) S.views.settings.open('ai'); return; }
      if (act === 'savekey') {
        const inp = $('#aiQuickKey', dlg.body);
        const msg = $('#aiQuickMsg', dlg.body);
        const k = inp ? inp.value.trim() : '';
        if (!k) { if (msg) msg.textContent = 'API キーを入力してください'; return; }
        b.disabled = true;
        try {
          const next = await api.aiConfigSet({ apiKey: k, model: state.model });
          state.hasKey = !!next.hasKey; state.keyMask = next.keyMask || '';
          toast('Gemini の API キーを保存しました', 'ok');
          renderStart();
        } catch (err) {
          if (msg) msg.textContent = err.message || '保存できませんでした';
          b.disabled = false;
        }
        return;
      }
      if (act === 'start') {
        if (!state.hasKey) return toast('先に Gemini の API キーを保存してください', 'err');
        return runAnalyze();
      }
      if (act === 'back') { pending = null; return renderStart(); } // 設定に戻ると前の結果は使わない
      if (act === 'apply') {
        const plan = currentPlan();
        if (!plan.updates.length) return;
        const r = applyPlan({ plan, targetGroupId: state.groupId, items: state.rows });
        pending = null;
        finish();
        const extra = [];
        if (r.madeGroup) extra.push('「チーム」グループ新規作成');
        if (r.madeTeams) extra.push(`新規チーム ${r.madeTeams}件`);
        if (r.madeLabels) extra.push(`新規ラベル ${r.madeLabels}件`);
        const msg = `${r.updatedCount}本にチーム・ラベル・番号を反映しました${extra.length ? `（${extra.join('・')}）` : ''}`;
        undoToast(msg, r.step);
        if (opts.onApplied) {
          opts.onApplied({
            text: `AIチーム判定 ${r.updatedCount}本${state.usage ? ` ・ ${KFRAiTeam.formatUsage(state.usage)}` : ''}${opts.outText ? ` ・ ${opts.outText}` : ''}`,
            out: opts.outIds || [],
            step: r.step,
          });
        }
      }
    }

    openDialog();
    renderStart();
  }

  return { open };
})();

/* kfr-build:2.41.0-web-20270103-004446 */

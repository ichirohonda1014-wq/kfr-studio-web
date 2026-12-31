'use strict';
/*
 * メンバーの権限・外す・管理者の引き継ぎ（決まりはデータ仕様書 5.2・5.12）。
 * このアプリは「書いた人の今の権限」で記録が有効かどうかを決めるので、権限を下げる前に、
 * 無効になる記録を自分（管理者）の記録へ写す（KFRMerge.carry）。
 */
const RANK = { player: 0, coach: 1, admin: 2 };
const memberOf = (email) => get('members', email) || {};
/** 外した人か（一覧・届いた人数に入れない。作った記録と名前は残る） */
const isOut = (email) => email !== S.owner && !!((S.db && S.db.members || []).find((m) => m.id === email) || {}).out;
const roleNow = (email) => (email === S.owner ? 'admin' : memberOf(email).role || 'player');
/** 全員の記録がそろっているか確かめ、いまの変更を受け取る。だめなら理由を出して false */
async function freshForMembers(what, email) {
  if (offlineStop(what)) return false;
  const h = S.health || {};
  const bad = [...Object.values(h.broken || {}), ...Object.values(h.newer || {})].find((x) => !x.hasCopy || lc(x.email) === email);
  if (bad) { toast('読めない記録ファイルがあるので、今は変えられません。画面の上の知らせを確かめてください', 'err', 7000); return false; }
  try { await api.teamRefresh(); await new Promise((r) => setTimeout(r, 400)); } catch (_) {}
  return !offlineStop(what);
}
const memberPatch = (email, f) => ({ k: `members/${email}`, f, t: Math.max(Date.now(), newestTs(`members/${email}`, Object.keys(f)) + 1) });
const carryFor = (extra, after) => KFRMerge.carry(TEAM.team, TEAM.files, { mine: TEAM.mine, email: S.me, extra, ...(after ? { after } : {}) });
function writeMembers(patches) { sendPatches(patches); applyMerge(false); changed('members'); }

/** 権限・「外した」印を変える。下げるときは、消えて見える記録を先に写す。変えられたら true */
async function changeMember(email, data) {
  if (permissionDenied('members')) return false;
  if (!(await freshForMembers('メンバーの権限を変えることは', email))) return false;
  const patch = memberPatch(email, { ...(wasDeleted('members', email) ? { _del: false } : {}), updatedBy: S.me, ...data });
  const r = carryFor([patch]);
  const down = data.role && RANK[data.role] < RANK[roleNow(email)];
  if (down && r.lost.length) {
    toast(email === S.me ? '自分の権限を下げると、自分が作ったコード・ラベルなどがチームから消えて見えます。ほかの管理者に変えてもらってください' : 'この人の記録を写せないので、変えませんでした。一番の管理者に頼んでください', 'err', 8000);
    return false;
  }
  if (data.role && (r.roles[email] || 'player') !== data.role) { toast(`この変更は、一番の管理者（${userName(S.owner)}さん）だけができます`, 'err', 7000); return false; }
  writeMembers(down ? [patch, ...r.patches] : [patch]);
  return true;
}

// ------------------------------------------------------------------ 外す・戻す
/** 外した人の一覧（管理者だけ）。外した後もアプリを開いていれば、共有が残っているかもしれないと知らせる */
function outHTML(list) {
  if (!list.length) return '';
  const seen = (e) => Math.max(0, ...Object.values(TEAM.files).filter((d) => d && lc(d.email) === e).map((d) => d.updatedAt || 0)) > newestTs(`members/${e}`, ['out']) + 60000;
  return `<details class="more"><summary>外した人（${list.length}人）</summary><div class="mlist">${list.map((p) => `<div class="mrow" data-member="${esc(p.email)}">
    <div class="mem"><b>${esc(p.name || p.email.split('@')[0])}</b><small>${esc(emailText(p.email))}${seen(p.email) ? ' ・ <b class="err">外した後もアプリを開いています。Google ドライブの共有を確かめてください</b>' : ''}</small></div>
    <button class="btn sm sec" data-mact="back">戻す</button></div>`).join('')}</div></details>`;
}
async function openSharing() {
  const u = await api.teamWebUrl().catch(() => '');
  if (u) api.openExternal(u); else toast('Google ドライブの中のフォルダではないか、まだ同期されていません', 'err');
}
async function takeOut(email) {
  const n = userName(email) || email;
  if (!(await confirmBox(`${n} さんをメンバーから外しますか？`, 'メンバーの一覧と「届いた人数」から除き、権限は選手になります。作った試合・クリップ・コードなどは残ります。⌘Z では戻せませんが、「外した人」からあとで戻せます。', '外す'))) return;
  if (!(await changeMember(email, { role: 'player', out: true, handover: '', handoverOk: '' }))) return;
  const r = await modal(`${n} さんを外しました`, `<p>このアプリでできるのはここまでです。<b>Google ドライブの共有が残っている間は、${esc(n)} さんはチームの映像と記録を見たり変えたりできます。</b></p>
    <p class="muted small">Google ドライブで、チームのフォルダの共有と、共有ドライブのメンバーの両方から外してください。</p>`, [['close', 'あとで', 'sec'], ['ok', 'Google ドライブを開く', '']]);
  if (r.act === 'ok') openSharing();
}

// ------------------------------------------------------------------ 管理者の引き継ぎ
/*
 * 1. 今の一番の管理者が相手を選ぶ（members/<相手> の role = admin・handover = 自分）
 * 2. 相手が引き受けると、相手のアプリが全員の権限などを自分の記録へ写す（handoverOk）
 * 3. 写しが届いたことを確かめてから、今の一番の管理者が チーム.json を書き換える
 * どこで止めても、今の一番の管理者はそのまま。画面に出るものは前後で変わらない（変わるなら 3 に進ませない）
 */
const handoverTo = () => S.db.members.find((m) => m.handover && lc(m.handover) === S.owner && m.id !== S.owner && !m.out);
const nextFor = (m) => KFRMerge.nextTeam(TEAM.team, { email: m.id, name: S.users[m.id] || m.name || '' }, Date.now());
/** 相手が引き受け、権限などの写しが届いていて、書き換えても何も変わらないか */
function handoverReady(m) {
  if (lc(m.handoverOk) !== S.owner) return false;
  const now = KFRMerge.computeRoles(TEAM.team, TEAM.files).roles, r = carryFor([], nextFor(m));
  const key = (o) => JSON.stringify(Object.entries(o).filter(([, v]) => v !== 'player').sort());
  return r.owner === m.id && !r.patches.length && !r.lost.length && key(now) === key(r.roles);
}
const canTake = () => { const m = handoverTo(); return m && m.id === S.me ? m : null; };
/** 引き受ける側の、画面の上の帯 */
function handoverItems() {
  const m = S.db && S.db.members && canTake();
  if (!m || lc(m.handoverOk) === S.owner) return [];
  return [{ kind: 'info', html: `<b>${esc(userName(S.owner))}さんから、チームの「一番の管理者」を引き継いでほしいと頼まれています。</b>`, btns: '<button class="btn sm" data-handover="take">内容を見る</button>' }];
}
function handoverStepsHTML(step) {
  const items = [['1. 依頼済み', step > 1 ? 'done' : 'cur'], ['2. 相手の引き受け', step > 2 ? 'done' : step === 2 ? 'cur' : ''], ['3. 仕上げ', step > 3 ? 'done' : step === 3 ? 'cur' : '']];
  return `<div class="ho-steps" role="list" aria-label="引き継ぎの進み具合">${items.map(([label, cls]) => `<span class="ho-step${cls ? ' ' + cls : ''}" role="listitem">${cls === 'done' ? '✓ ' : ''}${label}</span>`).join('')}</div>`;
}
function handoverHTML() {
  const m = handoverTo();
  if (m && m.id === S.me) {
    const accepted = lc(m.handoverOk) === S.owner;
    return `<div class="note-ro">${handoverStepsHTML(accepted ? 3 : 2)}${accepted ? `引き受けました。${esc(userName(S.owner))}さんが仕上げると、あなたが一番の管理者になります（まだ変わっていません）。` : `${esc(userName(S.owner))}さんから、一番の管理者の引き継ぎを頼まれています。 <button class="btn sm" data-mact="take">内容を見る</button>`}</div>`;
  }
  if (S.me !== S.owner) return '';
  if (!m) return '<div class="addrow"><button class="btn sm sec" data-mact="hand">一番の管理者を引き継ぐ…</button></div>';
  const n = esc(userName(m.id)), ready = handoverReady(m);
  const step = ready ? 3 : 2;
  return `<div class="note-ro"><b>${n}さんへの引き継ぎの途中です（まだ変わっていません）。</b>${handoverStepsHTML(step)}${ready ? `${n}さんの準備ができました。仕上げると一番の管理者が交代します。` : lc(m.handoverOk) === S.owner ? `${n}さんが引き受けました。権限の写しが届くのを待っています（数分かかることがあります）。` : `${n}さんがアプリを開いて、引き受けるのを待っています。`}
    <div class="addrow">${ready ? '<button class="btn sm" data-mact="finish">引き継ぎを仕上げる</button>' : ''}<button class="btn sm sec" data-mact="cancel">引き継ぎをやめる</button></div></div>`;
}
async function askHandover() {
  const list = Object.keys(S.users).filter((e) => e !== S.me && !isOut(e));
  if (!list.length) return toast('引き継げる人がいません。相手に一度アプリを開いてもらってください');
  const r = await modal('一番の管理者を引き継ぐ', `<p>一番の管理者は、いつも管理者で、ほかの管理者を決められる人です（最初はチームのフォルダを作った人）。</p>
    <label class="fld"><span>引き継ぐ相手</span><select name="to">${list.map((e) => `<option value="${esc(e)}">${esc(userName(e))}（${esc(e)}）</option>`).join('')}</select></label>
    <p class="muted small">相手がアプリで引き受けた後、ここで仕上げます。それまでは何も変わりません。引き継いだ後も、あなたは管理者のままです。<br>
    <b>先に、全員のアプリを最新の版にしてください。</b>Google ドライブの共有ドライブの管理者や Google Cloud などは、アプリでは引き継げません。</p>`, [['cancel', 'キャンセル', 'sec'], ['ok', 'この人に頼む', '']]);
  if (r.act !== 'ok' || !r.vals.to) return;
  if (await changeMember(r.vals.to, { role: 'admin', handover: S.me, handoverOk: '' })) toast(`${userName(r.vals.to)}さんに頼みました。相手がアプリを開くと知らせが出ます`, '', 6000);
}
async function takeHandover() {
  const m = canTake(); if (!m) return;
  const from = S.owner;
  if (!(await confirmBox('一番の管理者を引き受けますか？', `${userName(from)}さんが仕上げると、あなたがチームの一番の管理者になります。メンバーの権限の決まりを、あなたの記録に写します。画面に出る試合やクリップは変わりません。`, '引き受ける', ''))) return;
  if (!(await freshForMembers('引き受けることは', from))) return;
  const now = canTake(); if (!now || S.owner !== from) return toast('この引き継ぎは取り消されています', 'err');
  const extra = [memberPatch(from, { role: 'admin', out: false, ...(wasDeleted('members', from) ? { _del: false } : {}) }), memberPatch(S.me, { handoverOk: from })];
  const r = carryFor(extra, nextFor(now));
  if (r.lost.length || r.owner !== S.me) return toast('チームの記録を写せませんでした。少し待ってから、もう一度試してください', 'err', 7000);
  writeMembers([...extra, ...r.patches]);
  renderHealth();
  toast(`引き受けました。${userName(from)}さんが仕上げるのを待っています`, '', 6000);
}
/** 引き受けてから仕上がるまでの間に、前の管理者が権限などを変えたら、その分も写す */
function topUpHandover() {
  const m = canTake();
  if (!m || lc(m.handoverOk) !== S.owner || (S.health && S.health.cutOff)) return;
  const r = carryFor([], nextFor(m));
  if (r.patches.length && !r.lost.length) sendPatches(r.patches);
}
async function finishHandover() {
  if (!(await freshForMembers('引き継ぐことは', ''))) return;
  const m = handoverTo();
  if (!m || S.me !== S.owner || !handoverReady(m)) return toast('まだ準備ができていません。相手のアプリを開いてもらい、少し待ってから試してください', 'err', 7000);
  const n = userName(m.id);
  if (!(await confirmBox(`${n}さんを一番の管理者にしますか？`, `あなたは管理者のまま残りますが、一番の管理者には自分では戻れません（${n}さんに引き継いでもらう必要があります）。`, '引き継ぐ'))) return;
  try {
    if (!(await api.teamFlush())) throw new Error('自分の記録をまだ保存できていません');
    if (!handoverReady(handoverTo() || {})) throw new Error('確認の間に記録が変わりました');
    TEAM.team = await api.teamSetOwner({ email: m.id, name: S.users[m.id] || '' });
  } catch (e) { return toast(`引き継げませんでした。今までどおり、あなたが一番の管理者です（${e.message}）`, 'err', 9000); }
  applyMerge(false);
  writeMembers([memberPatch(m.id, { handover: '', handoverOk: '' })]);
}
/** 一番の管理者が変わった（core.js の applyMerge から） */
function ownerChanged(was) {
  if (!was) return;
  toast(S.owner === S.me ? 'あなたがチームの一番の管理者になりました' : `一番の管理者が${userName(S.owner)}さんになりました`, '', 8000);
  renderHealth();
}
async function memberAction(act, email) {
  if (act === 'out') return takeOut(email);
  if (act === 'back') { if (await changeMember(email, { out: false })) toast(`${userName(email)}さんを戻しました。権限は選手です。Google ドライブの共有も確かめてください`, '', 6000); return; }
  if (act === 'hand') return askHandover();
  if (act === 'take') return takeHandover();
  if (act === 'finish') return finishHandover();
  const m = handoverTo();
  if (act === 'cancel' && m && await confirmBox('引き継ぎをやめますか？', `${userName(m.id)}さんは管理者のまま残ります。必要なら、あとで権限を変えてください。`, 'やめる')) {
    if (await changeMember(m.id, { handover: '', handoverOk: '' })) toast('引き継ぎをやめました');
  }
}
function initMembers() {
  document.addEventListener('click', (e) => { if (e.target.closest('[data-handover]')) takeHandover(); });
  onChange((w) => { if (w === 'sync') topUpHandover(); if (w === 'sync' || w === 'members') renderHealth(); });
  topUpHandover(); renderHealth();
}

// ------------------------------------------------------------------ 変更の記録（写した分を二重に出さない）
/** 同じ項目・同じ時刻の変更が2人の記録にあるとき、写しの方（権限のある人の側）を除く */
function dropCopies(list) {
  const first = {};
  for (const x of list) { const id = `${x.k}|${x.t}`, o = first[id]; if (!o || (x.bad && !o.bad) || (x.bad === o.bad && o.who === S.owner)) first[id] = x; }
  const live = new Set(list.filter((x) => !x.bad).map((x) => `${x.k}|${x.t}`)); // 写しが効いているので「無効」とは出さない
  return Object.values(first).map((x) => (x.bad && live.has(`${x.k}|${x.t}`) ? { ...x, bad: false } : x));
}
/** 無効にした変更のうち、管理者の記録へ写してあって、画面には出ているもの */
function wasCarried(x) {
  if (!x.key) return false;
  return Object.values(TEAM.files).some((d) => d && lc(d.email) !== x.email && Object.values((d.rec || {})[x.key] || {}).some((e) => Array.isArray(e) && e[1] === x.t));
}

/* kfr-build:2.36.0-web-20261231-215659 */

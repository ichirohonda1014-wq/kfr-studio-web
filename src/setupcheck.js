'use strict';
/*
 * はじめの設定の手順と未完了チェック（3-8。画面に関係しない決まり。設定画面・最初の画面・テストで共有）
 * 現在の状態から判定できるものは自動で ✓ にし、アプリの外の作業（Google ドライブの共有など）は案内文で示す。
 * 判定できないもの・やらなくてもよいものは 'ask'（確認）にし、未完了（todo）には数えない。
 * 鍵そのものは受け取らない（入っているかどうかだけ）。記録の形は変えない。
 */
(function (root) {
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  /**
   * input: { role, folderOpen, cloud, nameSet, memberCount, staffCount, shareKey, sitePublished, rosterCount, codeCount, labelCount }
   * → [{ id, title, state: 'done'|'todo'|'ask', detail, act }]（act は画面のボタンの行き先。なければ ''）
   */
  function steps(x = {}) {
    const admin = x.role === 'admin', coach = admin || x.role === 'coach';
    const out = [
      { id: 'folder', title: 'チームのフォルダを開く', state: x.folderOpen ? 'done' : 'todo', act: '',
        detail: x.folderOpen
          ? (x.cloud ? 'Google でサインインして開いています。' : 'このMacの Google ドライブ（パソコン版）の中のフォルダを開いています。')
          : '管理者に、チームの共有ドライブのメンバー（編集者）にしてもらってから、メールアドレスを入れて「始める」を押してください。' },
      { id: 'name', title: '自分の名前を入れる', state: x.nameSet ? 'done' : 'todo', act: 'profile',
        detail: x.nameSet ? 'チームの画面にこの名前が出ます。' : '右上の名前 →「プロフィールを編集」で、チームに表示される名前を入れてください。' },
    ];
    if (!coach) {
      out.push({ id: 'role', title: '権限は「選手」です', state: 'ask', act: '',
        detail: '試合映像とプレイリストが見られます。コード・ラベルの設定や「選手に送る」が必要な人は、管理者に権限を「コーチ」にしてもらってください。' });
      return out;
    }
    if (admin) {
      out.push({ id: 'members', title: 'メンバーにフォルダを共有する', state: x.memberCount > 1 ? 'done' : 'todo', act: 'share',
        detail: x.memberCount > 1
          ? `いま ${x.memberCount}人が開いています。新しい人は、Google ドライブで共有（編集者）してからアプリを開いてもらってください。`
          : 'Google ドライブで、チームのフォルダ（共有ドライブなら「メンバーを管理」）をメンバーに共有してください。試合の追加・クリップ作りには「編集者」が必要です。共有したら、相手にアプリを開いてもらってください。' });
      out.push({ id: 'roles', title: 'コーチにする人を決める', state: x.staffCount > 1 ? 'done' : 'ask', act: 'members',
        detail: x.staffCount > 1 ? '管理者・コーチが決まっています。'
          : '決めていない人は「選手」です。コード・ラベルを編集する人、「選手に送る」を使う人は、設定 → 管理者用 → メンバーで「コーチ」にしてください。全員が選手でよければ、そのままで大丈夫です。' });
    }
    out.push({ id: 'key', title: '選手に送るための鍵を入れる', state: x.shareKey ? 'done' : admin ? 'todo' : 'ask', act: admin ? 'key' : '',
      detail: x.shareKey ? '選手サイト・選手ページのリンクを作れます。'
        : admin ? '「選手に送る」の「⚙ 選手への共有の設定」で、Google の鍵を入れてください。入れるまでは選手へのリンクを作れません（中身の用意は先にできます）。'
          : 'まだ入っていないので、選手へのリンクを作れません。管理者に「⚙ 選手への共有の設定」で鍵を入れてもらってください。' });
    out.push({ id: 'site', title: '選手サイトに見せるものを決める', state: x.sitePublished ? 'done' : 'ask', act: 'site',
      detail: x.sitePublished ? '選手サイトは公開中です。変えたら「選手に反映する」を押してください。'
        : '選手に見せたいプレーブック・プレイリスト・試合映像が決まったら、「選手に送る」の選手サイトで選んで「選手に反映する」を押してください。まだ決まっていなければ、後で大丈夫です。' });
    if (x.sitePublished && !x.rosterCount) {
      out.push({ id: 'roster', title: '選手の名前の一覧を入れる', state: 'ask', act: 'site',
        detail: '名前の一覧があると、だれが見たかが分かります（視聴の記録の設定も必要です）。要らなければ、そのままで大丈夫です。' });
    }
    out.push({ id: 'codes', title: 'コードとラベルを用意する', state: x.codeCount && x.labelCount ? 'done' : 'todo', act: 'codes',
      detail: x.codeCount && x.labelCount ? `コード ${x.codeCount}個・ラベル ${x.labelCount}個があります。設定 → コード設定で変えられます。`
        : '分析でクリップを作るボタン（コード）と分類（ラベル）がまだありません。設定 → コード設定で入れてください。' });
    return out;
  }
  /** 未完了の数（ask は数えない） */
  function summary(list) {
    const s = { done: 0, todo: 0, ask: 0, total: (list || []).length };
    for (const x of list || []) if (s[x.state] != null) s[x.state]++;
    s.complete = s.todo === 0;
    return s;
  }
  const MARK = { done: '✓', todo: '○', ask: '・' };
  const ACT_LABEL = { profile: '名前を入れる', share: 'Google ドライブで共有設定を開く', members: 'メンバーを開く', key: '選手に送るを開く', site: '選手に送るを開く', codes: 'コード設定を開く' };
  /** 手順の一覧の HTML（設定画面・最初の画面で共通） */
  function html(list) {
    const arr = list || [];
    const s = summary(arr);
    const doneNote = s.complete && s.total ? '<p class="small ok-note">必要な準備はそろっています。いつでも使い始められます。</p>' : '';
    return `${doneNote}<ol class="setup-list">${arr.map((x, i) => `<li class="setup-it ${x.state}">
      <span class="setup-mark" aria-hidden="true">${MARK[x.state] || '・'}</span>
      <span class="setup-body"><b>${i + 1}. ${esc(x.title)}</b>${x.state === 'done' ? ' <span class="bdg ok">完了</span>' : x.state === 'todo' ? ' <span class="bdg warn">まだです</span>' : x.state === 'ask' ? ' <span class="bdg sub">確認</span>' : ''}
      <small>${esc(x.detail)}</small></span>
      ${x.act && x.state !== 'done' ? `<button type="button" class="btn sm sec" data-setup-act="${esc(x.act)}">${esc(ACT_LABEL[x.act] || '開く')}</button>` : ''}
    </li>`).join('')}</ol>`;
  }
  const KFRSetupCheck = { steps, summary, html };
  if (typeof module === 'object' && module.exports) module.exports = KFRSetupCheck;
  else root.KFRSetupCheck = KFRSetupCheck;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.38.2-web-20270101-142044 */

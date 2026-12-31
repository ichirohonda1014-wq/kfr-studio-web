'use strict';
/*
 * 公開状態の共通部品（1-1。画面に関係しない決まり。src/core.js の pubBadge とテストで共有）
 * どの画面でも同じ言葉・同じ見た目で読めるようにする。記録の形は変えない（判定だけ）。
 *
 *   private     🔒 自分だけ                … 他のメンバーの画面に出ない（クリップ・プレイリスト）
 *   all         全員に公開                 … チームのメンバーの画面に出る。選手サイトには出ていない
 *   siteWait    選手に公開予定（まだ公開していません）… 選手サイトに見せる設定だが、まだ一度も反映していない
 *   site        選手に公開中               … 選手サイトに出ていて、未反映の変更はない
 *   sitePending 選手に公開中（未反映あり）  … 選手サイトに出ているが、まだ選手に出していない変更がある
 *
 * 未反映かどうかは選手サイト全体の判定（sharepages.js siteChanged）しかないので、
 * sitePending は「このもの自体が変わった」とは限らない（ほかのものの変更でも付く）。
 * 「自分だけ」のものが選手サイトに見せる設定でも、選手には出ないので private を優先する。
 */
(function (root) {
  const STATES = {
    private: { label: '🔒 自分だけ', help: '自分だけ: 他のメンバーの画面には出ません。選手にも出ません' },
    all: { label: '全員に公開', help: '全員に公開: チームのメンバーの画面に出ます。選手サイトには出ていません' },
    siteWait: { label: '選手に公開予定（まだ公開していません）', help: '選手サイトに見せる設定です。「選手に送る」で「選手に反映する」を押すと、選手の画面に出ます' },
    site: { label: '選手に公開中', help: '選手サイトに出ています' },
    sitePending: { label: '選手に公開中（未反映あり）', help: '選手サイトに出ていますが、まだ選手に出していない変更があります。「選手に送る」で「選手に反映する」を押してください' },
  };
  /** visibility: 'private'|'all'|undefined、siteOn: 選手サイトに見せる設定か、published: 一度でも反映したか、pending: 未反映の変更があるか */
  function stateOf({ visibility, siteOn, published, pending } = {}) {
    if (visibility === 'private') return 'private';
    if (!siteOn) return 'all';
    if (!published) return 'siteWait';
    return pending ? 'sitePending' : 'site';
  }
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  /**
   * バッジの HTML。compact（密な一覧用）は「全員に公開」を出さない（全部の行に付くと読めなくなるため。
   * 出ていない＝全員に公開、は凡例と詳細の表示で分かるようにする）
   */
  function html(k, { compact = false } = {}) {
    const st = STATES[k];
    if (!st || (compact && k === 'all')) return '';
    return `<span class="bdg pub-bdg pub-${k}" title="${esc(st.help)}">${esc(st.label)}</span>`;
  }
  const KFRPubState = { STATES, stateOf, html };
  if (typeof module === 'object' && module.exports) module.exports = KFRPubState;
  else root.KFRPubState = KFRPubState;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.36.0-web-20261231-215659 */

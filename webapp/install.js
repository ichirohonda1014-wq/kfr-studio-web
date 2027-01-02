'use strict';
/**
 * ウェブ版を、アプリとして端末に入れるボタン（名前のメニューと入口の画面。2026-12-27 本多の指定）。
 *  - Chrome・Edge は、入れられるときに beforeinstallprompt を知らせてくる。それを取っておき、ボタンを押したときにブラウザの案内を出す
 *  - 知らせがないとき（Safari・もう入れてある・一度断った後など）は、手で入れるやり方を出す
 *  - スマホ・iPad では「ホーム画面に追加」のやり方を出す（ブラウザの案内を出せるときは、それを出す）
 *  - 入れたアプリで開いているときは、ボタンを出さない
 */
const KFR_INSTALL = (() => {
  const LABEL = 'パソコンにアプリとして入れる', HOME = 'ホーム画面に追加する';
  let ask = null, done = false;

  /** 'chrome' | 'edge' | 'safari' | 'other'。パソコンでなければ ''（iPad の Safari は Mac と名乗るので、指の数で見分ける） */
  function browserOf({ userAgent: ua = '', maxTouchPoints: touch = 0 } = {}) {
    if (/Android|iPhone|iPad|iPod|Mobile/.test(ua) || (/Macintosh/.test(ua) && touch > 1)) return '';
    if (/Edg\//.test(ua)) return 'edge';
    if (/Firefox\/|OPR\//.test(ua)) return 'other';
    if (/Chrome\//.test(ua)) return 'chrome';
    return /Safari\//.test(ua) ? 'safari' : 'other';
  }
  /** スマホ・iPad: 'ios' | 'android' | 'inapp'（LINE などの中のブラウザ。追加もサインインもできない）。パソコンなら '' */
  function homeOf(nav = {}) {
    const ua = nav.userAgent || '';
    if (browserOf(nav)) return '';
    if (/Line\/|FBAN|FBAV|Instagram|; wv\)/.test(ua)) return 'inapp';
    return /Android/.test(ua) ? 'android' : 'ios';
  }
  const GUIDE = {
    chrome: ['アドレス欄の右端の、画面に下向き矢印のマークを押します。', '出てきた案内のとおりに進みます。'],
    edge: ['アドレス欄の右端の、アプリを入れるマークを押します。', '出てきた案内のとおりに進みます。'],
    safari: ['画面の一番上のメニューの「ファイル」→「Dock に追加」を押します（macOS 14 以上）。', '「追加」を押すと、Dock にアイコンが出ます。'],
    ios: ['画面の「共有」のマーク（四角から上向きの矢印）を押します。見えないときは、アドレス欄の横の「…」の中にあります。', '「ホーム画面に追加」を選び、「追加」を押します。', 'ホーム画面のアイコンから開き、もう一度サインインします（最初の1回だけ）。'],
    android: ['右上の「⋮」を押します。', '「ホーム画面に追加」か「アプリをインストール」を選びます。', 'ホーム画面のアイコンから開きます。'],
    inapp: ['いまは LINE などの中で開いています。メニューから「ほかのブラウザで開く」を選びます。', 'Safari か Chrome で開いたら、もう一度このボタンを押します。'],
    other: ['このページを Google Chrome で開きます。', '右上の自分の名前のメニューから、もう一度このボタンを押します。'],
  };

  const inApp = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const show = () => !done && !inApp();
  const label = () => (homeOf(navigator) ? HOME : LABEL);
  /** ボタンの HTML。出さないときは空 */
  const button = (cls = '') => (show() ? `<button type="button"${cls ? ` class="${cls}"` : ''} data-install>${label()}</button>` : '');

  async function guide() {
    const b = homeOf(navigator) || browserOf(navigator);
    await modal(label(), `<ol>${GUIDE[b].map((t) => `<li>${esc(t)}</li>`).join('')}</ol>
      ${b === 'chrome' || b === 'edge' ? '<p class="muted small">マークが見えないときは、もう入れてあるかもしれません。アプリの一覧で「Keio Film Studio」を探してください。</p>' : ''}`, [['ok', '閉じる', '']]);
  }
  async function run() {
    const menu = document.querySelector('#acctWrap'); if (menu) menu.classList.remove('open');
    const p = ask; ask = null; // 1つの知らせで案内を出せるのは1回だけ
    if (!p) return guide();
    try { await p.prompt(); } catch (_) { await guide(); }
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); ask = e; });
    window.addEventListener('appinstalled', () => { done = true; ask = null; document.querySelectorAll('[data-install]').forEach((b) => b.remove()); });
    document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('[data-install]')) run(); });
  }
  return { button, browserOf, homeOf, GUIDE };
})();
if (typeof module !== 'undefined') module.exports = KFR_INSTALL;

/* kfr-build:2.40.0-web-20270103-002049 */

'use strict';
/**
 * ウェブ版を、パソコンのアプリとして入れるボタン（名前のメニューとサインインの画面。2026-12-27 本多の指定）。
 *  - Chrome・Edge は、入れられるときに beforeinstallprompt を知らせてくる。それを取っておき、ボタンを押したときにブラウザの案内を出す
 *  - 知らせがないとき（Safari・もう入れてある・一度断った後など）は、手で入れるやり方を出す
 *  - スマホ・iPad と、入れたアプリで開いているときは、ボタンを出さない
 */
const KFR_INSTALL = (() => {
  const LABEL = 'パソコンにアプリとして入れる';
  let ask = null, done = false;

  /** 'chrome' | 'edge' | 'safari' | 'other'。パソコンでなければ ''（iPad の Safari は Mac と名乗るので、指の数で見分ける） */
  function browserOf({ userAgent: ua = '', maxTouchPoints: touch = 0 } = {}) {
    if (/Android|iPhone|iPad|iPod|Mobile/.test(ua) || (/Macintosh/.test(ua) && touch > 1)) return '';
    if (/Edg\//.test(ua)) return 'edge';
    if (/Firefox\/|OPR\//.test(ua)) return 'other';
    if (/Chrome\//.test(ua)) return 'chrome';
    return /Safari\//.test(ua) ? 'safari' : 'other';
  }
  const GUIDE = {
    chrome: ['アドレス欄の右端の、画面に下向き矢印のマークを押します。', '出てきた案内のとおりに進みます。'],
    edge: ['アドレス欄の右端の、アプリを入れるマークを押します。', '出てきた案内のとおりに進みます。'],
    safari: ['画面の一番上のメニューの「ファイル」→「Dock に追加」を押します（macOS 14 以上）。', '「追加」を押すと、Dock にアイコンが出ます。'],
    other: ['このページを Google Chrome で開きます。', '右上の自分の名前のメニューから、もう一度このボタンを押します。'],
  };

  const inApp = () => matchMedia('(display-mode: standalone)').matches;
  const show = () => !done && !inApp() && !!browserOf(navigator);
  /** ボタンの HTML。出さないときは空 */
  const button = (cls = '') => (show() ? `<button type="button"${cls ? ` class="${cls}"` : ''} data-install>${LABEL}</button>` : '');

  async function guide() {
    const b = browserOf(navigator);
    await modal(LABEL, `<ol>${GUIDE[b].map((t) => `<li>${esc(t)}</li>`).join('')}</ol>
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
  return { button, browserOf, GUIDE };
})();
if (typeof module !== 'undefined') module.exports = KFR_INSTALL;

/* kfr-build:2.10.0-web-20261227-011232 */

'use strict';
/*
 * 右上の処理の表示（待っている順番・残り時間の目安）の決まり（画面に関係しない部分。src/core.js とテストで共有）
 * 残り時間は、動いている処理だけ。最近1分の進み方から出すので、変換 → アップロードのように速さが変わっても合ってくる
 */
(function (root) {
  const WINDOW = 60e3, MIN_MS = 5e3, MIN_RATIO = 0.003, STALL = 20e3;
  const waiting = (j) => (j.state === 'queued' || j.state === 'running') && j.ahead > 0;

  /** 進み具合が届くたびに呼ぶ。j.samples に [時刻, 割合] をためる */
  function track(j, now) {
    if (j.state !== 'running' || waiting(j)) { j.samples = []; return; }
    const s = j.samples || (j.samples = []), r = j.ratio || 0, last = s[s.length - 1];
    if (last && r < last[1] - 0.001) s.length = 0; // やり直しで戻ったら、測り直す
    else if (last && (r <= last[1] || now - last[0] < 500)) return;
    s.push([now, r]);
    while (s.length > 2 && s[1][0] < now - WINDOW) s.shift();
  }
  /** 残りの秒数の目安。まだ分からない・止まっているときは null */
  function left(j, now) {
    const s = j.samples || [];
    if (j.state !== 'running' || waiting(j) || s.length < 2) return null;
    const a = s[0], b = s[s.length - 1], ms = b[0] - a[0], dr = b[1] - a[1];
    if (ms < MIN_MS || dr < MIN_RATIO || now - b[0] > STALL) return null;
    return Math.max(0, ((1 - b[1]) * ms / dr - (now - b[0])) / 1000);
  }
  function leftText(sec) {
    if (sec == null || sec > 86400) return '';
    if (sec < 60) return '残り1分以内';
    const m = Math.round(sec / 60);
    return m < 60 ? `残り約${m}分` : `残り約${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ''}`;
  }
  /** 処理の名前の下に出す1行 */
  function text(j, now) {
    if (j.state === 'error') return [j.message || '失敗しました', j.hint || ''].filter(Boolean).join(' — ');
    if (waiting(j)) return `待機中（あと${j.ahead}件で順番）`;
    return [leftText(left(j, now)), j.message || ''].filter(Boolean).join(' ・ ');
  }
  /** 出す順番: 動いているもの → 待っているもの（順番の早い方から） → 失敗したもの */
  const rank = (j) => (j.state === 'running' ? 0 : j.state === 'queued' ? 1 : j.state === 'error' ? 2 : 3);
  const order = (list) => [...list].sort((a, b) => (rank(a) - rank(b)) || ((waiting(a) ? a.ahead : 0) - (waiting(b) ? b.ahead : 0)));

  /** 進んでいる・待っている処理だけ（終わった・失敗したものは含めない。閉じるときの警告に使う） */
  const active = (list) => (Array.isArray(list) ? list : Object.values(list || {})).filter((j) => j && (j.state === 'running' || j.state === 'queued'));
  /**
   * 進んでいる間、ほかの作業をしてよいか・何を閉じてはいけないか（E-10）。{ text: 一覧の1行, short: まとめに出す短い形, front }
   * いくつも動いているときは、一番厳しいもの（keep: 'front' ＝ タブを前に出したままでないと止まる録画）に合わせる。進んでいるものがなければ null
   */
  function stay(list, web) {
    const a = active(list);
    if (!a.length) return null;
    if (a.some((j) => j.keep === 'front')) return { front: true, short: 'このタブのまま', text: 'アプリの中のほかの画面は使えます。このタブを前に出したままにしてください' };
    return { front: false, short: '作業OK・閉じない', text: web ? 'ほかの画面で作業できます。このタブは閉じないでください（端末が眠ると止まります）' : 'ほかの画面で作業できます。アプリは閉じないでください（最小化は大丈夫）' };
  }
  /** 閉じようとしたときの説明（処理の名前を最大3件まで） */
  function leaveDetail(list) {
    const a = active(list);
    if (!a.length) return '';
    const names = a.slice(0, 3).map((j) => `・${j.label || '処理中'}`).join('\n');
    return `${names}${a.length > 3 ? `\n・ほか ${a.length - 3}件` : ''}\n\n閉じると、進んでいる処理は途中で止まります。終わるまで閉じないでください。止めて閉じても、記録や元の映像は消えません（作りかけのものは、次に開いたときに続きからできるものと、やり直しになるものがあります）。`;
  }
  const KFRJobInfo = { track, left, leftText, text, order, active, stay, leaveDetail };
  if (typeof module === 'object' && module.exports) module.exports = KFRJobInfo;
  else root.KFRJobInfo = KFRJobInfo;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.38.1-web-20270101-141425 */

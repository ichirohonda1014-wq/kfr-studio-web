'use strict';
/*
 * 選手ページ（サインインなし）。次の2つの形を、公開用のファイルの中身（app）で見分ける。
 *   kfr-share … 「選手に送る」の選手ページ（まとめが新しい順に並ぶ）
 *   kfr-site  … 選手サイト（プレーブック・プレイリスト・試合映像。src/playersite.js が作る。「見た」＝8割以上を実際に再生）
 * リンク: p.html#k=<鍵>&p=<選手ページの番号>[&b=<まとめ>]
 *   k … Google の「鍵」（API キー。チームの管理者が作る。このページからは Google ドライブの公開されたファイルを読むことしかできない）
 *   p … 公開用のファイル（Google ドライブの「リンクを知っている全員」が見られるファイル）の番号。推測できない長さ
 *   b … 開いたらすぐ再生するまとめ
 * 再生テスト: p.html#k=<鍵>&v=<動画ファイルの番号>（1本の動画を再生して、読み込みの様子を下に出す）
 * 開発用: p.html?mock=http://localhost:8091#k=x&p=<まねの番号>（scripts/dev/mockdrive.js）
 *
 * 決まり（引き継いだもの）: 1画面に1本・速度 0.25〜2倍（まとめをまたいでも同じ速さ）・3秒戻し・前へ/次へ・ループ・見た印（この端末だけ）
 *   ・キャプション（コーチのひとこと）を動画のすぐ下に出す。範囲の外は再生しない（画面の上の決まり）。試合のトリミングは飛ばす
 */
(function () {
  var SPEEDS = [0.25, 0.5, 0.75, 1, 1.5, 2];
  var app = document.getElementById('app');
  var qs = new URLSearchParams(location.search);
  var API = (qs.get('mock') || 'https://www.googleapis.com').replace(/\/$/, '');
  var H = {};
  var DATA = null;
  var P = null; // 再生中: { b, items, i, ... }
  var SOUND = false; // 音を出すか（このページを開いている間だけ。最初は無音＝自動再生できる）

  function readHash() {
    var h = {};
    String(location.hash || '').replace(/^#/, '').split('&').forEach(function (kv) {
      var i = kv.indexOf('='); if (i < 0) return;
      try { h[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); } catch (_) { /* 壊れた値は読まない */ }
    });
    return h;
  }
  function setHash(extra) {
    var parts = ['k=' + encodeURIComponent(H.k)];
    if (H.p) parts.push('p=' + encodeURIComponent(H.p));
    if (H.v) parts.push('v=' + encodeURIComponent(H.v));
    if (extra && extra.b) parts.push('b=' + encodeURIComponent(extra.b));
    location.hash = parts.join('&');
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  function ls(k, v) {
    try { if (arguments.length > 1) localStorage.setItem(k, JSON.stringify(v)); else return JSON.parse(localStorage.getItem(k) || 'null'); } catch (_) { return null; }
  }
  function mediaUrl(id) { return API + '/drive/v3/files/' + encodeURIComponent(id) + '?alt=media&supportsAllDrives=true&key=' + encodeURIComponent(H.k); }
  function msg(title, body, retry, code) {
    stopPlayer();
    app.innerHTML = '<div class="p-msg"><b>' + esc(title) + '</b>' + esc(body || '') + (retry ? '<br><button class="p-btn red" id="retry">もう一度読み込む</button>' : '') +
      (code ? '<div class="p-code">' + esc(code) + '</div>' : '') + '</div>';
    var r = document.getElementById('retry'); if (r) r.onclick = function () { location.reload(); };
  }

  // ------------------------------------------------------------ つまずいた理由（画面に出す。選手がスクリーンショットを送れば原因が分かるように）
  /** Google の答えを読む: { status, reason }。届かなかったときは status: 'net' */
  function readFail(r) {
    if (!r) return Promise.resolve({ status: 'net', reason: '' });
    return r.text().then(function (t) {
      var reason = '';
      try { var j = JSON.parse(t); reason = (j.error && ((j.error.errors && j.error.errors[0] && j.error.errors[0].reason) || j.error.status)) || ''; } catch (_) {}
      return { status: r.status, reason: reason };
    }, function () { return { status: r.status, reason: '' }; });
  }
  var BUSY = /rateLimit|RateLimit|quota|Quota|tooMany|RESOURCE_EXHAUSTED/;
  /** 理由 → { kind, title, body, code }。kind: net（届かない）・busy（混雑・一時的）・link（リンクが違う）・gone（使えない）・setting（コーチ側の設定） */
  function explain(f) {
    var code = '理由: ' + (f.status === 'net' ? '通信できませんでした' : 'HTTP ' + f.status + (f.reason ? ' ' + f.reason : ''));
    if (f.status === 'net') return { kind: 'net', title: 'Google に届きませんでした', body: 'つないでいる Wi-Fi が止めている可能性があります。Wi-Fi を切ってスマホの電波で開くか、別の Wi-Fi で試してください。', code: code };
    if (f.status === 429 || f.status >= 500 || BUSY.test(f.reason)) return { kind: 'busy', title: '混み合っています', body: 'Google が一時的に映像を出していません。少し待ってから、もう一度開いてください。', code: code };
    if (f.status === 400) return { kind: 'link', title: 'リンクが正しくありません', body: 'リンクが途中で切れているか、古いリンクです。コーチに送り直してもらってください。', code: code };
    if (f.reason === 'cannotDownloadFile') return { kind: 'setting', title: 'まだ見られません', body: 'コーチ側の設定で、映像を見られない状態です。コーチに伝えてください。', code: code };
    return { kind: 'gone', title: 'このリンクは使えません', body: 'リンクが作り直されたか、取り消された可能性があります。コーチに新しいリンクをもらってください。', code: code };
  }

  // ------------------------------------------------------------ 見た印（この端末だけ）
  // 選手サイトは URL を作り直しても残るよう、サイトとして覚える（名前を変えたら、その人の分）
  var seenKey = function () { return 'kfrp.seen.' + (isSite() ? 'site.' + who() : String(H.p || H.v || '').slice(0, 16)); };
  var SEEN = {};
  function loadSeen() { SEEN = ls(seenKey()) || {}; READ = {}; }
  function markSeen(key) { if (!SEEN[key]) { SEEN[key] = 1; ls(seenKey(), SEEN); } }

  function isSite() { return !!(DATA && DATA.app === 'kfr-site'); }
  function known(j) { return !!(j && (j.app === 'kfr-share' || j.app === 'kfr-site') && j.bundles); }

  // ------------------------------------------------------------ 実際に再生した部分（選手サイトの「見た」。同じ所の繰り返しは1回分）
  /* <watched> test/playersite.test.js がここを取り出して確かめる */
  /** 見た区間の一覧 list に [s, e] を足す（重なり・すき間 0.05秒以内はつなげる） */
  function addSpan(list, s, e) {
    if (!(e > s)) return list;
    var out = [];
    list.forEach(function (x) {
      if (x[1] < s - 0.05 || x[0] > e + 0.05) out.push(x); else { s = Math.min(s, x[0]); e = Math.max(e, x[1]); }
    });
    out.push([s, e]);
    return out;
  }
  function spanSec(list) { return list.reduce(function (a, x) { return a + x[1] - x[0]; }, 0); }
  function watchedEnough(list, len) { return len > 0 && spanSec(list) >= len * 0.8 - 0.05; }
  /* </watched> */

  // ------------------------------------------------------------ プレーブックの見出しごとの「見た」
  /* <sections> src/playersite.js の sections と同じ決まり（直すときは両方）。test/playersite.test.js がここを取り出して確かめる */
  function sections(bid, doc) {
    var out = [], cur = { id: 'top', i: -1, lv: 0, title: '', m: [], body: false, sub: true };
    var push = function () {
      var m = cur.m.filter(function (x, n) { return cur.m.indexOf(x) === n; });
      if (m.length || cur.body || (!cur.sub && cur.title)) out.push({ id: cur.id, i: cur.i, title: cur.title, video: m.length > 0, keys: m.length ? m : [bid + ':' + cur.id + ':read'] });
    };
    for (var i = 0; i < doc.length; i++) {
      var r = doc[i];
      if (r.t === 'h') {
        if (!r.id) return [];
        if (r.lv > cur.lv) cur.sub = true;
        push(); cur = { id: r.id, i: i, lv: r.lv, title: (r.text || '').trim(), m: [], body: false, sub: false };
      } else if ((r.t === 'p' && (r.text || '').trim()) || (r.t === 'v' && r.k === 'reel')) cur.body = true;
      cur.m = cur.m.concat(r.m || []);
      (r.links || []).concat(r.more || []).forEach(function (l) { if (l.m) cur.m = cur.m.concat(l.m); });
    }
    push();
    return out;
  }
  /* </sections> */
  function secSeen(s) { return s.keys.every(function (k) { return SEEN[k]; }); }
  /** 文章だけの見出しを表示した。送れたか分からないので、次に開いたときにもう1回だけ送る（つながっていないときは数えない） */
  var READ = {};
  function markRead(bid, key) {
    if (READ[key] || navigator.onLine === false) return false;
    READ[key] = 1;
    var n = SEEN[key] || 0; if (n >= 2) return false;
    SEEN[key] = n + 1; ls(seenKey(), SEEN); report('clip', bid, key);
    return !n;
  }
  var COV = {}; // クリップごとの、見た区間（このページを開いている間だけ）
  /** 再生が進んだ分を足す。飛ばしたとき（シーク）は足さない */
  function cover(it, t) {
    var prev = P.covPrev; P.covPrev = P.v.seeking ? null : t;
    if (prev == null || P.v.seeking || !(t > prev) || t - prev > 1.5) return;
    COV[it.key] = addSpan(COV[it.key] || [], prev, t);
  }
  /** 「見た」か。選手サイトは実際に再生した長さ、今までの選手ページは8割の位置まで来たか */
  function enough(it, t, len) { return isSite() ? watchedEnough(COV[it.key] || [], len) : len > 0 && (t - (it.s || 0)) / len >= 0.8; }

  // ------------------------------------------------------------ 試合映像の続きから・3秒の移動
  /* <resume> test/playersite.test.js がここを取り出して確かめる */
  /** 前に見た位置 t → 再開する位置。トリミングした部分なら、その後ろ。始まってすぐ・終わりの近くなら 0（最初から） */
  function resumeAt(t, skip, len) {
    if (!(t >= 5)) return 0;
    (skip || []).slice().sort(function (a, b) { return a.s - b.s; }).forEach(function (c) { if (t >= c.s && t < c.e) t = c.e; });
    return len > 0 && t > len - 10 ? 0 : t;
  }
  /** t から d 秒動かした位置（s〜e の中）。トリミングした部分は数えない（戻ったときに、その部分の後ろへ押し返されないように） */
  function jumpTo(t, d, skip, s, e) {
    var to = t + d, l = (skip || []).slice().sort(function (a, b) { return d < 0 ? b.s - a.s : a.s - b.s; });
    l.forEach(function (c) {
      if (d < 0 && t >= c.e - 0.05 && to < c.e) to -= c.e - c.s;
      if (d > 0 && t < c.s && to >= c.s) to += c.e - c.s;
    });
    return d < 0 ? Math.max(s, to) : e > 0 ? Math.max(t, Math.min(e - 0.1, to)) : to;
  }
  /* </resume> */

  // ------------------------------------------------------------ プレーブックの中の検索
  /* <find> test/playersite.test.js がここを取り出して確かめる。全角・半角、大文字・小文字、ひらがな・カタカナを区別しない（src/gamesearch.js と同じ考え方） */
  function foldChar(c) {
    if (c.normalize) c = c.normalize('NFKD'); // 1文字ずつなので、濁点は分けた形にそろえる
    return c.toLowerCase().replace(/[\u30a1-\u30f6]/g, function (x) { return String.fromCharCode(x.charCodeAt(0) - 0x60); });
  }
  function foldText(s) {
    var t = '', at = [];
    for (var i = 0; i < s.length; i++) { var c = foldChar(s.charAt(i)); for (var j = 0; j < c.length; j++) { t += c.charAt(j); at.push(i); } }
    return { t: t, at: at };
  }
  function findWords(q) { return foldText(String(q || '')).t.split(/\s+/).filter(function (w) { return w; }); }
  /** text の中で words に当たる所 → { got: [言葉ごとに、あったか], hits: [[始め, 終わり]]（元の文字の位置。重なりはつなげる） } */
  function findIn(text, words) {
    var f = foldText(String(text || '')), all = [], hits = [];
    var got = words.map(function (w) {
      var n = 0, p = f.t.indexOf(w);
      while (p >= 0) {
        var end = p + w.length;
        if (!/[\u3099\u309a]/.test(f.t.charAt(end))) { n++; all.push([f.at[p], f.at[end - 1] + 1]); } // 「か」で「が」には当てない
        p = f.t.indexOf(w, p + 1);
      }
      return n > 0;
    });
    all.sort(function (a, b) { return a[0] - b[0]; }).forEach(function (x) {
      var l = hits[hits.length - 1];
      if (l && x[0] <= l[1]) l[1] = Math.max(l[1], x[1]); else hits.push(x);
    });
    return { got: got, hits: hits };
  }
  /* </find> */

  // ------------------------------------------------------------ 読み込み
  function load() {
    var cacheKey = 'kfrp.cache.' + String(H.p).slice(0, 16);
    var url = mediaUrl(H.p);
    fetch(url, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) return readFail(r).then(function (f) { throw Object.assign(new Error('HTTP ' + r.status), { fail: f }); });
      return r.json();
    }, function () {
      throw Object.assign(new Error('net'), { fail: { status: 'net', reason: '' } });
    }).then(function (j) {
      if (!known(j)) throw Object.assign(new Error('形が違います'), { shape: true });
      DATA = j; ls(cacheKey, j); if (isSite()) ls('kfrp.site', { k: H.k, p: H.p, name: siteName() }); loadSeen(); route(); // kfrp.site: ウェブ版の入口の「選手として開く」（webapp/start.js）
    }).catch(function (e) {
      if (e.shape) { msg('このリンクは選手ページではありません', 'コーチから届いたリンクを、そのまま開いてください。'); return; }
      var x = explain(e.fail || { status: 'net', reason: '' });
      var cached = ls(cacheKey);
      // 届かない・混雑のときだけ、前に読み込んだ一覧を出す（リンクが違う・使えないときは出さない）
      if (known(cached) && (x.kind === 'net' || x.kind === 'busy')) { DATA = cached; DATA._offline = x; loadSeen(); route(); return; }
      var kept = ls('kfrp.site');
      if (kept && kept.p === H.p && (x.kind === 'gone' || x.kind === 'link')) ls('kfrp.site', null); // 使えなくなったリンクは、入口に出さない
      msg(x.title, x.body, x.kind === 'net' || x.kind === 'busy', x.code);
    });
  }

  // ------------------------------------------------------------ 視聴状況（v1.20.0）
  // コーチが名前の一覧を入れた選手ページでは、初めて開いたときに名前を選んでもらい（この端末が覚える）、
  // まとめを開いたこと・クリップを見たことを Google フォームに送る（サインインなし）。コーチのアプリで「視聴状況」に出る
  function tracking() { return !!(DATA && DATA.track && DATA.track.u && DATA.roster && DATA.roster.length); }
  function whoKey() { return 'kfrp.who.' + String((DATA && DATA.track && DATA.track.p) || H.p || '').slice(0, 24); }
  function who() {
    var n = tracking() ? (ls(whoKey()) || '') : '';
    return n && isSite() && DATA.roster.indexOf(n) < 0 ? '' : n; // 選手サイト: 一覧から外れた名前は選び直してもらう
  }
  function siteName() { return DATA.name || (isSite() ? '選手サイト' : 'コーチから届いたクリップ'); }
  function devId() {
    var d = ls('kfrp.dev');
    if (!d) { d = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); ls('kfrp.dev', d); }
    return d;
  }
  function report(ev, bundleId, clipKey) {
    var name = who(); if (!name) return;
    var t = DATA.track, f = t.f || {};
    var vals = { name: name, page: t.p || '', bundle: bundleId || '', ev: ev, clip: clipKey || '', dev: devId() };
    try {
      var body = new URLSearchParams();
      Object.keys(vals).forEach(function (k) { if (f[k]) body.append(f[k], vals[k]); });
      send(t.u, String(body));
    } catch (_) {}
  }
  /** 通信できなかった分だけ覚える（Google の答えの中身は読めないので、届いた扱いにする） */
  function send(u, body) {
    var keep = function () { var q = ls('kfrp.queue') || []; q.push({ u: u, b: body }); ls('kfrp.queue', q.slice(-100)); };
    fetch(u, { method: 'POST', mode: 'no-cors', body: new URLSearchParams(body), keepalive: true }).catch(keep);
  }
  function resend() {
    var q = ls('kfrp.queue'); if (!q || !q.length || navigator.onLine === false) return;
    ls('kfrp.queue', []);
    q.forEach(function (x) { send(x.u, x.b); });
  }
  /** LINE の中のブラウザは、名前や続きが消えやすい。ふつうのブラウザで開くボタンを出す（openExternalBrowser は LINE の決まり） */
  function lineNote() {
    if (!/ Line\//i.test(navigator.userAgent) || ls('kfrp.lineNote')) return '';
    return '<div class="p-line">LINE の中で開いています。Safari や Chrome で開くと、名前や続きが消えにくくなります。<div><button class="p-btn red" id="pExt">ブラウザで開く</button><button class="p-btn" id="pExtNo">このまま使う</button></div></div>';
  }
  function bindLineNote() {
    var a = document.getElementById('pExt'); if (!a) return;
    a.onclick = function () { location.href = location.pathname + '?openExternalBrowser=1' + location.hash; };
    document.getElementById('pExtNo').onclick = function () { ls('kfrp.lineNote', 1); var n = a.parentNode.parentNode; n.parentNode.removeChild(n); };
  }
  /** 通信がつながっていない・キャッシュ表示中のときに、画面上部に状態と再読み込みを出す */
  function offlineBar() {
    return '<div class="p-offbar" id="pOffBar" style="display:none"></div>';
  }
  function syncOfflineBar() {
    var b = document.getElementById('pOffBar'); if (!b) return;
    var off = navigator.onLine === false;
    var cached = !!(DATA && DATA._offline);
    if (!off && !cached) { b.style.display = 'none'; b.innerHTML = ''; return; }
    var text = off ? '通信がつながっていません（電波の良い場所で再読み込みしてください）'
      : '前回の内容を表示しています（通信が戻ったら最新を読み込めます）';
    b.style.display = '';
    b.className = 'p-offbar' + (off ? ' off' : '');
    b.innerHTML = '<span>' + esc(text) + '</span><button id="pOffBarBtn">最新を読み込む</button>';
    var btn = document.getElementById('pOffBarBtn');
    if (btn) btn.onclick = function () { btn.textContent = '読み込み中…'; btn.disabled = true; load(); };
  }
  var PICKED_B = '';
  function renderWho() {
    if (P) stopPlayer();
    var now = who();
    var hasSearch = DATA.roster.length > 8;
    document.title = (DATA.name ? DATA.name + ' - ' : '') + 'Keio Film Studio';
    app.innerHTML = '<div class="p-head"><div class="p-brand">Keio Film Studio</div><div class="p-name">' + esc(siteName()) + '</div></div>' + lineNote() +
      '<div class="p-who"><div class="q">' + (now ? '名前を選び直す（今は ' + esc(now) + ' さん）' : 'あなたの名前を選んでください') + '</div>' +
      '<div class="n">' + (isSite() ? '' : 'このページを開いたこと・見たクリップは、コーチに伝わります。') + '次からは聞きません。</div>' +
      (now ? '<button class="p-btn" id="pWhoNo">キャンセル</button>' : '') +
      (hasSearch ? '<div class="p-who-find"><input class="p-who-q" id="pWhoQ" type="search" placeholder="名前の一部で探す" aria-label="名前で探す" autocomplete="off"><span class="p-who-cnt" id="pWhoCnt">' + DATA.roster.length + '人</span></div>' : '') +
      '<div class="p-who-ok" id="pWhoOk" style="display:none"></div>' +
      '<div class="p-who-empty" id="pWhoEmpty" style="display:none">当てはまる名前がありません。<br><button class="p-btn" id="pWhoClear">検索を消す</button></div>' +
      '<div class="p-who-list">' + DATA.roster.map(function (n, i) { return '<button data-w="' + i + '"' + (now === n ? ' class="on"' : '') + '>' + esc(n) + '</button>'; }).join('') + '</div></div>';
    bindLineNote();
    var list = app.querySelectorAll('[data-w]'), ok = document.getElementById('pWhoOk');
    var clearSel = function () { Array.prototype.forEach.call(list, function (x) { x.classList.remove('on'); }); };
    Array.prototype.forEach.call(list, function (el) {
      el.onclick = function () {
        var n = DATA.roster[+el.getAttribute('data-w')];
        clearSel(); el.classList.add('on');
        ok.style.display = ''; ok.innerHTML = '<b>' + esc(n) + '</b> さんで見ますか？<div><button class="p-btn red" id="pWhoYes">はい</button><button class="p-btn" id="pWhoBack">選び直す</button></div>';
        document.getElementById('pWhoYes').onclick = function () { ls(whoKey(), n); loadSeen(); route(); };
        document.getElementById('pWhoBack').onclick = function () { ok.style.display = 'none'; clearSel(); };
        window.scrollTo(0, 0);
      };
    });
    var no = document.getElementById('pWhoNo'); if (no) no.onclick = route;
    var q = document.getElementById('pWhoQ'), cnt = document.getElementById('pWhoCnt'), emp = document.getElementById('pWhoEmpty'), clr = document.getElementById('pWhoClear');
    var filterWho = function () {
      if (!q) return;
      var w = foldText(q.value.replace(/\s+/g, '')).t, hit = 0;
      Array.prototype.forEach.call(list, function (el) {
        var show = foldText(el.textContent.replace(/\s+/g, '')).t.indexOf(w) >= 0;
        el.style.display = show ? '' : 'none';
        if (show) hit++;
      });
      if (cnt) cnt.textContent = hit + ' / ' + DATA.roster.length + '人';
      if (emp) emp.style.display = hit ? 'none' : '';
    };
    if (q) q.oninput = filterWho;
    if (clr) clr.onclick = function () { if (q) { q.value = ''; filterWho(); q.focus(); } };
  }
  /** どの画面からでも、自分の名前を確かめて変えられる */
  function meLine() { return who() ? '<div class="p-me">' + esc(who()) + ' さんとして見ています ・ <button id="pWho">名前を変える</button></div>' : ''; }
  function bindMe() { var w = document.getElementById('pWho'); if (w) w.onclick = renderWho; }

  function route() {
    if (P) stopPlayer();
    if (H.v) return openTest();
    if (!DATA) return;
    if (tracking() && !who()) return renderWho();
    var b = H.b && (DATA.bundles || []).filter(function (x) { return x.id === H.b; })[0];
    if (b) openBundle(b); else renderHome();
  }

  // ------------------------------------------------------------ 一覧（新しい順）
  function bundleSec(b) {
    var t = 0;
    b.items.forEach(function (x) { if (x.e != null) t += Math.max(0, x.e - x.s) - (x.skip || []).reduce(function (a, c) { return a + Math.max(0, Math.min(c.e, x.e) - Math.max(c.s, x.s)); }, 0); });
    return t;
  }
  /** 選手サイトの一覧: 種類ごとに見出しを付けて並べる（中身がない種類は出さない） */
  var SECTIONS = [['book', 'プレーブック'], ['playlist', 'プレイリスト'], ['game', '試合映像']];
  var HOME = { kind: '', todo: false };
  /** まだ見ていないものがあるか（試合映像は、開いたかどうかだけ） */
  function todo(b) {
    if (!SEEN['open:' + b.id]) return true;
    if (b.kind === 'game') return false;
    var secs = b.kind === 'book' ? sections(b.id, b.doc || []) : [];
    return secs.length ? !secs.every(secSeen) : !b.items.every(function (x) { return SEEN[x.key]; });
  }
  function homeFilter(list) {
    var kinds = SECTIONS.filter(function (sec) { return list.some(function (b) { return b.kind === sec[0]; }); });
    var btn = function (attr, val, on, label) { return '<button ' + attr + '="' + val + '"' + (on ? ' class="on"' : '') + '>' + label + '</button>'; };
    if (kinds.length < 2) return '';
    return '<div class="p-filter">' + btn('data-k', '', !HOME.kind, 'すべて') + kinds.map(function (k) { return btn('data-k', k[0], HOME.kind === k[0], k[1]); }).join('') + '</div>';
  }
  function homeSummary(list) {
    var todoList = list.filter(todo);
    var n = todoList.length;
    if (!n) return '<button class="p-sum ok" id="pSum"><span>すべて確認済みです ✓</span><em>最新</em></button>';
    var bk = todoList.filter(function (b) { return b.kind === 'book'; }).length;
    var pl = todoList.filter(function (b) { return b.kind === 'playlist'; }).length;
    var gm = todoList.filter(function (b) { return b.kind === 'game'; }).length;
    var parts = [];
    if (bk) parts.push('プレーブック ' + bk + '冊');
    if (pl) parts.push('プレイリスト ' + pl + '本');
    if (gm) parts.push('試合 ' + gm + '本');
    var detail = parts.length ? parts.join('・') : n + '件';
    return '<button class="p-sum has" id="pSum"><span>未確認：<b>' + detail + '</b></span><em>' + (HOME.todo ? 'すべて表示' : '未確認だけ見る ›') + '</em></button>';
  }
  function homeInstallTip() {
    if (!isSite() || ls('kfrp.instTip') || / Line\//i.test(navigator.userAgent)) return '';
    if ((window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone) return '';
    var ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);
    return '<div class="p-inst" id="pInst"><span>' + (ios ? 'Safari の共有ボタン →「ホーム画面に追加」しておくとすぐ開けます' : 'ブラウザのメニュー →「ホーム画面に追加」しておくとすぐ開けます') + '</span><button id="pInstX" aria-label="閉じる">×</button></div>';
  }
  function siteList(list) {
    return SECTIONS.map(function (sec) {
      var bs = list.filter(function (b) { return b.kind === sec[0]; });
      return !bs.length ? '' : '<div class="p-sec">' + sec[1] + '</div>' + bs.map(function (b) {
        var n = b.items.length, seen = b.items.filter(function (x) { return SEEN[x.key]; }).length, opened = SEEN['open:' + b.id], game = b.kind === 'game', book = b.kind === 'book';
        var secs = book ? sections(b.id, b.doc || []) : [], got = secs.filter(secSeen).length;
        if (secs.length) { n = secs.length; seen = got; }
        var left = Math.max(0, n - seen);
        var bdg = !opened ? '<span class="p-new">NEW</span>'
          : !game && left > 0 ? '<span class="p-updbdg">更新</span>'
          : !game && seen >= n ? '<span class="p-done">✓</span>' : '';
        var catTag = book && b.cat ? '<span class="p-cat' + (b.cat === 'stock' ? ' stock' : '') + '">' + (b.cat === 'stock' ? 'スペシャル・ストック' : '基本') + '</span>' : '';
        var d = /^\d+-(\d+)-(\d+)/.exec(b.date || '');
        return '<button class="p-bundle" data-b="' + esc(b.id) + '"><div class="t">' + bdg + '<span class="tt">' + esc(b.title || sec[1]) + '</span>' + catTag + '</div>' +
          '<div class="s">' + (game ? (d ? +d[1] + '/' + +d[2] + ' ・ ' : '') + fmt(bundleSec(b))
            : secs.length ? n + '項目' + (left ? ' ・ <b>残り ' + left + '項目</b>' : ' ・ 確認済み')
            : (book ? (n ? '映像 ' + n + '本' : '文章のみ') : n + '本 ・ ' + fmt(bundleSec(b))) + (left ? ' ・ <b>残り ' + left + '本</b>' : '')) + '</div></button>';
      }).join('');
    }).join('');
  }
  /** 更新した日時（今日・きのうは、そう書く） */
  function whenText(ms) {
    var d = new Date(ms), n = new Date(), y = new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1), m = d.getMinutes();
    var day = d.toDateString() === n.toDateString() ? '今日' : d.toDateString() === y.toDateString() ? 'きのう' : (d.getFullYear() === n.getFullYear() ? '' : d.getFullYear() + '年') + (d.getMonth() + 1) + '月' + d.getDate() + '日';
    return day + ' ' + d.getHours() + ':' + (m < 10 ? '0' : '') + m;
  }
  function renderHome() {
    document.title = (DATA.name ? DATA.name + ' - ' : '') + 'Keio Film Studio';
    var list = (DATA.bundles || []);
    var filtered = list.filter(function (b) { return (!HOME.kind || b.kind === HOME.kind) && (!HOME.todo || todo(b)); });
    var emptyHtml = HOME.todo && list.length
      ? '<div class="p-empty p-empty-ok"><b>すべて確認済みです ✓</b><br>未確認のものはありません。<br><button class="p-btn" id="pShowAll">すべて表示する</button></div>'
      : '<div class="p-empty">当てはまるものはありません。</div>';
    app.innerHTML = '<div class="p-head"><div class="p-brand">Keio Film Studio</div><div class="p-name">' + esc(siteName()) + '</div>' +
      meLine() +
      (isSite() ? '<div class="p-upd">' + (DATA.updatedAt ? '最終更新 <b>' + esc(whenText(DATA.updatedAt)) + '</b> ' : '') + '<button id="pReload">最新を確認</button></div>' : '') + '</div>' + lineNote() +
      (DATA._offline ? '<div class="p-msgbox">' + esc(DATA._offline.title) + '。前に読み込んだ一覧を出しています（映像は見られないことがあります）。<br>' + esc(DATA._offline.body) + '<div class="p-code">' + esc(DATA._offline.code) + '</div><div style="margin-top:8px"><button class="p-btn red" id="pOffReload">もう一度読み込む</button></div></div>' : offlineBar()) +
      (isSite() && list.length ? homeSummary(list) + homeFilter(list) : '') +
      '<div class="p-list">' + (list.length ? isSite() ? siteList(filtered) || emptyHtml : list.map(function (b) {
        var n = b.items.length, seen = b.items.filter(function (x) { return SEEN[x.key]; }).length, opened = SEEN['open:' + b.id];
        var d = new Date(b.at || 0);
        return '<button class="p-bundle" data-b="' + esc(b.id) + '"><div class="t">' + (seen >= n ? '<span class="p-done">✓</span>' : !opened ? '<span class="p-new">NEW</span>' : '') + esc(b.title || 'まとめ') + '</div>' +
          (b.message ? '<div class="m">' + esc(b.message) + '</div>' : '') +
          '<div class="s">' + (d.getMonth() + 1) + '/' + d.getDate() + ' ・ ' + n + '本 ・ ' + fmt(bundleSec(b)) + (seen ? ' ・ ' + seen + '/' + n + ' 見た' : '') + '</div></button>';
      }).join('') : '<div class="p-empty">' + (isSite() ? 'まだ何もありません。' : 'まだ何も届いていません。') + '</div>') + '</div>' + homeInstallTip();
    Array.prototype.forEach.call(app.querySelectorAll('[data-b]'), function (el) { el.onclick = function () { PICKED_B = el.getAttribute('data-b'); setHash({ b: PICKED_B }); }; });
    bindMe(); bindLineNote(); syncOfflineBar();
    Array.prototype.forEach.call(app.querySelectorAll('[data-k]'), function (el) { el.onclick = function () { HOME.kind = el.getAttribute('data-k'); renderHome(); }; });
    var sm = document.getElementById('pSum'); if (sm) sm.onclick = function () { if (list.some(todo)) { HOME.todo = !HOME.todo; renderHome(); } };
    var sa = document.getElementById('pShowAll'); if (sa) sa.onclick = function () { HOME.todo = false; HOME.kind = ''; renderHome(); };
    var rl = document.getElementById('pReload'); if (rl) rl.onclick = function () { rl.textContent = '確かめています…'; rl.disabled = true; load(); };
    var orl = document.getElementById('pOffReload'); if (orl) orl.onclick = function () { orl.textContent = '読み込み中…'; orl.disabled = true; load(); };
    var ix = document.getElementById('pInstX'); if (ix) ix.onclick = function () { ls('kfrp.instTip', 1); var n = document.getElementById('pInst'); if (n) n.parentNode.removeChild(n); };
  }

  // ------------------------------------------------------------ 止める印（コーチのコメント・描画。src/marks.js と同じ決まり）
  // 「⏸ 止める」がオンなら、再生中に印の時刻を通ったら止まり、押すまで止まったまま。オフなら止まらない（コメントだけ一瞬出す）。
  // 最初はオン。切り替えたらこの端末が覚える。シークで飛び越えたときは止まらない。
  function stopOn() { return ls('kfrp.stop') !== '0'; }
  function shapesSvg(shapes, w, h) {
    var sw = Math.max(2, w * 0.007), out = '', f = function (n) { return Math.round(n * 10) / 10; };
    var px = function (s) { return { x1: s.x1 * w, y1: s.y1 * h, x2: s.x2 * w, y2: s.y2 * h }; };
    var rad = function (p) { return Math.sqrt((p.x2 - p.x1) * (p.x2 - p.x1) + (p.y2 - p.y1) * (p.y2 - p.y1)); };
    var spots = (shapes || []).filter(function (s) { return s.k === 'spot'; });
    if (spots.length) {
      out += '<defs><mask id="pspot"><rect x="0" y="0" width="' + w + '" height="' + h + '" fill="#fff"/>' +
        spots.map(function (s) { var p = px(s); return '<circle cx="' + f(p.x1) + '" cy="' + f(p.y1) + '" r="' + f(rad(p)) + '" fill="#000"/>'; }).join('') +
        '</mask></defs><rect x="0" y="0" width="' + w + '" height="' + h + '" fill="#000" opacity="0.6" mask="url(#pspot)"/>';
    }
    (shapes || []).forEach(function (s) {
      var p = px(s), c = esc(s.c || '#ffd400');
      if (s.k === 'spot') { out += '<circle cx="' + f(p.x1) + '" cy="' + f(p.y1) + '" r="' + f(rad(p)) + '" fill="none" stroke="' + c + '" stroke-width="' + f(sw * 0.5) + '"/>'; return; }
      if (s.k === 'circle') { out += '<circle cx="' + f(p.x1) + '" cy="' + f(p.y1) + '" r="' + f(rad(p)) + '" fill="none" stroke="' + c + '" stroke-width="' + f(sw) + '"/>'; return; }
      var ang = Math.atan2(p.y2 - p.y1, p.x2 - p.x1), hd = Math.max(sw * 3.2, w * 0.025);
      var bx = p.x2 - Math.cos(ang) * hd * 0.8, by = p.y2 - Math.sin(ang) * hd * 0.8;
      out += '<line x1="' + f(p.x1) + '" y1="' + f(p.y1) + '" x2="' + f(bx) + '" y2="' + f(by) + '" stroke="' + c + '" stroke-width="' + f(sw) + '" stroke-linecap="round"/>' +
        '<polygon points="' + f(p.x2) + ',' + f(p.y2) + ' ' + f(p.x2 - Math.cos(ang - 0.45) * hd) + ',' + f(p.y2 - Math.sin(ang - 0.45) * hd) + ' ' + f(p.x2 - Math.cos(ang + 0.45) * hd) + ',' + f(p.y2 - Math.sin(ang + 0.45) * hd) + '" fill="' + c + '"/>';
    });
    return out;
  }
  function markHide() { if (!P) return; clearTimeout(P.mkT); var o = document.getElementById('pMk'); if (o) { o.innerHTML = ''; o.style.display = 'none'; } }
  function markShow(m, stopped) {
    var o = document.getElementById('pMk'); if (!o) return;
    var v = P.v, w = v.videoWidth || 1600, h = v.videoHeight || 900;
    o.innerHTML = (stopped && m.shapes && m.shapes.length ? '<svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="xMidYMid meet" aria-hidden="true">' + shapesSvg(m.shapes, w, h) + '</svg>' : '') +
      (m.text ? '<div class="p-mk-t">' + esc(m.text) + '</div>' : '') +
      (stopped ? '<button class="p-mk-go" id="pMkGo">▶ 続ける</button>' : '');
    o.style.display = '';
    var g = document.getElementById('pMkGo'); if (g) g.onclick = function () { play(); };
    clearTimeout(P.mkT); if (!stopped) { var me = P; P.mkT = setTimeout(function () { if (P === me) markHide(); }, 2500); }
  }
  /** 再生中に、前に見た位置から今の位置までの間に印があれば止める */
  function markCheck() {
    var v = P.v, t = v.currentTime, prev = P.mkPrev, it = cur();
    P.mkPrev = t;
    if (v.paused || v.seeking || v.webkitDisplayingFullscreen || !(t > prev) || t - prev > 0.75 || !it.marks) return;
    for (var i = 0; i < it.marks.length; i++) {
      var m = it.marks[i];
      if (m.t > prev && m.t <= t) {
        if (stopOn()) { v.pause(); markShow(m, true); } else if (m.text) markShow(m, false);
        return;
      }
    }
  }
  function markStopBtn() {
    var b = document.getElementById('pStop'); if (!b) return;
    var it = cur(); b.style.display = it && it.marks && it.marks.length ? '' : 'none';
    var on = stopOn();
    b.className = 'p-stop' + (on ? ' on' : '');
    b.textContent = on ? '印で止める：オン' : '印で止める：オフ';
  }

  // ------------------------------------------------------------ 再生（1画面に1本）
  function openBundle(b) {
    var picked = PICKED_B === b.id; PICKED_B = '';
    markSeen('open:' + b.id);
    if (b.kind === 'book') { report('open', b.id, ''); openBook(b); return; }
    var game = b.kind === 'game'; // 選手サイトの試合映像は、見た記録を送らない
    if (!game) report('open', b.id, '');
    startPlayer({ title: b.title || 'まとめ', message: b.message || '', items: b.items, back: true, bid: game ? '' : b.id, rows: b.rows, kind: b.kind, touched: picked });
  }
  // ------------------------------------------------------------ プレーブック（文書。見出しを押すと開く・畳む。映像はその行の下で再生する）
  // 行の形は src/playersite.js bookDoc。「コーチだけ」の行は、公開用のファイルに最初から入っていない
  /** プレーの図を動かす部品は、図を開くときだけ読む（このページはふだん、ほかのファイルを読まない） */
  function loadPlay(cb) {
    var list = ['src/playcore.js', 'src/playdraw.js', 'src/playview.js'], i = 0;
    var ready = function () { return !!(window.KFRPlayCore && window.KFRPlayDraw && window.KFRPlayView); };
    (function next() {
      if (ready() || i >= list.length) return cb(ready());
      var s = document.createElement('script'); s.src = list[i++]; s.onload = next; s.onerror = function () { cb(false); };
      document.head.appendChild(s);
    })();
  }
  function openBook(b) {
    var doc = b.doc || [], by = {}, shut = {}, box = null, now = '', playing = null;
    b.items.forEach(function (x) { by[x.key] = x; });
    /** 映像1つ → 再生できるクリップの並び（準備中のものは外す） */
    var clipsOf = function (r) {
      var out = [];
      (r.m || []).forEach(function (k, i) { if (by[k]) out.push({ it: by[k], n: r.n ? r.n[i] : '' }); });
      return out;
    };
    var safeReel = function (r) {
      return !!(r && r.k === 'reel' && typeof r.embed === 'string' && typeof r.url === 'string' &&
        /^https:\/\/www\.instagram\.com\/(?:reel|p)\/[A-Za-z0-9_-]{5,40}\/embed\/$/.test(r.embed) &&
        /^https:\/\/www\.instagram\.com\/(?:reel|p)\/[A-Za-z0-9_-]{5,40}\/$/.test(r.url));
    };
    var reelKind = function (r) { return r && r.url && /\/p\//.test(r.url) ? 'Instagram 投稿' : 'Instagram リール'; };
    var refOf = function (id) { var p = id.split('.'), r = doc[+p[0]]; return p[1] === 'v' ? r : p[1] === 'l' ? r.links[+p[2]] : r.more[+p[2]]; };
    var mark = function (s) { return esc(s).replace(/[（(]未定[）)]/g, '<mark>$&</mark>'); };
    // 検索: w 言葉、hits 当たった行、at 今の行（hits の何番目か）、show 出す行（当たった行と、その上の見出し・親の行）、only 当たった行だけを出す
    var find = { w: [], hits: [], at: 0, show: {}, only: false };
    /** 文字の a〜b を、検索で当たった所に色を付けて出す */
    var piece = function (text, a, b, hits) {
      var h = '';
      hits.forEach(function (x) {
        var s = Math.max(x[0], a), e = Math.min(x[1], b); if (e <= s) return;
        h += mark(text.slice(a, s)) + '<span class="p-hit">' + esc(text.slice(s, e)) + '</span>'; a = e;
      });
      return h + mark(text.slice(a, b));
    };
    var OK_TC = { red: 1, orange: 1, gold: 1, green: 1, blue: 1, purple: 1, muted: 1 };
    var OK_BG = { yellow: 1, green: 1, blue: 1, pink: 1, orange: 1, purple: 1 };
    var styleCls = function (r) {
      var a = ['p-s'];
      if (r.b) a.push('p-b');
      if (r.u) a.push('p-u');
      if (r.c && OK_TC[r.c]) a.push('p-tc-' + r.c);
      if (r.bg && OK_BG[r.bg]) a.push('p-bg-' + r.bg);
      return a.join(' ');
    };
    var styledPiece = function (text, styles, a, b, hits) {
      if (!styles || !styles.length) return piece(text, a, b, hits);
      var h = '', i = a;
      styles.forEach(function (st) {
        var s = Math.max(st.s, i), e = Math.min(st.e, b);
        if (e <= s) return;
        h += piece(text, i, s, hits) + '<span class="' + styleCls(st) + '">' + piece(text, s, e, hits) + '</span>';
        i = e;
      });
      return h + piece(text, i, b, hits);
    };
    var hitsIn = function (text) { return find.w.length ? findIn(text, find.w).hits : []; };
    var strip = function (r, id) {
      var indCls = r.i ? ' i' + Math.min(2, Math.max(0, Math.round(r.i))) : '';
      var uCls = r._u >= 2 ? ' u' + r._u : '';
      if (r.k === 'play') return '<button class="p-dv' + uCls + indCls + '" data-v="' + id + '"><i>▶</i><span><b>' + esc(r.title || 'プレーの図') + '</b><small>プレーの図</small></span><em>' + (SEEN[r.m[0]] ? '✓' : '') + '</em></button>';
      if (r.k === 'reel') {
        if (!safeReel(r)) return '';
        return '<button class="p-dv p-dv-reel' + uCls + indCls + '" data-v="' + id + '"><i class="reel">▶</i><span><b>' + esc(r.title || reelKind(r)) + '</b><small>' + reelKind(r) + '</small></span><em></em></button>';
      }
      var l = clipsOf(r), left = l.filter(function (x) { return !SEEN[x.it.key]; }).length;
      return '<button class="p-dv' + uCls + indCls + '" data-v="' + id + '"' + (l.length ? '' : ' disabled') + '><i>' + (l.length ? '▶' : '…') + '</i><span><b>' + esc(r.title || '映像') + '</b>' +
        (!l.length ? '<small>映像を準備中です（しばらくしてから一覧の「最新を確認」を押してください）</small>' : r.k === 'playlist' ? '<small>プレイリスト ・ ' + l.length + '本</small>' : '') + '</span><em>' + (l.length && !left ? '✓' : '') + '</em></button>';
    };
    var body = function (r, i) {
      var at = 0, h = '', hits = hitsIn(r.text), sts = r.st || [];
      (r.links || []).forEach(function (l, n) {
        var ok = l.k === 'play' || safeReel(l) || clipsOf(l).length, t = styledPiece(r.text, sts, l.s, l.e, hits);
        h += styledPiece(r.text, sts, at, l.s, hits) + (ok ? '<a class="p-dl" role="button" tabindex="0" data-v="' + i + '.l.' + n + '">' + t + '</a>' : t); at = l.e;
      });
      return h + styledPiece(r.text, sts, at, r.text.length, hits);
    };
    /** i 行目の見出しの中身の終わり */
    var endOf = function (i) { var j = i + 1; while (j < doc.length && !(doc[j].t === 'h' && doc[j].lv <= doc[i].lv)) j++; return j; };
    /** i 行目の三角ボタンで畳める範囲の終わり（見出しは中身全体、本文は下の入れ子リスト・字下げ行） */
    var foldEndOf = function (i) {
      var r = doc[i];
      if (r.t === 'h') return endOf(i);
      if (r.t !== 'p') return i + 1;
      var ind = r.i || 0, j = i + 1, last = i + 1;
      while (j < doc.length && doc[j].t !== 'h') {
        if (doc[j].t === 'p') { if ((doc[j].i || 0) <= ind) break; last = j + 1; }
        else if (last > i + 1) last = j + 1;
        else break;
        j++;
      }
      return last;
    };
    var markHtml = function (r) { var m = r.lm || (r.li ? '\u2022' : ''); return m ? '<span class="p-lm">' + esc(m) + '</span>' : ''; };
    // 各行が属する見出しレベル（インデント・ガイド線に使う）
    var curLv = 0, under = doc.map(function (r) { if (r.t === 'h') { curLv = r.lv || 1; return 0; } return curLv; });
    var secs = sections(b.id, doc);
    var tocMode = false, findOpen = false;
    // 続けて入れた映像・図（1つでも。間に文章がなく字下げが同じ）は、たたんで1行にする（src/pbcore.js mediaRuns と同じ決まり）。押すと開く
    var runOf = {}, runs = {}, gopen = {};
    (function () {
      for (var i = 0; i < doc.length;) {
        if (doc[i].t !== 'v') { i++; continue; }
        var j = i + 1;
        while (j < doc.length && doc[j].t === 'v' && (doc[j].i || 0) === (doc[i].i || 0)) j++;
        if (j - i >= 1) { // 1つでもたたむ
          var play = 0, titles = [];
          for (var k = i; k < j; k++) { runOf[k] = i; if (doc[k].k === 'play') play++; if (doc[k].title) titles.push(doc[k].title); }
          runs[i] = { n: j - i, play: play, titles: titles };
        }
        i = j;
      }
    })();
    var runHtml = function (i) {
      var r = runs[i], lbl = [r.n - r.play ? '映像' + (r.n - r.play) + '本' : '', r.play ? '図' + r.play + '枚' : ''].filter(Boolean).join('・');
      var cls = (under[i] >= 2 ? ' u' + under[i] : '') + (doc[i].i ? ' i' + Math.min(2, Math.max(0, Math.round(doc[i].i))) : '');
      return '<button type="button" class="p-dv p-mgrp' + cls + '" data-mg="' + i + '" aria-expanded="false"><i>▸</i><b>' + esc(lbl) + '</b><small>' + esc(r.titles.slice(0, 3).join(' ・ ')) + (r.titles.length > 3 ? ' ほか' + (r.titles.length - 3) : '') + '</small></button>';
    };

    var heads = doc.map(function (r, i) { return { r: r, i: i }; }).filter(function (x) { return x.r.t === 'h' && x.r.lv <= 3; });
    app.innerHTML = '<div class="p-stick" id="dTop"><div class="p-top"><button class="back" id="pBack">‹ 一覧</button><div class="ttl">' + esc(b.title || 'プレーブック') + '</div>' +
      '<button class="back p-find-tog" id="dFindBtn" aria-label="検索" title="この中を検索">🔍</button></div>' +
      offlineBar() +
      (heads.length > 1 ? '<div class="p-modebar" id="dMode"><button data-m="doc" class="on">本文</button><button data-m="toc">目次</button></div>' : '') +
      '<div class="p-progwrap" id="dProg" style="display:none"><div class="p-prog-txt" id="dProgTxt"></div><div class="p-prog"><i id="dProgBar"></i></div></div>' +
      '<div class="p-find" id="dFindBox" style="display:none"><input type="text" id="dFind" placeholder="この中を検索" aria-label="この中を検索" enterkeyhint="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">' +
      '<span id="dFindN" aria-live="polite"></span><button id="dFindX" aria-label="検索をやめる">×</button><button id="dFindP" aria-label="前へ">▲</button><button id="dFindD" aria-label="次へ">▼</button></div></div>' + lineNote() +
      '<div class="p-toc p-toc-full" id="dToc" style="display:none"><div class="p-toc-h" id="dTocH">見出しをタップすると、その箇所へ移動します</div>' + heads.map(function (x) { return '<button class="t' + x.r.lv + '" data-to="' + x.i + '"><span>' + (x.r.lm ? esc(x.r.lm) + ' ' : '') + esc(x.r.text || '（名前のない見出し）') + '</span><em></em></button>'; }).join('') + '</div>' +
      '<div class="p-doc" id="dDoc"><div class="p-fnote" id="dFnote" style="display:none"><span></span><button></button></div>' + doc.map(function (r, i) {
        var u = under[i], has = foldEndOf(i) > i + 1;
        var fbtn = has ? '<button type="button" class="p-fold" data-fold="' + i + '" aria-label="開く・畳む"></button>' : '<span class="p-fold off"></span>';
        var uCls = u >= 2 ? ' u' + u : '';
        var c = r.t === 'v' ? strip(Object.assign({}, r, { _u: u }), i + '.v')
          : r.t === 'h' ? '<div class="p-dh h' + r.lv + '" data-h="' + i + '">' + fbtn + markHtml(r) + '<span class="p-ht">' + body(r, i) + '</span><em></em></div>'
          : '<div class="p-dp' + uCls + (r.i ? ' i' + r.i : '') + '">' + fbtn + markHtml(r) + '<span class="p-pt">' + (body(r, i) || '<br>') + '</span></div>';
        return '<div class="p-dr" id="dr' + i + '">' + (runs[i] ? runHtml(i) : '') + c + (r.more || []).map(function (m, n) { return strip(Object.assign({}, m, { _u: u }), i + '.m.' + n); }).join('') + '</div>';
      }).join('') + '</div><button class="p-unread" id="dUn" style="display:none"></button>';
    var $ = function (id) { return document.getElementById(id); };
    var closeVideo = function () { if (!box) return; if (playing) { playing.stop(); playing = null; } stopPlayer(); box.parentNode.removeChild(box); box = null; now = ''; unread(); };
    var ends = doc.map(function (r, i) { return foldEndOf(i); });
    var filtering = function () { return find.w.length > 0 && find.only; };
    /** i 行目が見えるように、上の見出しと親の行を開く。self: i 行目の中身も開く */
    var reveal = function (i, self) {
      for (var k = 0; k <= i; k++) if (ends[k] > i && shut[k] && (k < i || self)) { delete shut[k]; }
      if (runOf[i] != null) gopen[runOf[i]] = 1;
    };
    /** 開いている見出し・入れ子リストに合わせて、行を出す・隠す */
    var draw = function () {
      var hide = 0;
      doc.forEach(function (r, i) {
        var el = $('dr' + i), only = filtering(), off = only ? !find.show[i] : i < hide, has = ends[i] > i + 1, closed = shut[i];
        if (only) { closed = true; for (var k = i + 1; k < ends[i] && closed; k++) if (find.show[k]) closed = false; }
        var mg = runOf[i] != null && !only ? runOf[i] : null, mgShut = mg != null && !gopen[mg];
        if (mgShut && i !== mg) off = true; // たたんだまとまりは、最初の行の「▸ 映像2本・図1枚」だけ出す
        el.style.display = off ? 'none' : '';
        el.classList.toggle('mg-shut', mgShut && i === mg);
        if (i === mg) { var gb = el.querySelector('[data-mg]'); if (gb) { gb.firstChild.textContent = mgShut ? '\u25b8' : '\u25be'; gb.setAttribute('aria-expanded', mgShut ? 'false' : 'true'); } }
        if (mgShut && box && box.parentNode === el) closeVideo();
        if (off && box && box.parentNode === el) closeVideo();
        var fb = el.querySelector('[data-fold]');
        if (fb) {
          fb.textContent = !has ? '' : closed ? '\u25b8' : '\u25be';
          fb.setAttribute('aria-expanded', has && !closed ? 'true' : 'false');
        }
        if (!only && has && shut[i] && !off) hide = Math.max(hide, ends[i]);
      });
      marks();
    };
    /** 見出しの右の印と進捗バー */
    var marks = function () {
      var put = function (em, i, open) {
        var end = endOf(i), own = null, left = 0, n = 0;
        secs.forEach(function (s) { if (s.i < i || s.i >= end) return; if (s.i === i) own = s; n++; if (!secSeen(s)) left++; });
        var ok = n && (open && own ? secSeen(own) : !left);
        em.className = ok ? 'ok' : ''; em.textContent = ok ? '✓' : n && !open && n > 1 ? '残り' + left : '';
      };
      Array.prototype.forEach.call(app.querySelectorAll('[data-h]'), function (el) { var i = +el.getAttribute('data-h'); put(el.lastChild, i, !shut[i]); });
      Array.prototype.forEach.call(app.querySelectorAll('[data-to]'), function (el) { put(el.lastChild, +el.getAttribute('data-to'), false); });
      var pg = $('dProg'), bar = $('dProgBar'), txt = $('dProgTxt'), tocH = $('dTocH');
      if (pg && bar && secs.length) {
        var doneN = secs.filter(secSeen).length;
        var pct = Math.round((doneN / secs.length) * 100);
        pg.style.display = '';
        bar.style.width = pct + '%';
        if (txt) txt.textContent = doneN >= secs.length ? 'すべて確認済み ✓（' + secs.length + '項目）' : '確認済み ' + doneN + ' / ' + secs.length + '項目（' + pct + '%）';
        if (tocH) tocH.textContent = '確認済み ' + doneN + ' / ' + secs.length + '項目 ・ 見出しをタップすると移動します';
      }
      unread();
    };
    /** 「未確認へ」のボタン（映像・目次・検索を開いている間は出さない） */
    var unread = function () {
      var b = $('dUn'); if (!b) return;
      var n = secs.filter(function (s) { return !secSeen(s); }).length;
      b.style.display = n && !box && !find.w.length && !tocMode ? '' : 'none';
      b.textContent = '未確認へ（' + n + '）';
    };
    var went = { i: -2, y: -1 };
    var goUnread = function () {
      var line = $('dTop').offsetHeight + 12, here = -2;
      doc.forEach(function (r, i) { var q = $('dr' + i).getBoundingClientRect(); if (q.height && q.top <= line) here = i; });
      if (Math.abs(window.pageYOffset - went.y) < 2) here = Math.max(here, went.i);
      var l = secs.filter(function (s) { return !secSeen(s); }), s = l.filter(function (x) { return x.i > here; })[0] || l[0]; if (!s) return;
      var i = Math.max(0, s.i);
      reveal(i, true); draw(); goTo($('dr' + i)); went = { i: s.i, y: window.pageYOffset };
    };
    /** 文章だけの項目: 中を開いて続けて3秒画面に出たら確認済み（映像再生中や目次表示中は数えない） */
    var shownFor = {}, last = Date.now(), page = $('dDoc');
    var onScreen = function (s) {
      var top = $('dTop').offsetHeight, bottom = window.innerHeight, from = s.i + 1, to = from;
      while (to < doc.length && doc[to].t !== 'h') to++;
      var body = doc.slice(from, to).some(function (r) { return (r.text || '').trim() || (r.t === 'v' && r.k === 'reel'); });
      if (!body) { from = s.i; to = s.i + 1; }
      for (var i = from; i < to; i++) {
        if (body && !(doc[i].text || '').trim() && !(doc[i].t === 'v' && doc[i].k === 'reel')) continue;
        var q = $('dr' + i).getBoundingClientRect();
        if (q.height && Math.min(q.bottom, bottom) - Math.max(q.top, top) >= Math.min(q.height, (bottom - top) / 3) - 1) return true;
      }
      return false;
    };
    var watch = setInterval(function () {
      if ($('dDoc') !== page) { clearInterval(watch); return; }
      var now2 = Date.now(), d = Math.min(1000, now2 - last), hit = false; last = now2;
      if (filtering() || box || tocMode) { shownFor = {}; return; }
      secs.forEach(function (s) {
        if (s.video || READ[s.keys[0]]) return;
        shownFor[s.id] = !document.hidden && onScreen(s) ? (shownFor[s.id] || 0) + d : 0;
        if (shownFor[s.id] >= 3000 && markRead(b.id, s.keys[0])) hit = true;
      });
      if (hit) marks();
    }, 500);
    /** 画面の上の帯に隠れない所まで動かす */
    var goTo = function (el, pad) { window.scrollTo(0, el.getBoundingClientRect().top + window.pageYOffset - $('dTop').offsetHeight - (pad || 6)); };
    // ---- 検索
    var setFindOpen = function (open) {
      findOpen = !!open;
      $('dFindBox').style.display = findOpen ? '' : 'none';
      $('dFindBtn').classList.toggle('on', findOpen);
      if (findOpen) {
        if (tocMode) setToc(false);
        setTimeout(function () { var f = $('dFind'); if (f) f.focus(); }, 30);
      } else if ($('dFind').value) {
        $('dFind').value = ''; search('');
      }
    };
    var findBar = function () {
      var n = find.hits.length, on = find.w.length > 0, note = $('dFnote');
      $('dFindN').textContent = !on ? '' : n ? (find.at + 1) + ' / ' + n : '0件';
      $('dFindX').style.display = '';
      $('dFindP').style.display = $('dFindD').style.display = on ? '' : 'none';
      $('dFindP').disabled = $('dFindD').disabled = !n;
      note.style.display = on ? '' : 'none';
      note.firstChild.textContent = !n ? '見つかりませんでした。別の言葉で探してください' : find.only ? '該当箇所だけ表示しています' : '全文を表示しています';
      note.lastChild.style.display = n ? '' : 'none';
      note.lastChild.textContent = find.only ? '前後も表示' : '該当箇所だけ表示';
      doc.forEach(function (r, i) { $('dr' + i).classList.toggle('now', !!(n && find.hits[find.at] === i)); });
    };
    /** 今の行（at）を画面に出す。畳んだ見出し・リストの中なら開く */
    var showHit = function () {
      var i = find.hits[find.at]; if (i == null) return;
      if (!find.only) reveal(i, false);
      draw(); findBar(); goTo($('dr' + i), 110); // 上の行も少し見せる
    };
    /** 行の文字を書き直す（色を付ける・消す） */
    var repaint = function (i) {
      var r = doc[i], el = $('dr' + i), t = el.querySelector('.p-ht, .p-pt');
      if (t) t.innerHTML = body(r, i) || (r.t === 'p' ? '<br>' : '');
      Array.prototype.forEach.call(el.querySelectorAll('.p-dv[data-v]'), function (x) {
        var name = refOf(x.getAttribute('data-v')).title || '映像'; x.querySelector('b').innerHTML = piece(name, 0, name.length, hitsIn(name));
      });
    };
    var search = function (q) {
      var w = findWords(q), old = find, back = old.hits[old.at];
      if (w.join(' ') === old.w.join(' ')) { findBar(); return; }
      find = { w: w, hits: [], at: 0, show: {}, only: w.length > 0 && (!old.w.length || old.only) };
      if (w.length) doc.forEach(function (r, i) {
        var texts = [r.t === 'v' ? r.title : r.text].concat((r.more || []).map(function (m) { return m.title; }));
        var got = texts.map(function (t) { return findIn(t, w).got; });
        if (!w.every(function (_, n) { return got.some(function (g) { return g[n]; }); })) return;
        find.hits.push(i); find.show[i] = 1;
        for (var k = 0; k < i; k++) if (ends[k] > i) find.show[k] = 1;
      });
      old.hits.concat(find.hits.filter(function (i) { return old.hits.indexOf(i) < 0; })).forEach(repaint);
      if (!w.length && back != null) reveal(back, false); // 検索をやめても、見ていた行の所に残る
      draw(); findBar();
      if (!w.length) { if (back != null) goTo($('dr' + back), 110); } else if (find.only) window.scrollTo(0, 0); else showHit();
    };
    var step = function (d) { var n = find.hits.length; if (!n) return; find.at = (find.at + d + n) % n; showHit(); };
    $('dFindBtn').onclick = function () { setFindOpen(!findOpen); };
    $('dFind').oninput = function () { search($('dFind').value); };
    $('dFind').onkeydown = function (e) { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { $('dFind').blur(); showHit(); } };
    $('dFindX').onclick = function () { if ($('dFind').value) { $('dFind').value = ''; search(''); } else setFindOpen(false); };
    $('dFindP').onclick = function () { step(-1); };
    $('dFindD').onclick = function () { step(1); };
    $('dFnote').lastChild.onclick = function () { find.only = !find.only; showHit(); };
    $('dUn').onclick = goUnread;
    var openVideo = function (id) {
      var same = now === id; closeVideo(); if (same) return;
      var r = refOf(id), el = $('dr' + id.split('.')[0]);
      if (r && r.k === 'reel') {
        if (!safeReel(r)) return;
        box = document.createElement('div'); box.className = 'p-dbox'; el.appendChild(box); now = id;
        box.innerHTML = '<div class="p-top"><button class="back" id="pClose">× 閉じる</button><div class="ttl">' + esc(r.title || reelKind(r)) + '</div><a class="back p-ext" href="' + esc(r.url) + '" target="_blank" rel="noopener noreferrer">Instagram ↗</a></div>' +
          '<div class="p-reel"><iframe src="' + esc(r.embed) + '" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen loading="lazy" title="' + reelKind(r) + '"></iframe></div>' +
          (r.note ? '<div class="p-point"><div class="lbl">コーチのひとこと</div><div class="nt">' + esc(r.note) + '</div></div>' : '') +
          '<button class="p-dbox-close" id="pCloseBot">× 映像を閉じる</button>';
        $('pClose').onclick = $('pCloseBot').onclick = closeVideo;
        unread();
        var ar = box.getBoundingClientRect(); if (ar.top + 300 > window.innerHeight || ar.top < 60) goTo(el);
        return;
      }
      if (r && r.k === 'play') {
        box = document.createElement('div'); box.className = 'p-dbox'; el.appendChild(box); now = id;
        box.innerHTML = '<div class="p-top"><button class="back" id="pClose">× 閉じる</button><div class="ttl">' + esc(r.title || 'プレーの図') + '</div></div><div class="p-play"><p class="p-play-msg">図を読み込んでいます…</p></div><button class="p-dbox-close" id="pCloseBot">× 閉じる</button>';
        $('pClose').onclick = $('pCloseBot').onclick = closeVideo;
        var mine = box;
        loadPlay(function (ok) {
          if (box !== mine) return; // 読み込んでいる間に閉じた
          var host = mine.querySelector('.p-play');
          if (!ok) { host.firstChild.textContent = '図を開けませんでした。通信を確かめるか、スマホのブラウザを新しくしてください'; return; }
          playing = window.KFRPlayView.make(window.KFRPlayCore, window.KFRPlayDraw, r.board, { onEnd: function () {
            markRead(b.id, r.m[0]);
            Array.prototype.forEach.call(app.querySelectorAll('.p-dv[data-v]'), function (x) { var rf = refOf(x.getAttribute('data-v')); if (rf && rf.k === 'play' && SEEN[rf.m[0]]) x.lastChild.textContent = '✓'; });
            marks();
          } });
          host.innerHTML = ''; host.appendChild(playing.el); playing.play();
        });
        unread();
        var pr = box.getBoundingClientRect(); if (pr.top + 300 > window.innerHeight || pr.top < 60) goTo(el);
        return;
      }
      var l = clipsOf(r), rows = []; if (!l.length) return;
      var items = l.map(function (x, i) {
        if (r.n && (!i || l[i - 1].n !== x.n)) rows.push({ name: x.n });
        return Object.assign({}, x.it, { r: rows.length - 1 });
      });
      box = document.createElement('div'); box.className = 'p-dbox'; el.appendChild(box); now = id;
      startPlayer({ title: r.title || '映像', message: '', items: items, back: false, bid: b.id, rows: rows, kind: r.k, close: closeVideo, seen: function () {
        Array.prototype.forEach.call(app.querySelectorAll('.p-dv[data-v]'), function (x) {
          var rf = refOf(x.getAttribute('data-v')); if (!rf || rf.k === 'reel' || rf.k === 'play') return;
          var c = clipsOf(rf); x.lastChild.textContent = c.length && c.every(function (y) { return SEEN[y.it.key]; }) ? '✓' : '';
        });
        marks();
      } }, box);
      var bot = document.createElement('button'); bot.className = 'p-dbox-close'; bot.textContent = '× 映像を閉じる'; bot.onclick = closeVideo; box.appendChild(bot);
      unread();
      P.touched = true; // 選手が押して始めた
      var a = box.getBoundingClientRect(); if (a.top + 300 > window.innerHeight || a.top < 60) goTo(el);
    };
    $('pBack').onclick = function () { setHash({}); };
    var docY = 0;
    var setToc = function (open) {
      if (open && !tocMode) docY = window.scrollY;
      var back = !open && tocMode;
      tocMode = !!open;
      if (P) { P.hidden = tocMode; if (tocMode && P.v) P.v.pause(); }
      if (tocMode && playing) playing.stop();
      $('dToc').style.display = tocMode ? '' : 'none';
      $('dDoc').style.display = tocMode ? 'none' : '';
      if (tocMode && findOpen) setFindOpen(false);
      var md = $('dMode');
      if (md) Array.prototype.forEach.call(md.querySelectorAll('[data-m]'), function (btn) { btn.classList.toggle('on', (btn.getAttribute('data-m') === 'toc') === tocMode); });
      if (tocMode) window.scrollTo(0, 0); else if (back) window.scrollTo(0, docY);
      unread();
    };
    if ($('dMode')) $('dMode').onclick = function (e) {
      var m = e.target.closest('[data-m]'); if (!m) return;
      setToc(m.getAttribute('data-m') === 'toc');
    };
    $('dToc').onclick = function (e) {
      var t = e.target.closest('[data-to]'); if (!t) return;
      var i = +t.getAttribute('data-to');
      reveal(i, true); find.only = false;
      setToc(false); draw(); findBar(); goTo($('dr' + i));
    };
    $('dDoc').onclick = function (e) {
      if (box && box.contains(e.target)) return;
      var f = e.target.closest('[data-fold]');
      var only = filtering() && !e.target.closest('[data-v]') && (f || e.target.closest('[data-h]'));
      if (only) {
        var oi = +(only.getAttribute('data-fold') || only.getAttribute('data-h')), oh = find.hits.indexOf(oi);
        find.only = false; if (oh >= 0) find.at = oh;
        reveal(oi, true); draw(); findBar(); goTo($('dr' + oi));
        return;
      }
      var mgb = e.target.closest('[data-mg]');
      if (mgb) {
        var gi = +mgb.getAttribute('data-mg');
        if (gopen[gi]) { delete gopen[gi]; draw(); return; }
        gopen[gi] = 1; draw();
        // 1つだけのまとまりは、開くと同時に再生する（押す回数を増やさない）
        if (runs[gi] && runs[gi].n === 1) { var one = $('dr' + gi) && $('dr' + gi).querySelector('[data-v]'); if (one) openVideo(one.getAttribute('data-v')); }
        return;
      }
      if (f) {
        var fi = +f.getAttribute('data-fold'); if (foldEndOf(fi) === fi + 1) return;
        if (shut[fi]) delete shut[fi]; else shut[fi] = 1;
        draw();
        return;
      }
      var v = e.target.closest('[data-v]'), h = e.target.closest('[data-h]');
      if (v) { openVideo(v.getAttribute('data-v')); return; }
      if (!h) return;
      var i = +h.getAttribute('data-h'); if (foldEndOf(i) === i + 1) return;
      if (shut[i]) delete shut[i]; else shut[i] = 1;
      draw();
    };
    bindLineNote(); syncOfflineBar(); draw(); findBar(); window.scrollTo(0, 0);
  }
  function openTest() {
    startPlayer({ title: '再生テスト', message: '', items: [{ key: 'test', kind: 'game', title: 'テスト用の映像', note: '', src: H.v, s: 0, e: null }], back: false, diag: true });
  }

  /** box: 映像を出す場所（なければ画面全体）。o.close: 文書の中で開いたときの「閉じる」 */
  function isSafeReel(it) {
    return !!(it && it.kind === 'reel' && typeof it.embed === 'string' && typeof it.url === 'string' &&
      /^https:\/\/www\.instagram\.com\/(?:reel|p)\/[A-Za-z0-9_-]{5,40}\/embed\/$/.test(it.embed) &&
      /^https:\/\/www\.instagram\.com\/(?:reel|p)\/[A-Za-z0-9_-]{5,40}\/$/.test(it.url));
  }
  function startPlayer(o, box) {
    var rate = +(ls('kfrp.rate') || 1); if (SPEEDS.indexOf(rate) < 0) rate = 1;
    var stepSec = o.kind === 'game' ? 10 : 3;
    P = { o: o, items: o.items, i: 0, rate: rate, loop: false, src: '', raf: 0, waitT: 0, reelT: 0, started: false, log: [], t0: Date.now(), mkPrev: 0, mkT: 0, sent: {}, touched: !!o.touched, held: false, covPrev: null, pend: null, posOk: false, posAt: 0 };
    (box || app).innerHTML =
      '<div class="p-top">' + (o.close ? '<button class="back" id="pClose">× 閉じる</button>' : '') + (o.back ? '<button class="back" id="pBack">‹ 一覧</button>' : '') + '<div class="ttl">' + esc(o.title) + '</div><span class="p-seen-chip" id="pSeenChip" style="display:none">✓ 確認済み</span><div class="cnt" id="pCnt"></div></div>' +
      (o.close ? '' : offlineBar() + lineNote()) +
      '<div class="p-stage"><video id="pv" playsinline webkit-playsinline preload="metadata"></video><div class="p-reel p-reel-in" id="pReelBox" style="display:none"><iframe id="pReelFrame" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen loading="lazy" title="Instagram"></iframe><div class="p-reel-act"><a class="p-btn" id="pReelLink" target="_blank" rel="noopener noreferrer">Instagram で開く ↗</a></div></div><div class="p-mk" id="pMk" style="display:none"></div><button class="p-stop" id="pStop" style="display:none">印で止める</button><div class="p-cover" id="pCover"><button id="pBig" aria-label="再生">▶</button></div><div class="p-vc"><button id="pSound"></button><button id="pFull">⛶ 全画面</button></div><div class="p-flash" id="pFlash" style="display:none"></div></div>' +
      '<div class="p-cont" id="pCont" style="display:none"></div>' +
      '<div class="p-point" id="pPoint"><div class="lbl" id="pLbl">コーチのひとこと</div><div class="it" id="pTitle"></div><div class="nt" id="pNote"></div></div>' +
      '<div class="p-bar"><input type="range" id="pSeek" min="0" max="1" step="0.05" value="0"><div class="p-time"><span id="pNow">0:00</span><span id="pLen">0:00</span></div></div>' +
      '<div class="p-ctl' + (o.kind === 'game' && o.items.length < 2 ? ' one' : '') + '"><button id="pPrev" aria-label="前へ">⏮</button><button id="pBack3">↺ ' + stepSec + '秒</button><button class="main" id="pPlay" aria-label="再生・停止">▶</button><button id="pFwd3">' + stepSec + '秒 ↻</button><button id="pLoop">ループ</button><button id="pNext" aria-label="次へ">⏭</button></div>' +
      '<div class="p-speed" id="pSpeed">' + SPEEDS.map(function (s) { return '<button data-r="' + s + '">' + s + '×</button>'; }).join('') + '</div>' +
      (!ls('kfrp.vidHint') && !o.diag ? '<div class="p-vhint" id="pVhint"><span>真ん中タップで再生/停止・左右2回タップで' + stepSec + '秒移動</span><button id="pVhintX" aria-label="閉じる">×</button></div>' : '') +
      (o.message ? '<div class="p-msgbox">' + esc(o.message) + '</div>' : '') +
      '<div id="pEnd"></div>' +
      (o.diag ? '<div class="p-diag" id="pDiag"></div>' : '') +
      (o.close ? '' : '<div class="p-foot">' + meLine() + '</div>') +
      '<div class="p-items"' + (o.kind === 'game' || (o.close && o.items.length < 2) ? ' style="display:none"' : '') + '><div class="h"><span id="pItemsH">' + (o.kind === 'playlist' ? 'このプレイリスト' : 'このまとめ') + '（' + o.items.length + '本）</span><button class="p-un" id="pUn" style="display:none"></button></div><div id="pItems"></div></div>';
    var v = P.v = document.getElementById('pv');
    var $ = function (id) { return document.getElementById(id); };
    if (!o.close) { syncOfflineBar(); bindLineNote(); }
    if (o.back) $('pBack').onclick = function () { setHash({}); };
    if (o.close) $('pClose').onclick = o.close;
    var rlLink = $('pReelLink');
    if (rlLink) rlLink.onclick = function () { if (P) { var it = cur(); P.touched = true; if (isSafeReel(it)) { clipDone(it); markSeen(it.key); renderItems(); } } };
    $('pBig').onclick = function () { play(); };
    $('pSound').onclick = function () { SOUND = v.muted; v.muted = !SOUND; soundBtn(); };
    $('pFull').onclick = function () { fullscreen(); };
    v.muted = !SOUND; soundBtn();
    v.addEventListener('volumechange', function () { if (P && P.v === v) soundBtn(); });
    $('pPlay').onclick = function () { if (v.paused) play(); else v.pause(); };
    $('pBack3').onclick = function () { jump(-stepSec); };
    $('pUn').onclick = goUnseen;
    $('pFwd3').onclick = function () { jump(stepSec); };
    var vhx = $('pVhintX'); if (vhx) vhx.onclick = function () { ls('kfrp.vidHint', 1); var vh = $('pVhint'); if (vh) vh.parentNode.removeChild(vh); };
    if (!o.close) bindMe();
    v.onclick = function (e) { // 映像の真ん中を触ると再生・停止（左右は、2回続けて触ると移動）
      var q = v.getBoundingClientRect(), x = (e.clientX - q.left) / q.width;
      if (x < 0.4 || x > 0.6) return;
      if (v.paused) play(); else v.pause();
    };
    doubleTap($('pFlash').parentNode, stepSec);
    $('pPrev').onclick = function () { P.pend = null; if (v.currentTime - cur().s > 2 || P.i === 0) v.currentTime = cur().s; else setItem(P.i - 1, true); };
    $('pNext').onclick = function () { if (P.i < P.items.length - 1) setItem(P.i + 1, true); };
    $('pLoop').onclick = function () { P.loop = !P.loop; $('pLoop').classList.toggle('on', P.loop); };
    $('pStop').onclick = function () { ls('kfrp.stop', stopOn() ? '0' : '1'); markStopBtn(); if (!stopOn() && !v.paused) markHide(); };
    $('pSpeed').onclick = function (e) { var b = e.target.closest('[data-r]'); if (!b) return; P.rate = +b.getAttribute('data-r'); ls('kfrp.rate', P.rate); applyRate(); };
    var seek = $('pSeek'); P.dragging = false;
    seek.oninput = function () { P.dragging = true; P.pend = null; v.currentTime = +seek.value; showTime(); };
    seek.onchange = function () { P.dragging = false; };
    $('pItems').onclick = function (e) { var b = e.target.closest('[data-i]'); if (b) setItem(+b.getAttribute('data-i'), true); };
    var me = P; // 一覧に戻った後に、前の映像の知らせで画面を書き換えないように
    ['loadstart', 'loadedmetadata', 'canplay', 'playing', 'pause', 'waiting', 'stalled', 'seeking', 'seeked', 'ended', 'error'].forEach(function (ev) {
      v.addEventListener(ev, function () { if (P === me) onEvent(ev); });
    });
    v.addEventListener('timeupdate', function () { if (P === me) tick(); });
    applyRate();
    setItem(0, !document.hidden && autoplayOk()); // 開いたら先頭を再生する
  }
  /** 3秒戻す・送る */
  function jump(d) {
    var v = P.v, it = cur(), from = P.pend != null ? P.pend : v.currentTime; P.pend = null;
    if (!P.held) P.ended = false;
    v.currentTime = jumpTo(from, d, it.skip, it.s || 0, endOf(it));
    showTime();
  }
  /** 映像の左・右を続けて2回触ると、stepSec 秒戻す・送る。ボタン（止める・続ける・▶・音・全画面）の上と、真ん中では何もしない */
  function doubleTap(stage, stepSec) {
    var sec = stepSec || 3;
    var down = null, prev = null, hideT = 0;
    stage.addEventListener('touchstart', function (e) {
      var t = e.touches[0]; down = e.touches.length === 1 && !e.target.closest('button') ? { x: t.clientX, y: t.clientY, at: Date.now() } : null;
      if (!down) prev = null;
    });
    stage.addEventListener('touchcancel', function () { down = prev = null; });
    stage.addEventListener('touchend', function (e) {
      var t = e.changedTouches[0], a = down, q = stage.getBoundingClientRect(); down = null;
      if (!a || e.touches.length || Date.now() - a.at > 300 || Math.abs(t.clientX - a.x) > 12 || Math.abs(t.clientY - a.y) > 12) { prev = null; return; } // 長押し・なぞった・2本指
      var x = (t.clientX - q.left) / q.width, side = x < 0.4 ? -1 : x > 0.6 ? 1 : 0;
      if (!side || !prev || prev.side !== side || Date.now() - prev.at > 350) { prev = { side: side, at: Date.now() }; return; }
      prev = null;
      if (!P || P.v.parentNode !== stage || P.v.readyState < 1) return;
      if (e.cancelable) e.preventDefault(); // 画面の拡大をさせない
      P.touched = true; jump(sec * side);
      var f = document.getElementById('pFlash'); f.textContent = side < 0 ? '↺' + sec + '秒' : sec + '秒↻'; f.className = 'p-flash ' + (side < 0 ? 'l' : 'r'); f.style.display = '';
      clearTimeout(hideT); hideT = setTimeout(function () { f.style.display = 'none'; }, 600);
    });
  }
  // 試合映像の続きから（選手サイトだけ。この端末に覚える。記録は送らない）
  function keepsPos() { return isSite() && cur().kind === 'game'; }
  function savePos() {
    if (!P || !P.posOk || P.pend != null || !keepsPos()) return;
    var it = cur(), t = P.v.currentTime, all = ls('kfrp.pos') || {};
    P.posAt = t;
    if (resumeAt(t, it.skip, endOf(it))) all[it.key] = Math.round(t * 10) / 10; else delete all[it.key];
    ls('kfrp.pos', all);
  }
  function contNote(t) {
    var c = document.getElementById('pCont'); c.style.display = t ? '' : 'none'; if (!t) return;
    c.innerHTML = '<span>前回の続き（' + fmt(t) + '）から</span><button>最初から見る</button>';
    c.lastChild.onclick = function () { P.pend = null; P.ended = false; P.v.currentTime = cur().s || 0; contNote(0); play(); };
  }
  /** 今のクリップより後ろ（なければ先頭から）の、まだ見ていないクリップ。なければ -1 */
  function nextUnseen() {
    var n = P.items.length;
    for (var k = 1; k < n; k++) if (!SEEN[P.items[(P.i + k) % n].key]) return (P.i + k) % n;
    return -1;
  }
  function goUnseen() { var i = nextUnseen(); if (i >= 0) setItem(i, true); }
  /** 省データと分かる端末では、自動で始めない */
  function autoplayOk() { return !(navigator.connection && navigator.connection.saveData); }
  function soundBtn() {
    var b = document.getElementById('pSound'); if (!b || !P || !P.v) return;
    b.textContent = P.v.muted ? '🔇 音を出す' : '🔊 音を消す';
    b.className = P.v.muted ? 'on' : '';
  }
  /** 全画面（手で押したときだけ）。iPhone は映像だけの全画面になる */
  function fullscreen() {
    var d = document, v = P.v, stage = v.parentNode;
    if (d.fullscreenElement || d.webkitFullscreenElement) { (d.exitFullscreen || d.webkitExitFullscreen).call(d); return; }
    var fallback = function () { if (v.webkitEnterFullscreen) { try { v.webkitEnterFullscreen(); } catch (_) {} } };
    if (stage.requestFullscreen) { var pr = stage.requestFullscreen(); if (pr && pr.catch) pr.catch(fallback); }
    else if (stage.webkitRequestFullscreen) stage.webkitRequestFullscreen();
    else fallback();
  }
  function stopPlayer() {
    if (!P) return;
    savePos();
    var v = P.v, rf = document.getElementById('pReelFrame');
    cancelAnimationFrame(P.raf); clearTimeout(P.waitT); clearTimeout(P.dogT); clearTimeout(P.stallT); clearTimeout(P.reelT); P = null;
    if (rf) rf.removeAttribute('src');
    try { v.pause(); v.removeAttribute('src'); v.load(); } catch (_) {}
  }
  function cur() { return P.items[P.i]; }
  function endOf(it) { return it.e != null ? it.e : (P.v.duration || 0); }
  function applyRate() {
    P.v.playbackRate = P.rate; P.v.defaultPlaybackRate = P.rate;
    Array.prototype.forEach.call(document.querySelectorAll('#pSpeed [data-r]'), function (b) { b.classList.toggle('on', +b.getAttribute('data-r') === P.rate); });
  }
  function play() {
    if (P.hidden) return; // プレーブックの目次を見ている間は、読み込みが終わっても始めない
    var me = P, v = P.v;
    if (P.held) { P.held = false; P.ended = false; delete COV[cur().key]; v.currentTime = cur().s || 0; contNote(0); } // 触る前に1本終わっていた: 最初から見る
    var pr = v.play();
    if (pr && pr.catch) pr.catch(function (e) {
      diag('再生を始められません: ' + (e && e.name));
      if (P !== me || (e && e.name === 'AbortError') || v.error) return; // 読み込みの失敗は error の知らせで出す
      if (!v.muted && e && e.name === 'NotAllowedError') { v.muted = true; soundBtn(); play(); return; }
      showCover('play');
    });
  }
  /**
   * 映像が読み込めないとき、同じ映像を少しだけ読んで Google の答えを確かめ、理由を出す
   * （iPhone は映像を断られてもエラーを出さず「読み込み中」のままになることがあるため、15秒で確かめる）
   */
  function probe(src) {
    var me = P;
    fetch(mediaUrl(src), { headers: { Range: 'bytes=0-0' }, cache: 'no-store' }).then(function (r) {
      return r.ok ? { status: r.status, ok: true } : readFail(r);
    }, function () { return { status: 'net', reason: '' }; }).then(function (f) {
      if (P !== me || P.src !== src || P.v.readyState >= 1) return;
      diag('確かめ: ' + (f.ok ? 'HTTP ' + f.status + '（Google は答えている）' : explain(f).code));
      showCover('error', f.ok ? { title: '映像を読み込めません', body: 'この端末では再生できない形かもしれません。別のブラウザか端末で試してください。', code: '理由: 映像は届くが再生できない（HTTP ' + f.status + '）' } : explain(f));
    });
  }
  function showCover(kind, why) {
    var c = document.getElementById('pCover'); if (!c) return;
    var stage = c.parentNode;
    if (stage) stage.classList.toggle('has-err', kind === 'error');
    c.style.display = kind ? '' : 'none';
    c.innerHTML = kind === 'wait' ? '<div class="p-wait">読み込み中…</div>'
      : kind === 'error' ? '<div class="p-wait"><b>' + esc((why && why.title) || '映像を読み込めません') + '</b><br>' + esc((why && why.body) || '') +
        '<br><button class="p-btn red" id="pRetry">もう一度</button>' + (why && why.code ? '<div class="p-code">' + esc(why.code) + '</div>' : '') + '</div>'
      : '<button id="pBig" aria-label="再生">▶</button>';
    var b = document.getElementById('pBig'); if (b) b.onclick = function () { play(); };
    var r = document.getElementById('pRetry'); if (r) r.onclick = function () { var it = cur(); P.src = ''; setItem(P.i, true, it); };
  }
  function setItem(i, autoplay) {
    var it = P.items[i]; if (!it) return;
    P.i = i; P.ended = false; P.held = false; P.covPrev = null;
    clearTimeout(P.reelT);
    document.getElementById('pEnd').innerHTML = '';
    document.getElementById('pTitle').textContent = it.title || '';
    document.getElementById('pNote').textContent = it.note || '';
    document.getElementById('pPoint').style.display = it.title || it.note ? '' : 'none';
    document.getElementById('pLbl').style.display = it.note ? '' : 'none';
    markHide(); markStopBtn();
    document.getElementById('pCnt').textContent = (i + 1) + ' / ' + P.items.length;
    document.getElementById('pPrev').disabled = false;
    document.getElementById('pNext').disabled = i >= P.items.length - 1;
    renderItems();
    var v = P.v, rbox = document.getElementById('pReelBox'), rf = document.getElementById('pReelFrame'), rlink = document.getElementById('pReelLink');
    var bar = document.querySelector('.p-bar'), spd = document.getElementById('pSpeed'), vc = document.querySelector('.p-vc'), vh = document.getElementById('pVhint');
    var isReel = isSafeReel(it);
    ['pBack3', 'pPlay', 'pFwd3', 'pLoop'].forEach(function (id) { var x = document.getElementById(id); if (x) x.style.display = isReel ? 'none' : ''; });
    if (bar) bar.style.display = isReel ? 'none' : '';
    if (spd) spd.style.display = isReel ? 'none' : '';
    if (vc) vc.style.display = isReel ? 'none' : '';
    if (vh) vh.style.display = isReel ? 'none' : '';
    P.pend = null; P.posOk = false; contNote(0);
    if (isReel) {
      clearTimeout(P.waitT); clearTimeout(P.dogT); clearTimeout(P.stallT); cancelAnimationFrame(P.raf);
      P.src = '';
      try { v.pause(); v.removeAttribute('src'); v.load(); } catch (_) {}
      v.style.display = 'none';
      showCover('');
      if (rbox) rbox.style.display = '';
      if (rf) rf.src = it.embed;
      if (rlink) rlink.href = it.url;
      var meReel = P;
      P.reelT = setTimeout(function () {
        if (P !== meReel || cur() !== it || !P.touched || document.hidden) return;
        clipDone(it); if (!SEEN[it.key]) { markSeen(it.key); renderItems(); }
      }, 3000);
      return;
    }
    if (rbox) rbox.style.display = 'none';
    if (rf) rf.removeAttribute('src');
    v.style.display = '';
    var go = function () {
      var back = keepsPos() ? resumeAt((ls('kfrp.pos') || {})[it.key], it.skip, endOf(it)) : 0;
      // まだ再生が始まっていないときは、始まってから動かす（iPhone は、止まったまま位置を動かすと再生が始まらないことがある）
      if (back && v.paused) { P.pend = back; v.currentTime = it.s || 0; } else v.currentTime = back || it.s || 0;
      P.posOk = true; contNote(back);
      setupSeek();
      if (autoplay || P.started) play();
    };
    if (P.src !== it.src) {
      P.src = it.src;
      diag('読み込み開始: ' + it.src);
      v.src = mediaUrl(it.src);
      var me = P;
      clearTimeout(P.dogT);
      P.dogT = setTimeout(function () { if (P === me && P.src === it.src && v.readyState < 1) probe(it.src); }, 15000);
      v.addEventListener('loadedmetadata', function once() { v.removeEventListener('loadedmetadata', once); if (P !== me || cur() !== it) return; applyRate(); go(); });
      v.load();
      if (autoplay || P.started) play(); // iPhone は押した直後に play() しないと再生を許さない
    } else go();
  }
  function setupSeek() {
    var it = cur(), s = document.getElementById('pSeek');
    s.min = it.s || 0; s.max = endOf(it) || 1;
    document.getElementById('pLen').textContent = it.kind === 'game' ? fmt(endOf(it)) : fmt(endOf(it) - it.s);
  }
  function showTime() {
    var it = cur(), t = P.v.currentTime;
    if (!P.dragging) document.getElementById('pSeek').value = t;
    document.getElementById('pNow').textContent = it.kind === 'game' ? fmt(t) : fmt(t - it.s);
  }
  function renderItems() {
    if (P.o.seen) P.o.seen();
    var it = cur();
    var chip = document.getElementById('pSeenChip');
    if (chip) chip.style.display = it && it.kind !== 'game' && SEEN[it.key] ? '' : 'none';
    var doneN = P.items.filter(function (x) { return SEEN[x.key]; }).length;
    var left = P.items.length - doneN;
    var ih = document.getElementById('pItemsH');
    if (ih) ih.textContent = (P.o.kind === 'playlist' ? 'このプレイリスト' : 'このまとめ') + '（' + P.items.length + '本・確認済み ' + doneN + '本）';
    var un = document.getElementById('pUn');
    un.style.display = isSite() && P.o.kind === 'playlist' && nextUnseen() >= 0 ? '' : 'none';
    un.textContent = '未確認のクリップへ（' + left + '）';
    document.getElementById('pItems').innerHTML = P.items.map(function (x, i) {
      var len = x.kind === 'reel' ? 'Instagram' : x.e != null ? fmt(x.e - x.s) : '';
      var rows = P.o.rows || [], head = rows[x.r] && rows.length + (rows[0].name === 'クリップ' ? 0 : 1) > 1 && (!i || P.items[i - 1].r !== x.r); // 行の名前（1行だけで初めの名前のままなら出さない）
      return (head ? '<div class="p-row">' + esc(rows[x.r].name || '（無題）') + '</div>' : '') + '<button class="p-item' + (i === P.i ? ' cur' : '') + '" data-i="' + i + '"><span class="n">' + (i + 1) + '</span><span class="x">' + esc(x.title || '') + '</span><span class="d">' + len + '</span><span class="ok">' + (SEEN[x.key] ? '✓' : isSite() && P.o.kind === 'playlist' ? '<i class="p-dot" title="まだ見ていません"></i>' : '') + '</span></button>';
    }).join('');
  }
  /** 範囲の終わり・トリミングの部分・見た印 */
  function tick() {
    if (!P) return;
    var v = P.v, it = cur(), t = v.currentTime, e = endOf(it);
    (it.skip || []).forEach(function (c) { if (t >= c.s && t < c.e - 0.05) { v.currentTime = c.e; t = c.e; } });
    if (t < (it.s || 0) - 0.3 && !v.seeking) v.currentTime = it.s || 0;
    markCheck();
    var len = e - (it.s || 0);
    if (isSite()) cover(it, t);
    if (P.touched && enough(it, t, len)) { clipDone(it); if (!SEEN[it.key]) { markSeen(it.key); renderItems(); } }
    if (e && t >= e - 0.04 && !P.dragging && !P.ended) onEnd();
    showTime();
    if (Math.abs(t - P.posAt) >= 5) savePos();
  }
  function loop() { if (!P) return; tick(); if (P && !P.v.paused) P.raf = requestAnimationFrame(loop); }
  /** クリップを最後近くまで見た（開いている間に1本につき1回だけ送る） */
  function clipDone(it) { if (P.o.bid && !P.sent[it.key]) { P.sent[it.key] = 1; report('clip', P.o.bid, it.key); } }
  function onEnd() {
    var it = cur();
    // 自動で始まっただけで一度も触っていないときは、次へ進まず「見た」にも数えない（開いただけで全部見たにならないように）
    if (!P.touched) { P.ended = true; P.held = true; P.v.pause(); showCover('play'); return; }
    if (!isSite() || enough(it, endOf(it), endOf(it) - (it.s || 0))) { clipDone(it); markSeen(it.key); }
    if (P.loop) { P.v.currentTime = it.s || 0; play(); return; }
    if (P.i < P.items.length - 1) { setItem(P.i + 1, true); return; }
    P.ended = true; P.v.pause();
    document.getElementById('pEnd').innerHTML = '<div class="p-end">' + (isSite() && P.o.kind === 'playlist' && P.items.some(function (x) { return !SEEN[x.key]; }) ? '最後のクリップです。未確認のクリップには ● が付いています。' : '最後まで見ました。') + '<br>' + (isSite() && P.o.kind === 'playlist' && nextUnseen() >= 0 ? '<button class="p-btn red" id="pEndUn">未確認のクリップへ</button>' : '') + '<button class="p-btn red" id="pAgain">最初から</button>' + (P.o.back ? '<button class="p-btn" id="pList">一覧へ</button>' : '') + '</div>';
    document.getElementById('pAgain').onclick = function () { setItem(0, true); };
    var u = document.getElementById('pEndUn'); if (u) u.onclick = goUnseen;
    var l = document.getElementById('pList'); if (l) l.onclick = function () { setHash({}); };
    renderItems();
  }
  function onEvent(ev) {
    if (!P) return;
    var v = P.v;
    if (ev !== 'seeking' && ev !== 'seeked') diag(ev + (ev === 'loadedmetadata' ? ' 長さ ' + fmt(v.duration) + ' ' + v.videoWidth + '×' + v.videoHeight : '') + (ev === 'error' && v.error ? ' code=' + v.error.code + ' ' + (v.error.message || '') : ''));
    var playBtn = document.getElementById('pPlay');
    if (ev === 'playing') {
      if (P.pend != null) { v.currentTime = P.pend; P.pend = null; }
      if (v.parentNode) v.parentNode.classList.add('playing');
      P.started = true; clearTimeout(P.waitT); showCover(''); playBtn.textContent = '⏸';
      cancelAnimationFrame(P.raf); P.raf = requestAnimationFrame(loop);
    }
    if (ev === 'pause') { if (v.parentNode) v.parentNode.classList.remove('playing'); savePos(); playBtn.textContent = '▶'; cancelAnimationFrame(P.raf); }
    if (ev === 'playing' || ev === 'seeking') markHide();
    if (ev === 'seeked' || ev === 'playing') { P.mkPrev = v.currentTime; P.covPrev = v.currentTime; }
    if (ev === 'waiting' || ev === 'loadstart') { clearTimeout(P.waitT); P.waitT = setTimeout(function () { if (P && (P.v.readyState < 3)) showCover('wait'); }, 600); }
    if (ev === 'waiting' || ev === 'loadstart') {
      clearTimeout(P.stallT);
      P.stallT = setTimeout(function () {
        if (P && P.v.readyState < 3 && document.querySelector('#pCover div.p-wait')) showCover('error', { title: '読み込みに時間がかかっています', body: '通信の状態を確かめて、「もう一度」を押してください。' });
      }, 15000);
    }
    if (ev === 'playing' || ev === 'canplay' || ev === 'seeked') clearTimeout(P.stallT);
    if (ev === 'canplay') { clearTimeout(P.waitT); if (!P.started) showCover('play'); else if (!v.paused) showCover(''); }
    if (ev === 'error') { clearTimeout(P.waitT); clearTimeout(P.dogT); showCover('error'); probe(P.src); }
    if (ev === 'loadedmetadata') clearTimeout(P.dogT);
    if (ev === 'ended') onEnd();
  }
  function diag(s) {
    if (!P || !P.o.diag) return;
    P.log.push(((Date.now() - P.t0) / 1000).toFixed(1) + '秒 ' + s);
    var d = document.getElementById('pDiag');
    if (d) d.textContent = navigator.userAgent + '\n' + P.log.slice(-30).join('\n');
  }

  // ------------------------------------------------------------ はじめ
  function start() {
    H = readHash();
    if (!H.k || !(H.p || H.v)) { msg('リンクが正しくありません', 'コーチから届いたリンクを、そのまま開いてください（途中で切れていると開けません）。'); return; }
    loadSeen();
    if (H.v) { route(); return; }
    if (DATA) route(); else load();
  }
  window.addEventListener('hashchange', function () {
    var prevP = H.p; H = readHash();
    if (H.p !== prevP) { stopPlayer(); DATA = null; loadSeen(); }
    start();
  });
  // 選手が再生の画面を触ったか（指でなぞって動かすだけのスクロールは数えない）
  ['click', 'input'].forEach(function (ev) { app.addEventListener(ev, function () { if (P) P.touched = true; }, true); });
  document.addEventListener('visibilitychange', function () { if (document.hidden && P && P.v) { savePos(); P.v.pause(); } });
  window.addEventListener('pagehide', savePos);
  window.addEventListener('online', function () { resend(); syncOfflineBar(); });
  window.addEventListener('offline', syncOfflineBar);
  resend();
  start();
})();

/* kfr-build:2.41.0-web-20270103-004446 */

'use strict';
/*
 * 選手ページ（サインインなし）。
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
  function msg(title, body, retry) {
    stopPlayer();
    app.innerHTML = '<div class="p-msg"><b>' + esc(title) + '</b>' + esc(body || '') + (retry ? '<br><button class="p-btn red" id="retry">もう一度読み込む</button>' : '') + '</div>';
    var r = document.getElementById('retry'); if (r) r.onclick = function () { location.reload(); };
  }

  // ------------------------------------------------------------ 見た印（この端末だけ）
  var seenKey = function () { return 'kfrp.seen.' + String(H.p || H.v || '').slice(0, 16); };
  var SEEN = {};
  function loadSeen() { SEEN = ls(seenKey()) || {}; }
  function markSeen(key) { if (!SEEN[key]) { SEEN[key] = 1; ls(seenKey(), SEEN); } }

  // ------------------------------------------------------------ 読み込み
  function load() {
    var cacheKey = 'kfrp.cache.' + String(H.p).slice(0, 16);
    var url = mediaUrl(H.p);
    fetch(url, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) { var e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
      return r.json();
    }).then(function (j) {
      if (!j || j.app !== 'kfr-share') throw Object.assign(new Error('形が違います'), { status: 'shape' });
      DATA = j; ls(cacheKey, j); route();
    }).catch(function (e) {
      var cached = ls(cacheKey);
      if (cached && cached.app === 'kfr-share' && !(e.status === 403 || e.status === 404)) { DATA = cached; DATA._offline = true; route(); return; }
      if (e.status === 403 || e.status === 404) msg('このリンクは使えません', 'リンクが作り直されたか、取り消された可能性があります。コーチに新しいリンクをもらってください。');
      else if (e.status === 'shape') msg('このリンクは選手ページではありません', 'コーチから届いたリンクを、そのまま開いてください。');
      else msg('読み込めませんでした', 'インターネットにつながっているか確かめてください。', true);
    });
  }

  function route() {
    if (P) stopPlayer();
    if (H.v) return openTest();
    if (!DATA) return;
    var b = H.b && (DATA.bundles || []).filter(function (x) { return x.id === H.b; })[0];
    if (b) openBundle(b); else renderHome();
  }

  // ------------------------------------------------------------ 一覧（新しい順）
  function bundleSec(b) {
    var t = 0;
    b.items.forEach(function (x) { if (x.e != null) t += Math.max(0, x.e - x.s) - (x.skip || []).reduce(function (a, c) { return a + Math.max(0, Math.min(c.e, x.e) - Math.max(c.s, x.s)); }, 0); });
    return t;
  }
  function renderHome() {
    document.title = (DATA.name ? DATA.name + ' - ' : '') + 'KEIO FILM ROOM';
    var list = (DATA.bundles || []);
    app.innerHTML = '<div class="p-head"><div class="p-brand">KEIO FILM ROOM</div><div class="p-name">' + esc(DATA.name || 'コーチから届いたクリップ') + '</div></div>' +
      (DATA._offline ? '<div class="p-msgbox">インターネットにつながっていないため、前に読み込んだ一覧を出しています。</div>' : '') +
      '<div class="p-list">' + (list.length ? list.map(function (b) {
        var n = b.items.length, seen = b.items.filter(function (x) { return SEEN[x.key]; }).length, opened = SEEN['open:' + b.id];
        var d = new Date(b.at || 0);
        return '<button class="p-bundle" data-b="' + esc(b.id) + '"><div class="t">' + (seen >= n ? '<span class="p-done">✓</span>' : !opened ? '<span class="p-new">NEW</span>' : '') + esc(b.title || 'まとめ') + '</div>' +
          (b.message ? '<div class="m">' + esc(b.message) + '</div>' : '') +
          '<div class="s">' + (d.getMonth() + 1) + '/' + d.getDate() + ' ・ ' + n + '本 ・ ' + fmt(bundleSec(b)) + (seen ? ' ・ ' + seen + '/' + n + ' 見た' : '') + '</div></button>';
      }).join('') : '<div class="p-empty">まだ何も届いていません。</div>') + '</div>';
    Array.prototype.forEach.call(app.querySelectorAll('[data-b]'), function (el) { el.onclick = function () { setHash({ b: el.getAttribute('data-b') }); }; });
  }

  // ------------------------------------------------------------ 再生（1画面に1本）
  function openBundle(b) {
    markSeen('open:' + b.id);
    startPlayer({ title: b.title || 'まとめ', message: b.message || '', items: b.items, back: true });
  }
  function openTest() {
    startPlayer({ title: '再生テスト', message: '', items: [{ key: 'test', kind: 'game', title: 'テスト用の映像', note: '', src: H.v, s: 0, e: null }], back: false, diag: true });
  }

  function startPlayer(o) {
    var rate = +(ls('kfrp.rate') || 1); if (SPEEDS.indexOf(rate) < 0) rate = 1;
    P = { o: o, items: o.items, i: 0, rate: rate, loop: false, src: '', raf: 0, started: false, waitT: 0, log: [], t0: Date.now() };
    app.innerHTML =
      '<div class="p-top">' + (o.back ? '<button class="back" id="pBack">‹ 一覧</button>' : '') + '<div class="ttl">' + esc(o.title) + '</div><div class="cnt" id="pCnt"></div></div>' +
      '<div class="p-stage"><video id="pv" playsinline webkit-playsinline preload="metadata"></video><div class="p-cover" id="pCover"><button id="pBig" aria-label="再生">▶</button></div></div>' +
      '<div class="p-point"><div class="lbl">COACH\'S POINT</div><div class="it" id="pTitle"></div><div class="nt" id="pNote"></div></div>' +
      '<div class="p-bar"><input type="range" id="pSeek" min="0" max="1" step="0.05" value="0"><div class="p-time"><span id="pNow">0:00</span><span id="pLen">0:00</span></div></div>' +
      '<div class="p-ctl"><button id="pPrev" aria-label="前へ">⏮</button><button id="pBack3">↺ 3秒</button><button class="main" id="pPlay" aria-label="再生・停止">▶</button><button id="pLoop">ループ</button><button id="pNext" aria-label="次へ">⏭</button></div>' +
      '<div class="p-speed" id="pSpeed">' + SPEEDS.map(function (s) { return '<button data-r="' + s + '">' + s + '×</button>'; }).join('') + '</div>' +
      (o.message ? '<div class="p-msgbox">' + esc(o.message) + '</div>' : '') +
      '<div id="pEnd"></div>' +
      (o.diag ? '<div class="p-diag" id="pDiag"></div>' : '') +
      '<div class="p-items"><div class="h">このまとめ（' + o.items.length + '本）</div><div id="pItems"></div></div>';
    var v = P.v = document.getElementById('pv');
    var $ = function (id) { return document.getElementById(id); };
    if (o.back) $('pBack').onclick = function () { setHash({}); };
    $('pBig').onclick = function () { play(); };
    $('pPlay').onclick = function () { if (v.paused) play(); else v.pause(); };
    $('pBack3').onclick = function () { var it = cur(); v.currentTime = Math.max(it.s, v.currentTime - 3); };
    $('pPrev').onclick = function () { if (v.currentTime - cur().s > 2 || P.i === 0) v.currentTime = cur().s; else setItem(P.i - 1, true); };
    $('pNext').onclick = function () { if (P.i < P.items.length - 1) setItem(P.i + 1, true); };
    $('pLoop').onclick = function () { P.loop = !P.loop; $('pLoop').classList.toggle('on', P.loop); };
    $('pSpeed').onclick = function (e) { var b = e.target.closest('[data-r]'); if (!b) return; P.rate = +b.getAttribute('data-r'); ls('kfrp.rate', P.rate); applyRate(); };
    var seek = $('pSeek'); P.dragging = false;
    seek.oninput = function () { P.dragging = true; v.currentTime = +seek.value; showTime(); };
    seek.onchange = function () { P.dragging = false; };
    $('pItems').onclick = function (e) { var b = e.target.closest('[data-i]'); if (b) setItem(+b.getAttribute('data-i'), true); };
    var me = P; // 一覧に戻った後に、前の映像の知らせで画面を書き換えないように
    ['loadstart', 'loadedmetadata', 'canplay', 'playing', 'pause', 'waiting', 'stalled', 'seeking', 'seeked', 'ended', 'error'].forEach(function (ev) {
      v.addEventListener(ev, function () { if (P === me) onEvent(ev); });
    });
    v.addEventListener('timeupdate', function () { if (P === me) tick(); });
    applyRate();
    setItem(0, false);
  }
  function stopPlayer() {
    if (!P) return;
    var v = P.v; cancelAnimationFrame(P.raf); clearTimeout(P.waitT); P = null;
    try { v.pause(); v.removeAttribute('src'); v.load(); } catch (_) {}
  }
  function cur() { return P.items[P.i]; }
  function endOf(it) { return it.e != null ? it.e : (P.v.duration || 0); }
  function applyRate() {
    P.v.playbackRate = P.rate; P.v.defaultPlaybackRate = P.rate;
    Array.prototype.forEach.call(document.querySelectorAll('#pSpeed [data-r]'), function (b) { b.classList.toggle('on', +b.getAttribute('data-r') === P.rate); });
  }
  function play() {
    var pr = P.v.play();
    if (pr && pr.catch) pr.catch(function (e) { diag('再生を始められません: ' + (e && e.name)); showCover('play'); });
  }
  function showCover(kind) {
    var c = document.getElementById('pCover'); if (!c) return;
    c.style.display = kind ? '' : 'none';
    c.innerHTML = kind === 'wait' ? '<div class="p-wait">読み込み中…</div>' : kind === 'error' ? '<div class="p-wait">映像を読み込めません。<br><button class="p-btn red" id="pRetry">もう一度</button></div>' : '<button id="pBig" aria-label="再生">▶</button>';
    var b = document.getElementById('pBig'); if (b) b.onclick = function () { play(); };
    var r = document.getElementById('pRetry'); if (r) r.onclick = function () { var it = cur(); P.src = ''; setItem(P.i, true, it); };
  }
  function setItem(i, autoplay) {
    var it = P.items[i]; if (!it) return;
    P.i = i; P.ended = false;
    document.getElementById('pEnd').innerHTML = '';
    document.getElementById('pTitle').textContent = it.title || '';
    document.getElementById('pNote').textContent = it.note || '';
    document.getElementById('pCnt').textContent = (i + 1) + ' / ' + P.items.length;
    document.getElementById('pPrev').disabled = false;
    document.getElementById('pNext').disabled = i >= P.items.length - 1;
    renderItems();
    var v = P.v;
    var go = function () {
      v.currentTime = it.s || 0;
      setupSeek();
      if (autoplay || P.started) play();
    };
    if (P.src !== it.src) {
      P.src = it.src;
      diag('読み込み開始: ' + it.src);
      v.src = mediaUrl(it.src);
      var me = P;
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
    document.getElementById('pItems').innerHTML = P.items.map(function (x, i) {
      var len = x.e != null ? fmt(x.e - x.s) : '';
      return '<button class="p-item' + (i === P.i ? ' cur' : '') + '" data-i="' + i + '"><span class="n">' + (i + 1) + '</span><span class="x">' + esc(x.title || '') + '</span><span class="d">' + len + '</span><span class="ok">' + (SEEN[x.key] ? '✓' : '') + '</span></button>';
    }).join('');
  }
  /** 範囲の終わり・トリミングの部分・見た印 */
  function tick() {
    if (!P) return;
    var v = P.v, it = cur(), t = v.currentTime, e = endOf(it);
    (it.skip || []).forEach(function (c) { if (t >= c.s && t < c.e - 0.05) { v.currentTime = c.e; t = c.e; } });
    if (t < (it.s || 0) - 0.3 && !v.seeking) v.currentTime = it.s || 0;
    var len = e - (it.s || 0);
    if (len > 0 && (t - (it.s || 0)) / len >= 0.8) { if (!SEEN[it.key]) { markSeen(it.key); renderItems(); } }
    if (e && t >= e - 0.04 && !P.dragging && !P.ended) onEnd();
    showTime();
  }
  function loop() { if (!P) return; tick(); if (P && !P.v.paused) P.raf = requestAnimationFrame(loop); }
  function onEnd() {
    var it = cur();
    markSeen(it.key);
    if (P.loop) { P.v.currentTime = it.s || 0; play(); return; }
    if (P.i < P.items.length - 1) { setItem(P.i + 1, true); return; }
    P.ended = true; P.v.pause();
    document.getElementById('pEnd').innerHTML = '<div class="p-end">最後まで見ました。<br><button class="p-btn red" id="pAgain">最初から</button>' + (P.o.back ? '<button class="p-btn" id="pList">一覧へ</button>' : '') + '</div>';
    document.getElementById('pAgain').onclick = function () { setItem(0, true); };
    var l = document.getElementById('pList'); if (l) l.onclick = function () { setHash({}); };
    renderItems();
  }
  function onEvent(ev) {
    if (!P) return;
    var v = P.v;
    if (ev !== 'seeking' && ev !== 'seeked') diag(ev + (ev === 'loadedmetadata' ? ' 長さ ' + fmt(v.duration) + ' ' + v.videoWidth + '×' + v.videoHeight : '') + (ev === 'error' && v.error ? ' code=' + v.error.code + ' ' + (v.error.message || '') : ''));
    var playBtn = document.getElementById('pPlay');
    if (ev === 'playing') {
      P.started = true; clearTimeout(P.waitT); showCover(''); playBtn.textContent = '⏸';
      cancelAnimationFrame(P.raf); P.raf = requestAnimationFrame(loop);
    }
    if (ev === 'pause') { playBtn.textContent = '▶'; cancelAnimationFrame(P.raf); }
    if (ev === 'waiting' || ev === 'loadstart') { clearTimeout(P.waitT); P.waitT = setTimeout(function () { if (P && (P.v.readyState < 3)) showCover('wait'); }, 600); }
    if (ev === 'canplay') { clearTimeout(P.waitT); if (!P.started) showCover('play'); else if (!v.paused) showCover(''); }
    if (ev === 'error') { clearTimeout(P.waitT); showCover('error'); }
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
  document.addEventListener('visibilitychange', function () { if (document.hidden && P && P.v) P.v.pause(); });
  start();
})();

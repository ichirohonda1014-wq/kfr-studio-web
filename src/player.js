'use strict';
/**
 * 試合映像を再生する共通プレイヤー。
 * クリップは「試合映像のどこからどこまで」という情報だけなので、
 * 元映像をシークして範囲だけ再生する（10GBの映像でもファイルを切り出さずに済む）。
 */
class Player {
  constructor(video, { onError, getCuts, onCutSkip } = {}) {
    this.v = video;
    this.getCuts = getCuts || null; // 試合映像の「トリミング」した部分 [{ s, e }]（分析タブだけ。再生で飛ばす）
    this.onCutSkip = onCutSkip || null;
    this.gameId = null;
    this.range = null;       // { start, end }
    this.loop = false;
    this.onRangeEnd = null;
    this.onErrorCb = onError;
    this._req = 0;           // 読み込みの順番（後から頼まれたものを優先する）
    this._stops = 0;         // 止めた回数（読み込み中に止めたら、読み終わっても再生しない）
    // iPhone は、この指定がないと再生するときに全画面になる（自動再生もできない）
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    // 同時に再生するのは1つだけ
    document.addEventListener('kfr:solo', (e) => { if (e.detail !== this) this.pause(); });
    for (const ev of ['playing', 'loadstart', 'emptied', 'error']) video.addEventListener(ev, () => this._hidePlay());
    this._tick = this._tick.bind(this);
    video.addEventListener('play', () => this._schedule());
    video.addEventListener('timeupdate', () => { this._check(); if (!video.seeking) this._lastT = video.currentTime; });
    video.addEventListener('seeking', () => { if (this._seekFrom == null) this._seekFrom = this._lastT; }); // どこから動いたか（向きを知るため）
    video.addEventListener('seeked', () => this._avoidCut());
    video.addEventListener('error', () => {
      this._loadDone();
      if (!this.v.getAttribute('src')) return;
      if (window.KFR_WEB && !KFR_WEB.tokenOk()) this._authLost = true;
      const g = game(this.gameId);
      this.onErrorCb && this.onErrorCb(g);
    });
    this._initLoading();
    this._initView();
    // ウェブ版: サインインが切れて読めなかった映像は、入り直したら同じ場面から読み直す（1回だけ）
    if (window.KFR_WEB) api.on('auth', (a) => { if (a.ok && this._authLost && this.v.getAttribute('src')) { this._authLost = false; this.reload(); } });
  }

  // ---------------------------------------------------------------- 全画面・音を消す（映像の右下のボタン。キーは設定で変えられる）
  /*
   * 全画面は映像を包む枠（.vwrap）ごと大きくする（テロップ・止める印・描画も一緒に出る）。
   * 枠の全画面ができないブラウザ（iPhone の Safari）は、映像だけの全画面にする。
   * 音は、アプリやページを開くたびに「消した状態」から始める（無音でないと自動再生できないため）。
   * 音を出したら、開いている間はどのプレイヤーでも出したままにする。
   */
  _initView() {
    const v = this.v;
    v.muted = Player.muted();
    v.addEventListener('volumechange', () => this._viewSync());
    document.addEventListener('kfr:muted', () => { v.muted = Player.muted(); });
    for (const ev of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(ev, () => this._viewSync());
    v.addEventListener('webkitendfullscreen', () => this._viewSync());
    const wrap = v.parentElement;
    if (!wrap) return;
    const box = document.createElement('div');
    box.className = 'vctl';
    box.innerHTML = '<button type="button" class="vctl-b" data-vctl="mute"></button><button type="button" class="vctl-b" data-vctl="fs"></button>';
    box.addEventListener('click', (e) => {
      const b = e.target.closest('[data-vctl]'); if (!b) return;
      e.stopPropagation(); b.blur();
      if (b.dataset.vctl === 'mute') this.toggleMute(); else this.toggleFullscreen();
    });
    box.addEventListener('dblclick', (e) => e.stopPropagation());
    wrap.appendChild(box);
    this._vctl = box;
    this._viewSync();
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest('[data-vretry]'); if (!b) return;
      e.stopPropagation(); b.blur();
      const msg = b.closest('.vmsg'); if (msg) msg.classList.add('hidden');
      if (this.v.getAttribute('src')) this.reload();
      else if (this.gameId) this.load(this.gameId, this.time, this.wantPlay);
    });
  }
  _viewSync() {
    const b = this._vctl; if (!b) return;
    const keyOf = (id) => { try { const a = keymap().find((x) => x.id === id); return a && a.key ? `（${comboLabel(a.key)}）` : ''; } catch (_) { return ''; } };
    const m = b.querySelector('[data-vctl=mute]'), f = b.querySelector('[data-vctl=fs]');
    const muted = this.v.muted, full = this.isFullscreen();
    m.innerHTML = Player.ICONS[muted ? 'muted' : 'sound'];
    m.classList.toggle('on', muted);
    m.title = (muted ? '音を出す' : '音を消す') + keyOf('mute');
    m.setAttribute('aria-label', muted ? '音を出す' : '音を消す');
    f.innerHTML = Player.ICONS[full ? 'exit' : 'full'];
    f.title = (full ? '全画面をやめる' : '全画面') + keyOf('fullscreen');
    f.setAttribute('aria-label', full ? '全画面をやめる' : '全画面');
  }
  /** 音を消す・出す（開いている間だけ覚えて、ほかのプレイヤーにも同じに効かせる） */
  toggleMute() {
    const on = !this.v.muted;
    Player.sound = !on;
    this.v.muted = on;
    document.dispatchEvent(new Event('kfr:muted'));
    if (typeof toast === 'function') toast(on ? '音を消しました' : '音を出しました');
  }
  isFullscreen() {
    const fe = document.fullscreenElement || document.webkitFullscreenElement;
    return !!(fe && (fe === this.v || fe.contains(this.v))) || !!this.v.webkitDisplayingFullscreen;
  }
  /** 全画面にする・やめる */
  toggleFullscreen() {
    const d = document, v = this.v, wrap = v.parentElement || v;
    if (this.isFullscreen()) {
      if (d.fullscreenElement && d.exitFullscreen) { const p = d.exitFullscreen(); if (p) p.catch(() => {}); }
      else if (d.webkitFullscreenElement && d.webkitExitFullscreen) d.webkitExitFullscreen();
      else if (v.webkitExitFullscreen) v.webkitExitFullscreen();
      return;
    }
    const fallback = () => { if (v.webkitEnterFullscreen && v.getAttribute('src')) { try { v.webkitEnterFullscreen(); } catch (_) {} } }; // iPhone: 映像だけの全画面
    if (wrap.requestFullscreen) { const p = wrap.requestFullscreen(); if (p) p.catch(fallback); }
    else if (wrap.webkitRequestFullscreen) wrap.webkitRequestFullscreen();
    else fallback();
  }

  // ---------------------------------------------------------------- 読み込み中の表示
  /*
   * 映像を開くときも、再生中に読み込み（バッファ待ち）が起きたときも、
   * 0.6秒以上続いたら「読み込み中です」を出す。終わったら消して、再生したかったなら再生する。
   * 30秒たっても進み具合（読み込めた所・再生位置・readyState）が変わらなければ、読み込みの失敗として
   * 理由の見当と「再読み込み」ボタンを出す。少しずつでも進んでいる間は失敗にしない（遅いだけの通信を切らない）。
   */
  _initLoading() {
    const v = this.v;
    this.wantPlay = false;
    this._ld = { since: 0, showT: 0, tickT: 0, last: 0, mark: '' };
    const busy = () => this._loadStart();
    // 止まっているときは「今の場面が出せる」(2) で、再生中は「先まで再生できる」(3) で読み込み終わりとする
    const done = () => { if (v.readyState >= (v.paused ? 2 : 3) || !v.getAttribute('src')) this._loadDone(); };
    v.addEventListener('loadstart', busy);
    v.addEventListener('waiting', busy);
    v.addEventListener('seeking', () => { if (v.readyState < 3) busy(); });
    v.addEventListener('stalled', () => { if (v.readyState < 3) busy(); });
    for (const ev of ['canplay', 'canplaythrough', 'playing', 'seeked', 'loadeddata']) v.addEventListener(ev, done);
    v.addEventListener('loadeddata', () => { if (this._rested) { this._rested = false; this._hidePlay(); } }); // 休んでいただけで、中身が出た
    v.addEventListener('suspend', () => { if (this._resting()) this._rest(); });
    v.addEventListener('emptied', () => { if (!v.getAttribute('src')) this._loadDone(); });
    v.addEventListener('ended', () => { this.wantPlay = false; });
    v.addEventListener('pause', () => { if (v.readyState >= 3 && !this._ld.since) this.wantPlay = false; }); // 読み込み以外で止まった
  }
  /** iPhone の Safari は、再生を押すまで映像の中身を読まない。待っても終わらないので「読み込み中」とは見なさない */
  _asleep() { const v = this.v; return v.paused && !v.error && v.readyState === 1 && v.networkState === 1 && !!v.getAttribute('src'); } // 1 = 長さだけ分かっている・1 = 読むのを休んでいる
  _resting() { return this._asleep() && !this.wantPlay && !this._soon; }
  /**
   * 休んでいる間に位置を動かすと、iPhone の Safari は「移動中」のまま、再生を押しても始まらない。
   * 読み直して、長さが分かったその場で、位置を動かしてすぐ再生する（この順番だと始まる）
   */
  _wake() {
    const v = this.v, src = v.getAttribute('src'), t = v.currentTime, req = this._req, stops = this._stops;
    v.removeAttribute('src'); v.load();
    v.addEventListener('loadedmetadata', () => {
      if (req !== this._req || stops !== this._stops || v.getAttribute('src') !== src) return;
      try { v.currentTime = t; } catch (_) {}
      this._start(true);
    }, { once: true });
    v.src = src;
  }
  /** 「読み込み中」をやめて、押せば始まる ▶ を出す */
  _rest() { this._loadDone(); this.offerPlay(); this._rested = true; }
  _loadBox() {
    if (this._box && this._box.isConnected) return this._box;
    const parent = this.v.parentElement; if (!parent) return null;
    const b = document.createElement('div');
    b.className = 'vload hidden';
    b.addEventListener('click', (e) => { if (e.target.closest('[data-vreload]')) { e.stopPropagation(); this.reload(); } });
    parent.appendChild(b);
    this._box = b;
    return b;
  }
  /** 読み込みの進み具合の印。変わっていれば、遅くても進んでいる */
  _loadMark() {
    const v = this.v;
    let buffered = 0;
    try { if (v.buffered && v.buffered.length) buffered = v.buffered.end(v.buffered.length - 1); } catch (_) {}
    return `${v.readyState}|${Math.floor((v.currentTime || 0) * 10)}|${Math.floor(buffered * 10)}`;
  }
  /** 読み込みが止まった理由の見当（画面の文）。分からなければ通信の確認を案内する */
  _loadFailReason() {
    const v = this.v;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'インターネットにつながっていないようです。接続を確かめてください。';
    if (window.KFR_WEB && !KFR_WEB.tokenOk()) return 'サインインが切れているかもしれません。入り直してから、もう一度試してください。';
    const code = v.error && v.error.code;
    if (code === 3 || code === 4) return 'この映像は、この端末では再生できない形かもしれません。別の端末かブラウザで試してください。';
    if (code === 2 || v.networkState === 3) return '映像を取り寄せられませんでした。インターネット接続を確かめてください。';
    return `インターネット接続を確かめてください。${window.KFR_WEB || (typeof S !== 'undefined' && S.team && S.team.cloud) ? '' : 'Google ドライブ（パソコン版）が動いているかも確かめてください。'}`;
  }
  _loadStart() {
    const ld = this._ld;
    if (!this.v.getAttribute('src')) return;
    if (ld.since) return;
    ld.since = Date.now(); ld.last = ld.since; ld.mark = this._loadMark();
    clearTimeout(ld.showT); clearInterval(ld.tickT);
    ld.showT = setTimeout(() => { if (ld.since) { this._loadRender(); ld.tickT = setInterval(() => this._loadRender(), 1000); } }, 600);
  }
  _loadRender() {
    if (this._ld.since && this._resting()) return this._rest();
    const b = this._loadBox(); if (!b || !this._ld.since) return;
    const now = Date.now();
    const sec = Math.floor((now - this._ld.since) / 1000);
    const mark = this._loadMark();
    if (mark !== this._ld.mark) { this._ld.mark = mark; this._ld.last = now; }
    if (now - this._ld.last >= 30000) {
      b.innerHTML = `<div class="vload-in"><b>映像を読み込めません</b><small>${this._loadFailReason()}</small><button class="btn sm" data-vreload>再読み込み</button></div>`;
    } else {
      b.innerHTML = `<div class="vload-in"><i class="spin"></i><b>読み込み中です…</b>${sec >= 5 ? `<small>${sec}秒 ・ 映像を取り寄せています。終わったら自動で再生します${sec >= 20 ? '<br>よく見る試合は「試合映像」の「編集 ▾」→「' + HERE + 'に保存」を使うと、待たずに再生できます' : ''}</small>` : ''}</div>`;
    }
    b.classList.remove('hidden');
  }
  _loadDone() {
    const ld = this._ld; if (!ld) return;
    const was = ld.since;
    ld.since = 0;
    clearTimeout(ld.showT); clearInterval(ld.tickT);
    if (this._box) this._box.classList.add('hidden');
    // 読み込みのせいで止まっていたなら、終わったところで再生する
    if (was && this.wantPlay && this.v.paused && this.v.getAttribute('src')) this._start();
  }
  /** 同じ映像を読み込み直す（今の位置・再生中かどうかは保つ） */
  reload() {
    const v = this.v, src = v.getAttribute('src'); if (!src) return;
    const t = v.currentTime, want = this.wantPlay;
    this._loadDone(); this.wantPlay = want;
    v.removeAttribute('src'); v.load();
    v.addEventListener('loadedmetadata', () => { try { v.currentTime = t; } catch (_) {} if (want) this.play(); }, { once: true });
    v.src = src;
  }
  /** 映像上に短いお知らせ（早送り倍率・トリミング飛ばし等）を出す。ms=0 で hideHud まで出し続ける */
  showHud(html, ms = 1400) {
    const box = this.v.parentElement; if (!box) return;
    if (!this._hud || !this._hud.isConnected) {
      this._hud = document.createElement('div');
      this._hud.className = 'scrubhud';
      box.appendChild(this._hud);
    }
    this._hud.innerHTML = html;
    this._hud.classList.add('on');
    clearTimeout(this._hudT);
    if (ms > 0) this._hudT = setTimeout(() => this.hideHud(), ms);
  }
  hideHud() {
    clearTimeout(this._hudT);
    if (this._hud) this._hud.classList.remove('on');
  }

  get time() { return this.v.currentTime || 0; }
  get duration() { return this.v.duration || (game(this.gameId) || {}).duration || 0; }
  get paused() { return this.v.paused; }

  /** 試合映像を読み込み、t 秒へ移動 */
  async load(gameId, t = 0, autoplay = false) {
    const g = game(gameId);
    if (!g) return false;
    const req = ++this._req, stops = this._stops;
    this.v.muted = Player.muted();
    this._hidePlay(); this._rested = false;
    this._soon = !!autoplay; // この後すぐ再生する（▶ を出さない）
    const url = gameUrl(g);
    if (this.gameId !== gameId || this.v.getAttribute('src') !== url) {
      this.gameId = gameId;
      this.v.src = url;
      // 目次を読む前に行き先を伝えておく（最初の場面を読んでから移動すると、読み込みが2回になって遅い）
      if (t > 0) { try { this.v.currentTime = t; } catch (_) {} }
      const ok = await new Promise((res) => {
        const done = (v) => { this.v.removeEventListener('loadedmetadata', y); this.v.removeEventListener('error', n); res(v); };
        const y = () => done(true), n = () => done(false);
        this.v.addEventListener('loadedmetadata', y);
        this.v.addEventListener('error', n);
      });
      if (!ok) return false;
    }
    if (req !== this._req) return true; // 後から別の場面を頼まれた
    await this.seek(t);
    if (autoplay && req === this._req && stops === this._stops) this.play();
    return true;
  }

  seek(t) {
    return new Promise((res) => {
      const target = clamp(t, 0, this.duration || t);
      const there = Math.abs(this.v.currentTime - target) < 0.001;
      if (there && !this.v.seeking) return res();
      const done = () => { this.v.removeEventListener('seeked', done); this.v.removeEventListener('suspend', rest); clearTimeout(to); res(); };
      const rest = () => { if (this._asleep()) done(); }; // 再生するまで着かない（iPhone）。待たずに進む
      const to = setTimeout(done, 4000);
      this.v.addEventListener('seeked', done);
      this.v.addEventListener('suspend', rest);
      if (!there) this.v.currentTime = target; // もう向かっているなら、着くのを待つだけ
      rest();
    });
  }

  play() { this._soon = false; this.wantPlay = true; this._start(); }
  pause() { this._stops++; this._soon = false; this.wantPlay = false; this.v.pause(); }
  /** 実際に再生を始める。断られたら、黙らずに映像の上に再生ボタンを出す */
  _start(woke) {
    document.dispatchEvent(new CustomEvent('kfr:solo', { detail: this }));
    this._hidePlay();
    const v = this.v, req = this._req, stops = this._stops;
    if (!woke && v.seeking && this._asleep()) return this._wake();
    const p = v.play();
    if (!p) return;
    p.catch((e) => {
      // 別の操作で取りやめた分と、読み込みの失敗（onError で知らせる）は、ここでは何もしない
      if (req !== this._req || stops !== this._stops || (e && e.name === 'AbortError') || v.error) return;
      if (!v.muted && e && e.name === 'NotAllowedError') { // 音ありを断られた: 音を消して始める
        v.muted = true;
        if (typeof toast === 'function') toast('音を消して再生しています。映像の右下のボタンで音を出せます');
        return this._start();
      }
      this.wantPlay = false;
      this.offerPlay();
    });
  }
  /** 映像の枠の中に再生ボタンを出す（自動で再生しない・できないとき） */
  offerPlay() {
    const wrap = this.v.parentElement; if (!wrap || !this.v.getAttribute('src')) return;
    if (!this._playBtn) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'vplay'; b.textContent = '▶';
      b.setAttribute('aria-label', '再生'); b.title = '再生';
      b.addEventListener('click', (e) => { e.stopPropagation(); b.blur(); this.v.muted = Player.muted(); this.play(); }); // 押して始めるので、音ありも許される
      wrap.appendChild(b);
      this._playBtn = b;
    }
    this._playBtn.classList.remove('hidden');
  }
  _hidePlay() { if (this._playBtn) this._playBtn.classList.add('hidden'); }
  /** 再生・停止。読み込み中で止まって見えるとき（再生したい状態）に押したら、停止にする */
  toggle() { (this.wantPlay || !this.v.paused) ? this.pause() : this.play(); }
  rate(r) { this.v.playbackRate = r; }
  step(frames) {
    const fps = (game(this.gameId) || {}).fps || 30;
    this.pause();
    this.v.currentTime = clamp(this.v.currentTime + frames / fps, 0, this.duration);
  }
  skip(sec) {
    let t = clamp(this.v.currentTime + sec, 0, this.duration);
    const c = this.range ? null : this.cutAt(t);
    if (c) t = sec < 0 && c.s > 0.05 ? c.s - 0.05 : c.e < this.duration - 0.2 ? c.e : Math.max(0, c.s - 0.05); // トリミングには止まらない
    this.v.currentTime = t;
  }

  /** 止まっているときも、トリミングした部分は表示しない（移動した先がその中なら、外へ出す） */
  _avoidCut() {
    const t = this.v.currentTime;
    const c = this.range ? null : this.cutAt(t);
    if (!c) { this._lastT = t; this._seekFrom = null; return; }
    const from = this._seekFrom ?? this._lastT ?? 0;
    this._seekFrom = null;
    const back = from > t; // 戻る向きに動いたなら手前へ、進む向きなら後ろへ
    let n = back && c.s > 0.05 ? c.s - 0.05 : c.e;
    if (n >= this.duration - 0.2) n = Math.max(0, c.s - 0.05);
    this._lastT = n;
    this.v.currentTime = n;
  }

  /** t 秒が「トリミング」の中なら、その部分 */
  cutAt(t) {
    const cs = this.getCuts && this.getCuts();
    if (!cs || !cs.length) return null;
    return cs.find((c) => t >= c.s && t < c.e - 0.05) || null;
  }

  /** クリップ範囲だけ再生 */
  async playRange(gameId, start, end, { loop = this.loop, onEnd = null, autoplay = true } = {}) {
    this.range = null;
    const stops = this._stops;
    const loading = this.load(gameId, start, false);
    this._soon = autoplay;
    const req = this._req;
    const ok = await loading;
    if (!ok || req !== this._req) return false;
    this.range = { start, end };
    this.loop = loop;
    this.onRangeEnd = onEnd;
    if (autoplay && stops === this._stops) this.play();
    return true;
  }
  clearRange() { this.range = null; this.onRangeEnd = null; }

  unload() { this._req++; this._hidePlay(); this.pause(); this._loadDone(); this.range = null; this.v.removeAttribute('src'); this.v.load(); this.gameId = null; }

  /**
   * スクラブ（トラックパッドの2本指ドラッグで前後に動かす）。
   * 前のシークが終わるまで次の位置をためておき、10GBの映像でも引っかからないようにする。
   */
  scrubBy(sec, { clampToRange = false } = {}) {
    if (!this.v.getAttribute('src')) return;
    let lo = 0, hi = this.duration || 0;
    if (clampToRange && this.range) { lo = this.range.start; hi = this.range.end; }
    const base = this._scrubTarget ?? this.v.currentTime;
    this._scrubTarget = clamp(base + sec, lo, hi);
    if (!this._scrubbing) this._scrubSeek();
  }
  _scrubSeek() {
    if (this._scrubTarget == null) { this._scrubbing = false; return; }
    this._scrubbing = true;
    const t = this._scrubTarget;
    this._scrubTarget = null;
    const done = () => { this.v.removeEventListener('seeked', done); clearTimeout(to); this._scrubSeek(); };
    const to = setTimeout(done, 600);
    this.v.addEventListener('seeked', done);
    this.v.currentTime = t;
  }

  _schedule() { if (this.v.requestVideoFrameCallback) this.v.requestVideoFrameCallback(this._tick); }
  _tick() { this._check(); if (!this.v.paused) this._schedule(); }
  _check() {
    const r = this.range;
    if (!r && !this.v.paused) { // トリミングに入ったら、その終わりへ飛ぶ（最後までなら止める）
      const c = this.cutAt(this.v.currentTime);
      if (c) {
        if (c.e >= this.duration - 0.2) { this.pause(); this.v.currentTime = Math.max(0, c.s - 0.05); } else this.v.currentTime = c.e;
        if (this.onCutSkip) this.onCutSkip(c);
      }
      return;
    }
    if (!r || this.v.paused) return;
    if (this.v.currentTime >= r.end - 0.03 || this.v.currentTime < r.start - 1) {
      if (this.v.currentTime < r.start - 1) { this.range = null; return; } // 利用者が範囲外へ移動した
      if (this.loop) { this.v.currentTime = r.start; return; }
      this.pause();
      const cb = this.onRangeEnd;
      this.range = null;
      this.onRangeEnd = null;
      if (cb) cb();
    }
  }
}

Player.sound = false; // 音を出すか（開いている間だけ。保存しない）
/** 画面を開いたときに自動で再生してよいか（省データと分かる端末では始めない） */
Player.autoplayOk = () => !(typeof navigator !== 'undefined' && navigator.connection && navigator.connection.saveData);
{
  const svg = (d) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const spk = '<path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/>';
  Player.ICONS = {
    sound: svg(spk + '<path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>'),
    muted: svg(spk + '<path d="M16 9l5 6M21 9l-5 6"/>'),
    full: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
    exit: svg('<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>'),
  };
}
Player.muted = () => !Player.sound;

/**
 * トラックパッドの2本指ドラッグで操作できるようにする。
 *  横: 右へ動かすと進む（再生方向）・左へ動かすと戻る（逆再生方向）。速く動かすほど大きく進む
 *  再生中に触ったら一時停止し、指を離して少したつと再生に戻る
 * opts.getPlayer: () => Player, opts.clampToRange: クリップの範囲内だけで動かす, opts.onScrub: 動かしたとき
 */
function gestureDir() {
  const s = (S.db && S.db.settings) || S.localSettings || {};
  const natural = s.naturalScroll !== false; // macOS の「ナチュラルなスクロール」（既定はオン）
  return (natural ? -1 : 1) * (s.gestureInvert ? -1 : 1);
}
function scrubSeconds(dx) { return dx * (1 / 50 + Math.min(Math.abs(dx), 80) * 0.0009); }
function attachScrub(target, opts) {
  let hud = null, hideT = 0, resumeT = 0, wasPlaying = false, active = false;
  const box = opts.hudParent || target;
  target.addEventListener('wheel', (e) => {
    if (e.ctrlKey) return;                              // ピンチは別の操作
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return; // 縦スクロールはそのまま
    const P = opts.getPlayer();
    if (!P || !P.v.getAttribute('src')) return;
    e.preventDefault();
    if (!active) { active = true; wasPlaying = !P.paused; if (wasPlaying) P.pause(); }
    const sec = scrubSeconds(e.deltaX * gestureDir());
    if (!opts.clampToRange) P.clearRange();
    P.scrubBy(sec, { clampToRange: !!opts.clampToRange });
    if (opts.onScrub) opts.onScrub(sec);
    if (!hud) { hud = document.createElement('div'); hud.className = 'scrubhud'; box.appendChild(hud); }
    const t = P._scrubTarget ?? P.time;
    hud.innerHTML = `<b>${sec >= 0 ? '▶▶' : '◀◀'}</b> ${fmtTime(t, true)}`;
    hud.classList.add('on');
    clearTimeout(hideT); clearTimeout(resumeT);
    hideT = setTimeout(() => hud && hud.classList.remove('on'), 700);
    resumeT = setTimeout(() => { active = false; if (wasPlaying) P.play(); }, 350);
  }, { passive: false });
}

/** 再生エラー時の案内文 */
function playErrorHtml(g) {
  if (!g) return '<div><b>映像を読み込めません</b></div>';
  const v = g.video || {};
  const src = gameSource(g);
  const block = (head, body, retry = false) => `<div><b>${head}</b></div><div>${esc(g.title)}</div><small>${body}</small>${retry ? '<button type="button" class="btn sm" data-vretry>再読み込み</button>' : ''}`;
  if (!src.url && S.offline) return block('オフラインでは、この映像を再生できません', `${HERE}に保存していない試合です。インターネットにつながっているときに、「試合映像」の「編集 ▾」→「${HERE}に保存」をしておくと、オフラインでも使えます。`);
  if (!src.url) {
    if (v.state === 'copying') return block('まだ再生できません', '追加した人のPCで、チームのフォルダに準備しています（「試合映像」タブで確認できます）。');
    if (v.state === 'ready') return window.KFR_WEB ? block('映像がまだ Google ドライブに届いていません', '届くと再生できます（1分ごとに確かめます）。', true) : block('まだこのPCに届いていません', 'Google ドライブ（パソコン版）の同期が終わると再生できます。Google ドライブにログインしているか確認してください。', true);
    return block('この映像を再生できません', `${HERE}にもチームのフォルダにも映像が見つかりません。`);
  }
  if (window.KFR_WEB && src.where === 'team' && !KFR_WEB.tokenOk()) return block('続けるには確認が必要です', 'しばらく時間がたったので、映像を読めません。画面の上の「続ける」を押すと、続きから見られます。', true);
  // ウェブ版・Mac 版の Google でサインイン（ver2）は Google ドライブから直接読むので、パソコン版・Finder の案内は出さない
  if (src.where === 'team' && (window.KFR_WEB || (S.team && S.team.cloud))) return block('チームのフォルダの映像を読み込めませんでした', `インターネットにつながっているか確認して、もう一度お試しください。よく使う試合は「編集 ▾」→「${HERE}に保存」にすると、速く再生できます。`, true);
  if (src.where === 'team') return block('チームのフォルダの映像を読み込めませんでした', 'Google ドライブ（パソコン版）が動いているか、ネット接続を確認してください。よく使う試合は Finder でファイルを右クリック →「オフラインで使用可能にする」にすると、速く再生できます。', true);
  return block('この映像を再生できません', `${HERE}のファイルが移動・削除されたか、再生できない形式（${esc(g.vcodec || '不明')}）です。「試合映像」タブの「編集 ▾」から元ファイルを選び直してください。`, true);
}

/* kfr-build:2.27.0-web-20261229-114353 */

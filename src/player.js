'use strict';
/**
 * 試合映像を再生する共通プレイヤー。
 * クリップは「試合映像のどこからどこまで」という情報だけなので、
 * 元映像をシークして範囲だけ再生する（10GBの映像でもファイルを切り出さずに済む）。
 */
class Player {
  constructor(video, { onError } = {}) {
    this.v = video;
    this.gameId = null;
    this.range = null;       // { start, end }
    this.loop = false;
    this.onRangeEnd = null;
    this.onErrorCb = onError;
    this._tick = this._tick.bind(this);
    video.addEventListener('play', () => this._schedule());
    video.addEventListener('timeupdate', () => this._check());
    video.addEventListener('error', () => {
      if (!this.v.getAttribute('src')) return;
      const g = game(this.gameId);
      this.onErrorCb && this.onErrorCb(g);
    });
  }

  get time() { return this.v.currentTime || 0; }
  get duration() { return this.v.duration || (game(this.gameId) || {}).duration || 0; }
  get paused() { return this.v.paused; }

  /** 試合映像を読み込み、t 秒へ移動 */
  async load(gameId, t = 0, autoplay = false) {
    const g = game(gameId);
    if (!g) return false;
    const url = gameUrl(g);
    if (this.gameId !== gameId || this.v.getAttribute('src') !== url) {
      this.gameId = gameId;
      this.v.src = url;
      const ok = await new Promise((res) => {
        const done = (v) => { this.v.removeEventListener('loadedmetadata', y); this.v.removeEventListener('error', n); res(v); };
        const y = () => done(true), n = () => done(false);
        this.v.addEventListener('loadedmetadata', y);
        this.v.addEventListener('error', n);
      });
      if (!ok) return false;
    }
    await this.seek(t);
    if (autoplay) this.play();
    return true;
  }

  seek(t) {
    return new Promise((res) => {
      const target = clamp(t, 0, this.duration || t);
      if (Math.abs(this.v.currentTime - target) < 0.001) return res();
      const done = () => { this.v.removeEventListener('seeked', done); clearTimeout(to); res(); };
      const to = setTimeout(done, 4000);
      this.v.addEventListener('seeked', done);
      this.v.currentTime = target;
    });
  }

  play() { const p = this.v.play(); if (p) p.catch(() => {}); }
  pause() { this.v.pause(); }
  toggle() { this.v.paused ? this.play() : this.pause(); }
  rate(r) { this.v.playbackRate = r; }
  step(frames) {
    const fps = (game(this.gameId) || {}).fps || 30;
    this.pause();
    this.v.currentTime = clamp(this.v.currentTime + frames / fps, 0, this.duration);
  }
  skip(sec) { this.v.currentTime = clamp(this.v.currentTime + sec, 0, this.duration); }

  /** クリップ範囲だけ再生 */
  async playRange(gameId, start, end, { loop = this.loop, onEnd = null, autoplay = true } = {}) {
    this.range = null;
    const ok = await this.load(gameId, start, false);
    if (!ok) return false;
    this.range = { start, end };
    this.loop = loop;
    this.onRangeEnd = onEnd;
    if (autoplay) this.play();
    return true;
  }
  clearRange() { this.range = null; this.onRangeEnd = null; }

  unload() { this.pause(); this.range = null; this.v.removeAttribute('src'); this.v.load(); this.gameId = null; }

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
  if (!g) return '映像を読み込めません。';
  const v = g.video || {};
  const src = gameSource(g);
  if (!src.url) {
    if (v.state === 'copying') return `<b>まだ再生できません</b><br>${esc(g.title)}<br><small>追加した人のPCで、チームのフォルダに準備しています（「試合映像」タブで確認できます）。</small>`;
    if (v.state === 'ready') return `<b>まだこのPCに届いていません</b><br>${esc(g.title)}<br><small>Google ドライブ（パソコン版）の同期が終わると再生できます。Google ドライブにログインしているか確認してください。</small>`;
    return `<b>この映像を再生できません</b><br>${esc(g.title)}<br><small>このPCにもチームのフォルダにも映像が見つかりません。</small>`;
  }
  if (src.where === 'team') return `<b>チームのフォルダの映像を読み込めませんでした</b><br>${esc(g.title)}<br><small>Google ドライブ（パソコン版）が動いているか、ネット接続を確認してください。よく使う試合は Finder でファイルを右クリック →「オフラインで使用可能にする」にすると、速く再生できます。</small>`;
  return `<b>この映像を再生できません</b><br>${esc(g.title)}<br><small>このPCのファイルが移動・削除されたか、再生できない形式（${esc(g.vcodec || '不明')}）です。「試合映像」タブの「…」から元ファイルを選び直してください。</small>`;
}

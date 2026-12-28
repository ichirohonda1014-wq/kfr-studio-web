'use strict';
/*
 * Web 版の「書き出し」: 映像を再生しながら録画して、1本の動画ファイルにする（利用者の指定。ブラウザだけで無料）
 *  - 見えない <video> でクリップの範囲を順に再生し、絵を <canvas> に描いて録画する（MediaRecorder）
 *  - テロップ（Aa の「#番号 行名」・キャプション）と「最初の3秒にタイトル」は、Mac 版（ffmpeg）と同じ位置・大きさで描く
 *  - 音は AudioContext で録画に入れる（スピーカーからは鳴らさない）
 *  - 書き出しには、再生と同じ時間がかかる。画面を閉じたり別のタブにしたりすると止まる
 * 映像は Service Worker 経由（media/<ファイルID>）で同じサイトから読むので、canvas に描いても録画できる。
 */
window.KFR_REC = (() => {
  const PRESETS = { '1080p': [1920, 1080], '720p': [1280, 720], '480p': [854, 480] };
  const TYPES = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const once = (el, ev, ms = 30000) => new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error('映像の読み込みに時間がかかりすぎました。通信を確かめてください')), ms);
    el.addEventListener(ev, () => { clearTimeout(to); res(); }, { once: true });
    el.addEventListener('error', () => { clearTimeout(to); rej(new Error(`映像を読み込めませんでした（${(el.error && el.error.code) || ''} ${(el.error && el.error.message) || ''}）`)); }, { once: true });
  });

  function supported() { return typeof MediaRecorder !== 'undefined' && !!HTMLCanvasElement.prototype.captureStream; }
  function pickType() { return TYPES.find((t) => { try { return MediaRecorder.isTypeSupported(t); } catch (_) { return false; } }) || ''; }
  const extOf = (type) => (/mp4/.test(type) ? '.mp4' : '.webm');

  function drawText(ctx, W, H, it, t) {
    const tp = it.telop && (it.telop.text || it.telop.sub) ? it.telop : null;
    if (tp) {
      const big = Math.round(H / 22), small = Math.round(H / 32), x = Math.round(W / 45);
      let y = Math.round(H * 0.07);
      const lines = [];
      if (tp.sub) lines.push([tp.sub, small, 600]);
      if (tp.text) lines.push([tp.text, big, 800]);
      for (const [txt, size, weight] of lines) {
        ctx.font = `${weight} ${size}px -apple-system, "Hiragino Sans", "Hiragino Kaku Gothic ProN", sans-serif`;
        ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(3, size / 7); ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.fillStyle = '#fff';
        ctx.textBaseline = 'bottom';
        ctx.strokeText(txt, x, H - y); ctx.fillText(txt, x, H - y);
        y += Math.round(size * 1.3);
      }
    } else if (it.burnTitle && it.title && t < 3) {
      const fs = Math.round(H / 26), pad = Math.round(fs / 2), x = Math.round(W / 40);
      ctx.font = `700 ${fs}px -apple-system, "Hiragino Sans", sans-serif`; ctx.textBaseline = 'bottom';
      const w = ctx.measureText(it.title).width;
      const yb = H - Math.round(H / 18);
      ctx.fillStyle = 'rgba(11,42,91,.8)'; ctx.fillRect(x - pad, yb - fs - pad, w + pad * 2, fs + pad * 2);
      ctx.fillStyle = '#fff'; ctx.fillText(it.title, x, yb);
    }
  }

  /**
   * items: [{ url, start, end, title, telop?: { text, sub }, burnTitle }]
   * 戻り値: { blob, ext, type }
   */
  async function record(items, { preset = '720p', gapSeconds = 0, onProgress = () => {}, cancelled = () => false } = {}) {
    if (!supported()) throw new Error('このブラウザでは書き出しができません（Safari・Chrome の新しい版で開いてください）');
    const type = pickType();
    const [W, H] = PRESETS[preset] || PRESETS['720p'];
    const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    const v = document.createElement('video');
    v.playsInline = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
    v.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
    document.body.appendChild(v);
    const AC = window.AudioContext || window.webkitAudioContext;
    const ac = AC ? new AC() : null;
    let dest = null;
    if (ac) { try { await ac.resume(); } catch (_) {} dest = ac.createMediaStreamDestination(); ac.createMediaElementSource(v).connect(dest); }
    const stream = canvas.captureStream(30);
    if (dest) for (const tr of dest.stream.getAudioTracks()) stream.addTrack(tr);
    const rec = new MediaRecorder(stream, type ? { mimeType: type, videoBitsPerSecond: H >= 1080 ? 8e6 : H >= 720 ? 5e6 : 2.5e6 } : undefined);
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const total = items.reduce((s, it) => s + Math.max(0.1, it.end - it.start), 0) + gapSeconds * Math.max(0, items.length - 1) || 1;
    let done = 0;
    const black = () => { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); };
    const frame = (it) => {
      black();
      const vw = v.videoWidth || W, vh = v.videoHeight || H;
      const sc = Math.min(W / vw, H / vh), dw = vw * sc, dh = vh * sc;
      ctx.drawImage(v, (W - dw) / 2, (H - dh) / 2, dw, dh);
      drawText(ctx, W, H, it, v.currentTime - it.start);
    };
    black();
    rec.start(1000);
    rec.pause();
    try {
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (cancelled()) throw Object.assign(new Error('中止しました'), { cancelled: true });
        if (v.dataset.src !== it.url) { v.dataset.src = it.url; v.src = it.url; await once(v, 'loadedmetadata'); }
        v.currentTime = it.start; await once(v, 'seeked');
        frame(it);
        rec.resume();
        await v.play();
        await new Promise((resolve, reject) => {
          const tick = async () => {
            if (cancelled()) { v.pause(); return reject(Object.assign(new Error('中止しました'), { cancelled: true })); }
            // 画面が隠れると絵が描けない（止まった絵が録画される）ので、見えるようになるまで録画と再生を止めて待つ
            if (document.visibilityState === 'hidden') {
              v.pause(); rec.pause();
              onProgress(Math.min(0.999, (done + Math.max(0, v.currentTime - it.start)) / total), '一時停止中（この画面に戻ると続きを録画します）');
              await new Promise((r) => { const f = () => { if (document.visibilityState !== 'hidden') { document.removeEventListener('visibilitychange', f); r(); } }; document.addEventListener('visibilitychange', f); });
              rec.resume(); await v.play();
            }
            frame(it);
            onProgress(Math.min(0.999, (done + Math.max(0, v.currentTime - it.start)) / total), `${i + 1}/${items.length}  ${it.title || ''}`);
            if (v.currentTime >= it.end || v.ended) { v.pause(); return resolve(); }
            if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(tick); else setTimeout(tick, 33);
          };
          tick();
          v.onerror = () => reject(new Error(`再生中に映像を読み込めなくなりました（${(v.error && v.error.code) || ''} ${(v.error && v.error.message) || ''}）`));
        });
        rec.pause();
        done += Math.max(0.1, it.end - it.start);
        if (gapSeconds > 0 && i < items.length - 1) { black(); rec.resume(); await sleep(gapSeconds * 1000); rec.pause(); done += gapSeconds; }
      }
      const stopped = new Promise((r) => { rec.onstop = r; });
      rec.resume(); await sleep(150); rec.stop(); await stopped;
      onProgress(1, '書き出しました');
      const t = rec.mimeType || type || 'video/webm';
      return { blob: new Blob(chunks, { type: t.split(';')[0] }), ext: extOf(t), type: t };
    } finally {
      try { if (rec.state !== 'inactive') rec.stop(); } catch (_) {}
      for (const tr of stream.getTracks()) tr.stop();
      try { v.onerror = null; v.pause(); v.removeAttribute('src'); v.load(); } catch (_) {}
      v.remove();
      if (ac) ac.close().catch(() => {});
    }
  }

  /** ブラウザのダウンロードとして保存する */
  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  return { record, download, supported, drawText, PRESETS };
})();

/* kfr-build:2.22.0-web-20261228-230240 */

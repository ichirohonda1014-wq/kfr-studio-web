'use strict';
/*
 * Web 版の動画の変換（v2.2。本多の指定: ウェブ版の「映像の追加」「選手に送る」を Mac 版に近づける）
 *  - ブラウザの中だけで、切り出し・変換・つなげるをする（映像を外のサーバーに送らない）
 *  - 部品は Mediabunny 1.66.8（MPL-2.0。webapp/vendor/mediabunny.js。中身は変えていない）。使うときだけ読み込む
 *  - できた動画は、端末の中の一時的な置き場所（OPFS）に書く。長い試合でもメモリーに全部は載せない。
 *    OPFS に書けない古いブラウザではメモリーに置くので、小さいものだけ
 *  - 画質・大きさの決まりは Mac 版（lib/ffmpeg.js）に合わせる
 */
window.KFR_CONV = (() => {
  const TMP = 'kfr-tmp';
  const MEM_MAX = 400e6; // OPFS に書けないときの上限
  let libP = null;
  const lib = () => libP || (libP = import('./vendor/mediabunny.js').catch((e) => { libP = null; throw new Error('動画の部品を読み込めませんでした。インターネット接続を確かめてください（' + e.message + '）'); }));
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  const MSG_MAC = 'Mac 版を使ってください';

  /** このブラウザで mp4（H.264 と AAC）を作れるか。1回だけ調べる */
  let canP = null;
  const supported = () => canP || (canP = (async () => {
    if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined' || typeof VideoDecoder === 'undefined') return false;
    const MB = await lib();
    return (await MB.canEncodeVideo('avc', { width: 1280, height: 720, bitrate: 4e6 })) && (await MB.canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000, bitrate: 128e3 }));
  })().catch(() => { canP = null; return false; }));

  // ---------------------------------------------------------------- 順番と中止
  let chain = Promise.resolve();
  /** 変換は重いので1つずつ。終わるまで画面を暗くしない */
  function queue(fn) {
    const p = chain.then(async () => {
      busy++; let lock = null;
      const wake = async () => { try { if (document.visibilityState === 'visible') lock = await navigator.wakeLock.request('screen'); } catch (_) {} };
      document.addEventListener('visibilitychange', wake);
      await wake();
      try { return await fn(); } finally { busy--; document.removeEventListener('visibilitychange', wake); if (lock) lock.release().catch(() => {}); }
    });
    chain = p.catch(() => {});
    return p;
  }
  let busy = 0;
  window.addEventListener('beforeunload', (e) => { if (busy) { e.preventDefault(); e.returnValue = ''; } });
  const stopped = () => Object.assign(new Error('中止しました'), { cancelled: true });

  // ---------------------------------------------------------------- 書き込み先
  let seq = 0, cleaned = null;
  /** 前に途中で閉じたときの残りを消す（別のタブで使っているかもしれないので、1日より古いものだけ） */
  const clean = () => cleaned || (cleaned = (async () => {
    try {
      const d = await (await navigator.storage.getDirectory()).getDirectoryHandle(TMP, { create: true });
      for await (const name of d.keys()) if (Date.now() - (+name.split('-')[0] || 0) > 864e5) await d.removeEntry(name).catch(() => {});
    } catch (_) {}
  })());
  async function makeTarget(MB, bytes) {
    await clean();
    let fh = null, dir = null, w = null, ended = null;
    const name = `${Date.now()}-${++seq}-${Math.random().toString(36).slice(2, 8)}.mp4`;
    try {
      dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(TMP, { create: true });
      fh = await dir.getFileHandle(name, { create: true });
      w = await fh.createWritable();
    } catch (_) { if (dir && fh) dir.removeEntry(name).catch(() => {}); w = null; }
    if (w) {
      const est = await navigator.storage.estimate().catch(() => null);
      if (est && est.quota && est.quota - est.usage < bytes * 1.1) {
        await w.abort().catch(() => {}); dir.removeEntry(name).catch(() => {});
        throw new Error(`この端末の空きが足りません（あと約 ${(bytes * 1.1 / 1e9).toFixed(1)}GB 必要です）。不要なものを消すか、Mac 版を使ってください`);
      }
      // 途中でやめたときに確実に消せるよう、書き込みの口は自分で持つ
      const ws = new WritableStream({ write: (c) => w.write(c), close: () => (ended = w.close()), abort: () => (ended = w.abort()) });
      return { target: new MB.StreamTarget(ws, { chunked: true, chunkSize: 4 * 1024 * 1024 }), disk: true,
        blob: async () => fh.getFile(), drop: async () => {
          await (ended || w.abort()).catch(() => {});
          for (let i = 0; i < 10; i++) { try { await dir.removeEntry(name); return; } catch (e) { if (e.name === 'NotFoundError') return; await new Promise((r) => setTimeout(r, 200)); } } // 書き込みが片づくまで少し待つ
        } };
    }
    if (bytes > MEM_MAX) throw new Error('このブラウザでは、長い映像の変換ができません。ブラウザを新しくするか、Mac 版を使ってください');
    const t = new MB.BufferTarget();
    return { target: t, disk: false, blob: async () => new Blob([t.buffer], { type: 'video/mp4' }), drop: async () => {} };
  }
  const makeOutput = (MB, T) => new MB.Output({ format: new MB.Mp4OutputFormat({ fastStart: T.disk ? 'reserve' : 'in-memory' }), target: T.target });

  // ---------------------------------------------------------------- 読み込み元
  /** src: Blob、または { size, read(start, end) → Uint8Array }（Google ドライブの映像を必要な所だけ） */
  function open(MB, src) {
    const source = src instanceof Blob ? new MB.BlobSource(src)
      : new MB.CustomSource({ getSize: () => src.size, read: src.read, prefetchProfile: 'network', maxCacheSize: 48 * 1024 * 1024 });
    return new MB.Input({ source, formats: MB.ALL_FORMATS });
  }
  /** 映像の形式を読む（Mac 版の probe と同じ形）。読めない形式は null */
  async function probe(src) {
    const MB = await lib();
    const input = open(MB, src);
    try {
      const v = await input.getPrimaryVideoTrack(); if (!v) return null;
      const a = await input.getPrimaryAudioTrack();
      const st = await v.computePacketStats(120).catch(() => null);
      const fmt = (await input.getFormat()).name || '';
      const t0 = Math.max(0, await input.getFirstTimestamp()); // ts などは 0 から始まらない
      return {
        duration: (await input.computeDuration()) - t0, width: await v.getDisplayWidth(), height: await v.getDisplayHeight(),
        fps: st ? Math.round(st.averagePacketRate * 100) / 100 : 0,
        vcodec: ({ avc: 'h264' })[await v.getCodec()] || (await v.getCodec()) || '', acodec: a ? (await a.getCodec()) || '不明' : '', hasAudio: !!a,
        mp4: /mp4|quicktime/i.test(fmt), format: fmt, canDecode: await v.canDecode(),
      };
    } catch (_) { return null; } finally { input.dispose(); }
  }
  const vbpsOf = (h) => (h <= 540 ? 3e6 : h <= 720 ? 6e6 : h <= 1080 ? 10e6 : 24e6); // Mac 版 uploadPlan と同じ

  // ---------------------------------------------------------------- 変換の本体
  /**
   * 1本を mp4 にする。opt: { start, end, box: {w, h}, maxHeight, vbps, gop, fps, force, stereo, onProgress, cancelled }
   * force でなければ、H.264・HEVC はそのまま入れ替えるだけ（画質が落ちず速い）
   */
  async function run(src, opt = {}) {
    const MB = await lib();
    const input = open(MB, src);
    let T = null, timer = 0;
    try {
      const v = await input.getPrimaryVideoTrack(); if (!v) throw new Error('映像が入っていないファイルです');
      const a = await input.getPrimaryAudioTrack();
      const dur = opt.end != null ? opt.end - (opt.start || 0) : (await input.computeDuration()) - Math.max(0, await input.getFirstTimestamp());
      const W = await v.getDisplayWidth(), H0 = await v.getDisplayHeight(), codec = await v.getCodec();
      const copyable = !opt.force && opt.start == null && ['avc', 'hevc'].includes(codec);
      const h = opt.box ? opt.box.h : even(Math.min(opt.maxHeight || 2160, H0)), w = opt.box ? opt.box.w : even(W * h / H0);
      const vbps = opt.vbps || vbpsOf(h);
      T = await makeTarget(MB, copyable ? src.size : (vbps + 128e3) * dur / 8);
      const conv = await MB.Conversion.init({
        input, output: makeOutput(MB, T), tracks: 'primary', showWarnings: false, tags: {},
        ...(opt.start != null || opt.end != null ? { trim: { start: opt.start || 0, end: opt.end } } : {}),
        video: copyable ? {} : { codec: 'avc', width: w, height: h, fit: 'contain', bitrate: vbps, keyFrameInterval: opt.gop || 2, forceTranscode: true, allowTransformationMetadata: false, ...(opt.fps ? { frameRate: opt.fps } : {}) },
        audio: { codec: 'aac', ...(copyable ? {} : { bitrate: 128e3, numberOfChannels: 2, sampleRate: 48000, forceTranscode: true }) },
      });
      const lost = conv.discardedTracks.find((d) => d.track.type === 'video' || (a && d.track.type === 'audio'));
      if (!conv.isValid || lost) throw new Error(`${lost && lost.track.type === 'audio' ? '音声' : '映像'}の形式がこのブラウザでは変換できません。${MSG_MAC}`);
      conv.onProgress = (r) => opt.onProgress && opt.onProgress(Math.min(1, r));
      let stop = false;
      timer = setInterval(() => { if (!stop && opt.cancelled && opt.cancelled()) { stop = true; conv.cancel().catch(() => {}); } }, 300);
      try { await conv.execute(); } catch (e) { throw stop ? stopped() : e; }
      const blob = await T.blob();
      if (!blob.size) throw new Error('変換した動画が空でした。もう一度やり直してください');
      return { blob, width: copyable ? W : w, height: copyable ? H0 : h, transcoded: !copyable, drop: T.drop };
    } catch (e) { if (T) await T.drop(); throw e; } finally { clearInterval(timer); input.dispose(); }
  }

  const same = (x, y) => {
    const u = (d) => (d == null ? null : d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
    const p = u(x), q = u(y); if (!p || !q) return p === q;
    return p.length === q.length && p.every((b, i) => b === q[i]);
  };
  /** 変換せずにつなげられるか: 形式と、絵・音の設定が同じ */
  async function sameShape(MB, srcs) {
    const ins = srcs.map((s) => open(MB, s));
    try {
      const cs = [];
      for (const i of ins) {
        const v = await i.getPrimaryVideoTrack(), a = await i.getPrimaryAudioTrack(); if (!v) return false;
        cs.push({ c: await v.getCodec(), rot: await v.getRotation(), v: await v.getDecoderConfig(), a: a && await a.getDecoderConfig(), ac: a ? await a.getCodec() : '' });
      }
      const f = cs[0];
      return ['avc', 'hevc'].includes(f.c) && !!f.v && !f.rot && cs.every((x) => x.c === f.c && !x.rot && x.v && x.v.codec === f.v.codec && x.v.codedWidth === f.v.codedWidth && x.v.codedHeight === f.v.codedHeight
        && same(x.v.description, f.v.description) && x.ac === f.ac && ['aac', 'mp3', ''].includes(x.ac)
        && (!f.a || (x.a.sampleRate === f.a.sampleRate && x.a.numberOfChannels === f.a.numberOfChannels && same(x.a.description, f.a.description))));
    } finally { ins.forEach((i) => i.dispose()); }
  }
  /** 音のない映像のために、無音の音声だけの動画を作る */
  async function silence(MB, sec) {
    const t = new MB.BufferTarget();
    const out = new MB.Output({ format: new MB.Mp4OutputFormat({ fastStart: 'in-memory' }), target: t });
    const s = new MB.AudioSampleSource({ codec: 'aac', bitrate: 128e3 }); out.addAudioTrack(s); await out.start();
    for (let at = 0; at < sec; at += 1) {
      const n = Math.max(1024, Math.round(Math.min(1, sec - at) * 48000));
      const x = new MB.AudioSample({ data: new Float32Array(n * 2), format: 'f32', numberOfChannels: 2, sampleRate: 48000, timestamp: at });
      await s.add(x); x.close();
    }
    await out.finalize();
    return new Blob([t.buffer]);
  }
  /** 同じ形の映像を、変換せずに1本につなげる。sil[i] は音のない映像に足す無音 */
  async function concat(MB, srcs, sil, { onProgress, cancelled }) {
    const T = await makeTarget(MB, srcs.reduce((t, s) => t + s.size, 0));
    const all = [];
    try {
      const segs = [];
      for (let i = 0; i < srcs.length; i++) {
        const inp = open(MB, srcs[i]); all.push(inp);
        let ain = inp; if (sil[i]) { ain = open(MB, sil[i]); all.push(ain); }
        const v = await inp.getPrimaryVideoTrack(), a = await ain.getPrimaryAudioTrack();
        segs.push({ v, a, v0: await v.getFirstTimestamp(), vs: await v.computePacketStats(200), as: a && await a.computePacketStats(200), end: await v.computeDuration(), aEnd: a ? await a.computeDuration() : 0 });
      }
      // それぞれの始まりを 0 にそろえ、絵と音の長いほうの終わりから次を始める（ずれがたまらない）
      let at = 0;
      for (const s of segs) { s.at = at; at += Math.max(s.end, s.aEnd) - s.v0; }
      const total = at, out = makeOutput(MB, T);
      const vs = new MB.EncodedVideoPacketSource(await segs[0].v.getCodec());
      const count = (k) => Math.ceil(segs.reduce((t, s) => t + (s[k] ? s[k].averagePacketRate * (s.end - s.v0 + 2) * 1.35 : 0), 1000));
      out.addVideoTrack(vs, { maximumPacketCount: count('vs') });
      const as = segs[0].a ? new MB.EncodedAudioPacketSource(await segs[0].a.getCodec()) : null;
      if (as) out.addAudioTrack(as, { maximumPacketCount: count('as') });
      await out.start();
      let dead = null;
      const pump = async (key, dst) => {
        let meta = { decoderConfig: await segs[0][key].getDecoderConfig() };
        for (const s of segs) {
          let i = 0;
          for await (const p of new MB.EncodedPacketSink(s[key]).packets()) {
            if (dead) throw dead;
            if ((++i & 63) === 0 && cancelled && cancelled()) throw stopped();
            const ts = p.timestamp - s.v0 + s.at;
            if (key === 'a' && ts < s.at - 1e-6) continue; // 絵より前の音は捨てる（前の映像の音と重なるため）
            await dst.add(p.clone({ timestamp: Math.max(0, ts) }), meta); meta = undefined;
            if (key === 'v' && onProgress) onProgress(Math.min(1, ts / total));
          }
        }
        dst.close();
      };
      const guard = (p) => p.catch((e) => { dead = dead || e; throw e; });
      const rs = await Promise.allSettled([guard(pump('v', vs)), as ? guard(pump('a', as)) : null]);
      if (rs.some((r) => r.status === 'rejected')) { await out.cancel().catch(() => {}); throw dead; }
      await out.finalize();
      return { blob: await T.blob(), duration: total, drop: T.drop };
    } catch (e) { await T.drop(); throw e; } finally { all.forEach((i) => i.dispose()); }
  }

  /** 複数の映像を1本につなげる。形がそろっていれば変換しない。違えば1本目の大きさにそろえて変換してからつなげる */
  async function join(srcs, infos, opt = {}) {
    const MB = await lib();
    const none = srcs.map(() => null);
    if (await sameShape(MB, srcs)) { const r = await concat(MB, srcs, none, opt); return { ...r, height: infos[0].height, transcoded: false }; }
    const box = { w: even(infos[0].width), h: even(infos[0].height) };
    if (box.h > 2160) { box.w = even(box.w * 2160 / box.h); box.h = 2160; }
    const fps = infos[0].fps > 0 && infos[0].fps < 121 ? infos[0].fps : 30;
    const total = infos.reduce((t, i) => t + i.duration, 0) || 1;
    const tmp = [];
    try {
      let done = 0;
      for (let i = 0; i < srcs.length; i++) {
        tmp.push(await run(srcs[i], { force: true, box, fps, vbps: vbpsOf(box.h), cancelled: opt.cancelled, onProgress: (r) => opt.onProgress && opt.onProgress(0.95 * (done + r * infos[i].duration) / total) }));
        done += infos[i].duration;
      }
      const sil = [...none];
      if (infos.some((i) => i.hasAudio)) for (let i = 0; i < infos.length; i++) if (!infos[i].hasAudio) sil[i] = await silence(MB, infos[i].duration);
      const blobs = tmp.map((t) => t.blob);
      const r = await concat(MB, blobs, sil, { cancelled: opt.cancelled, onProgress: (x) => opt.onProgress && opt.onProgress(0.95 + 0.05 * x) });
      return { ...r, height: box.h, transcoded: true };
    } finally { for (const t of tmp) await t.drop(); }
  }

  /** ブラウザでそのまま再生できない映像のサムネイル（JPEG）。読めなければ null */
  async function thumb(src, at, width = 480) {
    const MB = await lib(); const input = open(MB, src);
    try {
      const v = await input.getPrimaryVideoTrack();
      const s = await new MB.VideoSampleSink(v).getSample((await v.getFirstTimestamp()) + at); if (!s) return null;
      const c = document.createElement('canvas'); c.width = width; c.height = Math.round(width * (await v.getDisplayHeight()) / (await v.getDisplayWidth()));
      s.draw(c.getContext('2d'), 0, 0, c.width, c.height); s.close();
      return await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.82));
    } catch (_) { return null; } finally { input.dispose(); }
  }

  return {
    supported, probe, queue, thumb, busy: () => busy > 0,
    /** 選手に送るクリップ（720p まで） */
    cut: (src, start, end, opt = {}) => run(src, { ...opt, force: true, start, end, maxHeight: 720, vbps: 4e6 }),
    /** 選手用の軽い版（試合まるごと・720p まで） */
    lite: (src, opt = {}) => run(src, { ...opt, force: true, maxHeight: 720, vbps: 2.2e6 }),
    /** 追加する映像を mp4 にする。force: mp4 なのに再生できないとき */
    convert: (src, opt = {}) => run(src, opt),
    join,
  };
})();

/* kfr-build:2.2.0-web-20261218-1526 */

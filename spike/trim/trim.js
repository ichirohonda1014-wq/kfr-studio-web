'use strict';
/*
 * 試作（段階2 ⑤）: ブラウザの中で、トリミングした部分の中身だけを映像から抜く。
 * **配るウェブ版には入れない**（make-web.command はコピーしない）。画面は page.js、組み立ては scripts/dev/make-trimtest.command、
 * 結果は docs/ウェブ版_映像の削除と古い形式の調査.md
 *  - 映像は変換しない。残すコマの時刻と全体の長さは変えない（Mac 版 lib/ffmpeg.js の trimFile と同じ考え方）
 *  - 音は、抜いた所を「無音の1こま」に置きかえる（Mac 版は全体を作り直すが、こちらは残す部分の音がそのまま）
 *  - 元の映像には書かない。できたものは、渡された別のファイル（端末の中）に書く
 */
window.KFRTrimTest = (() => {
  const LIST = { metadataOnly: true }; // 中身を読まずに、時刻だけを知る
  const lib = () => import('./mediabunny.js');

  /** 無音の1こま（元の音と同じ形） */
  async function silent(MB, rate, ch) {
    const t = new MB.BufferTarget(), out = new MB.Output({ format: new MB.Mp4OutputFormat(), target: t });
    const s = new MB.AudioSampleSource({ codec: 'aac', bitrate: 128e3 });
    out.addAudioTrack(s); await out.start();
    const x = new MB.AudioSample({ data: new Float32Array(rate * ch), format: 'f32', numberOfChannels: ch, sampleRate: rate, timestamp: 0 });
    await s.add(x); x.close(); await out.finalize();
    const inp = new MB.Input({ source: new MB.BufferSource(t.buffer), formats: MB.ALL_FORMATS }), ps = [];
    for await (const p of new MB.EncodedPacketSink(await inp.getPrimaryAudioTrack()).packets()) ps.push(p);
    return ps[ps.length >> 1].data;
  }

  async function keysOf(sink) {
    const out = [];
    for (let k = await sink.getFirstPacket(LIST); k; k = await sink.getNextKeyPacket(k, LIST)) out.push({ pts: k.timestamp });
    return out;
  }

  /**
   * その区切りから、前のコマなしで完全に始められるか（IDR など）。
   * そうでない区切り（オープン GOP）で切ると、消した所の手前で再生が「読めない映像」のエラーで止まる（試作で見つけた）
   */
  async function clean(sink, codec, pts) {
    const d = (await sink.getKeyPacket(pts)).data;
    for (let i = 0; i + 4 < d.length;) {
      const n = ((d[i] << 24) | (d[i + 1] << 16) | (d[i + 2] << 8) | d[i + 3]) >>> 0, h = d[i + 4];
      if (codec === 'avc' ? (h & 31) === 5 : [16, 17, 18, 19, 20].includes((h >> 1) & 63)) return true;
      i += 4 + n;
    }
    return false;
  }
  /** 始まりは後ろへ、終わりは前へ、完全な区切りまで縮める。なければそこは消さない */
  async function tidy(sink, codec, keys, cuts) {
    const out = [];
    for (const c of cuts) {
      let i = keys.findIndex((k) => k.pts === c.from.pts), j = keys.findIndex((k) => k.pts === c.to.pts);
      while (j > i && !await clean(sink, codec, keys[j].pts)) j--;
      while (i < j && !await clean(sink, codec, keys[i].pts)) i++;
      if (keys[j].pts - keys[i].pts >= 1) out.push({ from: keys[i], to: keys[j] });
    }
    return out;
  }

  /** 元の映像を、必要な所だけ読む形で開く。src: { size, read(始まり, 終わり) } */
  const open = (MB, src) => new MB.Input({ source: new MB.CustomSource({ getSize: () => src.size, read: src.read, prefetchProfile: 'network', maxCacheSize: 48 * 1024 * 1024 }), formats: MB.ALL_FORMATS });

  /** 端末の中のファイルへ書く係（writer.js）を開く。1つずつ、書き終えるのを待つ */
  async function writer(dir, name) {
    const k = new Worker('writer.js');
    const send = (m) => new Promise((r, j) => {
      k.onmessage = ({ data: e }) => (e.name ? j(Object.assign(new Error(e.message), { name: e.name })) : r());
      k.onerror = () => j(new Error('書き込みの係が止まりました'));
      k.postMessage(m);
    });
    await send({ dir, name });
    const close = async () => { try { await send({ end: 1 }); } finally { k.terminate(); } };
    return { send, close };
  }

  /** src の映像から cuts を抜いて、端末の中の dir/name に書く。cuts・clips は、長さを受け取って範囲を返す関数でもよい */
  async function run({ src, dir, name, cuts, clips = [], onProgress = () => {} }) {
    const MB = await lib(), T0 = performance.now(), input = open(MB, src);
    const v = await input.getPrimaryVideoTrack(), a = await input.getPrimaryAudioTrack(), vs = new MB.EncodedPacketSink(v);

    const dur = await input.computeDuration();
    if (typeof cuts === 'function') ({ cuts, clips } = cuts(dur));

    // 1) 消す範囲を決める（決まりは Mac 版と同じ src/trimplan.js）
    const { ranges } = KFRTrim.plan({ cuts, clips }), keys = await keysOf(vs);
    const snapped = await tidy(vs, await v.getCodec(), keys, KFRTrim.snap(keys, ranges));
    if (!snapped.length) throw new Error('消せる部分がありません（短すぎるか、区切りの形が合わない映像です）');
    const tKeys = performance.now();

    const w = await writer(dir, name);
    const ws = new WritableStream({ write: (c) => w.send({ at: c.position, data: c.data }), close: () => w.close(), abort: () => w.close() });
    const vst = await v.computePacketStats(200), ast = a && await a.computePacketStats(200);
    const count = (s) => ({ maximumPacketCount: Math.ceil(s.averagePacketRate * dur * 1.35 + 1000) });
    const out = new MB.Output({ format: new MB.Mp4OutputFormat({ fastStart: 'reserve' }), target: new MB.StreamTarget(ws, { chunked: true, chunkSize: 4 * 1024 * 1024 }) });
    const vo = new MB.EncodedVideoPacketSource(await v.getCodec()), ao = a && new MB.EncodedAudioPacketSource(await a.getCodec());
    out.addVideoTrack(vo, count(vst)); if (ao) out.addAudioTrack(ao, count(ast));
    await out.start();

    // 2) 残すコマだけを、時刻を変えずに書く。消す範囲は読まずに飛ばす（受け取る量が減る）
    let kept = 0, gone = 0, muted = 0;
    // 音は、絵と同じ時刻まで進めながら書く（別々に進めると、離れた2か所を読むことになり、同じ所を2回受け取る）
    let sound = async () => {};
    if (ao) {
      const cfg = await a.getDecoderConfig(), hush = await silent(MB, cfg.sampleRate, cfg.numberOfChannels), sink = new MB.EncodedPacketSink(a);
      let meta = { decoderConfig: cfg }, p = await sink.getFirstPacket(LIST);
      sound = async (until) => {
        for (; p && p.timestamp <= until; p = await sink.getNextPacket(p, LIST)) {
          const t = p.timestamp, off = snapped.some((c) => t >= c.from.pts && t + p.duration <= c.to.pts);
          await ao.add(off ? new MB.EncodedPacket(hush, 'key', t, p.duration) : await sink.getPacket(t), meta);
          meta = undefined; if (off) muted++;
        }
      };
    }
    const video = async () => {
      let meta = { decoderConfig: await v.getDecoderConfig() }, from = keys[0].pts;
      for (let i = 0; i <= snapped.length; i++) {
        const c = snapped[i], before = snapped[i - 1];
        if (c && c.from.pts <= from) { from = c.to.pts; continue; } // 映像の最初から消すとき
        const end = c ? await vs.getKeyPacket(c.from.pts, LIST) : undefined;
        for await (const p of vs.packets(await vs.getKeyPacket(from), end)) {
          if (before && p.timestamp < before.to.pts - 1e-4) { gone++; continue; } // 再開するコマより前に出る絵は、消した所の絵を使うので捨てる
          await sound(p.timestamp);
          await vo.add(p, meta); meta = undefined; kept++;
          if (kept % 150 === 0) onProgress(Math.min(1, p.timestamp / dur));
        }
        if (c) from = c.to.pts;
      }
      await sound(Infinity);
      vo.close(); if (ao) ao.close();
    };
    try { await video(); await out.finalize(); } catch (e) { await out.cancel().catch(() => {}); throw e; }
    const blob = await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle(dir)).getFileHandle(name)).getFile(), tMade = performance.now();

    const sec = { keys: (tKeys - T0) / 1e3, make: (tMade - tKeys) / 1e3 };

    // 3) できたものを確かめる: 区切りの時刻と長さが、元と合うか
    const chk = new MB.Input({ source: new MB.BlobSource(blob), formats: MB.ALL_FORMATS });
    const got = await keysOf(new MB.EncodedPacketSink(await chk.getPrimaryVideoTrack()));
    const want = keys.filter((k) => !snapped.some((c) => k.pts > c.from.pts - 0.002 && k.pts < c.to.pts - 0.002));
    const worst = Math.max(...want.map((k, i) => Math.abs(k.pts - (got[i] || { pts: NaN }).pts)));
    const ok = got.length === want.length && worst <= 0.002 && Math.abs(await chk.computeDuration() - dur) < 0.2;
    return {
      blob, ok, clips, cuts: snapped.map((c) => [c.from.pts, c.to.pts]), keys: [keys.length, want.length, got.length], worst,
      dur: [dur, await chk.computeDuration()], size: [src.size, blob.size], kept, gone, muted,
      sec: { ...sec, check: (performance.now() - tMade) / 1e3 },
    };
  }

  /** 元と、できたもの（blob）の絵を、times（秒）で比べる。返す: { same, bad: [[秒, 違いの大きさ]] } */
  async function compare({ src, blob, times }) {
    const MB = await lib(), c = document.createElement('canvas'); c.width = 160; c.height = 90;
    const x = c.getContext('2d', { willReadFrequently: true }), bad = []; let same = 0;
    const sinks = [];
    for (const inp of [open(MB, src), new MB.Input({ source: new MB.BlobSource(blob), formats: MB.ALL_FORMATS })]) sinks.push(new MB.VideoSampleSink(await inp.getPrimaryVideoTrack()));
    const at = async (sink, t) => {
      const s = await sink.getSample(t); if (!s) throw new Error('絵がありません');
      try { s.draw(x, 0, 0, 160, 90); return [s.timestamp, x.getImageData(0, 0, 160, 90).data.slice()]; } finally { s.close(); }
    };
    for (const t of times) {
      try {
        const [ta, p] = await at(sinks[0], t), [tb, q] = await at(sinks[1], t); let d = 0;
        for (let i = 0; i < p.length; i += 4) d += Math.abs(p[i] - q[i]);
        d /= p.length / 4;
        if (d < 1 && Math.abs(ta - tb) < 0.002) same++; else bad.push([+t.toFixed(2), +d.toFixed(1)]);
      } catch (e) { bad.push([+t.toFixed(2), String((e && e.message) || e)]); }
    }
    return { same, bad };
  }
  return { run, compare };
})();

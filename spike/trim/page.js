'use strict';
/*
 * 本物の iPad で「トリミングした部分を映像から削除」を試す、確認専用のページ（配るウェブ版には入れない）。
 * 決まり:
 *  - マイドライブの「映像の削除の確認用」フォルダの中だけを読み、できた映像も、そこに別の名前で足すだけ
 *  - 書きかえる・消す・ゴミ箱に入れる・共有を変える処理は作らない（test/trimtest.test.js で確かめる）
 *  - 映像の名前・メールアドレスは、結果に出さない
 */
(() => {
  const CLIENT = '553899493221-0m6pqoehckfbegvomcm8erjlnq1ampfi.apps.googleusercontent.com', SCOPE = 'https://www.googleapis.com/auth/drive';
  const FOLDER = '映像の削除の確認用', OUT = '確認の結果_', DIR = 'kfr-trimtest', KEY = 'kfr-trimtest.json';
  const q = new URLSearchParams(location.search), local = location.hostname === 'localhost';
  const MOCK = local && q.get('mock'), DRIVE = MOCK || 'https://www.googleapis.com';
  const $ = (id) => document.getElementById(id), show = (id, on) => { $(id).hidden = !on; };
  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const GB = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + 'GB' : Math.round(n / 1e6) + 'MB');
  const SEC = (s) => (s >= 90 ? `${Math.floor(s / 60)}分${Math.round(s % 60)}秒` : s.toFixed(1) + '秒');
  const say = (msg) => Object.assign(new Error(msg), { plain: true });
// 途中で閉じたことを覚える。localStorage は急に閉じると最後の数秒が消えるので、端末の中のファイルに書く
  const root = () => navigator.storage.getDirectory();
  const load = async () => { try { return JSON.parse(await (await (await (await root()).getFileHandle(KEY)).getFile()).text()); } catch (_) { return null; } };
  const keep = async (o) => { const w = await (await (await root()).getFileHandle(KEY, { create: true })).createWritable(); await w.write(JSON.stringify(o)); await w.close(); };

  // ---------------------------------------------------------------- サインイン（この画面を開いている間だけ覚える）
  let TOKEN = '', until = 0, asking = null;
  const token = async () => (TOKEN && Date.now() < until ? TOKEN : (asking = asking || ask()));
  const expired = () => { TOKEN = ''; };
  function ask() {
    const again = !!until;
    $('signT').textContent = again ? 'サインインの期限が切れました' : 'Google でサインイン';
    $('signM').textContent = again ? 'もう一度サインインすると、続きから進みます。' : '確認用フォルダを作ったアカウントでサインインしてください。';
    show('sign', true);
    return new Promise((done) => {
      const got = (t, sec) => { TOKEN = t; until = Date.now() + (sec - 120) * 1000; asking = null; show('sign', false); done(t); };
      const no = (m) => { $('signM').textContent = m; };
      $('signB').onclick = () => {
        if (MOCK) return got('test-token', +q.get('sec') || 3600);
        const g = window.google && google.accounts && google.accounts.oauth2;
        if (!g) return no('サインインの部品を読み込んでいます。少し待ってから、もう一度押してください。');
        g.initTokenClient({
          client_id: CLIENT, scope: SCOPE,
          callback: (r) => (r.error || !g.hasGrantedAllScopes(r, SCOPE) ? no('Google ドライブを使う許可がもらえませんでした。もう一度押してください。') : got(r.access_token, +r.expires_in)),
          error_callback: () => no('サインインの画面が閉じられました。もう一度押してください。'),
        }).requestAccessToken();
      };
    });
  }

  // ---------------------------------------------------------------- Google ドライブ（読むだけ）
  /** 読む。切れたらやり直し、サインインの期限が切れたら入り直しを待つ */
  async function read(path, range) {
    for (let tries = 0; ; tries++) {
      const t = await token(); let r = null;
      try {
        r = await fetch(`${DRIVE}/drive/v3/files${path}`, { headers: { Authorization: 'Bearer ' + t, ...(range ? { Range: `bytes=${range[0]}-${range[1] - 1}` } : {}) } });
        if (r.ok) {
          if (!range) return await r.json();
          const b = new Uint8Array(await r.arrayBuffer());
          if (b.length !== range[1] - range[0]) throw new Error('short');
          return b;
        }
      } catch (_) { r = null; }
      if (r && r.status === 401) { if (TOKEN === t) expired(); if (tries < 3) continue; }
      if (tries >= 6 || (r && r.status < 500 && r.status !== 429 && r.status !== 403)) throw say(r ? `Google ドライブから読めませんでした（${r.status}）` : '通信が切れて、映像を読めませんでした');
      await wait(1000 * (tries + 1));
    }
  }
  const list = (query, fields) => read('?' + new URLSearchParams({ q: query, fields: `files(${fields})`, pageSize: '100', orderBy: 'name' })).then((x) => x.files);
  const META = 'id,name,size,md5Checksum,modifiedTime,parents,mimeType';
  const meta = (id) => read(`/${id}?` + new URLSearchParams({ fields: META }));
  const unchanged = (a, b) => a.size === b.size && a.modifiedTime === b.modifiedTime && (a.md5Checksum || '') === (b.md5Checksum || '');
  const source = (f, stat) => ({ size: +f.size, read: async (s, e) => { const b = await read(`/${f.id}?alt=media`, [s, e]); stat.bytes += b.length; return b; } });

  // ---------------------------------------------------------------- 端末の中の作りかけ
  async function clear() {
    let n = 0;
    try { const d = await (await root()).getDirectoryHandle(DIR); for await (const h of d.values()) n += (await h.getFile()).size; } catch (_) { return 0; }
    await (await root()).removeEntry(DIR, { recursive: true });
    return n;
  }
  const space = async () => { const e = await navigator.storage.estimate(); return { used: e.usage, free: e.quota - e.usage }; };

  /** 消す範囲。クリップが1本、消す範囲の真ん中にあることにして、前後5秒が残るかも見る */
  const PLANS = { few: ['前・真ん中・後ろで約2割', [[0, 0.07], [0.45, 0.53], [0.95, 1]]], many: ['前・真ん中・後ろで約6割', [[0, 0.2], [0.35, 0.65], [0.9, 1]]] };
  const plan = (key) => (dur) => {
    const cuts = PLANS[key][1].map(([s, e]) => ({ s: s * dur, e: e * dur })), mid = (cuts[1].s + cuts[1].e) / 2;
    return { cuts, clips: [{ start: mid - 5, end: mid + 5 }] };
  };

  // ---------------------------------------------------------------- 画面
  const step = (t, p = 0) => { $('step').textContent = t; $('bar').value = p; };
  const bar = (p) => { $('bar').value = p; };
  function results(rows, title) {
    const box = $('result'), ul = el('ul'); box.replaceChildren(el('h2', title), ul);
    for (const [k, v, ok] of rows) ul.append(el('li', `${ok === undefined ? '' : ok ? '✓ ' : '✗ '}${k}: ${v}`, ok === undefined ? '' : ok ? 'ok' : 'ng'));
    box.append(el('p', 'この画面を写真に撮って送ってください。', 'muted')); show('result', true); box.scrollIntoView();
  }

  async function files() {
    const dirs = (await list(`name = '${FOLDER}' and 'root' in parents and 'me' in owners and mimeType = 'application/vnd.google-apps.folder' and trashed = false`, 'id,name')).filter((d) => d.name === FOLDER);
    if (!dirs.length) throw say(`マイドライブに「${FOLDER}」フォルダがありません。作ってから開き直してください`);
    if (dirs.length > 1) throw say(`「${FOLDER}」フォルダが${dirs.length}つあります。1つにしてから開き直してください`);
    const fs = (await list(`'${dirs[0].id}' in parents and trashed = false`, META)).filter((f) => /\.(mp4|mov|m4v)$/i.test(f.name) && !f.name.startsWith(OUT));
    if (!fs.length) throw say(`「${FOLDER}」フォルダに映像がありません。試合映像の写しを入れてから開き直してください`);
    return { dir: dirs[0].id, fs };
  }

  async function choose() {
    const { dir, fs } = await files(), box = $('pick'), b = el('button', '始める');
    box.replaceChildren(el('h2', '映像を選ぶ'));
    const radio = (name, value, text, on) => { const l = el('label'), i = el('input'); Object.assign(i, { type: 'radio', name, value, checked: on }); l.append(i, ' ' + text); box.append(l); };
    fs.forEach((f, i) => radio('f', i, `${f.name}（${GB(+f.size)}）`, !i));
    box.append(el('h2', '消す範囲'));
    Object.entries(PLANS).forEach(([k, [t]], i) => radio('p', k, t, !i));
    const err = el('p', '', 'ng'); box.append(b, err); show('pick', true);
    b.onclick = async () => {
      const f = fs[+box.querySelector('[name=f]:checked').value], p = box.querySelector('[name=p]:checked').value;
      b.disabled = true; err.textContent = '';
      const s = await space(), need = +f.size * (p === 'few' ? 0.9 : 0.5);
      if (s.free < need) { err.textContent = `端末の空きが足りません（使える空き ${GB(s.free)}、必要 約${GB(need)}）`; b.disabled = false; return; }
      show('pick', false); show('result', false); show('last', false); show('work', true);
      await go(f.id, dir, p, s);
      show('work', false); show('pick', true); b.disabled = false;
    };
  }

  /** 切れ目の1.5秒前から再生して、またいで進むか */
  async function playAcross(blob, cuts) {
    const v = $('v'), url = URL.createObjectURL(blob); let ok = 0; const bad = [];
    show('v', true); v.src = url;
    try {
      const ev = (name) => new Promise((r, j) => { const t = setTimeout(() => j(new Error('待っても進みません')), 15000); v['on' + name] = () => { clearTimeout(t); r(); }; v.onerror = () => { clearTimeout(t); j(new Error('再生できません')); }; });
      await Promise.all([ev('loadeddata'), v.load()]);
      for (const [s] of cuts) {
        if (s < 3) continue;
        try { const at = s - 1.5, seek = ev('seeked'); v.currentTime = at; await seek; await v.play(); await wait(5000); v.pause(); if (v.error || v.currentTime < at + 2.5) throw new Error('止まりました'); ok++; } catch (e) { bad.push(`${s.toFixed(1)}秒 ${e.message}`); if (v.error) break; }
      }
    } catch (e) { bad.push(e.message); } finally { v.pause(); v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); show('v', false); }
    return { ok, bad };
  }

  async function go(id, dir, key, before) {
    const T0 = performance.now(), stat = { bytes: 0 }, rows = []; let lock = null, stage = '元の映像を確かめる';
    const awake = async () => { try { if (document.visibilityState === 'visible') lock = await navigator.wakeLock.request('screen'); } catch (_) {} };
    document.addEventListener('visibilitychange', awake); await awake();
    const orig = await meta(id).catch((e) => e);
    try {
      if (orig instanceof Error) throw orig;
      if (!(orig.parents || []).includes(dir)) throw say('確認用フォルダの中の映像ではありません');
      await clear();
      const name = `${OUT}${Date.now()}.mp4`, rec = { id, dir, name, size: orig.size, modifiedTime: orig.modifiedTime, md5Checksum: orig.md5Checksum, done: false };
      const at = (s) => { stage = s; return keep({ ...rec, stage: s }); };
      await at('受け取りながら作る'); step('1/4 受け取りながら作っています');
      await (await (await root()).getDirectoryHandle(DIR, { create: true })).getFileHandle('trim.mp4', { create: true });
      const src = source(orig, stat), r = await KFRTrimTest.run({ src, dir: DIR, name: 'trim.mp4', cuts: plan(key), onProgress: bar }), got = stat.bytes, mid = await space();
      const { blob } = r, clip = r.clips[0];
      rows.push(['大きさ', `${GB(r.size[0])} → ${GB(r.size[1])}`], ['受け取りと作成', `${SEC(r.sec.keys + r.sec.make)}（受け取り ${GB(got)}、毎秒${(got * 8 / 1e6 / (r.sec.keys + r.sec.make)).toFixed(0)}Mb）`]);
      rows.push(['時刻と長さ', r.ok ? '元と同じ' : `ずれ ${r.worst}秒、区切り ${r.keys.join('/')}、長さ ${r.dur.join('/')}`, r.ok]);
      const near = r.cuts.some(([s, e]) => s < clip.end + 5 - 0.001 && e > clip.start - 5 + 0.001);
      rows.push(['クリップの前後5秒', near ? '残っていません' : '残っている', !near]);

      await at('絵を比べる'); step('2/4 元の映像と見比べています', 0.3);
      const gone = (t) => r.cuts.some(([s, e]) => t >= s - 0.02 && t < e), end = r.dur[0];
      const times = [...r.cuts.flatMap(([s, e]) => [s - 2, s - 0.1, e + 0.1, e + 2]), clip.start, clip.end, end * 0.25, end * 0.75].filter((t) => t > 0 && t < end - 0.1 && !gone(t));
      const c = await KFRTrimTest.compare({ src, blob, times }); bar(0.7);
      rows.push(['絵', `${times.length}か所のうち${c.same}か所が元と同じ${c.bad.length ? '（違う所: ' + c.bad.slice(0, 4).map((b) => b.join('秒 ')).join('、') + '）' : ''}`, !c.bad.length]);
      const p = await playAcross(blob, r.cuts);
      rows.push(['切れ目の再生', p.bad.length ? p.bad.join('、') : `${p.ok}か所とも止まらずに進んだ`, !p.bad.length]);

      await at('送る'); step('3/4 送っています');
      const t = performance.now();
      const sent = await KFRUpload.send({ drive: DRIVE, token, expired, blob, name, parentId: dir, onProgress: bar }), up = (performance.now() - t) / 1e3;
      rows.push(['送り直し', `${SEC(up)}（毎秒${(blob.size * 8 / 1e6 / up).toFixed(0)}Mb）`]);

      await at('届いたものを確かめる'); step('4/4 届いた映像を確かめています', 0.5);
      const m = await meta(sent), M = 1024 * 1024; let same = +m.size === blob.size;
      for (const s of [0, Math.floor(blob.size / 2), Math.max(0, blob.size - M)]) {
        const e = Math.min(blob.size, s + M), a = await read(`/${sent}?alt=media`, [s, e]), b = new Uint8Array(await blob.slice(s, e).arrayBuffer());
        same = same && a.every((x, i) => x === b[i]);
      }
      rows.push(['届いた映像', same ? '送ったものと同じ（大きさと、最初・真ん中・最後）' : '送ったものと違います', same]);
      const free = await space();
      rows.push(['端末で使った量', `始める前 ${GB(before.used)} → 作った後 ${GB(mid.used)}（残りの上限 ${GB(free.free)}。ブラウザの数え方なので、実際より大きく出ることがあります）`]);
      const now = await meta(id);
      rows.push(['元の映像', unchanged(orig, now) ? '変わっていない' : '変わっています', unchanged(orig, now)]);
      rows.push(['全部の時間', SEC((performance.now() - T0) / 1e3)]);
      finish(rows, rows.every((x) => x[2] !== false) ? '結果: 最後まで通りました' : '結果: 最後まで進みましたが、合わない所があります');
    } catch (e) {
      const full = e && e.name === 'QuotaExceededError';
      rows.push(['止まった所', stage, false], ['理由', full ? '端末の空きの上限に当たりました' : e.plain ? e.message : `${e && e.name}: ${e && e.message}`, false]);
      await space().then((s) => rows.push(['端末で使った量', `始める前 ${GB(before.used)} → 今 ${GB(s.used)}`])).catch(() => {});
      if (!(orig instanceof Error)) await meta(id).then((n) => rows.push(['元の映像', unchanged(orig, n) ? '変わっていない' : '変わっています', unchanged(orig, n)])).catch(() => rows.push(['元の映像', '確かめられませんでした', false]));
      finish(rows, '結果: 途中で止まりました');
    } finally {
      document.removeEventListener('visibilitychange', awake); if (lock) lock.release().catch(() => {});
      await clear().catch(() => {});
    }
  }
  function finish(rows, title) {
    rows.push(['端末', navigator.userAgent.replace(/^Mozilla\/5\.0 /, '') + (navigator.maxTouchPoints ? '（指で操作）' : '')]);
    keep({ done: true, rows, title }).catch(() => {}); results(rows, title);
  }

  /** 前に途中で閉じていたら、元の映像が残っているか・送りかけがないかを確かめて、作りかけを片付ける */
  async function after(rec) {
    const box = $('last'), rows = [];
    box.replaceChildren(el('h2', '前回は途中で閉じました'), el('p', '元の映像が残っているかを確かめています…')); show('last', true);
    const left = await clear();
    rows.push(['閉じたときにしていたこと', rec.stage]);
    const now = await meta(rec.id).catch(() => null);
    rows.push(['元の映像', !now ? '見つかりません' : unchanged(rec, now) ? '変わっていない' : '変わっています', !!now && unchanged(rec, now)]);
    const half = (await list(`'${rec.dir}' in parents and trashed = false`, 'id,name')).some((f) => f.name === rec.name);
    rows.push(['できかけの映像が Google ドライブに出ていないか', half && rec.stage !== '届いたものを確かめる' ? '出ています' : '出ていない', !half || rec.stage === '届いたものを確かめる']);
    rows.push(['端末の中の作りかけ', left ? `${GB(left)}を片付けた` : 'なし']);
    show('last', false); finish(rows, '結果: 途中で閉じた後の確認');
  }

  async function main() {
    if (!navigator.storage || !navigator.storage.getDirectory || !window.FileSystemFileHandle || !FileSystemFileHandle.prototype.createWritable || !window.VideoDecoder) throw say('このブラウザでは試せません。iPadOS を新しくしてから開いてください');
    if (!MOCK) { const s = el('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true; document.head.append(s); }
    const rec = await load();
    if (rec && rec.done) results(rec.rows, '前回の' + rec.title);
    await token();
    if (rec && !rec.done) await after(rec);
    await choose();
  }
  const fail = (e) => { show('work', false); results([['理由', e.plain ? e.message : String((e && e.message) || e), false]], '始められませんでした'); };
  // 2つの画面で同時に動かさない（作りかけを消し合わないように）
  navigator.locks.request('kfr-trimtest', { ifAvailable: true }, (l) => (l ? main().catch(fail).then(() => new Promise(() => {})) : fail(say('別の画面で開いています。そちらを閉じてから開き直してください'))));
})();

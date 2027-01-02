'use strict';
/**
 * ライブコーディングの状態と計算。画面を持たないので、テストからも読める。
 *  - 記録の時刻は「クォーター開始の実時刻」からの経過（ミリ秒）。時計の差で出すので、スリープしてもずれない
 *  - 映像との同期は、区間（segment）ごとのアンカー (経過ms ↔ 映像の秒) の間を線で補う
 *  - 確定で作るクリップの ID は記録ごとに固定（何度確定しても増えない）
 *  - 攻守の切り替え・振り返りの印・打点・集計もここ
 * 決まりは docs/データ仕様書.md 第12節。
 */
(function (root) {
  const VERSION = 1;
  const LONG_PERIOD_MS = 30 * 60 * 1000;
  const CLIP_KEYS = ['gameId', 'start', 'end', 'codeId', 'labels', 'period'];
  const uid = () => Math.random().toString(16).slice(2, 10) + Date.now().toString(16).slice(-6);
  const copy = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
  const round = (v) => Math.round(v * 100) / 100;
  const FLAGS = [{ id: 'ht', name: 'ハーフタイム', short: 'HT', key: 'u' }, { id: 'to', name: 'タイムアウト', short: 'TO', key: 'i' }, { id: 'good', name: '好プレー', short: 'Good', key: 'o' }];
  const SIDES = { of: '攻撃', df: '守備' };
  const SIDE_KEY = 'p';
  // 攻撃ごとの項目（攻守の切り替えを使うとき）。[id, 名前, キー]
  const list = (rows) => rows.map(([id, name, key]) => ({ id, name, key }));
  const SITUATIONS = list([['trans', '速攻', 'a'], ['half', 'ハーフ', 's'], ['ato', 'ATO', 'd'], ['slob', 'サイド', 'f'], ['blob', 'エンド', 'z'], ['second', '2次攻撃', 'v']]);
  const DEFENSES = list([['man', 'マンツー', 'j'], ['zone23', '2-3ゾーン', 'k'], ['match', 'マッチアップ', 'm'], ['press', 'プレス', ',']]);
  const COVERAGES = list([['drop', 'ドロップ', '1'], ['switch', 'スイッチ', '2'], ['hedge', 'ヘッジ', '3'], ['ice', 'アイス', '4'], ['blitz', 'ブリッツ', '5']]);
  const QUALITIES = list([['open', 'ワイドオープン', 'z'], ['contested', 'コンテスト', 'x'], ['tough', 'タフ', 'c']]); // Shift と一緒に
  const ENDS = list([['ft', 'FT', 'e'], ['tov', 'TOV', 'r'], ['foul', 'ファウル', 't']]); // Shift と一緒に
  const DEAD_KEY = 'l';
  /** 押した直後に、相手の守り方を1打で付けられるコード */
  const isCascade = (c) => !!c && (!!c.cascade || /P&R|PnR|DHO|ピック|ハンドオフ/i.test(c.name));
  // 集計は、ラベルの名前で数える
  const SHOT_NAMES = { made: ['成功'], missed: ['失敗'], three: ['3P'], two: ['2P', 'レイアップ'] };
  /** コードの名前から、攻撃用・守備用の最初の候補を出す */
  const guessSide = (name) => (/DF|ディフェンス|守備/i.test(name) ? 'df' : /OF|オフェンス|攻撃|P&R|1on1|ポスト|シュート/i.test(name) ? 'of' : '');

  function create({ id = uid(), target, recorder = {}, memo = '', defs = {}, now }) {
    if (target !== 'own' && target !== 'scout') throw new Error('対象は自チーム分析かスカウティングです');
    return {
      format: 'kfr-live', v: VERSION, sessionId: id, rev: 0, target, capture: 'venue',
      recorder: copy(recorder), createdAt: now, memo,
      defs: copy({ codeListId: '', labelSetId: '', scoutTeamId: '', scoutTeam: '', warnSec: 60, codes: [], labelGroups: [], labels: [], ...defs }),
      periods: [], records: [], marks: [], log: [], sync: { segments: [] }, confirmed: {},
      side: 'of', sides: [], dead: false, defense: '', playlists: {},
    };
  }

  const log = (s, now, op, id, before, after) => s.log.push({ at: now, op, id, before: copy(before), after: copy(after) });

  // ---------------------------------------------------------------- クォーター
  const period = (s, id) => s.periods.find((p) => p.id === id);
  const running = (s) => s.periods.find((p) => !p.endedAt) || null;
  const elapsed = (p, now) => Math.max(0, (p.endedAt || now) - p.startedAt);
  function nextName(s, overtime = false) {
    const q = s.periods.filter((p) => /^\dQ$/.test(p.name)).length;
    if (!overtime && q < 4) return `${q + 1}Q`;
    return `OT${s.periods.filter((p) => /^OT/.test(p.name)).length + 1}`;
  }
  function startPeriod(s, now, { overtime = false } = {}) {
    if (running(s)) throw new Error('進行中のクォーターがあります');
    const p = { id: 'p' + uid(), name: nextName(s, overtime), startedAt: now, endedAt: 0 };
    s.periods.push(p);
    s.dead = false;
    if (s.defs.useSides) sideLog(s).push(entry(s, p.id, 0, s.side || 'of'));
    log(s, now, 'periodStart', p.id, null, p);
    return p;
  }
  /** クォーター終了。記録中のものは、ここで全部終わる。at を渡すと「実際に終わった時刻」で閉じる（押し忘れ） */
  function endPeriod(s, now, at = now) {
    const p = running(s);
    if (!p) throw new Error('進行中のクォーターがありません');
    p.endedAt = Math.max(p.startedAt, Math.min(at, now));
    const ms = p.endedAt - p.startedAt;
    const closed = openRecords(s);
    for (const r of closed) { r.endMs = Math.max(r.startMs, ms); r.endedBy = 'periodEnd'; r.endedAt = now; }
    log(s, now, 'periodEnd', p.id, null, { endedAt: p.endedAt, closed: closed.map((r) => r.id) });
    return closed;
  }
  /** 「終了を取り消す」。最後のクォーターだけ。自動で閉じた記録は記録中に戻す */
  function reopenPeriod(s, now) {
    const p = s.periods[s.periods.length - 1];
    if (!p || !p.endedAt || running(s)) throw new Error('取り消せる終了がありません');
    p.endedAt = 0;
    for (const r of s.records) if (r.periodId === p.id && r.endedBy === 'periodEnd') { r.endMs = null; r.endedBy = null; r.endedAt = 0; }
    log(s, now, 'periodReopen', p.id);
    return p;
  }
  /** 開始の押し間違い。記録が1つもなければ取り消せる */
  function cancelPeriod(s, now) {
    const p = running(s);
    if (!p) throw new Error('進行中のクォーターがありません');
    if (s.records.some((r) => r.periodId === p.id && !r.deleted) || s.marks.some((m) => m.periodId === p.id)) throw new Error('記録があるので、開始は取り消せません');
    s.periods = s.periods.filter((x) => x !== p);
    s.records = s.records.filter((r) => r.periodId !== p.id);
    if (s.sides) s.sides = s.sides.filter((x) => x.periodId !== p.id);
    log(s, now, 'periodCancel', p.id, p, null);
  }

  // ---------------------------------------------------------------- 記録
  const record = (s, id) => s.records.find((r) => r.id === id);
  const live = (s) => s.records.filter((r) => !r.deleted);
  const openRecords = (s) => live(s).filter((r) => r.endMs == null);
  const openOf = (s, codeId) => openRecords(s).find((r) => r.codeId === codeId) || null;
  const codeDef = (s, id) => s.defs.codes.find((c) => c.id === id) || null;
  const labelDef = (s, id) => s.defs.labels.find((l) => l.id === id) || null;

  function add(s, p, fields) {
    const r = { id: uid(), periodId: p.id, codeId: '', timebase: 'period', startMs: 0, endMs: null, endedBy: null, endedAt: 0, labels: [], note: '', deleted: false, flags: [], spot: null, side: s.defs.useSides ? s.side || 'of' : '', poss: possId(currentPoss(s)), coverage: '', ...fields };
    s.records.push(r);
    return r;
  }
  /** コードのボタン・キー。今の分析と同じ: toggle は開始→終了、window は押した時刻の前後 */
  function pressCode(s, codeId, now) {
    const p = running(s);
    if (!p) throw new Error('先に「クォーター開始」を押してください');
    const c = codeDef(s, codeId);
    if (!c) throw new Error('このコードはありません');
    const t = elapsed(p, now);
    if (c.mode !== 'toggle') {
      const r = add(s, p, { codeId, startMs: Math.max(0, t - (c.pre ?? 5) * 1000), endMs: t + (c.post ?? 3) * 1000, endedBy: 'key', endedAt: now });
      log(s, now, 'window', r.id, null, r);
      return { type: 'window', record: r };
    }
    const cur = openOf(s, codeId);
    if (!cur && s.dead) setSide(s, s.side || 'of', now); // 止めている間にプレーを記録したら、再開する
    if (cur) return { type: 'end', record: endRecord(s, cur.id, now, 'key') };
    const r = add(s, p, { codeId, startMs: t });
    log(s, now, 'start', r.id, null, r);
    return { type: 'start', record: r };
  }
  /** 押し忘れたプレーを、後からタイムラインに足す */
  function addRecord(s, periodId, codeId, atMs, now) {
    const p = period(s, periodId);
    const c = codeDef(s, codeId);
    if (!p || !c) throw new Error('ここには足せません');
    const max = elapsed(p, now);
    const len = c.mode === 'toggle' ? 8000 : ((c.pre ?? 5) + (c.post ?? 3)) * 1000;
    const startMs = Math.round(Math.min(Math.max(0, atMs), Math.max(0, max - 1000)));
    const at = possAt(s, periodId, startMs);
    const r = add(s, p, { codeId, startMs, endMs: startMs + len, endedBy: 'manual', endedAt: now, side: s.defs.useSides ? (at || {}).side || s.side || 'of' : '', poss: possId(possAt(s, periodId, startMs)) });
    log(s, now, 'add', r.id, null, r);
    return r;
  }
  function endRecord(s, id, now, by = 'list') {
    const r = record(s, id);
    if (!r || r.deleted || r.endMs != null) return null;
    const p = period(s, r.periodId);
    r.endMs = Math.max(r.startMs, elapsed(p, now)); r.endedBy = by; r.endedAt = now;
    log(s, now, 'end', id, null, { endMs: r.endMs });
    return r;
  }
  /** 取消（印を付けるだけ）と、元に戻す */
  function setDeleted(s, id, deleted, now) {
    const r = record(s, id);
    if (!r || r.deleted === deleted) return;
    r.deleted = deleted;
    // 終わったクォーターの記録中は残せないので、戻すときに閉じる
    const p = period(s, r.periodId);
    if (!deleted && r.endMs == null && p && p.endedAt) { r.endMs = Math.max(r.startMs, p.endedAt - p.startedAt); r.endedBy = 'periodEnd'; }
    // 同じコードの記録中は1つだけ
    if (!deleted && r.endMs == null && openRecords(s).some((x) => x !== r && x.codeId === r.codeId)) { r.endMs = r.startMs + 1000; r.endedBy = 'manual'; }
    log(s, now, deleted ? 'delete' : 'restore', id);
  }
  /** 補正（時刻・コード・ラベル・メモ） */
  function editRecord(s, id, patch, now) {
    const r = record(s, id);
    if (!r) return;
    const next = { ...r };
    for (const k of ['startMs', 'endMs', 'codeId', 'labels', 'note']) if (patch[k] !== undefined) next[k] = copy(patch[k]);
    if (next.startMs < 0 || (next.endMs != null && next.endMs <= next.startMs)) throw new Error('終了は開始より後にしてください');
    const before = {}; const after = {};
    for (const k of ['startMs', 'endMs', 'codeId', 'labels', 'note']) if (JSON.stringify(r[k]) !== JSON.stringify(next[k])) { before[k] = r[k]; after[k] = next[k]; }
    if (!Object.keys(after).length) return;
    if (after.endMs !== undefined) next.endedBy = 'manual';
    Object.assign(r, next);
    log(s, now, 'edit', id, before, after);
  }
  /** ラベル1つを付け外しした結果（「どれか1つ」のグループは入れ替える） */
  function withLabel(s, labels, labelId, on) {
    const set = new Set(labels);
    if (!on) set.delete(labelId);
    else {
      const l = labelDef(s, labelId);
      const g = l && s.defs.labelGroups.find((x) => x.id === l.groupId);
      if (g && g.exclusive) for (const x of [...set]) if ((labelDef(s, x) || {}).groupId === g.id) set.delete(x);
      set.add(labelId);
    }
    return [...set];
  }
  /** ラベルのキー。今の分析と同じ: 記録中があれば全部に、なければ選んでいる記録に付ける */
  function pressLabel(s, labelId, selectedId, now) {
    const targets = targetsOf(s, selectedId);
    if (!targets.length) return [];
    const on = !targets.some((r) => r.labels.includes(labelId));
    // 同時に付けた成功・失敗は、集計で1本のシュートとして数える
    const name = (labelDef(s, labelId) || {}).name;
    const shot = on && [...SHOT_NAMES.made, ...SHOT_NAMES.missed].includes(name) ? uid() : '';
    for (const r of targets) {
      const before = r.labels;
      r.labels = withLabel(s, r.labels, labelId, on);
      if (shot) r.shot = shot;
      log(s, now, 'label', r.id, { labels: before }, { labels: r.labels });
    }
    return targets;
  }
  /** ラベル・印・打点を付ける先: 記録中があれば全部、なければ選んでいる記録 */
  function targetsOf(s, selectedId) {
    const open = openRecords(s);
    return open.length ? open : [record(s, selectedId)].filter((r) => r && !r.deleted);
  }
  function pressFlag(s, flag, selectedId, now) {
    const targets = targetsOf(s, selectedId);
    const on = !targets.some((r) => (r.flags || []).includes(flag));
    for (const r of targets) {
      const before = r.flags || [];
      r.flags = on ? [...new Set([...before, flag])] : before.filter((f) => f !== flag);
      log(s, now, 'flag', r.id, { flags: before }, { flags: r.flags });
    }
    return targets;
  }
  /** 打点（ハーフコート。x: 左0〜右1、y: エンドライン0〜ハーフライン1） */
  function setSpot(s, spot, selectedId, now) {
    const targets = targetsOf(s, selectedId);
    const v = spot ? { x: Math.round(Math.min(1, Math.max(0, spot.x)) * 1000) / 1000, y: Math.round(Math.min(1, Math.max(0, spot.y)) * 1000) / 1000 } : null;
    // 同じときに打った点は、集計で1本として数える
    const shot = v ? uid() : '';
    for (const r of targets) {
      const before = r.spot || null;
      r.spot = copy(v);
      if (v && !r.shot) r.shot = shot;
      log(s, now, 'spot', r.id, { spot: before }, { spot: v });
    }
    return targets;
  }

  // ---------------------------------------------------------------- 攻守と攻撃
  // sides: 切り替えの記録。side は of / df / dead（止まっている）。resume は、止まった後に同じ攻撃を続けるときの元の番号
  const sideLog = (s) => s.sides || (s.sides = []);
  const possId = (e) => (e ? e.resume || e.id || `${e.periodId}:${e.atMs}` : '');
  const isPoss = (e) => e.side !== 'dead' && !e.resume;
  const possessions = (s, periodId = '') => (s.sides || []).filter((e) => isPoss(e) && (!periodId || e.periodId === periodId));
  const possAt = (s, periodId, ms) => possessions(s, periodId).filter((e) => e.atMs <= ms).pop() || null;
  function currentPoss(s) {
    const p = running(s) || s.periods[s.periods.length - 1];
    return (p && possessions(s, p.id).pop()) || null;
  }
  const entry = (s, periodId, atMs, side) => ({ id: 's' + uid(), periodId, atMs, side, situation: '', defense: side === 'df' ? s.defense || '' : '', quality: '', end: '' });
  function setSide(s, side, now) {
    if (!SIDES[side] || (s.side === side && !s.dead)) return;
    const p = running(s);
    const back = s.dead && s.side === side; // 同じ側で再開するのは、同じ攻撃の続き
    s.side = side;
    s.dead = false;
    if (p) {
      const cur = back ? possessions(s, p.id).pop() : null;
      sideLog(s).push(cur ? { periodId: p.id, atMs: elapsed(p, now), side, resume: possId(cur) } : entry(s, p.id, elapsed(p, now), side));
    }
    log(s, now, 'side', p ? p.id : '', null, { side });
  }
  /** デッドボール（もう一度押すと再開） */
  function toggleDead(s, now) {
    const p = running(s);
    if (!p) throw new Error('先に「クォーター開始」を押してください');
    if (s.dead) return setSide(s, s.side || 'of', now);
    s.dead = true;
    sideLog(s).push({ periodId: p.id, atMs: elapsed(p, now), side: 'dead' });
    log(s, now, 'side', p.id, null, { side: 'dead' });
  }
  /** 攻撃ごとの項目を付ける先: 記録中がなく記録を選んでいれば、その記録の攻撃。それ以外は今の攻撃 */
  function possOf(s, selectedId) {
    const r = !openRecords(s).length && record(s, selectedId);
    return (r && !r.deleted && r.poss && possessions(s).find((e) => possId(e) === r.poss)) || currentPoss(s);
  }
  /** key: situation / defense / quality / end。同じ値をもう一度押すと外す */
  function setPossTag(s, key, value, selectedId, now) {
    const e = possOf(s, selectedId);
    if (!e || (key === 'defense' && e.side !== 'df')) return null;
    const next = e[key] === value ? '' : value;
    log(s, now, 'poss', possId(e), { [key]: e[key] || '' }, { [key]: next });
    e[key] = next;
    if (key === 'defense') s.defense = next; // 守り方は、次の守備にも引き継ぐ
    return e;
  }
  function setCoverage(s, recordId, value, now) {
    const r = record(s, recordId);
    if (!r || r.deleted) return null;
    const next = r.coverage === value ? '' : value;
    log(s, now, 'coverage', r.id, { coverage: r.coverage || '' }, { coverage: next });
    r.coverage = next;
    return r;
  }
  /** このコードのボタンを、今出すか（記録中のものは、終われるようにいつも出す） */
  const codeShown = (s, c) => !s.defs.useSides || !c.side || c.side === (s.side || 'of') || !!openOf(s, c.id);

  // ---------------------------------------------------------------- 集計
  function shotOf(s, r) {
    const names = r.labels.map((id) => (labelDef(s, id) || {}).name);
    const has = (k) => names.some((n) => SHOT_NAMES[k].includes(n));
    return { made: has('made'), missed: has('missed'), type: has('three') ? 3 : has('two') ? 2 : 0 };
  }
  const zero = () => ({ count: 0, made: 0, missed: 0, p2m: 0, p2a: 0, p3m: 0, p3a: 0, points: 0 });
  function tally(t, x) {
    t.count += 1;
    if (x.made) t.made += 1; else if (x.missed) t.missed += 1;
    if (x.type && (x.made || x.missed)) {
      t['p' + x.type + 'a'] += 1;
      if (x.made) { t['p' + x.type + 'm'] += 1; t.points += x.type; }
    }
  }
  /** periodId を渡すと、そのクォーターだけ */
  function stats(s, periodId = '') {
    const recs = live(s).filter((r) => !periodId || r.periodId === periodId);
    const codes = new Map();
    const plays = new Map(); // 同じシュートを、コードが重なっていても1回だけ数える
    for (const r of recs) {
      const x = shotOf(s, r);
      if (!codes.has(r.codeId)) codes.set(r.codeId, { codeId: r.codeId, ...zero() });
      tally(codes.get(r.codeId), x);
      const key = r.shot || r.id;
      const q = plays.get(key) || { made: false, missed: false, type: 0, side: '', spot: null, poss: '' };
      plays.set(key, { made: q.made || x.made, missed: q.missed || x.missed, type: Math.max(q.type, x.type), side: q.side || r.side || '', spot: q.spot || r.spot || null, poss: q.poss || r.poss || '' });
    }
    const total = zero();
    const sides = {};
    for (const k of Object.keys(SIDES)) sides[k] = { possessions: possessions(s, periodId).filter((e) => e.side === k).length, ...zero() };
    const shots = [];
    for (const x of plays.values()) {
      tally(total, x);
      if (sides[x.side]) tally(sides[x.side], x);
      if (x.spot) shots.push({ ...x.spot, made: x.made, missed: !x.made && x.missed, side: x.side });
    }
    total.count = recs.length;
    const flags = Object.fromEntries(FLAGS.map((f) => [f.id, recs.filter((r) => (r.flags || []).includes(f.id)).length]));
    const order = new Map(s.defs.codes.map((c, i) => [c.id, i]));
    // 攻撃ごとの内訳
    const own = possessions(s, periodId);
    const scored = new Map(); // 攻撃の番号 → { points, made, shot }
    for (const x of plays.values()) {
      if (!x.poss) continue;
      const q = scored.get(x.poss) || { points: 0, made: 0, shot: 0 };
      if (x.made) { q.points += x.type; q.made += 1; }
      if (x.made || x.missed) q.shot += 1;
      scored.set(x.poss, q);
    }
    const group = (defs, key, only) => defs.map((d) => {
      const hit = own.filter((e) => e[key] === d.id && (!only || e.side === only));
      const sum = (k) => hit.reduce((n, e) => n + ((scored.get(possId(e)) || {})[k] || 0), 0);
      return { ...d, n: hit.length, points: sum('points'), made: sum('made'), shot: sum('shot') };
    }).filter((d) => d.n);
    const coverage = COVERAGES.map((d) => {
      const hit = recs.filter((r) => r.coverage === d.id);
      const x = hit.map((r) => shotOf(s, r));
      return { ...d, n: hit.length, made: x.filter((v) => v.made).length, shot: x.filter((v) => v.made || v.missed).length, points: x.reduce((n, v) => n + (v.made ? v.type : 0), 0) };
    }).filter((d) => d.n);
    const breakdown = {
      situationOf: group(SITUATIONS, 'situation', 'of'), situationDf: group(SITUATIONS, 'situation', 'df'),
      defense: group(DEFENSES, 'defense', 'df'), quality: group(QUALITIES, 'quality'), end: group(ENDS, 'end'), coverage,
    };
    return { codes: [...codes.values()].sort((a, b) => (order.get(a.codeId) ?? 999) - (order.get(b.codeId) ?? 999)), total, sides, shots, flags, breakdown };
  }

  /** 60秒（設定）を超えて記録中のもの。知らせるだけで、終わらせない */
  function overdue(s, now) {
    const p = running(s);
    if (!p) return [];
    return openRecords(s).filter((r) => elapsed(p, now) - r.startMs > s.defs.warnSec * 1000).map((r) => r.id);
  }
  const longPeriod = (s, now) => { const p = running(s); return !!p && now - p.startedAt > LONG_PERIOD_MS; };
  /** 時計が前の操作より戻っている（手で時刻を変えたときなど） */
  const clockWentBack = (s, now) => s.log.length > 0 && now < s.log[s.log.length - 1].at - 5000;

  // ---- 任意アンカー（会場では時刻だけ残す）
  function addMark(s, now) {
    const p = running(s);
    if (!p) throw new Error('先に「クォーター開始」を押してください');
    const m = { id: 'm' + uid(), periodId: p.id, atMs: elapsed(p, now), name: '' };
    s.marks.push(m);
    log(s, now, 'mark', m.id, null, m);
    return m;
  }
  function removeMark(s, id, now) {
    const m = s.marks.find((x) => x.id === id);
    if (!m) return;
    s.marks = s.marks.filter((x) => x !== m);
    for (const g of s.sync.segments) g.anchors = g.anchors.filter((a) => a.markId !== id);
    log(s, now, 'markRemove', id, m, null);
  }

  // ---------------------------------------------------------------- 映像との同期
  /** 区間の一覧。クォーターに区間がなければ作る（最初はクォーター全体で1つ） */
  function segments(s, periodId) {
    let list = s.sync.segments.filter((g) => g.periodId === periodId);
    if (!list.length) {
      const g = { id: 'g' + periodId, periodId, fromMs: 0, toMs: null, gameId: '', anchors: [] };
      s.sync.segments.push(g);
      list = [g];
    }
    return list.sort((a, b) => a.fromMs - b.fromMs);
  }
  const segment = (s, id) => s.sync.segments.find((g) => g.id === id);
  const segmentAt = (s, periodId, ms) => { const list = segments(s, periodId); return [...list].reverse().find((g) => ms >= g.fromMs) || list[0]; };
  const segmentEnd = (s, g) => { if (g.toMs != null) return g.toMs; const p = period(s, g.periodId); return p && p.endedAt ? p.endedAt - p.startedAt : Math.max(g.fromMs, ...live(s).filter((r) => r.periodId === p.id).map((r) => r.endMs || r.startMs)); };
  const sortAnchors = (list) => [...list].sort((a, b) => a.liveMs - b.liveMs);

  /** アンカーで経過msを映像の秒にする。外側は一番近いアンカーのずれをそのまま使う */
  function mapMs(anchors, ms) {
    const a = sortAnchors(anchors);
    const first = a[0]; const last = a[a.length - 1];
    if (ms <= first.liveMs) return { sec: first.videoSec + (ms - first.liveMs) / 1000, outside: ms < first.liveMs };
    if (ms >= last.liveMs) return { sec: last.videoSec + (ms - last.liveMs) / 1000, outside: ms > last.liveMs };
    const i = a.findIndex((x) => x.liveMs > ms);
    const x = a[i - 1]; const y = a[i];
    return { sec: x.videoSec + ((ms - x.liveMs) / (y.liveMs - x.liveMs)) * (y.videoSec - x.videoSec), outside: false };
  }
  /** 区間にアンカーがないとき: 同じ映像の隣の区間のアンカーを、Mac の時計の実時刻で借りる */
  function borrowed(s, g) {
    if (!g.gameId) return [];
    const p = period(s, g.periodId);
    const wall = p.startedAt + g.fromMs;
    let best = null;
    for (const o of s.sync.segments) {
      if (o === g || o.gameId !== g.gameId) continue;
      const op = period(s, o.periodId);
      for (const a of (op ? o.anchors : [])) {
        const d = Math.abs(op.startedAt + a.liveMs - wall);
        if (!best || d < best.d) best = { d, anchor: { kind: 'borrowed', liveMs: op.startedAt + a.liveMs - p.startedAt, videoSec: a.videoSec } };
      }
    }
    return best ? [best.anchor] : [];
  }
  const anchorsOf = (s, g) => (g.anchors.length ? sortAnchors(g.anchors) : borrowed(s, g));

  /** 区間の注意。noStart・noEnd（合わせていない）、drift（ずれが大きい）、order（順番が逆） */
  function segmentNotes(s, g) {
    const notes = [];
    if (!g.gameId) return notes;
    if (!g.anchors.length) return borrowed(s, g).length ? ['borrowed'] : [];
    const a = sortAnchors(g.anchors);
    if (!a.some((x) => x.kind === 'start')) notes.push('noStart');
    if (!a.some((x) => x.kind === 'end')) notes.push('noEnd');
    for (let i = 1; i < a.length; i++) {
      const dv = a[i].videoSec - a[i - 1].videoSec; const dl = (a[i].liveMs - a[i - 1].liveMs) / 1000;
      if (dv <= 0) notes.push('order');
      else if (Math.abs(dv - dl) > 3 && Math.abs(dv / dl - 1) > 0.01) notes.push('drift');
    }
    return [...new Set(notes)];
  }

  /** 区間をこの映像の videoSec（区間の先頭の位置）に置く。同じ映像なら、全部のアンカーを一緒にずらす */
  function place(s, segId, gameId, videoSec, now) {
    const g = segment(s, segId);
    const before = copy(g);
    if (g.gameId === gameId && g.anchors.length) {
      const d = videoSec - mapMs(g.anchors, g.fromMs).sec;
      for (const a of g.anchors) a.videoSec += d;
    } else {
      g.gameId = gameId;
      g.anchors = [{ kind: 'start', liveMs: g.fromMs, videoSec, markId: null }];
    }
    log(s, now, 'place', segId, before, g);
  }
  /** 経過 liveMs の場面を、映像の videoSec に固定する（kind: start / end / pin / mark） */
  function setAnchor(s, segId, { liveMs, videoSec, kind = 'pin', markId = null }, now) {
    const g = segment(s, segId);
    if (!g.gameId) throw new Error('先にこのクォーターを映像に置いてください');
    const before = copy(g.anchors);
    g.anchors = g.anchors.filter((a) => Math.abs(a.liveMs - liveMs) >= 1 && !(kind === 'start' && a.kind === 'start') && !(kind === 'end' && a.kind === 'end'));
    g.anchors.push({ kind, liveMs, videoSec, markId });
    g.anchors = sortAnchors(g.anchors);
    log(s, now, 'anchor', segId, before, g.anchors);
  }
  function removeAnchor(s, segId, liveMs, now) {
    const g = segment(s, segId);
    const before = copy(g.anchors);
    g.anchors = g.anchors.filter((a) => a.liveMs !== liveMs);
    log(s, now, 'anchorRemove', segId, before, g.anchors);
  }
  /** 「時計から推定して置く」: アンカーを置かずに映像だけ決める */
  function assignGame(s, segId, gameId, now) {
    const g = segment(s, segId);
    const before = copy(g);
    g.gameId = gameId; g.anchors = [];
    log(s, now, 'assign', segId, before, g);
  }
  /** 映像が途中で分かれているとき、区間を atMs で2つに分ける */
  function splitSegment(s, periodId, atMs, now) {
    const g = segmentAt(s, periodId, atMs);
    if (atMs <= g.fromMs || (g.toMs != null && atMs >= g.toMs)) throw new Error('区間の途中で分けてください');
    const n = { id: 'g' + uid(), periodId, fromMs: atMs, toMs: g.toMs, gameId: '', anchors: g.anchors.filter((a) => a.liveMs >= atMs) };
    if (n.anchors.length) n.gameId = g.gameId;
    g.anchors = g.anchors.filter((a) => a.liveMs < atMs);
    g.toMs = atMs;
    s.sync.segments.push(n);
    log(s, now, 'split', n.id, null, n);
    return n;
  }
  function joinSegment(s, segId, now) {
    const g = segment(s, segId);
    const list = segments(s, g.periodId);
    const i = list.indexOf(g);
    if (i < 1) return;
    const prev = list[i - 1];
    prev.toMs = g.toMs;
    if (prev.gameId === g.gameId) prev.anchors = sortAnchors([...prev.anchors, ...g.anchors]);
    s.sync.segments = s.sync.segments.filter((x) => x !== g);
    log(s, now, 'join', segId, g, null);
  }

  /**
   * 記録を映像の時刻にする。games: { <ID>: 試合 }
   * 返り値: { gameId, start, end, warnings: [], error: '' }（error があると確定できない）
   */
  function convert(s, r, games) {
    const out = { gameId: '', start: 0, end: 0, warnings: [], error: '' };
    if (r.endMs == null) return { ...out, error: 'open' };
    const g = segmentAt(s, r.periodId, r.startMs);
    const anchors = anchorsOf(s, g);
    if (!g.gameId || !anchors.length) return { ...out, error: 'unassigned' };
    out.gameId = g.gameId;
    const game = games[g.gameId];
    if (!game) return { ...out, error: 'nogame' };
    const notes = segmentNotes(s, g);
    if (notes.includes('order')) return { ...out, error: 'order' };
    const a = mapMs(anchors, r.startMs); const b = mapMs(anchors, r.endMs);
    const dur = game.duration || Infinity;
    out.start = round(Math.max(0, a.sec)); out.end = round(Math.min(dur, b.sec));
    if (b.sec <= 0 || a.sec >= dur) return { ...out, error: 'outOfVideo' };
    if (out.end - out.start < 0.3) return { ...out, error: 'short' };
    if (notes.includes('borrowed')) out.warnings.push('borrowed');
    else {
      if (a.outside || b.outside) out.warnings.push('outside');
      if (notes.includes('noStart') || notes.includes('noEnd')) out.warnings.push('missing');
    }
    if (notes.includes('drift')) out.warnings.push('drift');
    if (a.sec < 0 || b.sec > dur) out.warnings.push('clamped');
    if (g.toMs != null && r.endMs > g.toMs) out.warnings.push('crossing');
    return out;
  }

  // ---------------------------------------------------------------- 確定取り込み
  const clipId = (r) => 'live_' + r.id;
  const clipPeriod = (name) => (/^OT/.test(name) ? 'OT' : name);
  const sameField = (k, a, b) => (k === 'start' || k === 'end' ? Math.abs((a || 0) - (b || 0)) < 0.005
    : k === 'labels' ? JSON.stringify([...(a || [])].sort()) === JSON.stringify([...(b || [])].sort())
      : (a || '') === (b || ''));
  const sameClip = (a, b) => CLIP_KEYS.every((k) => sameField(k, a[k], b[k]));
  const pick = (c) => Object.fromEntries(CLIP_KEYS.map((k) => [k, copy(c[k] ?? (k === 'labels' ? [] : ''))]));
  const wanted = (s, r, conv) => ({ gameId: conv.gameId, start: conv.start, end: conv.end, codeId: r.codeId, labels: [...r.labels], period: clipPeriod((period(s, r.periodId) || {}).name || '') });

  /**
   * 確定の前の一覧。clips: { <ID>: クリップ }（他の人の「自分だけ」も含めて渡す）
   * action: create 新しく作る / update 書き換える / same 変わらない / conflict 分析タブで直してある
   *         recreate 消されている / foreign 別の取り込みがある / hold 保留
   */
  function plan(s, { games, clips, me }) {
    const items = [];
    for (const r of live(s)) {
      const id = clipId(r);
      const conv = convert(s, r, games);
      const cur = clips[id] || null;
      const done = s.confirmed[r.id] || null;
      const it = { record: r, clipId: id, conv, cur, warnings: conv.warnings, want: null, action: 'hold' };
      items.push(it);
      if (conv.error) continue;
      it.want = wanted(s, r, conv);
      const mine = cur && String(cur.createdBy || '').toLowerCase() === me && (cur.live || {}).session === s.sessionId;
      // 自分が作ったのに対応の記録がない（途中で止まった）ときは、自分のものとして扱う
      const written = done ? done.written : mine ? pick(cur) : null;
      if (!cur) it.action = done ? 'recreate' : 'create';
      else if (!written) it.action = 'foreign';
      else if (sameClip(it.want, cur)) it.action = 'same';
      else if (sameClip(cur, written)) it.action = 'update';
      else it.action = sameClip(it.want, written) ? 'same' : 'conflict';
    }
    const alive = new Set(live(s).map((r) => r.id));
    const removes = Object.entries(s.confirmed).filter(([rid]) => !alive.has(rid)).map(([rid, d]) => ({ recordId: rid, clipId: d.clipId, cur: clips[d.clipId] || null }));
    return { items, removes };
  }
  function markConfirmed(s, recordId, written, by, now) {
    s.confirmed[recordId] = { clipId: clipId({ id: recordId }), written: pick(written), at: now, by };
    log(s, now, 'confirm', recordId, null, written);
  }
  function unconfirm(s, recordId, now) {
    delete s.confirmed[recordId];
    log(s, now, 'unconfirm', recordId);
  }
  /** 一覧に出す状態: open / unassigned / error / confirmed / changed / warn / synced */
  function status(s, r, games) {
    const c = convert(s, r, games);
    if (c.error === 'open') return 'open';
    const done = s.confirmed[r.id];
    if (done) return !c.error && sameClip(wanted(s, r, c), done.written) ? 'confirmed' : 'changed';
    if (c.error) return c.error === 'unassigned' ? 'unassigned' : 'error';
    return c.warnings.length ? 'warn' : 'synced';
  }
  /** 状態ごとの本数（確認画面の絞り込みや確定前の件数表示に使う） */
  function statusCounts(s, games) {
    const c = { total: 0, open: 0, unassigned: 0, error: 0, warn: 0, synced: 0, confirmed: 0, changed: 0, ready: 0, hold: 0 };
    for (const r of live(s)) {
      const st = status(s, r, games);
      c.total += 1;
      c[st] += 1;
      if (st === 'open' || st === 'unassigned' || st === 'error') c.hold += 1;
      else c.ready += 1;
    }
    return c;
  }

  const KFRLive = {
    VERSION, create, period, running, elapsed, nextName, startPeriod, endPeriod, reopenPeriod, cancelPeriod,
    record, live, openRecords, codeDef, labelDef, pressCode, addRecord, endRecord, setDeleted, editRecord, withLabel, pressLabel,
    overdue, longPeriod, clockWentBack, addMark, removeMark,
    segments, segment, segmentAt, segmentEnd, segmentNotes, anchorsOf, mapMs, place, setAnchor, removeAnchor, assignGame, splitSegment, joinSegment,
    convert, clipId, plan, pick, wanted, sameClip, markConfirmed, unconfirm, status, statusCounts,
    FLAGS, SIDES, SIDE_KEY, guessSide, targetsOf,
    SITUATIONS, DEFENSES, COVERAGES, QUALITIES, ENDS, DEAD_KEY, isCascade, possId, possessions, currentPoss, possOf, toggleDead, setPossTag, setCoverage, pressFlag, setSpot, setSide, codeShown, shotOf, stats,
  };
  if (typeof module === 'object' && module.exports) module.exports = KFRLive;
  else root.KFRLive = KFRLive;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.39.0-web-20270102-195546 */

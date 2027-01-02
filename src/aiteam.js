'use strict';
/*
 * AI チーム判定・ラベリング・連番付け（画面に関係しない共通ロジック）
 * Mac 版（src/・lib/ai.js）・Web 版（src/・webapp/host.js）・自動テストで共有する。
 */
(function (root) {
  const DEFAULT_MODEL = 'gemini-helium';
  const MODELS = [
    { id: 'gemini-helium', label: 'Gemini Helium（おすすめ・標準）' },
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite（最速・低コスト）' },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon（高精度）' },
  ];
  const DEFAULT_ENDPOINT = 'https://generativelanguage.googleapis.com/v1/interactions';

  const RESPONSE_SCHEMA = {
    type: 'object',
    properties: {
      team: { type: 'string' },
      opponent: { type: 'string' },
      confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
      reason: { type: 'string' },
    },
    required: ['team', 'opponent', 'confidence', 'reason'],
  };

  /** 表記ゆれ吸収用の正規化（NFKC・前後空白除去・連続空白圧縮・小文字化） */
  function normName(s) {
    return String(s || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  /** 既存の文字列一覧から正規化一致する正確な名称を返す（なければ空文字） */
  function findMatchingName(rawName, existingNames) {
    const key = normName(rawName);
    if (!key) return '';
    for (const n of existingNames || []) {
      if (normName(n) === key) return String(n);
    }
    return '';
  }

  /** { id, name } の一覧から正規化一致する要素を返す（なければ null） */
  function findMatchingItem(rawName, items) {
    const key = normName(rawName);
    if (!key) return null;
    for (const it of items || []) {
      if (it && normName(it.name) === key) return it;
    }
    return null;
  }

  /** [start, end] から判定用フレームの時刻（秒）を最大 count 点取り出す */
  function sampleTimestamps(start, end, count = 5) {
    const s = Math.max(0, Number(start) || 0);
    const e = Math.max(s, Number(end) || s);
    const dur = e - s;
    const round2 = (v) => Math.round(v * 100) / 100;
    let ratios;
    if (dur < 0.5) ratios = [0];
    else if (dur < 2.0) ratios = [0.15, 0.5, 0.85];
    else if (count >= 5) ratios = [0.1, 0.3, 0.5, 0.7, 0.9];
    else {
      const n = Math.max(1, Math.floor(count));
      ratios = Array.from({ length: n }, (_, i) => (n === 1 ? 0.5 : 0.1 + (0.8 * i) / (n - 1)));
    }
    const out = [];
    for (const r of ratios) {
      const t = round2(s + dur * r);
      if (!out.includes(t)) out.push(t);
    }
    return out;
  }

  /** チーム用ラベルグループを選ぶ（記憶済み ID → 名前マッチ → null） */
  function pickTeamLabelGroup(labelGroups, preferredId) {
    const list = Array.isArray(labelGroups) ? labelGroups : [];
    if (preferredId) {
      const hit = list.find((g) => g && g.id === preferredId);
      if (hit) return hit;
    }
    const kw = /チーム|bリーグ|b\.league/i;
    return list.find((g) => g && kw.test(String(g.name || ''))) || null;
  }

  /** 秒数を m:ss 形式にする（フレーム説明用） */
  function fmtSec(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  /** Gemini Interactions API 用のプロンプトと JSON スキーマを組み立てる */
  function buildPrompt({ existingTeams = [], existingLabels = [], targetSide = 'offense' } = {}) {
    const sideJa = targetSide === 'defense' ? 'ディフェンス側（守っているチーム）' : 'オフェンス側（攻めているチーム）';
    const oppJa = targetSide === 'defense' ? 'オフェンス側（攻めているチーム）' : 'ディフェンス側（守っているチーム）';
    const cleanList = (arr) => [...new Set((arr || []).map((x) => String(x || '').trim()).filter(Boolean))];
    const teams = cleanList(existingTeams);
    const labels = cleanList(existingLabels);

    const systemInstruction = [
      'あなたは日本のバスケットボール（主に Bリーグ。一部大学・高校バスケも含む）の試合映像アナリストです。',
      '時系列に並んだ複数枚の静止画から、コート上の2チームを特定し、指定された JSON スキーマだけで返答してください。',
      '判定の手がかり: スコアボードのチーム略称・カラー・ロゴ、ユニフォームの色・胸文字・ロゴ、コート中央やペイントのロゴ、会場の看板・LED。',
      '攻守の判別: ボールを保持・ドリブル・パス・シュートしている選手、ディフェンスの向きや構え、攻めているリングの方向、ショットクロックの状況から判断してください。',
      `返すチーム: team には「${sideJa}」のチーム名、opponent には「${oppJa}」のチーム名を入れてください。`,
      '名前の形式ルール:',
      '1. 下記の既存チーム名・既存ラベル名に一致するチームは、1文字も変えず既存名称どおりに返してください。',
      '2. 既存にない未登録チームは、既存名称の表記ルール（略称・正式名称・スペースの有無・カタカナ/英語など）に形式をそろえて返してください。既存名称が空なら分かりやすい Bリーグの一般的なチーム名（例: アルバルク東京、千葉ジェッツ、琉球ゴールデンキングス）を使ってください。',
      '3. チーム名の後ろに番号（1, 2 など）は絶対に付けないでください。',
      '4. 映像からどうしてもチームが特定できない場合のみ、team を空文字 ""、confidence を "low" にしてください。',
      '5. reason には判定の根拠を日本語で短く1文（40文字以内目安）で書いてください。',
    ].join('\n');

    const userText = [
      `以下のフレームは1つのクリップを時系列に抜いたものです。${sideJa}のチームを team に、もう一方を opponent に入れてください。`,
      `既存の登録チーム名一覧: ${teams.length ? teams.join(' / ') : '（まだ登録なし）'}`,
      `対象グループの既存ラベル一覧: ${labels.length ? labels.join(' / ') : '（まだ登録なし）'}`,
    ].join('\n');

    return { systemInstruction, userText, responseSchema: RESPONSE_SCHEMA };
  }

  /** v1/interactions への POST 本文を組み立てる */
  function buildInteractionBody({ model, frames, prompt }) {
    const useModel = MODELS.some((m) => m.id === model) ? model : DEFAULT_MODEL;
    const list = Array.isArray(frames) ? frames : [];
    const input = [{ type: 'text', text: prompt.userText }];
    list.forEach((f, i) => {
      const timeNote = f.time !== undefined && f.time !== null ? `（${fmtSec(f.time)}）` : '';
      input.push({ type: 'text', text: `フレーム ${i + 1}/${list.length}${timeNote}` });
      input.push({ type: 'image', data: String(f.base64 || ''), mime_type: f.mimeType || 'image/jpeg' });
    });
    return {
      model: useModel,
      store: false,
      system_instruction: prompt.systemInstruction,
      input,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: prompt.responseSchema || RESPONSE_SCHEMA,
      },
    };
  }

  /** Interactions API 応答 JSON から末尾の連続 model_output テキストを取り出す */
  function extractInteractionText(json) {
    if (!json || typeof json !== 'object') return '';
    if (Array.isArray(json.steps)) {
      const tail = [];
      for (let i = json.steps.length - 1; i >= 0; i--) {
        const st = json.steps[i];
        if (!st || st.type !== 'model_output') {
          if (tail.length) break;
          continue;
        }
        const parts = Array.isArray(st.content)
          ? st.content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text)
          : [];
        if (parts.length) tail.unshift(parts.join(''));
      }
      if (tail.length) return tail.join('');
    }
    if (typeof json.output_text === 'string') return json.output_text;
    return '';
  }

  /** Markdown の ```json ... ``` 囲みを外す */
  function stripCodeFence(text) {
    const s = String(text || '').trim();
    const m = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(s);
    return m ? m[1].trim() : s;
  }

  /** Interactions API 応答 JSON を { team, opponent, confidence, reason } に正規化する */
  function parseAiResponse(json) {
    const raw = stripCodeFence(extractInteractionText(json));
    if (!raw) return { team: '', opponent: '', confidence: 'low', reason: '応答から結果を読み取れませんでした' };
    let obj;
    try {
      obj = JSON.parse(raw);
    } catch (_) {
      return { team: '', opponent: '', confidence: 'low', reason: 'AI の応答形式を解釈できませんでした' };
    }
    const clean = (v) => String(v || '').trim().replace(/\s+/g, ' ');
    const conf = ['high', 'medium', 'low'].includes(obj.confidence) ? obj.confidence : 'low';
    const team = clean(obj.team);
    return {
      team,
      opponent: clean(obj.opponent),
      confidence: team ? conf : 'low',
      reason: clean(obj.reason).slice(0, 120),
    };
  }

  /** 既存クリップのタイトルから「<teamName> <数字>」の最大番号を求める */
  function existingMaxNumber(clips, teamName, excludeIds) {
    const target = normName(teamName);
    if (!target) return 0;
    const ex = excludeIds instanceof Set ? excludeIds : new Set(excludeIds || []);
    let max = 0;
    for (const c of clips || []) {
      if (!c || ex.has(c.id)) continue;
      const t = String(c.title || '').normalize('NFKC').trim();
      if (!t) continue;
      const m = /^(.+?)\s*(\d+)$/.exec(t);
      if (!m) continue;
      if (normName(m[1]) === target) {
        const n = parseInt(m[2], 10);
        if (Number.isFinite(n) && n > max) max = n;
      }
    }
    return max;
  }

  /**
   * 確認画面の内容から、新規登録するチーム・ラベルとクリップごとの更新内容を計算する。
   * numberMode: 'continue'（既存最大+1から） | 'perTeam'（チームごとに1から） | 'global'（選んだ順に通し番号）
   */
  function planApply({
    items = [],
    existingClips = [],
    existingTeams = [],
    existingLabels = [],
    targetGroupId = '',
    targetGroupExclusive = true,
    numberMode = 'continue',
  } = {}) {
    const groupLabels = targetGroupId
      ? (existingLabels || []).filter((l) => l && l.groupId === targetGroupId)
      : [];
    const teamNames = (existingTeams || []).map((t) => (typeof t === 'string' ? t : t && t.name)).filter(Boolean);
    const labelNames = groupLabels.map((l) => l && l.name).filter(Boolean);

    const enabledIds = new Set(items.filter((it) => it && it.enabled && String(it.teamName || '').trim()).map((it) => it.clipId));
    const newTeams = [];
    const newTeamKeys = new Set();
    const newLabels = [];
    const newLabelKeys = new Set();
    const counters = new Map();
    const updates = [];
    const skipped = [];
    let globalSeq = 0;

    for (const it of items) {
      if (!it || !it.enabled) {
        if (it) skipped.push(it.clipId);
        continue;
      }
      const raw = String(it.teamName || '').trim().replace(/\s+/g, ' ');
      if (!raw) {
        skipped.push(it.clipId);
        continue;
      }
      // 既存ラベル → 既存チーム → 入力値 の優先順で表記をそろえる
      const matchLabel = findMatchingName(raw, labelNames);
      const matchTeam = findMatchingName(raw, teamNames);
      const canonical = matchLabel || matchTeam || raw;
      const key = normName(canonical);

      if (!matchTeam && !newTeamKeys.has(key)) {
        newTeamKeys.add(key);
        newTeams.push(canonical);
      }
      if (!matchLabel && !newLabelKeys.has(key)) {
        newLabelKeys.add(key);
        newLabels.push(canonical);
      }

      let num;
      if (numberMode === 'global') {
        globalSeq += 1;
        num = globalSeq;
      } else {
        if (!counters.has(key)) {
          const base = numberMode === 'continue' ? existingMaxNumber(existingClips, canonical, enabledIds) : 0;
          counters.set(key, base);
        }
        num = counters.get(key) + 1;
        counters.set(key, num);
      }

      updates.push({
        clipId: it.clipId,
        teamName: canonical,
        number: num,
        title: `${canonical} ${num}`,
        isNewTeam: !matchTeam,
        isNewLabel: !matchLabel,
      });
    }

    return {
      needGroup: !targetGroupId && updates.length > 0,
      targetGroupExclusive: !!targetGroupExclusive,
      newTeams,
      newLabels,
      updates,
      skipped,
    };
  }

  /** 他グループのラベルを保ったまま、対象グループのラベルを付与（排他なら置換）する */
  function applyLabelsToClip(currentLabels, newLabelId, targetGroupId, allLabels, exclusive = true) {
    const out = [];
    const byId = new Map((allLabels || []).map((l) => [l.id, l]));
    for (const id of currentLabels || []) {
      const l = byId.get(id);
      if (exclusive && targetGroupId && l && l.groupId === targetGroupId) continue;
      if (!out.includes(id)) out.push(id);
    }
    if (newLabelId && !out.includes(newLabelId)) out.push(newLabelId);
    return out;
  }

  /** HTTP ステータスなどを専門用語なしの日本語エラー文へ変換する */
  function formatApiError(status, bodyText) {
    const s = Number(status) || 0;
    const body = String(bodyText || '');
    if (s === 401 || s === 403 || /api[_\s-]?key.*invalid|permission[_\s-]?denied/i.test(body)) {
      return 'Gemini の API キーが正しくないか、利用できません。設定 → AI判定 でキーを確かめてください';
    }
    if (s === 429 || /resource[_\s-]?exhausted|quota/i.test(body)) {
      return 'Gemini API の利用上限に達しました。少し待ってからもう一度試してください';
    }
    if (s === 404 || /model.*not found/i.test(body)) {
      return '選んだ AI モデルを利用できませんでした。別のモデルに切り替えて試してください';
    }
    if (s === 400) {
      return 'Gemini への送信内容が受け付けられませんでした。モデルやキーの設定を確認してください';
    }
    if (s >= 500) {
      return 'Gemini のサービスが一時的に混み合っています。少し待ってから試してください';
    }
    return `AI 判定に失敗しました（通信エラー ${s || '不明'}）`;
  }

  /** API の応答から使ったトークン数を読む（Interactions の usage。古い形の usageMetadata も読む）。読めなければ null */
  function parseUsage(json) {
    if (!json || typeof json !== 'object') return null;
    const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);
    const u = json.usage;
    const m = json.usageMetadata;
    let input = 0, output = 0, thought = 0, total = 0;
    if (u && typeof u === 'object') {
      input = num(u.total_input_tokens); output = num(u.total_output_tokens);
      thought = num(u.total_thought_tokens); total = num(u.total_tokens);
    } else if (m && typeof m === 'object') {
      input = num(m.promptTokenCount); output = num(m.candidatesTokenCount);
      thought = num(m.thoughtsTokenCount); total = num(m.totalTokenCount);
    } else {
      return null;
    }
    if (!total) total = input + output + thought;
    return { input, output, thought, total, calls: 1 };
  }

  /** 複数回分のトークン数を足す（null は無視） */
  function sumUsage(list) {
    const t = { input: 0, output: 0, thought: 0, total: 0, calls: 0 };
    for (const u of list || []) {
      if (!u) continue;
      t.input += u.input || 0; t.output += u.output || 0; t.thought += u.thought || 0;
      t.total += u.total || 0; t.calls += u.calls || 0;
    }
    return t;
  }

  /** 画面に出す1行（例: 合計 12,345 トークン（入力 12,000・出力 200・考え中 145）） */
  function formatUsage(u) {
    if (!u || !u.total) return '';
    const n = (v) => Number(v).toLocaleString('en-US');
    const parts = [`入力 ${n(u.input)}`, `出力 ${n(u.output)}`];
    if (u.thought) parts.push(`考え中 ${n(u.thought)}`);
    return `合計 ${n(u.total)} トークン（${parts.join('・')}）`;
  }

  /** API キーを画面表示用にマスクする（末尾4文字だけ見せる） */
  function maskKey(key) {
    const s = String(key || '').trim();
    if (!s) return '';
    if (s.length <= 6) return '••••';
    const head = s.slice(0, Math.min(4, Math.max(0, s.length - 6)));
    return `${head}…${s.slice(-4)}`;
  }

  const KFRAiTeam = {
    DEFAULT_MODEL,
    MODELS,
    DEFAULT_ENDPOINT,
    RESPONSE_SCHEMA,
    normName,
    findMatchingName,
    findMatchingItem,
    sampleTimestamps,
    pickTeamLabelGroup,
    buildPrompt,
    buildInteractionBody,
    extractInteractionText,
    parseAiResponse,
    existingMaxNumber,
    planApply,
    applyLabelsToClip,
    formatApiError,
    parseUsage,
    sumUsage,
    formatUsage,
    maskKey,
  };

  if (typeof module === 'object' && module.exports) module.exports = KFRAiTeam;
  else root.KFRAiTeam = KFRAiTeam;
})(typeof window !== 'undefined' ? window : globalThis);

/* kfr-build:2.41.0-web-20270103-004446 */

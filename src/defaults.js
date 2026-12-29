'use strict';
/**
 * 最初に使うコードボタン・ラベル。
 * チームにまだ何もないとき、最初に開いたコーチ（管理者）の画面から一度だけ登録する。
 * ID を固定しているので、二人が同時に登録しても重複しない。
 */
const DEFAULTS = (() => {
  // すべて「押して開始・もう一度押して終了」が既定（利用者の指定）。前後の秒数は「前後」に変えたときに使う
  const codes = [
    ['セットOF', '#0B2A5B', '1', 'toggle', 6, 3],
    ['トランジションOF', '#2A7DE1', '2', 'toggle', 6, 3],
    ['P&R', '#0E9AA7', '3', 'toggle', 6, 4],
    ['1on1', '#7B4FD6', '4', 'toggle', 6, 3],
    ['ポストプレー', '#1A7F37', '5', 'toggle', 6, 3],
    ['マンツーDF', '#C8102E', '6', 'toggle', 6, 3],
    ['ゾーンDF', '#E0457B', '7', 'toggle', 6, 3],
    ['トランジションDF', '#F08A24', '8', 'toggle', 6, 3],
    ['シュート', '#F2C811', '9', 'toggle', 6, 3],
    ['ターンオーバー', '#6E6E73', '0', 'toggle', 8, 3],
    ['リバウンド', '#3D8B8B', 'q', 'toggle', 5, 3],
    ['フリースロー', '#9A7B4F', 'w', 'toggle', 3, 10],
    ['ATO（タイムアウト明け）', '#174A86', 'e', 'toggle', 6, 3],
  ].map(([name, color, key, mode, pre, post], i) => ({ id: 'code' + String(i + 1).padStart(2, '0'), listId: 'cl01', name, color, key, mode, pre, post, order: i }));

  const labelGroups = [
    ['結果', '#1A7F37', true],
    ['シュート', '#F2C811', false],
    ['評価', '#7B4FD6', true],
    ['チーム', '#0B2A5B', true],
    ['選手', '#C8102E', false],
  ].map(([name, color, exclusive], i) => ({ id: 'lg' + String(i + 1).padStart(2, '0'), name, color, exclusive, order: i }));
  const g = Object.fromEntries(labelGroups.map((x) => [x.name, x.id]));
  const labels = [
    ['成功', '結果', 'g'], ['失敗', '結果', 'h'],          // A・S・D・F・Z・V は映像の操作に使うので避ける
    ['2P', 'シュート', 'r'], ['3P', 'シュート', 't'], ['レイアップ', 'シュート', 'y'],
    ['Good', '評価', 'b'], ['要改善', '評価', 'x'],
    ['自チーム', 'チーム', 'c'], ['相手', 'チーム', 'n'],
  ].map(([name, grp, key], i) => ({ id: 'lb' + String(i + 1).padStart(2, '0'), name, groupId: g[grp], key, order: i }));
  return { codes, labelGroups, labels };
})();

/** コード・ラベルがまだ1つもなければ初期値を登録（コーチ・管理者のみ） */
function seedDefaultsIfEmpty() {
  if (!isCoach()) return;
  if (S.offline || (S.health && S.health.cutOff)) return; // オフラインでは全員の記録がそろっていないことがある。「まだない」と思って足さない
  if (S.health && Object.values(S.health.broken || {}).some((x) => !x.hasCopy)) return; // 読めない人の記録に、もうあるかもしれない
  if (S.health && (S.health.locked || Object.values(S.health.newer || {}).some((x) => !x.hasCopy))) return; // 新しい版の記録で、この版では読めない人がいる
  // 最初のコードリスト「基本」（以前からあるコードはここに入る）
  if (!S.db.codeLists.length) put('codeLists', { id: DEFAULT_LIST, name: '基本', order: 0 }, { silent: true });
  if (!S.db.labelSets.length) put('labelSets', { id: DEFAULT_LSET, name: '基本', order: 0 }, { silent: true });
  if (S.db.codes.length || S.db.labelGroups.length || S.db.labels.length) return;
  const flag = get('fr_config', 'analysis');
  if (flag && flag.seeded) return; // 以前に登録済み（全部消した場合は戻さない）
  put('codes', DEFAULTS.codes.map((x) => ({ ...x })), { silent: true });
  put('labelGroups', DEFAULTS.labelGroups.map((x) => ({ ...x })), { silent: true });
  put('labels', DEFAULTS.labels.map((x) => ({ ...x })), { silent: true });
  put('fr_config', { id: 'analysis', seeded: true, seededAt: Date.now() }, { silent: true });
  changed('codes');
}

/* kfr-build:2.30.0-web-20261229-234831 */

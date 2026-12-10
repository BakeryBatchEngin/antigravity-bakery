/**
 * ロス管理システム共通：0.25（1/4）単位の数量正規化・表示・計算ユーティリティ
 *
 * 補足:
 * - PostgreSQL の NUMERIC(10, 2) カラムは node-postgres (pg) で文字列（例: "3.00", "0.25"）として返るため、
 *   すべての入口で normalizeQuarterQty を通して安全な数値へ揃える。
 * - 0.25 / 0.5 / 0.75 は 2進浮動小数点（IEEE 754）でも誤差なく厳密に表現できるため、
 *   入口で 0.25 単位に整えた値同士の加減算・比較では 0.999999... のような誤差が発生しない。
 */

export interface NormalizeQuarterOptions {
  /** マイナス値を許可するか（納品差異 delivery_diff のみ true） */
  allowNegative?: boolean;
}

/**
 * 任意の入力値（文字列・数値・空文字・null等）を 0.25 単位の数値へ正規化する。
 * 無効な値は 0 を返す。-0 は 0 に統一する。
 */
export function normalizeQuarterQty(
  value: unknown,
  options: NormalizeQuarterOptions = {}
): number {
  const { allowNegative = false } = options;
  if (value === null || value === undefined || value === '') return 0;

  const cleaned =
    typeof value === 'string' ? value.trim().replace(/,/g, '') : value;
  if (cleaned === '') return 0;

  const num = Number(cleaned);
  if (!Number.isFinite(num)) return 0;

  // 0.25 単位へ四捨五入（0から遠い側へ対称丸め）
  const sign = num < 0 ? -1 : 1;
  const rounded = (sign * Math.floor(Math.abs(num) * 4 + 0.5 + 1e-9)) / 4;

  if (!allowNegative && rounded < 0) return 0;
  return rounded === 0 ? 0 : rounded;
}

/**
 * 入力値が 0.25 の倍数（例: 0, 0.25, 0.5, 0.75, 1, -1.25）かどうかを厳密に判定する。
 * 空文字・null・undefined は「0（妥当）」とみなす。
 */
export function isQuarterMultiple(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true;
  const cleaned =
    typeof value === 'string' ? value.trim().replace(/,/g, '') : value;
  if (cleaned === '') return true;

  const num = Number(cleaned);
  if (!Number.isFinite(num)) return false;

  const scaled = num * 4;
  return Math.abs(scaled - Math.round(scaled)) < 1e-9;
}

/**
 * 2つの 0.25 単位数値を安全に加算し、結果を 0.25 単位に整えて返す。
 */
export function addQuarterQty(
  a: unknown,
  b: unknown,
  options: NormalizeQuarterOptions = { allowNegative: true }
): number {
  const na = normalizeQuarterQty(a, { allowNegative: true });
  const nb = normalizeQuarterQty(b, { allowNegative: true });
  return normalizeQuarterQty(na + nb, options);
}

/**
 * 【案A】「ー」ボタン押下時の減算ロジック
 * - 小数の端数があるとき → 直下の整数へ切り下げ（例: 1.75 → 1, 0.25 → 0, -0.25 → -1, -1.75 → -2）
 * - すでに整数のとき     → 従来通り 1 減算（例: 2 → 1, 1 → 0, 0 → -1）
 * - minValue が指定されている場合は下限でクランプする。
 */
export function stepDownWhole(current: unknown, minValue = 0): number {
  const val = normalizeQuarterQty(current, { allowNegative: true });
  const minVal = normalizeQuarterQty(minValue, { allowNegative: true });
  const quarters = Math.round(val * 4);
  const isInteger = quarters % 4 === 0;

  const stepped = isInteger ? val - 1 : Math.floor(val);
  const clamped = Math.max(minVal, stepped);
  return clamped === 0 ? 0 : normalizeQuarterQty(clamped, { allowNegative: true });
}

/**
 * 数量の表示用フォーマット（不要な末尾ゼロ・小数点を除去）
 * 例: 3.00 -> "3", 1.50 -> "1.5", 0.25 -> "0.25", 0 -> "0", -0.75 -> "-0.75"
 */
export function formatQty(value: unknown): string {
  const num = normalizeQuarterQty(value, { allowNegative: true });
  if (Number.isInteger(num)) return String(num);
  // 小数第2位までで末尾の 0 を削除（0.50 -> "0.5", 0.25 -> "0.25"）
  return num.toFixed(2).replace(/0$/, '');
}

/**
 * 数量のカンマ区切り表示用フォーマット（ランキング・集計表向け）
 * 例: 1200 -> "1,200", 1200.5 -> "1,200.5", 0.25 -> "0.25"
 */
export function formatQtyLocale(value: unknown): string {
  const num = normalizeQuarterQty(value, { allowNegative: true });
  return num.toLocaleString('ja-JP', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}

/**
 * 売価ベース金額の円単位四捨五入（PostgreSQL の ROUND(numeric) と完全一致する「0から遠い側への四捨五入」）
 * 例: 87.5 -> 88, -87.5 -> -88, 87.25 -> 87, 87.75 -> 88
 */
export function roundYen(value: number): number {
  if (!Number.isFinite(value) || value === 0) return 0;
  const sign = value < 0 ? -1 : 1;
  const rounded = sign * Math.floor(Math.abs(value) + 0.5 + 1e-9);
  return rounded === 0 ? 0 : rounded;
}

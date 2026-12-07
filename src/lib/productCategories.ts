/**
 * 販売商品マスタの2階層カテゴリー（大カテゴリー ＋ 中カテゴリー「生地の種類」）と
 * 商品原価のフォーマット・並び順・配色を一元管理する共通定義モジュール
 */

export interface CategoryGroup {
  category: string;
  subCategories: readonly string[];
}

// 大カテゴリー・中カテゴリー（生地の種類）の固定マスタ定義（上からの順がそのまま表示順・並び順）
export const PRODUCT_CATEGORY_GROUPS: readonly CategoryGroup[] = [
  {
    category: 'ハード系',
    subCategories: [
      'バゲット生地',
      'チャバタ生地',
      'アングレ生地',
      'ヴィエノワ生地',
      'パリーヌ生地',
      'カンパーニュ生地',
      'エクッメク生地',
      'コンプレ生地',
      'セーグル生地',
      'リヴィエラ生地',
      'フーガス生地',
      'フォカッチャ生地',
      'トゥルト生地',
      'ハード生地その他',
    ],
  },
  {
    category: '食パン',
    subCategories: ['食パン', 'コンプレ食パン'],
  },
  {
    category: 'ハイファイバー',
    subCategories: ['ハイファイバー'],
  },
  {
    category: 'ヴィエノワズリー',
    subCategories: [
      'クロワッサン生地',
      'フィユタージュ',
      'ザマンド',
      'スコーン生地',
      '2番生地',
      'ブリオッシュ生地',
      'カヌレ',
      'ヴィエその他',
    ],
  },
  {
    category: 'キッシュ',
    subCategories: ['キッシュ'],
  },
  {
    category: 'サンドイッチ',
    subCategories: ['サンドイッチ'],
  },
  {
    category: 'パティスリー',
    subCategories: ['タルト', 'シュー', 'エクレア', 'マカロン', 'パティスリその他'],
  },
  {
    category: '焼き菓子',
    subCategories: ['クッキー', '焼き菓子'],
  },
  {
    category: 'その他',
    subCategories: ['その他'],
  },
] as const;

// 大カテゴリー一覧（定義順）
export const MAJOR_CATEGORIES: string[] = PRODUCT_CATEGORY_GROUPS.map(g => g.category);

// 全中カテゴリー（生地の種類）一覧（定義順・重複なし）
export const ALL_SUB_CATEGORIES: string[] = Array.from(
  new Set(PRODUCT_CATEGORY_GROUPS.flatMap(g => [...g.subCategories]))
);

// 大カテゴリー名 → 並び順インデックスの高速検索マップ
const MAJOR_ORDER_MAP = new Map<string, number>();
// 大カテゴリー名 → 中カテゴリー名 → 並び順インデックスのマップ
const SUB_ORDER_MAP = new Map<string, Map<string, number>>();
// グローバルの中カテゴリー並び順（大カテゴリーと不一致の場合のフォールバック用）
const GLOBAL_SUB_ORDER_MAP = new Map<string, number>();

PRODUCT_CATEGORY_GROUPS.forEach((group, majorIdx) => {
  MAJOR_ORDER_MAP.set(group.category, majorIdx);
  const subMap = new Map<string, number>();
  group.subCategories.forEach((sub, subIdx) => {
    subMap.set(sub, subIdx);
    if (!GLOBAL_SUB_ORDER_MAP.has(sub)) {
      GLOBAL_SUB_ORDER_MAP.set(sub, majorIdx * 100 + subIdx);
    }
  });
  SUB_ORDER_MAP.set(group.category, subMap);
});

/** DBの store_product_categories 行配列から CategoryGroup[] を構築する（未登録時は標準定義を返す） */
export function buildCategoryGroupsFromRows(
  rows: Array<{
    major_category: string;
    sub_category: string;
    major_sort_order?: number;
    sub_sort_order?: number;
  }> | null | undefined
): CategoryGroup[] {
  if (!rows || rows.length === 0) {
    return PRODUCT_CATEGORY_GROUPS.map(g => ({
      category: g.category,
      subCategories: [...g.subCategories],
    }));
  }

  const sortedRows = [...rows].sort((a, b) => {
    const mDiff = Number(a.major_sort_order ?? 0) - Number(b.major_sort_order ?? 0);
    if (mDiff !== 0) return mDiff;
    const sDiff = Number(a.sub_sort_order ?? 0) - Number(b.sub_sort_order ?? 0);
    if (sDiff !== 0) return sDiff;
    return String(a.sub_category || '').localeCompare(String(b.sub_category || ''), 'ja');
  });

  const groupMap = new Map<string, string[]>();
  for (const row of sortedRows) {
    const major = String(row.major_category || '').trim();
    const sub = String(row.sub_category || '').trim();
    if (!major) continue;
    if (!groupMap.has(major)) {
      groupMap.set(major, []);
    }
    const list = groupMap.get(major)!;
    if (sub && !list.includes(sub)) {
      list.push(sub);
    }
  }

  const groups: CategoryGroup[] = [];
  for (const [category, subCategories] of groupMap.entries()) {
    groups.push({
      category,
      subCategories: subCategories.length > 0 ? subCategories : [category],
    });
  }

  return groups.length > 0
    ? groups
    : PRODUCT_CATEGORY_GROUPS.map(g => ({
        category: g.category,
        subCategories: [...g.subCategories],
      }));
}

/** 指定した大カテゴリーに属する中カテゴリー（生地の種類）一覧を返す */
export function getSubCategoriesForMajor(
  majorCategory?: string | null,
  groups: readonly CategoryGroup[] = PRODUCT_CATEGORY_GROUPS
): string[] {
  const key = String(majorCategory || '').trim();
  const found = groups.find(g => g.category === key);
  return found ? [...found.subCategories] : [];
}

/** 大カテゴリーに紐づく中カテゴリーが1つだけなら自動でその値を返す（例：キッシュ → キッシュ） */
export function getDefaultSubCategory(
  majorCategory?: string | null,
  groups: readonly CategoryGroup[] = PRODUCT_CATEGORY_GROUPS
): string {
  const subs = getSubCategoriesForMajor(majorCategory, groups);
  return subs.length === 1 ? subs[0] : '';
}

/** 任意のカテゴリー定義（企業カスタマイズ含む）から高速な並び順比較関数を生成する */
export function createCategoryComparator(groups: readonly CategoryGroup[] = PRODUCT_CATEGORY_GROUPS) {
  const majorOrderMap = new Map<string, number>();
  const subOrderMap = new Map<string, Map<string, number>>();
  const globalSubOrderMap = new Map<string, number>();

  groups.forEach((group, majorIdx) => {
    majorOrderMap.set(group.category, majorIdx);
    const subMap = new Map<string, number>();
    group.subCategories.forEach((sub, subIdx) => {
      subMap.set(sub, subIdx);
      if (!globalSubOrderMap.has(sub)) {
        globalSubOrderMap.set(sub, majorIdx * 100 + subIdx);
      }
    });
    subOrderMap.set(group.category, subMap);
  });

  const getMajorOrder = (cat: string) => {
    if (!cat) return 1000;
    const idx = majorOrderMap.get(cat);
    return idx !== undefined ? idx : 999;
  };

  const getSubOrder = (cat: string, sub: string) => {
    if (!sub) return 10000;
    const subMap = subOrderMap.get(cat);
    if (subMap && subMap.has(sub)) return subMap.get(sub)!;
    const globalIdx = globalSubOrderMap.get(sub);
    if (globalIdx !== undefined) return 5000 + globalIdx;
    return 9999;
  };

  return (
    a: { category?: string | null; subCategory?: string | null; sub_category?: string | null; productCode?: string; product_code?: string },
    b: { category?: string | null; subCategory?: string | null; sub_category?: string | null; productCode?: string; product_code?: string }
  ): number => {
    const catA = String(a.category || '').trim();
    const catB = String(b.category || '').trim();
    const majorOrderA = getMajorOrder(catA);
    const majorOrderB = getMajorOrder(catB);
    if (majorOrderA !== majorOrderB) {
      return majorOrderA - majorOrderB;
    }
    if (majorOrderA === 999 && catA !== catB) {
      return catA.localeCompare(catB, 'ja');
    }

    const subA = String(a.subCategory ?? a.sub_category ?? '').trim();
    const subB = String(b.subCategory ?? b.sub_category ?? '').trim();
    const subOrderA = getSubOrder(catA, subA);
    const subOrderB = getSubOrder(catB, subB);
    if (subOrderA !== subOrderB) {
      return subOrderA - subOrderB;
    }
    if (subOrderA === 9999 && subA !== subB) {
      return subA.localeCompare(subB, 'ja');
    }

    const codeA = String(a.productCode ?? a.product_code ?? '').trim();
    const codeB = String(b.productCode ?? b.product_code ?? '').trim();
    return codeA.localeCompare(codeB, 'ja', { numeric: true });
  };
}

/** 大カテゴリーの並び順インデックスを返す（定義済み: 0〜8 / リスト外: 999 / 未設定: 1000） */
export function getMajorCategorySortOrder(category?: string | null): number {
  const c = String(category || '').trim();
  if (!c) return 1000;
  const idx = MAJOR_ORDER_MAP.get(c);
  return idx !== undefined ? idx : 999;
}

/** 中カテゴリーの並び順インデックスを返す（定義済み: 0〜 / リスト外: 9999 / 未設定: 10000） */
export function getSubCategorySortOrder(
  category?: string | null,
  subCategory?: string | null
): number {
  const c = String(category || '').trim();
  const s = String(subCategory || '').trim();
  if (!s) return 10000;

  const subMap = SUB_ORDER_MAP.get(c);
  if (subMap && subMap.has(s)) {
    return subMap.get(s)!;
  }
  const globalIdx = GLOBAL_SUB_ORDER_MAP.get(s);
  if (globalIdx !== undefined) {
    return 5000 + globalIdx;
  }
  return 9999;
}

/**
 * 商品を「大カテゴリー順 → 中カテゴリー（生地の種類）順 → 商品コード昇順」で比較するソート関数
 */
export function compareProductsByCategory(
  a: { category?: string | null; subCategory?: string | null; sub_category?: string | null; productCode?: string; product_code?: string },
  b: { category?: string | null; subCategory?: string | null; sub_category?: string | null; productCode?: string; product_code?: string },
  customGroups?: readonly CategoryGroup[]
): number {
  if (customGroups && customGroups.length > 0) {
    return createCategoryComparator(customGroups)(a, b);
  }
  const catA = String(a.category || '').trim();
  const catB = String(b.category || '').trim();
  const majorOrderA = getMajorCategorySortOrder(catA);
  const majorOrderB = getMajorCategorySortOrder(catB);
  if (majorOrderA !== majorOrderB) {
    return majorOrderA - majorOrderB;
  }
  // 両方ともリスト外のカスタム大カテゴリーの場合は五十音順
  if (majorOrderA === 999 && catA !== catB) {
    return catA.localeCompare(catB, 'ja');
  }

  const subA = String(a.subCategory ?? a.sub_category ?? '').trim();
  const subB = String(b.subCategory ?? b.sub_category ?? '').trim();
  const subOrderA = getSubCategorySortOrder(catA, subA);
  const subOrderB = getSubCategorySortOrder(catB, subB);
  if (subOrderA !== subOrderB) {
    return subOrderA - subOrderB;
  }
  // 両方ともリスト外の中カテゴリーの場合は五十音順
  if (subOrderA === 9999 && subA !== subB) {
    return subA.localeCompare(subB, 'ja');
  }

  const codeA = String(a.productCode ?? a.product_code ?? '').trim();
  const codeB = String(b.productCode ?? b.product_code ?? '').trim();
  return codeA.localeCompare(codeB, 'ja', { numeric: true });
}

// ==========================================
// カテゴリーごとの配色パレット（ロス入力画面・マスタ画面共通）
// ==========================================
export interface CategoryColorStyle {
  cardBg: string;
  cardBorder: string;
  badgeBg: string;
}

const CATEGORY_PALETTE_BY_NAME: Record<string, CategoryColorStyle> = {
  // 1. ハード系: アンバー（小麦色）
  ハード系: {
    cardBg: 'bg-amber-50/75',
    cardBorder: 'border-amber-200 hover:border-amber-400',
    badgeBg: 'bg-amber-200/80 text-amber-900 border-amber-300',
  },
  // 2. 食パン: スカイ（清潔な青）
  食パン: {
    cardBg: 'bg-sky-50/70',
    cardBorder: 'border-sky-200 hover:border-sky-400',
    badgeBg: 'bg-sky-200/80 text-sky-900 border-sky-300',
  },
  // 3. ハイファイバー: ライム（穀物・ヘルシー）
  ハイファイバー: {
    cardBg: 'bg-lime-50/75',
    cardBorder: 'border-lime-200 hover:border-lime-400',
    badgeBg: 'bg-lime-200/80 text-lime-900 border-lime-300',
  },
  // 4. ヴィエノワズリー: イエロー（バター・クロワッサン）
  ヴィエノワズリー: {
    cardBg: 'bg-yellow-50/75',
    cardBorder: 'border-yellow-200 hover:border-yellow-400',
    badgeBg: 'bg-yellow-200/80 text-yellow-900 border-yellow-300',
  },
  // 5. キッシュ: オレンジ（焼き色・惣菜系）
  キッシュ: {
    cardBg: 'bg-orange-50/70',
    cardBorder: 'border-orange-200 hover:border-orange-400',
    badgeBg: 'bg-orange-200/80 text-orange-900 border-orange-300',
  },
  // 6. サンドイッチ: エメラルド（新鮮なグリーン）
  サンドイッチ: {
    cardBg: 'bg-emerald-50/70',
    cardBorder: 'border-emerald-200 hover:border-emerald-400',
    badgeBg: 'bg-emerald-200/80 text-emerald-900 border-emerald-300',
  },
  // 7. パティスリー: ローズ（スイーツ・ピンク）
  パティスリー: {
    cardBg: 'bg-rose-50/70',
    cardBorder: 'border-rose-200 hover:border-rose-400',
    badgeBg: 'bg-rose-200/80 text-rose-900 border-rose-300',
  },
  // 8. 焼き菓子: パープル（ギフト・焼き菓子）
  焼き菓子: {
    cardBg: 'bg-purple-50/70',
    cardBorder: 'border-purple-200 hover:border-purple-400',
    badgeBg: 'bg-purple-200/80 text-purple-900 border-purple-300',
  },
  // 9. その他: インディゴ（落ち着いた青紫）
  その他: {
    cardBg: 'bg-indigo-50/70',
    cardBorder: 'border-indigo-200 hover:border-indigo-400',
    badgeBg: 'bg-indigo-200/80 text-indigo-900 border-indigo-300',
  },
};

const FALLBACK_PALETTES: CategoryColorStyle[] = [
  ...Object.values(CATEGORY_PALETTE_BY_NAME),
  {
    cardBg: 'bg-teal-50/70',
    cardBorder: 'border-teal-200 hover:border-teal-400',
    badgeBg: 'bg-teal-200/80 text-teal-900 border-teal-300',
  },
];

/** 大カテゴリー名（または商品コード接頭辞）に応じたカード配色・バッジ配色を返す */
export function getCategoryStyle(category?: string | null, productCode?: string | null): CategoryColorStyle {
  const cat = String(category || '').trim();
  const code = String(productCode || '').trim().toUpperCase();

  // 1. 定義済み9大カテゴリーへの完全一致
  if (cat && CATEGORY_PALETTE_BY_NAME[cat]) {
    return CATEGORY_PALETTE_BY_NAME[cat];
  }

  // 2. 部分一致または商品コード頭2文字からの推定（旧データ互換）
  if (cat.includes('ハード') || code.startsWith('OH')) return CATEGORY_PALETTE_BY_NAME['ハード系'];
  if (cat.includes('食パン')) return CATEGORY_PALETTE_BY_NAME['食パン'];
  if (cat.includes('ハイファイバー')) return CATEGORY_PALETTE_BY_NAME['ハイファイバー'];
  if (cat.includes('ヴィエノ') || code.startsWith('OV')) return CATEGORY_PALETTE_BY_NAME['ヴィエノワズリー'];
  if (cat.includes('キッシュ') || cat.includes('惣菜') || cat.includes('調理')) return CATEGORY_PALETTE_BY_NAME['キッシュ'];
  if (cat.includes('サンド') || code.startsWith('OS')) return CATEGORY_PALETTE_BY_NAME['サンドイッチ'];
  if (cat.includes('パティス') || cat.includes('菓子パン') || code.startsWith('OP')) return CATEGORY_PALETTE_BY_NAME['パティスリー'];
  if (cat.includes('焼き菓子')) return CATEGORY_PALETTE_BY_NAME['焼き菓子'];

  // 3. その他の独自カテゴリー文字列はハッシュで常に同一色へ決定
  if (cat) {
    let hash = 0;
    for (let i = 0; i < cat.length; i++) {
      hash = (hash << 5) - hash + cat.charCodeAt(i);
      hash |= 0;
    }
    const idx = Math.abs(hash) % FALLBACK_PALETTES.length;
    return FALLBACK_PALETTES[idx];
  }

  // 4. カテゴリー未設定
  return {
    cardBg: 'bg-white',
    cardBorder: 'border-gray-200 hover:border-gray-300',
    badgeBg: 'bg-gray-100 text-gray-700 border-gray-200',
  };
}

// ==========================================
// 商品原価の正規化・表示フォーマット（小数点2桁対応）
// ==========================================

/** 入力値を0以上の数値（小数第2位で四捨五入）に正規化する */
export function normalizeCostPrice(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return 0;
  const cleaned = typeof raw === 'string' ? raw.replace(/[,¥￥円\s]/g, '') : raw;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num * 100) / 100;
}

/** 商品原価の数値部分を整形（整数なら小数点なし、小数があれば最大2桁で末尾0を省く） */
export function formatCostNumber(value: number | null | undefined): string {
  const num = normalizeCostPrice(value);
  return num.toLocaleString('ja-JP', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}

/** 商品原価を通貨表記で整形（例: ¥120 / ¥85.5 / ¥85.25） */
export function formatCostPrice(value: number | null | undefined): string {
  return `¥${formatCostNumber(value)}`;
}

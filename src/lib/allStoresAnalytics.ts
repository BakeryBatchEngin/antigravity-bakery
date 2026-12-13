/**
 * 全店売上・ロス・ロス率一覧 共通集計ロジック
 * - 対象ロール（company_loss_manager, area_loss_manager, hq_loss_viewer, admin, super_admin）に応じたアクセス可能店舗を解決
 * - 任意選択された店舗IDリスト（ホワイトリスト検証済み）について、日次／週次／月次／年次の
 *   パン売上（実売上優先＋未入力日は計算売上フォールバック）、カフェ売上（ロス率計算から除外）、
 *   合計売上、ロス金額、ロス率、ロス原価、対売上ロス原価率、試食金額、試食率、実売上入力状況を算出する
 */
import type { SessionUser } from '@/lib/session';
import { normalizeCostPrice } from '@/lib/productCategories';
import { normalizeQuarterQty, roundYen } from '@/lib/quantityUtils';
import {
  getWeekRange,
  getMonthWeeks,
  getTotalWeeksInYear,
} from '@/lib/lossWeekUtils';

export const ALL_STORES_ALLOWED_ROLES = [
  'company_loss_manager',
  'area_loss_manager',
  'hq_loss_viewer',
  'admin',
  'super_admin',
];

export type AllStoresPeriodMode = 'day' | 'week' | 'month' | 'year';

export interface AvailableStoreItem {
  id: number;
  storeCode: string;
  storeName: string;
  hasCafe: boolean;
}

export interface AllStoresRow {
  storeId: number;
  storeCode: string;
  storeName: string;
  hasCafe: boolean;
  bakerySales: number;
  estimatedBakerySales: number;
  cafeSales: number | null;
  totalSales: number;
  wasteAmount: number;
  wasteRate: number;
  wasteCost: number;
  wasteCostRate: number;
  sampleAmount: number;
  sampleRate: number;
  actualSalesDays: number;
  estimatedSalesDays: number;
  activeDays: number;
  dayStatus: 'actual' | 'estimated' | 'unrecorded';
  statusLabel: string;
}

export interface AllStoresTotals {
  storeCount: number;
  bakerySales: number;
  cafeSales: number;
  totalSales: number;
  wasteAmount: number;
  wasteRate: number;
  wasteCost: number;
  wasteCostRate: number;
  sampleAmount: number;
  sampleRate: number;
  actualSalesDays: number;
  estimatedSalesDays: number;
  activeDays: number;
}

export interface AllStoresAnalyticsResult {
  periodMode: AllStoresPeriodMode;
  periodLabel: string;
  startDate: string;
  endDate: string;
  totalWeeks: number | null;
  availableStores: AvailableStoreItem[];
  selectedStoreIds: number[];
  rows: AllStoresRow[];
  totals: AllStoresTotals;
}

type Db = { get: Function; all: Function };

function resolvePeriodRange(opts: {
  periodMode: AllStoresPeriodMode;
  date?: string;
  year?: number;
  week?: number;
  month?: number;
}) {
  const { periodMode } = opts;
  const nowYear = new Date().getFullYear();
  const year = opts.year && opts.year >= 2000 ? opts.year : nowYear;

  if (periodMode === 'day') {
    const targetDate =
      opts.date && /^\d{4}-\d{2}-\d{2}$/.test(opts.date)
        ? opts.date
        : new Date().toISOString().slice(0, 10);
    return {
      periodLabel: `${targetDate}（日次）`,
      startDate: targetDate,
      endDate: targetDate,
      totalWeeks: null,
    };
  }

  if (periodMode === 'week') {
    const validWeek = opts.week && opts.week >= 1 ? opts.week : 1;
    const range = getWeekRange(year, validWeek);
    return {
      periodLabel: `${year}年 第${validWeek}週（${range.startDate.slice(5)} 〜 ${range.endDate.slice(5)}）`,
      startDate: range.startDate,
      endDate: range.endDate,
      totalWeeks: getTotalWeeksInYear(year),
    };
  }

  if (periodMode === 'month') {
    const validMonth = opts.month && opts.month >= 1 && opts.month <= 12 ? opts.month : 1;
    const weeks = getMonthWeeks(year, validMonth);
    const startDate = weeks[0]?.startDate || `${year}-${String(validMonth).padStart(2, '0')}-01`;
    const endDate = weeks[weeks.length - 1]?.endDate || `${year}-${String(validMonth).padStart(2, '0')}-28`;
    return {
      periodLabel: `${year}年 ${validMonth}月（${startDate.slice(5)} 〜 ${endDate.slice(5)}）`,
      startDate,
      endDate,
      totalWeeks: null,
    };
  }

  return {
    periodLabel: `${year}年（年間）`,
    startDate: `${year}-01-01`,
    endDate: `${year}-12-31`,
    totalWeeks: null,
  };
}

export async function buildAllStoresAnalytics(
  db: Db,
  user: SessionUser,
  params: {
    periodMode: AllStoresPeriodMode;
    date?: string;
    year?: number;
    week?: number;
    month?: number;
    requestedStoreIds?: number[] | null;
  }
): Promise<{ data?: AllStoresAnalyticsResult; error?: string; status?: number }> {
  if (!ALL_STORES_ALLOWED_ROLES.includes(user.role)) {
    return { error: '全店売上一覧を閲覧する権限がありません。', status: 403 };
  }

  // 1. テナント特定
  let tenantId: number | null = user.tenant_id ? Number(user.tenant_id) : null;
  if (!tenantId) {
    const uStore = await db.get(
      'SELECT s.tenant_id FROM stores s JOIN user_stores us ON us.store_id = s.id WHERE us.user_id = ? LIMIT 1',
      [user.id]
    );
    tenantId = uStore?.tenant_id ? Number(uStore.tenant_id) : null;
  }
  if (!tenantId && user.role !== 'super_admin') {
    return { error: '所属テナント情報が見つかりません。', status: 403 };
  }

  // 2. 閲覧可能店舗一覧の取得
  let rawStores: any[] = [];
  if (user.role === 'area_loss_manager') {
    rawStores = await db.all(
      `SELECT s.id, s.store_code, s.store_name, COALESCE(s.has_cafe, false) AS has_cafe
       FROM stores s
       JOIN user_stores us ON us.store_id = s.id
       WHERE us.user_id = ? AND s.tenant_id = ?
       ORDER BY s.store_code ASC, s.id ASC`,
      [user.id, tenantId]
    );
    if (rawStores.length === 0) {
      return { error: '担当店舗が設定されていません。管理者に店舗の割り当てを依頼してください。', status: 403 };
    }
  } else if (user.role === 'super_admin' && !tenantId) {
    rawStores = await db.all(
      `SELECT id, store_code, store_name, COALESCE(has_cafe, false) AS has_cafe
       FROM stores
       ORDER BY store_code ASC, id ASC`
    );
  } else {
    rawStores = await db.all(
      `SELECT id, store_code, store_name, COALESCE(has_cafe, false) AS has_cafe
       FROM stores
       WHERE tenant_id = ?
       ORDER BY store_code ASC, id ASC`,
      [tenantId]
    );
  }

  const availableStores: AvailableStoreItem[] = rawStores.map(s => ({
    id: Number(s.id),
    storeCode: String(s.store_code || ''),
    storeName: String(s.store_name || ''),
    hasCafe: Boolean(s.has_cafe),
  }));

  if (availableStores.length === 0) {
    return { error: '対象の店舗が登録されていません。', status: 400 };
  }

  const availableIdSet = new Set(availableStores.map(s => s.id));
  let selectedStoreIds: number[];
  if (Array.isArray(params.requestedStoreIds) && params.requestedStoreIds.length > 0) {
    selectedStoreIds = Array.from(new Set(params.requestedStoreIds.filter(id => availableIdSet.has(id))));
    if (selectedStoreIds.length === 0) {
      selectedStoreIds = availableStores.map(s => s.id);
    }
  } else {
    selectedStoreIds = availableStores.map(s => s.id);
  }

  const targetStores = availableStores.filter(s => selectedStoreIds.includes(s.id));
  const { periodLabel, startDate, endDate, totalWeeks } = resolvePeriodRange(params);

  // 3. 商品マスタ取得（売価・原価）
  const masterMap = new Map<string, { price: number; costPrice: number }>();
  if (tenantId) {
    const masterRows = await db.all(
      `SELECT product_code, retail_price, cost_price FROM store_products WHERE tenant_id = ?`,
      [tenantId]
    );
    for (const m of masterRows || []) {
      masterMap.set(String(m.product_code), {
        price: Number(m.retail_price ?? 0),
        costPrice: normalizeCostPrice(m.cost_price),
      });
    }
  }

  // 4. 選択店舗の発注・ロス・実売上データを一括取得
  const placeholders = selectedStoreIds.map(() => '?').join(',');
  const orderRows = await db.all(
    `SELECT store_id, order_date, product_code, SUM(quantity) AS quantity
     FROM store_sales_orders
     WHERE store_id IN (${placeholders}) AND order_date >= ? AND order_date <= ?
     GROUP BY store_id, order_date, product_code`,
    [...selectedStoreIds, startDate, endDate]
  );

  const wasteRows = await db.all(
    `SELECT store_id, target_date, product_code, order_quantity, waste_count, delivery_diff, sample_count
     FROM waste_records
     WHERE store_id IN (${placeholders}) AND target_date >= ? AND target_date <= ?`,
    [...selectedStoreIds, startDate, endDate]
  );

  const salesRows = await db.all(
    `SELECT store_id, target_date, sales_type, net_sales
     FROM daily_sales_records
     WHERE store_id IN (${placeholders}) AND target_date >= ? AND target_date <= ?`,
    [...selectedStoreIds, startDate, endDate]
  );

  // 5. 店舗×日付単位の集計構造を構築
  const recordedDaysByStore = new Map<number, Set<string>>();
  for (const w of wasteRows || []) {
    const sid = Number(w.store_id);
    if (!recordedDaysByStore.has(sid)) recordedDaysByStore.set(sid, new Set());
    recordedDaysByStore.get(sid)!.add(String(w.target_date));
  }

  // store_sales_orders + waste_records マージ（日次・期間画面と完全に同一規則）
  const orderMap = new Map<string, number>();
  for (const o of orderRows || []) {
    orderMap.set(`${o.store_id}__${o.order_date}__${o.product_code}`, normalizeQuarterQty(o.quantity ?? 0));
  }

  const wasteMap = new Map<string, any>();
  for (const w of wasteRows || []) {
    wasteMap.set(`${w.store_id}__${w.target_date}__${w.product_code}`, w);
  }

  const allItemKeys = new Set<string>([...orderMap.keys(), ...wasteMap.keys()]);

  // 店舗×日付の計算上売上・ロス・試食を累積
  const estSalesByStoreDay = new Map<string, number>();
  const wasteAmountByStore = new Map<number, number>();
  const wasteCostRawByStore = new Map<number, number>();
  const sampleAmountByStore = new Map<number, number>();

  for (const key of allItemKeys) {
    const [sidStr, dateStr, code] = key.split('__');
    const sid = Number(sidStr);
    const master = masterMap.get(code);
    const price = master?.price ?? 0;
    const costPrice = master?.costPrice ?? 0;

    const orderQtyFromTable = orderMap.get(key);
    const w = wasteMap.get(key);
    const orderQty = normalizeQuarterQty(orderQtyFromTable ?? w?.order_quantity ?? 0);
    const deliveryDiff = normalizeQuarterQty(w?.delivery_diff ?? 0, { allowNegative: true });
    const wasteCount = normalizeQuarterQty(w?.waste_count ?? 0);
    const sampleCount = normalizeQuarterQty(w?.sample_count ?? 0);

    const isRecorded = recordedDaysByStore.get(sid)?.has(dateStr) ?? false;
    const actualDeliveryQty = normalizeQuarterQty(orderQty + deliveryDiff, { allowNegative: true });
    const soldQty = isRecorded
      ? normalizeQuarterQty(actualDeliveryQty - wasteCount - sampleCount, { allowNegative: true })
      : 0;
    const soldAmount = isRecorded ? roundYen(soldQty * price) : 0;

    const sdKey = `${sid}__${dateStr}`;
    estSalesByStoreDay.set(sdKey, (estSalesByStoreDay.get(sdKey) || 0) + soldAmount);

    if (w) {
      wasteAmountByStore.set(sid, (wasteAmountByStore.get(sid) || 0) + roundYen(wasteCount * price));
      wasteCostRawByStore.set(sid, (wasteCostRawByStore.get(sid) || 0) + wasteCount * costPrice);
      sampleAmountByStore.set(sid, (sampleAmountByStore.get(sid) || 0) + roundYen(sampleCount * price));
    }
  }

  // 実売上の整理
  const actualBakeryByStoreDay = new Map<string, number>();
  const cafeSalesByStore = new Map<number, number>();
  const actualDaysByStore = new Map<number, Set<string>>();

  for (const s of salesRows || []) {
    const sid = Number(s.store_id);
    const dateStr = String(s.target_date);
    const netSales = Number(s.net_sales ?? 0);
    if (s.sales_type === 'bakery') {
      actualBakeryByStoreDay.set(`${sid}__${dateStr}`, netSales);
      if (!actualDaysByStore.has(sid)) actualDaysByStore.set(sid, new Set());
      actualDaysByStore.get(sid)!.add(dateStr);
    } else if (s.sales_type === 'cafe') {
      cafeSalesByStore.set(sid, (cafeSalesByStore.get(sid) || 0) + netSales);
    }
  }

  // 6. 店舗ごとの行データを生成
  const rows: AllStoresRow[] = [];
  let totalBakerySales = 0;
  let totalCafeSales = 0;
  let totalWasteAmount = 0;
  let totalWasteCostRaw = 0;
  let totalSampleAmount = 0;
  let totalActualSalesDays = 0;
  let totalEstimatedSalesDays = 0;
  let totalActiveDays = 0;

  for (const store of targetStores) {
    const sid = store.id;
    const recDays = recordedDaysByStore.get(sid) || new Set<string>();
    const actDays = actualDaysByStore.get(sid) || new Set<string>();
    const activeDaySet = new Set<string>([...recDays, ...actDays]);

    let bakerySales = 0;
    let estimatedBakerySales = 0;
    let actualSalesDays = 0;
    let estimatedSalesDays = 0;

    for (const dateStr of activeDaySet) {
      const sdKey = `${sid}__${dateStr}`;
      const est = estSalesByStoreDay.get(sdKey) || 0;
      estimatedBakerySales += est;

      if (actualBakeryByStoreDay.has(sdKey)) {
        bakerySales += actualBakeryByStoreDay.get(sdKey)!;
        actualSalesDays += 1;
      } else if (recDays.has(dateStr)) {
        bakerySales += est;
        estimatedSalesDays += 1;
      }
    }

    const cafeSales = store.hasCafe ? cafeSalesByStore.get(sid) || 0 : null;
    const totalSales = bakerySales + (cafeSales ?? 0);
    const wasteAmount = wasteAmountByStore.get(sid) || 0;
    const wasteCostRaw = wasteCostRawByStore.get(sid) || 0;
    const wasteCost = roundYen(wasteCostRaw);
    const sampleAmount = sampleAmountByStore.get(sid) || 0;

    // 重要ルール：ロス率・対売上ロス原価率・試食率の分母はパン売上（bakerySales）のみ（カフェ売上を除外）
    const wasteRate = bakerySales > 0 ? wasteAmount / bakerySales : 0;
    const wasteCostRate = bakerySales > 0 ? wasteCost / bakerySales : 0;
    const sampleRate = bakerySales > 0 ? sampleAmount / bakerySales : 0;

    const activeDays = activeDaySet.size;
    let dayStatus: 'actual' | 'estimated' | 'unrecorded' = 'unrecorded';
    let statusLabel = '';

    if (params.periodMode === 'day') {
      if (actualSalesDays > 0) {
        dayStatus = 'actual';
        statusLabel = '実売上済';
      } else if (estimatedSalesDays > 0) {
        dayStatus = 'estimated';
        statusLabel = '推計(未入力)';
      } else {
        dayStatus = 'unrecorded';
        statusLabel = '未入力';
      }
    } else {
      if (activeDays === 0) {
        dayStatus = 'unrecorded';
        statusLabel = 'データなし';
      } else if (estimatedSalesDays === 0) {
        dayStatus = 'actual';
        statusLabel = `実売上 ${actualSalesDays}日`;
      } else if (actualSalesDays === 0) {
        dayStatus = 'estimated';
        statusLabel = `推計 ${estimatedSalesDays}日`;
      } else {
        dayStatus = 'estimated';
        statusLabel = `実売上${actualSalesDays}日 / 推計${estimatedSalesDays}日`;
      }
    }

    rows.push({
      storeId: sid,
      storeCode: store.storeCode,
      storeName: store.storeName,
      hasCafe: store.hasCafe,
      bakerySales,
      estimatedBakerySales,
      cafeSales,
      totalSales,
      wasteAmount,
      wasteRate,
      wasteCost,
      wasteCostRate,
      sampleAmount,
      sampleRate,
      actualSalesDays,
      estimatedSalesDays,
      activeDays,
      dayStatus,
      statusLabel,
    });

    totalBakerySales += bakerySales;
    totalCafeSales += cafeSales ?? 0;
    totalWasteAmount += wasteAmount;
    totalWasteCostRaw += wasteCostRaw;
    totalSampleAmount += sampleAmount;
    totalActualSalesDays += actualSalesDays;
    totalEstimatedSalesDays += estimatedSalesDays;
    totalActiveDays += activeDays;
  }

  const totalWasteCost = roundYen(totalWasteCostRaw);
  const totals: AllStoresTotals = {
    storeCount: rows.length,
    bakerySales: totalBakerySales,
    cafeSales: totalCafeSales,
    totalSales: totalBakerySales + totalCafeSales,
    wasteAmount: totalWasteAmount,
    wasteRate: totalBakerySales > 0 ? totalWasteAmount / totalBakerySales : 0,
    wasteCost: totalWasteCost,
    wasteCostRate: totalBakerySales > 0 ? totalWasteCost / totalBakerySales : 0,
    sampleAmount: totalSampleAmount,
    sampleRate: totalBakerySales > 0 ? totalSampleAmount / totalBakerySales : 0,
    actualSalesDays: totalActualSalesDays,
    estimatedSalesDays: totalEstimatedSalesDays,
    activeDays: totalActiveDays,
  };

  return {
    data: {
      periodMode: params.periodMode,
      periodLabel,
      startDate,
      endDate,
      totalWeeks,
      availableStores,
      selectedStoreIds,
      rows,
      totals,
    },
  };
}

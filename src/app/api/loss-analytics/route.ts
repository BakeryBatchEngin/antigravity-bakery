import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getSessionUser } from '@/lib/session';
import { resolveLossStoreId, STORE_SWITCHABLE_ROLES } from '@/lib/lossStore';
import { normalizeCostPrice, buildCategoryGroupsFromRows, createCategoryComparator } from '@/lib/productCategories';
import { addQuarterQty, formatQty, normalizeQuarterQty, roundYen } from '@/lib/quantityUtils';
import {
  getWeekRange,
  getWeekInfoFromDate,
  getMonthWeeks,
  getYearMonths,
  getTotalWeeksInYear,
} from '@/lib/lossWeekUtils';

// 曜日の英語・日本語マッピングとキー判定
const DAY_KEYS = ['sun_hol', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const DAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const DAY_JA_LABELS = ['日', '月', '火', '水', '木', '金', '土'] as const;

function getDayInfo(dateStr: string) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayIdx = dt.getUTCDay();
  return {
    dayKey: DAY_KEYS[dayIdx],
    dayLabel: DAY_LABELS[dayIdx],
    dayJaLabel: DAY_JA_LABELS[dayIdx],
  };
}

// 時刻文字列 "HH:MM" を分に変換
function timeToMinutes(t: string | null | undefined): number | null {
  if (!t) return null;
  const m = String(t).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

// ==========================================
// 1. 日次（Dayモード）の実績集計
// ==========================================
async function buildDailyAnalytics(db: any, storeId: number, targetDate: string, tenantId: number | null) {
  // 1. 店舗情報
  const store = await db.get('SELECT id, store_name, store_code FROM stores WHERE id = ?', [storeId]);
  const profile = await db.get(
    'SELECT business_hours, location_characteristics FROM store_profiles WHERE store_id = ?',
    [storeId]
  );

  let businessHoursMap: any = null;
  if (profile?.business_hours) {
    try {
      businessHoursMap = JSON.parse(profile.business_hours);
    } catch (e) {
      businessHoursMap = null;
    }
  }

  const { dayKey, dayLabel, dayJaLabel } = getDayInfo(targetDate);
  const todayHours = businessHoursMap?.[dayKey] || { open: '08:00', close: '20:00', closed: false };
  const openMins = timeToMinutes(todayHours.open) ?? 8 * 60;
  const closeMins = timeToMinutes(todayHours.close) ?? 20 * 60;
  const totalOpenMinutes = Math.max(60, closeMins - openMins);

  // 2. 販売商品マスタ（原価・2階層カテゴリー含む）
  const masterMap = new Map<string, any>();
  if (tenantId) {
    const masterRows = await db.all(
      `SELECT product_code, product_name, retail_price, cost_price, category, sub_category, characteristics
       FROM store_products
       WHERE tenant_id = ?`,
      [tenantId]
    );
    for (const m of masterRows) {
      masterMap.set(m.product_code, m);
    }
  }

  // 3. 販売オーダー
  const orders = await db.all(
    `SELECT product_code, MAX(product_name) as product_name, SUM(quantity) as order_quantity
     FROM store_sales_orders
     WHERE store_id = ? AND order_date = ?
     GROUP BY product_code`,
    [storeId, targetDate]
  );
  const orderMap = new Map<string, any>();
  for (const o of orders) {
    orderMap.set(o.product_code, o);
  }

  // 4. ロス記録
  const wasteRecords = await db.all(
    `SELECT product_code, product_name, order_quantity, waste_count, sold_out_time, comment, delivery_diff, sample_count
     FROM waste_records
     WHERE store_id = ? AND target_date = ?`,
    [storeId, targetDate]
  );
  const wasteMap = new Map<string, any>();
  for (const w of wasteRecords) {
    wasteMap.set(w.product_code, w);
  }

  // 5. 日別実売上（パン販売・税抜）の取得（カフェ売上はロス率計算から完全に分離するため取得しない）
  const bakerySalesRow = await db.get(
    `SELECT net_sales, tax_amount, gross_sales, input_method
     FROM daily_sales_records
     WHERE store_id = ? AND target_date = ? AND sales_type = 'bakery'`,
    [storeId, targetDate]
  );

  // 6. 商品コードのユニオン
  const allCodes = new Set<string>([...orderMap.keys(), ...wasteMap.keys()]);
  const isWasteRecorded = wasteRecords.length > 0;

  const rows: any[] = [];
  let totalOrderAmount = 0;
  let totalDeliveryAmount = 0;
  let totalEstimatedSoldAmount = 0;
  let totalWasteAmount = 0;
  let totalSampleAmount = 0;
  let totalWasteCostRaw = 0;
  let totalSampleCostRaw = 0;
  let unregisteredCostCount = 0;

  for (const code of Array.from(allCodes).sort()) {
    const master = masterMap.get(code);
    const order = orderMap.get(code);
    const waste = wasteMap.get(code);

    const productName = master?.product_name || order?.product_name || waste?.product_name || '（名称不明）';
    const category = (master?.category || '').trim();
    const subCategory = (master?.sub_category || '').trim();
    const price = Number(master?.retail_price ?? 0);
    const costPrice = normalizeCostPrice(master?.cost_price);
    if (costPrice <= 0) {
      unregisteredCostCount++;
    }

    const orderQty = normalizeQuarterQty(order?.order_quantity ?? waste?.order_quantity ?? 0);
    const orderAmount = roundYen(orderQty * price);

    const deliveryDiff = normalizeQuarterQty(waste?.delivery_diff ?? 0, { allowNegative: true });
    const actualDeliveryQty = normalizeQuarterQty(orderQty + deliveryDiff, { allowNegative: true });
    const actualDeliveryAmount = roundYen(actualDeliveryQty * price);

    const wasteCount = normalizeQuarterQty(waste?.waste_count ?? 0);
    const wasteAmount = roundYen(wasteCount * price);
    const wasteCostRaw = wasteCount * costPrice;
    const wasteCost = roundYen(wasteCostRaw);

    const sampleCount = normalizeQuarterQty(waste?.sample_count ?? 0);
    const sampleAmount = roundYen(sampleCount * price);
    const sampleCostRaw = sampleCount * costPrice;
    const sampleCost = roundYen(sampleCostRaw);

    // ロス入力前（未登録日）は、販売数および販売金額を 0 にする
    const soldQty = isWasteRecorded
      ? normalizeQuarterQty(actualDeliveryQty - wasteCount - sampleCount, { allowNegative: true })
      : 0;
    const soldAmount = isWasteRecorded ? roundYen(soldQty * price) : 0;

    const soldOutTime = waste?.sold_out_time ? String(waste.sold_out_time).trim() : '';
    const comment = waste?.comment ? String(waste.comment).trim() : '';

    let soldOutStatus: 'early' | 'normal' | 'late' | 'not_sold_out' | 'no_time' = 'no_time';
    let soldOutPercent = 0;
    if (isWasteRecorded) {
      if (soldOutTime) {
        const soldMins = timeToMinutes(soldOutTime);
        if (soldMins !== null) {
          const diffFromOpen = soldMins - openMins;
          soldOutPercent = Math.min(100, Math.max(0, Math.round((diffFromOpen / totalOpenMinutes) * 100)));
          if (soldOutPercent <= 50) {
            soldOutStatus = 'early';
          } else if (soldOutPercent <= 85) {
            soldOutStatus = 'normal';
          } else {
            soldOutStatus = 'late';
          }
        }
      } else if (wasteCount > 0) {
        soldOutStatus = 'not_sold_out';
      }
    }

    rows.push({
      productCode: code,
      productName,
      category,
      subCategory,
      price,
      costPrice,
      orderQty,
      orderAmount,
      deliveryDiff,
      actualDeliveryQty,
      actualDeliveryAmount,
      soldQty,
      soldAmount,
      wasteCount,
      wasteAmount,
      wasteCost,
      sampleCount,
      sampleAmount,
      sampleCost,
      soldOutTime,
      soldOutPercent,
      soldOutStatus,
      comment,
    });

    totalOrderAmount += orderAmount;
    totalDeliveryAmount += actualDeliveryAmount;
    totalEstimatedSoldAmount += soldAmount;
    totalWasteAmount += wasteAmount;
    totalSampleAmount += sampleAmount;
    totalWasteCostRaw += wasteCostRaw;
    totalSampleCostRaw += sampleCostRaw;
  }

  // 実売上が登録されていれば実売上（パン税抜）を最優先、未入力日は従来の計算売上へフォールバック（案B）
  const hasActualSales = bakerySalesRow !== null && bakerySalesRow !== undefined;
  const totalSoldAmount = hasActualSales ? Number(bakerySalesRow.net_sales) : totalEstimatedSoldAmount;
  const salesSource: 'actual' | 'estimated' | 'unrecorded' = hasActualSales
    ? 'actual'
    : isWasteRecorded
    ? 'estimated'
    : 'unrecorded';
  const actualSalesInfo = hasActualSales
    ? {
        netSales: Number(bakerySalesRow.net_sales),
        taxAmount:
          bakerySalesRow.tax_amount !== null && bakerySalesRow.tax_amount !== undefined
            ? Number(bakerySalesRow.tax_amount)
            : null,
        grossSales:
          bakerySalesRow.gross_sales !== null && bakerySalesRow.gross_sales !== undefined
            ? Number(bakerySalesRow.gross_sales)
            : null,
        inputMethod: bakerySalesRow.input_method || 'manual',
      }
    : null;

  // 原価合計は小数で厳密合算した後に円単位（整数）へ四捨五入
  const totalWasteCost = roundYen(totalWasteCostRaw);
  const totalSampleCost = roundYen(totalSampleCostRaw);
  const wasteRate = totalSoldAmount > 0 ? totalWasteAmount / totalSoldAmount : 0;
  const wasteCostRate = totalSoldAmount > 0 ? totalWasteCost / totalSoldAmount : 0;
  const sampleRate = totalSoldAmount > 0 ? totalSampleAmount / totalSoldAmount : 0;
  const sampleCostRate = totalSoldAmount > 0 ? totalSampleCost / totalSoldAmount : 0;

  const savedAiAnalysis = await db.get(
    'SELECT ai_comment, updated_at FROM daily_loss_ai_analyses WHERE store_id = ? AND target_date = ?',
    [storeId, targetDate]
  );

  return {
    mode: 'day',
    store: {
      id: store.id,
      name: store.store_name,
      code: store.store_code,
      isAllStores: false,
    },
    targetDate,
    dayLabel,
    dayJaLabel,
    isWasteRecorded,
    todayHours,
    locationCharacteristics: profile?.location_characteristics || '',
    summary: {
      soldAmount: totalSoldAmount,
      estimatedSoldAmount: totalEstimatedSoldAmount,
      salesSource,
      actualSalesInfo,
      orderAmount: totalOrderAmount,
      deliveryAmount: totalDeliveryAmount,
      wasteAmount: totalWasteAmount,
      wasteRate,
      wasteCost: totalWasteCost,
      wasteCostRate,
      sampleAmount: totalSampleAmount,
      sampleRate,
      sampleCost: totalSampleCost,
      sampleCostRate,
      unregisteredCostCount,
    },
    rows,
    aiComment: savedAiAnalysis?.ai_comment || null,
    aiUpdatedAt: savedAiAnalysis?.updated_at || null,
  };
}

// ==========================================
// 2. 期間（週・月・年）の実績集計
// ==========================================
interface StoreInfo {
  id: number;
  name: string;
  code: string;
}

interface PeriodSegment {
  key: string;
  label: string;
  shortLabel: string;
  dates: string[];
}

async function buildPeriodAnalytics(
  db: any,
  stores: StoreInfo[],
  tenantId: number,
  mode: 'week' | 'month' | 'year',
  year: number,
  week?: number,
  month?: number
) {
  // 1. 期間とセグメントの確定
  let periodLabel = '';
  let startDate = '';
  let endDate = '';
  const segments: PeriodSegment[] = [];

  if (mode === 'week') {
    const validWeek = week && week >= 1 ? week : 1;
    const weekRange = getWeekRange(year, validWeek);
    periodLabel = `${year}年第${validWeek}週　実績データ`;
    startDate = weekRange.startDate;
    endDate = weekRange.endDate;

    const dayShortLabels = ['月', '火', '水', '木', '金', '土', '日'];
    weekRange.dates.forEach((dStr, idx) => {
      const parts = dStr.split('-');
      const md = `${parseInt(parts[1], 10)}/${parseInt(parts[2], 10)}`;
      segments.push({
        key: dStr,
        label: `${dayShortLabels[idx]} (${md})`,
        shortLabel: dayShortLabels[idx],
        dates: [dStr],
      });
    });
  } else if (mode === 'month') {
    const validMonth = month && month >= 1 && month <= 12 ? month : 1;
    const monthWeeks = getMonthWeeks(year, validMonth);
    periodLabel = `${year}年${validMonth}月　実績データ`;
    startDate = monthWeeks[0]?.startDate || `${year}-${String(validMonth).padStart(2, '0')}-01`;
    endDate = monthWeeks[monthWeeks.length - 1]?.endDate || `${year}-${String(validMonth).padStart(2, '0')}-28`;

    monthWeeks.forEach(mw => {
      segments.push({
        key: `W${mw.weekNumber}`,
        label: mw.label,
        shortLabel: mw.shortLabel,
        dates: mw.dates,
      });
    });
  } else {
    // year
    const yearMonths = getYearMonths(year);
    periodLabel = `${year}年　年間実績データ`;
    startDate = `${year}-01-01`;
    endDate = `${year}-12-31`;

    yearMonths.forEach(ym => {
      segments.push({
        key: `M${ym.month}`,
        label: ym.label,
        shortLabel: ym.label,
        dates: ym.dates,
      });
    });
  }

  // 2. 店舗IDリストと店舗マップ
  const storeIds = stores.map(s => s.id);
  const storeMap = new Map<number, StoreInfo>();
  stores.forEach(s => storeMap.set(s.id, s));
  const placeholders = storeIds.map(() => '?').join(',');

  // 3. 販売商品マスタの取得（原価・2階層カテゴリー含む）
  const masterRows = await db.all(
    `SELECT product_code, product_name, retail_price, cost_price, category, sub_category, characteristics
     FROM store_products
     WHERE tenant_id = ?`,
    [tenantId]
  );
  const masterMap = new Map<string, any>();
  const categorySet = new Set<string>();
  for (const m of masterRows) {
    const rawCat = (m.category || '').trim();
    const cat = rawCat || '未分類';
    masterMap.set(m.product_code, {
      code: m.product_code,
      name: m.product_name,
      price: Number(m.retail_price ?? 0),
      costPrice: normalizeCostPrice(m.cost_price),
      category: cat,
      rawCategory: rawCat,
      subCategory: (m.sub_category || '').trim(),
    });
    categorySet.add(cat);
  }

  // 4. 発注データとロス・実績データの取得
  const orderRows = storeIds.length > 0 ? await db.all(
    `SELECT store_id, order_date, product_code, MAX(product_name) as product_name, SUM(quantity) as quantity
     FROM store_sales_orders
     WHERE store_id IN (${placeholders}) AND order_date >= ? AND order_date <= ?
     GROUP BY store_id, order_date, product_code`,
    [...storeIds, startDate, endDate]
  ) : [];

  const wasteRows = storeIds.length > 0 ? await db.all(
    `SELECT store_id, target_date, product_code, product_name, order_quantity, waste_count, sold_out_time, comment, delivery_diff, sample_count
     FROM waste_records
     WHERE store_id IN (${placeholders}) AND target_date >= ? AND target_date <= ?`,
    [...storeIds, startDate, endDate]
  ) : [];

  // 4-2. 日別実売上（パン販売・税抜のみ。カフェ売上はロス率計算から分離）
  const actualBakeryRows = storeIds.length > 0 ? await db.all(
    `SELECT store_id, target_date, net_sales
     FROM daily_sales_records
     WHERE store_id IN (${placeholders}) AND target_date >= ? AND target_date <= ? AND sales_type = 'bakery'`,
    [...storeIds, startDate, endDate]
  ) : [];
  const actualBakeryMap = new Map<string, number>();
  for (const r of actualBakeryRows) {
    actualBakeryMap.set(`${r.store_id}__${r.target_date}`, Number(r.net_sales));
  }

  // 5. 日付 × 店舗 × 商品コードごとの実績マップを構築
  interface MergedItem {
    storeId: number;
    date: string;
    productCode: string;
    productName: string;
    category: string;
    price: number;
    costPrice: number;
    orderQty: number;
    deliveryDiff: number;
    wasteCount: number;
    sampleCount: number;
    soldQty: number;
    soldAmount: number;
    orderAmount: number;
    deliveryAmount: number;
    wasteAmount: number;
    wasteCostRaw: number;
    sampleAmount: number;
    sampleCostRaw: number;
    soldOutTime?: string;
  }

  const mergedMap = new Map<string, MergedItem>();

  // ロス入力済みの日時・店舗を記録したセット（waste_records に登録がある日のみ「ロス入力済み」とする）
  const recordedStoreDays = new Set<string>();
  for (const w of wasteRows) {
    recordedStoreDays.add(`${w.store_id}__${w.target_date}`);
  }

  for (const o of orderRows) {
    const key = `${o.store_id}__${o.order_date}__${o.product_code}`;
    const master = masterMap.get(o.product_code);
    const cat = master?.category || '未分類';
    categorySet.add(cat);
    const price = master?.price ?? 0;
    const costPrice = master?.costPrice ?? 0;
    const orderQty = normalizeQuarterQty(o.quantity ?? 0);

    // ロス未入力の日（当日営業中や未来日）は販売数・販売金額を 0 にする
    const isRecorded = recordedStoreDays.has(`${o.store_id}__${o.order_date}`);
    const initialSoldQty = isRecorded ? orderQty : 0;
    const orderAmountYen = roundYen(orderQty * price);
    const initialSoldAmount = isRecorded ? orderAmountYen : 0;

    mergedMap.set(key, {
      storeId: o.store_id,
      date: o.order_date,
      productCode: o.product_code,
      productName: master?.name || o.product_name || '（名称不明）',
      category: cat,
      price,
      costPrice,
      orderQty,
      deliveryDiff: 0,
      wasteCount: 0,
      sampleCount: 0,
      soldQty: initialSoldQty,
      soldAmount: initialSoldAmount,
      orderAmount: orderAmountYen,
      deliveryAmount: orderAmountYen,
      wasteAmount: 0,
      wasteCostRaw: 0,
      sampleAmount: 0,
      sampleCostRaw: 0,
    });
  }

  for (const w of wasteRows) {
    const key = `${w.store_id}__${w.target_date}__${w.product_code}`;
    const master = masterMap.get(w.product_code);
    const cat = master?.category || '未分類';
    categorySet.add(cat);
    const price = master?.price ?? 0;
    const costPrice = master?.costPrice ?? 0;

    const existing = mergedMap.get(key);
    // 日次画面と集計基準を完全統一：正統な販売オーダー表の数値を最優先し、存在しない場合のみロス記録側の発注数を採用
    const orderQty = normalizeQuarterQty(existing?.orderQty ?? w.order_quantity ?? 0);
    const deliveryDiff = normalizeQuarterQty(w.delivery_diff ?? 0, { allowNegative: true });
    const wasteCount = normalizeQuarterQty(w.waste_count ?? 0);
    const sampleCount = normalizeQuarterQty(w.sample_count ?? 0);
    const actualDeliveryQty = normalizeQuarterQty(orderQty + deliveryDiff, { allowNegative: true });
    const soldQty = normalizeQuarterQty(actualDeliveryQty - wasteCount - sampleCount, { allowNegative: true });

    const item: MergedItem = {
      storeId: w.store_id,
      date: w.target_date,
      productCode: w.product_code,
      productName: master?.name || existing?.productName || w.product_name || '（名称不明）',
      category: cat,
      price,
      costPrice,
      orderQty,
      deliveryDiff,
      wasteCount,
      sampleCount,
      soldQty,
      soldAmount: roundYen(soldQty * price),
      orderAmount: roundYen(orderQty * price),
      deliveryAmount: roundYen(actualDeliveryQty * price),
      wasteAmount: roundYen(wasteCount * price),
      wasteCostRaw: wasteCount * costPrice,
      sampleAmount: roundYen(sampleCount * price),
      sampleCostRaw: sampleCount * costPrice,
      soldOutTime: w.sold_out_time ? String(w.sold_out_time).trim() : undefined,
    };
    mergedMap.set(key, item);
  }

  const allMergedItems = Array.from(mergedMap.values());

  // 日付 → 所属セグメントインデックスのマップ
  const dateToSegmentIdx = new Map<string, number>();
  segments.forEach((seg, sIdx) => {
    seg.dates.forEach(d => dateToSegmentIdx.set(d, sIdx));
  });

  // 6. 各セグメントの集計
  interface SegmentMetricInternal {
    soldAmount: number;
    estimatedSoldAmount: number;
    actualSalesDays: number;
    estimatedSalesDays: number;
    orderAmount: number;
    deliveryAmount: number;
    wasteAmount: number;
    wasteRate: number;
    wasteCostRaw: number;
    wasteCost: number;
    wasteCostRate: number;
    sampleAmount: number;
    sampleRate: number;
    sampleCostRaw: number;
    sampleCost: number;
    sampleCostRate: number;
  }

  const segmentMetrics: SegmentMetricInternal[] = segments.map(() => ({
    soldAmount: 0,
    estimatedSoldAmount: 0,
    actualSalesDays: 0,
    estimatedSalesDays: 0,
    orderAmount: 0,
    deliveryAmount: 0,
    wasteAmount: 0,
    wasteRate: 0,
    wasteCostRaw: 0,
    wasteCost: 0,
    wasteCostRate: 0,
    sampleAmount: 0,
    sampleRate: 0,
    sampleCostRaw: 0,
    sampleCost: 0,
    sampleCostRate: 0,
  }));

  // カテゴリー別のセグメント集計用
  const categoryList = Array.from(categorySet).sort();
  interface CategoryData {
    category: string;
    totalSoldAmount: number;
    totalWasteAmount: number;
    wasteRate: number;
    segmentValues: { soldAmount: number; wasteAmount: number; wasteRate: number }[];
  }
  const categoryBreakdownMap = new Map<string, CategoryData>();
  for (const cat of categoryList) {
    categoryBreakdownMap.set(cat, {
      category: cat,
      totalSoldAmount: 0,
      totalWasteAmount: 0,
      wasteRate: 0,
      segmentValues: segments.map(() => ({ soldAmount: 0, wasteAmount: 0, wasteRate: 0 })),
    });
  }

  // 商品別集計（ランキング用）
  interface ProductAgg {
    productCode: string;
    productName: string;
    category: string;
    costPrice: number;
    soldQty: number;
    soldAmount: number;
    wasteCount: number;
    wasteAmount: number;
    wasteCostRaw: number;
  }
  const productAggMap = new Map<string, ProductAgg>();

  // 店舗×日付ごとの計算売上を保持（実売上未入力日のフォールバック用）
  const estimatedStoreDayMap = new Map<string, { date: string; amount: number }>();

  // アイテムを集計に反映
  for (const item of allMergedItems) {
    const sdKey = `${item.storeId}__${item.date}`;
    const prevEst = estimatedStoreDayMap.get(sdKey);
    if (prevEst) {
      prevEst.amount += item.soldAmount;
    } else {
      estimatedStoreDayMap.set(sdKey, { date: item.date, amount: item.soldAmount });
    }

    const sIdx = dateToSegmentIdx.get(item.date);
    if (sIdx !== undefined && sIdx >= 0 && sIdx < segmentMetrics.length) {
      const sm = segmentMetrics[sIdx];
      sm.estimatedSoldAmount += item.soldAmount;
      sm.orderAmount += item.orderAmount;
      sm.deliveryAmount += item.deliveryAmount;
      sm.wasteAmount += item.wasteAmount;
      sm.wasteCostRaw += item.wasteCostRaw;
      sm.sampleAmount += item.sampleAmount;
      sm.sampleCostRaw += item.sampleCostRaw;

      // カテゴリー
      const catData = categoryBreakdownMap.get(item.category);
      if (catData) {
        catData.totalSoldAmount += item.soldAmount;
        catData.totalWasteAmount += item.wasteAmount;
        const cSeg = catData.segmentValues[sIdx];
        cSeg.soldAmount += item.soldAmount;
        cSeg.wasteAmount += item.wasteAmount;
      }
    }

    // 商品別ランキング用集計
    let pAgg = productAggMap.get(item.productCode);
    if (!pAgg) {
      pAgg = {
        productCode: item.productCode,
        productName: item.productName,
        category: item.category,
        costPrice: item.costPrice,
        soldQty: 0,
        soldAmount: 0,
        wasteCount: 0,
        wasteAmount: 0,
        wasteCostRaw: 0,
      };
      productAggMap.set(item.productCode, pAgg);
    }
    pAgg.soldQty = addQuarterQty(pAgg.soldQty, item.soldQty, { allowNegative: true });
    pAgg.soldAmount += item.soldAmount;
    pAgg.wasteCount = addQuarterQty(pAgg.wasteCount, item.wasteCount, { allowNegative: false });
    pAgg.wasteAmount += item.wasteAmount;
    pAgg.wasteCostRaw += item.wasteCostRaw;
  }

  // 店舗×日付単位で実売上優先・未入力日は計算売上（案B）でセグメント売上を確定
  const allStoreDayKeys = new Set<string>([
    ...recordedStoreDays,
    ...actualBakeryMap.keys(),
    ...estimatedStoreDayMap.keys(),
  ]);
  for (const sdKey of allStoreDayKeys) {
    const dateStr = sdKey.split('__')[1];
    const sIdx = dateToSegmentIdx.get(dateStr);
    if (sIdx === undefined || sIdx < 0 || sIdx >= segmentMetrics.length) continue;

    const sm = segmentMetrics[sIdx];
    const actualSales = actualBakeryMap.get(sdKey);
    if (actualSales !== undefined) {
      sm.soldAmount += actualSales;
      sm.actualSalesDays += 1;
    } else if (recordedStoreDays.has(sdKey)) {
      const est = estimatedStoreDayMap.get(sdKey)?.amount || 0;
      sm.soldAmount += est;
      sm.estimatedSalesDays += 1;
    }
  }

  // セグメントごとの原価丸め＆比率計算
  segmentMetrics.forEach(sm => {
    sm.wasteCost = roundYen(sm.wasteCostRaw);
    sm.sampleCost = roundYen(sm.sampleCostRaw);
    sm.wasteRate = sm.soldAmount > 0 ? sm.wasteAmount / sm.soldAmount : 0;
    sm.wasteCostRate = sm.soldAmount > 0 ? sm.wasteCost / sm.soldAmount : 0;
    sm.sampleRate = sm.soldAmount > 0 ? sm.sampleAmount / sm.soldAmount : 0;
    sm.sampleCostRate = sm.soldAmount > 0 ? sm.sampleCost / sm.soldAmount : 0;
  });

  // カテゴリーごとの比率計算
  for (const catData of categoryBreakdownMap.values()) {
    catData.wasteRate = catData.totalSoldAmount > 0 ? catData.totalWasteAmount / catData.totalSoldAmount : 0;
    catData.segmentValues.forEach(cs => {
      cs.wasteRate = cs.soldAmount > 0 ? cs.wasteAmount / cs.soldAmount : 0;
    });
  }

  // 期間総合計（サマリー）
  let totalSoldAmount = 0;
  let totalEstimatedSoldAmount = 0;
  let totalActualSalesDays = 0;
  let totalEstimatedSalesDays = 0;
  let totalOrderAmount = 0;
  let totalDeliveryAmount = 0;
  let totalWasteAmount = 0;
  let totalWasteCostRaw = 0;
  let totalSampleAmount = 0;
  let totalSampleCostRaw = 0;
  segmentMetrics.forEach(sm => {
    totalSoldAmount += sm.soldAmount;
    totalEstimatedSoldAmount += sm.estimatedSoldAmount;
    totalActualSalesDays += sm.actualSalesDays;
    totalEstimatedSalesDays += sm.estimatedSalesDays;
    totalOrderAmount += sm.orderAmount;
    totalDeliveryAmount += sm.deliveryAmount;
    totalWasteAmount += sm.wasteAmount;
    totalWasteCostRaw += sm.wasteCostRaw;
    totalSampleAmount += sm.sampleAmount;
    totalSampleCostRaw += sm.sampleCostRaw;
  });

  const totalWasteCost = roundYen(totalWasteCostRaw);
  const totalSampleCost = roundYen(totalSampleCostRaw);

  // 期間内に登場した全ユニーク商品のうち、原価未登録（0円）の品目数
  const productAggList = Array.from(productAggMap.values());
  const unregisteredCostCount = productAggList.filter(p => p.costPrice <= 0).length;

  const salesSource: 'actual' | 'mixed' | 'estimated' | 'unrecorded' =
    totalActualSalesDays > 0 && totalEstimatedSalesDays === 0
      ? 'actual'
      : totalActualSalesDays > 0 && totalEstimatedSalesDays > 0
      ? 'mixed'
      : totalEstimatedSalesDays > 0
      ? 'estimated'
      : 'unrecorded';

  const summary = {
    soldAmount: totalSoldAmount,
    estimatedSoldAmount: totalEstimatedSoldAmount,
    actualSalesDays: totalActualSalesDays,
    estimatedSalesDays: totalEstimatedSalesDays,
    salesSource,
    orderAmount: totalOrderAmount,
    deliveryAmount: totalDeliveryAmount,
    wasteAmount: totalWasteAmount,
    wasteRate: totalSoldAmount > 0 ? totalWasteAmount / totalSoldAmount : 0,
    wasteCost: totalWasteCost,
    wasteCostRate: totalSoldAmount > 0 ? totalWasteCost / totalSoldAmount : 0,
    sampleAmount: totalSampleAmount,
    sampleRate: totalSoldAmount > 0 ? totalSampleAmount / totalSoldAmount : 0,
    sampleCost: totalSampleCost,
    sampleCostRate: totalSoldAmount > 0 ? totalSampleCost / totalSoldAmount : 0,
    unregisteredCostCount,
  };

  // 7. ランキング生成

  // 売上TOP5
  const topSales = [...productAggList]
    .filter(p => p.soldAmount > 0)
    .sort((a, b) => b.soldAmount - a.soldAmount)
    .slice(0, 5)
    .map((p, idx) => ({
      rank: idx + 1,
      productCode: p.productCode,
      productName: p.productName,
      category: p.category,
      soldQty: p.soldQty,
      soldAmount: p.soldAmount,
    }));

  // ロス額ワーストTOP5（売価ベース順・ロス原価を併記）
  const topWaste = [...productAggList]
    .filter(p => p.wasteAmount > 0)
    .sort((a, b) => b.wasteAmount - a.wasteAmount)
    .slice(0, 5)
    .map((p, idx) => ({
      rank: idx + 1,
      productCode: p.productCode,
      productName: p.productName,
      category: p.category,
      costPrice: p.costPrice,
      wasteCount: p.wasteCount,
      wasteAmount: p.wasteAmount,
      wasteCost: roundYen(p.wasteCostRaw),
      wasteRate: p.soldAmount > 0 ? p.wasteAmount / p.soldAmount : 1,
    }));

  // ロス原価ワーストTOP5（原価ベース順・売価ロスを併記）
  const topWasteByCost = [...productAggList]
    .filter(p => roundYen(p.wasteCostRaw) > 0)
    .sort((a, b) => b.wasteCostRaw - a.wasteCostRaw || b.wasteAmount - a.wasteAmount)
    .slice(0, 5)
    .map((p, idx) => ({
      rank: idx + 1,
      productCode: p.productCode,
      productName: p.productName,
      category: p.category,
      costPrice: p.costPrice,
      wasteCount: p.wasteCount,
      wasteAmount: p.wasteAmount,
      wasteCost: roundYen(p.wasteCostRaw),
      wasteRate: p.soldAmount > 0 ? p.wasteAmount / p.soldAmount : 1,
    }));

  // 早期完売TOP5（完売時間が早かった順）
  // wasteRows のうち sold_out_time があるものを抽出
  const earlySoldRecords: {
    productCode: string;
    productName: string;
    targetDate: string;
    dayJaLabel: string;
    soldOutTime: string;
    timeMinutes: number;
    storeName: string;
  }[] = [];

  for (const w of wasteRows) {
    const sTime = w.sold_out_time ? String(w.sold_out_time).trim() : '';
    if (!sTime) continue;
    const mins = timeToMinutes(sTime);
    if (mins === null) continue;

    const master = masterMap.get(w.product_code);
    const storeObj = storeMap.get(w.store_id);
    const { dayJaLabel } = getDayInfo(w.target_date);

    earlySoldRecords.push({
      productCode: w.product_code,
      productName: master?.name || w.product_name || '（名称不明）',
      targetDate: w.target_date,
      dayJaLabel,
      soldOutTime: sTime,
      timeMinutes: mins,
      storeName: storeObj?.name || '',
    });
  }

  // 時間が早い順にソート（昇順）
  earlySoldRecords.sort((a, b) => a.timeMinutes - b.timeMinutes);

  // 同一商品は最も早い日を代表として採用し、重複を排除して上位5商品
  const seenProducts = new Set<string>();
  const topEarlySoldOut: any[] = [];
  for (const rec of earlySoldRecords) {
    if (!seenProducts.has(rec.productCode)) {
      seenProducts.add(rec.productCode);
      topEarlySoldOut.push({
        rank: topEarlySoldOut.length + 1,
        productCode: rec.productCode,
        productName: rec.productName,
        targetDate: rec.targetDate,
        dayJaLabel: rec.dayJaLabel,
        soldOutTime: rec.soldOutTime,
        storeName: rec.storeName,
      });
      if (topEarlySoldOut.length >= 5) break;
    }
  }

  // カテゴリー別実績を販売額順に並べる
  const categoryBreakdown = Array.from(categoryBreakdownMap.values()).sort(
    (a, b) => b.totalSoldAmount - a.totalSoldAmount
  );

  // 8. 週次モード専用：縦軸「商品名（デフォルトは大分類・中分類順）」× 横軸「月曜〜日曜（オーダー数・ロス数）」マトリクス
  let weeklyProductMatrix: any[] = [];
  let weeklyProductTotals: {
    days: { orderQty: number; wasteCount: number }[];
    totalOrderQty: number;
    totalWasteCount: number;
  } | null = null;

  if (mode === 'week') {
    let categoryGroups = buildCategoryGroupsFromRows([]);
    if (tenantId) {
      try {
        const catRows = await db.all(
          `SELECT major_category, sub_category, major_sort_order, sub_sort_order
           FROM store_product_categories
           WHERE tenant_id = ?
           ORDER BY major_sort_order ASC, sub_sort_order ASC, id ASC`,
          [tenantId]
        );
        categoryGroups = buildCategoryGroupsFromRows(catRows);
      } catch {
        categoryGroups = buildCategoryGroupsFromRows([]);
      }
    }

    const matrixMap = new Map<
      string,
      {
        productCode: string;
        productName: string;
        category: string;
        subCategory: string;
        days: { orderQty: number; wasteCount: number }[];
        totalOrderQty: number;
        totalWasteCount: number;
      }
    >();

    const totalDays = segments.map(() => ({ orderQty: 0, wasteCount: 0 }));
    let grandTotalOrderQty = 0;
    let grandTotalWasteCount = 0;

    for (const item of allMergedItems) {
      const sIdx = dateToSegmentIdx.get(item.date);
      if (sIdx === undefined || sIdx < 0 || sIdx >= segments.length) continue;

      let row = matrixMap.get(item.productCode);
      if (!row) {
        const master = masterMap.get(item.productCode);
        row = {
          productCode: item.productCode,
          productName: item.productName,
          category: master?.rawCategory || '',
          subCategory: master?.subCategory || '',
          days: segments.map(() => ({ orderQty: 0, wasteCount: 0 })),
          totalOrderQty: 0,
          totalWasteCount: 0,
        };
        matrixMap.set(item.productCode, row);
      }

      row.days[sIdx].orderQty = addQuarterQty(row.days[sIdx].orderQty, item.orderQty, { allowNegative: false });
      row.days[sIdx].wasteCount = addQuarterQty(row.days[sIdx].wasteCount, item.wasteCount, { allowNegative: false });
      row.totalOrderQty = addQuarterQty(row.totalOrderQty, item.orderQty, { allowNegative: false });
      row.totalWasteCount = addQuarterQty(row.totalWasteCount, item.wasteCount, { allowNegative: false });

      totalDays[sIdx].orderQty = addQuarterQty(totalDays[sIdx].orderQty, item.orderQty, { allowNegative: false });
      totalDays[sIdx].wasteCount = addQuarterQty(totalDays[sIdx].wasteCount, item.wasteCount, { allowNegative: false });
      grandTotalOrderQty = addQuarterQty(grandTotalOrderQty, item.orderQty, { allowNegative: false });
      grandTotalWasteCount = addQuarterQty(grandTotalWasteCount, item.wasteCount, { allowNegative: false });
    }

    const comparator = createCategoryComparator(categoryGroups);
    weeklyProductMatrix = Array.from(matrixMap.values()).sort(comparator);
    weeklyProductTotals = {
      days: totalDays,
      totalOrderQty: grandTotalOrderQty,
      totalWasteCount: grandTotalWasteCount,
    };
  }

  const isAllStores = stores.length > 1;
  const storeDisplay = isAllStores
    ? { id: 'all', name: '全店舗合算', code: 'ALL', isAllStores: true, storeCount: stores.length }
    : { id: stores[0]?.id || 0, name: stores[0]?.name || '店舗', code: stores[0]?.code || '', isAllStores: false };

  return {
    mode,
    periodLabel,
    period: {
      mode,
      year,
      week: week || null,
      month: month || null,
      startDate,
      endDate,
      totalWeeks: mode === 'week' ? getTotalWeeksInYear(year) : null,
    },
    store: storeDisplay,
    summary,
    segments: segments.map((seg, idx) => {
      const hasRecordedData = seg.dates.some(d => {
        return stores.some(
          s => recordedStoreDays.has(`${s.id}__${d}`) || actualBakeryMap.has(`${s.id}__${d}`)
        );
      });
      const sm = segmentMetrics[idx];
      return {
        key: seg.key,
        label: seg.label,
        shortLabel: seg.shortLabel,
        hasRecordedData,
        metrics: {
          soldAmount: sm.soldAmount,
          estimatedSoldAmount: sm.estimatedSoldAmount,
          actualSalesDays: sm.actualSalesDays,
          estimatedSalesDays: sm.estimatedSalesDays,
          orderAmount: sm.orderAmount,
          deliveryAmount: sm.deliveryAmount,
          wasteAmount: sm.wasteAmount,
          wasteRate: sm.wasteRate,
          wasteCost: sm.wasteCost,
          wasteCostRate: sm.wasteCostRate,
          sampleAmount: sm.sampleAmount,
          sampleRate: sm.sampleRate,
          sampleCost: sm.sampleCost,
          sampleCostRate: sm.sampleCostRate,
        },
      };
    }),
    rankings: {
      topSales,
      topWaste,
      topWasteByCost,
      topEarlySoldOut,
    },
    categoryBreakdown,
    weeklyProductMatrix,
    weeklyProductTotals,
  };
}

// ==========================================
// 3. GET ハンドラ（日次・週次・月次・年次 対応）
// ==========================================
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const mode = (searchParams.get('mode') || 'day') as 'day' | 'week' | 'month' | 'year';

    const { user, error } = await getSessionUser();
    if (error || !user) {
      return NextResponse.json({ error: '認証エラー' }, { status: 401 });
    }

    const db = await getDb(user);

    // ユーザーの切り替え権限
    const isSwitchable = STORE_SWITCHABLE_ROLES.includes(user.role);

    // 1. 所属企業（tenant_id）の特定
    let tenantId = user.tenant_id ? Number(user.tenant_id) : null;

    // 店舗選択パラメータ
    const reqStoreId = searchParams.get('storeId');

    // 店舗ロス管理者（切り替え不可）の場合: 自店舗のみ
    if (!isSwitchable) {
      const resolved = await resolveLossStoreId(db, user);
      if (resolved.error || !resolved.storeId) {
        return NextResponse.json(
          { error: resolved.error || '店舗が特定できません' },
          { status: resolved.status || 400 }
        );
      }
      const storeId = resolved.storeId;
      if (!tenantId) {
        const storeRow = await db.get('SELECT tenant_id FROM stores WHERE id = ?', [storeId]);
        tenantId = storeRow?.tenant_id || null;
      }

      if (mode === 'day') {
        const targetDate = searchParams.get('date') || new Date().toISOString().slice(0, 10);
        const data = await buildDailyAnalytics(db, storeId, targetDate, tenantId);
        return NextResponse.json(data);
      }

      // 週次・月次・年次（単一店舗）
      const storeRow = await db.get('SELECT id, store_name, store_code FROM stores WHERE id = ?', [storeId]);
      const stores: StoreInfo[] = [
        { id: storeRow.id, name: storeRow.store_name, code: storeRow.store_code },
      ];

      const year = parseInt(searchParams.get('year') || '', 10) || new Date().getFullYear();
      const week = parseInt(searchParams.get('week') || '', 10) || undefined;
      const month = parseInt(searchParams.get('month') || '', 10) || undefined;

      const data = await buildPeriodAnalytics(db, stores, tenantId || 0, mode, year, week, month);
      return NextResponse.json(data);
    }

    // ロスマネージャー（切り替え権限あり）の場合
    // 自社テナント内の全店舗リストを取得
    if (!tenantId) {
      // ユーザーの店舗から逆引き
      const userStore = await db.get('SELECT s.tenant_id FROM stores s JOIN user_stores us ON us.store_id = s.id WHERE us.user_id = ?', [user.id]);
      tenantId = userStore?.tenant_id || 1;
    }

    let tenantStores = await db.all(
      'SELECT id, store_name, store_code FROM stores WHERE tenant_id = ? ORDER BY id ASC',
      [tenantId]
    );

    // エリアロス統括管理者の場合: 担当店舗のみに厳格制限（全店合算も担当店舗のみの合算になる）
    if (user.role === 'area_loss_manager') {
      const ownStores = await db.all(
        'SELECT store_id FROM user_stores WHERE user_id = ? ORDER BY store_id ASC',
        [user.id]
      );
      const ownStoreIds = new Set((ownStores || []).map((s: any) => Number(s.store_id)));
      if (ownStoreIds.size === 0) {
        return NextResponse.json(
          { error: '担当店舗が設定されていません。管理者に店舗の割り当てを依頼してください。' },
          { status: 403 }
        );
      }
      tenantStores = tenantStores.filter((s: any) => ownStoreIds.has(Number(s.id)));
    }

    // 全店舗合算モード判定
    const isAllStoresReq = reqStoreId === 'all';

    let targetStores: StoreInfo[] = [];
    if (isAllStoresReq) {
      targetStores = tenantStores.map((s: any) => ({ id: s.id, name: s.store_name, code: s.store_code }));
    } else if (reqStoreId) {
      const selected = tenantStores.find((s: any) => s.id === Number(reqStoreId));
      if (selected) {
        targetStores = [{ id: selected.id, name: selected.store_name, code: selected.store_code }];
      }
    }

    // フォールバック: resolveLossStoreId
    if (targetStores.length === 0) {
      const resolved = await resolveLossStoreId(db, user);
      if (resolved.storeId) {
        const found = tenantStores.find((s: any) => s.id === resolved.storeId);
        if (found) {
          targetStores = [{ id: found.id, name: found.store_name, code: found.store_code }];
        }
      }
    }

    if (targetStores.length === 0 && tenantStores.length > 0) {
      targetStores = [{ id: tenantStores[0].id, name: tenantStores[0].store_name, code: tenantStores[0].store_code }];
    }

    if (targetStores.length === 0) {
      return NextResponse.json({ error: '店舗情報が存在しません' }, { status: 400 });
    }

    // 日次モードの場合
    if (mode === 'day') {
      const targetDate = searchParams.get('date') || new Date().toISOString().slice(0, 10);
      const data = await buildDailyAnalytics(db, targetStores[0].id, targetDate, tenantId);
      return NextResponse.json(data);
    }

    // 週・月・年モード
    const year = parseInt(searchParams.get('year') || '', 10) || new Date().getFullYear();
    const week = parseInt(searchParams.get('week') || '', 10) || undefined;
    const month = parseInt(searchParams.get('month') || '', 10) || undefined;

    const data = await buildPeriodAnalytics(db, targetStores, tenantId || 0, mode, year, week, month);
    return NextResponse.json(data);
  } catch (error: any) {
    console.error('Error fetching loss analytics:', error);
    return NextResponse.json(
      {
        error: '実績解析データの取得に失敗しました',
        details: process.env.NODE_ENV === 'production' ? undefined : error.message,
      },
      { status: 500 }
    );
  }
}

// ==========================================
// 4. POST ハンドラ（AI分析コメント生成）
// ==========================================
export async function POST(req: Request) {
  try {
    const { user, error } = await getSessionUser();
    if (error || !user) {
      return NextResponse.json({ error: '認証エラー' }, { status: 401 });
    }

    const { targetDate } = await req.json();
    if (!targetDate) {
      return NextResponse.json({ error: '日付が指定されていません。' }, { status: 400 });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return NextResponse.json({ error: 'GEMINI_API_KEY が設定されていません。' }, { status: 500 });
    }

    const db = await getDb(user);
    const resolved = await resolveLossStoreId(db, user);
    if (resolved.error || !resolved.storeId) {
      return NextResponse.json({ error: resolved.error || '店舗が特定できません' }, { status: resolved.status || 400 });
    }
    const storeId = resolved.storeId;

    const storeRow = await db.get('SELECT tenant_id FROM stores WHERE id = ?', [storeId]);
    const tenantId = storeRow?.tenant_id || user.tenant_id || null;

    // 当日の集計データを構築
    const data = await buildDailyAnalytics(db, storeId, targetDate, tenantId);

    // 早期完売商品（機会ロスの疑い）
    const earlySoldOutItems = data.rows
      .filter((r: any) => r.soldOutStatus === 'early')
      .map((r: any) => `${r.productName}（完売:${r.soldOutTime}、販売数:${formatQty(r.soldQty)}個）`);

    // ロスが多い商品（売価ロスとロス原価の両方を渡す）
    const highWasteItems = [...data.rows]
      .filter((r: any) => r.wasteCount > 0)
      .sort((a: any, b: any) => b.wasteAmount - a.wasteAmount)
      .slice(0, 5)
      .map((r: any) => {
        const costInfo = r.costPrice > 0 ? ` / ロス原価:${r.wasteCost.toLocaleString()}円` : ' / 原価未登録';
        return `${r.productName}（ロス:${formatQty(r.wasteCount)}個 / 売価:${r.wasteAmount.toLocaleString()}円${costInfo}）`;
      });

    // 店長コメントがある商品
    const commentedItems = data.rows
      .filter((r: any) => r.comment)
      .map((r: any) => `${r.productName}: 「${r.comment}」`);

    const costUnregisteredNote =
      data.summary.unregisteredCostCount > 0
        ? `\n- ※補足: 取扱商品のうち ${data.summary.unregisteredCostCount}品目は原価未登録（0円扱い）のため、原価系指標は登録済み商品の集計値です。`
        : '';

    const salesLabelNote =
      data.summary.salesSource === 'actual'
        ? 'レジ実売上・税抜'
        : data.summary.salesSource === 'estimated'
        ? '計算上の推計売上 ※レジ実売上未入力'
        : '未確定';

    // Geminiへのプロンプト作成
    const prompt = `あなたは全国のベーカリーのロス削減と売上最大化を支援するシニアベーカリー経営コンサルタントです。
以下の店舗の【基礎データ（営業時間・立地条件）】と【${data.targetDate}（${data.dayJaLabel}曜日）の販売・ロス実績】を総合的に分析し、店長に向けた具体的で励みになる実践的な改善アドバイス（200〜300文字程度）を作成してください。

【店舗情報】
- 店舗名: ${data.store.name}
- 営業時間（${data.dayJaLabel}曜）: ${data.todayHours.open} 〜 ${data.todayHours.close}
- 立地条件・客層の特徴: ${data.locationCharacteristics || '（未設定）'}

【本日の実績サマリー】
- パン販売総額（${salesLabelNote}）: ¥${data.summary.soldAmount.toLocaleString()}
- 発注総額: ¥${data.summary.orderAmount.toLocaleString()}
- 納品総額: ¥${data.summary.deliveryAmount.toLocaleString()}
- ロス総額（売価ベース）: ¥${data.summary.wasteAmount.toLocaleString()}（ロス率: ${(data.summary.wasteRate * 100).toFixed(2)}%）
- ロス原価総額（原価ベース）: ¥${data.summary.wasteCost.toLocaleString()}（対売上ロス原価率: ${(data.summary.wasteCostRate * 100).toFixed(2)}%）
- 試食総額（売価ベース）: ¥${data.summary.sampleAmount.toLocaleString()}（試食率: ${(data.summary.sampleRate * 100).toFixed(2)}%）
- 試食原価総額（原価ベース）: ¥${data.summary.sampleCost.toLocaleString()}${costUnregisteredNote}

【注目の個別商品動向】
- 早期完売商品（早い時間に売り切れて機会損失が出ている可能性）:
  ${earlySoldOutItems.length > 0 ? earlySoldOutItems.join('、') : 'なし'}
- ロス額の大きかった商品（作りすぎ・発注過多の可能性）:
  ${highWasteItems.length > 0 ? highWasteItems.join('、') : 'なし'}
- 店長の現場メモ・コメント:
  ${commentedItems.length > 0 ? commentedItems.join('\n  ') : '特になし'}

【回答の要件】
- 冒頭に本日の総括（よく売れた点や売価・原価両面からのロスの抑制度合など）。
- 立地条件や営業時間をふまえた、早期完売商品への増量提案や、原価負担も含めたロス品目の調整アドバイス。
- 試食の活用状況や店長コメントへの具体的なフォロー。
- 丁寧で温かみがあり、現場が前向きに明日活かせるアドバイスにしてください。`;

    const modelName = process.env.GEMINI_MODEL || 'gemini-flash-latest';
    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.3,
            maxOutputTokens: 1024,
            thinkingConfig: {
              thinkingLevel: 'LOW',
            },
          },
        }),
      }
    );

    const geminiData = await geminiRes.json();
    if (!geminiRes.ok) {
      throw new Error(geminiData?.error?.message || `Gemini API error (${geminiRes.status})`);
    }

    const aiComment = geminiData?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '分析結果を生成できませんでした。';

    // DBに保存（UPSERT）
    await db.transactionWithUser(user.id, storeId, user.role, async (txDb: any) => {
      const existing = await txDb.get(
        'SELECT id FROM daily_loss_ai_analyses WHERE store_id = ? AND target_date = ?',
        [storeId, targetDate]
      );
      if (existing) {
        await txDb.run(
          `UPDATE daily_loss_ai_analyses
           SET ai_comment = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [aiComment, existing.id]
        );
      } else {
        await txDb.run(
          `INSERT INTO daily_loss_ai_analyses (store_id, target_date, ai_comment)
           VALUES (?, ?, ?)`,
          [storeId, targetDate, aiComment]
        );
      }
    });

    return NextResponse.json({ success: true, aiComment });
  } catch (error: any) {
    console.error('Error generating AI analysis:', error);
    return NextResponse.json(
      {
        error: 'AI分析の生成に失敗しました',
        details: process.env.NODE_ENV === 'production' ? undefined : error.message,
      },
      { status: 500 }
    );
  }
}

'use client';

import React, { useState, useMemo } from 'react';
import { Download, Loader2, ClipboardList, ArrowUpDown } from 'lucide-react';
import { formatQty, addQuarterQty } from '@/lib/quantityUtils';
import { getCategoryStyle } from '@/lib/productCategories';

export interface WeeklyProductDayCell {
  orderQty: number;
  wasteCount: number;
}

export interface WeeklyProductMatrixRow {
  productCode: string;
  productName: string;
  category: string;
  subCategory: string;
  days: WeeklyProductDayCell[];
  totalOrderQty: number;
  totalWasteCount: number;
}

export interface WeeklyProductTotals {
  days: WeeklyProductDayCell[];
  totalOrderQty: number;
  totalWasteCount: number;
}

interface WeeklyProductOrderWasteTableProps {
  periodLabel: string;
  storeName: string;
  startDate: string;
  endDate: string;
  dayHeaders: { key: string; label: string; shortLabel: string }[];
  rows: WeeklyProductMatrixRow[];
}

type SortMode = 'category' | 'wasteDesc' | 'orderDesc' | 'nameAsc';

export default function WeeklyProductOrderWasteTable({
  periodLabel,
  storeName,
  startDate,
  endDate,
  dayHeaders,
  rows,
}: WeeklyProductOrderWasteTableProps) {
  const [sortMode, setSortMode] = useState<SortMode>('category');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [exporting, setExporting] = useState(false);

  // 登場する大分類一覧（APIから返された大分類・中分類順を保持）
  const categories = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const r of rows) {
      const cat = r.category || '未分類';
      if (!seen.has(cat)) {
        seen.add(cat);
        list.push(cat);
      }
    }
    return list;
  }, [rows]);

  // 絞り込み＋並び替え（デフォルト 'category' はAPIの「大分類 → 中分類 → 商品コード順」をそのまま維持）
  const displayRows = useMemo(() => {
    const filtered =
      categoryFilter === 'ALL'
        ? rows
        : rows.filter(r => (r.category || '未分類') === categoryFilter);

    if (sortMode === 'category') return filtered;

    const copy = [...filtered];
    if (sortMode === 'wasteDesc') {
      copy.sort((a, b) => b.totalWasteCount - a.totalWasteCount || b.totalOrderQty - a.totalOrderQty);
    } else if (sortMode === 'orderDesc') {
      copy.sort((a, b) => b.totalOrderQty - a.totalOrderQty || b.totalWasteCount - a.totalWasteCount);
    } else if (sortMode === 'nameAsc') {
      copy.sort((a, b) => a.productName.localeCompare(b.productName, 'ja'));
    }
    return copy;
  }, [rows, categoryFilter, sortMode]);

  // 表示行ベースの合計を再計算（絞り込み時にも正確な合計を出すため）
  const displayTotals: WeeklyProductTotals = useMemo(() => {
    const days = dayHeaders.map(() => ({ orderQty: 0, wasteCount: 0 }));
    let totalOrderQty = 0;
    let totalWasteCount = 0;

    for (const r of displayRows) {
      for (let i = 0; i < dayHeaders.length; i++) {
        const d = r.days[i];
        if (!d) continue;
        days[i].orderQty = addQuarterQty(days[i].orderQty, d.orderQty, { allowNegative: false });
        days[i].wasteCount = addQuarterQty(days[i].wasteCount, d.wasteCount, { allowNegative: false });
      }
      totalOrderQty = addQuarterQty(totalOrderQty, r.totalOrderQty, { allowNegative: false });
      totalWasteCount = addQuarterQty(totalWasteCount, r.totalWasteCount, { allowNegative: false });
    }
    return { days, totalOrderQty, totalWasteCount };
  }, [displayRows, dayHeaders]);

  const handleExportExcel = async () => {
    if (displayRows.length === 0) return;
    setExporting(true);
    try {
      const res = await fetch('/api/loss-analytics/weekly-products-export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          periodLabel,
          storeName,
          startDate,
          endDate,
          dayLabels: dayHeaders.map(d => d.label),
          rows: displayRows,
          totals: displayTotals,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Excel出力に失敗しました');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeStore = storeName.replace(/[\\/:*?"<>|\s]+/g, '_');
      const safePeriod = periodLabel.replace(/[\\/:*?"<>|\s]+/g, '_');
      a.download = `週次商品別オーダーロス_${safeStore}_${safePeriod}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      alert(err.message || 'Excel出力に失敗しました');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl shadow-sm border overflow-hidden">
      {/* セクションヘッダー */}
      <div className="p-4 border-b bg-slate-50/70 flex items-center justify-between flex-wrap gap-3">
        <div>
          <div className="flex items-center gap-1.5">
            <ClipboardList className="w-4 h-4 text-emerald-700" />
            <h3 className="text-sm sm:text-base font-extrabold text-gray-900">
              週次 商品別オーダー数・ロス数一覧（月〜日）
            </h3>
            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
              {displayRows.length}品目
            </span>
          </div>
          <p className="text-xs text-gray-500 mt-0.5">
            縦軸：商品名（初期表示：大分類・中分類順）／ 横軸：月曜〜日曜（各日のオーダー個数・ロス数）
          </p>
        </div>

        {/* 操作コントロール：大分類フィルタ ＋ 並び順 ＋ Excel出力 */}
        <div className="flex items-center gap-2 flex-wrap">
          {categories.length > 1 && (
            <select
              value={categoryFilter}
              onChange={e => setCategoryFilter(e.target.value)}
              className="border border-gray-300 rounded-xl px-2.5 py-1.5 text-xs font-bold text-gray-700 bg-white outline-none cursor-pointer focus:ring-2 focus:ring-emerald-500"
              aria-label="大分類で絞り込み"
            >
              <option value="ALL">大分類：すべて</option>
              {categories.map(c => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          )}

          <div className="flex items-center gap-1 bg-white border border-gray-300 rounded-xl px-2.5 py-1.5 text-xs">
            <ArrowUpDown className="w-3.5 h-3.5 text-gray-500" />
            <select
              value={sortMode}
              onChange={e => setSortMode(e.target.value as SortMode)}
              className="bg-transparent font-bold text-gray-700 outline-none cursor-pointer"
              aria-label="並び順"
            >
              <option value="category">並び順：大分類・中分類順</option>
              <option value="wasteDesc">並び順：週ロス数 多い順</option>
              <option value="orderDesc">並び順：週オーダー数 多い順</option>
              <option value="nameAsc">並び順：商品名順</option>
            </select>
          </div>

          <button
            type="button"
            onClick={handleExportExcel}
            disabled={exporting || displayRows.length === 0}
            className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-xs transition-colors"
          >
            {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
            <span>Excel出力 (.xlsx)</span>
          </button>
        </div>
      </div>

      {/* テーブル本体 */}
      {displayRows.length === 0 ? (
        <div className="p-8 text-center text-xs text-gray-400">
          この週の商品別オーダー・ロスデータが見つかりませんでした。
        </div>
      ) : (
        <div className="overflow-x-auto max-h-[650px] overflow-y-auto">
          <table className="w-full text-xs text-left border-collapse min-w-[1100px]">
            <thead className="sticky top-0 z-20 select-none">
              {/* 1段目：商品名 ＋ 曜日名（月〜日）＋ 週合計 */}
              <tr className="bg-slate-100 text-gray-800 font-bold border-b border-gray-300">
                <th
                  rowSpan={2}
                  className="py-2.5 px-3 text-left whitespace-nowrap bg-slate-200 sticky left-0 z-30 border-r border-gray-300 min-w-[13rem]"
                >
                  商品名（大分類 / 中分類）
                </th>
                {dayHeaders.map(d => (
                  <th
                    key={d.key}
                    colSpan={2}
                    className="py-2 px-2 text-center whitespace-nowrap border-r border-gray-300 bg-slate-100"
                  >
                    {d.label}
                  </th>
                ))}
                <th
                  colSpan={2}
                  className="py-2 px-2 text-center whitespace-nowrap bg-emerald-100 text-emerald-950 font-black"
                >
                  週合計
                </th>
              </tr>

              {/* 2段目：各日ごとの「オーダー」「ロス」 */}
              <tr className="bg-slate-50 text-[11px] font-bold border-b-2 border-gray-300">
                {dayHeaders.map(d => (
                  <React.Fragment key={`${d.key}-sub`}>
                    <th className="py-1.5 px-2 text-right whitespace-nowrap text-slate-700 bg-slate-50 border-r border-gray-200">
                      オーダー
                    </th>
                    <th className="py-1.5 px-2 text-right whitespace-nowrap text-rose-800 bg-rose-50/80 border-r border-gray-300">
                      ロス
                    </th>
                  </React.Fragment>
                ))}
                <th className="py-1.5 px-2 text-right whitespace-nowrap text-emerald-950 bg-emerald-50 border-r border-emerald-200">
                  オーダー
                </th>
                <th className="py-1.5 px-2 text-right whitespace-nowrap text-rose-950 bg-rose-100/70">
                  ロス
                </th>
              </tr>
            </thead>

            <tbody className="divide-y divide-gray-100">
              {displayRows.map(row => {
                const style = getCategoryStyle(row.category, row.productCode);
                const showSub = Boolean(row.subCategory && row.subCategory !== row.category);
                return (
                  <tr key={row.productCode} className="hover:bg-slate-50/90 transition-colors odd:bg-white even:bg-slate-50/25">
                    <td className="py-2 px-3 sticky left-0 z-10 bg-white/95 border-r border-gray-200">
                      <div className="font-bold text-gray-900 whitespace-nowrap">{row.productName}</div>
                      <div className="flex items-center gap-1 mt-0.5 flex-wrap">
                        <span
                          className={`text-[9px] font-bold px-1.5 py-0.2 rounded border ${style.badgeBg}`}
                        >
                          {row.category || '未分類'}
                        </span>
                        {showSub && (
                          <span className="text-[9px] font-semibold px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 border border-slate-200">
                            {row.subCategory}
                          </span>
                        )}
                      </div>
                    </td>

                    {dayHeaders.map((d, idx) => {
                      const cell = row.days[idx] || { orderQty: 0, wasteCount: 0 };
                      return (
                        <React.Fragment key={`${row.productCode}-${d.key}`}>
                          <td className="py-2 px-2 text-right tabular-nums text-slate-800 font-semibold border-r border-gray-100 whitespace-nowrap">
                            {cell.orderQty > 0 ? formatQty(cell.orderQty) : <span className="text-gray-300">-</span>}
                          </td>
                          <td
                            className={`py-2 px-2 text-right tabular-nums border-r border-gray-200 whitespace-nowrap ${
                              cell.wasteCount > 0
                                ? 'bg-rose-50/70 text-rose-800 font-black'
                                : 'text-gray-300'
                            }`}
                          >
                            {cell.wasteCount > 0 ? formatQty(cell.wasteCount) : '-'}
                          </td>
                        </React.Fragment>
                      );
                    })}

                    <td className="py-2 px-2 text-right tabular-nums font-black text-emerald-950 bg-emerald-50/40 border-r border-emerald-100 whitespace-nowrap">
                      {formatQty(row.totalOrderQty)}
                    </td>
                    <td
                      className={`py-2 px-2 text-right tabular-nums font-black bg-rose-50/60 whitespace-nowrap ${
                        row.totalWasteCount > 0 ? 'text-rose-900' : 'text-gray-400'
                      }`}
                    >
                      {formatQty(row.totalWasteCount)}
                    </td>
                  </tr>
                );
              })}
            </tbody>

            <tfoot className="sticky bottom-0 z-20">
              <tr className="bg-emerald-100/95 border-t-2 border-emerald-500 font-black text-gray-950">
                <td className="py-2.5 px-3 sticky left-0 z-30 bg-emerald-100 border-r border-emerald-300 whitespace-nowrap">
                  合計（{displayRows.length}品目）
                </td>
                {dayHeaders.map((d, idx) => {
                  const td = displayTotals.days[idx] || { orderQty: 0, wasteCount: 0 };
                  return (
                    <React.Fragment key={`tot-${d.key}`}>
                      <td className="py-2.5 px-2 text-right tabular-nums border-r border-emerald-200 whitespace-nowrap">
                        {formatQty(td.orderQty)}
                      </td>
                      <td className="py-2.5 px-2 text-right tabular-nums text-rose-900 border-r border-emerald-300 whitespace-nowrap">
                        {formatQty(td.wasteCount)}
                      </td>
                    </React.Fragment>
                  );
                })}
                <td className="py-2.5 px-2 text-right tabular-nums bg-emerald-200/70 border-r border-emerald-300 whitespace-nowrap">
                  {formatQty(displayTotals.totalOrderQty)}
                </td>
                <td className="py-2.5 px-2 text-right tabular-nums text-rose-950 bg-rose-200/60 whitespace-nowrap">
                  {formatQty(displayTotals.totalWasteCount)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}

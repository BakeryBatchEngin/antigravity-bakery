'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Download,
  Loader2,
  AlertTriangle,
  Coffee,
  CheckSquare,
  Square,
  ArrowUpDown,
  RefreshCw,
  Filter,
} from 'lucide-react';
import type {
  AllStoresAnalyticsResult,
  AllStoresPeriodMode,
  AllStoresRow,
} from '@/lib/allStoresAnalytics';

type SortKey =
  | 'storeName'
  | 'bakerySales'
  | 'cafeSales'
  | 'totalSales'
  | 'wasteAmount'
  | 'wasteRate'
  | 'wasteCost'
  | 'wasteCostRate'
  | 'sampleAmount'
  | 'sampleRate';

interface AllStoresOverviewPanelProps {
  periodMode: AllStoresPeriodMode;
  targetDate: string;
  targetYear: number;
  targetWeek: number;
  targetMonth: number;
  onTotalWeeksChange?: (totalWeeks: number | null) => void;
}

export default function AllStoresOverviewPanel({
  periodMode,
  targetDate,
  targetYear,
  targetWeek,
  targetMonth,
  onTotalWeeksChange,
}: AllStoresOverviewPanelProps) {
  const [data, setData] = useState<AllStoresAnalyticsResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 任意複数店舗選択用のドラフトID配列と適用済みID配列
  const [draftSelectedIds, setDraftSelectedIds] = useState<number[] | null>(null);
  const [appliedStoreIds, setAppliedStoreIds] = useState<number[] | null>(null);
  const [lastClickedIdx, setLastClickedIdx] = useState<number | null>(null);
  const [isSelectorOpen, setIsSelectorOpen] = useState(true);

  // テーブルソート
  const [sortKey, setSortKey] = useState<SortKey>('bakerySales');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const fetchAllStores = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('periodMode', periodMode);
      if (periodMode === 'day') {
        params.set('date', targetDate);
      } else {
        params.set('year', String(targetYear));
        if (periodMode === 'week') params.set('week', String(targetWeek));
        if (periodMode === 'month') params.set('month', String(targetMonth));
      }
      if (appliedStoreIds && appliedStoreIds.length > 0) {
        params.set('storeIds', appliedStoreIds.join(','));
      }

      const res = await fetch(`/api/loss-analytics/all-stores?${params.toString()}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || '全店一覧の取得に失敗しました');

      setData(json);
      onTotalWeeksChange?.(json.totalWeeks ?? null);

      // 初回のみ全店舗を選択状態に初期化
      setDraftSelectedIds(prev => (prev === null ? json.selectedStoreIds : prev));
    } catch (err: any) {
      setError(err.message || 'データの取得に失敗しました');
    } finally {
      setLoading(false);
    }
  }, [periodMode, targetDate, targetYear, targetWeek, targetMonth, appliedStoreIds, onTotalWeeksChange]);

  useEffect(() => {
    fetchAllStores();
  }, [fetchAllStores]);

  // 店舗リスト上のクリック操作（Ctrl/Cmd複数選択・Shift範囲選択・通常タップでトグルのすべてに対応）
  const handleStoreItemClick = (
    idx: number,
    storeId: number,
    e: React.MouseEvent<HTMLElement>
  ) => {
    if (!data) return;
    const allStores = data.availableStores;
    const current = new Set(draftSelectedIds ?? data.selectedStoreIds);

    if (e.shiftKey && lastClickedIdx !== null) {
      const start = Math.min(lastClickedIdx, idx);
      const end = Math.max(lastClickedIdx, idx);
      for (let i = start; i <= end; i++) {
        current.add(allStores[i].id);
      }
      setDraftSelectedIds(Array.from(current));
    } else {
      if (current.has(storeId)) current.delete(storeId);
      else current.add(storeId);
      setDraftSelectedIds(Array.from(current));
      setLastClickedIdx(idx);
    }
  };

  const selectAll = () => {
    if (!data) return;
    setDraftSelectedIds(data.availableStores.map(s => s.id));
  };

  const clearSelection = () => {
    setDraftSelectedIds([]);
  };

  const selectCafeOnly = () => {
    if (!data) return;
    const ids = data.availableStores.filter(s => s.hasCafe).map(s => s.id);
    setDraftSelectedIds(ids);
  };

  const applyStoreFilter = () => {
    if (!draftSelectedIds || draftSelectedIds.length === 0) {
      alert('表示する店舗を1つ以上選択してください。');
      return;
    }
    setAppliedStoreIds([...draftSelectedIds]);
  };

  const resetToAllStores = () => {
    if (!data) return;
    const allIds = data.availableStores.map(s => s.id);
    setDraftSelectedIds(allIds);
    setAppliedStoreIds(null);
  };

  // ソート切替
  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir(prev => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'storeName' ? 'asc' : 'desc');
    }
  };

  const sortedRows = useMemo(() => {
    if (!data) return [];
    const list = [...data.rows];
    list.sort((a: AllStoresRow, b: AllStoresRow) => {
      if (sortKey === 'storeName') {
        const cmp = a.storeName.localeCompare(b.storeName, 'ja');
        return sortDir === 'asc' ? cmp : -cmp;
      }
      const va = sortKey === 'cafeSales' ? a.cafeSales ?? -1 : a[sortKey];
      const vb = sortKey === 'cafeSales' ? b.cafeSales ?? -1 : b[sortKey];
      return sortDir === 'asc' ? va - vb : vb - va;
    });
    return list;
  }, [data, sortKey, sortDir]);

  // Excelダウンロード
  const handleExportExcel = async () => {
    if (!data) return;
    setExporting(true);
    try {
      const res = await fetch('/api/loss-analytics/all-stores/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          periodMode,
          date: targetDate,
          year: targetYear,
          week: targetWeek,
          month: targetMonth,
          storeIds: data.selectedStoreIds,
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
      const safePeriod = data.periodLabel.replace(/[\\/:*?"<>|\s]+/g, '_');
      a.download = `全店売上ロス一覧_${safePeriod}.xlsx`;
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

  const effectiveDraftIds = draftSelectedIds ?? data?.selectedStoreIds ?? [];
  const draftSet = useMemo(() => new Set(effectiveDraftIds), [effectiveDraftIds]);
  const hasPendingFilterChange = useMemo(() => {
    if (!data) return false;
    const appliedSet = new Set(data.selectedStoreIds);
    if (appliedSet.size !== draftSet.size) return true;
    for (const id of draftSet) {
      if (!appliedSet.has(id)) return true;
    }
    return false;
  }, [data, draftSet]);

  if (loading && !data) {
    return (
      <div className="bg-white rounded-2xl shadow-sm border p-12 text-center text-gray-500 flex flex-col items-center justify-center gap-3">
        <Loader2 className="w-8 h-8 animate-spin text-emerald-600" />
        <p className="font-bold">全店舗の売上・ロスデータを集計中...</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm font-semibold flex items-center gap-2">
          <AlertTriangle className="w-5 h-5 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* ① 任意複数店舗選択パネル */}
      {data && (
        <div className="bg-white rounded-2xl shadow-sm border overflow-hidden">
          <div className="px-4 py-3 bg-slate-50 border-b flex items-center justify-between flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setIsSelectorOpen(v => !v)}
              className="flex items-center gap-2 text-sm font-extrabold text-gray-800"
            >
              <Filter className="w-4 h-4 text-emerald-600" />
              <span>対象店舗の任意選択（複数選択可）</span>
              <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                選択中: {draftSet.size} / {data.availableStores.length} 店舗
              </span>
              <span className="text-xs text-gray-400">{isSelectorOpen ? '▾ 閉じる' : '▸ 開く'}</span>
            </button>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={handleExportExcel}
                disabled={exporting || loading || data.rows.length === 0}
                className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-xs transition-colors"
              >
                {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                <span>Excel出力 (.xlsx)</span>
              </button>
            </div>
          </div>

          {isSelectorOpen && (
            <div className="p-4 space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <p className="text-xs text-gray-500">
                  ※一覧をタップ、または <strong>Ctrl＋クリック</strong>（範囲選択は <strong>Shift＋クリック</strong>）で任意の店舗を複数選んで「選択した店舗を表示」を押してください。
                </p>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={selectAll}
                    className="px-2.5 py-1 text-xs font-bold rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700"
                  >
                    すべて選択
                  </button>
                  <button
                    type="button"
                    onClick={clearSelection}
                    className="px-2.5 py-1 text-xs font-bold rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700"
                  >
                    すべて解除
                  </button>
                  {data.availableStores.some(s => s.hasCafe) && (
                    <button
                      type="button"
                      onClick={selectCafeOnly}
                      className="px-2.5 py-1 text-xs font-bold rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900"
                    >
                      ☕ カフェ併設のみ
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2 max-h-52 overflow-y-auto p-1 select-none">
                {data.availableStores.map((st, idx) => {
                  const selected = draftSet.has(st.id);
                  return (
                    <button
                      key={st.id}
                      type="button"
                      onClick={e => handleStoreItemClick(idx, st.id, e)}
                      className={`flex items-center gap-1.5 px-2.5 py-2 rounded-xl border text-left text-xs transition-all ${
                        selected
                          ? 'bg-emerald-50 border-emerald-400 text-emerald-950 font-bold shadow-2xs'
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {selected ? (
                        <CheckSquare className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                      ) : (
                        <Square className="w-4 h-4 text-slate-300 flex-shrink-0" />
                      )}
                      <span className="truncate flex-1">{st.storeName}</span>
                      {st.hasCafe && <Coffee className="w-3.5 h-3.5 text-amber-600 flex-shrink-0" />}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t">
                {appliedStoreIds !== null && (
                  <button
                    type="button"
                    onClick={resetToAllStores}
                    className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold"
                  >
                    全店舗に戻す
                  </button>
                )}
                <button
                  type="button"
                  onClick={applyStoreFilter}
                  disabled={loading || draftSet.size === 0}
                  className={`px-4 py-2 rounded-xl text-xs font-black text-white flex items-center gap-1.5 shadow-xs transition-colors disabled:opacity-40 ${
                    hasPendingFilterChange
                      ? 'bg-amber-600 hover:bg-amber-700 ring-2 ring-amber-300'
                      : 'bg-emerald-600 hover:bg-emerald-700'
                  }`}
                >
                  {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                  <span>選択した店舗を表示（{draftSet.size}店舗）</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ② 全店売上・ロス・ロス率一覧テーブル */}
      {data && (
        <div className="bg-white rounded-2xl shadow-sm border overflow-hidden">
          <div className="p-4 border-b bg-slate-50/80 flex items-center justify-between flex-wrap gap-2">
            <div>
              <h2 className="text-base sm:text-lg font-black text-gray-900">
                全店売上・ロス・ロス率一覧（{data.periodLabel}）
              </h2>
              <p className="text-xs text-gray-500 mt-0.5">
                対象期間: {data.startDate} 〜 {data.endDate} ／ 表示店舗: {data.totals.storeCount}店舗 ／{' '}
                <span className="text-emerald-800 font-bold">
                  ※ロス率・対売上ロス原価率・試食率は「パン売上(税抜)」のみを分母に算出（カフェ売上は除外）
                </span>
              </p>
            </div>
            {loading && (
              <span className="text-xs font-bold text-emerald-700 flex items-center gap-1">
                <Loader2 className="w-3.5 h-3.5 animate-spin" /> 更新中...
              </span>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse min-w-[1180px]">
              <thead>
                <tr className="bg-slate-100 text-gray-700 font-bold border-b border-gray-200 select-none">
                  <th
                    onClick={() => toggleSort('storeName')}
                    className="py-3 px-3 sticky left-0 z-10 bg-slate-200/90 cursor-pointer hover:bg-slate-200 whitespace-nowrap min-w-[11rem]"
                  >
                    <span className="inline-flex items-center gap-1">
                      店舗名 <ArrowUpDown className="w-3 h-3 text-gray-500" />
                    </span>
                  </th>
                  <th
                    onClick={() => toggleSort('bakerySales')}
                    className="py-3 px-2.5 text-right cursor-pointer hover:bg-emerald-100/60 bg-emerald-50/70 text-emerald-950 whitespace-nowrap"
                  >
                    <span className="inline-flex items-center gap-1">
                      パン売上(税抜) <ArrowUpDown className="w-3 h-3" />
                    </span>
                  </th>
                  <th
                    onClick={() => toggleSort('cafeSales')}
                    className="py-3 px-2.5 text-right cursor-pointer hover:bg-amber-100/60 bg-amber-50/70 text-amber-950 whitespace-nowrap"
                  >
                    <span className="inline-flex items-center gap-1">
                      カフェ売上(税抜) <ArrowUpDown className="w-3 h-3" />
                    </span>
                  </th>
                  <th
                    onClick={() => toggleSort('totalSales')}
                    className="py-3 px-2.5 text-right cursor-pointer hover:bg-slate-200/60 whitespace-nowrap"
                  >
                    <span className="inline-flex items-center gap-1">
                      合計売上(税抜) <ArrowUpDown className="w-3 h-3" />
                    </span>
                  </th>
                  <th
                    onClick={() => toggleSort('wasteAmount')}
                    className="py-3 px-2.5 text-right cursor-pointer hover:bg-rose-100/60 bg-rose-50/60 text-rose-950 whitespace-nowrap"
                  >
                    <span className="inline-flex items-center gap-1">
                      ロス金額(売価) <ArrowUpDown className="w-3 h-3" />
                    </span>
                  </th>
                  <th
                    onClick={() => toggleSort('wasteRate')}
                    className="py-3 px-2.5 text-right cursor-pointer hover:bg-rose-100/60 bg-rose-50/80 text-rose-950 whitespace-nowrap"
                  >
                    <span className="inline-flex items-center gap-1">
                      ロス率(対パン) <ArrowUpDown className="w-3 h-3" />
                    </span>
                  </th>
                  <th
                    onClick={() => toggleSort('wasteCost')}
                    className="py-3 px-2.5 text-right cursor-pointer hover:bg-indigo-100/60 bg-indigo-50/60 text-indigo-950 whitespace-nowrap"
                  >
                    <span className="inline-flex items-center gap-1">
                      ロス原価 <ArrowUpDown className="w-3 h-3" />
                    </span>
                  </th>
                  <th
                    onClick={() => toggleSort('wasteCostRate')}
                    className="py-3 px-2.5 text-right cursor-pointer hover:bg-indigo-100/60 bg-indigo-50/80 text-indigo-950 whitespace-nowrap"
                  >
                    <span className="inline-flex items-center gap-1">
                      対売上ロス原価率 <ArrowUpDown className="w-3 h-3" />
                    </span>
                  </th>
                  <th
                    onClick={() => toggleSort('sampleAmount')}
                    className="py-3 px-2.5 text-right cursor-pointer hover:bg-amber-100/40 whitespace-nowrap"
                  >
                    <span className="inline-flex items-center gap-1">
                      試食金額 <ArrowUpDown className="w-3 h-3" />
                    </span>
                  </th>
                  <th
                    onClick={() => toggleSort('sampleRate')}
                    className="py-3 px-2.5 text-right cursor-pointer hover:bg-amber-100/40 whitespace-nowrap"
                  >
                    <span className="inline-flex items-center gap-1">
                      試食率(対パン) <ArrowUpDown className="w-3 h-3" />
                    </span>
                  </th>
                  <th className="py-3 px-3 text-center whitespace-nowrap">実売上入力状況</th>
                </tr>
              </thead>

              <tbody className="divide-y divide-gray-100">
                {sortedRows.map(row => (
                  <tr key={row.storeId} className="hover:bg-slate-50/90 transition-colors odd:bg-white even:bg-slate-50/30">
                    <td className="py-2.5 px-3 font-bold text-gray-900 sticky left-0 z-10 bg-white/95 border-r whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span>{row.storeName}</span>
                        {row.hasCafe && (
                          <span
                            className="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.2 rounded-full bg-amber-100 text-amber-800 border border-amber-300"
                            title="カフェ併設店舗"
                          >
                            ☕
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 px-2.5 text-right font-black text-emerald-950 bg-emerald-50/30 tabular-nums whitespace-nowrap">
                      ¥{row.bakerySales.toLocaleString()}
                      {row.estimatedSalesDays > 0 && (
                        <span className="ml-1 text-[9px] font-bold px-1 py-0.2 rounded bg-amber-100 text-amber-800">
                          推計含
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-2.5 text-right font-bold text-amber-950 bg-amber-50/30 tabular-nums whitespace-nowrap">
                      {row.cafeSales !== null ? `¥${row.cafeSales.toLocaleString()}` : <span className="text-gray-300">-</span>}
                    </td>
                    <td className="py-2.5 px-2.5 text-right font-extrabold text-gray-900 tabular-nums whitespace-nowrap">
                      ¥{row.totalSales.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-2.5 text-right font-bold text-rose-900 bg-rose-50/30 tabular-nums whitespace-nowrap">
                      ¥{row.wasteAmount.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-2.5 text-right font-black text-rose-950 bg-rose-50/40 tabular-nums whitespace-nowrap">
                      {row.bakerySales > 0 ? `${(row.wasteRate * 100).toFixed(2)}%` : '-'}
                    </td>
                    <td className="py-2.5 px-2.5 text-right font-bold text-indigo-900 bg-indigo-50/30 tabular-nums whitespace-nowrap">
                      ¥{row.wasteCost.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-2.5 text-right font-black text-indigo-950 bg-indigo-50/40 tabular-nums whitespace-nowrap">
                      {row.bakerySales > 0 ? `${(row.wasteCostRate * 100).toFixed(2)}%` : '-'}
                    </td>
                    <td className="py-2.5 px-2.5 text-right font-medium text-amber-900 tabular-nums whitespace-nowrap">
                      ¥{row.sampleAmount.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-2.5 text-right font-bold text-amber-900 tabular-nums whitespace-nowrap">
                      {row.bakerySales > 0 ? `${(row.sampleRate * 100).toFixed(2)}%` : '-'}
                    </td>
                    <td className="py-2.5 px-3 text-center whitespace-nowrap">
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                          row.dayStatus === 'actual'
                            ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                            : row.dayStatus === 'estimated'
                            ? 'bg-amber-100 text-amber-900 border-amber-300'
                            : 'bg-slate-100 text-slate-500 border-slate-200'
                        }`}
                      >
                        {row.statusLabel}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>

              <tfoot>
                <tr className="bg-emerald-100/80 border-t-2 border-emerald-500 font-black text-gray-950">
                  <td className="py-3 px-3 sticky left-0 z-10 bg-emerald-100 border-r whitespace-nowrap">
                    選択店舗 合計（{data.totals.storeCount}店舗）
                  </td>
                  <td className="py-3 px-2.5 text-right tabular-nums whitespace-nowrap">
                    ¥{data.totals.bakerySales.toLocaleString()}
                  </td>
                  <td className="py-3 px-2.5 text-right tabular-nums text-amber-950 whitespace-nowrap">
                    ¥{data.totals.cafeSales.toLocaleString()}
                  </td>
                  <td className="py-3 px-2.5 text-right tabular-nums whitespace-nowrap">
                    ¥{data.totals.totalSales.toLocaleString()}
                  </td>
                  <td className="py-3 px-2.5 text-right tabular-nums text-rose-950 whitespace-nowrap">
                    ¥{data.totals.wasteAmount.toLocaleString()}
                  </td>
                  <td className="py-3 px-2.5 text-right tabular-nums text-rose-950 whitespace-nowrap">
                    {data.totals.bakerySales > 0 ? `${(data.totals.wasteRate * 100).toFixed(2)}%` : '-'}
                  </td>
                  <td className="py-3 px-2.5 text-right tabular-nums text-indigo-950 whitespace-nowrap">
                    ¥{data.totals.wasteCost.toLocaleString()}
                  </td>
                  <td className="py-3 px-2.5 text-right tabular-nums text-indigo-950 whitespace-nowrap">
                    {data.totals.bakerySales > 0 ? `${(data.totals.wasteCostRate * 100).toFixed(2)}%` : '-'}
                  </td>
                  <td className="py-3 px-2.5 text-right tabular-nums whitespace-nowrap">
                    ¥{data.totals.sampleAmount.toLocaleString()}
                  </td>
                  <td className="py-3 px-2.5 text-right tabular-nums whitespace-nowrap">
                    {data.totals.bakerySales > 0 ? `${(data.totals.sampleRate * 100).toFixed(2)}%` : '-'}
                  </td>
                  <td className="py-3 px-3 text-center text-[11px] whitespace-nowrap">
                    実売上{data.totals.actualSalesDays}日 / 推計{data.totals.estimatedSalesDays}日
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

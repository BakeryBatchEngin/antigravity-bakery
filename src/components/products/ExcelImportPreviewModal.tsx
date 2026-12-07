'use client';

import React, { useState, useMemo } from 'react';
import {
  X,
  CheckCircle2,
  AlertTriangle,
  FileSpreadsheet,
  ArrowRight,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import { formatCostPrice } from '@/lib/productCategories';

export interface ImportFieldChange {
  field: string;
  label: string;
  before: string;
  after: string;
}

export interface ImportPreviewRow {
  rowNumber: number;
  status: 'insert' | 'update' | 'unchanged';
  productCode: string;
  productName: string;
  retailPrice: number;
  costPrice: number;
  category: string;
  subCategory: string;
  characteristics: string;
  changes: ImportFieldChange[];
  warning: string | null;
}

export interface ExcelImportPreviewData {
  fileName: string;
  totalCount: number;
  insertCount: number;
  updateCount: number;
  unchangedCount: number;
  mergeDeleteCount: number;
  detectedColumns: string[];
  preservedColumns: string[];
  unlistedCategories: string[];
  unlistedSubCategories: string[];
  rows: ImportPreviewRow[];
}

interface ExcelImportPreviewModalProps {
  isOpen: boolean;
  preview: ExcelImportPreviewData | null;
  isCommitting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export default function ExcelImportPreviewModal({
  isOpen,
  preview,
  isCommitting,
  onCancel,
  onConfirm,
}: ExcelImportPreviewModalProps) {
  const [filterTab, setFilterTab] = useState<'changed' | 'insert' | 'update' | 'all'>('changed');

  const filteredRows = useMemo(() => {
    if (!preview) return [];
    if (filterTab === 'changed') {
      return preview.rows.filter(r => r.status === 'insert' || r.status === 'update');
    }
    if (filterTab === 'insert') {
      return preview.rows.filter(r => r.status === 'insert');
    }
    if (filterTab === 'update') {
      return preview.rows.filter(r => r.status === 'update');
    }
    return preview.rows;
  }, [preview, filterTab]);

  if (!isOpen || !preview) return null;

  const changedTotal = preview.insertCount + preview.updateCount;

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 z-50">
      <div className="bg-white rounded-2xl max-w-5xl w-full max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
        {/* ヘッダー */}
        <div className="px-5 py-4 border-b bg-slate-50 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <FileSpreadsheet className="w-5 h-5 text-emerald-600 shrink-0" />
              <h3 className="text-base sm:text-lg font-extrabold text-slate-900">
                Excel一括登録・更新 書き換え内容の確認
              </h3>
              <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300">
                まだDBは書き換わっていません
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1 truncate">
              対象ファイル: <span className="font-bold text-slate-700">{preview.fileName}</span>
            </p>
          </div>
          <button
            type="button"
            disabled={isCommitting}
            onClick={onCancel}
            className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg hover:bg-slate-200/70 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* サマリー＆情報エリア */}
        <div className="px-5 py-3.5 border-b bg-white space-y-3 shrink-0">
          {/* 件数サマリーカード */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-2.5">
              <span className="text-[11px] font-bold text-emerald-800">新規登録</span>
              <p className="text-xl font-black text-emerald-950 tabular-nums">
                {preview.insertCount} <span className="text-xs font-bold">件</span>
              </p>
            </div>
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-2.5">
              <span className="text-[11px] font-bold text-blue-800">内容変更（更新）</span>
              <p className="text-xl font-black text-blue-950 tabular-nums">
                {preview.updateCount} <span className="text-xs font-bold">件</span>
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
              <span className="text-[11px] font-bold text-slate-600">変更なし（スキップ）</span>
              <p className="text-xl font-black text-slate-700 tabular-nums">
                {preview.unchangedCount} <span className="text-xs font-bold">件</span>
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-100/80 p-2.5">
              <span className="text-[11px] font-bold text-slate-700">Excel有効行数</span>
              <p className="text-xl font-black text-slate-900 tabular-nums">
                {preview.totalCount} <span className="text-xs font-bold">件</span>
              </p>
            </div>
          </div>

          {/* 認識した列・既存値が保護される列 */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 text-xs">
            <div className="flex items-center gap-1.5 flex-wrap bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5">
              <span className="font-bold text-slate-600">取込対象の列:</span>
              <span className="text-slate-800 font-semibold">{preview.detectedColumns.join(' / ')}</span>
            </div>
            {preview.preservedColumns.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5 text-emerald-900">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span className="font-bold">既存値を保護（列なし）:</span>
                <span className="font-semibold">{preview.preservedColumns.join(' / ')}</span>
              </div>
            )}
          </div>

          {/* 各種注意・警告バナー */}
          {(preview.mergeDeleteCount > 0 ||
            preview.unlistedCategories.length > 0 ||
            preview.unlistedSubCategories.length > 0) && (
            <div className="space-y-1.5">
              {preview.mergeDeleteCount > 0 && (
                <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-900 text-xs font-bold flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>
                    同じ商品名が別コードで重複しているレコードが {preview.mergeDeleteCount}件 あり、実行時に統合されます。下の明細で対象行をご確認ください。
                  </span>
                </div>
              )}
              {(preview.unlistedCategories.length > 0 || preview.unlistedSubCategories.length > 0) && (
                <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-bold">
                      現在のカテゴリー定義に存在しない名称が含まれています（そのまま取り込むことも可能です）：
                    </p>
                    {preview.unlistedCategories.length > 0 && (
                      <p>・リスト外の大カテゴリー: {preview.unlistedCategories.join('、')}</p>
                    )}
                    {preview.unlistedSubCategories.length > 0 && (
                      <p>・リスト外の中カテゴリー: {preview.unlistedSubCategories.join('、')}</p>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 表示切替タブ */}
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => setFilterTab('changed')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                filterTab === 'changed'
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              変更・新規のみ ({changedTotal})
            </button>
            <button
              type="button"
              onClick={() => setFilterTab('insert')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                filterTab === 'insert'
                  ? 'bg-emerald-600 text-white'
                  : 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
              }`}
            >
              新規 ({preview.insertCount})
            </button>
            <button
              type="button"
              onClick={() => setFilterTab('update')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                filterTab === 'update'
                  ? 'bg-blue-600 text-white'
                  : 'bg-blue-50 text-blue-800 hover:bg-blue-100'
              }`}
            >
              更新 ({preview.updateCount})
            </button>
            <button
              type="button"
              onClick={() => setFilterTab('all')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                filterTab === 'all'
                  ? 'bg-slate-700 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              すべて ({preview.totalCount})
            </button>
          </div>
        </div>

        {/* 差分明細テーブル */}
        <div className="flex-1 overflow-y-auto">
          {filteredRows.length === 0 ? (
            <div className="p-10 text-center text-slate-500 text-sm font-bold">
              {changedTotal === 0
                ? '既存の販売商品マスタとすべての内容が一致しているため、書き換え対象はありません。'
                : 'このタブに該当する行はありません。'}
            </div>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-100 border-b border-slate-200 text-slate-700 font-bold z-10">
                <tr>
                  <th className="py-2.5 px-3 whitespace-nowrap">行</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">区分</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">商品コード</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">商品名</th>
                  <th className="py-2.5 px-3">書き換え内容（変更前 → 変更後）</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRows.map(row => (
                  <tr
                    key={`${row.rowNumber}_${row.productCode}`}
                    className={
                      row.status === 'insert'
                        ? 'bg-emerald-50/35'
                        : row.status === 'update'
                        ? 'bg-blue-50/30'
                        : 'bg-white text-slate-400'
                    }
                  >
                    <td className="py-2.5 px-3 font-mono text-slate-500 whitespace-nowrap">
                      {row.rowNumber}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      {row.status === 'insert' ? (
                        <span className="inline-block px-2 py-0.5 rounded-full text-[11px] font-black bg-emerald-100 text-emerald-800 border border-emerald-300">
                          新規
                        </span>
                      ) : row.status === 'update' ? (
                        <span className="inline-block px-2 py-0.5 rounded-full text-[11px] font-black bg-blue-100 text-blue-800 border border-blue-300">
                          更新
                        </span>
                      ) : (
                        <span className="inline-block px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-500">
                          変更なし
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-bold text-slate-800 whitespace-nowrap">
                      {row.productCode}
                    </td>
                    <td className="py-2.5 px-3 font-bold text-slate-900 whitespace-nowrap">
                      {row.productName}
                    </td>
                    <td className="py-2.5 px-3 space-y-1.5">
                      {row.status === 'insert' && (
                        <div className="flex flex-wrap gap-1.5 text-[11px]">
                          <span className="px-2 py-0.5 rounded bg-white border border-emerald-200 text-slate-800 font-semibold">
                            売価: ¥{row.retailPrice.toLocaleString()}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-white border border-emerald-200 text-indigo-900 font-semibold">
                            原価: {row.costPrice > 0 ? formatCostPrice(row.costPrice) : '未登録'}
                          </span>
                          {row.category && (
                            <span className="px-2 py-0.5 rounded bg-white border border-emerald-200 text-amber-900 font-semibold">
                              大: {row.category}
                            </span>
                          )}
                          {row.subCategory && (
                            <span className="px-2 py-0.5 rounded bg-white border border-emerald-200 text-slate-700 font-semibold">
                              中: {row.subCategory}
                            </span>
                          )}
                        </div>
                      )}

                      {row.status === 'update' && (
                        <div className="flex flex-wrap gap-1.5">
                          {row.changes.map((c, cIdx) => (
                            <span
                              key={cIdx}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-blue-200 text-[11px]"
                            >
                              <span className="font-bold text-slate-600">{c.label}:</span>
                              <span className="text-slate-400 line-through">{c.before}</span>
                              <ArrowRight className="w-3 h-3 text-blue-500 shrink-0" />
                              <span className="font-extrabold text-blue-900">{c.after}</span>
                            </span>
                          ))}
                        </div>
                      )}

                      {row.status === 'unchanged' && (
                        <span className="text-[11px] text-slate-400">既存マスタと同一のためスキップ</span>
                      )}

                      {row.warning && (
                        <div className="text-[11px] font-bold text-rose-700 flex items-center gap-1">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>{row.warning}</span>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* フッターアクション */}
        <div className="px-5 py-3.5 border-t bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          <p className="text-xs text-slate-600 font-medium">
            {changedTotal > 0
              ? `「書き換えを実行する」を押すと、新規 ${preview.insertCount}件・更新 ${preview.updateCount}件 をデータベースへ反映します。`
              : '変更対象がないため、書き換えは不要です。'}
          </p>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={isCommitting}
              onClick={onCancel}
              className="px-4 py-2 rounded-xl bg-slate-200 hover:bg-slate-300 disabled:opacity-50 text-slate-700 text-sm font-bold transition-colors"
            >
              キャンセル
            </button>
            <button
              type="button"
              disabled={isCommitting || changedTotal === 0}
              onClick={onConfirm}
              className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-sm font-bold shadow flex items-center gap-1.5 transition-colors"
            >
              {isCommitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>書き換え実行中...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>
                    この内容で書き換えを実行する（新規{preview.insertCount}・更新{preview.updateCount}）
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

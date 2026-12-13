'use client';

import React, { useState, useMemo } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Calendar,
  Table2,
  BarChart3,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import AllStoresOverviewPanel from '@/components/analytics/AllStoresOverviewPanel';
import { getWeekInfoFromDate } from '@/lib/lossWeekUtils';
import type { AllStoresPeriodMode } from '@/lib/allStoresAnalytics';

export default function AllStoresPage() {
  const { user, loading } = useAuth();
  const canViewAllStores =
    user?.role === 'company_loss_manager' ||
    user?.role === 'area_loss_manager' ||
    user?.role === 'hq_loss_viewer' ||
    user?.role === 'admin' ||
    user?.role === 'super_admin';

  const [periodMode, setPeriodMode] = useState<AllStoresPeriodMode>('week');
  const [totalWeeks, setTotalWeeks] = useState<number | null>(null);

  const [targetDate, setTargetDate] = useState<string>(() => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  });

  const now = new Date();
  const currentWeekInfo = useMemo(() => {
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return getWeekInfoFromDate(`${y}-${m}-${d}`);
  }, []);

  const [targetYear, setTargetYear] = useState<number>(currentWeekInfo.year);
  const [targetWeek, setTargetWeek] = useState<number>(currentWeekInfo.week);
  const [targetMonth, setTargetMonth] = useState<number>(now.getMonth() + 1);

  const changeDate = (days: number) => {
    const [y, m, d] = targetDate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    const nextY = dt.getUTCFullYear();
    const nextM = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const nextD = String(dt.getUTCDate()).padStart(2, '0');
    setTargetDate(`${nextY}-${nextM}-${nextD}`);
  };

  const changeWeek = (delta: number) => {
    const maxW = totalWeeks || 52;
    let nextWeek = targetWeek + delta;
    let nextYear = targetYear;
    if (nextWeek < 1) {
      nextYear -= 1;
      nextWeek = 52;
    } else if (nextWeek > maxW) {
      nextYear += 1;
      nextWeek = 1;
    }
    setTargetYear(nextYear);
    setTargetWeek(nextWeek);
  };

  const changeMonth = (delta: number) => {
    let nextM = targetMonth + delta;
    let nextYear = targetYear;
    if (nextM < 1) {
      nextYear -= 1;
      nextM = 12;
    } else if (nextM > 12) {
      nextYear += 1;
      nextM = 1;
    }
    setTargetYear(nextYear);
    setTargetMonth(nextM);
  };

  const changeYear = (delta: number) => {
    setTargetYear(prev => prev + delta);
  };

  if (!loading && user && !canViewAllStores) {
    return (
      <div className="max-w-3xl mx-auto p-6">
        <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-2xl p-6 font-bold">
          全店売上・ロス・ロス率一覧は、企業ロス統括管理者・エリアロス統括管理者・本部閲覧・管理者のみ利用できます。
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 pb-20 -mx-4 -mt-4 sm:-mx-6 sm:-mt-6 lg:-mx-8 lg:-mt-8">
      {/* 画面上部ヘッダーバー */}
      <div className="bg-white border-b px-4 py-3 shadow-xs sticky top-0 z-20 space-y-2.5">
        <div className="flex items-center justify-between flex-wrap gap-3">
          {/* 左側: 戻る ＋ タイトル ＋ 期間種別タブ */}
          <div className="flex items-center gap-3 flex-wrap">
            <Link
              href="/"
              className="p-1.5 rounded-lg text-gray-500 hover:text-gray-900 hover:bg-gray-100 transition-colors"
              title="トップへ戻る"
            >
              <ArrowLeft className="w-5 h-5" />
            </Link>
            <h1 className="text-lg sm:text-xl font-black text-gray-900 flex items-center gap-1.5">
              <Table2 className="w-5 h-5 text-emerald-600" />
              <span>全店売上・ロス・ロス率一覧</span>
            </h1>

            {/* 期間種別切替タブ */}
            <div className="inline-flex p-1 bg-gray-100 rounded-xl text-xs font-bold">
              {(
                [
                  { k: 'day', l: '日次' },
                  { k: 'week', l: '週次' },
                  { k: 'month', l: '月次' },
                  { k: 'year', l: '年次' },
                ] as const
              ).map(item => (
                <button
                  key={item.k}
                  type="button"
                  onClick={() => setPeriodMode(item.k)}
                  className={`px-3 py-1.5 rounded-lg transition-all ${
                    periodMode === item.k
                      ? 'bg-white text-emerald-800 shadow-xs font-black'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  {item.l}
                </button>
              ))}
            </div>
          </div>

          {/* 右側: 期間ナビゲーション ＋ 実績解析モードへ切替 */}
          <div className="flex items-center gap-2 flex-wrap">
            {periodMode === 'day' && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => changeDate(-1)}
                  className="p-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors"
                  title="前日へ"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <div className="flex items-center gap-1 bg-gray-50 border rounded-lg px-2.5 py-1">
                  <Calendar className="w-4 h-4 text-gray-500" />
                  <input
                    type="date"
                    value={targetDate}
                    onChange={e => setTargetDate(e.target.value)}
                    className="bg-transparent text-xs sm:text-sm font-bold text-gray-800 outline-none cursor-pointer"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => changeDate(1)}
                  className="p-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors"
                  title="翌日へ"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}

            {periodMode === 'week' && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => changeWeek(-1)}
                  className="p-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors"
                  title="前週へ"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <div className="bg-gray-50 border rounded-lg px-3 py-1 text-xs sm:text-sm font-black text-gray-800 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-gray-500" />
                  <span>
                    {targetYear}年 第{targetWeek}週
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => changeWeek(1)}
                  className="p-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors"
                  title="翌週へ"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}

            {periodMode === 'month' && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => changeMonth(-1)}
                  className="p-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors"
                  title="前月へ"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <div className="bg-gray-50 border rounded-lg px-3 py-1 text-xs sm:text-sm font-black text-gray-800 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-gray-500" />
                  <span>
                    {targetYear}年 {targetMonth}月
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => changeMonth(1)}
                  className="p-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors"
                  title="翌月へ"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}

            {periodMode === 'year' && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => changeYear(-1)}
                  className="p-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors"
                  title="前年へ"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <div className="bg-gray-50 border rounded-lg px-3 py-1 text-xs sm:text-sm font-black text-gray-800 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-gray-500" />
                  <span>{targetYear}年</span>
                </div>
                <button
                  type="button"
                  onClick={() => changeYear(1)}
                  className="p-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors"
                  title="翌年へ"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* 実績解析モード（単店・合算）への切替ボタン */}
            <Link
              href="/store-manager/analytics"
              className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-800 text-xs font-bold flex items-center gap-1.5 transition-colors"
            >
              <BarChart3 className="w-3.5 h-3.5 text-emerald-700" />
              <span>📊 実績解析へ</span>
            </Link>
          </div>
        </div>

        {/* サブバー */}
        <div className="flex items-center justify-between text-xs text-gray-500 pt-0.5 flex-wrap gap-2">
          <div className="flex items-center gap-1.5">
            <span>表示モード:</span>
            <span className="font-extrabold px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-900">
              {user?.role === 'area_loss_manager'
                ? '📋 担当店舗 比較一覧（複数選択可）'
                : '📋 全店比較一覧（複数選択可）'}
            </span>
          </div>
          <div className="text-[11px] text-gray-400">
            パン売上・カフェ売上・合計売上・ロス・ロス率・ロス原価を店舗横断で比較＆Excel出力
          </div>
        </div>
      </div>

      {/* メインコンテンツ */}
      <main className="max-w-7xl mx-auto p-4 sm:p-6">
        {canViewAllStores && (
          <AllStoresOverviewPanel
            periodMode={periodMode}
            targetDate={targetDate}
            targetYear={targetYear}
            targetWeek={targetWeek}
            targetMonth={targetMonth}
            onTotalWeeksChange={setTotalWeeks}
          />
        )}
      </main>
    </div>
  );
}

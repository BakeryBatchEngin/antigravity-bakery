'use client';

import React from 'react';
import Link from 'next/link';
import { useAuth } from '@/contexts/AuthContext';
import { ArrowLeft } from 'lucide-react';
import LossAiChatSection from '@/components/LossAiChatSection';

export default function LossAiChatPage() {
  const { user } = useAuth();
  const canUse =
    user?.role === 'company_loss_manager' ||
    user?.role === 'area_loss_manager' ||
    user?.role === 'hq_loss_viewer' ||
    user?.role === 'admin' ||
    user?.role === 'super_admin';

  if (user && !canUse) {
    return (
      <div className="max-w-3xl mx-auto p-6">
        <div className="bg-amber-50 border border-amber-200 text-amber-800 rounded-2xl p-6 font-bold">
          このAI分析機能は、エリアロス統括管理者・企業ロス統括管理者のみ利用できます。
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto p-3 sm:p-6 space-y-4">
      {/* ヘッダー */}
      <div className="bg-white rounded-2xl shadow-sm border p-4 sm:p-5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <Link
            href="/store-manager/analytics"
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 transition-colors"
            title="実績解析画面へ戻る"
          >
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <h1 className="text-lg sm:text-2xl font-extrabold text-slate-900 flex flex-wrap items-center gap-2">
            <span>🤖 AI BAKERYENGINE</span>
            <span className="text-xs font-bold px-2.5 py-0.5 bg-emerald-100 text-emerald-700 rounded-full">
              売上とロス分析用のクローズドなAIエンジン
            </span>
          </h1>
        </div>
      </div>

      {/* チャット本体 */}
      <LossAiChatSection defaultOpen={true} />
    </div>
  );
}

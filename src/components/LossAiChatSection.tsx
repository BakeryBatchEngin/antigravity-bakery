'use client';

import React, { useState, useRef, useEffect } from 'react';
import {
  Sparkles,
  Send,
  Loader2,
  Download,
  Trash2,
  ChevronDown,
  ChevronUp,
  Table as TableIcon,
  Bot,
  User,
  Info,
} from 'lucide-react';

interface ResultTable {
  columns: string[];
  rows: any[][];
  totalRows: number;
  truncated: boolean;
}

interface QueryLogItem {
  purpose: string;
  sql: string;
  error?: string;
}

interface ChatItem {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  table?: ResultTable | null;
  excelTitle?: string;
  queries?: QueryLogItem[];
  isError?: boolean;
}

// クイック質問候補（よく使う2つに厳選）
const QUICK_QUESTIONS = [
  '金額ベースで先週の売上トップ商品を20個抽出して',
  'ロス率の良い順に、先月の店舗ランキングを作って',
];

// 数値のカンマ区切りフォーマット
function formatCell(v: any): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') {
    return Number.isInteger(v)
      ? v.toLocaleString('ja-JP')
      : v.toLocaleString('ja-JP', { maximumFractionDigits: 2 });
  }
  if (typeof v === 'boolean') return v ? '○' : '×';
  return String(v);
}

interface LossAiChatSectionProps {
  /** 初期表示で開いておくかどうか（デフォルト: true） */
  defaultOpen?: boolean;
}

export default function LossAiChatSection({ defaultOpen = true }: LossAiChatSectionProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [input, setInput] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [openSqlIds, setOpenSqlIds] = useState<number[]>([]);
  const idRef = useRef(1);
  const chatContainerRef = useRef<HTMLDivElement>(null);
  const latestMessageRef = useRef<HTMLDivElement>(null);
  const prevItemsLengthRef = useRef(0);

  // 内部コンテナのみをスクロール（画面全体のスクロールは一切動かさない）
  useEffect(() => {
    if (!isOpen || items.length === 0) return;

    const isNewMessage = items.length > prevItemsLengthRef.current;
    prevItemsLengthRef.current = items.length;

    const container = chatContainerRef.current;
    if (!container) return;

    if (isSending) {
      // ユーザー送信直後（AIの集計中スピナー表示時）: チャットコンテナ内の一番下へ
      container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
    } else if (isNewMessage) {
      const lastItem = items[items.length - 1];
      if (lastItem.role === 'assistant' && latestMessageRef.current) {
        // AIの回答が到着した時: テーブルや解説の先頭が見えるように先頭位置に合わせる
        const topPos = latestMessageRef.current.offsetTop - container.offsetTop;
        container.scrollTo({ top: Math.max(0, topPos - 12), behavior: 'smooth' });
      } else {
        container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
      }
    }
  }, [items, isSending, isOpen]);

  // 結果表をExcelとしてダウンロード
  const downloadExcel = async (itemId: number, table: ResultTable, title?: string) => {
    setDownloadingId(itemId);
    try {
      const safeTitle = (title || 'AI分析結果').trim() || 'AI分析結果';
      const res = await fetch('/api/loss-ai-chat/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: safeTitle, columns: table.columns, rows: table.rows }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.error || 'Excelの作成に失敗しました。');
        return;
      }
      const blob = await res.blob();
      const now = new Date();
      const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
        now.getDate()
      ).padStart(2, '0')}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeTitle}_${ymd}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      alert(`Excelのダウンロードに失敗しました: ${e?.message || ''}`);
    } finally {
      setDownloadingId(null);
    }
  };

  // メッセージ送信
  const sendMessage = async (text: string) => {
    const question = text.trim();
    if (!question || isSending) return;

    // もし閉じていた場合は開く
    if (!isOpen) setIsOpen(true);

    const userItem: ChatItem = { id: idRef.current++, role: 'user', content: question };
    const nextItems = [...items, userItem];
    setItems(nextItems);
    setInput('');
    setIsSending(true);

    try {
      // 直前の結果表（「エクセルで出力して」等で使用）
      const lastTableItem = [...items].reverse().find(i => i.role === 'assistant' && i.table);

      const res = await fetch('/api/loss-ai-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: nextItems.map(i => ({ role: i.role, content: i.content })),
          lastTable: lastTableItem?.table
            ? { columns: lastTableItem.table.columns, rows: lastTableItem.table.rows }
            : null,
        }),
      });
      const data = await res.json();

      if (!res.ok) {
        setItems(prev => [
          ...prev,
          {
            id: idRef.current++,
            role: 'assistant',
            content: `${data.error || 'エラーが発生しました。'}${
              data.details ? `\n詳細: ${data.details}` : ''
            }`,
            isError: true,
          },
        ]);
        return;
      }

      const assistantItem: ChatItem = {
        id: idRef.current++,
        role: 'assistant',
        content: data.message,
        table: data.table,
        excelTitle: data.excelTitle,
        queries: data.queries,
      };
      setItems(prev => [...prev, assistantItem]);

      // 会話内でエクセル出力を求められた場合は自動ダウンロード
      if (data.exportExcel && data.table) {
        await downloadExcel(assistantItem.id, data.table, data.excelTitle);
      }
    } catch (e: any) {
      setItems(prev => [
        ...prev,
        {
          id: idRef.current++,
          role: 'assistant',
          content: `通信エラーが発生しました。時間をおいて再試行してください。（${e?.message || ''}）`,
          isError: true,
        },
      ]);
    } finally {
      setIsSending(false);
    }
  };

  const toggleSql = (id: number) => {
    setOpenSqlIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  return (
    <div className="bg-gradient-to-br from-emerald-50/70 via-white to-teal-50/60 rounded-2xl shadow-sm border border-emerald-200 overflow-hidden transition-all duration-200">
      {/* アコーディオン・ヘッダーバー */}
      <div className="p-3.5 sm:p-4 bg-white/90 border-b border-emerald-100 flex items-center justify-between gap-3 select-none">
        <div
          onClick={() => setIsOpen(!isOpen)}
          className="flex items-center gap-2.5 cursor-pointer flex-1 min-w-0"
        >
          <div className="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center flex-shrink-0 shadow-xs">
            <Sparkles className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm sm:text-base font-extrabold text-emerald-950 flex items-center gap-1.5">
                <span>🤖 AI BAKERYENGINE</span>
              </h3>
              <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                売上とロス分析用のクローズドなAIエンジン
              </span>
            </div>
            <p className="text-xs text-gray-500 truncate mt-0.5">
              チャットでデータ分析と出力ができます。
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-shrink-0">
          {items.length > 0 && isOpen && (
            <button
              type="button"
              onClick={() => setItems([])}
              className="inline-flex items-center gap-1 text-xs font-bold text-gray-500 hover:text-rose-600 px-2 py-1 rounded-lg hover:bg-rose-50 transition-colors"
              title="会話をリセット"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">会話クリア</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsOpen(!isOpen)}
            className="p-1.5 rounded-lg text-emerald-800 hover:bg-emerald-100/70 transition-colors"
            title={isOpen ? '折りたたむ' : '展開する'}
            aria-label={isOpen ? '折りたたむ' : '展開する'}
          >
            {isOpen ? <ChevronUp className="w-5 h-5" /> : <ChevronDown className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* アコーディオン・コンテンツ本体 */}
      {isOpen && (
        <div className="p-3 sm:p-5 space-y-4">
          {/* 初期の案内 ＆ クイック質問 */}
          {items.length === 0 && (
            <div className="bg-white/80 rounded-xl border border-emerald-100 p-4 space-y-3">
              <div className="flex items-start gap-2.5 text-xs sm:text-sm text-gray-700">
                <Info className="w-4 h-4 text-emerald-600 flex-shrink-0 mt-0.5" />
                <p>
                  各店舗を個別に切り替えることなく、担当店舗全体の数値をまとめて質問・ランキング化できます。
                  気になる質問をタップするか、下の入力欄から自由に質問してください。
                </p>
              </div>

              <div className="pt-1">
                <p className="text-xs font-bold text-emerald-900 mb-2 flex items-center gap-1">
                  <span>💡 よく使う質問（タップですぐに実行）:</span>
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {QUICK_QUESTIONS.map(q => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => sendMessage(q)}
                      disabled={isSending}
                      className="text-left px-3 py-2.5 rounded-xl border border-emerald-200 bg-white hover:bg-emerald-50 hover:border-emerald-300 text-emerald-900 font-bold text-xs sm:text-sm transition-all shadow-2xs disabled:opacity-50"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* 会話履歴 */}
          {items.length > 0 && (
            <div ref={chatContainerRef} className="space-y-4 max-h-[600px] overflow-y-auto pr-1">
              {items.map((item, idx) => (
                <div
                  key={item.id}
                  ref={idx === items.length - 1 ? latestMessageRef : null}
                  className={`flex ${item.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-full sm:max-w-[92%] space-y-2 ${
                      item.role === 'user' ? '' : 'w-full'
                    }`}
                  >
                    {/* 発言フキダシ */}
                    <div
                      className={`rounded-2xl p-3.5 sm:p-4 leading-relaxed text-xs sm:text-sm ${
                        item.role === 'user'
                          ? 'bg-emerald-600 text-white rounded-tr-xs shadow-xs font-medium'
                          : item.isError
                          ? 'bg-rose-50 text-rose-900 border border-rose-200 rounded-tl-xs'
                          : 'bg-white text-gray-800 border border-slate-200/90 rounded-tl-xs shadow-2xs font-medium'
                      }`}
                    >
                      <div className="whitespace-pre-wrap">{item.content}</div>

                      {/* SQL実行ログのアコーディオン */}
                      {item.queries && item.queries.length > 0 && (
                        <div className="mt-3 pt-2.5 border-t border-slate-100">
                          <button
                            type="button"
                            onClick={() => toggleSql(item.id)}
                            className="text-[11px] font-bold text-slate-500 hover:text-slate-800 flex items-center gap-1 transition-colors"
                          >
                            <span>
                              {openSqlIds.includes(item.id) ? '▾' : '▸'} AIが実行した検索を確認 (
                              {item.queries.length}回)
                            </span>
                          </button>
                          {openSqlIds.includes(item.id) && (
                            <div className="mt-2 space-y-2">
                              {item.queries.map((q, qidx) => (
                                <div
                                  key={qidx}
                                  className="bg-slate-900 text-slate-100 rounded-lg p-2.5 font-mono text-[11px] overflow-x-auto space-y-1"
                                >
                                  <div className="text-emerald-400 font-bold">
                                    {qidx + 1}. {q.purpose}
                                    {q.error && (
                                      <span className="text-rose-400 ml-2">
                                        (エラー: {q.error})
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-slate-300 break-all select-all">{q.sql}</div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* 集計結果テーブル */}
                    {item.table && (
                      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs space-y-0">
                        {/* テーブルヘッダー操作部 */}
                        <div className="p-2.5 sm:p-3 bg-slate-50 border-b flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                            <TableIcon className="w-3.5 h-3.5 text-emerald-600" />
                            <span>
                              集計結果: {item.table.totalRows.toLocaleString()} 件
                              {item.table.truncated && '（表示上限1000件）'}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => downloadExcel(item.id, item.table!, item.excelTitle)}
                            disabled={downloadingId === item.id}
                            className="inline-flex items-center gap-1 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold shadow-xs transition-colors"
                          >
                            {downloadingId === item.id ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>作成中...</span>
                              </>
                            ) : (
                              <>
                                <Download className="w-3.5 h-3.5" />
                                <span>Excelで保存</span>
                              </>
                            )}
                          </button>
                        </div>

                        {/* スクロール可能テーブル */}
                        <div className="overflow-x-auto max-h-96 overflow-y-auto">
                          <table className="w-full text-xs text-left border-collapse">
                            <thead className="bg-slate-100 text-slate-700 font-bold sticky top-0 border-b select-none">
                              <tr>
                                {item.table.columns.map((col, idx) => (
                                  <th key={idx} className="py-2 px-3 whitespace-nowrap">
                                    {col}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 text-slate-800">
                              {item.table.rows.map((row, rIdx) => (
                                <tr key={rIdx} className="hover:bg-slate-50 transition-colors">
                                  {row.map((cell, cIdx) => (
                                    <td
                                      key={cIdx}
                                      className={`py-2 px-3 whitespace-nowrap ${
                                        typeof cell === 'number'
                                          ? 'text-right font-mono tabular-nums'
                                          : 'text-left'
                                      }`}
                                    >
                                      {formatCell(cell)}
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ))}

              {/* 検索中のスピナー表示 */}
              {isSending && (
                <div className="flex justify-start">
                  <div className="bg-white rounded-2xl rounded-tl-xs p-3.5 border border-slate-200 flex items-center gap-2 text-xs font-bold text-slate-600 shadow-2xs">
                    <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
                    <span>AIが担当店舗のデータを集計しています...</span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 入力欄 */}
          <form
            onSubmit={e => {
              e.preventDefault();
              sendMessage(input);
            }}
            className="flex gap-2 items-center pt-1"
          >
            <input
              type="text"
              value={input}
              onChange={e => setInput(e.target.value)}
              placeholder="質問を入力（例: ロス率の良い順に店舗ランキングを作って / 先週の売上トップ20）"
              disabled={isSending}
              className="flex-1 bg-white border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-50 shadow-2xs"
            />
            <button
              type="submit"
              disabled={isSending || !input.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs sm:text-sm font-bold shadow-xs transition-colors flex-shrink-0"
            >
              {isSending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <>
                  <Send className="w-4 h-4" />
                  <span className="hidden sm:inline">送信</span>
                </>
              )}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

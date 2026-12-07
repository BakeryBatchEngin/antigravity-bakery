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
  ArrowRight,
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
    <div
      className="rounded-2xl shadow-[0_0_30px_rgba(16,185,129,0.12)] border border-emerald-500/30 overflow-hidden transition-all duration-200 bg-[#071317] relative text-slate-100"
      style={{
        backgroundImage:
          'linear-gradient(to right, rgba(20, 184, 166, 0.08) 1px, transparent 1px), linear-gradient(to bottom, rgba(20, 184, 166, 0.08) 1px, transparent 1px)',
        backgroundSize: '24px 24px',
      }}
    >
      {/* アコーディオン・ヘッダーバー */}
      <div className="p-3.5 sm:p-4 bg-[#0a1820]/90 border-b border-teal-900/60 backdrop-blur-xs flex items-center justify-between gap-3 select-none">
        <div
          onClick={() => setIsOpen(!isOpen)}
          className="flex items-center gap-3 cursor-pointer flex-1 min-w-0"
        >
          <div className="w-9 h-9 rounded-xl bg-emerald-950/80 border border-emerald-400/40 text-emerald-300 flex items-center justify-center flex-shrink-0 shadow-[0_0_12px_rgba(52,211,153,0.3)]">
            <Sparkles className="w-4 h-4 text-emerald-300 drop-shadow-[0_0_6px_rgba(52,211,153,0.8)]" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h3 className="text-sm sm:text-base font-black text-emerald-400 flex items-center gap-1.5 tracking-wide drop-shadow-[0_0_8px_rgba(52,211,153,0.3)]">
                <Bot className="w-4 h-4 text-emerald-400" />
                <span>AI BAKERYENGINE</span>
              </h3>
              <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full border border-emerald-500/40 bg-emerald-950/70 text-emerald-300 shadow-[0_0_10px_rgba(16,185,129,0.2)] flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shadow-[0_0_6px_#34d399]" />
                売上とロス分析用のクローズドなAIエンジン
              </span>
            </div>
            <p className="text-xs text-teal-200/60 truncate mt-0.5 font-medium">
              チャットでデータ分析と出力ができます。
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-shrink-0">
          {items.length > 0 && isOpen && (
            <button
              type="button"
              onClick={() => setItems([])}
              className="inline-flex items-center gap-1 text-xs font-bold text-teal-300/70 hover:text-rose-400 px-2.5 py-1 rounded-lg border border-teal-900/40 hover:border-rose-900/60 hover:bg-rose-950/30 transition-colors"
              title="会話をリセット"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">会話クリア</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsOpen(!isOpen)}
            className="p-1.5 rounded-lg bg-slate-900/80 border border-teal-800/60 text-teal-300 hover:border-emerald-400 hover:text-white transition-colors"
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
            <div className="bg-[#0d1e26]/90 rounded-xl border border-teal-800/50 p-4 space-y-3.5 shadow-inner">
              <div className="flex items-start gap-2.5 text-xs sm:text-sm text-slate-200 leading-relaxed">
                <Info className="w-4 h-4 text-cyan-400 flex-shrink-0 mt-0.5 drop-shadow-[0_0_6px_rgba(34,211,238,0.5)]" />
                <p>
                  各店舗を個別に切り替えることなく、担当店舗全体の数値をまとめて質問・ランキング化できます。
                  気になる質問をタップするか、下の入力欄から自由に質問してください。
                </p>
              </div>

              <div className="pt-1">
                <p className="text-xs font-bold text-emerald-300 mb-2.5 flex items-center gap-1.5">
                  <span className="text-emerald-400 drop-shadow-[0_0_6px_rgba(52,211,153,0.6)]">💡</span>
                  <span>よく使う質問（タップですぐに実行）:</span>
                </p>
                <div className="grid grid-cols-1 gap-2.5">
                  {QUICK_QUESTIONS.map(q => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => sendMessage(q)}
                      disabled={isSending}
                      className="flex items-center justify-between text-left px-4 py-3 rounded-xl border border-teal-800/60 bg-[#08151b] hover:bg-[#0d222c] hover:border-emerald-400/80 text-slate-200 font-medium text-xs sm:text-sm transition-all shadow-[0_2px_8px_rgba(0,0,0,0.3)] hover:shadow-[0_0_12px_rgba(52,211,153,0.15)] group disabled:opacity-50"
                    >
                      <span className="truncate">{q}</span>
                      <ArrowRight className="w-4 h-4 text-emerald-400 group-hover:translate-x-0.5 transition-transform flex-shrink-0 ml-2" />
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
                          ? 'bg-emerald-600 text-white rounded-tr-xs shadow-md font-medium border border-emerald-400/30'
                          : item.isError
                          ? 'bg-rose-950/70 text-rose-200 border border-rose-800/60 rounded-tl-xs'
                          : 'bg-[#0d1e26] text-slate-100 border border-teal-800/50 rounded-tl-xs shadow-[0_2px_10px_rgba(0,0,0,0.3)] font-medium'
                      }`}
                    >
                      <div className="whitespace-pre-wrap">{item.content}</div>

                      {/* SQL実行ログのアコーディオン */}
                      {item.queries && item.queries.length > 0 && (
                        <div className="mt-3 pt-2.5 border-t border-teal-900/50">
                          <button
                            type="button"
                            onClick={() => toggleSql(item.id)}
                            className="text-[11px] font-bold text-teal-300/70 hover:text-teal-200 flex items-center gap-1 transition-colors"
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
                                  className="bg-[#061015] border border-teal-900/60 text-slate-100 rounded-lg p-2.5 font-mono text-[11px] overflow-x-auto space-y-1"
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
                      <div className="bg-[#0a1820] rounded-xl border border-teal-800/50 overflow-hidden shadow-lg space-y-0">
                        {/* テーブルヘッダー操作部 */}
                        <div className="p-2.5 sm:p-3 bg-[#0d1e26] border-b border-teal-800/50 flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-1.5 text-xs font-bold text-teal-300">
                            <TableIcon className="w-3.5 h-3.5 text-cyan-400" />
                            <span>
                              集計結果: {item.table.totalRows.toLocaleString()} 件
                              {item.table.truncated && '（表示上限1000件）'}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => downloadExcel(item.id, item.table!, item.excelTitle)}
                            disabled={downloadingId === item.id}
                            className="inline-flex items-center gap-1 px-3 py-1.5 bg-gradient-to-r from-teal-500 to-emerald-600 hover:from-teal-400 hover:to-emerald-500 disabled:opacity-50 text-slate-950 font-black rounded-lg text-xs shadow-[0_0_12px_rgba(52,211,153,0.3)] transition-all"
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
                            <thead className="bg-[#0d1e26] text-emerald-300 font-bold sticky top-0 border-b border-teal-800/60 select-none">
                              <tr>
                                {item.table.columns.map((col, idx) => (
                                  <th key={idx} className="py-2.5 px-3.5 whitespace-nowrap">
                                    {col}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-teal-950/60 text-slate-200">
                              {item.table.rows.map((row, rIdx) => (
                                <tr key={rIdx} className="hover:bg-teal-950/40 transition-colors">
                                  {row.map((cell, cIdx) => (
                                    <td
                                      key={cIdx}
                                      className={`py-2 px-3.5 whitespace-nowrap ${
                                        typeof cell === 'number'
                                          ? 'text-right font-mono tabular-nums text-emerald-200'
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
                  <div className="bg-[#0d1e26] rounded-2xl rounded-tl-xs p-3.5 border border-teal-800/50 flex items-center gap-2 text-xs font-bold text-teal-300 shadow-md">
                    <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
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
              placeholder="質問を入力（例: 先月の店舗別ロス原価ランキング / ハード系の生地別ロス原価 / 先週の売上トップ20）"
              disabled={isSending}
              className="flex-1 bg-[#08151b] border border-teal-800/60 rounded-xl px-4 py-3 text-xs sm:text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-400 focus:ring-1 focus:ring-emerald-400 transition-colors shadow-inner disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={isSending || !input.trim()}
              className="inline-flex items-center justify-center gap-1.5 px-5 py-3 bg-gradient-to-r from-teal-400 to-emerald-400 hover:from-teal-300 hover:to-emerald-300 disabled:opacity-40 disabled:hover:from-teal-400 text-slate-950 rounded-xl text-xs sm:text-sm font-extrabold shadow-[0_0_15px_rgba(52,211,153,0.35)] transition-all flex-shrink-0"
            >
              {isSending ? (
                <Loader2 className="w-4 h-4 animate-spin text-slate-950" />
              ) : (
                <>
                  <Send className="w-4 h-4 text-slate-950" />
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

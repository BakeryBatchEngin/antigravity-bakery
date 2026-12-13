'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Camera,
  Save,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  Coffee,
  ShoppingBag,
  Eye,
  X,
  Edit3,
  Trash2,
  ChevronUp,
} from 'lucide-react';

export type SalesType = 'bakery' | 'cafe';

interface ReceiptMeta {
  id: number;
  sizeBytes: number;
  updatedAt: string;
}

interface SalesRecordDto {
  id: number;
  salesType: SalesType;
  netSales: number;
  taxAmount: number | null;
  grossSales: number | null;
  receiptDate: string | null;
  customerCount: number | null;
  cashSales: number | null;
  inputMethod: 'ocr' | 'manual' | 'ocr_edited';
  memo: string;
  updatedAt: string;
  receipt: ReceiptMeta | null;
}

interface CardFormState {
  netSales: string;
  taxAmount: string;
  receiptDate: string;
  customerCount: string;
  cashSales: string;
  memo: string;
  inputMethod: 'ocr' | 'manual' | 'ocr_edited';
  ocrDetected: boolean;
  ocrRawJson: any | null;
  pendingImageBase64: string | null;
  savedRecord: SalesRecordDto | null;
  warnings: string[];
  analyzing: boolean;
  saving: boolean;
  statusMsg: { type: 'success' | 'error'; text: string } | null;
  isDirty: boolean;
}

function createEmptyCardState(): CardFormState {
  return {
    netSales: '',
    taxAmount: '',
    receiptDate: '',
    customerCount: '',
    cashSales: '',
    memo: '',
    inputMethod: 'manual',
    ocrDetected: false,
    ocrRawJson: null,
    pendingImageBase64: null,
    savedRecord: null,
    warnings: [],
    analyzing: false,
    saving: false,
    statusMsg: null,
    isDirty: false,
  };
}

function recordToCardState(rec: SalesRecordDto | null): CardFormState {
  if (!rec) return createEmptyCardState();
  return {
    netSales: String(rec.netSales),
    taxAmount: rec.taxAmount !== null && rec.taxAmount !== undefined ? String(rec.taxAmount) : '',
    receiptDate: rec.receiptDate || '',
    customerCount: rec.customerCount !== null && rec.customerCount !== undefined ? String(rec.customerCount) : '',
    cashSales: rec.cashSales !== null && rec.cashSales !== undefined ? String(rec.cashSales) : '',
    memo: rec.memo || '',
    inputMethod: rec.inputMethod || 'manual',
    ocrDetected: rec.inputMethod === 'ocr' || rec.inputMethod === 'ocr_edited',
    ocrRawJson: null,
    pendingImageBase64: null,
    savedRecord: rec,
    warnings: [],
    analyzing: false,
    saving: false,
    statusMsg: null,
    isDirty: false,
  };
}

// 整数入力サニタイズ（全角数字も半角化し、数字のみ残す）
function sanitizeIntInput(raw: string): string {
  const half = raw.replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
  return half.replace(/[^0-9]/g, '');
}

// Canvasで長辺最大1280px・JPEG品質0.72へ圧縮
function compressReceiptImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('画像の読み込みに失敗しました。'));
    reader.onload = event => {
      const img = new Image();
      img.onerror = () => reject(new Error('画像データのデコードに失敗しました。'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const MAX_LONG_EDGE = 1280;
        let width = img.width;
        let height = img.height;

        if (width >= height && width > MAX_LONG_EDGE) {
          height = Math.round((height * MAX_LONG_EDGE) / width);
          width = MAX_LONG_EDGE;
        } else if (height > width && height > MAX_LONG_EDGE) {
          width = Math.round((width * MAX_LONG_EDGE) / height);
          height = MAX_LONG_EDGE;
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx?.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.72));
      };
      img.src = event.target?.result as string;
    };
    reader.readAsDataURL(file);
  });
}

// 純売上（税抜）＋消費税合計の自動合算値を算出
function calcGrossSales(netSalesStr: string, taxAmountStr: string): number | null {
  if (netSalesStr.trim() === '' && taxAmountStr.trim() === '') return null;
  const net = netSalesStr.trim() !== '' ? Number(netSalesStr) : 0;
  const tax = taxAmountStr.trim() !== '' ? Number(taxAmountStr) : 0;
  if (!Number.isFinite(net) || !Number.isFinite(tax)) return null;
  return net + tax;
}

interface DailySalesPanelProps {
  targetDate: string;
  isReadOnly: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}

export default function DailySalesPanel({ targetDate, isReadOnly, onDirtyChange }: DailySalesPanelProps) {
  const [loading, setLoading] = useState(true);
  const [hasCafe, setHasCafe] = useState(false);
  const [storeName, setStoreName] = useState('');
  const [bakery, setBakery] = useState<CardFormState>(() => createEmptyCardState());
  const [cafe, setCafe] = useState<CardFormState>(() => createEmptyCardState());

  // 初期状態は閉じておき、クリック（または撮影）するまで場所を取らない設計
  const [bakeryOpen, setBakeryOpen] = useState(false);
  const [cafeOpen, setCafeOpen] = useState(false);

  // 保存済みレシート拡大モーダル
  const [viewerModal, setViewerModal] = useState<{
    open: boolean;
    loading: boolean;
    title: string;
    imageBase64: string | null;
    error: string | null;
    metaText: string;
  }>({ open: false, loading: false, title: '', imageBase64: null, error: null, metaText: '' });

  const bakeryFileRef = useRef<HTMLInputElement>(null);
  const cafeFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    onDirtyChange?.(bakery.isDirty || (hasCafe && cafe.isDirty));
  }, [bakery.isDirty, cafe.isDirty, hasCafe, onDirtyChange]);

  const fetchDailySales = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/daily-sales?date=${targetDate}`);
      const data = await res.json();
      if (res.ok) {
        setHasCafe(Boolean(data.hasCafe));
        setStoreName(data.storeName || '');
        setBakery(recordToCardState(data.bakery || null));
        setCafe(recordToCardState(data.cafe || null));
      }
    } catch (e) {
      console.error('Failed to fetch daily sales:', e);
    } finally {
      setLoading(false);
    }
  }, [targetDate]);

  useEffect(() => {
    // 日付切替時は閉じた状態に戻してから読み込む
    setBakeryOpen(false);
    setCafeOpen(false);
    fetchDailySales();
  }, [fetchDailySales]);

  // 指定カードの状態更新ヘルパー
  const updateCard = (type: SalesType, updater: (prev: CardFormState) => CardFormState) => {
    if (type === 'bakery') setBakery(updater);
    else setCafe(updater);
  };

  const setOpenFor = (type: SalesType, open: boolean) => {
    if (type === 'bakery') setBakeryOpen(open);
    else setCafeOpen(open);
  };

  // レシート画像撮影・AI解析（撮影したら自動的にパネルを開いて確認・保存できるようにする）
  const handleFileChange = async (type: SalesType, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || isReadOnly) return;
    e.target.value = '';

    setOpenFor(type, true);
    updateCard(type, prev => ({
      ...prev,
      analyzing: true,
      statusMsg: null,
      warnings: [],
    }));

    try {
      const compressed = await compressReceiptImage(file);
      updateCard(type, prev => ({
        ...prev,
        pendingImageBase64: compressed,
        isDirty: true,
      }));

      const res = await fetch('/api/vision/read-receipt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: compressed,
          targetDate,
          salesType: type,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'レシートのAI読み取りに失敗しました');
      }

      const r = data.result || {};
      const warnings: string[] = Array.isArray(data.warnings) ? data.warnings : [];

      updateCard(type, prev => ({
        ...prev,
        netSales: r.netSales !== null && r.netSales !== undefined ? String(r.netSales) : prev.netSales,
        taxAmount: r.taxAmount !== null && r.taxAmount !== undefined ? String(r.taxAmount) : prev.taxAmount,
        receiptDate: r.receiptDate || prev.receiptDate,
        customerCount:
          r.customerCount !== null && r.customerCount !== undefined ? String(r.customerCount) : prev.customerCount,
        cashSales: r.cashSales !== null && r.cashSales !== undefined ? String(r.cashSales) : prev.cashSales,
        inputMethod: 'ocr',
        ocrDetected: true,
        ocrRawJson: r,
        warnings,
        statusMsg:
          r.netSales !== null && r.netSales !== undefined
            ? {
                type: 'success',
                text: `AIが純売上（税抜）¥${Number(r.netSales).toLocaleString()} を読み取りました！内容を確認して保存ボタンを押してください。`,
              }
            : {
                type: 'error',
                text: '税抜金額を読み取れませんでした。写真を確認して手入力で補完してください。',
              },
        isDirty: true,
      }));
    } catch (err: any) {
      updateCard(type, prev => ({
        ...prev,
        statusMsg: {
          type: 'error',
          text: err.message || '読み取り中にエラーが発生しました。手入力で金額をご入力ください。',
        },
      }));
    } finally {
      updateCard(type, prev => ({ ...prev, analyzing: false }));
    }
  };

  // 保存処理
  const handleSave = async (type: SalesType) => {
    if (isReadOnly) return;
    const state = type === 'bakery' ? bakery : cafe;

    if (state.netSales.trim() === '') {
      updateCard(type, prev => ({
        ...prev,
        statusMsg: { type: 'error', text: '純売上（税抜）の金額を入力してください。' },
      }));
      return;
    }

    const netVal = Number(state.netSales);
    const taxVal = state.taxAmount.trim() !== '' ? Number(state.taxAmount) : null;
    const grossVal = netVal + (taxVal ?? 0);
    const custVal = state.customerCount.trim() !== '' ? Number(state.customerCount) : null;
    const cashVal = state.cashSales.trim() !== '' ? Number(state.cashSales) : null;

    updateCard(type, prev => ({ ...prev, saving: true, statusMsg: null }));

    try {
      const res = await fetch('/api/daily-sales', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetDate,
          salesType: type,
          netSales: netVal,
          taxAmount: taxVal,
          grossSales: grossVal,
          receiptDate: state.receiptDate || null,
          customerCount: custVal,
          cashSales: cashVal,
          inputMethod: state.inputMethod,
          memo: state.memo,
          imageBase64: state.pendingImageBase64,
          ocrRawJson: state.ocrRawJson,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '実売上の保存に失敗しました');

      await fetchDailySales();
      updateCard(type, prev => ({
        ...prev,
        statusMsg: {
          type: 'success',
          text: `${type === 'bakery' ? 'パン実売上' : 'カフェ実売上'}（¥${netVal.toLocaleString()}）を保存しました！`,
        },
      }));
    } catch (err: any) {
      updateCard(type, prev => ({
        ...prev,
        statusMsg: { type: 'error', text: err.message || '保存に失敗しました' },
      }));
    } finally {
      updateCard(type, prev => ({ ...prev, saving: false }));
    }
  };

  // 削除処理（誤入力リセット用）
  const handleDelete = async (type: SalesType) => {
    if (isReadOnly) return;
    const label = type === 'bakery' ? 'パン実売上' : 'カフェ実売上';
    if (!window.confirm(`${targetDate} の「${label}」の記録とレシート画像を削除しますか？`)) return;

    updateCard(type, prev => ({ ...prev, saving: true, statusMsg: null }));
    try {
      const res = await fetch(`/api/daily-sales?date=${targetDate}&salesType=${type}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '削除に失敗しました');
      await fetchDailySales();
    } catch (err: any) {
      updateCard(type, prev => ({
        ...prev,
        saving: false,
        statusMsg: { type: 'error', text: err.message || '削除に失敗しました' },
      }));
    }
  };

  // 保存済みレシート拡大表示（または手元の未保存プレビュー表示）
  const openReceiptViewer = async (type: SalesType, state: CardFormState) => {
    const label = type === 'bakery' ? 'パン売上レシート' : 'カフェ売上レシート';

    if (state.pendingImageBase64) {
      setViewerModal({
        open: true,
        loading: false,
        title: `${targetDate} ${label}（未保存プレビュー）`,
        imageBase64: state.pendingImageBase64,
        error: null,
        metaText: '※まだ保存されていません。保存ボタンを押すとDBに永続保存されます。',
      });
      return;
    }

    const receiptId = state.savedRecord?.receipt?.id;
    if (!receiptId) return;

    setViewerModal({
      open: true,
      loading: true,
      title: `${storeName ? `${storeName} / ` : ''}${targetDate} ${label}`,
      imageBase64: null,
      error: null,
      metaText: '',
    });

    try {
      const res = await fetch(`/api/daily-sales/receipt?id=${receiptId}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'レシート画像の読み込みに失敗しました');

      const kb = data.sizeBytes ? Math.round(data.sizeBytes / 1024) : 0;
      setViewerModal({
        open: true,
        loading: false,
        title: `${data.storeName || storeName} / ${data.targetDate} ${label}`,
        imageBase64: data.imageBase64,
        error: null,
        metaText: `保存サイズ: 約${kb} KB`,
      });
    } catch (err: any) {
      setViewerModal(prev => ({
        ...prev,
        loading: false,
        error: err.message || '画像の取得に失敗しました',
      }));
    }
  };

  // 数値変更ハンドラ（OCR後に手修正された場合は 'ocr_edited' に切り替え）
  const handleNumberFieldChange = (
    type: SalesType,
    field: 'netSales' | 'taxAmount' | 'customerCount' | 'cashSales',
    raw: string
  ) => {
    if (isReadOnly) return;
    const sanitized = sanitizeIntInput(raw);
    updateCard(type, prev => ({
      ...prev,
      [field]: sanitized,
      inputMethod: prev.ocrDetected || prev.savedRecord?.inputMethod === 'ocr' ? 'ocr_edited' : prev.inputMethod,
      isDirty: true,
      statusMsg: null,
    }));
  };

  const renderCard = (type: SalesType, state: CardFormState, isOpen: boolean) => {
    const isCafe = type === 'cafe';
    const fileRef = isCafe ? cafeFileRef : bakeryFileRef;
    const cameraButtonLabel = isCafe ? 'カフェ精算レシートを撮影して読取' : '日計精算レシート撮影';

    const accentBorder = isCafe ? 'border-amber-300' : 'border-emerald-300';
    const headerBg = isCafe ? 'bg-amber-50/80 border-amber-200' : 'bg-emerald-50/80 border-emerald-200';
    const hasSaved = Boolean(state.savedRecord);
    const hasReceipt = Boolean(state.pendingImageBase64 || state.savedRecord?.receipt);
    const autoGrossSales = calcGrossSales(state.netSales, state.taxAmount);

    return (
      <div className={`bg-white rounded-2xl border-2 ${accentBorder} shadow-sm overflow-hidden`}>
        {/* hidden file input（閉じた状態でもカメラボタンから直接起動できるよう常設） */}
        {!isReadOnly && (
          <input
            type="file"
            accept="image/*"
            capture="environment"
            ref={fileRef}
            className="hidden"
            onChange={e => handleFileChange(type, e)}
          />
        )}

        {/* ===== 折りたたみ時（初期状態：邪魔にならないコンパクト表示） ===== */}
        {!isOpen ? (
          <div className="p-3 sm:p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                {isCafe ? (
                  <Coffee className="w-4 h-4 text-amber-700 flex-shrink-0" />
                ) : (
                  <ShoppingBag className="w-4 h-4 text-emerald-700 flex-shrink-0" />
                )}
                <span className="text-sm font-black text-gray-900">
                  {isCafe ? 'カフェ実売上（税抜）' : 'パン実売上（税抜）'}
                </span>
                {hasSaved ? (
                  <span className="text-xs font-black px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 tabular-nums">
                    ✓ ¥{state.savedRecord!.netSales.toLocaleString()}
                  </span>
                ) : (
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                    未入力
                  </span>
                )}
                {state.isDirty && (
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-200 text-amber-950">
                    ● 未保存
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                {hasReceipt && (
                  <button
                    type="button"
                    onClick={() => openReceiptViewer(type, state)}
                    className="px-2.5 py-1.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-bold flex items-center gap-1 shadow-2xs"
                  >
                    <Eye className="w-3.5 h-3.5 text-blue-600" />
                    <span>レシート確認</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setOpenFor(type, true)}
                  className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-800 text-xs font-bold flex items-center gap-1 transition-colors"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>{isReadOnly ? '詳細を見る' : '手入力・詳細'}</span>
                </button>
              </div>
            </div>

            {/* カメラ撮影ボタン（パン・カフェともに統一の青色） */}
            {!isReadOnly && (
              <button
                type="button"
                disabled={state.analyzing || state.saving}
                onClick={() => fileRef.current?.click()}
                className="w-full py-2.5 px-4 rounded-xl font-bold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 flex items-center justify-center gap-2 shadow transition-colors text-sm sm:text-base"
              >
                {state.analyzing ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" />
                    <span>AIがレシートを読取中...</span>
                  </>
                ) : (
                  <>
                    <Camera className="w-5 h-5" />
                    <span>{cameraButtonLabel}</span>
                  </>
                )}
              </button>
            )}
          </div>
        ) : (
          /* ===== 展開時（入力フォーム＆詳細項目常時表示） ===== */
          <>
            {/* カードヘッダー */}
            <div className={`px-4 py-3 border-b ${headerBg} flex items-center justify-between gap-2 flex-wrap`}>
              <div className="flex items-center gap-2">
                {isCafe ? (
                  <Coffee className="w-5 h-5 text-amber-700 flex-shrink-0" />
                ) : (
                  <ShoppingBag className="w-5 h-5 text-emerald-700 flex-shrink-0" />
                )}
                <div>
                  <h2 className="text-sm sm:text-base font-black text-gray-900 flex items-center gap-2 flex-wrap">
                    <span>{isCafe ? 'カフェ実売上（税抜）' : 'パン実売上（税抜）'}</span>
                    {hasSaved ? (
                      <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-600 text-white">
                        ✓ 登録済み
                      </span>
                    ) : (
                      <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700">
                        未入力
                      </span>
                    )}
                    {state.isDirty && (
                      <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-200 text-amber-950">
                        ● 未保存の変更あり
                      </span>
                    )}
                  </h2>
                  <p className="text-[11px] text-gray-600 mt-0.5">
                    {isCafe
                      ? '※カフェ売上はロス率の計算には含まれません（全店一覧でのみ合算表示されます）'
                      : '※ロス率・ロス原価率・試食率の計算基準になる1日のパン売上（税抜）です'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {hasReceipt && (
                  <button
                    type="button"
                    onClick={() => openReceiptViewer(type, state)}
                    className="px-3 py-1.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-bold flex items-center gap-1.5 shadow-2xs transition-colors"
                  >
                    <Eye className="w-3.5 h-3.5 text-blue-600" />
                    <span>{state.pendingImageBase64 ? '撮影写真を確認' : '保存済みレシートを見る'}</span>
                  </button>
                )}
                {!isReadOnly && hasSaved && (
                  <button
                    type="button"
                    onClick={() => handleDelete(type)}
                    disabled={state.saving || state.analyzing}
                    className="p-1.5 rounded-lg text-rose-500 hover:text-rose-700 hover:bg-rose-50 transition-colors"
                    title="この日の実売上データを削除"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setOpenFor(type, false)}
                  className="px-2.5 py-1.5 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-xs font-bold flex items-center gap-1"
                  title="閉じる"
                >
                  <ChevronUp className="w-4 h-4" />
                  <span>閉じる</span>
                </button>
              </div>
            </div>

            {/* カード本体 */}
            <div className="p-4 space-y-3.5">
              {/* 1. カメラ撮影ボタン（パン・カフェともに統一の青色） */}
              {!isReadOnly && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={state.analyzing || state.saving}
                    onClick={() => fileRef.current?.click()}
                    className="w-full py-3 px-4 rounded-xl font-bold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 flex items-center justify-center gap-2 shadow transition-colors text-sm sm:text-base"
                  >
                    {state.analyzing ? (
                      <>
                        <Loader2 className="w-5 h-5 animate-spin" />
                        <span>AIがレシートを読取中...</span>
                      </>
                    ) : (
                      <>
                        <Camera className="w-5 h-5" />
                        <span>{cameraButtonLabel}</span>
                      </>
                    )}
                  </button>

                  <div className="flex items-center justify-center sm:justify-start gap-2 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
                    <Edit3 className="w-4 h-4 text-slate-500 flex-shrink-0" />
                    <span>レシートが出ない場合は下の入力欄へ直接手入力して保存できます</span>
                  </div>
                </div>
              )}

              {/* 2. 金額入力（純売上・消費税合計・総売上計（税込）自動合算） */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {/* 純売上（税抜） */}
                <div
                  className={`rounded-xl border-2 p-3 ${
                    isCafe ? 'bg-amber-50/40 border-amber-200' : 'bg-emerald-50/40 border-emerald-200'
                  }`}
                >
                  <label className="block text-xs font-extrabold text-gray-700 mb-1">
                    純売上（税抜） <span className="text-rose-600">*</span>
                  </label>
                  {isReadOnly ? (
                    <p className="text-2xl font-black text-gray-900 tabular-nums">
                      {state.netSales ? `¥${Number(state.netSales).toLocaleString()}` : '未入力'}
                    </p>
                  ) : (
                    <div className="flex items-center bg-white border border-gray-300 rounded-lg px-2.5 h-12 focus-within:ring-2 focus-within:ring-emerald-500">
                      <span className="text-gray-500 font-bold mr-1">¥</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        placeholder="0"
                        value={state.netSales}
                        onChange={e => handleNumberFieldChange(type, 'netSales', e.target.value)}
                        className="w-full text-2xl font-black text-gray-900 bg-transparent outline-none tabular-nums text-right"
                      />
                    </div>
                  )}
                </div>

                {/* 消費税合計 */}
                <div className="rounded-xl border border-gray-200 bg-slate-50/60 p-3">
                  <label className="block text-xs font-bold text-gray-700 mb-1">消費税合計</label>
                  {isReadOnly ? (
                    <p className="text-xl font-bold text-gray-800 tabular-nums">
                      {state.taxAmount ? `¥${Number(state.taxAmount).toLocaleString()}` : '-'}
                    </p>
                  ) : (
                    <div className="flex items-center bg-white border border-gray-300 rounded-lg px-2.5 h-12 focus-within:ring-2 focus-within:ring-emerald-500">
                      <span className="text-gray-400 font-bold mr-1">¥</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        placeholder="0"
                        value={state.taxAmount}
                        onChange={e => handleNumberFieldChange(type, 'taxAmount', e.target.value)}
                        className="w-full text-xl font-bold text-gray-800 bg-transparent outline-none tabular-nums text-right"
                      />
                    </div>
                  )}
                </div>

                {/* 総売上計（税込）：純売上＋消費税合計を自動合算表示 */}
                <div className="rounded-xl border border-gray-200 bg-slate-100/80 p-3 flex flex-col justify-between">
                  <label className="block text-xs font-bold text-gray-700 mb-1">
                    総売上計（税込）
                    <span className="ml-1.5 text-[10px] font-semibold text-slate-500">自動合算</span>
                  </label>
                  <div className="h-12 flex items-center justify-end px-2.5 rounded-lg bg-slate-50 border border-slate-200">
                    <span className="text-xl font-black text-slate-900 tabular-nums">
                      {autoGrossSales !== null ? `¥${autoGrossSales.toLocaleString()}` : '-'}
                    </span>
                  </div>
                </div>
              </div>

              {/* 3. 詳細項目（常時表示：客数・現金売上高（任意）・コメント） */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
                <div>
                  <label className="block font-bold text-gray-700 mb-1">客数</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    readOnly={isReadOnly}
                    placeholder="例: 194"
                    value={state.customerCount}
                    onChange={e => handleNumberFieldChange(type, 'customerCount', e.target.value)}
                    className="w-full px-2.5 py-2 bg-white border border-gray-300 rounded-lg font-bold text-gray-900 text-right tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label className="block font-bold text-gray-700 mb-1">現金売上高（任意）</label>
                  <div className="flex items-center bg-white border border-gray-300 rounded-lg px-2.5 focus-within:ring-2 focus-within:ring-emerald-500">
                    <span className="text-gray-400 font-bold mr-1">¥</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      readOnly={isReadOnly}
                      placeholder="例: 79132"
                      value={state.cashSales}
                      onChange={e => handleNumberFieldChange(type, 'cashSales', e.target.value)}
                      className="w-full py-2 bg-transparent font-bold text-gray-900 text-right tabular-nums outline-none"
                    />
                  </div>
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-bold text-gray-700 mb-1">コメント</label>
                  <input
                    type="text"
                    readOnly={isReadOnly}
                    placeholder="例: イベント出店で一時増加 等"
                    value={state.memo}
                    onChange={e =>
                      !isReadOnly &&
                      updateCard(type, prev => ({ ...prev, memo: e.target.value.slice(0, 500), isDirty: true }))
                    }
                    className="w-full px-2.5 py-2 bg-white border border-gray-300 rounded-lg text-gray-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              {/* 4. OCR警告（日付ズレ・検算ズレ等） */}
              {state.warnings.length > 0 && (
                <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 space-y-1">
                  {state.warnings.map((w, idx) => (
                    <div key={idx} className="flex items-start gap-2 text-xs font-bold text-amber-900">
                      <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* 5. ステータスメッセージ */}
              {state.statusMsg && (
                <div
                  className={`p-3 rounded-xl flex items-start gap-2 text-xs sm:text-sm font-bold ${
                    state.statusMsg.type === 'error'
                      ? 'bg-red-50 text-red-700 border border-red-200'
                      : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                  }`}
                >
                  {state.statusMsg.type === 'error' ? (
                    <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5 text-red-600" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5 text-emerald-600" />
                  )}
                  <span>{state.statusMsg.text}</span>
                </div>
              )}

              {/* 6. 保存ボタン（パン・カフェともに通常は緑、未保存時はオレンジで統一） */}
              {!isReadOnly && (
                <div className="flex items-center justify-between gap-3 pt-1">
                  <div className="text-[11px] text-gray-500">
                    {state.savedRecord ? (
                      <span>
                        入力方式:{' '}
                        <strong className="text-gray-700">
                          {state.savedRecord.inputMethod === 'ocr'
                            ? 'AIレシート読取'
                            : state.savedRecord.inputMethod === 'ocr_edited'
                            ? 'AI読取＋手修正'
                            : '手入力'}
                        </strong>
                        {state.savedRecord.receipt &&
                          `（写真保存済み: 約${Math.round(state.savedRecord.receipt.sizeBytes / 1024)}KB）`}
                      </span>
                    ) : (
                      <span>入力後に保存を押すと即座に実績解析へ反映されます</span>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={state.saving || state.analyzing || state.netSales.trim() === ''}
                    onClick={() => handleSave(type)}
                    className={`px-5 py-2.5 rounded-xl font-bold text-sm text-white flex items-center gap-1.5 shadow transition-colors disabled:opacity-40 ${
                      state.isDirty
                        ? 'bg-amber-600 hover:bg-amber-700 ring-2 ring-amber-300'
                        : 'bg-emerald-600 hover:bg-emerald-700'
                    }`}
                  >
                    {state.saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    <span>{state.saving ? '保存中...' : `${isCafe ? 'カフェ' : 'パン'}実売上を保存`}</span>
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    );
  };

  if (loading) {
    return (
      <div className="bg-white rounded-2xl border p-3 flex items-center justify-center gap-2 text-xs text-gray-500">
        <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
        <span>実売上データを読み込み中...</span>
      </div>
    );
  }

  return (
    <section className="space-y-2.5">
      {renderCard('bakery', bakery, bakeryOpen)}
      {hasCafe && renderCard('cafe', cafe, cafeOpen)}

      {/* レシート画像拡大モーダル */}
      {viewerModal.open && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6"
          onClick={() => setViewerModal(prev => ({ ...prev, open: false }))}
        >
          <div
            className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden shadow-2xl"
            onClick={e => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b flex items-center justify-between bg-slate-50">
              <div>
                <h3 className="font-bold text-gray-900 text-sm sm:text-base">{viewerModal.title}</h3>
                {viewerModal.metaText && <p className="text-[11px] text-gray-500">{viewerModal.metaText}</p>}
              </div>
              <button
                type="button"
                onClick={() => setViewerModal(prev => ({ ...prev, open: false }))}
                className="p-1.5 rounded-lg text-gray-500 hover:text-gray-800 hover:bg-gray-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 overflow-y-auto flex-1 flex items-center justify-center bg-slate-900/5">
              {viewerModal.loading ? (
                <div className="py-12 flex flex-col items-center gap-2 text-gray-500">
                  <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
                  <span className="text-xs font-bold">レシート画像を読み込み中...</span>
                </div>
              ) : viewerModal.error ? (
                <div className="py-8 text-red-600 text-sm font-bold">{viewerModal.error}</div>
              ) : viewerModal.imageBase64 ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={viewerModal.imageBase64}
                  alt={viewerModal.title}
                  className="max-w-full h-auto rounded-lg shadow border"
                />
              ) : null}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

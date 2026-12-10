'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Camera, Save, Loader2, AlertCircle, MessageSquare, X, PlusCircle, RefreshCw, Sparkles } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { getCategoryStyle, createCategoryComparator } from '@/lib/productCategories';
import { addQuarterQty, formatQty, normalizeQuarterQty, stepDownWhole } from '@/lib/quantityUtils';

interface Product {
  product_code: string;
  product_name: string;
}

interface WasteRecord {
  productCode: string;
  productName: string;
  orderQuantity: number;
  wasteCount: number;
  soldOutTime: string;
  comment?: string;
  deliveryDiff?: number; // 納品差異（発注数との差分。例: -20）
  sampleCount?: number; // 試食で使用した数
  category?: string; // 大カテゴリー
  subCategory?: string; // 中カテゴリー（生地の種類）
}

interface AiDetectedItem {
  product_code: string;
  product_name: string;
  count: number;
}

// 押しっぱなし（長押し）で連続実行するボタン
interface RepeatButtonProps {
  onAction: () => void;
  className?: string;
  children: React.ReactNode;
  disabled?: boolean;
  ariaLabel?: string;
}

// 変更比較用の正規化シリアライズ関数（未定義値や不要プロパティの差異を排除）
function serializeRecords(recs: WasteRecord[]): string {
  return JSON.stringify(
    recs.map(r => ({
      c: r.productCode,
      w: normalizeQuarterQty(r.wasteCount),
      t: String(r.soldOutTime || ''),
      m: String(r.comment || '').trim(),
      d: normalizeQuarterQty(r.deliveryDiff, { allowNegative: true }),
      s: normalizeQuarterQty(r.sampleCount),
    }))
  );
}

const RepeatButton: React.FC<RepeatButtonProps> = ({ onAction, className, children, disabled, ariaLabel }) => {
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const intervalRef = useRef<NodeJS.Timeout | null>(null);

  const stop = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (intervalRef.current) clearInterval(intervalRef.current);
    timerRef.current = null;
    intervalRef.current = null;
  };

  const start = (e: React.PointerEvent) => {
    if (disabled) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    stop();
    onAction(); // 初回発火

    // 300ms長押し後に 80ms ごとに高速リピート
    timerRef.current = setTimeout(() => {
      intervalRef.current = setInterval(() => {
        onAction();
      }, 80);
    }, 300);
  };

  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={ariaLabel}
      onPointerDown={start}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onContextMenu={e => e.preventDefault()}
      className={`select-none touch-manipulation active:scale-95 transition-transform disabled:opacity-30 disabled:pointer-events-none ${className || ''}`}
    >
      {children}
    </button>
  );
};

export default function WasteCountPage() {
  const { user } = useAuth();
  const isReadOnly = user?.role === 'hq_loss_viewer';

  const [products, setProducts] = useState<Product[]>([]);
  const [records, setRecords] = useState<WasteRecord[]>([]);
  const [targetDate, setTargetDate] = useState<string>(() => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  });

  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [captureMode, setCaptureMode] = useState<'overwrite' | 'add'>('overwrite');
  const [aiDetectedCodes, setAiDetectedCodes] = useState<Set<string>>(new Set());
  const [lastAiDetections, setLastAiDetections] = useState<AiDetectedItem[]>([]);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isLoadingTargets, setIsLoadingTargets] = useState(true);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // コメント入力モーダル用の状態（商品コード基準で安全に管理）
  const [commentModalCode, setCommentModalCode] = useState<string | null>(null);
  const [tempComment, setTempComment] = useState<string>('');

  // 完売時間入力モーダル用の状態（商品コード基準で安全に管理）
  const [timeModalCode, setTimeModalCode] = useState<string | null>(null);
  const [tempTime, setTempTime] = useState<string>('');

  // 試食数入力モーダル用の状態（商品コード基準で安全に管理）
  const [sampleModalCode, setSampleModalCode] = useState<string | null>(null);
  const [tempSampleCount, setTempSampleCount] = useState<number>(0);
  const [tempSampleInput, setTempSampleInput] = useState<string>('0');

  // ロス数直接入力中の文字列ドラフト（小数点入力途中 "1." が消えないように保持）
  const [wasteInputDrafts, setWasteInputDrafts] = useState<Record<string, string>>({});

  const fileInputRef = useRef<HTMLInputElement>(null);

  // 保存済み状態のスナップショット（stateで管理し、保存完了時に確実に再レンダリングして未保存バッジを消す）
  const [savedSnapshot, setSavedSnapshot] = useState<string>('');

  // 未保存の変更があるかどうか判定
  const isDirty = useMemo(() => {
    if (!savedSnapshot || records.length === 0) return false;
    return serializeRecords(records) !== savedSnapshot;
  }, [records, savedSnapshot]);

  // 未保存時のページ離脱防止（ブラウザ戻る・タブ閉じ・リンククリック）
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };

    const handleDocumentClick = (e: MouseEvent) => {
      if (!isDirty) return;

      const target = e.target as HTMLElement | null;
      const anchor = target?.closest('a');
      if (!anchor) return;

      const href = anchor.getAttribute('href');
      if (href && !href.startsWith('#') && !href.startsWith('javascript:')) {
        const currentPath = window.location.pathname;
        if (href !== currentPath) {
          const ok = window.confirm(
            '【警告】まだ保存ボタンを押していません！\n\nこのページを離れると、入力・変更した内容がすべて失われます。\n\n本当に移動しますか？'
          );
          if (!ok) {
            e.preventDefault();
            e.stopPropagation();
          }
        }
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('click', handleDocumentClick, true);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('click', handleDocumentClick, true);
    };
  }, [isDirty]);

  // 日付変更時の未保存確認
  const handleDateChange = (newDate: string) => {
    if (newDate === targetDate) return;
    if (isDirty) {
      const ok = window.confirm(
        '【警告】まだ保存ボタンを押していません！\n\n日付を変更すると、現在入力中の内容が失われます。\n\n日付を変更してもよろしいですか？'
      );
      if (!ok) return;
    }
    setTargetDate(newDate);
  };

  // 表示日を1日単位で前後に遷移（タイムゾーンによる日付ズレを防ぐためUTC年月日で計算）
  const shiftDate = (offsetDays: number) => {
    const [y, m, d] = targetDate.split('-').map(Number);
    if (!y || !m || !d) return;
    const next = new Date(Date.UTC(y, m - 1, d + offsetDays));
    const nextStr = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
    handleDateChange(nextStr);
  };

  useEffect(() => {
    // 日付変更時はプレビューやAI検出バッジ、保存スナップショット、入力ドラフトをクリア
    setImagePreview(null);
    setAiDetectedCodes(new Set());
    setLastAiDetections([]);
    setMessage(null);
    setSavedSnapshot('');
    setWasteInputDrafts({});

    const fetchTargets = async () => {
      setIsLoadingTargets(true);
      try {
        const res = await fetch(`/api/waste/targets?date=${targetDate}`);
        const data = await res.json();
        if (res.ok) {
          // 企業ごとのカテゴリー定義順（大カテゴリー → 中カテゴリー → 商品コード順）で整列
          const comparator = createCategoryComparator(
            Array.isArray(data.categoryGroups) && data.categoryGroups.length > 0 ? data.categoryGroups : undefined
          );
          const loaded: WasteRecord[] = [...(data.records || [])].sort(comparator);
          setRecords(loaded);
          setSavedSnapshot(serializeRecords(loaded));
          setProducts(loaded.map((r: any) => ({
            product_code: r.productCode,
            product_name: r.productName
          })));
        } else {
          setMessage({ type: 'error', text: data.error || 'データの取得に失敗しました' });
        }
      } catch (err) {
        console.error(err);
      } finally {
        setIsLoadingTargets(false);
      }
    };
    fetchTargets();
  }, [targetDate]);

  // カメラ起動トリガー（上書きモード or 追加合算モード）
  const triggerCamera = (mode: 'overwrite' | 'add') => {
    if (isReadOnly) return;
    setCaptureMode(mode);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  // 画像選択＆AI解析（1024px・品質0.75で高速送信＆認識を両立）
  const handleImageCapture = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setMessage(null);
    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const MAX_WIDTH = 1024;
        let width = img.width;
        let height = img.height;

        if (width > MAX_WIDTH) {
          height = Math.round((height * MAX_WIDTH) / width);
          width = MAX_WIDTH;
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx?.drawImage(img, 0, 0, width, height);

        const compressedBase64 = canvas.toDataURL('image/jpeg', 0.75);
        setImagePreview(compressedBase64);
        analyzeImage(compressedBase64, captureMode);
      };
      img.src = event.target?.result as string;
    };
    reader.readAsDataURL(file);
  };

  const analyzeImage = async (base64Data: string, mode: 'overwrite' | 'add') => {
    setIsAnalyzing(true);
    try {
      const res = await fetch('/api/vision/count-waste', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: base64Data,
          products: products
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '解析に失敗しました');

      const aiResults: AiDetectedItem[] = data.result || [];
      setLastAiDetections(aiResults);

      if (aiResults.length === 0) {
        setMessage({
          type: 'error',
          text: '写真から対象リストのパンを認識できませんでした。もう少し棚に近づいて撮影するか、手動で入力してください。'
        });
        return;
      }

      const detectedSet = new Set<string>(mode === 'add' ? Array.from(aiDetectedCodes) : []);
      aiResults.forEach(item => detectedSet.add(item.product_code));
      setAiDetectedCodes(detectedSet);

      setWasteInputDrafts({});
      setRecords(prev => prev.map(record => {
        const found = aiResults.find(r => r.product_code === record.productCode);
        if (found) {
          const nextCount = mode === 'add'
            ? addQuarterQty(record.wasteCount, found.count, { allowNegative: false })
            : normalizeQuarterQty(found.count);
          return { ...record, wasteCount: nextCount };
        }
        return record;
      }));

      const totalCounted = aiResults.reduce((sum, item) => sum + item.count, 0);
      setMessage({
        type: 'success',
        text: mode === 'add'
          ? `AIが ${aiResults.length} 種類（計 ${totalCounted} 個）を認識し、現在のロス数に加算しました！`
          : `AIが ${aiResults.length} 種類（計 ${totalCounted} 個）を認識し、ロス数に自動入力しました！`
      });
    } catch (error: any) {
      console.error(error);
      setMessage({ type: 'error', text: error.message });
    } finally {
      setIsAnalyzing(false);
    }
  };

  // 最終入荷数（展開数 = オーダー数 + 納品差異、0以上）を計算するヘルパー
  const getActualDeliveryQty = (rec: WasteRecord): number => {
    return Math.max(0, addQuarterQty(rec.orderQuantity, rec.deliveryDiff || 0, { allowNegative: true }));
  };

  // ロス数＋試食数が最終入荷数を超過している商品リスト（納品差異減算・AI認識後の超過を検知）
  const overLimitRecords = useMemo(() => {
    return records.filter(r => {
      const actualDelivery = getActualDeliveryQty(r);
      const totalUsed = addQuarterQty(r.wasteCount, r.sampleCount || 0, { allowNegative: false });
      return totalUsed > actualDelivery;
    });
  }, [records]);

  // 試食モーダル対象商品の残り入力可能上限（最終入荷数 − ロス数）
  const sampleModalTarget = useMemo(
    () => (sampleModalCode !== null ? records.find(r => r.productCode === sampleModalCode) || null : null),
    [records, sampleModalCode]
  );
  const sampleModalActualDelivery = sampleModalTarget ? getActualDeliveryQty(sampleModalTarget) : 0;
  const sampleModalMaxSample = sampleModalTarget
    ? Math.max(0, addQuarterQty(sampleModalActualDelivery, -normalizeQuarterQty(sampleModalTarget.wasteCount), { allowNegative: true }))
    : 0;

  // レコードの更新（商品コード基準で更新し、並び順変更時の誤編集を防止）
  const handleRecordChange = (productCode: string, field: keyof WasteRecord, value: any) => {
    if (isReadOnly) return;
    setRecords(prev =>
      prev.map(rec => (rec.productCode === productCode ? { ...rec, [field]: value } : rec))
    );
  };

  // 指定商品のロス入力ドラフトをクリア
  const clearWasteDraft = (productCode: string) => {
    setWasteInputDrafts(prev => {
      if (!(productCode in prev)) return prev;
      const next = { ...prev };
      delete next[productCode];
      return next;
    });
  };

  // ロス数の加算（[＋]: +1、[1/4]: +0.25。上限「最終入荷数 − 試食数」でピタッと止める）
  const adjustWasteCount = (productCode: string, delta: number) => {
    if (isReadOnly) return;
    clearWasteDraft(productCode);
    setRecords(prev =>
      prev.map(rec => {
        if (rec.productCode !== productCode) return rec;
        const actualDelivery = getActualDeliveryQty(rec);
        const maxWaste = Math.max(0, addQuarterQty(actualDelivery, -normalizeQuarterQty(rec.sampleCount), { allowNegative: true }));
        const next = Math.min(maxWaste, addQuarterQty(rec.wasteCount, delta, { allowNegative: false }));
        return { ...rec, wasteCount: normalizeQuarterQty(next) };
      })
    );
  };

  // 【案A】ロス数の減算（[ー]：小数端数があれば直下の整数へ繰り下げ、整数なら -1。現在超過状態でも常に減算可能）
  const stepDownWasteCount = (productCode: string) => {
    if (isReadOnly) return;
    clearWasteDraft(productCode);
    setRecords(prev =>
      prev.map(rec => {
        if (rec.productCode !== productCode) return rec;
        return { ...rec, wasteCount: stepDownWhole(rec.wasteCount, 0) };
      })
    );
  };

  // ロス数の直接数値入力（0.25単位へ正規化＆上限自動制限）
  const setWasteCountClamped = (productCode: string, nextVal: number) => {
    if (isReadOnly) return;
    setRecords(prev =>
      prev.map(rec => {
        if (rec.productCode !== productCode) return rec;
        const actualDelivery = getActualDeliveryQty(rec);
        const maxWaste = Math.max(0, addQuarterQty(actualDelivery, -normalizeQuarterQty(rec.sampleCount), { allowNegative: true }));
        const normalized = normalizeQuarterQty(nextVal);
        const clamped = Math.min(maxWaste, normalized);
        return { ...rec, wasteCount: normalizeQuarterQty(clamped) };
      })
    );
  };

  // 小数直接入力時のサニタイズ（数字と先頭のドット1個のみ許可）
  const sanitizeDecimalInput = (raw: string): string => {
    const cleaned = raw.replace(/[^0-9.]/g, '');
    const firstDot = cleaned.indexOf('.');
    if (firstDot < 0) return cleaned;
    return cleaned.slice(0, firstDot + 1) + cleaned.slice(firstDot + 1).replace(/\./g, '');
  };

  // ロス数の入力変更ハンドラ（入力途中の "1." を消さず、数値が確定した分は即時反映）
  const handleWasteInputChange = (productCode: string, raw: string) => {
    if (isReadOnly) return;
    const sanitized = sanitizeDecimalInput(raw);
    setWasteInputDrafts(prev => ({ ...prev, [productCode]: sanitized }));
    if (sanitized === '') {
      setWasteCountClamped(productCode, 0);
      return;
    }
    if (!sanitized.endsWith('.')) {
      const parsed = Number(sanitized);
      if (Number.isFinite(parsed)) {
        setWasteCountClamped(productCode, parsed);
      }
    }
  };

  // ロス数入力欄からフォーカスが離れた時に 0.25 単位へ確定表示
  const handleWasteInputBlur = (productCode: string) => {
    const draft = wasteInputDrafts[productCode];
    if (draft !== undefined) {
      const parsed = draft === '' || draft === '.' ? 0 : Number(draft);
      if (Number.isFinite(parsed)) {
        setWasteCountClamped(productCode, parsed);
      }
      clearWasteDraft(productCode);
    }
  };

  // 納品差異の加算（[＋]: +1、[1/4]: +0.25）
  const adjustDeliveryDiff = (productCode: string, delta: number) => {
    if (isReadOnly) return;
    setRecords(prev =>
      prev.map(rec => {
        if (rec.productCode !== productCode) return rec;
        const minDiff = -Math.max(0, normalizeQuarterQty(rec.orderQuantity));
        const nextDiff = Math.max(minDiff, addQuarterQty(rec.deliveryDiff || 0, delta, { allowNegative: true }));
        return { ...rec, deliveryDiff: normalizeQuarterQty(nextDiff, { allowNegative: true }) };
      })
    );
  };

  // 【案A】納品差異の減算（[ー]：端数があれば直下の整数へ繰り下げ、整数なら -1。最終入荷数0を下限にガード）
  const stepDownDeliveryDiff = (productCode: string) => {
    if (isReadOnly) return;
    setRecords(prev =>
      prev.map(rec => {
        if (rec.productCode !== productCode) return rec;
        const minDiff = -Math.max(0, normalizeQuarterQty(rec.orderQuantity));
        return { ...rec, deliveryDiff: stepDownWhole(rec.deliveryDiff || 0, minDiff) };
      })
    );
  };

  // 時刻ヘルパー
  const timeToMinutes = (time: string): number => {
    if (!time) return 0;
    const [h, m] = time.split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  };

  const minutesToTime = (minutes: number): string => {
    // 0:00 〜 23:59 の範囲内に収める
    const clamped = Math.min(24 * 60 - 1, Math.max(0, Math.round(minutes)));
    const h = String(Math.floor(clamped / 60)).padStart(2, '0');
    const m = String(clamped % 60).padStart(2, '0');
    return `${h}:${m}`;
  };

  // 完売時間モーダル操作
  const openTimeModal = (productCode: string) => {
    const target = records.find(r => r.productCode === productCode);
    setTimeModalCode(productCode);
    const current = target?.soldOutTime;
    if (current) {
      setTempTime(current);
    } else {
      const now = new Date();
      const h = String(now.getHours()).padStart(2, '0');
      const m = String(now.getMinutes()).padStart(2, '0');
      setTempTime(`${h}:${m}`);
    }
  };

  const adjustTempTime = (deltaMinutes: number) => {
    const mins = timeToMinutes(tempTime || '12:00');
    setTempTime(minutesToTime(mins + deltaMinutes));
  };

  const setTempTimeNow = () => {
    const now = new Date();
    const h = String(now.getHours()).padStart(2, '0');
    const m = String(now.getMinutes()).padStart(2, '0');
    setTempTime(`${h}:${m}`);
  };

  const saveTimeModal = () => {
    if (timeModalCode !== null) {
      handleRecordChange(timeModalCode, 'soldOutTime', tempTime);
      setTimeModalCode(null);
    }
  };

  const clearTimeModal = () => {
    if (timeModalCode !== null) {
      handleRecordChange(timeModalCode, 'soldOutTime', '');
      setTimeModalCode(null);
    }
  };

  // 試食数モーダル操作
  const openSampleModal = (productCode: string) => {
    const target = records.find(r => r.productCode === productCode);
    const initial = normalizeQuarterQty(target?.sampleCount);
    setSampleModalCode(productCode);
    setTempSampleCount(initial);
    setTempSampleInput(formatQty(initial));
  };

  // 試食モーダル内の値更新ヘルパー（表示文字列と数値を同期）
  const updateTempSample = (updater: (prev: number) => number) => {
    setTempSampleCount(prev => {
      const next = normalizeQuarterQty(updater(prev));
      setTempSampleInput(formatQty(next));
      return next;
    });
  };

  const saveSampleModal = () => {
    if (sampleModalCode !== null) {
      const clamped = Math.min(sampleModalMaxSample, normalizeQuarterQty(tempSampleCount));
      handleRecordChange(sampleModalCode, 'sampleCount', normalizeQuarterQty(clamped));
      setSampleModalCode(null);
    }
  };

  const clearSampleModal = () => {
    if (sampleModalCode !== null) {
      handleRecordChange(sampleModalCode, 'sampleCount', 0);
      setSampleModalCode(null);
    }
  };

  // クリアボタン: 完売時間・ロス数・コメントをリセット
  const clearRecord = (productCode: string) => {
    clearWasteDraft(productCode);
    if (aiDetectedCodes.has(productCode)) {
      const nextSet = new Set(aiDetectedCodes);
      nextSet.delete(productCode);
      setAiDetectedCodes(nextSet);
    }
    setRecords(prev =>
      prev.map(rec =>
        rec.productCode === productCode
          ? {
              ...rec,
              wasteCount: 0,
              soldOutTime: '',
              comment: '',
              deliveryDiff: 0,
              sampleCount: 0,
            }
          : rec
      )
    );
  };

  // コメントモーダルを開く
  const openCommentModal = (productCode: string) => {
    const target = records.find(r => r.productCode === productCode);
    setCommentModalCode(productCode);
    setTempComment(target?.comment || '');
  };

  // コメントを確定保存
  const saveComment = () => {
    if (commentModalCode !== null) {
      handleRecordChange(commentModalCode, 'comment', tempComment.trim());
      setCommentModalCode(null);
    }
  };

  // データの保存
  const handleSave = async () => {
    if (isReadOnly) return;
    // 保存前チェック：ロス数＋試食数が最終入荷数を超過している商品がある場合は保存をブロック
    if (overLimitRecords.length > 0) {
      const summaryNames = overLimitRecords
        .slice(0, 3)
        .map(r => {
          const maxQty = getActualDeliveryQty(r);
          const total = addQuarterQty(r.wasteCount, r.sampleCount || 0, { allowNegative: false });
          return `「${r.productName}」（合計${formatQty(total)}個 / 最終入荷${formatQty(maxQty)}個）`;
        })
        .join('、');
      const moreSuffix = overLimitRecords.length > 3 ? ` 他${overLimitRecords.length - 3}品目` : '';
      setMessage({
        type: 'error',
        text: `ロス数と試食数の合計が最終入荷数を超えている商品があるため保存できません：${summaryNames}${moreSuffix}。数量または納品差異を修正してください。`,
      });
      // 最初の超過商品カードまで自動スクロール
      const firstEl = document.getElementById(`waste-card-${overLimitRecords[0].productCode}`);
      if (firstEl) {
        firstEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      return;
    }

    setIsSaving(true);
    setMessage(null);
    try {
      const res = await fetch('/api/waste/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetDate,
          records,
          imageBase64: imagePreview
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存に失敗しました');

      setSavedSnapshot(serializeRecords(records));
      setMessage({ type: 'success', text: '店舗のロス記録をデータベースに正常に保存しました！' });
    } catch (error: any) {
      console.error(error);
      setMessage({ type: 'error', text: error.message });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 pb-24 -mx-4 -mt-4 sm:-mx-6 sm:-mt-6 lg:-mx-8 lg:-mt-8">
      {/* 画面ヘッダー */}
      <div className="bg-white border-b px-3 sm:px-4 py-3 shadow-sm sticky top-0 z-10 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <h1 className="text-base sm:text-xl font-bold text-gray-800 truncate">
            {isReadOnly ? 'ロス数完売時間（閲覧専用）' : 'ロス数完売時間入力'}
          </h1>
          {isReadOnly && (
            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-teal-100 text-teal-800 border border-teal-300 whitespace-nowrap flex-shrink-0">
              本部閲覧
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 sm:gap-2 flex-shrink-0">
          {!isReadOnly && isDirty && (
            <span className="text-[11px] font-bold text-amber-800 bg-amber-100 border border-amber-300 px-2 py-0.5 rounded-full flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-600 animate-ping"></span>
              未保存
            </span>
          )}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => shiftDate(-1)}
              className="h-9 w-8 sm:w-9 flex items-center justify-center rounded-lg border border-gray-300 bg-gray-50 hover:bg-gray-100 active:bg-gray-200 text-gray-700 font-bold text-base transition-colors"
              title="前日へ"
              aria-label="前日へ"
            >
              ＜
            </button>
            <input
              type="date"
              value={targetDate}
              onChange={e => handleDateChange(e.target.value)}
              className="p-1.5 border rounded-lg text-sm bg-gray-50 font-bold focus:ring-2 focus:ring-emerald-500"
            />
            <button
              type="button"
              onClick={() => shiftDate(1)}
              className="h-9 w-8 sm:w-9 flex items-center justify-center rounded-lg border border-gray-300 bg-gray-50 hover:bg-gray-100 active:bg-gray-200 text-gray-700 font-bold text-base transition-colors"
              title="翌日へ"
              aria-label="翌日へ"
            >
              ＞
            </button>
          </div>
        </div>
      </div>

      <main className="max-w-4xl mx-auto p-3 sm:p-4 space-y-4">
        {/* 本部閲覧モード案内バナー */}
        {isReadOnly ? (
          <div className="bg-teal-50 border border-teal-200 text-teal-900 px-4 py-3 rounded-xl text-xs sm:text-sm font-bold flex items-center gap-2 shadow-2xs">
            <span>👁️</span>
            <span>
              本部閲覧モード（閲覧専用）です。ヘッダーの「🏪 店舗」切替や右上の日付ボタンから、各店舗のロス・試食・完売時間の記録を確認できます（編集・保存はできません）。
            </span>
          </div>
        ) : (
        /* カメラ撮影エリア */
        <div className="bg-white p-4 rounded-xl shadow-sm text-center space-y-3">
          <input
            type="file"
            accept="image/*"
            capture="environment"
            ref={fileInputRef}
            className="hidden"
            onChange={handleImageCapture}
          />

          {!imagePreview ? (
            <button
              type="button"
              disabled={isAnalyzing || records.length === 0}
              onClick={() => triggerCamera('overwrite')}
              className="w-full py-3 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl font-bold flex items-center justify-center gap-2 shadow transition-colors text-base"
            >
              <Camera className="w-5 h-5" />
              棚の写真を撮影して自動カウント
            </button>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                disabled={isAnalyzing}
                onClick={() => triggerCamera('add')}
                className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl font-bold flex items-center justify-center gap-1.5 shadow transition-colors text-sm sm:text-base"
              >
                <PlusCircle className="w-5 h-5" />
                別の棚を追加撮影（個数を合算）
              </button>
              <button
                type="button"
                disabled={isAnalyzing}
                onClick={() => triggerCamera('overwrite')}
                className="w-full py-2.5 bg-slate-600 hover:bg-slate-700 disabled:opacity-50 text-white rounded-xl font-bold flex items-center justify-center gap-1.5 shadow transition-colors text-sm sm:text-base"
              >
                <RefreshCw className="w-4 h-4" />
                写真を撮り直す（上書き）
              </button>
            </div>
          )}

          {imagePreview && (
            <div className="mt-2 relative rounded-lg overflow-hidden border">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={imagePreview} alt="Preview" className="w-full h-auto object-cover max-h-56" />
              {isAnalyzing && (
                <div className="absolute inset-0 bg-black/50 flex flex-col items-center justify-center text-white backdrop-blur-sm">
                  <Loader2 className="w-8 h-8 animate-spin mb-1" />
                  <p className="font-bold text-sm">AIがパンと値札を解析・カウント中...</p>
                </div>
              )}
            </div>
          )}

          {/* 今回の撮影でAIが検出した商品のサマリー */}
          {lastAiDetections.length > 0 && !isAnalyzing && (
            <div className="bg-blue-50/80 border border-blue-200 rounded-lg p-2.5 text-left">
              <div className="flex items-center gap-1 text-xs font-bold text-blue-800 mb-1.5">
                <Sparkles className="w-3.5 h-3.5 text-blue-600" />
                <span>直近の写真からAIが検出したパン:</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {lastAiDetections.map(item => {
                  const matchedProduct = records.find(r => r.productCode === item.product_code);
                  const displayName = matchedProduct?.productName || item.product_name || item.product_code;
                  return (
                    <span
                      key={item.product_code}
                      className="inline-flex items-center gap-1 bg-white border border-blue-200 text-blue-900 text-xs font-bold px-2 py-0.5 rounded-full shadow-2xs"
                    >
                      <span>{displayName}</span>
                      <span className="text-blue-600 font-black">{item.count}個</span>
                    </span>
                  );
                })}
              </div>
            </div>
          )}
        </div>
        )}

        {/* メッセージ表示 */}
        {message && (
          <div className={`p-3 rounded-lg flex items-start gap-2 text-sm ${message.type === 'error' ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-800'}`}>
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <p className="font-medium">{message.text}</p>
          </div>
        )}

        {/* 商品一覧（上段: 商品名・発注数 / 下段: 操作系 の2段レイアウト） */}
        <div className="space-y-1.5">
          {isLoadingTargets ? (
            <div className="bg-white rounded-xl shadow-sm p-12 text-center text-gray-500 flex flex-col items-center justify-center gap-3">
              <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
              <p className="font-bold text-gray-700 text-base">データを読み込み中...</p>
              <p className="text-xs text-gray-400">本日の販売オーダーとロス情報を取得しています</p>
            </div>
          ) : records.length === 0 ? (
            <div className="bg-white rounded-xl shadow-sm p-8 text-center text-gray-500">
              この日の販売オーダーが見つかりません。トップ画面の「オーダー表 一括読込」でExcelを取り込んでください。
            </div>
          ) : (
            records.map(record => {
            const isAiCounted = aiDetectedCodes.has(record.productCode);
            const style = getCategoryStyle(record.category, record.productCode);
            const showSubBadge = Boolean(record.subCategory && record.subCategory !== record.category);
            const actualDeliveryQty = getActualDeliveryQty(record);
            const totalUsedQty = addQuarterQty(record.wasteCount, record.sampleCount || 0, { allowNegative: false });
            const maxWasteForItem = Math.max(0, addQuarterQty(actualDeliveryQty, -normalizeQuarterQty(record.sampleCount), { allowNegative: true }));
            const isOverLimit = totalUsedQty > actualDeliveryQty;
            const isDeliveryAtMin = actualDeliveryQty <= 0;
            const isWasteAtMax = normalizeQuarterQty(record.wasteCount) >= maxWasteForItem;
            const wasteDisplayValue =
              wasteInputDrafts[record.productCode] !== undefined
                ? wasteInputDrafts[record.productCode]
                : formatQty(record.wasteCount);
            return (
              <div
                id={`waste-card-${record.productCode}`}
                key={record.productCode}
                className={`border-2 rounded-xl sm:rounded-2xl shadow-xs p-2 sm:p-2.5 transition-all hover:shadow-sm ${style.cardBg} ${
                  isOverLimit
                    ? 'border-red-500 ring-2 ring-red-200'
                    : isAiCounted
                    ? 'border-blue-500 ring-2 ring-blue-200/70'
                    : style.cardBorder
                }`}
              >
{/* 上段（1行目）: 商品名 ＆ 発注数・納品差異（コメント・クリアは2行目右端へ移動して商品名領域を最大化） */}
                <div className="flex items-center justify-between gap-1.5 border-b border-gray-100 pb-1.5 mb-1.5">
                  {/* 左: 商品名 ＋ カテゴリーバッジ（スマホでは完全非表示、タブレット以上のみ表示） ＋ AI認識バッジ */}
                  <div className="flex items-center gap-1 flex-1 min-w-0">
                    {record.category && (
                      <span
                        className={`hidden sm:inline-flex items-center text-[9px] font-bold px-1.5 py-0.2 rounded border whitespace-nowrap flex-shrink-0 ${style.badgeBg}`}
                      >
                        {record.category}
                      </span>
                    )}
                    {showSubBadge && (
                      <span className="hidden sm:inline-flex items-center text-[9px] font-semibold px-1.5 py-0.2 rounded bg-white/80 text-slate-700 border border-slate-300/80 whitespace-nowrap flex-shrink-0">
                        {record.subCategory}
                      </span>
                    )}
                    <span className="text-xs sm:text-sm font-bold text-gray-900 leading-tight truncate">
                      {record.productName}
                    </span>
                    {isAiCounted && (
                      <span className="inline-flex items-center gap-0.5 bg-blue-100 text-blue-700 text-[9px] font-black px-1 py-0.2 rounded-full whitespace-nowrap flex-shrink-0">
                        ✨AI
                      </span>
                    )}
                  </div>

                  {/* 右: オーダー数 ＋ 納品差異バッジ ＋ 納品差異ステッパー［ー］［＋］［1/4］ */}
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <span className="text-[10px] sm:text-xs font-semibold text-gray-500 whitespace-nowrap inline-flex items-baseline">
                      オーダー
                      <span className="text-lg sm:text-xl font-bold text-gray-900 mx-0.5 tabular-nums leading-none">
                        {formatQty(record.orderQuantity)}
                      </span>
                      個
                    </span>

                    {/* 納品差異バッジ */}
                    {normalizeQuarterQty(record.deliveryDiff, { allowNegative: true }) !== 0 && (
                      <span className="text-[10px] font-black px-1 py-0.2 rounded-md bg-red-100 text-red-700 border border-red-300 whitespace-nowrap tabular-nums">
                        納品数{normalizeQuarterQty(record.deliveryDiff, { allowNegative: true }) > 0 ? '+' : ''}{formatQty(record.deliveryDiff)}
                      </span>
                    )}

                    {/* 納品差異ステッパー［ー］［＋］［1/4］（閲覧専用時は非表示） */}
                    {!isReadOnly && (
                      <div className="flex items-center gap-0.5">
                        <RepeatButton
                          disabled={isDeliveryAtMin}
                          onAction={() => stepDownDeliveryDiff(record.productCode)}
                          className="h-6 w-6 sm:h-7 sm:w-7 rounded-md bg-purple-100 hover:bg-purple-200 active:bg-purple-300 text-purple-900 font-black text-[11px] sm:text-xs flex items-center justify-center border border-purple-300"
                          ariaLabel="納品数を減らす（端数時は整数へ繰り下げ）"
                        >
                          ー
                        </RepeatButton>
                        <RepeatButton
                          onAction={() => adjustDeliveryDiff(record.productCode, 1)}
                          className="h-6 w-6 sm:h-7 sm:w-7 rounded-md bg-purple-100 hover:bg-purple-200 active:bg-purple-300 text-purple-900 font-black text-[11px] sm:text-xs flex items-center justify-center border border-purple-300"
                          ariaLabel="納品数を1増やす"
                        >
                          ＋
                        </RepeatButton>
                        <button
                          type="button"
                          onClick={() => adjustDeliveryDiff(record.productCode, 0.25)}
                          className="ml-0.5 h-7 w-7 sm:h-8 sm:w-8 rounded-full bg-fuchsia-50 hover:bg-fuchsia-200 active:bg-fuchsia-300 text-purple-950 font-black text-[10px] sm:text-[11px] leading-none tracking-tighter flex items-center justify-center border-2 border-purple-400 select-none touch-manipulation active:scale-95 transition-transform flex-shrink-0"
                          aria-label="納品数を0.25増やす"
                          title="納品数を+0.25（1/4個）追加"
                        >
                          1/4
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* 下段（2行目）: [⏰ 完売時間]  [🍴 試食]  ロス: [ 0 ] [ー][＋]  ---  [コメント] [クリア] */}
                <div className="flex items-center justify-between gap-1 flex-wrap">
                  {/* 左ブロック: [⏰ 完売時間] [🍴 試食] ロス数[ー][＋] */}
                  <div className="flex items-center gap-1 flex-wrap">
                    {/* 完売時間ボタン */}
                    <button
                      type="button"
                      disabled={isReadOnly}
                      onClick={() => !isReadOnly && openTimeModal(record.productCode)}
                      className={`h-7 px-1.5 sm:px-2 rounded-md text-[10px] sm:text-xs font-bold shadow-2xs flex items-center gap-0.5 transition-colors whitespace-nowrap disabled:cursor-default ${
                        record.soldOutTime
                          ? 'bg-orange-500 hover:bg-orange-600 disabled:hover:bg-orange-500 text-white font-black'
                          : 'bg-orange-50 hover:bg-orange-100 disabled:opacity-60 text-orange-900 border border-orange-300'
                      }`}
                      title={isReadOnly ? '完売時間（閲覧専用）' : '完売時間を設定'}
                    >
                      <span className="text-xs">⏰</span>
                      <span>{record.soldOutTime || (isReadOnly ? '完売未設定' : '完売時間')}</span>
                    </button>

                    {/* 試食ボタン */}
                    <button
                      type="button"
                      disabled={isReadOnly}
                      onClick={() => !isReadOnly && openSampleModal(record.productCode)}
                      className={`h-7 px-1.5 sm:px-2 rounded-md text-[10px] sm:text-xs font-bold shadow-2xs flex items-center gap-0.5 transition-colors whitespace-nowrap disabled:cursor-default ${
                        (record.sampleCount || 0) > 0
                          ? 'bg-emerald-600 hover:bg-emerald-700 disabled:hover:bg-emerald-600 text-white font-black'
                          : 'bg-emerald-50 hover:bg-emerald-100 disabled:opacity-60 text-emerald-900 border border-emerald-300'
                      }`}
                      title={isReadOnly ? '試食数（閲覧専用）' : '試食数を設定'}
                    >
                      <span>🍴</span>
                      <span>{normalizeQuarterQty(record.sampleCount) > 0 ? `試食: ${formatQty(record.sampleCount)}` : (isReadOnly ? '試食: 0' : '試食')}</span>
                    </button>

                    {/* ロス数: [ 0 ] 個 [ー] [＋] [1/4] */}
                    <div className="flex items-center gap-0.5">
                      <span className="text-[10px] sm:text-xs font-bold text-gray-700 whitespace-nowrap">ロス:</span>
                      <div className={`flex items-center bg-gray-50 border rounded-md px-1.5 h-8 sm:h-9 ${isOverLimit ? 'border-red-400 bg-red-50' : 'border-gray-300'}`}>
                        <input
                          type="text"
                          inputMode="decimal"
                          readOnly={isReadOnly}
                          value={wasteDisplayValue}
                          onChange={e => handleWasteInputChange(record.productCode, e.target.value)}
                          onBlur={() => handleWasteInputBlur(record.productCode)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              (e.currentTarget as HTMLInputElement).blur();
                            }
                          }}
                          className={`w-12 sm:w-14 text-center text-base sm:text-lg font-black bg-transparent border-none p-0 focus:outline-none tabular-nums leading-none ${isOverLimit ? 'text-red-700' : 'text-gray-900'}`}
                        />
                        <span className="text-[10px] sm:text-xs font-semibold text-gray-500 ml-0.5">個</span>
                      </div>
                      {!isReadOnly && (
                        <div className="flex items-center gap-0.5">
                          <RepeatButton
                            disabled={normalizeQuarterQty(record.wasteCount) <= 0}
                            onAction={() => stepDownWasteCount(record.productCode)}
                            className="h-8 sm:h-9 w-7 sm:w-8 rounded-md bg-blue-100 hover:bg-blue-200 active:bg-blue-300 text-blue-900 font-black text-sm flex items-center justify-center border border-blue-300"
                            ariaLabel="ロス数を減らす（端数時は整数へ繰り下げ）"
                          >
                            ー
                          </RepeatButton>
                          <RepeatButton
                            disabled={isWasteAtMax}
                            onAction={() => adjustWasteCount(record.productCode, 1)}
                            className="h-8 sm:h-9 w-7 sm:w-8 rounded-md bg-blue-100 hover:bg-blue-200 active:bg-blue-300 text-blue-900 font-black text-sm flex items-center justify-center border border-blue-300"
                            ariaLabel="ロス数を1増やす"
                          >
                            ＋
                          </RepeatButton>
                          <button
                            type="button"
                            disabled={isWasteAtMax}
                            onClick={() => adjustWasteCount(record.productCode, 0.25)}
                            className="ml-0.5 h-8 w-8 sm:h-9 sm:w-9 rounded-full bg-sky-100 hover:bg-sky-200 active:bg-sky-300 text-sky-950 font-black text-[11px] sm:text-xs leading-none tracking-tighter flex items-center justify-center border-2 border-sky-400 select-none touch-manipulation active:scale-95 transition-transform disabled:opacity-30 disabled:pointer-events-none flex-shrink-0"
                            aria-label="ロス数を0.25増やす"
                            title="ロス数を+0.25（1/4個）追加"
                          >
                            1/4
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 右端ブロック: [コメント] [クリア]（閲覧専用時は非表示） */}
                  {!isReadOnly && (
                    <div className="flex items-center gap-1 ml-auto flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => openCommentModal(record.productCode)}
                        className={`h-7 px-2 rounded-md text-[10px] sm:text-xs font-bold shadow-2xs text-white transition-colors flex items-center justify-center gap-0.5 whitespace-nowrap ${
                          record.comment ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-orange-500 hover:bg-orange-600'
                        }`}
                      >
                        {record.comment && <span className="text-[9px]">✓</span>}
                        <span>コメント</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => clearRecord(record.productCode)}
                        className="h-7 px-2 rounded-md text-[10px] sm:text-xs font-bold shadow-2xs bg-blue-600 hover:bg-blue-700 text-white transition-colors whitespace-nowrap"
                      >
                        クリア
                      </button>
                    </div>
                  )}
                </div>

                {/* 上限超過時の赤警告バー */}
                {isOverLimit && (
                  <div className="mt-1.5 px-2 py-1 rounded-md bg-red-100 border border-red-300 text-red-800 text-[11px] font-bold flex items-center gap-1">
                    <AlertCircle className="w-3.5 h-3.5 text-red-600 flex-shrink-0" />
                    <span>
                      ロス({formatQty(record.wasteCount)})＋試食({formatQty(record.sampleCount || 0)})＝{formatQty(totalUsedQty)}個が最終入荷数({formatQty(actualDeliveryQty)}個)を超えています
                    </span>
                  </div>
                )}

                {/* メモ・コメントが既に記入されている場合は下部に小さく表示 */}
                {record.comment && (
                  <div className="mt-1.5 pt-1 border-t border-gray-100 flex items-start gap-1.5 text-xs text-gray-600">
                    <MessageSquare className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0 mt-0.5" />
                    <span className="font-medium truncate">{record.comment}</span>
                  </div>
                )}
              </div>
            );
          }))}
        </div>
      </main>

      {/* 画面下部固定の保存ボタンバー（閲覧専用時はステータスのみ表示） */}
      <div className="fixed bottom-0 left-0 right-0 bg-white/95 backdrop-blur-sm border-t p-3 z-20 shadow-lg">
        <div className="max-w-4xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap text-xs sm:text-sm text-gray-600">
            <span>登録件数: <span className="font-bold text-gray-900">{records.length}</span> 品目</span>
            {isReadOnly ? (
              <span className="text-teal-800 font-bold bg-teal-50 border border-teal-200 px-2.5 py-0.5 rounded-md text-[11px] sm:text-xs">
                👁️ 閲覧専用モード（本部閲覧）
              </span>
            ) : (
              <>
                {overLimitRecords.length > 0 && (
                  <span className="text-red-800 font-bold bg-red-100 border border-red-300 px-2 py-0.5 rounded-md text-[11px] sm:text-xs">
                    ⚠️ 上限超過: {overLimitRecords.length}品目
                  </span>
                )}
                {isDirty && overLimitRecords.length === 0 && (
                  <span className="text-amber-800 font-bold bg-amber-100 border border-amber-300 px-2 py-0.5 rounded-md text-[11px] sm:text-xs">
                    ● 未保存の変更あり
                  </span>
                )}
              </>
            )}
          </div>
          {!isReadOnly && (
            <button
              onClick={handleSave}
              disabled={isSaving || records.length === 0}
              className={`py-3 px-8 rounded-xl font-bold flex items-center justify-center gap-2 shadow-md disabled:opacity-50 transition-colors text-base text-white ${
                overLimitRecords.length > 0
                  ? 'bg-red-600 hover:bg-red-700 active:bg-red-800 ring-2 ring-red-300'
                  : isDirty
                  ? 'bg-amber-600 hover:bg-amber-700 active:bg-amber-800 ring-2 ring-amber-300'
                  : 'bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800'
              }`}
            >
              {isSaving ? <Loader2 className="w-5 h-5 animate-spin" /> : <Save className="w-5 h-5" />}
              {isSaving ? '店舗データ保存中...' : '店舗データを保存する'}
            </button>
          )}
        </div>
      </div>



      {/* 完売時間入力ポップアップモーダル */}
      {timeModalCode !== null && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 shadow-2xl space-y-4 animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between border-b pb-2">
              <div className="flex items-center gap-2">
                <span className="text-xl">⏰</span>
                <h3 className="font-bold text-gray-900 text-base">完売時間の設定</h3>
              </div>
              <button
                type="button"
                onClick={() => setTimeModalCode(null)}
                className="text-gray-400 hover:text-gray-600 p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-center">
              <p className="text-sm font-extrabold text-gray-800 truncate">
                {records.find(r => r.productCode === timeModalCode)?.productName}
              </p>

              {/* 「今！」ボタン */}
              <button
                type="button"
                onClick={setTempTimeNow}
                className="w-full py-2 bg-orange-100 hover:bg-orange-200 active:bg-orange-300 text-orange-950 font-bold rounded-xl text-xs flex items-center justify-center gap-1 border border-orange-300 transition-colors"
              >
                <span>⏰ 今の時刻をセット</span>
              </button>

              {/* 時間パネル（直接入力可能 ＆ 数字中央表示） */}
              <div className="bg-orange-50 border-2 border-orange-300 rounded-2xl p-4 flex flex-col items-center justify-center">
                <span className="text-[10px] font-bold text-orange-800 mb-1">完売時刻</span>
                <input
                  type="time"
                  value={tempTime}
                  onChange={e => setTempTime(e.target.value)}
                  className="text-4xl font-black text-gray-900 bg-transparent text-center outline-none cursor-pointer tracking-wider font-mono"
                />
              </div>

              {/* 1分単位ステッパー［ー］［＋］（左にー、右に＋。長押しで高速スクロール） */}
              <div className="space-y-1.5">
                <span className="text-[11px] font-bold text-gray-500">1分単位で微調整（長押しで高速スクロール）</span>
                <div className="flex items-center justify-center gap-3">
                  <RepeatButton
                    onAction={() => adjustTempTime(-1)}
                    className="h-12 w-20 rounded-xl bg-orange-100 hover:bg-orange-200 active:bg-orange-300 text-orange-950 font-black text-xl flex items-center justify-center border-2 border-orange-300 shadow-xs"
                    ariaLabel="1分戻す"
                  >
                    ー 1分
                  </RepeatButton>
                  <RepeatButton
                    onAction={() => adjustTempTime(1)}
                    className="h-12 w-20 rounded-xl bg-orange-100 hover:bg-orange-200 active:bg-orange-300 text-orange-950 font-black text-xl flex items-center justify-center border-2 border-orange-300 shadow-xs"
                    ariaLabel="1分進める"
                  >
                    ＋ 1分
                  </RepeatButton>
                </div>
              </div>

              {/* クイックボタン: 10分単位 */}
              <div className="flex items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => adjustTempTime(-10)}
                  className="px-3 py-1 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold rounded-lg border"
                >
                  -10分
                </button>
                <button
                  type="button"
                  onClick={() => adjustTempTime(10)}
                  className="px-3 py-1 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold rounded-lg border"
                >
                  +10分
                </button>
                <button
                  type="button"
                  onClick={() => adjustTempTime(-30)}
                  className="px-3 py-1 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold rounded-lg border"
                >
                  -30分
                </button>
                <button
                  type="button"
                  onClick={() => adjustTempTime(30)}
                  className="px-3 py-1 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold rounded-lg border"
                >
                  +30分
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-3 border-t">
              <button
                type="button"
                onClick={clearTimeModal}
                className="px-3 py-2 rounded-xl text-rose-700 bg-rose-50 hover:bg-rose-100 text-xs font-bold border border-rose-200"
              >
                未設定に戻す
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setTimeModalCode(null)}
                  className="px-4 py-2 rounded-xl text-gray-600 bg-gray-100 hover:bg-gray-200 text-xs font-semibold"
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  onClick={saveTimeModal}
                  className="px-5 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold shadow"
                >
                  決定
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 試食数入力ポップアップモーダル */}
      {sampleModalCode !== null && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 shadow-2xl space-y-4 animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between border-b pb-2">
              <div className="flex items-center gap-2">
                <span className="text-xl">🍴</span>
                <h3 className="font-bold text-gray-900 text-base">試食数の登録</h3>
              </div>
              <button
                type="button"
                onClick={() => setSampleModalCode(null)}
                className="text-gray-400 hover:text-gray-600 p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-center">
              <p className="text-sm font-extrabold text-gray-800 truncate">
                {sampleModalTarget?.productName}
              </p>
              <p className="text-xs text-gray-500">
                カットして試食提供した数量を1個・1/4個（0.25）単位で登録できます。
              </p>
              <p className="text-[11px] font-bold text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1 inline-block">
                登録可能上限: {formatQty(sampleModalMaxSample)}個（最終入荷 {formatQty(sampleModalActualDelivery)}個 − ロス {formatQty(sampleModalTarget?.wasteCount || 0)}個）
              </p>

              {/* 試食数パネル（直接入力可能・0.25単位対応） */}
              <div className="bg-emerald-50 border-2 border-emerald-300 rounded-2xl p-4 flex flex-col items-center justify-center">
                <span className="text-[10px] font-bold text-emerald-800 mb-1">試食数</span>
                <div className="flex items-center justify-center">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={tempSampleInput}
                    onChange={e => {
                      const sanitized = sanitizeDecimalInput(e.target.value);
                      setTempSampleInput(sanitized);
                      if (sanitized === '') {
                        setTempSampleCount(0);
                        return;
                      }
                      if (!sanitized.endsWith('.')) {
                        const parsed = Number(sanitized);
                        if (Number.isFinite(parsed)) {
                          const clamped = Math.min(sampleModalMaxSample, normalizeQuarterQty(parsed));
                          setTempSampleCount(normalizeQuarterQty(clamped));
                        }
                      }
                    }}
                    onBlur={() => {
                      const parsed = tempSampleInput === '' || tempSampleInput === '.' ? 0 : Number(tempSampleInput);
                      const clamped = Math.min(sampleModalMaxSample, normalizeQuarterQty(Number.isFinite(parsed) ? parsed : 0));
                      const finalVal = normalizeQuarterQty(clamped);
                      setTempSampleCount(finalVal);
                      setTempSampleInput(formatQty(finalVal));
                    }}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        (e.currentTarget as HTMLInputElement).blur();
                      }
                    }}
                    className="text-4xl sm:text-5xl font-black text-emerald-950 bg-transparent text-center w-32 outline-none tabular-nums"
                  />
                  <span className="text-lg font-bold text-emerald-800 ml-1">個</span>
                </div>
              </div>

              {/* ステッパー［ー 1個］［＋ 1個］［1/4］（ーは案A：端数時は整数へ繰り下げ、1/4は単発+0.25） */}
              <div className="flex items-center justify-center gap-2 pt-1">
                <RepeatButton
                  disabled={tempSampleCount <= 0}
                  onAction={() => updateTempSample(prev => stepDownWhole(prev, 0))}
                  className="h-12 px-4 rounded-xl bg-emerald-100 hover:bg-emerald-200 active:bg-emerald-300 text-emerald-950 font-black text-lg flex items-center justify-center border-2 border-emerald-300 shadow-xs whitespace-nowrap"
                  ariaLabel="試食数を減らす（端数時は整数へ繰り下げ）"
                >
                  ー 1個
                </RepeatButton>
                <RepeatButton
                  disabled={tempSampleCount >= sampleModalMaxSample}
                  onAction={() => updateTempSample(prev => Math.min(sampleModalMaxSample, addQuarterQty(prev, 1, { allowNegative: false })))}
                  className="h-12 px-4 rounded-xl bg-emerald-100 hover:bg-emerald-200 active:bg-emerald-300 text-emerald-950 font-black text-lg flex items-center justify-center border-2 border-emerald-300 shadow-xs whitespace-nowrap"
                  ariaLabel="1個増やす"
                >
                  ＋ 1個
                </RepeatButton>
                <button
                  type="button"
                  disabled={tempSampleCount >= sampleModalMaxSample}
                  onClick={() => updateTempSample(prev => Math.min(sampleModalMaxSample, addQuarterQty(prev, 0.25, { allowNegative: false })))}
                  className="h-12 w-12 rounded-full bg-teal-100 hover:bg-teal-200 active:bg-teal-300 text-teal-950 font-black text-base leading-none tracking-tighter flex items-center justify-center border-2 border-teal-400 shadow-xs select-none touch-manipulation active:scale-95 transition-transform disabled:opacity-30 disabled:pointer-events-none flex-shrink-0"
                  aria-label="試食数を0.25増やす"
                  title="試食数を+0.25（1/4個）追加"
                >
                  1/4
                </button>
              </div>

              {/* クイック加算ボタン */}
              <div className="flex items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={tempSampleCount >= sampleModalMaxSample}
                  onClick={() => updateTempSample(prev => Math.min(sampleModalMaxSample, addQuarterQty(prev, 1, { allowNegative: false })))}
                  className="px-3 py-1.5 bg-gray-100 hover:bg-gray-200 disabled:opacity-40 text-gray-800 text-xs font-bold rounded-lg border"
                >
                  +1個
                </button>
                <button
                  type="button"
                  disabled={tempSampleCount >= sampleModalMaxSample}
                  onClick={() => updateTempSample(prev => Math.min(sampleModalMaxSample, addQuarterQty(prev, 2, { allowNegative: false })))}
                  className="px-3 py-1.5 bg-gray-100 hover:bg-gray-200 disabled:opacity-40 text-gray-800 text-xs font-bold rounded-lg border"
                >
                  +2個
                </button>
                <button
                  type="button"
                  disabled={tempSampleCount >= sampleModalMaxSample}
                  onClick={() => updateTempSample(prev => Math.min(sampleModalMaxSample, addQuarterQty(prev, 5, { allowNegative: false })))}
                  className="px-3 py-1.5 bg-gray-100 hover:bg-gray-200 disabled:opacity-40 text-gray-800 text-xs font-bold rounded-lg border"
                >
                  +5個
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-3 border-t">
              <button
                type="button"
                onClick={clearSampleModal}
                className="px-3 py-2 rounded-xl text-rose-700 bg-rose-50 hover:bg-rose-100 text-xs font-bold border border-rose-200"
              >
                0個に戻す
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSampleModalCode(null)}
                  className="px-4 py-2 rounded-xl text-gray-600 bg-gray-100 hover:bg-gray-200 text-xs font-semibold"
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  onClick={saveSampleModal}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow"
                >
                  決定
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* コメント入力モーダル */}
      {commentModalCode !== null && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl space-y-4 animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between border-b pb-2">
              <div className="flex items-center gap-2">
                <MessageSquare className="w-5 h-5 text-orange-500" />
                <h3 className="font-bold text-gray-900 text-base">商品メモ・コメントの記録</h3>
              </div>
              <button
                type="button"
                onClick={() => setCommentModalCode(null)}
                className="text-gray-400 hover:text-gray-600 p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div>
              <p className="text-sm font-bold text-gray-800 mb-1">
                {records.find(r => r.productCode === commentModalCode)?.productName}
              </p>
              <p className="text-xs text-gray-500 mb-2">
                天候の影響、焼き上がり状況、売れ行きの傾向など最大100文字で記録できます。
              </p>
              <textarea
                value={tempComment}
                onChange={e => setTempComment(e.target.value.slice(0, 100))}
                placeholder="例: 雨天のため完売が遅れた。夕方に値下げ販売を実施。"
                rows={3}
                className="w-full p-3 border-2 border-orange-200 rounded-xl text-sm focus:border-orange-500 focus:outline-none"
              />
              <div className="text-right text-xs text-gray-400 mt-1">
                {tempComment.length} / 100 文字
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCommentModalCode(null)}
                className="px-4 py-2 rounded-xl text-gray-600 bg-gray-100 hover:bg-gray-200 text-sm font-semibold"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={saveComment}
                className="px-5 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-sm font-bold shadow"
              >
                コメントを確定
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

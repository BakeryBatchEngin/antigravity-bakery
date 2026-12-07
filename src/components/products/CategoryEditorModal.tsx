'use client';

import React, { useState, useEffect } from 'react';
import {
  X,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  Save,
  Loader2,
  RotateCcw,
  AlertCircle,
  Sparkles,
  Layers,
} from 'lucide-react';
import {
  CategoryGroup,
  PRODUCT_CATEGORY_GROUPS,
  getCategoryStyle,
} from '@/lib/productCategories';

export interface UnlistedMajorInfo {
  category: string;
  count: number;
  subCategories: string[];
}

interface EditableSubItem {
  uid: string;
  name: string;
  originalName: string | null;
}

interface EditableMajorItem {
  uid: string;
  name: string;
  originalName: string | null;
  subs: EditableSubItem[];
}

interface CategoryEditorModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialGroups: CategoryGroup[];
  majorCounts: Record<string, number>;
  subCounts: Record<string, number>;
  unlistedMajors: UnlistedMajorInfo[];
  onSaved: (groups: CategoryGroup[], syncedProductCount: number) => void;
}

let uidCounter = 1;
const nextUid = () => `cat_uid_${uidCounter++}`;

function toEditable(groups: readonly CategoryGroup[], keepOriginals: boolean): EditableMajorItem[] {
  return groups.map(g => ({
    uid: nextUid(),
    name: g.category,
    originalName: keepOriginals ? g.category : null,
    subs: g.subCategories.map(s => ({
      uid: nextUid(),
      name: s,
      originalName: keepOriginals ? s : null,
    })),
  }));
}

export default function CategoryEditorModal({
  isOpen,
  onClose,
  initialGroups,
  majorCounts,
  subCounts,
  unlistedMajors,
  onSaved,
}: CategoryEditorModalProps) {
  const [items, setItems] = useState<EditableMajorItem[]>([]);
  const [syncProducts, setSyncProducts] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setItems(toEditable(initialGroups, true));
      setSyncProducts(true);
      setErrorMsg(null);
    }
  }, [isOpen, initialGroups]);

  if (!isOpen) return null;

  // 大カテゴリーの操作
  const moveMajor = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= items.length) return;
    setItems(prev => {
      const next = [...prev];
      const [moved] = next.splice(idx, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const updateMajorName = (uid: string, name: string) => {
    setItems(prev => prev.map(m => (m.uid === uid ? { ...m, name } : m)));
  };

  const addMajor = (presetName = '', presetSubs?: string[]) => {
    const subList =
      presetSubs && presetSubs.length > 0
        ? presetSubs.map(s => ({ uid: nextUid(), name: s, originalName: s }))
        : [{ uid: nextUid(), name: presetName || '', originalName: presetName || null }];
    setItems(prev => [
      ...prev,
      {
        uid: nextUid(),
        name: presetName,
        originalName: presetName || null,
        subs: subList,
      },
    ]);
  };

  const deleteMajor = (major: EditableMajorItem) => {
    if (items.length <= 1) {
      setErrorMsg('大カテゴリーは最低1件必要です。');
      return;
    }
    const usedCount = major.originalName ? majorCounts[major.originalName] || 0 : 0;
    if (usedCount > 0) {
      const ok = window.confirm(
        `大カテゴリー「${major.name || major.originalName}」は現在 ${usedCount}品目 の商品で使用されています。\n\nリストから削除しても商品側のカテゴリー文字自体は消えず「リスト外」として残りますが、削除してよろしいですか？`
      );
      if (!ok) return;
    }
    setItems(prev => prev.filter(m => m.uid !== major.uid));
  };

  // 中カテゴリー（生地の種類）の操作
  const moveSub = (majorUid: string, subIdx: number, delta: -1 | 1) => {
    setItems(prev =>
      prev.map(m => {
        if (m.uid !== majorUid) return m;
        const target = subIdx + delta;
        if (target < 0 || target >= m.subs.length) return m;
        const nextSubs = [...m.subs];
        const [moved] = nextSubs.splice(subIdx, 1);
        nextSubs.splice(target, 0, moved);
        return { ...m, subs: nextSubs };
      })
    );
  };

  const updateSubName = (majorUid: string, subUid: string, name: string) => {
    setItems(prev =>
      prev.map(m =>
        m.uid === majorUid
          ? { ...m, subs: m.subs.map(s => (s.uid === subUid ? { ...s, name } : s)) }
          : m
      )
    );
  };

  const addSub = (majorUid: string) => {
    setItems(prev =>
      prev.map(m =>
        m.uid === majorUid
          ? { ...m, subs: [...m.subs, { uid: nextUid(), name: '', originalName: null }] }
          : m
      )
    );
  };

  const deleteSub = (major: EditableMajorItem, sub: EditableSubItem) => {
    if (major.subs.length <= 1) {
      setErrorMsg(`「${major.name || '大カテゴリー'}」には中カテゴリーを1件以上残してください。`);
      return;
    }
    const usedKey = major.originalName && sub.originalName ? `${major.originalName}___${sub.originalName}` : '';
    const usedCount = usedKey ? subCounts[usedKey] || 0 : 0;
    if (usedCount > 0) {
      const ok = window.confirm(
        `中カテゴリー「${sub.name || sub.originalName}」は現在 ${usedCount}品目 の商品で使用されています。\n\nリストから削除しても商品側のテキスト自体は消えず「リスト外」として残りますが、削除してよろしいですか？`
      );
      if (!ok) return;
    }
    setItems(prev =>
      prev.map(m =>
        m.uid === major.uid ? { ...m, subs: m.subs.filter(s => s.uid !== sub.uid) } : m
      )
    );
  };

  // 初期プリセット（標準9大カテゴリー・35中カテゴリー）を読み込む
  const handleResetToDefault = () => {
    const ok = window.confirm(
      '編集画面の内容を初期プリセット（標準の9大カテゴリー・35中カテゴリー）に戻しますか？\n※「保存する」ボタンを押すまでデータベースは変更されません。'
    );
    if (!ok) return;
    setItems(toEditable(PRODUCT_CATEGORY_GROUPS, false));
    setErrorMsg(null);
  };

  // 現在編集中リストに含まれていない「既存商品の未登録カテゴリー」
  const currentMajorNameSet = new Set(items.map(m => m.name.trim()).filter(Boolean));
  const remainingUnlisted = unlistedMajors.filter(u => !currentMajorNameSet.has(u.category));

  // 保存処理
  const handleSave = async () => {
    setErrorMsg(null);

    // フロント側事前バリデーション
    const majorSet = new Set<string>();
    const payloadGroups: CategoryGroup[] = [];
    const majorRenames: Array<{ from: string; to: string }> = [];
    const subRenames: Array<{ majorCategory: string; from: string; to: string }> = [];

    for (let i = 0; i < items.length; i++) {
      const m = items[i];
      const majorName = m.name.trim();
      if (!majorName) {
        setErrorMsg(`${i + 1}番目の大カテゴリー名が空欄です。名称を入力するか削除してください。`);
        return;
      }
      if (majorSet.has(majorName)) {
        setErrorMsg(`大カテゴリー「${majorName}」が重複しています。`);
        return;
      }
      majorSet.add(majorName);

      if (m.originalName && m.originalName !== majorName) {
        majorRenames.push({ from: m.originalName, to: majorName });
      }

      const subSet = new Set<string>();
      const subNames: string[] = [];
      for (const s of m.subs) {
        const subName = s.name.trim();
        if (!subName) continue;
        if (subSet.has(subName)) {
          setErrorMsg(`大カテゴリー「${majorName}」の中で中カテゴリー「${subName}」が重複しています。`);
          return;
        }
        subSet.add(subName);
        subNames.push(subName);

        if (s.originalName && s.originalName !== subName) {
          subRenames.push({ majorCategory: majorName, from: s.originalName, to: subName });
        }
      }

      if (subNames.length === 0) {
        subNames.push(majorName);
      }

      payloadGroups.push({
        category: majorName,
        subCategories: subNames,
      });
    }

    setIsSaving(true);
    try {
      const res = await fetch('/api/sales-products/categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          groups: payloadGroups,
          syncProducts,
          majorRenames,
          subRenames,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'カテゴリー設定の保存に失敗しました。');
      }
      onSaved(data.groups || payloadGroups, Number(data.syncedProductCount || 0));
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || '保存中にエラーが発生しました。');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 z-50">
      <div className="bg-white rounded-2xl max-w-4xl w-full max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
        {/* ヘッダー */}
        <div className="px-5 py-4 border-b bg-slate-50 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <Layers className="w-5 h-5 text-amber-600 shrink-0" />
              <h3 className="text-base sm:text-lg font-extrabold text-slate-900">
                大カテゴリー・中カテゴリー（生地の種類）編集モード
              </h3>
              <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300">
                企業ロス管理者限定
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              ここでの構成と上から下の並び順が、販売商品マスタのプルダウンと現場のロス入力画面の並び順にそのまま反映されます。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg hover:bg-slate-200/70 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 本体スクロール領域 */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs sm:text-sm font-bold flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* 既存商品にリスト外の大カテゴリーがある場合のワンクリック取込バナー */}
          {remainingUnlisted.length > 0 && (
            <div className="p-3.5 rounded-xl bg-sky-50 border border-sky-200 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-extrabold text-sky-900">
                <Sparkles className="w-4 h-4 text-sky-600" />
                <span>登録済み商品に「リスト外」の大カテゴリーが見つかりました</span>
              </div>
              <p className="text-[11px] text-sky-800">
                ボタンをクリックすると、そのまま大カテゴリーリストへ追加できます（または既存の大カテゴリー名をリネームして統一することもできます）。
              </p>
              <div className="flex flex-wrap gap-2">
                {remainingUnlisted.map(u => (
                  <button
                    key={u.category}
                    type="button"
                    onClick={() =>
                      addMajor(
                        u.category,
                        u.subCategories.length > 0 ? u.subCategories : [u.category]
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white hover:bg-sky-100 text-sky-900 border border-sky-300 text-xs font-bold shadow-2xs transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5 text-sky-600" />
                    <span>「{u.category}」をリストに追加</span>
                    <span className="text-[10px] text-sky-700 font-semibold">({u.count}品目)</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* 大カテゴリーごとの編集カード一覧 */}
          <div className="space-y-3">
            {items.map((major, mIdx) => {
              const style = getCategoryStyle(major.name);
              const majorUsedCount = major.originalName ? majorCounts[major.originalName] || 0 : 0;
              const isMajorRenamed = Boolean(
                major.originalName && major.name.trim() && major.originalName !== major.name.trim()
              );

              return (
                <div
                  key={major.uid}
                  className={`rounded-xl border-2 p-3.5 space-y-3 ${style.cardBg} ${style.cardBorder}`}
                >
                  {/* 大カテゴリーヘッダー行 */}
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-black text-slate-500 w-6 text-center tabular-nums">
                      {mIdx + 1}
                    </span>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={mIdx === 0}
                        onClick={() => moveMajor(mIdx, -1)}
                        className="p-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 disabled:opacity-30"
                        title="大カテゴリーを1つ上へ"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={mIdx === items.length - 1}
                        onClick={() => moveMajor(mIdx, 1)}
                        className="p-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 disabled:opacity-30"
                        title="大カテゴリーを1つ下へ"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="flex-1 min-w-[12rem]">
                      <input
                        type="text"
                        value={major.name}
                        onChange={e => updateMajorName(major.uid, e.target.value)}
                        placeholder="大カテゴリー名（例: ハード系）"
                        className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-sm font-extrabold text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
                      />
                    </div>

                    <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-white/90 text-slate-700 border border-slate-200 tabular-nums">
                      {majorUsedCount}品目
                    </span>

                    {isMajorRenamed && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-600 text-white">
                        変更前: {major.originalName}
                      </span>
                    )}

                    <button
                      type="button"
                      onClick={() => deleteMajor(major)}
                      className="p-1.5 rounded-lg bg-white/90 text-red-600 hover:bg-red-50 border border-red-200 transition-colors"
                      title="この大カテゴリーを削除"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  {/* 中カテゴリー（生地の種類）リスト */}
                  <div className="pl-3 sm:pl-8 space-y-1.5">
                    <div className="text-[11px] font-bold text-slate-600 mb-1">
                      中カテゴリー（生地の種類）
                    </div>
                    {major.subs.map((sub, sIdx) => {
                      const subUsedKey =
                        major.originalName && sub.originalName
                          ? `${major.originalName}___${sub.originalName}`
                          : '';
                      const subUsedCount = subUsedKey ? subCounts[subUsedKey] || 0 : 0;
                      const isSubRenamed = Boolean(
                        sub.originalName && sub.name.trim() && sub.originalName !== sub.name.trim()
                      );

                      return (
                        <div
                          key={sub.uid}
                          className="flex flex-wrap items-center gap-1.5 bg-white/85 border border-slate-200/90 rounded-lg px-2 py-1.5"
                        >
                          <span className="text-[10px] font-mono text-slate-400 w-5 text-center">
                            {sIdx + 1}
                          </span>
                          <button
                            type="button"
                            disabled={sIdx === 0}
                            onClick={() => moveSub(major.uid, sIdx, -1)}
                            className="p-1 rounded bg-slate-50 border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-30"
                            title="上へ移動"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={sIdx === major.subs.length - 1}
                            onClick={() => moveSub(major.uid, sIdx, 1)}
                            className="p-1 rounded bg-slate-50 border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-30"
                            title="下へ移動"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>

                          <input
                            type="text"
                            value={sub.name}
                            onChange={e => updateSubName(major.uid, sub.uid, e.target.value)}
                            placeholder="中カテゴリー名（例: バゲット生地）"
                            className="flex-1 min-w-[10rem] px-2.5 py-1 bg-white border border-slate-300 rounded-md text-xs sm:text-sm font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-500"
                          />

                          {subUsedCount > 0 && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 tabular-nums">
                              {subUsedCount}品目
                            </span>
                          )}

                          {isSubRenamed && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300">
                              旧: {sub.originalName}
                            </span>
                          )}

                          <button
                            type="button"
                            onClick={() => deleteSub(major, sub)}
                            className="p-1 rounded text-red-500 hover:bg-red-50 transition-colors"
                            title="中カテゴリーを削除"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}

                    <button
                      type="button"
                      onClick={() => addSub(major.uid)}
                      className="mt-1 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-amber-50 text-amber-900 border border-dashed border-amber-400 text-xs font-bold transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>中カテゴリー（生地）を追加</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => addMajor('', [''])}
            className="w-full py-2.5 rounded-xl border-2 border-dashed border-slate-300 hover:border-blue-400 hover:bg-blue-50/40 text-slate-700 hover:text-blue-700 font-bold text-sm flex items-center justify-center gap-1.5 transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>新しい大カテゴリーを追加</span>
          </button>
        </div>

        {/* フッター */}
        <div className="px-5 py-3.5 border-t bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={syncProducts}
                onChange={e => setSyncProducts(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <span>名称変更したカテゴリーを登録済み商品マスタにも自動反映する</span>
            </label>

            <button
              type="button"
              onClick={handleResetToDefault}
              className="inline-flex items-center gap-1 text-xs font-bold text-slate-500 hover:text-slate-800 px-2 py-1 rounded-lg hover:bg-slate-200/70 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>初期プリセットに戻す</span>
            </button>
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSaving}
              className="px-4 py-2 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-700 text-sm font-bold transition-colors"
            >
              キャンセル
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-bold shadow flex items-center gap-1.5 transition-colors"
            >
              {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              <span>{isSaving ? '保存中...' : 'カテゴリー設定を保存する'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

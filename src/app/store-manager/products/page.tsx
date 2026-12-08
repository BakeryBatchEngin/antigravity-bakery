'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import Link from 'next/link';
import { useAuth } from '@/contexts/AuthContext';
import {
  CategoryGroup,
  PRODUCT_CATEGORY_GROUPS,
  getSubCategoriesForMajor,
  getDefaultSubCategory,
  getCategoryStyle,
  formatCostPrice,
  normalizeCostPrice,
  createCategoryComparator,
} from '@/lib/productCategories';
import CategoryEditorModal, { UnlistedMajorInfo } from '@/components/products/CategoryEditorModal';
import ExcelImportPreviewModal, {
  ExcelImportPreviewData,
} from '@/components/products/ExcelImportPreviewModal';
import {
  Plus,
  Upload,
  Download,
  Search,
  Edit2,
  Trash2,
  X,
  Loader2,
  AlertCircle,
  CheckCircle2,
  ArrowLeft,
  Tag,
  Layers,
  ArrowUpDown,
  Settings2,
} from 'lucide-react';

interface SalesProduct {
  id: number;
  product_code: string;
  product_name: string;
  retail_price: number;
  cost_price: number;
  category: string;
  sub_category: string;
  characteristics: string;
  alias_1?: string;
  alias_2?: string;
  alias_3?: string;
}

export default function SalesProductsMasterPage() {
  const { user } = useAuth();
  const isStoreManager = user?.role === 'store_loss_manager';
  const isAreaManager = user?.role === 'area_loss_manager';
  const isHqViewer = user?.role === 'hq_loss_viewer';
  const isReadOnly = isStoreManager || isAreaManager || isHqViewer;
  // カテゴリー編集モードは企業ロス統括管理者（およびシステム管理権限）のみ許可
  const canEditCategories =
    user?.role === 'company_loss_manager' || user?.role === 'admin' || user?.role === 'super_admin';

  const [products, setProducts] = useState<SalesProduct[]>([]);
  const [categoryGroups, setCategoryGroups] = useState<CategoryGroup[]>(() =>
    PRODUCT_CATEGORY_GROUPS.map(g => ({ category: g.category, subCategories: [...g.subCategories] }))
  );
  const [majorCounts, setMajorCounts] = useState<Record<string, number>>({});
  const [subCounts, setSubCounts] = useState<Record<string, number>>({});
  const [unlistedMajors, setUnlistedMajors] = useState<UnlistedMajorInfo[]>([]);

  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('ALL');
  const [selectedSubCategory, setSelectedSubCategory] = useState('ALL');
  const [onlyUnregisteredCost, setOnlyUnregisteredCost] = useState(false);
  const [sortBy, setSortBy] = useState<'category' | 'code'>('category');

  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // カテゴリー編集モーダル用ステート
  const [isCategoryModalOpen, setIsCategoryModalOpen] = useState(false);

  // Excel一括取込プレビュー確認モーダル用ステート
  const [pendingImportFile, setPendingImportFile] = useState<File | null>(null);
  const [importPreview, setImportPreview] = useState<ExcelImportPreviewData | null>(null);
  const [isCommittingImport, setIsCommittingImport] = useState(false);

  // 商品登録・編集モーダル用ステート
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [formCode, setFormCode] = useState('');
  const [formName, setFormName] = useState('');
  const [formPrice, setFormPrice] = useState<string>('0');
  const [formCostPrice, setFormCostPrice] = useState<string>('0');
  const [formCategory, setFormCategory] = useState('');
  const [formSubCategory, setFormSubCategory] = useState('');
  const [formCharacteristics, setFormCharacteristics] = useState('');
  const [formAlias1, setFormAlias1] = useState('');
  const [formAlias2, setFormAlias2] = useState('');
  const [formAlias3, setFormAlias3] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);

  const fetchAll = async () => {
    setLoading(true);
    try {
      const [prodRes, catRes] = await Promise.all([
        fetch('/api/sales-products'),
        fetch('/api/sales-products/categories'),
      ]);

      const prodData = await prodRes.json();
      if (!prodRes.ok) {
        setMessage({ type: 'error', text: prodData.error || 'マスタの取得に失敗しました。' });
      } else {
        setProducts(prodData.products || []);
      }

      if (catRes.ok) {
        const catData = await catRes.json();
        if (Array.isArray(catData.groups) && catData.groups.length > 0) {
          setCategoryGroups(catData.groups);
        }
        setMajorCounts(catData.majorCounts || {});
        setSubCounts(catData.subCounts || {});
        setUnlistedMajors(catData.unlistedMajors || []);
      }
    } catch (err: any) {
      console.error(err);
      setMessage({ type: 'error', text: '通信エラーが発生しました。' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAll();
  }, []);

  // 企業ごとの大カテゴリー・全中カテゴリー一覧
  const majorCategoriesList = useMemo(
    () => categoryGroups.map(g => g.category),
    [categoryGroups]
  );

  const allSubCategoriesList = useMemo(
    () => Array.from(new Set(categoryGroups.flatMap(g => [...g.subCategories]))),
    [categoryGroups]
  );

  // 新規作成モーダルを開く
  const openCreateModal = () => {
    setEditingId(null);
    let nextNum = products.length + 1;
    for (const p of products) {
      const m = p.product_code.match(/^S-(\d+)$/i);
      if (m) {
        nextNum = Math.max(nextNum, parseInt(m[1], 10) + 1);
      }
    }
    setFormCode(`S-${String(nextNum).padStart(3, '0')}`);
    setFormName('');
    setFormPrice('0');
    setFormCostPrice('0');
    setFormCategory('');
    setFormSubCategory('');
    setFormCharacteristics('');
    setFormAlias1('');
    setFormAlias2('');
    setFormAlias3('');
    setIsModalOpen(true);
  };

  // 編集モーダルを開く
  const openEditModal = (product: SalesProduct) => {
    setEditingId(product.id);
    setFormCode(product.product_code);
    setFormName(product.product_name);
    setFormPrice(String(product.retail_price ?? 0));
    setFormCostPrice(String(normalizeCostPrice(product.cost_price)));
    setFormCategory(product.category || '');
    setFormSubCategory(product.sub_category || '');
    setFormCharacteristics(product.characteristics || '');
    setFormAlias1(product.alias_1 || '');
    setFormAlias2(product.alias_2 || '');
    setFormAlias3(product.alias_3 || '');
    setIsModalOpen(true);
  };

  // 大カテゴリー変更時に中カテゴリー（生地の種類）を連動更新
  const handleFormCategoryChange = (nextCat: string) => {
    setFormCategory(nextCat);
    if (!nextCat) {
      setFormSubCategory('');
      return;
    }
    const allowedSubs = getSubCategoriesForMajor(nextCat, categoryGroups);
    if (allowedSubs.length === 1) {
      setFormSubCategory(allowedSubs[0]);
    } else if (!allowedSubs.includes(formSubCategory)) {
      setFormSubCategory(getDefaultSubCategory(nextCat, categoryGroups));
    }
  };

  // 1件保存（新規・更新）
  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formCode.trim() || !formName.trim()) {
      alert('「商品コード」と「商品名」を入力してください。');
      return;
    }

    setIsSaving(true);
    setMessage(null);
    try {
      const res = await fetch('/api/sales-products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save',
          id: editingId,
          product_code: formCode.trim(),
          product_name: formName.trim(),
          retail_price: Number(formPrice) || 0,
          cost_price: normalizeCostPrice(formCostPrice),
          category: formCategory.trim(),
          sub_category: formSubCategory.trim(),
          characteristics: formCharacteristics.trim(),
          alias_1: formAlias1.trim(),
          alias_2: formAlias2.trim(),
          alias_3: formAlias3.trim(),
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '保存に失敗しました。');
      }

      setIsModalOpen(false);
      setMessage({
        type: 'success',
        text: editingId
          ? `「${formName.trim()}」の情報を更新しました。`
          : `「${formName.trim()}」（コード: ${formCode.trim()}）を登録しました。`,
      });
      await fetchAll();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setIsSaving(false);
    }
  };

  // 削除
  const handleDeleteProduct = async (product: SalesProduct) => {
    if (!confirm(`販売商品「${product.product_name}（${product.product_code}）」をマスタから削除しますか？`)) {
      return;
    }

    setMessage(null);
    try {
      const res = await fetch('/api/sales-products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', id: product.id }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '削除に失敗しました。');
      }
      setMessage({ type: 'success', text: `「${product.product_name}」を削除しました。` });
      await fetchAll();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    }
  };

  // Excel一括インポート（ステップ1：ファイル解析＆プレビュー確認モーダル表示・DB非変更）
  const handleExcelFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsImporting(true);
    setMessage(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('mode', 'preview');

      const res = await fetch('/api/sales-products/import', {
        method: 'POST',
        body: formData,
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Excelの解析に失敗しました。');
      }

      setPendingImportFile(file);
      setImportPreview(data as ExcelImportPreviewData);
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setIsImporting(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  // Excel一括インポート（キャンセル）
  const handleCancelImportPreview = () => {
    if (isCommittingImport) return;
    setPendingImportFile(null);
    setImportPreview(null);
  };

  // Excel一括インポート（ステップ2：ユーザー確認後の書き換え実行）
  const handleConfirmImportCommit = async () => {
    if (!pendingImportFile) return;

    setIsCommittingImport(true);
    setMessage(null);
    try {
      const formData = new FormData();
      formData.append('file', pendingImportFile);
      formData.append('mode', 'commit');

      const res = await fetch('/api/sales-products/import', {
        method: 'POST',
        body: formData,
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Excelの書き換え実行に失敗しました。');
      }

      setPendingImportFile(null);
      setImportPreview(null);
      setMessage({
        type: 'success',
        text: `Excel一括取込が完了しました！（新規登録: ${data.insertedCount}件 / 更新: ${data.updatedCount}件 / 変更なし: ${data.unchangedCount ?? 0}件 / 合計: ${data.totalCount}件）`,
      });
      await fetchAll();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setIsCommittingImport(false);
    }
  };

  // カテゴリー編集完了コールバック
  const handleCategoriesSaved = async (nextGroups: CategoryGroup[], syncedProductCount: number) => {
    setCategoryGroups(nextGroups);
    setMessage({
      type: 'success',
      text:
        syncedProductCount > 0
          ? `大カテゴリー・中カテゴリー設定を保存し、登録済み商品 ${syncedProductCount}件 にも名称変更を自動反映しました！`
          : '大カテゴリー・中カテゴリー設定を保存しました！（ロス入力画面の並び順にも即時反映されます）',
    });
    await fetchAll();
  };

  // 原価未登録（0円）の商品数
  const unregisteredCostCount = useMemo(
    () => products.filter(p => normalizeCostPrice(p.cost_price) <= 0).length,
    [products]
  );

  // フィルタ用：存在する大カテゴリー一覧（自社定義＋万が一のリスト外値）
  const availableCategories = useMemo(() => {
    const extra = products
      .map(p => (p.category || '').trim())
      .filter(c => c && !majorCategoriesList.includes(c));
    return Array.from(new Set([...majorCategoriesList, ...extra]));
  }, [products, majorCategoriesList]);

  // フィルタ用：選択中の大カテゴリーに応じた中カテゴリー（生地）一覧
  const availableSubCategories = useMemo(() => {
    if (selectedCategory !== 'ALL' && selectedCategory !== 'UNSET') {
      const fixed = getSubCategoriesForMajor(selectedCategory, categoryGroups);
      const extra = products
        .filter(p => p.category === selectedCategory)
        .map(p => (p.sub_category || '').trim())
        .filter(s => s && !fixed.includes(s));
      return Array.from(new Set([...fixed, ...extra]));
    }
    const extra = products
      .map(p => (p.sub_category || '').trim())
      .filter(s => s && !allSubCategoriesList.includes(s));
    return Array.from(new Set([...allSubCategoriesList, ...extra]));
  }, [products, selectedCategory, categoryGroups, allSubCategoriesList]);

  // 大カテゴリーフィルタ変更時に中カテゴリーフィルタをリセット
  const handleFilterCategoryChange = (val: string) => {
    setSelectedCategory(val);
    setSelectedSubCategory('ALL');
  };

  // フィルタリング＆ソート
  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = products.filter(p => {
      const matchesCategory =
        selectedCategory === 'ALL' ||
        (selectedCategory === 'UNSET' ? !p.category : p.category === selectedCategory);
      const matchesSubCategory =
        selectedSubCategory === 'ALL' ||
        (selectedSubCategory === 'UNSET' ? !p.sub_category : p.sub_category === selectedSubCategory);
      const matchesUnregisteredCost = !onlyUnregisteredCost || normalizeCostPrice(p.cost_price) <= 0;
      const matchesQuery =
        !q ||
        p.product_code.toLowerCase().includes(q) ||
        p.product_name.toLowerCase().includes(q) ||
        (p.category || '').toLowerCase().includes(q) ||
        (p.sub_category || '').toLowerCase().includes(q) ||
        (p.characteristics || '').toLowerCase().includes(q) ||
        (p.alias_1 || '').toLowerCase().includes(q) ||
        (p.alias_2 || '').toLowerCase().includes(q) ||
        (p.alias_3 || '').toLowerCase().includes(q);
      return matchesCategory && matchesSubCategory && matchesUnregisteredCost && matchesQuery;
    });

    if (sortBy === 'category') {
      const comparator = createCategoryComparator(categoryGroups);
      return [...filtered].sort(comparator);
    }
    return [...filtered].sort((a, b) => a.product_code.localeCompare(b.product_code, 'ja', { numeric: true }));
  }, [products, selectedCategory, selectedSubCategory, onlyUnregisteredCost, searchQuery, sortBy, categoryGroups]);

  // モーダル用：選択中の大カテゴリーに対する中カテゴリー選択肢
  const modalSubCategoryOptions = useMemo(() => {
    const fixed = getSubCategoriesForMajor(formCategory, categoryGroups);
    if (formSubCategory && !fixed.includes(formSubCategory)) {
      return [...fixed, formSubCategory];
    }
    return fixed;
  }, [formCategory, formSubCategory, categoryGroups]);

  // モーダル用：リアルタイム参考原価率
  const modalCostRate = useMemo(() => {
    const price = Number(formPrice) || 0;
    const cost = normalizeCostPrice(formCostPrice);
    if (price <= 0 || cost <= 0) return null;
    return (cost / price) * 100;
  }, [formPrice, formCostPrice]);

  return (
    <div className="max-w-7xl mx-auto p-3 sm:p-6 space-y-5">
      {/* ヘッダー領域 */}
      <div className="bg-white rounded-2xl shadow-sm border p-4 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Link
                href="/"
                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 transition-colors"
                title="トップへ戻る"
              >
                <ArrowLeft className="w-5 h-5" />
              </Link>
              <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 flex flex-wrap items-center gap-2">
                <span>🏷️ 販売商品マスタ設定</span>
                <span className="text-xs font-bold px-2.5 py-0.5 bg-rose-100 text-rose-700 rounded-full">
                  ロス管理専用・企業共通
                </span>
                {isAreaManager && (
                  <span className="text-xs font-bold px-2.5 py-0.5 bg-sky-100 text-sky-800 rounded-full border border-sky-300">
                    閲覧専用モード（エリアロス統括マネージャー）
                  </span>
                )}
                {isHqViewer && (
                  <span className="text-xs font-bold px-2.5 py-0.5 bg-teal-100 text-teal-800 rounded-full border border-teal-300">
                    閲覧・ダウンロード専用（本部閲覧）
                  </span>
                )}
                {isStoreManager && (
                  <span className="text-xs font-bold px-2.5 py-0.5 bg-amber-100 text-amber-800 rounded-full border border-amber-300">
                    閲覧・ダウンロード専用（店舗管理者）
                  </span>
                )}
              </h1>
            </div>
            <p className="text-xs sm:text-sm text-slate-500 mt-1.5 ml-8">
              {isReadOnly
                ? `${isHqViewer ? '本部閲覧' : isStoreManager ? '店舗管理者' : 'エリアロス統括マネージャー'}権限のため、販売商品マスタは閲覧・Excel出力（ダウンロード）のみ可能です。（新規登録・編集・削除は企業ロス統括管理者または管理者のみ実行できます）`
                : 'ここに登録された商品（商品名）のみが、各店舗の「オーダー表 一括読込」で取り込まれます。大カテゴリー・中カテゴリー（生地の種類）・商品原価もここから一括管理できます。'}
            </p>
          </div>

          {/* 操作ボタン群 */}
          <div className="flex flex-wrap items-center gap-2">
            <a
              href="/api/sales-products/export"
              className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl font-bold text-xs sm:text-sm flex items-center gap-1.5 transition-colors border border-slate-300"
            >
              <Download className="w-4 h-4" />
              <span>Excel出力（テンプレート）</span>
            </a>

            {canEditCategories && (
              <button
                type="button"
                onClick={() => setIsCategoryModalOpen(true)}
                className="px-3.5 py-2 bg-amber-100 hover:bg-amber-200 text-amber-950 rounded-xl font-bold text-xs sm:text-sm flex items-center gap-1.5 border border-amber-300 transition-colors"
                title="大カテゴリー・中カテゴリー（生地の種類）の追加・編集・並び替え"
              >
                <Settings2 className="w-4 h-4 text-amber-700" />
                <span>カテゴリー編集</span>
                {unlistedMajors.length > 0 && (
                  <span className="text-[10px] font-black px-1.5 py-0.2 rounded-full bg-amber-600 text-white">
                    {unlistedMajors.length}
                  </span>
                )}
              </button>
            )}

            {!isReadOnly && (
              <>
                <input
                  type="file"
                  accept=".xlsx, .xls"
                  ref={fileInputRef}
                  className="hidden"
                  onChange={handleExcelFileSelect}
                />
                <button
                  type="button"
                  disabled={isImporting}
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl font-bold text-xs sm:text-sm flex items-center gap-1.5 shadow-xs transition-colors"
                >
                  {isImporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                  <span>{isImporting ? '内容を確認中...' : 'Excel一括登録・更新'}</span>
                </button>

                <button
                  type="button"
                  onClick={openCreateModal}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold text-xs sm:text-sm flex items-center gap-1.5 shadow-xs transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  <span>新規商品を追加</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* 検索＆2階層カテゴリーフィルタ＆並び順 */}
        <div className="flex flex-col gap-3 pt-2 border-t border-slate-100">
          <div className="flex flex-col lg:flex-row items-stretch lg:items-center gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="商品コード、商品名、大カテゴリー、生地の種類、特性で検索..."
                className="w-full pl-9 pr-4 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* 大カテゴリーフィルタ */}
              <div className="flex items-center gap-1.5">
                <Tag className="w-4 h-4 text-slate-500 flex-shrink-0" />
                <select
                  value={selectedCategory}
                  onChange={e => handleFilterCategoryChange(e.target.value)}
                  className="border border-slate-200 rounded-xl px-3 py-2 text-xs sm:text-sm font-semibold text-slate-700 bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="ALL">全大カテゴリー ({products.length})</option>
                  {availableCategories.map(cat => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                  <option value="UNSET">大カテゴリー未設定</option>
                </select>
              </div>

              {/* 中カテゴリー（生地の種類）フィルタ */}
              <div className="flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-slate-500 flex-shrink-0" />
                <select
                  value={selectedSubCategory}
                  onChange={e => setSelectedSubCategory(e.target.value)}
                  className="border border-slate-200 rounded-xl px-3 py-2 text-xs sm:text-sm font-semibold text-slate-700 bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="ALL">全中カテゴリー（生地）</option>
                  {availableSubCategories.map(sub => (
                    <option key={sub} value={sub}>
                      {sub}
                    </option>
                  ))}
                  <option value="UNSET">生地未設定</option>
                </select>
              </div>

              {/* 並び替え */}
              <div className="flex items-center gap-1.5">
                <ArrowUpDown className="w-4 h-4 text-slate-500 flex-shrink-0" />
                <select
                  value={sortBy}
                  onChange={e => setSortBy(e.target.value as 'category' | 'code')}
                  className="border border-slate-200 rounded-xl px-3 py-2 text-xs sm:text-sm font-semibold text-slate-700 bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="category">カテゴリー順（ロス画面順）</option>
                  <option value="code">商品コード順</option>
                </select>
              </div>
            </div>
          </div>

          {/* 補助ステータスバー（表示件数・原価未登録フィルタ） */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <div>
              表示中: <span className="font-bold text-slate-800">{filteredProducts.length}</span> / {products.length} 品目
            </div>
            {unregisteredCostCount > 0 && (
              <button
                type="button"
                onClick={() => setOnlyUnregisteredCost(prev => !prev)}
                className={`px-2.5 py-1 rounded-full text-xs font-bold border transition-colors ${
                  onlyUnregisteredCost
                    ? 'bg-amber-600 text-white border-amber-700'
                    : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                }`}
              >
                {onlyUnregisteredCost
                  ? `✓ 原価未登録のみ表示中（${unregisteredCostCount}品目）`
                  : `※原価未登録の商品あり（${unregisteredCostCount}品目）— クリックで絞り込み`}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* メッセージ通知 */}
      {message && (
        <div
          className={`p-3.5 rounded-xl flex items-start gap-2.5 text-sm border ${
            message.type === 'error'
              ? 'bg-red-50 text-red-800 border-red-200'
              : 'bg-emerald-50 text-emerald-900 border-emerald-200'
          }`}
        >
          {message.type === 'error' ? (
            <AlertCircle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
          ) : (
            <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0 mt-0.5" />
          )}
          <p className="font-bold">{message.text}</p>
        </div>
      )}

      {/* 商品一覧テーブル */}
      <div className="bg-white rounded-2xl shadow-sm border overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-slate-500 flex flex-col items-center gap-2">
            <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
            <p className="text-sm font-semibold">販売商品マスタを読み込み中...</p>
          </div>
        ) : filteredProducts.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <p className="text-slate-600 font-bold text-base">
              {products.length === 0
                ? 'まだ販売商品マスタが登録されていません。'
                : '条件に一致する商品が見つかりませんでした。'}
            </p>
            {products.length === 0 && (
              <p className="text-slate-500 text-xs sm:text-sm max-w-xl mx-auto">
                {isReadOnly
                  ? '現在登録されている販売商品マスタはありません。（閲覧専用モードです）'
                  : '右上の「Excel出力（テンプレート）」から雛形をダウンロードして「Excel一括登録・更新」で読み込むか、「新規商品を追加」ボタンから登録してください。'}
              </p>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 text-xs font-bold uppercase">
                  <th className="py-3 px-3.5 whitespace-nowrap">商品コード</th>
                  <th className="py-3 px-3.5 whitespace-nowrap">商品名（オーダー表照合名）</th>
                  <th className="py-3 px-3.5 whitespace-nowrap text-right">売価</th>
                  <th className="py-3 px-3.5 whitespace-nowrap text-right">商品原価</th>
                  <th className="py-3 px-3.5 whitespace-nowrap">大カテゴリー</th>
                  <th className="py-3 px-3.5 whitespace-nowrap">中カテゴリー（生地）</th>
                  <th className="py-3 px-3.5">商品の特性（AI分析・認識用）</th>
                  {!isReadOnly && <th className="py-3 px-3.5 text-right whitespace-nowrap">操作</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredProducts.map(product => {
                  const catStyle = getCategoryStyle(product.category, product.product_code);
                  const costVal = normalizeCostPrice(product.cost_price);
                  const costRate =
                    costVal > 0 && product.retail_price > 0
                      ? ((costVal / product.retail_price) * 100).toFixed(1)
                      : null;

                  return (
                    <tr key={product.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 px-3.5 whitespace-nowrap">
                        <span className="font-mono font-bold text-xs px-2 py-1 bg-slate-100 text-slate-800 rounded-md border border-slate-200">
                          {product.product_code}
                        </span>
                      </td>
                      <td className="py-3 px-3.5 font-bold text-slate-900 whitespace-nowrap">
                        <div>{product.product_name}</div>
                        {(product.alias_1 || product.alias_2 || product.alias_3) && (
                          <div className="flex flex-wrap gap-1 mt-1">
                            {[product.alias_1, product.alias_2, product.alias_3]
                              .filter(Boolean)
                              .map((alias, idx) => (
                                <span
                                  key={idx}
                                  className="inline-flex items-center text-[11px] font-normal px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200"
                                >
                                  別名: {alias}
                                </span>
                              ))}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3.5 text-right font-bold text-slate-800 tabular-nums whitespace-nowrap">
                        ¥{(product.retail_price || 0).toLocaleString()}
                      </td>
                      <td className="py-3 px-3.5 text-right tabular-nums whitespace-nowrap">
                        {costVal > 0 ? (
                          <div>
                            <div className="font-bold text-indigo-900">{formatCostPrice(costVal)}</div>
                            {costRate && (
                              <div className="text-[10px] text-slate-400 font-medium">原価率 {costRate}%</div>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400 font-medium">未登録</span>
                        )}
                      </td>
                      <td className="py-3 px-3.5 whitespace-nowrap">
                        {product.category ? (
                          <span
                            className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-bold border ${catStyle.badgeBg}`}
                          >
                            {product.category}
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400">未設定</span>
                        )}
                      </td>
                      <td className="py-3 px-3.5 whitespace-nowrap">
                        {product.sub_category ? (
                          <span className="inline-block px-2.5 py-0.5 rounded-md text-xs font-bold bg-slate-100 text-slate-700 border border-slate-200">
                            {product.sub_category}
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400">未設定</span>
                        )}
                      </td>
                      <td className="py-3 px-3.5 text-slate-600 text-xs sm:text-sm max-w-md">
                        {product.characteristics || (
                          <span className="text-slate-400 text-xs">―</span>
                        )}
                      </td>
                      {!isReadOnly && (
                        <td className="py-3 px-3.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditModal(product)}
                              className="p-1.5 text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                              title="編集"
                            >
                              <Edit2 className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteProduct(product)}
                              className="p-1.5 text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                              title="削除"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 新規作成・編集モーダル */}
      {isModalOpen && !isReadOnly && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-xl w-full max-h-[92vh] overflow-y-auto p-5 sm:p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b pb-3">
              <h3 className="text-lg font-extrabold text-slate-900">
                {editingId ? '販売商品マスタの編集' : '新規販売商品の登録'}
              </h3>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveProduct} className="space-y-4">
              {/* コード・売価・原価 */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    商品コード <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={formCode}
                    onChange={e => setFormCode(e.target.value)}
                    placeholder="例: S-001"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    売価（税抜・円）
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={formPrice}
                    onChange={e => setFormPrice(e.target.value)}
                    placeholder="例: 351"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm font-bold focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-bold text-indigo-800">
                      商品原価（円・小数可）
                    </label>
                    {modalCostRate !== null && (
                      <span className="text-[10px] font-bold text-indigo-600">
                        原価率 {modalCostRate.toFixed(1)}%
                      </span>
                    )}
                  </div>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={formCostPrice}
                    onChange={e => setFormCostPrice(e.target.value)}
                    placeholder="例: 105.5"
                    className="w-full px-3 py-2 border border-indigo-300 bg-indigo-50/30 rounded-xl text-sm font-bold text-indigo-950 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              {/* 商品名 */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  商品名（オーダー表Excelの照合基準となる正式名称） <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={formName}
                  onChange={e => setFormName(e.target.value)}
                  placeholder="例: バゲット"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm font-bold focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              {/* 2階層カテゴリー（大カテゴリー → 中カテゴリー：生地の種類） */}
              <div className="p-3.5 bg-amber-50/60 rounded-xl border border-amber-200/80 space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-bold text-amber-950">
                    商品カテゴリー（2階層：ロス入力画面の並び順に使用）
                  </label>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      大カテゴリー
                    </label>
                    <select
                      value={formCategory}
                      onChange={e => handleFormCategoryChange(e.target.value)}
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-500"
                    >
                      <option value="">-- 未設定 --</option>
                      {majorCategoriesList.map(cat => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                      {formCategory && !majorCategoriesList.includes(formCategory) && (
                        <option value={formCategory}>{formCategory}（リスト外）</option>
                      )}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      中カテゴリー（生地の種類）
                    </label>
                    <select
                      value={formSubCategory}
                      onChange={e => setFormSubCategory(e.target.value)}
                      disabled={!formCategory}
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:bg-slate-100 disabled:text-slate-400"
                    >
                      <option value="">
                        {formCategory ? '-- 未設定 --' : '先に大カテゴリーを選択'}
                      </option>
                      {modalSubCategoryOptions.map(sub => {
                        const isCustom = !getSubCategoriesForMajor(formCategory, categoryGroups).includes(sub);
                        return (
                          <option key={sub} value={sub}>
                            {isCustom ? `${sub}（リスト外）` : sub}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                </div>
              </div>

              {/* 別名（エイリアス）登録（最大3つ） */}
              <div className="p-3 bg-blue-50/70 rounded-xl border border-blue-200/80 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-bold text-blue-900">
                    表記ゆれ・別名の登録（任意・最大3つ）
                  </label>
                  <span className="text-[10px] text-blue-600 font-medium">店舗エクセル独自の略称や表記</span>
                </div>
                <p className="text-[11px] text-slate-600 leading-tight">
                  各店舗のエクセルで使われている略称や表記（例: 「ワッサン」「チャバタ大」など）を登録すると、自動的にこの商品として認識されます。
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                  <div>
                    <input
                      type="text"
                      value={formAlias1}
                      onChange={e => setFormAlias1(e.target.value)}
                      placeholder="別名 1 (例: ワッサン)"
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-blue-500 font-medium"
                    />
                  </div>
                  <div>
                    <input
                      type="text"
                      value={formAlias2}
                      onChange={e => setFormAlias2(e.target.value)}
                      placeholder="別名 2"
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-blue-500 font-medium"
                    />
                  </div>
                  <div>
                    <input
                      type="text"
                      value={formAlias3}
                      onChange={e => setFormAlias3(e.target.value)}
                      placeholder="別名 3"
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-blue-500 font-medium"
                    />
                  </div>
                </div>
              </div>

              {/* 商品の特性 */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  商品の特性（AI分析・カメラ認識用の自由記述）
                </label>
                <textarea
                  rows={3}
                  value={formCharacteristics}
                  onChange={e => setFormCharacteristics(e.target.value)}
                  placeholder="例: 看板商品のため夕方まで欠品厳禁。残っても翌日ラスクに加工可能。見た目は細長いフランスパンでクープ3本。"
                  className="w-full p-3 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-bold"
                >
                  キャンセル
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-bold shadow flex items-center gap-1.5"
                >
                  {isSaving && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{editingId ? '更新する' : '登録する'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 企業ロス管理者限定：大カテゴリー・中カテゴリー編集モーダル */}
      {canEditCategories && (
        <CategoryEditorModal
          isOpen={isCategoryModalOpen}
          onClose={() => setIsCategoryModalOpen(false)}
          initialGroups={categoryGroups}
          majorCounts={majorCounts}
          subCounts={subCounts}
          unlistedMajors={unlistedMajors}
          onSaved={handleCategoriesSaved}
        />
      )}

      {/* Excel一括取込 書き換え内容プレビュー確認モーダル */}
      <ExcelImportPreviewModal
        isOpen={Boolean(importPreview)}
        preview={importPreview}
        isCommitting={isCommittingImport}
        onCancel={handleCancelImportPreview}
        onConfirm={handleConfirmImportCommit}
      />
    </div>
  );
}

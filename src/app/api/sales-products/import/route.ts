import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getSessionUser } from '@/lib/session';
import { resolveLossStoreId } from '@/lib/lossStore';
import { cleanTrimming } from '@/lib/productNormalizer';
import {
  normalizeCostPrice,
  formatCostPrice,
  buildCategoryGroupsFromRows,
} from '@/lib/productCategories';
import ExcelJS from 'exceljs';

async function resolveTenantId(db: any, user: any): Promise<number | null> {
  if (user.tenant_id) return Number(user.tenant_id);
  const resolved = await resolveLossStoreId(db, user);
  if (resolved.storeId) {
    const store = await db.get('SELECT tenant_id FROM stores WHERE id = ?', [resolved.storeId]);
    if (store?.tenant_id) return Number(store.tenant_id);
  }
  return null;
}

interface FieldChange {
  field: string;
  label: string;
  before: string;
  after: string;
}

interface PreviewRow {
  rowNumber: number;
  status: 'insert' | 'update' | 'unchanged';
  productCode: string;
  productName: string;
  retailPrice: number;
  costPrice: number;
  category: string;
  subCategory: string;
  characteristics: string;
  changes: FieldChange[];
  warning: string | null;
}

const fmtText = (v: string) => (v ? v : '（未設定）');
const fmtYen = (v: number) => `¥${Number(v || 0).toLocaleString()}`;
const fmtCost = (v: number) => (v > 0 ? formatCostPrice(v) : '未登録');

export async function POST(req: Request) {
  try {
    const { user, error } = await getSessionUser();
    if (error || !user) {
      return NextResponse.json({ error: '認証エラー：ログインし直してください。' }, { status: 401 });
    }

    if (!['company_loss_manager', 'admin', 'super_admin'].includes(user.role)) {
      return NextResponse.json({ error: '販売商品マスタの一括登録権限がありません。' }, { status: 403 });
    }

    const formData = await req.formData();
    const file = formData.get('file') as File | null;
    // 安全のため未指定時は DB を変更しない 'preview' モードを既定とする
    const mode = String(formData.get('mode') || 'preview').trim().toLowerCase();
    if (mode !== 'preview' && mode !== 'commit') {
      return NextResponse.json({ error: '不正なモードが指定されました。' }, { status: 400 });
    }
    if (!file) {
      return NextResponse.json({ error: 'Excelファイルが選択されていません。' }, { status: 400 });
    }

    const db = await getDb();
    const tenantId = await resolveTenantId(db, user);
    if (!tenantId) {
      return NextResponse.json({ error: '所属企業が特定できません。' }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(arrayBuffer) as any);
    const worksheet = workbook.worksheets[0];

    if (!worksheet || worksheet.rowCount < 2) {
      return NextResponse.json(
        { error: 'Excelファイルにデータ行が見つかりません。' },
        { status: 400 }
      );
    }

    // セルから安全にテキストを取得し、全角・半角スペースをトリムするヘルパー
    const getCellText = (cell: any): string => {
      if (!cell || cell.value === null || cell.value === undefined) return '';
      let str = '';
      if (typeof cell.value === 'object') {
        if ('richText' in cell.value) str = cell.value.richText.map((t: any) => t.text).join('');
        else if ('text' in cell.value) str = String(cell.value.text ?? '');
        else if ('result' in cell.value) str = String(cell.value.result ?? '');
        else str = String(cell.value);
      } else {
        str = String(cell.value);
      }
      return cleanTrimming(str);
    };

    // 1行目のヘッダーから列インデックスを特定（1始まり。未存在列は -1 のままにして既存DB値を保護）
    const headerRow = worksheet.getRow(1);
    let codeCol = -1;
    let nameCol = -1;
    let priceCol = -1;
    let costCol = -1;
    let catCol = -1;
    let subCatCol = -1;
    let charCol = -1;
    let alias1Col = -1;
    let alias2Col = -1;
    let alias3Col = -1;
    let matchedAnyHeader = false;

    for (let c = 1; c <= headerRow.cellCount; c++) {
      const h = getCellText(headerRow.getCell(c));
      const hl = h.toLowerCase();
      if (!h) continue;

      if (h.includes('コード') || hl === 'product_code') {
        codeCol = c;
        matchedAnyHeader = true;
      } else if (h.includes('別名1') || hl === 'alias_1' || hl === 'alias1') {
        alias1Col = c;
        matchedAnyHeader = true;
      } else if (h.includes('別名2') || hl === 'alias_2' || hl === 'alias2') {
        alias2Col = c;
        matchedAnyHeader = true;
      } else if (h.includes('別名3') || hl === 'alias_3' || hl === 'alias3') {
        alias3Col = c;
        matchedAnyHeader = true;
      } else if (h.includes('商品名') || hl === 'product_name') {
        nameCol = c;
        matchedAnyHeader = true;
      } else if (h.includes('原価') || hl === 'cost_price' || hl === 'cost') {
        costCol = c;
        matchedAnyHeader = true;
      } else if (h.includes('価格') || h.includes('売価') || h.includes('単価') || hl === 'retail_price') {
        priceCol = c;
        matchedAnyHeader = true;
      } else if (
        h.includes('中カテゴリ') ||
        h.includes('サブカテゴリ') ||
        h.includes('生地') ||
        hl === 'sub_category' ||
        hl === 'subcategory'
      ) {
        subCatCol = c;
        matchedAnyHeader = true;
      } else if (h.includes('大カテゴリ') || h.includes('カテゴリ') || hl === 'category') {
        catCol = c;
        matchedAnyHeader = true;
      } else if (h.includes('特性') || h.includes('特徴') || h.includes('メモ') || hl === 'characteristics') {
        charCol = c;
        matchedAnyHeader = true;
      }
    }

    // ヘッダーが1つも認識できなかった旧フォーマットのみ従来位置（A〜E列）へフォールバック
    if (!matchedAnyHeader) {
      codeCol = 1;
      nameCol = 2;
      priceCol = 3;
      catCol = 4;
      charCol = 5;
    } else {
      if (codeCol === -1) codeCol = 1;
      if (nameCol === -1) nameCol = 2;
    }

    const hasPriceCol = priceCol > 0;
    const hasCostCol = costCol > 0;
    const hasCatCol = catCol > 0;
    const hasSubCatCol = subCatCol > 0;
    const hasCharCol = charCol > 0;
    const hasAlias1Col = alias1Col > 0;
    const hasAlias2Col = alias2Col > 0;
    const hasAlias3Col = alias3Col > 0;

    // プレビュー画面に表示するための認識列・保護列リストを作成
    const detectedColumns: string[] = ['商品コード', '商品名'];
    const preservedColumns: string[] = [];
    if (hasPriceCol) detectedColumns.push('売価');
    else preservedColumns.push('売価');
    if (hasCostCol) detectedColumns.push('商品原価');
    else preservedColumns.push('商品原価');
    if (hasCatCol) detectedColumns.push('大カテゴリー');
    else preservedColumns.push('大カテゴリー');
    if (hasSubCatCol) detectedColumns.push('中カテゴリー（生地）');
    else preservedColumns.push('中カテゴリー（生地）');
    if (hasCharCol) detectedColumns.push('商品の特性');
    else preservedColumns.push('商品の特性');
    if (hasAlias1Col || hasAlias2Col || hasAlias3Col) detectedColumns.push('別名');
    else preservedColumns.push('別名1〜3');

    interface ParsedItem {
      rowNumber: number;
      productCode: string;
      productName: string;
      retailPrice: number;
      costPrice: number;
      category: string;
      subCategory: string;
      characteristics: string;
      alias1: string;
      alias2: string;
      alias3: string;
    }

    // 同一ファイル内に同じ商品コードが重複していた場合は後の行を優先して1件に集約
    const dedupMap = new Map<string, ParsedItem>();
    for (let r = 2; r <= worksheet.rowCount; r++) {
      const row = worksheet.getRow(r);
      const productCode = getCellText(row.getCell(codeCol));
      const productName = getCellText(row.getCell(nameCol));
      if (!productCode || !productName) continue;

      const rawPrice = hasPriceCol ? getCellText(row.getCell(priceCol)).replace(/[,¥￥円\s]/g, '') : '';
      const retailPrice = Math.max(0, Math.round(Number(rawPrice) || 0));
      const costPrice = hasCostCol ? normalizeCostPrice(getCellText(row.getCell(costCol))) : 0;
      const category = hasCatCol ? getCellText(row.getCell(catCol)) : '';
      const subCategory = hasSubCatCol ? getCellText(row.getCell(subCatCol)) : '';
      const characteristics = hasCharCol ? getCellText(row.getCell(charCol)) : '';
      const alias1 = hasAlias1Col ? getCellText(row.getCell(alias1Col)) : '';
      const alias2 = hasAlias2Col ? getCellText(row.getCell(alias2Col)) : '';
      const alias3 = hasAlias3Col ? getCellText(row.getCell(alias3Col)) : '';

      dedupMap.set(productCode, {
        rowNumber: r,
        productCode,
        productName,
        retailPrice,
        costPrice,
        category,
        subCategory,
        characteristics,
        alias1,
        alias2,
        alias3,
      });
    }
    const items: ParsedItem[] = Array.from(dedupMap.values());

    if (items.length === 0) {
      return NextResponse.json(
        { error: '有効な商品データ（「商品コード」と「商品名」が両方入力された行）が見つかりませんでした。' },
        { status: 400 }
      );
    }

    // 自社の既存商品マスタを1回のクエリで一括取得し、差分判定・更新を高速化
    const existingAll = await db.all(
      `SELECT id, product_code, product_name, retail_price, cost_price, category, sub_category, characteristics, alias_1, alias_2, alias_3
       FROM store_products
       WHERE tenant_id = ?`,
      [tenantId]
    );

    const existingByCode = new Map<string, any>();
    const existingByName = new Map<string, any>();
    for (const row of existingAll || []) {
      const normalized = {
        id: Number(row.id),
        product_code: cleanTrimming(row.product_code),
        product_name: cleanTrimming(row.product_name),
        retail_price: Number(row.retail_price ?? 0),
        cost_price: normalizeCostPrice(row.cost_price),
        category: cleanTrimming(row.category),
        sub_category: cleanTrimming(row.sub_category),
        characteristics: cleanTrimming(row.characteristics),
        alias_1: cleanTrimming(row.alias_1),
        alias_2: cleanTrimming(row.alias_2),
        alias_3: cleanTrimming(row.alias_3),
      };
      existingByCode.set(normalized.product_code, normalized);
      existingByName.set(normalized.product_name, normalized);
    }

    // 自社の2階層カテゴリー定義を取得（プレビュー時の未定義カテゴリー注意表示用）
    let catRows: any[] = [];
    try {
      catRows = await db.all(
        `SELECT major_category, sub_category, major_sort_order, sub_sort_order
         FROM store_product_categories
         WHERE tenant_id = ?
         ORDER BY major_sort_order ASC, sub_sort_order ASC, id ASC`,
        [tenantId]
      );
    } catch {
      catRows = [];
    }
    const categoryGroups = buildCategoryGroupsFromRows(catRows);
    const definedMajorMap = new Map<string, Set<string>>();
    for (const g of categoryGroups) {
      definedMajorMap.set(g.category, new Set(g.subCategories));
    }

    // 既存レコード更新時、Excelに含まれない列は既存DB値を保持するヘルパー
    const mergeWithExisting = (existing: any, item: ParsedItem) => ({
      productCode: item.productCode,
      productName: item.productName,
      retailPrice: hasPriceCol ? item.retailPrice : existing.retail_price,
      costPrice: hasCostCol ? item.costPrice : existing.cost_price,
      category: hasCatCol ? item.category : existing.category,
      subCategory: hasSubCatCol ? item.subCategory : existing.sub_category,
      characteristics: hasCharCol ? item.characteristics : existing.characteristics,
      alias1: hasAlias1Col ? item.alias1 : existing.alias_1,
      alias2: hasAlias2Col ? item.alias2 : existing.alias_2,
      alias3: hasAlias3Col ? item.alias3 : existing.alias_3,
    });

    const computeChanges = (existing: any, merged: ReturnType<typeof mergeWithExisting>): FieldChange[] => {
      const changes: FieldChange[] = [];
      if (existing.product_code !== merged.productCode) {
        changes.push({ field: 'product_code', label: '商品コード', before: existing.product_code, after: merged.productCode });
      }
      if (existing.product_name !== merged.productName) {
        changes.push({ field: 'product_name', label: '商品名', before: existing.product_name, after: merged.productName });
      }
      if (existing.retail_price !== merged.retailPrice) {
        changes.push({ field: 'retail_price', label: '売価', before: fmtYen(existing.retail_price), after: fmtYen(merged.retailPrice) });
      }
      if (existing.cost_price !== merged.costPrice) {
        changes.push({ field: 'cost_price', label: '商品原価', before: fmtCost(existing.cost_price), after: fmtCost(merged.costPrice) });
      }
      if (existing.category !== merged.category) {
        changes.push({ field: 'category', label: '大カテゴリー', before: fmtText(existing.category), after: fmtText(merged.category) });
      }
      if (existing.sub_category !== merged.subCategory) {
        changes.push({ field: 'sub_category', label: '中カテゴリー（生地）', before: fmtText(existing.sub_category), after: fmtText(merged.subCategory) });
      }
      if (existing.characteristics !== merged.characteristics) {
        changes.push({ field: 'characteristics', label: '商品の特性', before: fmtText(existing.characteristics), after: fmtText(merged.characteristics) });
      }
      if (existing.alias_1 !== merged.alias1) {
        changes.push({ field: 'alias_1', label: '別名1', before: fmtText(existing.alias_1), after: fmtText(merged.alias1) });
      }
      if (existing.alias_2 !== merged.alias2) {
        changes.push({ field: 'alias_2', label: '別名2', before: fmtText(existing.alias_2), after: fmtText(merged.alias2) });
      }
      if (existing.alias_3 !== merged.alias3) {
        changes.push({ field: 'alias_3', label: '別名3', before: fmtText(existing.alias_3), after: fmtText(merged.alias3) });
      }
      return changes;
    };

    // ===== 1. 全行の差分計画を作成（preview と commit で完全一致させる） =====
    type PlannedOp =
      | {
          kind: 'insert';
          item: ParsedItem;
          preview: PreviewRow;
        }
      | {
          kind: 'update_by_code';
          targetId: number;
          deleteConflictId: number | null;
          merged: ReturnType<typeof mergeWithExisting>;
          preview: PreviewRow;
        }
      | {
          kind: 'update_by_name';
          targetId: number;
          oldCode: string;
          merged: ReturnType<typeof mergeWithExisting>;
          preview: PreviewRow;
        }
      | {
          kind: 'unchanged';
          preview: PreviewRow;
        };

    const plannedOps: PlannedOp[] = [];
    const unlistedCategoriesSet = new Set<string>();
    const unlistedSubCategoriesSet = new Set<string>();

    let insertCount = 0;
    let updateCount = 0;
    let unchangedCount = 0;
    let mergeDeleteCount = 0;

    // 同一ファイル内の連続更新にも整合するようシミュレーション用Mapで追跡
    const simByCode = new Map(existingByCode);
    const simByName = new Map(existingByName);

    for (const item of items) {
      const byCode = simByCode.get(item.productCode);
      const byName = simByName.get(item.productName);

      if (byCode) {
        const merged = mergeWithExisting(byCode, item);
        const changes = computeChanges(byCode, merged);
        const isConflict = Boolean(byName && byName.id !== byCode.id);
        const warning = isConflict
          ? `同名商品「${item.productName}」（旧コード: ${byName.product_code}）を統合して更新します`
          : null;

        if (merged.category && !definedMajorMap.has(merged.category)) {
          unlistedCategoriesSet.add(merged.category);
        } else if (merged.category && merged.subCategory && !definedMajorMap.get(merged.category)?.has(merged.subCategory)) {
          unlistedSubCategoriesSet.add(`${merged.category} / ${merged.subCategory}`);
        }

        if (changes.length === 0 && !isConflict) {
          unchangedCount++;
          plannedOps.push({
            kind: 'unchanged',
            preview: {
              rowNumber: item.rowNumber,
              status: 'unchanged',
              productCode: merged.productCode,
              productName: merged.productName,
              retailPrice: merged.retailPrice,
              costPrice: merged.costPrice,
              category: merged.category,
              subCategory: merged.subCategory,
              characteristics: merged.characteristics,
              changes: [],
              warning: null,
            },
          });
        } else {
          updateCount++;
          if (isConflict) mergeDeleteCount++;
          plannedOps.push({
            kind: 'update_by_code',
            targetId: byCode.id,
            deleteConflictId: isConflict ? byName.id : null,
            merged,
            preview: {
              rowNumber: item.rowNumber,
              status: 'update',
              productCode: merged.productCode,
              productName: merged.productName,
              retailPrice: merged.retailPrice,
              costPrice: merged.costPrice,
              category: merged.category,
              subCategory: merged.subCategory,
              characteristics: merged.characteristics,
              changes,
              warning,
            },
          });

          // シミュレーションMapを更新
          if (isConflict) {
            simByCode.delete(byName.product_code);
            simByName.delete(byName.product_name);
          }
          simByName.delete(byCode.product_name);
          const nextState = {
            id: byCode.id,
            product_code: merged.productCode,
            product_name: merged.productName,
            retail_price: merged.retailPrice,
            cost_price: merged.costPrice,
            category: merged.category,
            sub_category: merged.subCategory,
            characteristics: merged.characteristics,
            alias_1: merged.alias1,
            alias_2: merged.alias2,
            alias_3: merged.alias3,
          };
          simByCode.set(nextState.product_code, nextState);
          simByName.set(nextState.product_name, nextState);
        }
      } else if (byName) {
        const oldCode = byName.product_code;
        const merged = mergeWithExisting(byName, item);
        const changes = computeChanges(byName, merged);
        const warning =
          oldCode !== item.productCode
            ? `既存商品名と一致：商品コードを ${oldCode} → ${item.productCode} に変更（オーダー・ロス履歴も連動更新）`
            : null;

        if (merged.category && !definedMajorMap.has(merged.category)) {
          unlistedCategoriesSet.add(merged.category);
        } else if (merged.category && merged.subCategory && !definedMajorMap.get(merged.category)?.has(merged.subCategory)) {
          unlistedSubCategoriesSet.add(`${merged.category} / ${merged.subCategory}`);
        }

        if (changes.length === 0) {
          unchangedCount++;
          plannedOps.push({
            kind: 'unchanged',
            preview: {
              rowNumber: item.rowNumber,
              status: 'unchanged',
              productCode: merged.productCode,
              productName: merged.productName,
              retailPrice: merged.retailPrice,
              costPrice: merged.costPrice,
              category: merged.category,
              subCategory: merged.subCategory,
              characteristics: merged.characteristics,
              changes: [],
              warning: null,
            },
          });
        } else {
          updateCount++;
          plannedOps.push({
            kind: 'update_by_name',
            targetId: byName.id,
            oldCode,
            merged,
            preview: {
              rowNumber: item.rowNumber,
              status: 'update',
              productCode: merged.productCode,
              productName: merged.productName,
              retailPrice: merged.retailPrice,
              costPrice: merged.costPrice,
              category: merged.category,
              subCategory: merged.subCategory,
              characteristics: merged.characteristics,
              changes,
              warning,
            },
          });

          simByCode.delete(oldCode);
          const nextState = {
            id: byName.id,
            product_code: merged.productCode,
            product_name: merged.productName,
            retail_price: merged.retailPrice,
            cost_price: merged.costPrice,
            category: merged.category,
            sub_category: merged.subCategory,
            characteristics: merged.characteristics,
            alias_1: merged.alias1,
            alias_2: merged.alias2,
            alias_3: merged.alias3,
          };
          simByCode.set(nextState.product_code, nextState);
          simByName.set(nextState.product_name, nextState);
        }
      } else {
        insertCount++;
        if (item.category && !definedMajorMap.has(item.category)) {
          unlistedCategoriesSet.add(item.category);
        } else if (item.category && item.subCategory && !definedMajorMap.get(item.category)?.has(item.subCategory)) {
          unlistedSubCategoriesSet.add(`${item.category} / ${item.subCategory}`);
        }

        plannedOps.push({
          kind: 'insert',
          item,
          preview: {
            rowNumber: item.rowNumber,
            status: 'insert',
            productCode: item.productCode,
            productName: item.productName,
            retailPrice: item.retailPrice,
            costPrice: item.costPrice,
            category: item.category,
            subCategory: item.subCategory,
            characteristics: item.characteristics,
            changes: [],
            warning: null,
          },
        });

        const virtualState = {
          id: -item.rowNumber,
          product_code: item.productCode,
          product_name: item.productName,
          retail_price: item.retailPrice,
          cost_price: item.costPrice,
          category: item.category,
          sub_category: item.subCategory,
          characteristics: item.characteristics,
          alias_1: item.alias1,
          alias_2: item.alias2,
          alias_3: item.alias3,
        };
        simByCode.set(virtualState.product_code, virtualState);
        simByName.set(virtualState.product_name, virtualState);
      }
    }

    // ===== 2. プレビューモード：DBを一切変更せず確認用データを返却 =====
    if (mode === 'preview') {
      return NextResponse.json({
        success: true,
        mode: 'preview',
        fileName: file.name,
        totalCount: items.length,
        insertCount,
        updateCount,
        unchangedCount,
        mergeDeleteCount,
        detectedColumns,
        preservedColumns,
        unlistedCategories: Array.from(unlistedCategoriesSet),
        unlistedSubCategories: Array.from(unlistedSubCategoriesSet),
        rows: plannedOps.map(op => op.preview),
      });
    }

    // ===== 3. 確定モード（commit）：変更・新規行のみをトランザクションで一括適用 =====
    let insertedCount = 0;
    let updatedCount = 0;

    await db.transaction(async (txDb: any) => {
      for (const op of plannedOps) {
        if (op.kind === 'unchanged') continue;

        if (op.kind === 'insert') {
          const it = op.item;
          await txDb.run(
            `INSERT INTO store_products (tenant_id, product_code, product_name, retail_price, cost_price, category, sub_category, characteristics, alias_1, alias_2, alias_3)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              tenantId,
              it.productCode,
              it.productName,
              it.retailPrice,
              it.costPrice,
              it.category,
              it.subCategory,
              it.characteristics,
              it.alias1,
              it.alias2,
              it.alias3,
            ]
          );
          insertedCount++;
        } else if (op.kind === 'update_by_code') {
          if (op.deleteConflictId) {
            await txDb.run('DELETE FROM store_products WHERE id = ? AND tenant_id = ?', [
              op.deleteConflictId,
              tenantId,
            ]);
          }
          const m = op.merged;
          await txDb.run(
            `UPDATE store_products
             SET product_name = ?, retail_price = ?, cost_price = ?, category = ?, sub_category = ?, characteristics = ?, alias_1 = ?, alias_2 = ?, alias_3 = ?, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND tenant_id = ?`,
            [
              m.productName,
              m.retailPrice,
              m.costPrice,
              m.category,
              m.subCategory,
              m.characteristics,
              m.alias1,
              m.alias2,
              m.alias3,
              op.targetId,
              tenantId,
            ]
          );
          updatedCount++;
        } else if (op.kind === 'update_by_name') {
          const m = op.merged;
          await txDb.run(
            `UPDATE store_products
             SET product_code = ?, retail_price = ?, cost_price = ?, category = ?, sub_category = ?, characteristics = ?, alias_1 = ?, alias_2 = ?, alias_3 = ?, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND tenant_id = ?`,
            [
              m.productCode,
              m.retailPrice,
              m.costPrice,
              m.category,
              m.subCategory,
              m.characteristics,
              m.alias1,
              m.alias2,
              m.alias3,
              op.targetId,
              tenantId,
            ]
          );
          if (op.oldCode !== m.productCode) {
            await txDb.run(
              `UPDATE store_sales_orders SET product_code = ?
               WHERE product_code = ? AND store_id IN (SELECT id FROM stores WHERE tenant_id = ?)`,
              [m.productCode, op.oldCode, tenantId]
            );
            await txDb.run(
              `UPDATE waste_records SET product_code = ?
               WHERE product_code = ? AND store_id IN (SELECT id FROM stores WHERE tenant_id = ?)`,
              [m.productCode, op.oldCode, tenantId]
            );
          }
          updatedCount++;
        }
      }
    });

    return NextResponse.json({
      success: true,
      mode: 'commit',
      insertedCount,
      updatedCount,
      unchangedCount,
      totalCount: items.length,
    });
  } catch (err: any) {
    console.error('Sales products import error:', err);
    return NextResponse.json(
      { error: 'Excelの一括取込に失敗しました。', details: err.message },
      { status: 500 }
    );
  }
}

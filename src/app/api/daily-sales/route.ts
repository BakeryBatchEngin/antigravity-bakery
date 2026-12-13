import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getSessionUser } from '@/lib/session';
import { resolveLossStoreId } from '@/lib/lossStore';

type SalesType = 'bakery' | 'cafe';

// Base64文字列のおおよそのバイトサイズを計算
function estimateBase64Bytes(dataUri: string): number {
  const base64Part = dataUri.includes(',') ? dataUri.split(',')[1] : dataUri;
  const padding = base64Part.endsWith('==') ? 2 : base64Part.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64Part.length * 3) / 4) - padding);
}

// 任意整数バリデーション（null/undefined/'' は null、負数や非数はエラー）
function parseOptionalNonNegInt(val: unknown): { ok: true; value: number | null } | { ok: false } {
  if (val === null || val === undefined || val === '') return { ok: true, value: null };
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0 || !Number.isInteger(num)) return { ok: false };
  return { ok: true, value: num };
}

// GET: 指定日の店舗実売上（パン・カフェ）および保存済みレシートのメタ情報を取得（画像本体は含めない軽量応答）
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const targetDate = searchParams.get('date');
    if (!targetDate) {
      return NextResponse.json({ error: '日付が指定されていません。' }, { status: 400 });
    }

    const { user, error } = await getSessionUser();
    if (error || !user) {
      return NextResponse.json({ error: '認証エラー：ログインし直してください。' }, { status: 401 });
    }

    const db = await getDb(user);
    const resolved = await resolveLossStoreId(db, user);
    if (resolved.error || !resolved.storeId) {
      return NextResponse.json({ error: resolved.error || '店舗が特定できません' }, { status: resolved.status || 400 });
    }
    const storeId = resolved.storeId;

    const store = await db.get(
      'SELECT id, store_name, store_code, COALESCE(has_cafe, false) AS has_cafe FROM stores WHERE id = ?',
      [storeId]
    );

    const rows = await db.all(
      `SELECT
         r.id,
         r.sales_type,
         r.net_sales,
         r.tax_amount,
         r.gross_sales,
         r.receipt_date,
         r.customer_count,
         r.item_count,
         r.cash_sales,
         r.input_method,
         r.memo,
         r.updated_at,
         rec.id AS receipt_id,
         rec.image_size_bytes AS receipt_size_bytes,
         rec.updated_at AS receipt_updated_at
       FROM daily_sales_records r
       LEFT JOIN daily_sales_receipts rec ON rec.sales_record_id = r.id
       WHERE r.store_id = ? AND r.target_date = ?`,
      [storeId, targetDate]
    );

    const mapRow = (row: any) =>
      row
        ? {
            id: Number(row.id),
            salesType: row.sales_type as SalesType,
            netSales: Number(row.net_sales),
            taxAmount: row.tax_amount !== null && row.tax_amount !== undefined ? Number(row.tax_amount) : null,
            grossSales: row.gross_sales !== null && row.gross_sales !== undefined ? Number(row.gross_sales) : null,
            receiptDate: row.receipt_date || null,
            customerCount:
              row.customer_count !== null && row.customer_count !== undefined ? Number(row.customer_count) : null,
            itemCount: row.item_count !== null && row.item_count !== undefined ? Number(row.item_count) : null,
            cashSales: row.cash_sales !== null && row.cash_sales !== undefined ? Number(row.cash_sales) : null,
            inputMethod: row.input_method || 'manual',
            memo: row.memo || '',
            updatedAt: row.updated_at,
            receipt: row.receipt_id
              ? {
                  id: Number(row.receipt_id),
                  sizeBytes: Number(row.receipt_size_bytes || 0),
                  updatedAt: row.receipt_updated_at,
                }
              : null,
          }
        : null;

    const bakeryRow = (rows || []).find((r: any) => r.sales_type === 'bakery');
    const cafeRow = (rows || []).find((r: any) => r.sales_type === 'cafe');

    return NextResponse.json({
      storeId,
      storeName: store?.store_name || '',
      hasCafe: Boolean(store?.has_cafe),
      targetDate,
      bakery: mapRow(bakeryRow),
      cafe: mapRow(cafeRow),
    });
  } catch (error: any) {
    console.error('Error fetching daily sales:', error);
    return NextResponse.json(
      {
        error: '実売上データの取得に失敗しました。',
        details: process.env.NODE_ENV === 'production' ? undefined : error.message,
      },
      { status: 500 }
    );
  }
}

// POST: 日別実売上（パンまたはカフェ）およびレシート写真を保存（自動削除なしの永続保存）
export async function POST(req: Request) {
  try {
    const { user, error } = await getSessionUser();
    if (error || !user) {
      return NextResponse.json({ error: '認証エラー：ログインし直してください。' }, { status: 401 });
    }
    if (user.role === 'hq_loss_viewer') {
      return NextResponse.json({ error: '本部閲覧権限では実売上データの保存はできません（閲覧専用です）。' }, { status: 403 });
    }

    const body = await req.json();
    const {
      targetDate,
      salesType,
      netSales,
      taxAmount,
      grossSales,
      receiptDate,
      customerCount,
      itemCount,
      cashSales,
      inputMethod,
      memo,
      imageBase64,
      ocrRawJson,
      removeReceipt,
    } = body;

    if (!targetDate || typeof targetDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
      return NextResponse.json({ error: '対象日付の形式が正しくありません。' }, { status: 400 });
    }
    if (salesType !== 'bakery' && salesType !== 'cafe') {
      return NextResponse.json({ error: '売上種別（bakery / cafe）が不正です。' }, { status: 400 });
    }

    const netParsed = parseOptionalNonNegInt(netSales);
    if (!netParsed.ok || netParsed.value === null) {
      return NextResponse.json({ error: '純売上（税抜）は0以上の整数で入力してください。' }, { status: 400 });
    }
    const taxParsed = parseOptionalNonNegInt(taxAmount);
    const grossParsed = parseOptionalNonNegInt(grossSales);
    const custParsed = parseOptionalNonNegInt(customerCount);
    const itemParsed = parseOptionalNonNegInt(itemCount);
    const cashParsed = parseOptionalNonNegInt(cashSales);
    if (!taxParsed.ok || !grossParsed.ok || !custParsed.ok || !itemParsed.ok || !cashParsed.ok) {
      return NextResponse.json({ error: '消費税・総売上・客数・点数・現金売上高は0以上の整数で入力してください。' }, { status: 400 });
    }
    // 総売上計（税込）が未指定の場合も、純売上＋消費税の自動合算値で整合させる
    const effectiveGrossSales =
      grossParsed.value !== null ? grossParsed.value : netParsed.value + (taxParsed.value ?? 0);

    if (imageBase64 !== undefined && imageBase64 !== null) {
      if (typeof imageBase64 !== 'string' || !imageBase64.startsWith('data:image/')) {
        return NextResponse.json({ error: 'レシート画像の形式が不正です。' }, { status: 400 });
      }
      // 圧縮後画像の上限チェック（約5MB相当）
      if (imageBase64.length > 7 * 1024 * 1024) {
        return NextResponse.json({ error: 'レシート画像サイズが大きすぎます。' }, { status: 413 });
      }
    }

    const safeMethod = ['ocr', 'manual', 'ocr_edited'].includes(inputMethod) ? inputMethod : 'manual';
    const safeMemo = String(memo || '').trim().slice(0, 500);
    const safeReceiptDate =
      typeof receiptDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(receiptDate.trim()) ? receiptDate.trim() : null;

    const db = await getDb(user);
    const resolved = await resolveLossStoreId(db, user);
    if (resolved.error || !resolved.storeId) {
      return NextResponse.json({ error: resolved.error || '店舗が特定できません' }, { status: resolved.status || 400 });
    }
    const storeId = resolved.storeId;

    // カフェ売上の場合は店舗の has_cafe フラグを確認
    if (salesType === 'cafe') {
      const storeRow = await db.get('SELECT COALESCE(has_cafe, false) AS has_cafe FROM stores WHERE id = ?', [storeId]);
      if (!storeRow?.has_cafe) {
        return NextResponse.json(
          { error: 'この店舗はカフェ併設設定がOFFのため、カフェ売上を登録できません。' },
          { status: 400 }
        );
      }
    }

    let savedRecordId = 0;
    let savedReceiptInfo: { id: number; sizeBytes: number } | null = null;

    await db.transactionWithUser(user.id, storeId, user.role, async txDb => {
      const existing = await txDb.get(
        'SELECT id FROM daily_sales_records WHERE store_id = ? AND target_date = ? AND sales_type = ?',
        [storeId, targetDate, salesType]
      );

      if (existing?.id) {
        savedRecordId = Number(existing.id);
        await txDb.run(
          `UPDATE daily_sales_records
           SET net_sales = ?,
               tax_amount = ?,
               gross_sales = ?,
               receipt_date = ?,
               customer_count = ?,
               item_count = ?,
               cash_sales = ?,
               input_method = ?,
               memo = ?,
               updated_by = ?,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [
            netParsed.value,
            taxParsed.value,
            effectiveGrossSales,
            safeReceiptDate,
            custParsed.value,
            itemParsed.value,
            cashParsed.value,
            safeMethod,
            safeMemo,
            user.id,
            savedRecordId,
          ]
        );
      } else {
        const inserted = await txDb.get(
          `INSERT INTO daily_sales_records (
             store_id, target_date, sales_type, net_sales, tax_amount, gross_sales,
             receipt_date, customer_count, item_count, cash_sales, input_method, memo, updated_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           RETURNING id`,
          [
            storeId,
            targetDate,
            salesType,
            netParsed.value,
            taxParsed.value,
            effectiveGrossSales,
            safeReceiptDate,
            custParsed.value,
            itemParsed.value,
            cashParsed.value,
            safeMethod,
            safeMemo,
            user.id,
          ]
        );
        savedRecordId = Number(inserted.id);
      }

      // レシート画像の永続保存（1日・1種別あたり1枚を保持、撮り直し時は差し替え）
      if (imageBase64) {
        const sizeBytes = estimateBase64Bytes(imageBase64);
        const ocrJsonStr = ocrRawJson ? JSON.stringify(ocrRawJson) : null;
        const existingRec = await txDb.get(
          'SELECT id FROM daily_sales_receipts WHERE sales_record_id = ?',
          [savedRecordId]
        );

        if (existingRec?.id) {
          await txDb.run(
            `UPDATE daily_sales_receipts
             SET image_base64 = ?,
                 image_size_bytes = ?,
                 ocr_raw_json = ?::jsonb,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            [imageBase64, sizeBytes, ocrJsonStr, existingRec.id]
          );
          savedReceiptInfo = { id: Number(existingRec.id), sizeBytes };
        } else {
          const insertedRec = await txDb.get(
            `INSERT INTO daily_sales_receipts (
               sales_record_id, store_id, target_date, sales_type, image_base64, image_size_bytes, ocr_raw_json
             ) VALUES (?, ?, ?, ?, ?, ?, ?::jsonb)
             RETURNING id`,
            [savedRecordId, storeId, targetDate, salesType, imageBase64, sizeBytes, ocrJsonStr]
          );
          savedReceiptInfo = { id: Number(insertedRec.id), sizeBytes };
        }
      } else if (removeReceipt === true) {
        await txDb.run('DELETE FROM daily_sales_receipts WHERE sales_record_id = ?', [savedRecordId]);
      } else {
        const existingRec = await txDb.get(
          'SELECT id, image_size_bytes FROM daily_sales_receipts WHERE sales_record_id = ?',
          [savedRecordId]
        );
        if (existingRec?.id) {
          savedReceiptInfo = {
            id: Number(existingRec.id),
            sizeBytes: Number(existingRec.image_size_bytes || 0),
          };
        }
      }
    });

    return NextResponse.json({
      success: true,
      id: savedRecordId,
      receipt: savedReceiptInfo,
    });
  } catch (error: any) {
    console.error('Error saving daily sales:', error);
    return NextResponse.json(
      {
        error: '実売上データの保存に失敗しました。',
        details: process.env.NODE_ENV === 'production' ? undefined : error.message,
      },
      { status: 500 }
    );
  }
}

// DELETE: 指定日・種別の実売上データを削除（紐づくレシート画像もカスケード削除）
export async function DELETE(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const targetDate = searchParams.get('date');
    const salesType = searchParams.get('salesType');

    if (!targetDate || (salesType !== 'bakery' && salesType !== 'cafe')) {
      return NextResponse.json({ error: '日付または売上種別が不正です。' }, { status: 400 });
    }

    const { user, error } = await getSessionUser();
    if (error || !user) {
      return NextResponse.json({ error: '認証エラー' }, { status: 401 });
    }
    if (user.role === 'hq_loss_viewer') {
      return NextResponse.json({ error: '本部閲覧権限では削除できません（閲覧専用です）。' }, { status: 403 });
    }

    const db = await getDb(user);
    const resolved = await resolveLossStoreId(db, user);
    if (resolved.error || !resolved.storeId) {
      return NextResponse.json({ error: resolved.error || '店舗が特定できません' }, { status: resolved.status || 400 });
    }

    await db.transactionWithUser(user.id, resolved.storeId, user.role, async txDb => {
      await txDb.run(
        'DELETE FROM daily_sales_records WHERE store_id = ? AND target_date = ? AND sales_type = ?',
        [resolved.storeId, targetDate, salesType]
      );
    });

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Error deleting daily sales:', error);
    return NextResponse.json(
      {
        error: '実売上データの削除に失敗しました。',
        details: process.env.NODE_ENV === 'production' ? undefined : error.message,
      },
      { status: 500 }
    );
  }
}

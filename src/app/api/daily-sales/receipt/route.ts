import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getSessionUser } from '@/lib/session';
import { resolveLossStoreId } from '@/lib/lossStore';

// GET: 保存済みレシート画像1枚をオンデマンド取得（hq_loss_viewer も閲覧可能）
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const receiptId = Number(searchParams.get('id'));
    if (!Number.isInteger(receiptId) || receiptId <= 0) {
      return NextResponse.json({ error: 'レシートIDが不正です。' }, { status: 400 });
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

    const row = await db.get(
      `SELECT
         rec.id,
         rec.target_date,
         rec.sales_type,
         rec.image_base64,
         rec.image_size_bytes,
         rec.ocr_raw_json,
         rec.updated_at,
         s.store_name
       FROM daily_sales_receipts rec
       JOIN stores s ON s.id = rec.store_id
       WHERE rec.id = ? AND rec.store_id = ?`,
      [receiptId, resolved.storeId]
    );

    if (!row) {
      return NextResponse.json({ error: 'レシート画像が見つかりません。' }, { status: 404 });
    }

    return NextResponse.json({
      id: Number(row.id),
      targetDate: row.target_date,
      salesType: row.sales_type,
      storeName: row.store_name,
      imageBase64: row.image_base64,
      sizeBytes: Number(row.image_size_bytes || 0),
      ocrRawJson: row.ocr_raw_json || null,
      updatedAt: row.updated_at,
    });
  } catch (error: any) {
    console.error('Error fetching receipt image:', error);
    return NextResponse.json(
      {
        error: 'レシート画像の取得に失敗しました。',
        details: process.env.NODE_ENV === 'production' ? undefined : error.message,
      },
      { status: 500 }
    );
  }
}

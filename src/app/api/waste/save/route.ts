import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getSessionUser } from '@/lib/session';
import { resolveLossStoreId } from '@/lib/lossStore';

export async function POST(req: Request) {
  try {
    const { user, error } = await getSessionUser();
    if (error || !user) {
      return NextResponse.json({ error: '認証エラー：ログイン情報が見つかりません。' }, { status: 401 });
    }
    if (user.role === 'hq_loss_viewer') {
      return NextResponse.json({ error: '本部閲覧権限ではロス記録の保存はできません（閲覧専用です）。' }, { status: 403 });
    }

    const { targetDate, records, imageBase64 } = await req.json();

    if (!targetDate || !records || !Array.isArray(records)) {
      return NextResponse.json({ error: '不正なリクエストデータです。' }, { status: 400 });
    }

    const db = await getDb(user);

    // 操作対象の店舗を決定（店舗ロス管理者は自店舗のみ。統括管理者はヘッダーで選択した自社の店舗）
    const resolved = await resolveLossStoreId(db, user);
    if (resolved.error) {
      return NextResponse.json({ error: resolved.error }, { status: resolved.status });
    }
    const effectiveStoreId = resolved.storeId;
    const userId = user.id;

    // ===== 事前バリデーション（ロス数＋試食数が最終入荷数を超過していないかサーバー側でも厳格チェック） =====
    const invalidItems: string[] = [];
    for (const record of records) {
      const orderQty = Math.max(0, Number.isFinite(Number(record.orderQuantity)) ? Math.trunc(Number(record.orderQuantity)) : 0);
      const deliveryDiff = Number.isFinite(Number(record.deliveryDiff)) ? Math.trunc(Number(record.deliveryDiff)) : 0;
      const wasteCount = Number.isFinite(Number(record.wasteCount)) ? Math.trunc(Number(record.wasteCount)) : 0;
      const sampleCount = Number.isFinite(Number(record.sampleCount)) ? Math.trunc(Number(record.sampleCount)) : 0;
      const actualDeliveryQty = orderQty + deliveryDiff;

      if (actualDeliveryQty < 0) {
        invalidItems.push(`「${record.productName || record.productCode}」（最終入荷数がマイナス: ${actualDeliveryQty}個）`);
      } else if (wasteCount < 0 || sampleCount < 0) {
        invalidItems.push(`「${record.productName || record.productCode}」（ロス数・試食数にマイナス値あり）`);
      } else if (wasteCount + sampleCount > actualDeliveryQty) {
        invalidItems.push(
          `「${record.productName || record.productCode}」（ロス${wasteCount}＋試食${sampleCount}＝${wasteCount + sampleCount}個 / 最終入荷${actualDeliveryQty}個）`
        );
      }
    }

    if (invalidItems.length > 0) {
      const preview = invalidItems.slice(0, 3).join('、');
      const more = invalidItems.length > 3 ? ` 他${invalidItems.length - 3}品目` : '';
      return NextResponse.json(
        {
          error: `ロス数と試食数の合計が最終入荷数を超えている商品があるため保存できません：${preview}${more}`,
        },
        { status: 400 }
      );
    }

    await db.transactionWithUser(userId, effectiveStoreId, user.role, async (txDb) => {
      // ===== 1. 対象日の既存レコードを1回のクエリで一括ロード（N+1往復を根絶） =====
      const existingRows = (await txDb.all(
        `SELECT id, product_code FROM waste_records WHERE store_id = ? AND target_date = ?`,
        [effectiveStoreId, targetDate]
      )) as { id: number; product_code: string }[];
      
      const existingMap = new Map<string, number>();
      for (const row of existingRows || []) {
        existingMap.set(row.product_code, row.id);
      }

      const toInsert: any[] = [];
      const toUpdate: { id: number; values: any[] }[] = [];

      for (const record of records) {
        const { productCode, productName, orderQuantity, wasteCount, soldOutTime, comment } = record;
        // 納品差異（発注数との差分。マイナス可）と試食数（0以上）
        const deliveryDiff = Number.isFinite(Number(record.deliveryDiff)) ? Math.trunc(Number(record.deliveryDiff)) : 0;
        const sampleCount = Math.max(0, Number.isFinite(Number(record.sampleCount)) ? Math.trunc(Number(record.sampleCount)) : 0);

        const existingId = existingMap.get(productCode);
        if (existingId != null) {
          toUpdate.push({
            id: existingId,
            values: [wasteCount, soldOutTime || null, comment || null, deliveryDiff, sampleCount, existingId]
          });
        } else {
          toInsert.push([
            effectiveStoreId,
            targetDate,
            productCode,
            productName,
            orderQuantity || 0,
            wasteCount,
            soldOutTime || null,
            comment || null,
            deliveryDiff,
            sampleCount
          ]);
        }
      }

      // ===== 2. 既存レコードの更新 =====
      for (const item of toUpdate) {
        await txDb.run(
          `UPDATE waste_records 
           SET waste_count = ?, sold_out_time = ?, comment = ?, delivery_diff = ?, sample_count = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          item.values
        );
      }

      // ===== 3. 新規レコードのチャンク一括バルクINSERT =====
      if (toInsert.length > 0) {
        const chunkSize = 100;
        for (let i = 0; i < toInsert.length; i += chunkSize) {
          const chunk = toInsert.slice(i, i + chunkSize);
          const placeholders = chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
          const flatValues = chunk.flat();
          await txDb.run(
            `INSERT INTO waste_records (store_id, target_date, product_code, product_name, order_quantity, waste_count, sold_out_time, comment, delivery_diff, sample_count)
             VALUES ${placeholders}`,
            flatValues
          );
        }
      }

      // 学習データとして画像と確定した正解カウントを保存
      if (imageBase64) {
        // AIのFew-shot学習精度を高めるため product_code, product_name, count をセットで記録
        const resultsJson = JSON.stringify(
          records
            .filter((r: any) => r.wasteCount > 0)
            .map((r: any) => ({
              product_code: r.productCode,
              product_name: r.productName,
              count: r.wasteCount,
            }))
        );

        // 同じ店舗・同じ日付の学習ログが既にあれば上書き更新し、過去3件の枠が同日の再保存で埋まるのを防ぐ
        const existingPhotoLog = await txDb.get(
          `SELECT id FROM waste_photo_logs WHERE store_id = ? AND target_date = ? ORDER BY id DESC LIMIT 1`,
          [effectiveStoreId, targetDate]
        );

        if (existingPhotoLog) {
          await txDb.run(
            `UPDATE waste_photo_logs
             SET image_base64 = ?, results_json = ?, created_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            [imageBase64, resultsJson, existingPhotoLog.id]
          );
        } else {
          await txDb.run(
            `INSERT INTO waste_photo_logs (store_id, target_date, image_base64, results_json) VALUES (?, ?, ?, ?)`,
            [effectiveStoreId, targetDate, imageBase64, resultsJson]
          );
        }

        // 店舗ごとに直近3件のみを保持し、4件目以降の古い写真ログを自動削除（DB容量の肥大化を防止）
        const recentPhotoLogs = (await txDb.all(
          `SELECT id FROM waste_photo_logs WHERE store_id = ? ORDER BY id DESC LIMIT 3`,
          [effectiveStoreId]
        )) as { id: number }[];
        if (recentPhotoLogs && recentPhotoLogs.length >= 3) {
          const keepIds = recentPhotoLogs.map((r: { id: number }) => r.id);
          const placeholders = keepIds.map(() => '?').join(',');
          await txDb.run(
            `DELETE FROM waste_photo_logs WHERE store_id = ? AND id NOT IN (${placeholders})`,
            [effectiveStoreId, ...keepIds]
          );
        }
      }
    });

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Waste records save error:', error);
    return NextResponse.json(
      {
        error: 'データの保存に失敗しました。',
        details: process.env.NODE_ENV === 'production' ? undefined : error.message,
      },
      { status: 500 }
    );
  }
}

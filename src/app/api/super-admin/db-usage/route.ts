import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getSessionUser } from '@/lib/session';

// Supabase Pro プランの標準ディスク容量目安（8 GB = 8192 MB）
const PRO_PLAN_LIMIT_BYTES = 8 * 1024 * 1024 * 1024;

export async function GET() {
  try {
    const { user, error } = await getSessionUser();
    if (error || !user) {
      return NextResponse.json({ error: '認証エラー：ログインし直してください。' }, { status: 401 });
    }
    if (user.role !== 'super_admin') {
      return NextResponse.json({ error: 'スーパー管理者権限が必要です。' }, { status: 403 });
    }

    const db = await getDb();

    // 1. データベース全体の使用容量
    const dbSizeRow = await db.get(`SELECT pg_database_size(current_database())::bigint AS db_bytes`);
    const totalDbBytes = Number(dbSizeRow?.db_bytes || 0);
    const usagePercent = Math.min(100, Number(((totalDbBytes / PRO_PLAN_LIMIT_BYTES) * 100).toFixed(2)));

    // 2. レシート画像テーブル（daily_sales_receipts）の統計
    let receiptSummary = {
      count: 0,
      rawImageBytes: 0,
      tableTotalBytes: 0,
      avgKb: 0,
      last30DaysCount: 0,
      last30DaysBytes: 0,
    };
    try {
      const recRow = await db.get(`
        SELECT
          COUNT(*)::int AS cnt,
          COALESCE(SUM(image_size_bytes), 0)::bigint AS raw_bytes,
          pg_total_relation_size('public.daily_sales_receipts')::bigint AS table_total_bytes,
          COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')::int AS cnt_30d,
          COALESCE(SUM(image_size_bytes) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days'), 0)::bigint AS bytes_30d
        FROM daily_sales_receipts
      `);
      const cnt = Number(recRow?.cnt || 0);
      const rawBytes = Number(recRow?.raw_bytes || 0);
      receiptSummary = {
        count: cnt,
        rawImageBytes: rawBytes,
        tableTotalBytes: Number(recRow?.table_total_bytes || 0),
        avgKb: cnt > 0 ? Math.round(rawBytes / cnt / 1024) : 0,
        last30DaysCount: Number(recRow?.cnt_30d || 0),
        last30DaysBytes: Number(recRow?.bytes_30d || 0),
      };
    } catch {
      // テーブル未作成環境でもエラーにしない
    }

    // 3. テーブル別容量ランキング TOP15
    const tableSizes = await db.all(`
      SELECT
        c.relname AS table_name,
        pg_total_relation_size(c.oid)::bigint AS total_bytes,
        pg_relation_size(c.oid)::bigint AS table_bytes,
        COALESCE(s.n_live_tup, 0)::bigint AS row_estimate
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      ORDER BY pg_total_relation_size(c.oid) DESC
      LIMIT 15
    `);

    // 4. 店舗別レシート保存容量（上位30件）
    let storeReceipts: any[] = [];
    try {
      storeReceipts = await db.all(`
        SELECT
          st.id AS store_id,
          st.store_name,
          st.store_code,
          t.tenant_name,
          COUNT(rec.id)::int AS receipt_count,
          COALESCE(SUM(rec.image_size_bytes), 0)::bigint AS total_bytes,
          MAX(rec.target_date) AS latest_date
        FROM daily_sales_receipts rec
        JOIN stores st ON st.id = rec.store_id
        LEFT JOIN tenants t ON t.id = st.tenant_id
        GROUP BY st.id, st.store_name, st.store_code, t.tenant_name
        ORDER BY total_bytes DESC, receipt_count DESC
        LIMIT 30
      `);
    } catch {
      storeReceipts = [];
    }

    return NextResponse.json({
      checkedAt: new Date().toISOString(),
      totalDbBytes,
      limitBytes: PRO_PLAN_LIMIT_BYTES,
      usagePercent,
      receiptSummary,
      tableSizes: (tableSizes || []).map((r: any) => ({
        tableName: String(r.table_name),
        totalBytes: Number(r.total_bytes || 0),
        tableBytes: Number(r.table_bytes || 0),
        rowEstimate: Number(r.row_estimate || 0),
      })),
      storeReceipts: (storeReceipts || []).map((r: any) => ({
        storeId: Number(r.store_id),
        storeName: String(r.store_name || ''),
        storeCode: String(r.store_code || ''),
        tenantName: String(r.tenant_name || ''),
        receiptCount: Number(r.receipt_count || 0),
        totalBytes: Number(r.total_bytes || 0),
        latestDate: r.latest_date || null,
      })),
    });
  } catch (error: any) {
    console.error('Error checking DB usage:', error);
    return NextResponse.json(
      {
        error: 'データベース容量情報の取得に失敗しました。',
        details: process.env.NODE_ENV === 'production' ? undefined : error.message,
      },
      { status: 500 }
    );
  }
}

import { getPool } from './pgPool';

export interface ReadOnlyUserContext {
  id?: number | null;
  tenant_id?: number | null;
  role?: string | null;
  store_id?: number | null;
}

/**
 * AI多店舗データ分析専用：読み取り専用トランザクションでSQLを実行する安全ランナー
 * - READ ONLY トランザクション（書き込み・スキーマ変更はPostgreSQL側でも遮断）
 * - statement_timeout = 10000 (10秒) で長時間・無限ループクエリを強制停止
 * - search_path = pg_temp でスキーマ修飾のない実テーブル参照を遮断
 * - 実行後は必ず ROLLBACK して接続を返却
 */
export async function runReadOnlyQuery(
  sql: string,
  params: any[],
  userContext: ReadOnlyUserContext
): Promise<{ columns: string[]; rows: any[] }> {
  const client = await getPool().connect();
  let releaseWithError = false;
  try {
    const tenantIdStr = userContext.tenant_id != null ? String(Number(userContext.tenant_id)) : '';
    const userIdStr = userContext.id != null ? String(Number(userContext.id)) : '';
    const roleStr = String(userContext.role || '').replace(/[^a-z_]/g, '');

    await client.query(`
      BEGIN READ ONLY;
      SET LOCAL statement_timeout = '10000';
      SET LOCAL app.current_tenant_id = '${tenantIdStr}';
      SET LOCAL app.current_user_role = '${roleStr}';
      SET LOCAL app.current_user_id = '${userIdStr}';
      SET LOCAL app.current_store_id = '';
      SET LOCAL search_path = pg_temp;
    `);

    const res = await client.query(sql, params);
    const fields = (res.fields || []) as any[];
    const columns = fields.map((f: any) => f.name as string);

    // bigint(20) / numeric(1700) は文字列で返るため、数値に変換してからUIやExcelに渡す
    const numericColumns = fields
      .filter((f: any) => f.dataTypeID === 20 || f.dataTypeID === 1700)
      .map((f: any) => f.name as string);

    // date(1082) は日付文字列、timestamp(1114/1184) は日本時間の文字列にする
    const dateColumns = fields.filter((f: any) => f.dataTypeID === 1082).map((f: any) => f.name as string);
    const timestampColumns = fields
      .filter((f: any) => f.dataTypeID === 1114 || f.dataTypeID === 1184)
      .map((f: any) => f.name as string);

    const pad = (n: number) => String(n).padStart(2, '0');

    const rows = res.rows.map((row: any) => {
      for (const name of numericColumns) {
        if (row[name] !== null && row[name] !== undefined) {
          const n = Number(row[name]);
          row[name] = Number.isFinite(n) ? n : row[name];
        }
      }
      for (const name of dateColumns) {
        const v = row[name];
        if (v instanceof Date) {
          row[name] = `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
        }
      }
      for (const name of timestampColumns) {
        const v = row[name];
        if (v instanceof Date) {
          const j = new Date(v.getTime() + 9 * 60 * 60 * 1000);
          row[name] = `${j.getUTCFullYear()}-${pad(j.getUTCMonth() + 1)}-${pad(j.getUTCDate())} ${pad(j.getUTCHours())}:${pad(j.getUTCMinutes())}`;
        }
      }
      return row;
    });

    return { columns, rows };
  } finally {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      // ROLLBACK自体も失敗した場合（通信断・タイムアウト等）は壊れた接続をプールに戻さず破棄する
      releaseWithError = true;
      console.error('ReadOnly DB ROLLBACK failed (connection will be destroyed):', rollbackErr);
    }
    client.release(releaseWithError);
  }
}

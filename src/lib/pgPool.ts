import { Pool } from 'pg';

// アプリケーション全体で共有する単一のPostgreSQL接続プール（シングルトン）
let sharedPool: Pool | null = null;

export function getPool(): Pool {
  if (!sharedPool) {
    sharedPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false },
      max: 5, // サーバーレス環境での同時接続上限
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });
  }
  return sharedPool;
}

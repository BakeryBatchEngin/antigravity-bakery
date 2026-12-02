import { Pool } from 'pg';

// アプリケーション全体で共有する単一のPostgreSQL接続プール（シングルトン）
let sharedPool: Pool | null = null;

export function getPool(): Pool {
  if (!sharedPool) {
    sharedPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false },
      max: 5, // サーバーレス環境での同時接続上限
      idleTimeoutMillis: 20000, // Supabase側で自動切断される前にアプリ側から安全に解放
      connectionTimeoutMillis: 5000, // 接続取得の最大待ち時間（5秒）
      query_timeout: 30000, // 通信断等でクエリ応答が永遠に返らないハングを防止（30秒）
      allowExitOnIdle: true, // サーバーレス環境でアイドル接続がプロセス終了を妨げない推奨設定
    });

    // 待機中のアイドル接続がSupabase側で切断された際、未処理エラーでプロセスが落ちるのを防止
    sharedPool.on('error', (err) => {
      console.error('PostgreSQL pool idle client error (safely handled):', err?.message || err);
    });
  }
  return sharedPool;
}

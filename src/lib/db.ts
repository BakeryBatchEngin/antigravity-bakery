import { getPool } from './pgPool';

/**
 * 【自動翻訳エンジン】
 * SQLiteの ? プレースホルダを PostgreSQLの $1, $2, ... に変換します。
 * 例: "SELECT * FROM users WHERE id = ? AND name = ?"
 *  -> "SELECT * FROM users WHERE id = $1 AND name = $2"
 */
function convertSqliteToPg(sql: string): string {
  let index = 1;
  return sql.replace(/\?/g, () => `$${index++}`);
}

export interface UserContext {
  id?: number | null;
  tenant_id?: number | null;
  role?: string | null;
  store_id?: number | null;
}

/**
 * 既存のSQLite呼び出し（db.get, db.all, etc）を
 * 内部でPostgreSQL(pg)に変換して実行するラッパークラス
 * ユーザーコンテキスト(userContext)を渡すことで、RLS用のセッション変数を自動適用します。
 */
export class PgCompatibleDb {
  private userContext?: UserContext | null;

  constructor(userContext?: UserContext | null) {
    this.userContext = userContext;
  }

  private async executeWithContext<T>(action: (runner: any) => Promise<T>): Promise<T> {
    if (!this.userContext) {
      return await action(getPool());
    }

    const client = await getPool().connect();
    let releaseWithError = false;
    try {
      const tenantIdStr = this.userContext.tenant_id != null ? String(this.userContext.tenant_id).replace(/'/g, "''") : '';
      const roleStr = (this.userContext.role || '').replace(/'/g, "''");
      const userIdStr = this.userContext.id != null ? String(this.userContext.id).replace(/'/g, "''") : '';
      const storeIdStr = this.userContext.store_id != null ? String(this.userContext.store_id).replace(/'/g, "''") : '';

      // BEGINと各セッション設定を1回のパケット送信にまとめ、DB往復回数を大幅削減
      await client.query(`
        BEGIN;
        SET LOCAL app.current_tenant_id = '${tenantIdStr}';
        SET LOCAL app.current_user_role = '${roleStr}';
        SET LOCAL app.current_user_id = '${userIdStr}';
        SET LOCAL app.current_store_id = '${storeIdStr}';
        SET LOCAL ROLE authenticated;
      `);

      const res = await action(client);
      await client.query('COMMIT');
      return res;
    } catch (e) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackErr) {
        // ROLLBACK自体も失敗した場合（通信断・タイムアウト等）は壊れた接続をプールに戻さず破棄する
        releaseWithError = true;
        console.error('DB ROLLBACK failed in executeWithContext (connection will be destroyed):', rollbackErr);
      }
      throw e;
    } finally {
      client.release(releaseWithError);
    }
  }
  
  // 1行だけ取得するメソッド (SQLiteの db.get 互換)
  async get(sql: string, params: any[] = []) {
    const pgSql = convertSqliteToPg(sql);
    return await this.executeWithContext(async (runner) => {
      const { rows } = await runner.query(pgSql, params);
      return rows[0] || undefined;
    });
  }

  // 全行取得するメソッド (SQLiteの db.all 互換)
  async all(sql: string, params: any[] = []) {
    const pgSql = convertSqliteToPg(sql);
    return await this.executeWithContext(async (runner) => {
      const { rows } = await runner.query(pgSql, params);
      return rows;
    });
  }

  // 更新や挿入を行うメソッド (SQLiteの db.run 互換)
  async run(sql: string, params: any[] = []) {
    const pgSql = convertSqliteToPg(sql);
    return await this.executeWithContext(async (runner) => {
      const result = await runner.query(pgSql, params);
      return { changes: result.rowCount, lastID: 0 };
    });
  }

  // 複数行のSQLをまとめて実行するメソッド (SQLiteの db.exec 互換)
  async exec(sql: string) {
    return await this.executeWithContext(async (runner) => {
      await runner.query(sql);
    });
  }

  // トランザクションを実行するメソッド（userContextがある場合は自動でRLSセッションを保持）
  async transaction(callback: (txDb: { get: Function, all: Function, run: Function }) => Promise<any>) {
    const client = await getPool().connect();
    let releaseWithError = false;
    try {
      if (this.userContext) {
        const tenantIdStr = this.userContext.tenant_id != null ? String(this.userContext.tenant_id).replace(/'/g, "''") : '';
        const roleStr = (this.userContext.role || '').replace(/'/g, "''");
        const userIdStr = this.userContext.id != null ? String(this.userContext.id).replace(/'/g, "''") : '';
        const storeIdStr = this.userContext.store_id != null ? String(this.userContext.store_id).replace(/'/g, "''") : '';

        await client.query(`
          BEGIN;
          SET LOCAL app.current_tenant_id = '${tenantIdStr}';
          SET LOCAL app.current_user_role = '${roleStr}';
          SET LOCAL app.current_user_id = '${userIdStr}';
          SET LOCAL app.current_store_id = '${storeIdStr}';
          SET LOCAL ROLE authenticated;
        `);
      } else {
        await client.query('BEGIN');
      }
      
      // トランザクション専用の互換オブジェクトを作成
      const txDb = {
        get: async (sql: string, params: any[] = []) => {
          const pgSql = convertSqliteToPg(sql);
          const { rows } = await client.query(pgSql, params);
          return rows[0] || undefined;
        },
        all: async (sql: string, params: any[] = []) => {
          const pgSql = convertSqliteToPg(sql);
          const { rows } = await client.query(pgSql, params);
          return rows;
        },
        run: async (sql: string, params: any[] = []) => {
          const pgSql = convertSqliteToPg(sql);
          const result = await client.query(pgSql, params);
          return { changes: result.rowCount, lastID: 0 };
        }
      };

      const result = await callback(txDb);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackErr) {
        // ROLLBACK自体も失敗した場合（通信断・タイムアウト等）は壊れた接続をプールに戻さず破棄する
        releaseWithError = true;
        console.error('DB ROLLBACK failed in transaction (connection will be destroyed):', rollbackErr);
      }
      throw e;
    } finally {
      client.release(releaseWithError);
    }
  }

  // 互換用：手動でユーザーID等を渡すトランザクションメソッド
  async transactionWithUser(
    userId: number | null,
    storeId: number | null,
    role: string | null = null,
    callback: (txDb: { get: Function, all: Function, run: Function }) => Promise<any>,
    tenantId?: number | null
  ) {
    const client = await getPool().connect();
    let releaseWithError = false;
    try {
      // テナントIDの決定（引数 > インスタンスのuserContext > storeIdからの解決）
      let effectiveTenantId = tenantId !== undefined ? tenantId : (this.userContext?.tenant_id ?? null);
      if (effectiveTenantId === null && storeId) {
        const storeRes = await client.query('SELECT tenant_id FROM stores WHERE id = $1', [storeId]);
        if (storeRes.rows.length > 0 && storeRes.rows[0].tenant_id != null) {
          effectiveTenantId = Number(storeRes.rows[0].tenant_id);
        }
      }

      const tenantIdStr = effectiveTenantId != null ? String(effectiveTenantId).replace(/'/g, "''") : '';
      const userIdStr = userId ? String(userId).replace(/'/g, "''") : '';
      const storeIdStr = storeId ? String(storeId).replace(/'/g, "''") : '';
      const roleStr = role ? String(role).replace(/'/g, "''") : '';

      await client.query(`
        BEGIN;
        SET LOCAL app.current_tenant_id = '${tenantIdStr}';
        SET LOCAL app.current_user_id = '${userIdStr}';
        SET LOCAL app.current_store_id = '${storeIdStr}';
        SET LOCAL app.current_user_role = '${roleStr}';
        SET LOCAL ROLE authenticated;
      `);

      const txDb = {
        get: async (sql: string, params: any[] = []) => {
          const pgSql = convertSqliteToPg(sql);
          const { rows } = await client.query(pgSql, params);
          return rows[0] || undefined;
        },
        all: async (sql: string, params: any[] = []) => {
          const pgSql = convertSqliteToPg(sql);
          const { rows } = await client.query(pgSql, params);
          return rows;
        },
        run: async (sql: string, params: any[] = []) => {
          const pgSql = convertSqliteToPg(sql);
          const result = await client.query(pgSql, params);
          return { changes: result.rowCount, lastID: 0 };
        }
      };

      const result = await callback(txDb);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackErr) {
        // ROLLBACK自体も失敗した場合（通信断・タイムアウト等）は壊れた接続をプールに戻さず破棄する
        releaseWithError = true;
        console.error('DB ROLLBACK failed in transactionWithUser (connection will be destroyed):', rollbackErr);
      }
      throw e;
    } finally {
      client.release(releaseWithError);
    }
  }

  // AI多店舗分析専用：読み取り専用クエリの実行
  async runReadOnlyQuery(sql: string, params: any[] = []) {
    const { runReadOnlyQuery } = await import('./readOnlyDb');
    return await runReadOnlyQuery(sql, params, this.userContext || {});
  }
}

// シングルトンインスタンス（後方互換・システム管理者用）
const dbInstance = new PgCompatibleDb();

export { runReadOnlyQuery } from './readOnlyDb';

export async function getDb(user?: UserContext | null) {
  if (user) {
    return new PgCompatibleDb(user);
  }
  return dbInstance;
}

export async function initDb() {
  const database = await getDb();
  
  // 【安全装置】本番データベースの初期化を防止
  const isProduction = process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
  // Vercel本番のプロジェクトIDが含まれているかチェック
  const isProdUrl = process.env.DATABASE_URL?.includes('klyyjcvezaletaazcrgx');

  if (isProduction || isProdUrl) {
    throw new Error("❌ 【安全装置作動】本番環境（または本番用データベース）に対するテーブルの初期化（DROP TABLE等）は禁止されています！");
  }

  // 以降、安全なローカル/開発DBに対してのみ実行される

  // PostgreSQL用に INTEGER PRIMARY KEY AUTOINCREMENT を SERIAL PRIMARY KEY に翻訳済み
  // DATETIME は TIMESTAMP に翻訳済み

  await database.exec(`
    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
      order_date TEXT NOT NULL,
      store_name TEXT,
      delivery_shift TEXT,
      product_code TEXT NOT NULL,
      product_name TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await database.exec(`
    CREATE TABLE IF NOT EXISTS products (
      product_code TEXT PRIMARY KEY,
      product_name TEXT NOT NULL,
      retail_price INTEGER DEFAULT 0,
      wholesale_price INTEGER DEFAULT 0,
      memo TEXT,
      informart_url TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
  
  // 開発環境等の既存DBに対するマイグレーション用（既に存在する場合はエラーになるためキャッチは別スクリプトでやるべきだが、SQLiteだとALTER TABLE IF NOT EXISTSが使えないのでPostgreSQL用なら本来はADD COLUMN IF NOT EXISTS）
  // 稼働中のDBには直接SQLを実行してカラムを追加しておく想定。

  await database.exec(`
    CREATE TABLE IF NOT EXISTS product_aliases (
      alias_code TEXT PRIMARY KEY,
      product_code TEXT NOT NULL REFERENCES products(product_code) ON DELETE CASCADE,
      tenant_id INTEGER REFERENCES tenants(id) ON DELETE SET NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await database.exec(`
    CREATE TABLE IF NOT EXISTS product_doughs (
      product_code TEXT NOT NULL,
      product_name TEXT NOT NULL,
      dough_code TEXT NOT NULL,
      dough_name TEXT,
      dough_amount REAL NOT NULL,
      tenant_id INTEGER REFERENCES tenants(id) ON DELETE SET NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (product_code, dough_code)
    );
  `);

  try {
    await database.exec(`ALTER TABLE product_doughs ADD COLUMN IF NOT EXISTS tenant_id INTEGER REFERENCES tenants(id) ON DELETE SET NULL;`);
  } catch (e) {
    // column might already exist
  }

  await database.exec(`
    CREATE TABLE IF NOT EXISTS ingredients (
      ingredient_code TEXT PRIMARY KEY,
      ingredient_name TEXT NOT NULL,
      type TEXT DEFAULT 'material',
      purchase_weight INTEGER,
      purchase_price INTEGER,
      status TEXT DEFAULT 'active',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // 既存のingredientsテーブルにtypeカラムを追加（既に存在する場合はエラーになるため無視）
  try {
    await database.exec(`ALTER TABLE ingredients ADD COLUMN type TEXT DEFAULT 'material';`);
  } catch (e) {
    // column might already exist
  }

  await database.exec(`
    CREATE TABLE IF NOT EXISTS wips (
      wip_code TEXT NOT NULL,
      wip_name TEXT NOT NULL,
      memo TEXT,
      informart_url TEXT,
      tenant_id INTEGER REFERENCES tenants(id) ON DELETE SET NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (wip_code, tenant_id)
    );
  `);

  await database.exec(`
    CREATE TABLE IF NOT EXISTS wip_ingredients (
      wip_code TEXT NOT NULL,
      ingredient_code TEXT NOT NULL,
      ingredient_name TEXT,
      ingredient_amount REAL NOT NULL,
      tenant_id INTEGER REFERENCES tenants(id) ON DELETE SET NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (wip_code, ingredient_code, tenant_id),
      FOREIGN KEY (wip_code, tenant_id) REFERENCES wips(wip_code, tenant_id) ON DELETE CASCADE,
      FOREIGN KEY (ingredient_code, tenant_id) REFERENCES ingredients(ingredient_code, tenant_id) ON DELETE CASCADE
    );
  `);

  await database.exec(`
    CREATE TABLE IF NOT EXISTS doughs (
      dough_id TEXT NOT NULL,
      dough_name TEXT NOT NULL,
      ingredient_code TEXT NOT NULL,
      ingredient_name TEXT,
      bakers_percent REAL,
      memo TEXT,
      informart_url TEXT,
      tenant_id INTEGER,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (dough_id, ingredient_code),
      FOREIGN KEY(ingredient_code) REFERENCES ingredients(ingredient_code)
    );
  `);

  await database.exec(`
    CREATE TABLE IF NOT EXISTS sub_doughs (
      dough_id TEXT PRIMARY KEY,
      dough_name TEXT NOT NULL,
      base_dough_id TEXT NOT NULL,
      base_dough_name TEXT NOT NULL,
      base_dough_amount REAL NOT NULL,
      memo TEXT,
      informart_url TEXT,
      tenant_id INTEGER,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await database.exec(`
    CREATE TABLE IF NOT EXISTS sub_dough_ingredients (
      dough_id TEXT NOT NULL,
      ingredient_code TEXT NOT NULL,
      ingredient_name TEXT NOT NULL,
      ingredient_amount REAL NOT NULL,
      tenant_id INTEGER,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (dough_id, ingredient_code),
      FOREIGN KEY(ingredient_code) REFERENCES ingredients(ingredient_code)
    );
  `);

  await database.exec(`
    CREATE TABLE IF NOT EXISTS product_ingredients (
      product_code TEXT NOT NULL,
      product_name TEXT NOT NULL,
      ingredient_code TEXT NOT NULL,
      ingredient_name TEXT,
      ingredient_amount REAL NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (product_code, ingredient_code),
      FOREIGN KEY(ingredient_code) REFERENCES ingredients(ingredient_code)
    );
  `);

  await database.exec(`
    CREATE TABLE IF NOT EXISTS mixer_capacities (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      icon TEXT NOT NULL,
      max_capacity_kg INTEGER NOT NULL,
      store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE
    );
  `);
  
  await database.exec(`
    CREATE TABLE IF NOT EXISTS daily_production_plans (
      id SERIAL PRIMARY KEY,
      store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
      target_date TEXT NOT NULL,
      plan_data TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(target_date, store_id)
    );
  `);

  await database.exec(`
    CREATE TABLE IF NOT EXISTS ingredient_usages (
      id SERIAL PRIMARY KEY,
      store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
      target_date TEXT NOT NULL,
      batch_id TEXT NOT NULL,
      ingredient_code TEXT NOT NULL,
      ingredient_name TEXT NOT NULL,
      used_weight_grams REAL NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
  
  await database.exec(`
    CREATE TABLE IF NOT EXISTS batch_executions (
      id SERIAL PRIMARY KEY,
      store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
      target_date TEXT NOT NULL,
      batch_id TEXT NOT NULL,
      executed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(store_id, target_date, batch_id)
    );
  `);
  
  // 発注元ごとの内訳データを格納するテーブル
  await database.exec(`
    CREATE TABLE IF NOT EXISTS order_breakdowns (
      id            SERIAL PRIMARY KEY,
      store_id      INTEGER REFERENCES stores(id) ON DELETE CASCADE,
      order_date    TEXT NOT NULL,
      product_code  TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      dept_name     TEXT NOT NULL,
      display_name  TEXT NOT NULL,
      quantity      INTEGER NOT NULL,
      created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // テナント（会社）テーブル：1テナントが複数の店舗を持つ階層構造
  await database.exec(`
    CREATE TABLE IF NOT EXISTS tenants (
      id          SERIAL PRIMARY KEY,
      tenant_code TEXT UNIQUE NOT NULL,
      tenant_name TEXT NOT NULL,
      plan        TEXT DEFAULT 'basic',
      status      TEXT DEFAULT 'active',
      created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // フェーズ1: ユーザー＆店舗管理基盤
  await database.exec(`
    CREATE TABLE IF NOT EXISTS stores (
      id         SERIAL PRIMARY KEY,
      tenant_id  INTEGER REFERENCES tenants(id) ON DELETE SET NULL,
      store_code TEXT UNIQUE NOT NULL,
      store_name TEXT NOT NULL,
      has_cafe   BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    ALTER TABLE stores ADD COLUMN IF NOT EXISTS has_cafe BOOLEAN NOT NULL DEFAULT FALSE;
  `);

  await database.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id              SERIAL PRIMARY KEY,
      tenant_id       INTEGER REFERENCES tenants(id) ON DELETE SET NULL,
      username        TEXT UNIQUE NOT NULL,
      role            TEXT NOT NULL CHECK (role IN ('super_admin', 'admin', 'master', 'manager', 'chef', 'store_loss_manager', 'company_loss_manager', 'area_loss_manager', 'hq_loss_viewer')),
      pin_code        TEXT,
      password        TEXT,
      display_name    TEXT NOT NULL,
      failed_attempts INTEGER DEFAULT 0,
      locked_until    TIMESTAMP WITH TIME ZONE DEFAULT NULL,
      created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await database.exec(`
    CREATE TABLE IF NOT EXISTS user_stores (
      user_id  INTEGER REFERENCES users(id) ON DELETE CASCADE,
      store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
      PRIMARY KEY (user_id, store_id)
    );
  `);

  await database.exec(`
    CREATE TABLE IF NOT EXISTS store_products (
      id SERIAL PRIMARY KEY,
      tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      product_code TEXT NOT NULL,
      product_name TEXT NOT NULL,
      retail_price INTEGER DEFAULT 0,
      cost_price NUMERIC(10, 2) DEFAULT 0,
      category TEXT DEFAULT '',
      sub_category TEXT DEFAULT '',
      characteristics TEXT DEFAULT '',
      alias_1 TEXT DEFAULT '',
      alias_2 TEXT DEFAULT '',
      alias_3 TEXT DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (tenant_id, product_code),
      UNIQUE (tenant_id, product_name)
    );
  `);

  // 販売商品マスタに「中カテゴリー（生地の種類）」と「商品原価」を安全追加（既存テーブル同期用）
  try {
    await database.exec(`ALTER TABLE store_products ADD COLUMN IF NOT EXISTS sub_category TEXT DEFAULT '';`);
    await database.exec(`ALTER TABLE store_products ADD COLUMN IF NOT EXISTS cost_price NUMERIC(10, 2) DEFAULT 0;`);
  } catch (e) {
    // カラムが既に存在する場合などは無視
  }

  // 企業ごとの2階層カテゴリー定義テーブル
  await database.exec(`
    CREATE TABLE IF NOT EXISTS store_product_categories (
      id SERIAL PRIMARY KEY,
      tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      major_category TEXT NOT NULL,
      sub_category TEXT NOT NULL,
      major_sort_order INTEGER NOT NULL DEFAULT 0,
      sub_sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (tenant_id, major_category, sub_category)
    );
    CREATE INDEX IF NOT EXISTS idx_store_product_categories_tenant_order
      ON store_product_categories(tenant_id, major_sort_order, sub_sort_order);
  `);

  await database.exec(`
    CREATE TABLE IF NOT EXISTS store_sales_orders (
      id SERIAL PRIMARY KEY,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      order_date TEXT NOT NULL,
      product_code TEXT NOT NULL,
      product_name TEXT NOT NULL,
      quantity NUMERIC(10, 2) NOT NULL CHECK ((quantity * 4) = TRUNC(quantity * 4)),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (store_id, order_date, product_code)
    );
  `);

  await database.exec(`
    CREATE TABLE IF NOT EXISTS waste_records (
      id SERIAL PRIMARY KEY,
      store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
      target_date TEXT NOT NULL,
      product_code TEXT NOT NULL,
      product_name TEXT,
      order_quantity NUMERIC(10, 2) DEFAULT 0 CHECK (order_quantity IS NULL OR (order_quantity * 4) = TRUNC(order_quantity * 4)),
      waste_count NUMERIC(10, 2) DEFAULT 0 CHECK (waste_count IS NULL OR (waste_count * 4) = TRUNC(waste_count * 4)),
      sold_out_time TEXT,
      comment TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(store_id, target_date, product_code)
    );
  `);

  // ロス記録に「納品差異」と「試食数」を追加（既に存在する場合は何もしない）
  try {
    await database.exec(`ALTER TABLE waste_records ADD COLUMN IF NOT EXISTS delivery_diff NUMERIC(10, 2) DEFAULT 0;`);
    await database.exec(`ALTER TABLE waste_records ADD COLUMN IF NOT EXISTS sample_count NUMERIC(10, 2) DEFAULT 0;`);
  } catch (e) {
    // カラムが既に存在する場合などは無視
  }

  await database.exec(`
    CREATE TABLE IF NOT EXISTS waste_photo_logs (
      id SERIAL PRIMARY KEY,
      store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
      target_date TEXT NOT NULL,
      image_base64 TEXT NOT NULL,
      results_json TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await database.exec(`
    CREATE TABLE IF NOT EXISTS store_profiles (
      id SERIAL PRIMARY KEY,
      store_id INTEGER UNIQUE NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      business_hours TEXT,
      location_characteristics TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await database.exec(`
    CREATE TABLE IF NOT EXISTS daily_loss_ai_analyses (
      id SERIAL PRIMARY KEY,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      target_date TEXT NOT NULL,
      ai_comment TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(store_id, target_date)
    );
  `);

  // 日別実売上データ（パン売上・カフェ売上・軽量テーブル）
  await database.exec(`
    CREATE TABLE IF NOT EXISTS daily_sales_records (
      id SERIAL PRIMARY KEY,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      target_date TEXT NOT NULL,
      sales_type TEXT NOT NULL CHECK (sales_type IN ('bakery', 'cafe')),
      net_sales INTEGER NOT NULL CHECK (net_sales >= 0),
      tax_amount INTEGER DEFAULT NULL CHECK (tax_amount IS NULL OR tax_amount >= 0),
      gross_sales INTEGER DEFAULT NULL CHECK (gross_sales IS NULL OR gross_sales >= 0),
      receipt_date TEXT DEFAULT NULL,
      customer_count INTEGER DEFAULT NULL CHECK (customer_count IS NULL OR customer_count >= 0),
      item_count INTEGER DEFAULT NULL CHECK (item_count IS NULL OR item_count >= 0),
      cash_sales INTEGER DEFAULT NULL CHECK (cash_sales IS NULL OR cash_sales >= 0),
      input_method TEXT NOT NULL DEFAULT 'manual' CHECK (input_method IN ('ocr', 'manual', 'ocr_edited')),
      memo TEXT DEFAULT '',
      updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (store_id, target_date, sales_type)
    );
    ALTER TABLE daily_sales_records ADD COLUMN IF NOT EXISTS cash_sales INTEGER DEFAULT NULL;
    CREATE INDEX IF NOT EXISTS idx_daily_sales_records_store_date ON daily_sales_records(store_id, target_date);
    CREATE INDEX IF NOT EXISTS idx_daily_sales_records_date ON daily_sales_records(target_date);
  `);

  // 日別レシート画像データ専用テーブル（自動削除なし・永続保存）
  await database.exec(`
    CREATE TABLE IF NOT EXISTS daily_sales_receipts (
      id SERIAL PRIMARY KEY,
      sales_record_id INTEGER NOT NULL UNIQUE REFERENCES daily_sales_records(id) ON DELETE CASCADE,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      target_date TEXT NOT NULL,
      sales_type TEXT NOT NULL CHECK (sales_type IN ('bakery', 'cafe')),
      image_base64 TEXT NOT NULL,
      image_size_bytes INTEGER NOT NULL DEFAULT 0,
      ocr_raw_json JSONB DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (store_id, target_date, sales_type)
    );
    CREATE INDEX IF NOT EXISTS idx_daily_sales_receipts_store_date ON daily_sales_receipts(store_id, target_date);
  `);

  // 監査ログ用テーブルの追加・拡張
  await database.exec(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id SERIAL PRIMARY KEY,
      tenant_id INTEGER,
      user_id INTEGER,
      store_id INTEGER,
      action TEXT NOT NULL,
      category TEXT DEFAULT 'general',
      table_name TEXT NOT NULL,
      record_id TEXT,
      description TEXT,
      ip_address TEXT,
      old_data JSONB,
      new_data JSONB,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS tenant_id INTEGER;
    ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS category TEXT DEFAULT 'general';
    ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS description TEXT;
    ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS ip_address TEXT;
    CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_created ON audit_logs(tenant_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_category ON audit_logs(category);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
  `);

  // セキュリティ監査ログ用テーブル
  await database.exec(`
    CREATE TABLE IF NOT EXISTS security_logs (
      id SERIAL PRIMARY KEY,
      tenant_id INTEGER,
      user_id INTEGER,
      username_attempted TEXT,
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      message TEXT NOT NULL,
      action_advice TEXT,
      ip_address TEXT,
      user_agent TEXT,
      endpoint TEXT,
      metadata JSONB,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_security_logs_created ON security_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_security_logs_severity ON security_logs(severity);
    CREATE INDEX IF NOT EXISTS idx_security_logs_event_type ON security_logs(event_type);
    CREATE INDEX IF NOT EXISTS idx_security_logs_tenant ON security_logs(tenant_id);
  `);

  // users テーブルのセキュリティ強化カラム（失敗回数・ロック日時）の安全追加
  await database.exec(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_attempts INTEGER DEFAULT 0;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMP WITH TIME ZONE DEFAULT NULL;
  `);

  // クリスマス期間限定 受発注システム専用テーブル群（完全分離）
  await database.exec(`
    CREATE TABLE IF NOT EXISTS xmas_accounts (
      id SERIAL PRIMARY KEY,
      tenant_id INTEGER REFERENCES tenants(id) ON DELETE CASCADE,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('tokyo_store', 'regional_store', 'xmas_manager', 'xmas_factory', 'xmas_headquarters')),
      is_active BOOLEAN DEFAULT TRUE,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TIMESTAMP NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS xmas_orders (
      id SERIAL PRIMARY KEY,
      tenant_id INTEGER REFERENCES tenants(id) ON DELETE CASCADE,
      account_id INTEGER REFERENCES xmas_accounts(id) ON DELETE CASCADE,
      order_datetime TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      staff_name TEXT NOT NULL,
      order_route TEXT NOT NULL,
      web_reservation_no TEXT,
      payment_status TEXT NOT NULL,
      discount_type TEXT NOT NULL,
      delivery_date TEXT NOT NULL,
      delivery_time TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      memo TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS xmas_order_items (
      id SERIAL PRIMARY KEY,
      order_id INTEGER REFERENCES xmas_orders(id) ON DELETE CASCADE,
      product_name TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS xmas_product_limits (
      id SERIAL PRIMARY KEY,
      tenant_id INTEGER REFERENCES tenants(id) ON DELETE CASCADE,
      product_name TEXT NOT NULL,
      max_limit INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (tenant_id, product_name)
    );

    CREATE TABLE IF NOT EXISTS xmas_settings (
      id SERIAL PRIMARY KEY,
      tenant_id INTEGER REFERENCES tenants(id) ON DELETE CASCADE,
      setting_key TEXT NOT NULL,
      setting_value TEXT NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (tenant_id, setting_key)
    );

    CREATE INDEX IF NOT EXISTS idx_xmas_orders_tenant_account ON xmas_orders(tenant_id, account_id);
    CREATE INDEX IF NOT EXISTS idx_xmas_orders_delivery ON xmas_orders(delivery_date, delivery_time);
    CREATE INDEX IF NOT EXISTS idx_xmas_order_items_order_id ON xmas_order_items(order_id);
    CREATE INDEX IF NOT EXISTS idx_xmas_accounts_tenant ON xmas_accounts(tenant_id);

    ALTER TABLE xmas_accounts ADD COLUMN IF NOT EXISTS failed_attempts INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE xmas_accounts ADD COLUMN IF NOT EXISTS locked_until TIMESTAMP NULL;

    ALTER TABLE xmas_accounts ENABLE ROW LEVEL SECURITY;
    ALTER TABLE xmas_orders ENABLE ROW LEVEL SECURITY;
    ALTER TABLE xmas_order_items ENABLE ROW LEVEL SECURITY;
    ALTER TABLE xmas_product_limits ENABLE ROW LEVEL SECURITY;
    ALTER TABLE xmas_settings ENABLE ROW LEVEL SECURITY;
  `);

  console.log('PostgreSQL Database initialized successfully.');
}

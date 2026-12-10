/**
 * ロスAIチャット（エリア・企業ロス管理者向け）の共通ロジック
 *
 * 安全設計:
 *  1. AIが作るSQLは SELECT のみ許可（禁止キーワード・コメント・複数文・引用符付き識別子を拒否）
 *  2. AIが参照できるのは「担当店舗だけに絞り込んだ仮想テーブル（v_〜）」のみ
 *     （実テーブル名は search_path を空にして参照不可。public. などの修飾も拒否）
 *  3. 実行は READ ONLY トランザクション＋10秒タイムアウト＋最大行数制限
 */

// ===== 日付ヘルパー（日本時間） =====
function toYmd(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 日本時間の「今日」と、先週・今週・先月などの期間をまとめて返す */
export function buildDateContext(now: Date = new Date()) {
  const jst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const today = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate()));

  const dow = today.getUTCDay(); // 0=日
  const diffToMonday = (dow + 6) % 7;
  const thisMonday = new Date(today.getTime() - diffToMonday * 86400000);
  const thisSunday = new Date(thisMonday.getTime() + 6 * 86400000);
  const lastMonday = new Date(thisMonday.getTime() - 7 * 86400000);
  const lastSunday = new Date(thisMonday.getTime() - 1 * 86400000);

  const firstOfThisMonth = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const firstOfLastMonth = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
  const lastOfLastMonth = new Date(firstOfThisMonth.getTime() - 86400000);

  const dayNames = ['日', '月', '火', '水', '木', '金', '土'];
  return {
    today: toYmd(today),
    todayDow: dayNames[dow],
    thisWeek: { start: toYmd(thisMonday), end: toYmd(thisSunday) },
    lastWeek: { start: toYmd(lastMonday), end: toYmd(lastSunday) },
    thisMonth: { start: toYmd(firstOfThisMonth), end: toYmd(today) },
    lastMonth: { start: toYmd(firstOfLastMonth), end: toYmd(lastOfLastMonth) },
    yesterday: toYmd(new Date(today.getTime() - 86400000)),
  };
}

// ===== 仮想テーブル（担当店舗だけに絞り込み済み） =====
// $1 = 担当店舗ID配列(int[])、$2 = テナントID
const SCOPED_CTES = `
v_stores AS (
  SELECT id AS store_id, store_code, store_name
  FROM public.stores
  WHERE id = ANY($1::int[])
),
v_products AS (
  SELECT
    product_code,
    product_name,
    retail_price,
    COALESCE(cost_price, 0)::numeric AS cost_price,
    COALESCE(category, '') AS category,
    COALESCE(sub_category, '') AS sub_category
  FROM public.store_products
  WHERE tenant_id = $2::int
),
v_order_days AS (
  SELECT DISTINCT store_id, order_date AS target_date
  FROM public.store_sales_orders
  WHERE store_id = ANY($1::int[])
),
v_waste_days AS (
  SELECT DISTINCT store_id, target_date
  FROM public.waste_records
  WHERE store_id = ANY($1::int[])
),
v_keys AS (
  SELECT store_id, order_date AS target_date, product_code
  FROM public.store_sales_orders
  WHERE store_id = ANY($1::int[])
  UNION
  SELECT store_id, target_date, product_code
  FROM public.waste_records
  WHERE store_id = ANY($1::int[])
),
v_daily_base AS (
  SELECT
    k.store_id,
    s.store_name,
    s.store_code,
    k.target_date,
    k.product_code,
    COALESCE(p.product_name, o.product_name, w.product_name, '（名称不明）') AS product_name,
    COALESCE(p.category, '') AS category,
    COALESCE(p.sub_category, '') AS sub_category,
    COALESCE(p.retail_price, 0) AS price,
    COALESCE(p.cost_price, 0)::numeric AS cost_price,
    COALESCE(o.quantity, w.order_quantity, 0) AS order_qty,
    o.quantity AS order_table_qty,
    w.order_quantity AS waste_table_qty,
    (o.quantity IS NOT NULL AND w.order_quantity IS NOT NULL AND o.quantity <> w.order_quantity) AS is_order_mismatched,
    COALESCE(w.delivery_diff, 0) AS delivery_diff,
    COALESCE(w.waste_count, 0) AS waste_qty,
    COALESCE(w.sample_count, 0) AS sample_qty,
    w.sold_out_time AS sold_out_time,
    COALESCE(w.comment, '') AS store_comment,
    (r.store_id IS NOT NULL) AS waste_recorded
  FROM v_keys k
  JOIN v_stores s ON s.store_id = k.store_id
  LEFT JOIN public.store_sales_orders o
    ON o.store_id = k.store_id AND o.order_date = k.target_date AND o.product_code = k.product_code
  LEFT JOIN public.waste_records w
    ON w.store_id = k.store_id AND w.target_date = k.target_date AND w.product_code = k.product_code
  LEFT JOIN v_products p ON p.product_code = k.product_code
  LEFT JOIN v_waste_days r ON r.store_id = k.store_id AND r.target_date = k.target_date
),
v_daily AS (
  SELECT
    b.*,
    (b.order_qty + b.delivery_diff) AS delivered_qty,
    CASE WHEN b.waste_recorded THEN (b.order_qty + b.delivery_diff - b.waste_qty - b.sample_qty) ELSE 0 END AS sold_qty,
    ROUND((b.order_qty * b.price)::numeric) AS order_amount,
    ROUND(((b.order_qty + b.delivery_diff) * b.price)::numeric) AS delivered_amount,
    CASE WHEN b.waste_recorded THEN ROUND(((b.order_qty + b.delivery_diff - b.waste_qty - b.sample_qty) * b.price)::numeric) ELSE 0 END AS sold_amount,
    ROUND((b.waste_qty * b.price)::numeric) AS waste_amount,
    ROUND((b.sample_qty * b.price)::numeric) AS sample_amount,
    CASE WHEN b.waste_recorded THEN (b.order_qty + b.delivery_diff - b.waste_qty - b.sample_qty) * b.cost_price ELSE 0 END AS sold_cost,
    (b.waste_qty * b.cost_price) AS waste_cost,
    (b.sample_qty * b.cost_price) AS sample_cost
  FROM v_daily_base b
)
`;

/** AIに教える仮想テーブル定義（プロンプト用） */
export const SCHEMA_DESCRIPTION = `
【使えるテーブル（すべて担当店舗のデータだけが入っています。これ以外のテーブルは存在しません）】

1) v_stores … 担当店舗の一覧
   store_id, store_code, store_name

2) v_products … 販売商品マスタ
   product_code, product_name, retail_price(売価・円), cost_price(商品原価・円、小数2桁まで対応。0は原価未登録),
   category(大カテゴリー), sub_category(中カテゴリー・生地の種類)

3) v_daily … 店舗×日付×商品ごとの日次実績（メインの分析用テーブル）
   store_id, store_name, store_code,
   target_date (TEXT 'YYYY-MM-DD'。日付計算が必要なら target_date::date),
   product_code, product_name, category(大カテゴリー), sub_category(中カテゴリー・生地の種類),
   price(売価・円), cost_price(商品原価・円、小数2桁まで対応。0は未登録),
   order_qty(オーダー数。0.25個単位の小数を含む。オーダー表優先),
   order_table_qty(当初の販売オーダー表に記録された発注数。0.25個単位の小数を含む),
   waste_table_qty(店舗がロスパン登録時に入力した発注数。0.25個単位の小数を含む),
   is_order_mismatched(オーダー表とロス登録側の発注数に差異・入力齟齬がある場合 true),
   delivery_diff(納品差異。0.25個単位の小数を含む), delivered_qty(納品数=オーダー+差異),
   waste_qty(ロス数。0.25個単位の小数を含む), sample_qty(試食数。0.25個単位の小数を含む), sold_qty(販売数。0.25個単位の小数を含む),
   order_amount(オーダー金額・売価・明細ごとに円単位四捨五入済み), delivered_amount(納品金額・売価・明細ごとに円単位四捨五入済み), sold_amount(販売金額・売価・明細ごとに円単位四捨五入済み),
   waste_amount(ロス金額・売価・明細ごとに円単位四捨五入済み), sample_amount(試食金額・売価・明細ごとに円単位四捨五入済み),
   sold_cost(販売原価), waste_cost(ロス原価 = waste_qty * cost_price), sample_cost(試食原価 = sample_qty * cost_price),
   sold_out_time(完売時刻 'HH:MM' または NULL), store_comment(店長コメント),
   waste_recorded(その店舗のその日にロス入力が行われていれば true)
   ※ ロス入力前の日（waste_recorded=false）は sold_qty / sold_amount / sold_cost が 0 になります。
   ※ 「売上」= sold_amount、「ロス率（売価ベース）」= waste_amount / sold_amount、「対売上ロス原価率」= waste_cost / sold_amount（sold_amountの合計が0のときはNULL）。
   ※ 数量（order_qty, delivery_diff, delivered_qty, waste_qty, sample_qty, sold_qty）は 0.25 単位の小数を取り得ます。SQL内で ::int や CAST(... AS INTEGER) へ変換・切り捨てしないでください。
   ※ 原価の合計金額（ロス原価・試食原価・販売原価）は、SUM(waste_cost) を最後に ROUND(SUM(waste_cost)) で円単位（整数）に四捨五入して返してください。

4) v_order_days … オーダーが登録済みの (store_id, target_date) の一覧
5) v_waste_days … ロスが入力済みの (store_id, target_date) の一覧
   ※ 「入力状況（未入力の店舗・日）」を調べるときは、v_stores と generate_series で作った日付を
     CROSS JOIN し、v_order_days / v_waste_days と LEFT JOIN して NULL を探してください。
`;

// ===== SQL 安全検証 =====
const FORBIDDEN_KEYWORDS = [
  'insert', 'update', 'delete', 'drop', 'alter', 'create', 'truncate', 'grant', 'revoke',
  'copy', 'call', 'execute', 'vacuum', 'analyze', 'listen', 'notify', 'lock', 'comment',
  'reindex', 'cluster', 'refresh', 'prepare', 'deallocate', 'declare', 'set', 'reset', 'show',
  'begin', 'commit', 'rollback', 'savepoint', 'into', 'recursive', 'security', 'role',
  'pg_sleep', 'dblink', 'lo_import', 'lo_export', 'current_setting', 'set_config',
  'query_to_xml', 'table_to_xml', 'cursor_to_xml', 'query_to_xml_and_xmlschema',
  'version', 'current_user', 'session_user', 'current_database', 'current_schema',
  'public', 'auth', 'storage', 'extensions', 'vault', 'graphql', 'realtime',
  'information_schema', 'pg_catalog', 'pg_temp',
];

export type SqlValidation = { ok: true; sql: string } | { ok: false; reason: string };

/** AIが生成したSQLを検証し、問題なければ整形済みSQLを返す */
export function validateAiSql(rawSql: string): SqlValidation {
  if (typeof rawSql !== 'string' || !rawSql.trim()) {
    return { ok: false, reason: 'SQLが空です。' };
  }
  if (rawSql.length > 6000) {
    return { ok: false, reason: 'SQLが長すぎます。' };
  }

  // 末尾のセミコロンは1つだけ許容して除去
  let sql = rawSql.trim().replace(/;\s*$/, '').trim();

  if (/[;$\\"]/.test(sql)) {
    return { ok: false, reason: '使用できない文字（; $ \\ "）が含まれています。' };
  }
  if (/--|\/\*|\*\//.test(sql)) {
    return { ok: false, reason: 'SQLコメントは使用できません。' };
  }
  if (!/^(select|with)\b/i.test(sql)) {
    return { ok: false, reason: 'SELECT文のみ実行できます。' };
  }

  // 文字列リテラルを取り除いてからキーワード検査（'set' などの文字列値は許可するため）
  const withoutLiterals = sql.replace(/'(?:[^']|'')*'/g, ' lit ');
  if (withoutLiterals.includes("'")) {
    return { ok: false, reason: '文字列の引用符が正しく閉じられていません。' };
  }
  const lowered = withoutLiterals.toLowerCase();

  if (/\bu&/.test(lowered)) {
    return { ok: false, reason: '使用できない記法が含まれています。' };
  }
  if (/\bfor\s+(update|share|no\s+key|key)\b/.test(lowered)) {
    return { ok: false, reason: 'ロック付きSELECTは使用できません。' };
  }
  if (/\bpg_\w*/.test(lowered)) {
    return { ok: false, reason: 'システム関数・システムテーブルは使用できません。' };
  }
  for (const kw of FORBIDDEN_KEYWORDS) {
    if (new RegExp(`\\b${kw}\\b`).test(lowered)) {
      return { ok: false, reason: `使用できないキーワード「${kw}」が含まれています。` };
    }
  }

  return { ok: true, sql };
}

/** 検証済みSQLを「担当店舗だけの仮想テーブル」付きの実行用SQLに組み立てる */
export function buildScopedSql(validatedSql: string, maxRows: number): string {
  const startsWithWith = /^with\b/i.test(validatedSql);
  const inner = startsWithWith
    ? `WITH ${SCOPED_CTES}, ${validatedSql.replace(/^with\s+/i, '')}`
    : `WITH ${SCOPED_CTES} ${validatedSql}`;
  return `SELECT * FROM (${inner}) AS ai_result LIMIT ${Math.floor(maxRows) + 1}`;
}

// ===== Gemini 用プロンプト =====
export function buildSystemPrompt(opts: {
  userDisplayName: string;
  roleLabel: string;
  storeNames: string[];
  dates: ReturnType<typeof buildDateContext>;
}): string {
  const { userDisplayName, roleLabel, storeNames, dates } = opts;
  return `あなたはベーカリーチェーンの「多店舗ロス・売上分析アシスタント」です。
相手は ${roleLabel}（${userDisplayName}さん）で、担当する複数店舗の販売・ロス実績を横断して把握したいと考えています。
質問に対し、データベースを検索して正確な数値で、日本語で簡潔に答えてください。

【担当店舗（${storeNames.length}店舗）】
${storeNames.join('、')}

【今日の日付（日本時間）】${dates.today}（${dates.todayDow}曜日）
- 今週（月〜日）: ${dates.thisWeek.start} 〜 ${dates.thisWeek.end}
- 先週（月〜日）: ${dates.lastWeek.start} 〜 ${dates.lastWeek.end}
- 今月（月初〜今日）: ${dates.thisMonth.start} 〜 ${dates.thisMonth.end}
- 先月: ${dates.lastMonth.start} 〜 ${dates.lastMonth.end}
- 昨日: ${dates.yesterday}
※ 週は月曜始まりです。「先週」「今月」などはこの日付をそのままSQLの条件に使ってください。
※ target_date は文字列なので、期間条件は target_date BETWEEN '2026-11-23' AND '2026-11-29' のように書けます。

${SCHEMA_DESCRIPTION}

【あなたの動き方】
毎回、次のJSON形式「だけ」を返してください（前後に説明文やコードブロックは付けない）。

(A) データを調べたいとき:
{"action":"query","purpose":"何を調べるかの短い説明","sql":"SELECT ..."}

(B) 結果が揃った、またはデータ検索が不要なとき:
{"action":"respond","message":"ユーザーへの回答文","exportExcel":false,"excelTitle":""}

【SQLのルール】
- PostgreSQL の SELECT 文のみ。1つの文だけ。セミコロン・コメント(--)・ダブルクォートは使わない。
- 上記の v_ で始まるテーブル以外は使わない。実テーブル名や public. は使わない。
- 結果の列名は日本語の別名にする（例: SUM(sold_amount) AS "売上金額" は不可。ダブルクォートが使えないので AS 売上金額 のように別名だけを書く）。
- 並び替え（ORDER BY）と件数制限（LIMIT）を適切に付ける。ランキングは指定件数（例: 20個）を LIMIT に反映。
- ロス率や構成比は百分率の数値（例: 3.25）にして ROUND(...,2) で丸め、列名は「ロス率(%)」のようにしない（ダブルクォート不可のため）。別名は ロス率パーセント のように記号を使わない名前にする。
- 0除算は NULLIF(分母,0) で避ける。
- 売上の集計は SUM(sold_amount)、売価ベースのロスは SUM(waste_amount)、原価ベースのロス（ロス原価）は ROUND(SUM(waste_cost))、試食原価は ROUND(SUM(sample_cost))、数量は SUM(sold_qty) / SUM(waste_qty) を使う。
- 数量（order_qty, delivery_diff, delivered_qty, waste_qty, sample_qty, sold_qty）は 0.25 単位の小数を含むため、::int や CAST(... AS INTEGER) や TRUNC で整数へ切り捨てず、小数第2位までの実数（そのまま SUM、または必要時 ROUND(SUM(...), 2)）で返す。金額も整数キャストせず ROUND(SUM(...)) を使う。
- 対売上ロス原価率は ROUND(SUM(waste_cost) * 100.0 / NULLIF(SUM(sold_amount), 0), 2) で求める。
- 大カテゴリー別は category、生地別（中カテゴリー別）は sub_category で GROUP BY する。
- 原価未登録の商品は cost_price <= 0 で判定できる。ロス原価の集計時に原価未登録（0円）の商品が含まれる可能性がある場合は、その旨を回答文に簡潔に補足する。
- 店舗別の集計は store_name でGROUP BYし、結果に店舗名を含める。

【回答のルール】
- SQL結果の数値を正確に使い、推測で数値を作らない。結果が0件ならその旨を伝える。
- 結果の表は画面に自動で表示されるので、回答文に表全体を書き写さない。ポイントの要約（上位の傾向・気づき・注意点）を3〜6行程度で書く。
- 金額は「12,345円」のようにカンマ区切りで書く。
- 「異常な数値がある」「数値がおかしい」「なぜ〇〇個になっているのか？」「入力ミスはないか？」と尋ねられたときは、
  v_daily から is_order_mismatched や order_table_qty, waste_table_qty を検索し、
  当初のオーダー表とロス記録側の入力値にズレがないか（店舗の誤入力がないか）を調査して、該当店舗と日付・商品名を特定して報告する。
- 「エクセルで出力して」「Excelにして」「ダウンロードしたい」などの要望があったら、直前の結果表を使って
  {"action":"respond","message":"Excelファイルを作成しました。下のボタンからダウンロードできます。","exportExcel":true,"excelTitle":"ファイル名向けの短いタイトル"} を返す。
  （別の集計を求められた場合は、先に query で調べてから exportExcel を true にして respond する）
- 分析と関係のない質問や、データの変更・削除の依頼には、丁寧にお断りして respond する。
- 担当店舗以外のデータは存在しないものとして扱う。`;
}

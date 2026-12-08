import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { runReadOnlyQuery } from '@/lib/readOnlyDb';
import { getSessionUser } from '@/lib/session';
import { resolveLossStoreId } from '@/lib/lossStore';
import {
  buildDateContext,
  buildScopedSql,
  buildSystemPrompt,
  validateAiSql,
} from '@/lib/lossAiChat';

// このAIチャットを使えるロール（店舗ロス管理者は対象外）
const ALLOWED_ROLES = ['company_loss_manager', 'area_loss_manager', 'hq_loss_viewer', 'admin', 'super_admin'];

const MAX_RESULT_ROWS = 1000; // 画面・Excelに返す最大行数
const MAX_QUERY_LOOPS = 4; // 1回の質問でAIが検索できる最大回数
const FEEDBACK_ROWS = 60; // AIに結果を見せる最大行数

type ChatMessage = { role: 'user' | 'assistant'; content: string };
type ResultTable = { columns: string[]; rows: any[][]; totalRows: number; truncated: boolean };

const ROLE_LABELS: Record<string, string> = {
  company_loss_manager: '企業ロス統括管理者',
  area_loss_manager: 'エリアロス統括管理者',
  hq_loss_viewer: '本部閲覧',
  admin: '管理者',
  super_admin: 'システム管理者',
};

// ログインユーザーが分析できる「テナントID」と「店舗ID一覧」を決める
async function resolveScope(user: any) {
  const db = await getDb();

  let tenantId: number | null = user.tenant_id ? Number(user.tenant_id) : null;
  if (!tenantId) {
    const resolved = await resolveLossStoreId(db, user);
    if (resolved.storeId) {
      const st = await db.get('SELECT tenant_id FROM stores WHERE id = ?', [resolved.storeId]);
      if (st?.tenant_id) tenantId = Number(st.tenant_id);
    }
  }
  if (!tenantId) return { tenantId: null, stores: [] as { id: number; store_name: string }[] };

  let stores: { id: number; store_name: string }[];
  if (user.role === 'area_loss_manager') {
    // エリア管理者は担当店舗（user_stores）のみ
    stores = await db.all(
      `SELECT s.id, s.store_name
       FROM stores s
       JOIN user_stores us ON us.store_id = s.id
       WHERE us.user_id = ? AND s.tenant_id = ?
       ORDER BY s.store_code ASC`,
      [user.id, tenantId]
    );
  } else {
    // 企業ロス管理者などは自社（テナント）の全店舗
    stores = await db.all(
      'SELECT id, store_name FROM stores WHERE tenant_id = ? ORDER BY store_code ASC',
      [tenantId]
    );
  }
  return { tenantId, stores };
}

// Geminiから返ってきたテキストをJSONとして読む（コードブロックが付いていても対応）
function parseModelJson(text: string): any | null {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function callGemini(systemPrompt: string, contents: any[]): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY が設定されていません。');

  const modelName = process.env.GEMINI_MODEL || 'gemini-flash-latest';
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 2048,
          responseMimeType: 'application/json',
          thinkingConfig: { thinkingLevel: 'LOW' },
        },
      }),
    }
  );
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `Gemini API error (${res.status})`);
  }
  return data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text || '').join('') || '';
}

// 結果表をAIに見せるための短いテキストにする
function tableToFeedback(table: ResultTable): string {
  const shown = table.rows.slice(0, FEEDBACK_ROWS);
  const body = shown.map(r => JSON.stringify(r)).join('\n');
  return `列: ${JSON.stringify(table.columns)}\n行数: ${table.totalRows}${
    table.truncated ? '（上限で切り捨て）' : ''
  }\n先頭${shown.length}行:\n${body}`;
}

// クライアントから戻ってきた「直前の表」を安全な形に整える
function sanitizeClientTable(t: any): ResultTable | null {
  if (!t || !Array.isArray(t.columns) || !Array.isArray(t.rows)) return null;
  const columns = t.columns.slice(0, 40).map((c: any) => String(c).slice(0, 100));
  const rows = t.rows.slice(0, MAX_RESULT_ROWS).map((r: any) =>
    Array.isArray(r) ? r.slice(0, columns.length) : []
  );
  return { columns, rows, totalRows: rows.length, truncated: false };
}

export async function POST(req: Request) {
  try {
    const { user, error } = await getSessionUser();
    if (error || !user) {
      return NextResponse.json({ error: '認証エラー：ログインし直してください。' }, { status: 401 });
    }
    if (!ALLOWED_ROLES.includes(user.role)) {
      return NextResponse.json(
        { error: 'このAI分析機能は、エリアロス統括管理者・企業ロス統括管理者のみ利用できます。' },
        { status: 403 }
      );
    }

    const body = await req.json();
    const rawMessages: any[] = Array.isArray(body?.messages) ? body.messages : [];
    const messages: ChatMessage[] = rawMessages
      .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .slice(-12)
      .map(m => ({ role: m.role, content: String(m.content).slice(0, 2000) }));

    if (messages.length === 0 || messages[messages.length - 1].role !== 'user') {
      return NextResponse.json({ error: '質問が入力されていません。' }, { status: 400 });
    }

    const { tenantId, stores } = await resolveScope(user);
    if (!tenantId || stores.length === 0) {
      return NextResponse.json(
        { error: '分析対象の店舗が見つかりません。担当店舗の割り当てを管理者に確認してください。' },
        { status: 400 }
      );
    }
    const storeIds = stores.map(s => Number(s.id));

    const systemPrompt = buildSystemPrompt({
      userDisplayName: user.displayName || user.username,
      roleLabel: ROLE_LABELS[user.role] || user.role,
      storeNames: stores.map(s => s.store_name),
      dates: buildDateContext(),
    });

    // 会話履歴をGemini形式に変換（直前の結果表の概要を最後の質問に添える）
    const clientLastTable = sanitizeClientTable(body?.lastTable);
    const contents: any[] = messages.map((m, idx) => {
      let text = m.content;
      if (idx === messages.length - 1 && clientLastTable) {
        text += `\n\n【参考：画面に表示中の直前の結果表】\n${tableToFeedback(clientLastTable)}`;
      }
      return { role: m.role === 'user' ? 'user' : 'model', parts: [{ text }] };
    });

    let currentTable: ResultTable | null = null;
    const queryLog: { purpose: string; sql: string; error?: string }[] = [];

    for (let loop = 0; loop < MAX_QUERY_LOOPS + 1; loop++) {
      const modelText = await callGemini(systemPrompt, contents);
      const parsed = parseModelJson(modelText);

      // JSONで返ってこなかった場合は、そのまま回答として扱う
      if (!parsed || typeof parsed !== 'object') {
        return NextResponse.json({
          message: modelText.trim() || '回答を生成できませんでした。もう一度お試しください。',
          table: currentTable,
          exportExcel: false,
          excelTitle: '',
          queries: queryLog,
        });
      }

      if (parsed.action === 'query') {
        // 検索回数の上限を超えたら打ち切る
        if (loop >= MAX_QUERY_LOOPS) break;

        const purpose = String(parsed.purpose || '').slice(0, 200);
        const sqlText = String(parsed.sql || '');
        contents.push({ role: 'model', parts: [{ text: JSON.stringify(parsed) }] });

        const validation = validateAiSql(sqlText);
        if (!validation.ok) {
          queryLog.push({ purpose, sql: sqlText, error: validation.reason });
          contents.push({
            role: 'user',
            parts: [{ text: `【SQL検証エラー】${validation.reason}\nルールに沿ってSQLを書き直してください。` }],
          });
          continue;
        }

        try {
          const scopedSql = buildScopedSql(validation.sql, MAX_RESULT_ROWS);
          const result = await runReadOnlyQuery(scopedSql, [storeIds, tenantId], {
            id: user.id,
            tenant_id: tenantId,
            role: user.role,
          });
          const truncated = result.rows.length > MAX_RESULT_ROWS;
          const rows = result.rows.slice(0, MAX_RESULT_ROWS).map(r => result.columns.map(c => r[c] ?? null));
          currentTable = { columns: result.columns, rows, totalRows: rows.length, truncated };
          queryLog.push({ purpose, sql: validation.sql });
          contents.push({
            role: 'user',
            parts: [{ text: `【SQL実行結果】\n${tableToFeedback(currentTable)}\n\nこの結果をもとに、回答するか、追加で調べるか判断してください。` }],
          });
        } catch (e: any) {
          const msg = String(e?.message || e).slice(0, 300);
          queryLog.push({ purpose, sql: validation.sql, error: msg });
          contents.push({
            role: 'user',
            parts: [{ text: `【SQL実行エラー】${msg}\nSQLを修正して再実行するか、できない場合はその旨を回答してください。` }],
          });
        }
        continue;
      }

      // action === 'respond'
      let exportExcel = parsed.exportExcel === true;
      let table = currentTable;
      if (exportExcel && !table) table = clientLastTable;
      let message = String(parsed.message || '').trim() || '回答を生成できませんでした。';

      if (exportExcel && (!table || table.rows.length === 0)) {
        exportExcel = false;
        message = 'Excelに出力できる結果表がまだありません。先に集計したい内容を質問してください。';
      }

      return NextResponse.json({
        message,
        table,
        exportExcel,
        excelTitle: String(parsed.excelTitle || '').slice(0, 60),
        queries: queryLog,
      });
    }

    return NextResponse.json({
      message: 'うまく集計できませんでした。質問の条件（期間や店舗など）をもう少し具体的にしてお試しください。',
      table: currentTable,
      exportExcel: false,
      excelTitle: '',
      queries: queryLog,
    });
  } catch (err: any) {
    console.error('Loss AI chat error:', err);
    return NextResponse.json(
      { error: 'AI分析でエラーが発生しました。', details: err?.message || String(err) },
      { status: 500 }
    );
  }
}

import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/session';

// Data URI (data:image/jpeg;base64,...) から mimeType と純粋な Base64 文字列を抽出するヘルパー
function extractBase64AndMime(dataUri: string): { mimeType: string; base64Data: string } {
  const match = dataUri.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (match) {
    return { mimeType: match[1], base64Data: match[2] };
  }
  return {
    mimeType: 'image/jpeg',
    base64Data: dataUri.replace(/^data:image\/\w+;base64,/, ''),
  };
}

// 数値パース用ヘルパー（0以上の整数円に変換、不正値や負値は null）
function toNonNegativeIntOrNull(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const cleaned = typeof val === 'string' ? val.replace(/[,¥￥円\s]/g, '') : val;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num);
}

// レシート上の営業日付文字列を YYYY-MM-DD に正規化するヘルパー
function normalizeReceiptDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const isoMatch = trimmed.match(/(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})/);
  if (!isoMatch) return null;
  const y = isoMatch[1];
  const m = String(Number(isoMatch[2])).padStart(2, '0');
  const d = String(Number(isoMatch[3])).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export async function POST(req: Request) {
  try {
    const { user, error } = await getSessionUser();
    if (error || !user) {
      return NextResponse.json({ error: '認証エラー：ログインし直してください。' }, { status: 401 });
    }
    if (user.role === 'hq_loss_viewer') {
      return NextResponse.json({ error: '本部閲覧権限ではレシート解析機能は利用できません（閲覧専用です）。' }, { status: 403 });
    }

    const { imageBase64, targetDate, salesType } = await req.json();

    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return NextResponse.json({ error: 'レシート画像が提供されていません。' }, { status: 400 });
    }

    // 画像サイズの上限チェック（圧縮済み画像を想定しつつ過大ペイロードを防止）
    const MAX_BASE64_LENGTH = 10 * 1024 * 1024;
    if (imageBase64.length > MAX_BASE64_LENGTH) {
      return NextResponse.json(
        { error: '画像サイズが大きすぎます（上限: 約7MB）。カメラの設定やサイズを調整して再度お試しください。' },
        { status: 413 }
      );
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        { error: 'サーバーに GEMINI_API_KEY が設定されていません。管理者にお問い合わせください。' },
        { status: 500 }
      );
    }

    const modelName = process.env.GEMINI_MODEL || 'gemini-flash-latest';
    const { mimeType, base64Data } = extractBase64AndMime(imageBase64);
    const labelType = salesType === 'cafe' ? 'カフェ部門レジ' : 'パン販売レジ';

    const prompt = `あなたは日本のベーカリー店舗のPOSレジ日計精算レポート（${labelType}）を読み取る経理アシスタントです。
添付された精算レシート写真から、以下の項目を正確に読み取り、指定のJSON形式のみを返してください。

【読み取りルール】
1. netSales（純売上・税抜、整数円）:
   - 「純売上」「税抜売上」「売上合計（税抜）」など、値引・割引後かつ消費税抜きの売上金額を読み取ってください。
   - 東芝テック等のレジでは「純売上」欄の右側に印字されている金額が税抜売上です（「売上」欄に値引等がある場合は値引後の「純売上」を優先）。
   - 万一レシートに税抜金額の記載がなく「総売上計（税込）」と「消費税」しか記載がない場合は、総売上計 − 消費税 を計算して設定してください。
2. taxAmount（消費税合計、整数円）:
   - 「消費税」「外税」「消費税額」の合計金額を読み取ってください。
   - 8%対象税額と10%対象税額にのみ分かれている場合は、両方を合算した整数値を設定してください。
3. grossSales（総売上計・税込、整数円）:
   - 「総売上計」「税込売上合計」「合計」などの消費税込み総合計を読み取ってください。
4. receiptDate（営業日付）:
   - 「営業日付」「日付」を YYYY-MM-DD 形式で抽出してください（例: "2026年 2月20日" -> "2026-02-20"）。読み取れない場合は null。
5. customerCount（客数・整数）と cashSales（現金売上高・整数円）と itemCount（点数・整数）:
   - 「客数」が読み取れれば整数で、不明なら null。
   - 「現金」（取引別の中の「現金」の金額）が読み取れれば現金売上高として整数円で、不明なら null。
   - 「純売上 点数」が読み取れれば整数で、不明なら null。
6. confidence: 読み取りの確信度（"high" / "medium" / "low"）。
7. note: 読み取りの補足や注意点があれば短い日本語1文、問題なければ空文字 ""。

※数値は必ずカンマ・円記号なしの純粋な整数（または不明時は null）にしてください。
※出力JSON形式:
{
  "netSales": 231735,
  "taxAmount": 18821,
  "grossSales": 250556,
  "receiptDate": "2026-02-20",
  "customerCount": 194,
  "cashSales": 79132,
  "itemCount": 639,
  "confidence": "high",
  "note": ""
}`;

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                { text: prompt },
                { inlineData: { data: base64Data, mimeType } },
              ],
            },
          ],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.1,
            thinkingConfig: {
              thinkingLevel: 'LOW',
            },
          },
        }),
      }
    );

    const geminiData = await geminiRes.json();
    if (!geminiRes.ok) {
      throw new Error(geminiData?.error?.message || `Gemini API error (${geminiRes.status})`);
    }

    const rawText = geminiData?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const jsonStr = rawText.replace(/```json/gi, '').replace(/```/g, '').trim();
    let parsed: any = {};
    try {
      parsed = JSON.parse(jsonStr);
    } catch {
      parsed = {};
    }

    let netSales = toNonNegativeIntOrNull(parsed?.netSales);
    const taxAmount = toNonNegativeIntOrNull(parsed?.taxAmount);
    const grossSales = toNonNegativeIntOrNull(parsed?.grossSales);
    const receiptDate = normalizeReceiptDate(parsed?.receiptDate);
    const customerCount = toNonNegativeIntOrNull(parsed?.customerCount);
    const cashSales = toNonNegativeIntOrNull(parsed?.cashSales);
    const itemCount = toNonNegativeIntOrNull(parsed?.itemCount);
    const confidence = ['high', 'medium', 'low'].includes(parsed?.confidence) ? parsed.confidence : 'medium';
    const note = typeof parsed?.note === 'string' ? parsed.note.trim() : '';

    // 税抜金額が取れず税込と消費税が取れた場合の補完
    if (netSales === null && grossSales !== null && taxAmount !== null && grossSales >= taxAmount) {
      netSales = grossSales - taxAmount;
    }

    // 自動検算・整合性警告の生成
    const warnings: string[] = [];
    if (netSales === null) {
      warnings.push('純売上（税抜）を読み取れませんでした。写真が不鮮明な場合は撮り直すか、手入力で金額を入力してください。');
    }
    if (netSales !== null && taxAmount !== null && grossSales !== null && netSales + taxAmount !== grossSales) {
      warnings.push(
        `金額の検算にズレがあります（税抜 ¥${netSales.toLocaleString()} ＋ 税 ¥${taxAmount.toLocaleString()} ≠ 税込 ¥${grossSales.toLocaleString()}）。レシート写真を見て金額をご確認ください。`
      );
    }
    if (receiptDate && targetDate && receiptDate !== String(targetDate)) {
      warnings.push(
        `レシート記載の営業日付（${receiptDate}）が、画面で選択中の日付（${targetDate}）と異なります。対象日をお確かめください。`
      );
    }

    return NextResponse.json({
      result: {
        netSales,
        taxAmount,
        grossSales,
        receiptDate,
        customerCount,
        cashSales,
        itemCount,
        confidence,
        note,
      },
      warnings,
    });
  } catch (error: any) {
    console.error('Gemini Receipt OCR Error:', error);
    return NextResponse.json(
      {
        error: 'レシートのAI読み取りに失敗しました。手入力で登録するか、もう一度撮影してください。',
        details: process.env.NODE_ENV === 'production' ? undefined : error.message,
      },
      { status: 500 }
    );
  }
}

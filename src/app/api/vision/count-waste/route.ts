import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getSessionUser } from '@/lib/session';
import { resolveLossStoreId } from '@/lib/lossStore';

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

export async function POST(req: Request) {
  try {
    const { user, error } = await getSessionUser();
    if (error || !user) {
      return NextResponse.json({ error: '認証エラー：ログインし直してください。' }, { status: 401 });
    }
    if (user.role === 'hq_loss_viewer') {
      return NextResponse.json({ error: '本部閲覧権限ではAIカウント機能は利用できません（閲覧専用です）。' }, { status: 403 });
    }

    const { imageBase64, products } = await req.json();

    if (!imageBase64) {
      return NextResponse.json({ error: '画像が提供されていません。' }, { status: 400 });
    }

    // 画像サイズの上限チェック（実データ約7.5MB相当、DoSやAPI過大請求を防止）
    const MAX_BASE64_LENGTH = 10 * 1024 * 1024;
    if (typeof imageBase64 === 'string' && imageBase64.length > MAX_BASE64_LENGTH) {
      return NextResponse.json(
        { error: '画像サイズが大きすぎます（上限: 約7MB）。カメラの設定やサイズを調整して再度お試しください。' },
        { status: 413 }
      );
    }

    if (!Array.isArray(products) || products.length === 0) {
      return NextResponse.json(
        { error: '対象日の販売商品リストが空です。先にオーダー表を取り込んでください。' },
        { status: 400 }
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
    const db = await getDb();

    // 操作対象の店舗を決定（学習データをその店舗に絞るため）
    const resolved = await resolveLossStoreId(db, user);
    if (resolved.error) {
      return NextResponse.json({ error: resolved.error }, { status: resolved.status });
    }
    const storeId = resolved.storeId;

    // 過去の学習データ：通信速度を落とさないよう、500KB以下の軽量な直近1件のみ画像を取得し、
    // 過去3件分の正解JSONはテキスト参考資料として高速に読み込む
    const pastLogs = await db.all(
      `SELECT
         CASE WHEN LENGTH(image_base64) <= 500000 THEN image_base64 ELSE NULL END AS image_base64,
         results_json
       FROM waste_photo_logs
       WHERE store_id = $1
       ORDER BY created_at DESC
       LIMIT 3`,
      [storeId]
    );

    const { mimeType, base64Data } = extractBase64AndMime(imageBase64);

    // 販売商品マスタの2階層カテゴリー・特性情報があれば取得して認識精度を高める
    const storeRow = await db.get('SELECT tenant_id FROM stores WHERE id = $1', [storeId]);
    const tenantId = storeRow?.tenant_id || user.tenant_id || null;
    const masterInfoMap = new Map<string, { category: string; subCategory: string; characteristics: string }>();
    if (tenantId) {
      const masterRows = await db.all(
        `SELECT product_code, category, sub_category, characteristics FROM store_products WHERE tenant_id = $1`,
        [tenantId]
      );
      for (const mr of masterRows) {
        masterInfoMap.set(mr.product_code, {
          category: mr.category || '',
          subCategory: mr.sub_category || '',
          characteristics: mr.characteristics || '',
        });
      }
    }

    const productListText = products
      .map((p: any) => {
        const info = masterInfoMap.get(p.product_code);
        const extra: string[] = [];
        if (info?.category) {
          const catLabel =
            info.subCategory && info.subCategory !== info.category
              ? `${info.category}/${info.subCategory}`
              : info.category;
          extra.push(`分類:${catLabel}`);
        } else if (info?.subCategory) {
          extra.push(`生地:${info.subCategory}`);
        }
        if (info?.characteristics) extra.push(`特徴:${info.characteristics}`);
        return `- "${p.product_code}": ${p.product_name}${extra.length > 0 ? ` (${extra.join(' / ')})` : ''}`;
      })
      .join('\n');

    const prompt = `あなたはベーカリー店舗のロス管理スタッフです。
画像に写っているパンの種類と個数を素早く正確に数えてください。
対象は以下のリストに含まれる商品のみです。パンの見た目や値札（プライスカード）の文字を手がかりに判定し、写っている商品（1個以上、整数でカウント）のみをJSON配列で返してください。
※過去の参考データに店舗手動修正による0.25単位の小数（例: 0.5）が含まれる場合がありますが、あなたの出力は整数（1個単位）で返してください。

【対象商品リスト】
${productListText}

【出力形式（JSON配列のみ）】
[{"product_code": "商品コード", "product_name": "商品名", "count": 整数}]`;

    const contents: any[] = [];

    // 速度と精度のバランスを最大化するため、直近1件の軽量画像があればお手本として添付
    const latestWithImage = pastLogs?.find((log: any) => log.image_base64 && log.results_json);
    if (latestWithImage) {
      const pastImg = extractBase64AndMime(latestWithImage.image_base64);
      contents.push({
        role: 'user',
        parts: [
          { text: 'この店舗の棚画像からロスパンの種類と個数をカウントしてJSON配列で返してください。' },
          { inlineData: { data: pastImg.base64Data, mimeType: pastImg.mimeType } },
        ],
      });
      contents.push({
        role: 'model',
        parts: [{ text: latestWithImage.results_json }],
      });
    }

    // 今回の撮影画像とプロンプトを追加
    contents.push({
      role: 'user',
      parts: [
        { text: prompt },
        { inlineData: { data: base64Data, mimeType } },
      ],
    });

    // Gemini REST API を直接呼び出し、x-goog-api-key ヘッダー経由で安全に認証する
    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents,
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

    const text = geminiData?.candidates?.[0]?.content?.parts?.[0]?.text || '[]';

    // JSONのパース（万が一 Markdown コードブロックが含まれていても安全に除去）
    const jsonStr = text.replace(/```json/gi, '').replace(/```/g, '').trim();
    const parsedData = JSON.parse(jsonStr);

    // 配列形式のバリデーションと正規化（写真カウントは1個単位の整数とし、丸め後に0になる項目を除外）
    const validCodes = new Set(products.map((p: any) => String(p.product_code)));
    const normalized = Array.isArray(parsedData)
      ? parsedData
          .filter(
            (item: any) =>
              item &&
              typeof item.product_code === 'string' &&
              validCodes.has(item.product_code) &&
              Number(item.count) > 0
          )
          .map((item: any) => ({
            product_code: String(item.product_code),
            product_name: String(item.product_name || ''),
            count: Math.max(0, Math.round(Number(item.count) || 0)),
          }))
          .filter((item: any) => item.count > 0)
      : [];

    return NextResponse.json({ result: normalized });
  } catch (error: any) {
    console.error('Gemini Vision API Error:', error);
    return NextResponse.json(
      {
        error: 'AIによる画像の解析に失敗しました。',
        details: process.env.NODE_ENV === 'production' ? undefined : error.message,
      },
      { status: 500 }
    );
  }
}

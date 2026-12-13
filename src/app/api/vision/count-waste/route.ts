import { NextResponse } from 'next/server';

// 旧「棚のパン写真カウント」API は廃止され、レジ日計精算レシートOCR (/api/vision/read-receipt) へ置き換えられました
export async function POST() {
  return NextResponse.json(
    {
      error: '棚写真による自動カウント機能は廃止されました。レジ日計精算レシートの撮影読取をご利用ください。',
    },
    { status: 410 }
  );
}

import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getSessionUser } from '@/lib/session';
import {
  ALL_STORES_ALLOWED_ROLES,
  type AllStoresPeriodMode,
  buildAllStoresAnalytics,
} from '@/lib/allStoresAnalytics';

export async function GET(req: Request) {
  try {
    const { user, error } = await getSessionUser();
    if (error || !user) {
      return NextResponse.json({ error: '認証エラー：ログインし直してください。' }, { status: 401 });
    }
    if (!ALL_STORES_ALLOWED_ROLES.includes(user.role)) {
      return NextResponse.json({ error: '全店売上一覧を閲覧する権限がありません。' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const rawPeriodMode = searchParams.get('periodMode') || 'week';
    const periodMode: AllStoresPeriodMode = ['day', 'week', 'month', 'year'].includes(rawPeriodMode)
      ? (rawPeriodMode as AllStoresPeriodMode)
      : 'week';

    const date = searchParams.get('date') || undefined;
    const year = parseInt(searchParams.get('year') || '', 10) || undefined;
    const week = parseInt(searchParams.get('week') || '', 10) || undefined;
    const month = parseInt(searchParams.get('month') || '', 10) || undefined;
    const storeIdsParam = searchParams.get('storeIds');
    const requestedStoreIds = storeIdsParam
      ? storeIdsParam
          .split(',')
          .map(s => Number(s.trim()))
          .filter(n => Number.isInteger(n) && n > 0)
      : null;

    const db = await getDb(user);
    const result = await buildAllStoresAnalytics(db, user, {
      periodMode,
      date,
      year,
      week,
      month,
      requestedStoreIds,
    });

    if (result.error || !result.data) {
      return NextResponse.json({ error: result.error || '集計に失敗しました。' }, { status: result.status || 400 });
    }

    return NextResponse.json(result.data);
  } catch (error: any) {
    console.error('Error in all-stores analytics API:', error);
    return NextResponse.json(
      {
        error: '全店売上一覧の取得に失敗しました。',
        details: process.env.NODE_ENV === 'production' ? undefined : error.message,
      },
      { status: 500 }
    );
  }
}

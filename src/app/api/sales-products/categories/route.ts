import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getSessionUser } from '@/lib/session';
import { resolveLossStoreId } from '@/lib/lossStore';
import { cleanTrimming } from '@/lib/productNormalizer';
import { buildCategoryGroupsFromRows, CategoryGroup } from '@/lib/productCategories';

// ログインユーザーの tenant_id を解決するヘルパー
async function resolveTenantId(db: any, user: any): Promise<number | null> {
  if (user.tenant_id) return Number(user.tenant_id);
  const resolved = await resolveLossStoreId(db, user);
  if (resolved.storeId) {
    const store = await db.get('SELECT tenant_id FROM stores WHERE id = ?', [resolved.storeId]);
    if (store?.tenant_id) return Number(store.tenant_id);
  }
  return null;
}

// 閲覧可能ロール（ロス管理画面のすべてのロール）
function canViewCategories(role: string): boolean {
  return ['company_loss_manager', 'area_loss_manager', 'hq_loss_viewer', 'store_loss_manager', 'admin', 'super_admin'].includes(role);
}

// 編集可能ロール（企業ロス統括管理者＋システム管理権限のみ。エリア・店舗管理者は不可）
function canEditCategories(role: string): boolean {
  return ['company_loss_manager', 'admin', 'super_admin'].includes(role);
}

export async function GET() {
  try {
    const { user, error } = await getSessionUser();
    if (error || !user) {
      return NextResponse.json({ error: '認証エラー：ログインし直してください。' }, { status: 401 });
    }
    if (!canViewCategories(user.role)) {
      return NextResponse.json({ error: 'カテゴリー情報の閲覧権限がありません。' }, { status: 403 });
    }

    const db = await getDb();
    const tenantId = await resolveTenantId(db, user);
    if (!tenantId) {
      return NextResponse.json({ error: '所属企業が特定できません。' }, { status: 400 });
    }

    let rows: any[] = [];
    try {
      rows = await db.all(
        `SELECT major_category, sub_category, major_sort_order, sub_sort_order
         FROM store_product_categories
         WHERE tenant_id = ?
         ORDER BY major_sort_order ASC, sub_sort_order ASC, id ASC`,
        [tenantId]
      );
    } catch (e: any) {
      // テーブル未作成環境でもアプリが落ちないよう標準定義へフォールバック
      if (e?.code !== '42P01') throw e;
      rows = [];
    }

    const groups = buildCategoryGroupsFromRows(rows);
    const isCustomized = rows.length > 0;

    // 登録済み商品のカテゴリー使用件数を集計（編集画面での影響確認・リスト外取込用）
    const usageRows = await db.all(
      `SELECT COALESCE(category, '') AS category, COALESCE(sub_category, '') AS sub_category, COUNT(*)::int AS cnt
       FROM store_products
       WHERE tenant_id = ?
       GROUP BY COALESCE(category, ''), COALESCE(sub_category, '')`,
      [tenantId]
    );

    const majorCounts: Record<string, number> = {};
    const subCounts: Record<string, number> = {};
    const productSubsByMajor = new Map<string, Set<string>>();

    for (const u of usageRows || []) {
      const cat = cleanTrimming(u.category);
      const sub = cleanTrimming(u.sub_category);
      const cnt = Number(u.cnt || 0);
      if (cat) {
        majorCounts[cat] = (majorCounts[cat] || 0) + cnt;
        if (!productSubsByMajor.has(cat)) {
          productSubsByMajor.set(cat, new Set());
        }
        if (sub) {
          productSubsByMajor.get(cat)!.add(sub);
        }
      }
      if (cat && sub) {
        const key = `${cat}___${sub}`;
        subCounts[key] = (subCounts[key] || 0) + cnt;
      }
    }

    // 現在のカテゴリー定義に含まれていない大カテゴリー（例: 旧「食パン系」など）を抽出
    const definedMajorSet = new Set(groups.map(g => g.category));
    const unlistedMajors = Object.entries(majorCounts)
      .filter(([cat]) => !definedMajorSet.has(cat))
      .map(([category, count]) => ({
        category,
        count,
        subCategories: Array.from(productSubsByMajor.get(category) || []),
      }))
      .sort((a, b) => b.count - a.count);

    return NextResponse.json({
      groups,
      isCustomized,
      majorCounts,
      subCounts,
      unlistedMajors,
    });
  } catch (err: any) {
    console.error('Failed to fetch product categories:', err);
    return NextResponse.json(
      { error: 'カテゴリー設定の取得に失敗しました。', details: err.message },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const { user, error } = await getSessionUser();
    if (error || !user) {
      return NextResponse.json({ error: '認証エラー：ログインし直してください。' }, { status: 401 });
    }
    if (!canEditCategories(user.role)) {
      return NextResponse.json(
        { error: 'カテゴリーの編集権限がありません（企業ロス統括管理者限定機能です）。' },
        { status: 403 }
      );
    }

    const db = await getDb();
    const tenantId = await resolveTenantId(db, user);
    if (!tenantId) {
      return NextResponse.json({ error: '所属企業が特定できません。' }, { status: 400 });
    }

    const body = await req.json();
    const rawGroups = Array.isArray(body?.groups) ? body.groups : [];
    const syncProducts = body?.syncProducts !== false;
    const rawMajorRenames: Array<{ from: string; to: string }> = Array.isArray(body?.majorRenames)
      ? body.majorRenames
      : [];
    const rawSubRenames: Array<{ majorCategory: string; from: string; to: string }> = Array.isArray(body?.subRenames)
      ? body.subRenames
      : [];

    if (rawGroups.length === 0) {
      return NextResponse.json(
        { error: '大カテゴリーは1件以上登録してください。' },
        { status: 400 }
      );
    }

    // 入力値の正規化と重複・空文字チェック
    const normalizedGroups: CategoryGroup[] = [];
    const majorSeen = new Set<string>();

    for (let i = 0; i < rawGroups.length; i++) {
      const g = rawGroups[i];
      const major = cleanTrimming(g?.category);
      if (!major) {
        return NextResponse.json(
          { error: `${i + 1}番目の大カテゴリー名が空欄です。名称を入力するか行を削除してください。` },
          { status: 400 }
        );
      }
      if (majorSeen.has(major)) {
        return NextResponse.json(
          { error: `大カテゴリー「${major}」が重複しています。別の名称にしてください。` },
          { status: 400 }
        );
      }
      majorSeen.add(major);

      const rawSubs: any[] = Array.isArray(g?.subCategories) ? g.subCategories : [];
      const subSeen = new Set<string>();
      const cleanedSubs: string[] = [];

      for (const rs of rawSubs) {
        const sub = cleanTrimming(rs);
        if (!sub) continue;
        if (subSeen.has(sub)) {
          return NextResponse.json(
            { error: `大カテゴリー「${major}」の中で、中カテゴリー「${sub}」が重複しています。` },
            { status: 400 }
          );
        }
        subSeen.add(sub);
        cleanedSubs.push(sub);
      }

      // 中カテゴリーが空の場合は大カテゴリー名を1件自動補完
      if (cleanedSubs.length === 0) {
        cleanedSubs.push(major);
      }

      normalizedGroups.push({
        category: major,
        subCategories: cleanedSubs,
      });
    }

    let syncedProductCount = 0;

    await db.transaction(async (txDb: any) => {
      // 1. 既存の自社カテゴリー定義を入れ替え保存
      await txDb.run('DELETE FROM store_product_categories WHERE tenant_id = ?', [tenantId]);

      for (let mIdx = 0; mIdx < normalizedGroups.length; mIdx++) {
        const group = normalizedGroups[mIdx];
        for (let sIdx = 0; sIdx < group.subCategories.length; sIdx++) {
          const sub = group.subCategories[sIdx];
          await txDb.run(
            `INSERT INTO store_product_categories (tenant_id, major_category, sub_category, major_sort_order, sub_sort_order)
             VALUES (?, ?, ?, ?, ?)`,
            [tenantId, group.category, sub, mIdx, sIdx]
          );
        }
      }

      // 2. 名称変更された大カテゴリー・中カテゴリーを登録済み商品へ安全に連動更新（2段階置換で入替衝突を防止）
      if (syncProducts) {
        const validMajorRenames = rawMajorRenames
          .map(r => ({ from: cleanTrimming(r?.from), to: cleanTrimming(r?.to) }))
          .filter(r => r.from && r.to && r.from !== r.to);

        if (validMajorRenames.length > 0) {
          for (let i = 0; i < validMajorRenames.length; i++) {
            const token = `__TMP_MAJOR_RENAME_${i}_${Date.now()}__`;
            const res = await txDb.run(
              `UPDATE store_products SET category = ?, updated_at = CURRENT_TIMESTAMP
               WHERE tenant_id = ? AND category = ?`,
              [token, tenantId, validMajorRenames[i].from]
            );
            syncedProductCount += Number(res?.changes || 0);
            (validMajorRenames[i] as any)._token = token;
          }
          for (const r of validMajorRenames as any[]) {
            await txDb.run(
              `UPDATE store_products SET category = ?, updated_at = CURRENT_TIMESTAMP
               WHERE tenant_id = ? AND category = ?`,
              [r.to, tenantId, r._token]
            );
          }
        }

        const validSubRenames = rawSubRenames
          .map(r => ({
            majorCategory: cleanTrimming(r?.majorCategory),
            from: cleanTrimming(r?.from),
            to: cleanTrimming(r?.to),
          }))
          .filter(r => r.majorCategory && r.from && r.to && r.from !== r.to);

        if (validSubRenames.length > 0) {
          for (let i = 0; i < validSubRenames.length; i++) {
            const token = `__TMP_SUB_RENAME_${i}_${Date.now()}__`;
            const res = await txDb.run(
              `UPDATE store_products SET sub_category = ?, updated_at = CURRENT_TIMESTAMP
               WHERE tenant_id = ? AND category = ? AND sub_category = ?`,
              [token, tenantId, validSubRenames[i].majorCategory, validSubRenames[i].from]
            );
            syncedProductCount += Number(res?.changes || 0);
            (validSubRenames[i] as any)._token = token;
          }
          for (const r of validSubRenames as any[]) {
            await txDb.run(
              `UPDATE store_products SET sub_category = ?, updated_at = CURRENT_TIMESTAMP
               WHERE tenant_id = ? AND category = ? AND sub_category = ?`,
              [r.to, tenantId, r.majorCategory, r._token]
            );
          }
        }
      }
    });

    return NextResponse.json({
      success: true,
      groups: normalizedGroups,
      syncedProductCount,
    });
  } catch (err: any) {
    console.error('Failed to save product categories:', err);
    return NextResponse.json(
      { error: 'カテゴリー設定の保存に失敗しました。', details: err.message },
      { status: 500 }
    );
  }
}

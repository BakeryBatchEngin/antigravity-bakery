import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getSessionUser } from '@/lib/session';
import { resolveLossStoreId } from '@/lib/lossStore';
import { normalizeCostPrice } from '@/lib/productCategories';
import ExcelJS from 'exceljs';

async function resolveTenantId(db: any, user: any): Promise<number | null> {
  if (user.tenant_id) return Number(user.tenant_id);
  const resolved = await resolveLossStoreId(db, user);
  if (resolved.storeId) {
    const store = await db.get('SELECT tenant_id FROM stores WHERE id = ?', [resolved.storeId]);
    if (store?.tenant_id) return Number(store.tenant_id);
  }
  return null;
}

export async function GET() {
  try {
    const { user, error } = await getSessionUser();
    if (error || !user) {
      return NextResponse.json({ error: '認証エラー' }, { status: 401 });
    }

    if (!['company_loss_manager', 'area_loss_manager', 'hq_loss_viewer', 'store_loss_manager', 'admin', 'super_admin'].includes(user.role)) {
      return NextResponse.json({ error: '権限がありません' }, { status: 403 });
    }

    const db = await getDb();
    const tenantId = await resolveTenantId(db, user);
    if (!tenantId) {
      return NextResponse.json({ error: '所属企業が特定できません' }, { status: 400 });
    }

    const products = await db.all(
      `SELECT product_code, product_name, retail_price, cost_price, category, sub_category, characteristics, alias_1, alias_2, alias_3
       FROM store_products
       WHERE tenant_id = ?
       ORDER BY product_code ASC`,
      [tenantId]
    );

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('販売商品マスタ');

    sheet.columns = [
      { header: '商品コード', key: 'product_code', width: 16 },
      { header: '商品名', key: 'product_name', width: 32 },
      { header: '価格', key: 'retail_price', width: 14 },
      { header: '商品原価', key: 'cost_price', width: 14 },
      { header: '大カテゴリー', key: 'category', width: 20 },
      { header: '中カテゴリー（生地の種類）', key: 'sub_category', width: 24 },
      { header: '商品の特性', key: 'characteristics', width: 45 },
      { header: '別名1', key: 'alias_1', width: 20 },
      { header: '別名2', key: 'alias_2', width: 20 },
      { header: '別名3', key: 'alias_3', width: 20 },
    ];

    sheet.getRow(1).font = { bold: true };
    sheet.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFE2E8F0' },
    };

    if (products.length === 0) {
      // 未登録時は入力見本行を1行入れてテンプレートとして使いやすくする
      sheet.addRow({
        product_code: 'S-001',
        product_name: 'バゲット',
        retail_price: 351,
        cost_price: 105.5,
        category: 'ハード系',
        sub_category: 'バゲット生地',
        characteristics: '看板商品・夕方まで欠品厳禁・翌日ラスク加工可',
        alias_1: 'バケット',
        alias_2: 'フランスパン',
        alias_3: '',
      });
    } else {
      for (const p of products) {
        sheet.addRow({
          product_code: p.product_code,
          product_name: p.product_name,
          retail_price: Number(p.retail_price ?? 0),
          cost_price: normalizeCostPrice(p.cost_price),
          category: p.category || '',
          sub_category: p.sub_category || '',
          characteristics: p.characteristics || '',
          alias_1: p.alias_1 || '',
          alias_2: p.alias_2 || '',
          alias_3: p.alias_3 || '',
        });
      }
    }

    const buffer = await workbook.xlsx.writeBuffer();

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': 'attachment; filename="sales_products_master.xlsx"',
      },
    });
  } catch (err: any) {
    console.error('Sales products export error:', err);
    return NextResponse.json({ error: 'Excelの出力に失敗しました' }, { status: 500 });
  }
}

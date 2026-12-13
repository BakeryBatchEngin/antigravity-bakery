import { NextResponse } from 'next/server';
import ExcelJS from 'exceljs';
import { getDb } from '@/lib/db';
import { getSessionUser } from '@/lib/session';
import {
  ALL_STORES_ALLOWED_ROLES,
  type AllStoresPeriodMode,
  buildAllStoresAnalytics,
} from '@/lib/allStoresAnalytics';

export async function POST(req: Request) {
  try {
    const { user, error } = await getSessionUser();
    if (error || !user) {
      return NextResponse.json({ error: '認証エラー：ログインし直してください。' }, { status: 401 });
    }
    if (!ALL_STORES_ALLOWED_ROLES.includes(user.role)) {
      return NextResponse.json({ error: 'Excel出力の権限がありません。' }, { status: 403 });
    }

    const body = await req.json();
    const rawMode = String(body?.periodMode || 'week');
    const periodMode: AllStoresPeriodMode = ['day', 'week', 'month', 'year'].includes(rawMode)
      ? (rawMode as AllStoresPeriodMode)
      : 'week';

    const requestedStoreIds = Array.isArray(body?.storeIds)
      ? body.storeIds.map((id: unknown) => Number(id)).filter((n: number) => Number.isInteger(n) && n > 0)
      : null;

    const db = await getDb(user);
    const result = await buildAllStoresAnalytics(db, user, {
      periodMode,
      date: typeof body?.date === 'string' ? body.date : undefined,
      year: Number(body?.year) || undefined,
      week: Number(body?.week) || undefined,
      month: Number(body?.month) || undefined,
      requestedStoreIds,
    });

    if (result.error || !result.data) {
      return NextResponse.json({ error: result.error || '集計に失敗しました。' }, { status: result.status || 400 });
    }

    const { periodLabel, startDate, endDate, rows, totals } = result.data;

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Antigravity Bakery';
    workbook.created = new Date();
    const sheet = workbook.addWorksheet('全店売上ロス一覧');

    // タイトル・期間情報
    const titleRow = sheet.addRow([`全店売上・ロス・ロス率一覧 - ${periodLabel}`]);
    titleRow.font = { bold: true, size: 13, color: { argb: 'FF064E3B' } };
    const subRow = sheet.addRow([
      `対象期間: ${startDate} 〜 ${endDate} / 対象店舗数: ${totals.storeCount}店舗（※ロス率・ロス原価率・試食率はパン売上のみで算出）`,
    ]);
    subRow.font = { size: 10, color: { argb: 'FF475569' } };
    sheet.addRow([]);

    // ご指定の全11列ヘッダー
    const headers = [
      '店舗名',
      'パン売上(税抜)',
      'カフェ売上(税抜)',
      '合計売上(税抜)',
      'ロス金額(売価)',
      'ロス率(対パン売上)',
      'ロス原価',
      '対売上ロス原価率(対パン売上)',
      '試食金額',
      '試食率(対パン売上)',
      '実売上入力状況',
    ];
    const headerRow = sheet.addRow(headers);
    headerRow.height = 26;
    headerRow.eachCell(cell => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF059669' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.border = {
        top: { style: 'thin' },
        left: { style: 'thin' },
        bottom: { style: 'thin' },
        right: { style: 'thin' },
      };
    });

    const currencyCols = new Set([2, 3, 4, 5, 7, 9]);
    const percentCols = new Set([6, 8, 10]);

    for (const r of rows) {
      const excelRow = sheet.addRow([
        r.hasCafe ? `${r.storeName} ☕` : r.storeName,
        r.bakerySales,
        r.cafeSales !== null ? r.cafeSales : '-',
        r.totalSales,
        r.wasteAmount,
        r.wasteRate,
        r.wasteCost,
        r.wasteCostRate,
        r.sampleAmount,
        r.sampleRate,
        r.statusLabel,
      ]);

      excelRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        };
        if (currencyCols.has(colNumber)) {
          if (typeof cell.value === 'number') {
            cell.numFmt = '¥#,##0';
            cell.alignment = { horizontal: 'right', vertical: 'middle' };
          } else {
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
          }
        } else if (percentCols.has(colNumber)) {
          cell.numFmt = '0.00%';
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
        } else if (colNumber === 11) {
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
        } else {
          cell.alignment = { horizontal: 'left', vertical: 'middle' };
        }
      });
    }

    // 合計行
    const totalRow = sheet.addRow([
      `合計（${totals.storeCount}店舗）`,
      totals.bakerySales,
      totals.cafeSales,
      totals.totalSales,
      totals.wasteAmount,
      totals.wasteRate,
      totals.wasteCost,
      totals.wasteCostRate,
      totals.sampleAmount,
      totals.sampleRate,
      `実売上${totals.actualSalesDays}日 / 推計${totals.estimatedSalesDays}日`,
    ]);
    totalRow.height = 24;
    totalRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.font = { bold: true, size: 11, color: { argb: 'FF0F172A' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
      cell.border = {
        top: { style: 'medium', color: { argb: 'FF059669' } },
        left: { style: 'thin', color: { argb: 'FF94A3B8' } },
        bottom: { style: 'double', color: { argb: 'FF059669' } },
        right: { style: 'thin', color: { argb: 'FF94A3B8' } },
      };
      if (currencyCols.has(colNumber)) {
        cell.numFmt = '¥#,##0';
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      } else if (percentCols.has(colNumber)) {
        cell.numFmt = '0.00%';
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      } else if (colNumber === 11) {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      } else {
        cell.alignment = { horizontal: 'left', vertical: 'middle' };
      }
    });

    // 列幅設定
    const colWidths = [24, 16, 16, 16, 16, 17, 15, 22, 15, 17, 22];
    colWidths.forEach((w, idx) => {
      sheet.getColumn(idx + 1).width = w;
    });

    sheet.views = [{ state: 'frozen', ySplit: 4 }];
    sheet.autoFilter = {
      from: { row: 4, column: 1 },
      to: { row: 4, column: headers.length },
    };

    const buffer = await workbook.xlsx.writeBuffer();
    return new NextResponse(buffer as ArrayBuffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err: any) {
    console.error('All-stores Excel export error:', err);
    return NextResponse.json(
      { error: 'Excelの作成に失敗しました。', details: err?.message || String(err) },
      { status: 500 }
    );
  }
}

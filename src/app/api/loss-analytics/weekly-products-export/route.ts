import { NextResponse } from 'next/server';
import ExcelJS from 'exceljs';
import { getSessionUser } from '@/lib/session';

// 週次実績解析を閲覧できるロス管理全ロール（店舗ロス管理者含む）
const ALLOWED_ROLES = [
  'store_loss_manager',
  'area_loss_manager',
  'company_loss_manager',
  'hq_loss_viewer',
  'admin',
  'super_admin',
];

const MAX_ROWS = 3000;

interface WeeklyProductRowPayload {
  productCode: string;
  productName: string;
  category: string;
  subCategory: string;
  days: { orderQty: number; wasteCount: number }[];
  totalOrderQty: number;
  totalWasteCount: number;
}

export async function POST(req: Request) {
  try {
    const { user, error } = await getSessionUser();
    if (error || !user) {
      return NextResponse.json({ error: '認証エラー：ログインし直してください。' }, { status: 401 });
    }
    if (!ALLOWED_ROLES.includes(user.role)) {
      return NextResponse.json({ error: 'Excel出力の権限がありません。' }, { status: 403 });
    }

    const body = await req.json();
    const periodLabel = String(body?.periodLabel || '週次実績').trim();
    const storeName = String(body?.storeName || '店舗').trim();
    const startDate = String(body?.startDate || '').trim();
    const endDate = String(body?.endDate || '').trim();
    const dayLabels: string[] = Array.isArray(body?.dayLabels) && body.dayLabels.length === 7
      ? body.dayLabels.map((l: unknown) => String(l))
      : ['月', '火', '水', '木', '金', '土', '日'];

    const rows: WeeklyProductRowPayload[] = Array.isArray(body?.rows)
      ? body.rows.slice(0, MAX_ROWS)
      : [];

    if (rows.length === 0) {
      return NextResponse.json({ error: '出力する商品データがありません。' }, { status: 400 });
    }

    const totals: {
      days: { orderQty: number; wasteCount: number }[];
      totalOrderQty: number;
      totalWasteCount: number;
    } | null = body?.totals || null;

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Antigravity Bakery';
    workbook.created = new Date();
    const sheet = workbook.addWorksheet('週次商品別オーダーロス');

    // 1〜2行目：タイトル・対象期間
    const titleRow = sheet.addRow([`週次 商品別オーダー数・ロス数一覧 - ${periodLabel}（${storeName}）`]);
    titleRow.font = { bold: true, size: 13, color: { argb: 'FF064E3B' } };
    const subRow = sheet.addRow([`対象期間: ${startDate} 〜 ${endDate} ／ 商品数: ${rows.length}品目`]);
    subRow.font = { size: 10, color: { argb: 'FF475569' } };
    sheet.addRow([]);

    // 4〜5行目：2段ヘッダー（大分類・中分類・商品名 ＋ 月〜日［オーダー / ロス］ ＋ 週合計［オーダー / ロス］）
    const topHeaders = [
      '大分類',
      '中分類',
      '商品名',
      ...dayLabels.flatMap(lbl => [lbl, '']),
      '週合計',
      '',
    ];
    const subHeaders = [
      '',
      '',
      '',
      ...dayLabels.flatMap(() => ['オーダー', 'ロス']),
      'オーダー',
      'ロス',
    ];

    const hRow1 = sheet.addRow(topHeaders); // Row 4
    const hRow2 = sheet.addRow(subHeaders); // Row 5
    hRow1.height = 22;
    hRow2.height = 20;

    // セル結合（左3列は縦結合、曜日・週合計は2列横結合）
    sheet.mergeCells(4, 1, 5, 1);
    sheet.mergeCells(4, 2, 5, 2);
    sheet.mergeCells(4, 3, 5, 3);
    for (let d = 0; d < 8; d++) {
      const startCol = 4 + d * 2;
      sheet.mergeCells(4, startCol, 4, startCol + 1);
    }

    const headerStyle = (cell: ExcelJS.Cell, bgHex: string, fontColor = 'FFFFFFFF') => {
      cell.font = { bold: true, size: 10, color: { argb: fontColor } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgHex } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FF94A3B8' } },
        left: { style: 'thin', color: { argb: 'FF94A3B8' } },
        bottom: { style: 'thin', color: { argb: 'FF94A3B8' } },
        right: { style: 'thin', color: { argb: 'FF94A3B8' } },
      };
    };

    for (let c = 1; c <= 19; c++) {
      headerStyle(hRow1.getCell(c), c >= 18 ? 'FF065F46' : 'FF059669');
      if (c >= 4) {
        const isWasteCol = (c - 4) % 2 === 1;
        headerStyle(
          hRow2.getCell(c),
          isWasteCol ? 'FFFFE4E6' : 'FFF1F5F9',
          isWasteCol ? 'FF9F1239' : 'FF1E293B'
        );
      } else {
        headerStyle(hRow2.getCell(c), 'FF059669');
      }
    }

    // データ行（Row 6〜）
    for (const r of rows) {
      const dayCells = Array.from({ length: 7 }, (_, idx) => {
        const d = r.days?.[idx] || { orderQty: 0, wasteCount: 0 };
        return [Number(d.orderQty || 0), Number(d.wasteCount || 0)];
      }).flat();

      const excelRow = sheet.addRow([
        r.category || '未分類',
        r.subCategory || '-',
        r.productName,
        ...dayCells,
        Number(r.totalOrderQty || 0),
        Number(r.totalWasteCount || 0),
      ]);

      excelRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        };

        if (colNumber <= 3) {
          cell.alignment = { horizontal: 'left', vertical: 'middle' };
          if (colNumber === 3) {
            cell.font = { bold: true, size: 10, color: { argb: 'FF0F172A' } };
          } else {
            cell.font = { size: 9, color: { argb: 'FF475569' } };
          }
        } else {
          const val = Number(cell.value || 0);
          const isWasteCol = (colNumber - 4) % 2 === 1;
          cell.numFmt = Number.isInteger(val) ? '#,##0' : '#,##0.##';
          cell.alignment = { horizontal: 'right', vertical: 'middle' };

          if (colNumber >= 18) {
            cell.fill = {
              type: 'pattern',
              pattern: 'solid',
              fgColor: { argb: isWasteCol ? 'FFFFF1F2' : 'FFECFDF5' },
            };
            cell.font = {
              bold: true,
              size: 10,
              color: { argb: isWasteCol && val > 0 ? 'FFBE123C' : 'FF0F172A' },
            };
          } else if (isWasteCol && val > 0) {
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF1F2' } };
            cell.font = { bold: true, size: 10, color: { argb: 'FFBE123C' } };
          } else if (val === 0) {
            cell.font = { size: 9, color: { argb: 'FF94A3B8' } };
          } else {
            cell.font = { size: 10, color: { argb: 'FF0F172A' } };
          }
        }
      });
    }

    // 合計行
    if (totals) {
      const totalDayCells = Array.from({ length: 7 }, (_, idx) => {
        const d = totals.days?.[idx] || { orderQty: 0, wasteCount: 0 };
        return [Number(d.orderQty || 0), Number(d.wasteCount || 0)];
      }).flat();

      const totalRow = sheet.addRow([
        '合計',
        '',
        `全 ${rows.length} 品目`,
        ...totalDayCells,
        Number(totals.totalOrderQty || 0),
        Number(totals.totalWasteCount || 0),
      ]);
      totalRow.height = 24;
      totalRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
        cell.font = { bold: true, size: 10, color: { argb: 'FF064E3B' } };
        cell.border = {
          top: { style: 'medium', color: { argb: 'FF059669' } },
          left: { style: 'thin', color: { argb: 'FF94A3B8' } },
          bottom: { style: 'double', color: { argb: 'FF059669' } },
          right: { style: 'thin', color: { argb: 'FF94A3B8' } },
        };
        if (colNumber >= 4) {
          const val = Number(cell.value || 0);
          cell.numFmt = Number.isInteger(val) ? '#,##0' : '#,##0.##';
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
        } else {
          cell.alignment = { horizontal: 'left', vertical: 'middle' };
        }
      });
    }

    // 列幅設定
    sheet.getColumn(1).width = 14;
    sheet.getColumn(2).width = 16;
    sheet.getColumn(3).width = 28;
    for (let c = 4; c <= 19; c++) {
      sheet.getColumn(c).width = 9;
    }

    // 左3列・上5行固定
    sheet.views = [{ state: 'frozen', xSplit: 3, ySplit: 5 }];

    const buffer = await workbook.xlsx.writeBuffer();
    return new NextResponse(buffer as ArrayBuffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err: any) {
    console.error('Weekly products Excel export error:', err);
    return NextResponse.json(
      { error: 'Excelの作成に失敗しました。', details: err?.message || String(err) },
      { status: 500 }
    );
  }
}

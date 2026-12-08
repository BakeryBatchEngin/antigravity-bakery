import { NextResponse } from 'next/server';
import ExcelJS from 'exceljs';
import { getSessionUser } from '@/lib/session';

// このAIチャットを使えるロール
const ALLOWED_ROLES = ['company_loss_manager', 'area_loss_manager', 'hq_loss_viewer', 'admin', 'super_admin'];
const MAX_ROWS = 5000;
const MAX_COLUMNS = 40;

// AI分析の結果表をExcel（.xlsx）に変換して返すAPI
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
    const title = String(body?.title || 'AI分析結果').replace(/[\\/:*?\[\]]/g, '_').slice(0, 30) || 'AI分析結果';
    const columns: string[] = Array.isArray(body?.columns)
      ? body.columns.slice(0, MAX_COLUMNS).map((c: any) => String(c).slice(0, 100))
      : [];
    const rows: any[][] = Array.isArray(body?.rows) ? body.rows.slice(0, MAX_ROWS) : [];

    if (columns.length === 0 || rows.length === 0) {
      return NextResponse.json({ error: '出力するデータがありません。' }, { status: 400 });
    }

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Antigravity Bakery AI分析';
    workbook.created = new Date();
    const sheet = workbook.addWorksheet(title);

    // ヘッダー行（緑背景・白文字・太字）
    const headerRow = sheet.addRow(columns);
    headerRow.height = 24;
    headerRow.eachCell(cell => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF059669' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.border = {
        top: { style: 'thin' },
        left: { style: 'thin' },
        bottom: { style: 'thin' },
        right: { style: 'thin' },
      };
    });

    // 列ごとに「数値列かどうか」を判定
    const isNumericColumn = columns.map((_, ci) => {
      const values = rows.map(r => r[ci]).filter(v => v !== null && v !== undefined && v !== '');
      return values.length > 0 && values.every(v => typeof v === 'number');
    });

    for (const r of rows) {
      const values = columns.map((_, ci) => {
        const v = r[ci];
        if (v === undefined || v === null) return null;
        if (typeof v === 'number' || typeof v === 'boolean') return v;
        return String(v);
      });
      const excelRow = sheet.addRow(values);
      excelRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        const ci = colNumber - 1;
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        };
        if (isNumericColumn[ci] && typeof cell.value === 'number') {
          cell.numFmt = Number.isInteger(cell.value) ? '#,##0' : '#,##0.0#';
          cell.alignment = { horizontal: 'right' };
        }
      });
    }

    // 列幅の自動調整（全角は幅2として計算）
    columns.forEach((name, ci) => {
      const widthOf = (s: string) => Array.from(s).reduce((w, ch) => w + (ch.charCodeAt(0) > 255 ? 2 : 1), 0);
      let max = widthOf(name);
      for (const r of rows.slice(0, 200)) {
        const v = r[ci];
        const text = typeof v === 'number' ? v.toLocaleString('ja-JP') : String(v ?? '');
        max = Math.max(max, widthOf(text));
      }
      sheet.getColumn(ci + 1).width = Math.min(Math.max(max + 3, 10), 50);
    });

    // 見出し行を固定＋オートフィルタ
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: columns.length },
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
    console.error('Loss AI chat export error:', err);
    return NextResponse.json(
      { error: 'Excelの作成に失敗しました。', details: err?.message || String(err) },
      { status: 500 }
    );
  }
}

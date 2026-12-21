import * as XLSX from 'xlsx';
import type { MonthRange, Movie } from '../types/movie';
import type { MrPipelineMeta } from '../types/mr';
import type { TopBoardDimension, TopBoardItem } from './analytics';
import { formatBeijingFull } from './analytics';

type CellValue = string | number;

export interface ExportMovieWorkbookParams {
  topItems: TopBoardItem[];
  topDimension: TopBoardDimension;
  filteredMovies: Movie[];
  averageRating: number;
  monthRange: MonthRange;
  meta: MrPipelineMeta | null;
  exportedAt?: Date;
}

export interface ExportMovieWorkbookResult {
  filename: string;
  sheetNames: string[];
}

const SHEET_NAMES = ['评分平均分TOP10', '筛选影片明细', '计算摘要'] as const;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function resolveYear(movie: Movie): number {
  if (Number.isFinite(movie.releaseYear) && movie.releaseYear > 0) return Math.round(movie.releaseYear);
  const fromMonth = Number(String(movie.releaseMonth ?? '').slice(0, 4));
  return Number.isFinite(fromMonth) && fromMonth > 0 ? fromMonth : 0;
}

/** 计算单元格显示宽度（中文等全角字符按 2 个字符计）。 */
function displayWidth(value: CellValue): number {
  const text = String(value ?? '');
  let width = 0;
  for (const char of text) {
    width += /[\u1100-\uFFFF]/.test(char) ? 2 : 1;
  }
  return width;
}

function buildSheet(headers: string[], rows: CellValue[][], withFilter = true): XLSX.WorkSheet {
  const sheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  const widths = headers.map((header, colIndex) => {
    let maxWidth = displayWidth(header);
    for (const row of rows) {
      const value = row[colIndex];
      if (value !== undefined) maxWidth = Math.max(maxWidth, displayWidth(value));
    }
    return { wch: Math.min(46, Math.max(9, maxWidth + 3)) };
  });
  sheet['!cols'] = widths;
  if (withFilter && rows.length > 0) {
    sheet['!autofilter'] = {
      ref: XLSX.utils.encode_range({
        s: { r: 0, c: 0 },
        e: { r: rows.length, c: headers.length - 1 },
      }),
    };
  }
  return sheet;
}

/** 为指定列（0 起始）设置数值显示格式，单元格值仍保持纯数字类型。 */
function applyNumberFormats(sheet: XLSX.WorkSheet, columns: Record<number, string>, rowCount: number): void {
  for (const [colKey, format] of Object.entries(columns)) {
    const col = Number(colKey);
    for (let row = 1; row <= rowCount; row += 1) {
      const cell = sheet[XLSX.utils.encode_cell({ r: row, c: col })];
      if (cell && cell.t === 'n') cell.z = format;
    }
  }
}

function buildTop10Sheet(params: ExportMovieWorkbookParams): XLSX.WorkSheet {
  const { topItems, topDimension } = params;

  if (topDimension === 'movie') {
    const headers = [
      '排名',
      '电影名称',
      '导演',
      '上映年份',
      '电影类型',
      '制片地区',
      '平均评分',
      '评分人数',
      '片长(分钟)',
    ];
    const rows: CellValue[][] = topItems.map((item) => {
      const movie = item.representative;
      return [
        finiteNumber(item.rank),
        item.label || movie?.title || '',
        movie?.director ?? '',
        movie ? resolveYear(movie) : 0,
        movie?.category ?? '',
        movie?.country ?? '',
        round2(finiteNumber(item.avgRating)),
        Math.round(finiteNumber(item.ratingCount)),
        round2(finiteNumber(movie?.duration)),
      ];
    });
    const sheet = buildSheet(headers, rows);
    applyNumberFormats(sheet, { 6: '0.00', 7: '#,##0' }, rows.length);
    return sheet;
  }

  const headers = ['排名', '分组名称', '平均评分', '收录影片数', '总评分人数', '代表作'];
  const rows: CellValue[][] = topItems.map((item) => [
    finiteNumber(item.rank),
    item.label,
    round2(finiteNumber(item.avgRating)),
    Math.round(finiteNumber(item.movieCount)),
    Math.round(finiteNumber(item.ratingCount)),
    item.representative?.title ?? '',
  ]);
  const sheet = buildSheet(headers, rows);
  applyNumberFormats(sheet, { 2: '0.00', 3: '#,##0', 4: '#,##0' }, rows.length);
  return sheet;
}

function buildDetailSheet(movies: Movie[]): XLSX.WorkSheet {
  const headers = [
    '电影名称',
    '导演',
    '上映年份',
    '电影类型',
    '制片地区',
    '来源平台',
    '平均评分',
    '评分人数',
    '片长(分钟)',
  ];
  const rows: CellValue[][] = movies.map((movie) => [
    movie.title,
    movie.director,
    resolveYear(movie),
    movie.category,
    movie.country,
    movie.platform,
    round2(finiteNumber(movie.rating)),
    Math.round(finiteNumber(movie.reviewCount)),
    round2(finiteNumber(movie.duration)),
  ]);
  const sheet = buildSheet(headers, rows);
  applyNumberFormats(sheet, { 6: '0.00', 7: '#,##0', 8: '0.0' }, rows.length);
  return sheet;
}

function buildSummarySheet(params: ExportMovieWorkbookParams): XLSX.WorkSheet {
  const { meta, monthRange, filteredMovies, averageRating, exportedAt } = params;
  const now = exportedAt ?? new Date();
  const totalLogs = finiteNumber(meta?.totalLogs ?? meta?.realLogRows);
  const reducedMovies = finiteNumber(meta?.totalMovies ?? meta?.aggregatedMovies);
  const filteredUnder10 = finiteNumber(meta?.filteredMoviesUnder10);

  const headers = ['统计指标', '统计结果'];
  const rows: CellValue[][] = [
    ['导出时间（北京时间）', formatBeijingFull(now.toISOString())],
    ['时间范围', `${monthRange.from} 至 ${monthRange.to}`],
    ['命中影片数（部）', filteredMovies.length],
    ['当前平均评分', round2(finiteNumber(averageRating))],
    ['真实评分日志总量（行）', totalLogs],
    ['Reduce 聚合影片数（部）', reducedMovies],
    ['低样本过滤剔除数（部）', filteredUnder10],
  ];
  const sheet = buildSheet(headers, rows, false);
  const countFormat = '#,##0';
  for (let row = 1; row <= rows.length; row += 1) {
    const cell = sheet[XLSX.utils.encode_cell({ r: row, c: 1 })];
    if (!cell || cell.t !== 'n') continue;
    if (row === 4) cell.z = '0.00';
    if (row === 3 || row === 5 || row === 6 || row === 7) cell.z = countFormat;
  }
  return sheet;
}

/**
 * 导出当前 TOP 10、筛选明细与计算摘要为原生 .xlsx 工作簿。
 * 所有数值列均写入数字类型，可在 WPS / Excel 中直接排序、筛选与求和。
 */
export function exportMovieWorkbook(params: ExportMovieWorkbookParams): ExportMovieWorkbookResult {
  const now = params.exportedAt ?? new Date();
  const dateStamp = formatBeijingFull(now.toISOString()).slice(0, 10);
  const filename = `电影评分平均分TOP10_${dateStamp}.xlsx`;

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, buildTop10Sheet(params), SHEET_NAMES[0]);
  XLSX.utils.book_append_sheet(workbook, buildDetailSheet(params.filteredMovies), SHEET_NAMES[1]);
  XLSX.utils.book_append_sheet(workbook, buildSummarySheet({ ...params, exportedAt: now }), SHEET_NAMES[2]);

  XLSX.writeFile(workbook, filename, { compression: true });
  return { filename, sheetNames: [...SHEET_NAMES] };
}

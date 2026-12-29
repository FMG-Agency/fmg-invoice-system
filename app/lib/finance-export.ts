import type ExcelJS from "exceljs";

export type FinanceExportFormat = "pdf" | "xlsx";
export type FinanceValueType = "text" | "money" | "number" | "date";
type FinanceTable = {
  columns: Array<{ key: string; label: string; width?: number; type?: FinanceValueType }>;
  rows: Array<Record<string, string | number | null | undefined>>;
};
export type FinanceReportSection = FinanceTable & {
  title: string;
  subtitle?: string;
  totals?: Record<string, string | number | null | undefined>;
};
export type FinanceReport = FinanceTable & {
  title: string;
  subtitle?: string;
  filename: string;
  summary?: Array<{ label: string; value: string | number; type?: "text" | "money" | "number" }>;
  sections?: FinanceReportSection[];
  footer?: string;
  currency?: string;
  landscape?: boolean;
  direction?: "ltr" | "rtl";
  language?: "en" | "ar";
};
export type FinanceExportAssets = { logo: string; regularFont: string; boldFont: string };

const palette = { dark: "171916", yellow: "FFDF00", light: "F4F5F2", line: "DCE0D7", ink: "22261F", muted: "65705E" };
const moneyFormat = '#,##0.00;[Red](#,##0.00);0.00';
const numberFormat = '#,##0.##;[Red](#,##0.##);0';
const isArabic = (text: string) => /[\u0600-\u06ff]/.test(text);
const cleanText = (value: unknown) => value == null ? "" : String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");

function assertReport(report: FinanceReport) {
  for (const table of [report, ...report.sections || []]) {
    if (!table.columns.length) throw new Error("لا توجد أعمدة لتصديرها.");
    if (new Set(table.columns.map(column => column.key)).size !== table.columns.length) throw new Error("أعمدة التقرير غير صالحة.");
    if (table.columns.length > report.columns.length) throw new Error("أعمدة القسم أكثر من أعمدة التقرير.");
  }
}

function formatValue(value: unknown, type?: FinanceValueType) {
  if (value == null || value === "") return "—";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "—";
    return new Intl.NumberFormat("en-US", { minimumFractionDigits: type === "money" ? 2 : 0, maximumFractionDigits: type === "money" ? 2 : 2 }).format(value);
  }
  return cleanText(value);
}

function bytesBase64(bytes: Uint8Array) {
  let text = "";
  for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(text);
}

async function fetchAsset(path: string) {
  const response = await fetch(path);
  if (!response.ok) throw new Error("تعذر تحميل تصميم التصدير. أعد المحاولة.");
  return bytesBase64(new Uint8Array(await response.arrayBuffer()));
}

let cachedAssets: Promise<FinanceExportAssets> | undefined;
export function loadFinanceExportAssets() {
  cachedAssets ??= Promise.all([fetchAsset("/fmg-logo-pdf.png"), fetchAsset("/arial.ttf"), fetchAsset("/arial-bold.ttf")])
    .then(([logo, regularFont, boldFont]) => ({ logo: `data:image/png;base64,${logo}`, regularFont, boldFont }))
    .catch(error => { cachedAssets = undefined; throw error; });
  return cachedAssets;
}

function excelValue(value: unknown, type?: FinanceValueType): ExcelJS.CellValue {
  if (value == null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const text = cleanText(value);
  if (type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const date = new Date(`${text}T00:00:00Z`);
    if (!Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text) return date;
  }
  // Assign a literal string, never an ExcelJS formula object. A leading '=' stays text.
  return text;
}

/** Builds an Excel snapshot from exactly the rows supplied by the current view. */
export async function createFinanceWorkbook(report: FinanceReport, assets?: Pick<FinanceExportAssets, "logo">) {
  assertReport(report);
  const rtl = report.direction !== "ltr", english = report.language === "en";
  const dataAlignment = (value: unknown, type?: FinanceValueType): Partial<ExcelJS.Alignment> => ({
    horizontal: type === "date" ? "center" : rtl || typeof value === "number" || isArabic(cleanText(value)) ? "right" : "left",
    vertical: "middle", wrapText: true,
    readingOrder: typeof value === "number" || type === "date" ? "ltr" : rtl || isArabic(cleanText(value)) ? "rtl" : "ltr",
  });
  const excelModule = await import("exceljs");
  const library = excelModule.default ?? excelModule;
  const workbook = new library.Workbook();
  workbook.creator = "FMG Agency";
  workbook.subject = report.subtitle || report.title;
  workbook.title = report.title;
  workbook.company = "FMG Agency";
  const sheet = workbook.addWorksheet("FMG Finance", { properties: { defaultRowHeight: 23, tabColor: { argb: palette.yellow } } });
  const count = report.columns.length;
  const summary = report.summary || [];
  const headerRow = summary.length ? 8 + Math.max(0, Math.ceil(summary.length / count) - 1) * 3 : 6;
  sheet.columns = report.columns.map(column => ({ key: column.key, width: Math.max(14, Math.min(48, (column.width || (column.type === "text" || !column.type ? 1.5 : 1)) * 16)) }));
  sheet.views = [{ state: "frozen", ySplit: headerRow, xSplit: count > 6 ? 1 : 0, rightToLeft: rtl, showGridLines: false, zoomScale: count > 10 ? 85 : 100 }];
  sheet.pageSetup = { orientation: report.landscape || count > 6 ? "landscape" : "portrait", paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true, printTitlesRow: `${headerRow}:${headerRow}`, margins: { left: .25, right: .25, top: .4, bottom: .4, header: .15, footer: .15 } };
  sheet.headerFooter.oddFooter = '&LFMG Agency&C&P / &N&R' + (report.currency || "EGP");
  const fill = (argb: string): ExcelJS.Fill => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
  const englishHeadingHeight = (value: string, start: number, end: number, minimum: number) => {
    if (!english) return minimum;
    const capacity = Math.max(8, Math.floor(Array.from({ length: end - start + 1 }, (_, index) => Number(sheet.getColumn(start + index).width)).reduce((sum, width) => sum + width, 0) - 2));
    const lines = value.split(/\r?\n/).reduce((total, line) => {
      let count = 1, used = 0;
      for (const word of line.trim().split(/\s+/)) {
        if (used && used + 1 + word.length > capacity) { count += 1; used = 0; }
        if (word.length > capacity) { count += Math.ceil(word.length / capacity) - 1; used = word.length % capacity || capacity; }
        else used += (used ? 1 : 0) + word.length;
      }
      return total + count;
    }, 0);
    return Math.max(minimum, Math.min(409, lines * 15 + 9));
  };
  const mergeText = (row: number, start: number, end: number, value: string, size = 10, bold = false) => {
    if (end > start) sheet.mergeCells(row, start, row, end);
    const cell = sheet.getCell(row, start); cell.value = value;
    cell.font = { name: "Arial", size, bold, color: { argb: palette.ink } };
    cell.alignment = { horizontal: rtl ? "right" : "left", vertical: "middle", wrapText: true, readingOrder: rtl ? "rtl" : "ltr" };
    return cell;
  };
  const titleEnd = assets?.logo && count >= 5 ? count - 3 : count;
  mergeText(1, 1, titleEnd, report.title, 18, true); sheet.getRow(1).height = 32;
  mergeText(2, 1, titleEnd, report.subtitle || "", 10); sheet.getRow(2).height = 29;
  mergeText(3, 1, count, `FMG FINANCE  |  ${report.currency || "EGP"}  |  ${report.rows.length} ${english ? "records" : "سجل"}`, 9).font = { name: "Arial", size: 9, color: { argb: palette.muted } };
  sheet.getRow(3).height = 20;
  for (let col = 1; col <= count; col++) sheet.getCell(3, col).border = { bottom: { style: "medium", color: { argb: palette.yellow } } };
  if (assets?.logo && count >= 5) {
    const logo = workbook.addImage({ base64: assets.logo, extension: "png" });
    sheet.addImage(logo, { tl: { col: count - 2, row: .15 }, ext: { width: 106, height: 42 }, editAs: "absolute" });
  }
  summary.forEach((metric, index) => {
    const group = Math.floor(index / count), inGroup = index % count;
    const groupCount = Math.min(count, summary.length - group * count);
    const start = 1 + Math.floor(inGroup * count / groupCount), end = Math.floor((inGroup + 1) * count / groupCount);
    const labelRow = 5 + group * 3;
    const label = mergeText(labelRow, start, end, metric.label, 10, true); label.fill = fill(palette.light);
    const value = mergeText(labelRow + 1, start, end, "", 12, true);
    value.value = excelValue(metric.value, metric.type); value.numFmt = metric.type === "money" ? moneyFormat : numberFormat;
    value.fill = fill("FFF9CE"); value.alignment = dataAlignment(metric.value, metric.type);
    sheet.getRow(labelRow).height = Math.max(sheet.getRow(labelRow).height || 0, englishHeadingHeight(metric.label, start, end, 30)); sheet.getRow(labelRow + 1).height = 29;
  });
  report.columns.forEach((column, index) => {
    const cell = sheet.getCell(headerRow, index + 1); cell.value = column.label;
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FFFFFF" } };
    cell.fill = fill(palette.dark); cell.alignment = { horizontal: rtl ? "center" : "left", vertical: "middle", wrapText: true, readingOrder: rtl ? "rtl" : "ltr" };
    cell.border = { bottom: { style: "medium", color: { argb: palette.yellow } } };
  });
  sheet.getRow(headerRow).height = Math.max(34, ...report.columns.map((column, index) => englishHeadingHeight(column.label, index + 1, index + 1, 34)));
  report.rows.forEach((record, index) => {
    const row = sheet.getRow(headerRow + 1 + index); let maxLines = 1;
    report.columns.forEach((column, col) => {
      const cell = row.getCell(col + 1); const value = record[column.key]; cell.value = excelValue(value, column.type);
      cell.font = { name: "Arial", size: 10, color: { argb: palette.ink } };
      cell.fill = fill(index % 2 === 0 ? "FFFFFF" : palette.light);
      cell.alignment = dataAlignment(value, column.type);
      cell.border = { bottom: { style: "hair", color: { argb: palette.line } } };
      cell.numFmt = column.type === "money" ? moneyFormat : column.type === "number" ? numberFormat : column.type === "date" ? "yyyy-mm-dd" : "@";
      const capacity = Math.max(8, Number(sheet.getColumn(col + 1).width) - 2);
      const cellLines = formatValue(value, column.type).split(/\r?\n/).reduce((total, line) => total + Math.max(1, Math.ceil(line.length / capacity)), 0);
      maxLines = Math.max(maxLines, cellLines);
    });
    row.height = Math.max(24, Math.min(409, maxLines * 15 + 9));
  });
  const lastRow = headerRow + report.rows.length;
  sheet.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: Math.max(headerRow, lastRow), column: count } };
  if (!report.rows.length) { mergeText(headerRow + 1, 1, count, english ? "No transactions in this view" : "لا توجد حركات في هذا العرض", 10); sheet.getRow(headerRow + 1).height = 32; }
  let finalRow = Math.max(headerRow + 1, lastRow);
  for (const section of report.sections || []) {
    let rowIndex = finalRow + 3;
    const title = mergeText(rowIndex, 1, count, section.title, 12, true);
    title.fill = fill("FFF9CE"); sheet.getRow(rowIndex).height = 30;
    if (section.subtitle) {
      const subtitle = mergeText(++rowIndex, 1, count, section.subtitle, 10);
      subtitle.font = { name: "Arial", size: 10, color: { argb: palette.muted } };
      sheet.getRow(rowIndex).height = 30;
    }
    const spans = section.columns.map((_, index) => ({
      start: 1 + Math.floor(index * count / section.columns.length),
      end: Math.floor((index + 1) * count / section.columns.length),
    }));
    rowIndex += 1;
    section.columns.forEach((column, index) => {
      const { start, end } = spans[index];
      const cell = mergeText(rowIndex, start, end, column.label, 10, true);
      cell.fill = fill(palette.dark); cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FFFFFF" } };
      cell.border = { bottom: { style: "medium", color: { argb: palette.yellow } } };
    });
    sheet.getRow(rowIndex).height = Math.max(30, ...section.columns.map((column, index) => englishHeadingHeight(column.label, spans[index].start, spans[index].end, 30)));
    const records = section.totals ? [...section.rows, section.totals] : section.rows;
    records.forEach((record, index) => {
      rowIndex += 1; let maxLines = 1;
      const total = Boolean(section.totals && index === section.rows.length);
      section.columns.forEach((column, col) => {
        const { start, end } = spans[col], value = record[column.key];
        const cell = mergeText(rowIndex, start, end, "", 10, total);
        cell.value = excelValue(value, column.type);
        cell.fill = fill(total ? "FFF9CE" : index % 2 === 0 ? "FFFFFF" : palette.light);
        cell.alignment = { ...dataAlignment(value, column.type), ...(rtl ? { horizontal: "right" as const } : {}) };
        cell.border = { bottom: { style: total ? "thin" : "hair", color: { argb: palette.line } } };
        cell.numFmt = column.type === "money" ? moneyFormat : column.type === "number" ? numberFormat : column.type === "date" ? "yyyy-mm-dd" : "@";
        const capacity = Array.from({ length: end - start + 1 }, (_, offset) => Number(sheet.getColumn(start + offset).width)).reduce((sum, width) => sum + width, 0) - 2;
        const cellLines = formatValue(value, column.type).split(/\r?\n/).reduce((total, line) => total + Math.max(1, Math.ceil(line.length / Math.max(8, capacity))), 0);
        maxLines = Math.max(maxLines, cellLines);
      });
      sheet.getRow(rowIndex).height = Math.max(27, Math.min(409, maxLines * 15 + 9));
    });
    if (!records.length) { mergeText(++rowIndex, 1, count, english ? "No data in this section" : "لا توجد بيانات لهذا القسم", 10); sheet.getRow(rowIndex).height = 30; }
    finalRow = rowIndex;
  }
  if (report.footer) {
    const footerRow = finalRow + 2;
    const footer = mergeText(footerRow, 1, count, report.footer, 10);
    footer.font = { name: "Arial", size: 10, color: { argb: palette.muted } };
    sheet.getRow(footerRow).height = 36;
  }
  sheet.pageSetup.printArea = `A1:${sheet.getColumn(count).letter}${sheet.rowCount}`;
  return workbook;
}

/** Creates a paginated PDF in the report direction, preserving each cell's content. */
export async function createFinancePdf(report: FinanceReport, suppliedAssets?: FinanceExportAssets) {
  assertReport(report);
  const rtl = report.direction !== "ltr", english = report.language === "en";
  const headingAlign = rtl ? "right" : "left";
  const [pdfModule, assets] = await Promise.all([import("jspdf"), suppliedAssets ? Promise.resolve(suppliedAssets) : loadFinanceExportAssets()]);
  const wide = report.landscape || report.columns.length > 6;
  const doc = new pdfModule.jsPDF({ unit: "mm", format: report.columns.length > 10 ? "a3" : "a4", orientation: wide ? "landscape" : "portrait", compress: true });
  doc.addFileToVFS("FMG-Regular.ttf", assets.regularFont); doc.addFont("FMG-Regular.ttf", "FMGArial", "normal");
  doc.addFileToVFS("FMG-Bold.ttf", assets.boldFont); doc.addFont("FMG-Bold.ttf", "FMGArial", "bold");
  doc.setProperties({ title: report.title, subject: report.subtitle || report.title, author: "FMG Agency", creator: "FMG Finance" });
  const pageWidth = doc.internal.pageSize.getWidth(), pageHeight = doc.internal.pageSize.getHeight();
  const margin = 12, contentWidth = pageWidth - margin * 2, bottom = pageHeight - 19;
  const fontSize = 8.5, lineHeight = fontSize * .352778 * 1.35, padding = 2.1;
  let currentTable: FinanceTable = report, currentSection: FinanceReportSection | undefined;
  let widths: number[] = [], rightEdges: number[] = [];
  function setTable(table: FinanceTable, section?: FinanceReportSection) {
    currentTable = table; currentSection = section;
    const weights = table.columns.map(column => Math.max(.6, column.width || (column.type === "text" || !column.type ? 1.7 : column.type === "date" ? 1.2 : 1.1)));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    widths = weights.map(weight => contentWidth * weight / totalWeight);
    rightEdges = widths.map((width, index) => {
      const before = widths.slice(0, index).reduce((sum, value) => sum + value, 0);
      return rtl ? pageWidth - margin - before : margin + before + width;
    });
  }
  setTable(report);
  let y = 0;
  function text(value: string, x: number, baseline: number, size = fontSize, bold = false, color = palette.ink, align: "left" | "right" | "center" = "right") {
    doc.setFont("FMGArial", bold ? "bold" : "normal"); doc.setFontSize(size); doc.setTextColor(`#${color}`);
    doc.setR2L(false); doc.text(isArabic(value) ? doc.processArabic(value) : value, x, baseline, { align });
  }
  function wrap(value: string, width: number, size = fontSize, bold = false) {
    doc.setFont("FMGArial", bold ? "bold" : "normal"); doc.setFontSize(size);
    return doc.splitTextToSize(value, Math.max(3, width)) as string[];
  }
  function pageHeader(continuation = false) {
    doc.setFillColor(`#${palette.yellow}`); doc.rect(0, 0, pageWidth, 2.5, "F");
    doc.addImage(assets.logo, "PNG", rtl ? margin : pageWidth - margin - 36, 8, 36, 14.4);
    const headingX = rtl ? pageWidth - margin : margin;
    text("FMG FINANCE", headingX, 12, 8, true, palette.muted, headingAlign);
    const titleLines = wrap(report.title, contentWidth - 46, 15, true);
    titleLines.forEach((line, index) => text(line, headingX, 20 + index * 6, 15, true, palette.ink, headingAlign));
    const subtitle = [report.subtitle, report.currency || "EGP", `${report.rows.length} ${english ? "records" : "سجل"}`, continuation ? (english ? "Continued" : "تابع") : ""].filter(Boolean).join("  |  ");
    const subtitleLines = wrap(subtitle, contentWidth - 46, 8);
    const subtitleY = 26 + (titleLines.length - 1) * 6;
    subtitleLines.forEach((line, index) => text(line, headingX, subtitleY + index * 4, 8, false, palette.muted, headingAlign));
    y = Math.max(34, subtitleY + subtitleLines.length * 4 + 3);
  }
  function tableHeader() {
    if (currentSection) {
      for (const line of wrap(currentSection.title, contentWidth, 11, true)) { text(line, rtl ? pageWidth - margin : margin, y + 4, 11, true, palette.ink, headingAlign); y += 5; }
      if (currentSection.subtitle) {
        for (const line of wrap(currentSection.subtitle, contentWidth, 8)) { text(line, rtl ? pageWidth - margin : margin, y + 3, 8, false, palette.muted, headingAlign); y += 4; }
      }
      y += 3;
    }
    const lines = currentTable.columns.map((column, index) => wrap(column.label, widths[index] - padding * 2, fontSize, true));
    const height = Math.max(10, Math.max(...lines.map(value => value.length)) * lineHeight + padding * 2);
    doc.setFillColor(`#${palette.dark}`); doc.rect(margin, y, contentWidth, height, "F");
    lines.forEach((cell, index) => cell.forEach((line, number) => text(line, rtl ? rightEdges[index] - widths[index] / 2 : rightEdges[index] - widths[index] + padding, y + padding + fontSize * .352778 + number * lineHeight, fontSize, true, "FFFFFF", rtl ? "center" : "left")));
    doc.setDrawColor(`#${palette.yellow}`); doc.setLineWidth(.65); doc.line(margin, y + height, pageWidth - margin, y + height); y += height;
  }
  function nextPage(withTable = true) { doc.addPage(); pageHeader(true); if (withTable) tableHeader(); }
  function rowCells(record: FinanceTable["rows"][number], bold = false) {
    return currentTable.columns.map((column, col) => wrap(formatValue(record[column.key], column.type), widths[col] - padding * 2, fontSize, bold));
  }
  function renderRows(rows: FinanceTable["rows"], totals?: FinanceReportSection["totals"]) {
    const records = totals ? [...rows, totals] : rows;
    for (const [index, record] of records.entries()) {
      const isTotal = Boolean(totals && index === rows.length);
      const cells = rowCells(record, isTotal);
      const totalLines = Math.max(1, ...cells.map(lines => lines.length));
      const fullHeight = Math.max(9, totalLines * lineHeight + padding * 2);
      if (y + fullHeight > bottom && fullHeight <= bottom - 70) nextPage();
      let offset = 0;
      while (offset < totalLines) {
        const capacity = Math.floor((bottom - y - padding * 2) / lineHeight);
        if (capacity < 1 || bottom - y < 9) { nextPage(); continue; }
        const segment = Math.min(totalLines - offset, capacity), height = Math.max(9, segment * lineHeight + padding * 2);
        doc.setFillColor(isTotal ? "#FFF9CE" : index % 2 === 0 ? "#FFFFFF" : `#${palette.light}`); doc.rect(margin, y, contentWidth, height, "F");
        doc.setDrawColor(`#${palette.line}`); doc.setLineWidth(.15);
        cells.forEach((cell, col) => {
          const right = rightEdges[col], column = currentTable.columns[col];
          doc.line(right, y, right, y + height);
          cell.slice(offset, offset + segment).forEach((line, number) => {
            const centered = column.type === "date";
            const rightAligned = rtl || typeof record[column.key] === "number" || isArabic(line);
            text(line, centered ? right - widths[col] / 2 : rightAligned ? right - padding : right - widths[col] + padding, y + padding + fontSize * .352778 + number * lineHeight, fontSize, isTotal, palette.ink, centered ? "center" : rightAligned ? "right" : "left");
          });
        });
        doc.line(margin, y, margin, y + height); doc.line(margin, y + height, pageWidth - margin, y + height);
        y += height; offset += segment;
        if (offset < totalLines) nextPage();
      }
    }
    if (!records.length) { text(english ? (currentSection ? "No data in this section" : "No transactions in this view") : "لا توجد حركات في هذا العرض", pageWidth / 2, y + 12, 10, false, palette.muted, "center"); y += 20; }
  }
  pageHeader();
  if (report.summary?.length) {
    const perLine = Math.min(report.summary.length, wide ? 6 : 3), gap = 3, cardWidth = (contentWidth - gap * (perLine - 1)) / perLine;
    for (let start = 0; start < report.summary.length; start += perLine) {
      const metrics = report.summary.slice(start, start + perLine);
      const labels = metrics.map(metric => wrap(metric.label, cardWidth - 6, 8, true));
      const values = metrics.map(metric => wrap(formatValue(metric.value, metric.type), cardWidth - 6, 11, true));
      const height = Math.max(...labels.map((label, index) => 10 + label.length * 3.8 + values[index].length * 4.8));
      if (y + height > bottom) nextPage(false);
      metrics.forEach((_, index) => {
        const right = rtl ? pageWidth - margin - index * (cardWidth + gap) : margin + cardWidth + index * (cardWidth + gap);
        doc.setFillColor(`#${palette.light}`); doc.roundedRect(right - cardWidth, y, cardWidth, height, 1.5, 1.5, "F");
        doc.setFillColor(`#${palette.yellow}`); doc.rect(right - cardWidth, y, cardWidth, 1, "F");
        labels[index].forEach((line, number) => text(line, rtl ? right - 3 : right - cardWidth + 3, y + 6 + number * 3.8, 8, true, palette.muted, headingAlign));
        values[index].forEach((line, number) => {
          const align = rtl || typeof metrics[index].value === "number" || isArabic(line) ? "right" : "left";
          text(line, align === "right" ? right - 3 : right - cardWidth + 3, y + 9 + labels[index].length * 3.8 + number * 4.8, 11, true, palette.ink, align);
        });
      });
      y += height + 4;
    }
    y += 2;
  }
  if (y + 20 > bottom) nextPage(false);
  tableHeader();
  renderRows(report.rows);
  for (const section of report.sections || []) {
    setTable(section, section);
    y += 8;
    const records = section.totals ? [...section.rows, section.totals] : section.rows;
    const rowsHeight = records.reduce((height, record) => height + Math.max(9, Math.max(...rowCells(record).map(cell => cell.length)) * lineHeight + padding * 2), 0);
    const titleHeight = wrap(section.title, contentWidth, 11, true).length * 5 + (section.subtitle ? wrap(section.subtitle, contentWidth, 8).length * 4 : 0) + 3;
    const headerHeight = Math.max(10, Math.max(...section.columns.map((column, index) => wrap(column.label, widths[index] - padding * 2, fontSize, true).length)) * lineHeight + padding * 2);
    const sectionHeight = titleHeight + headerHeight + (rowsHeight || 20);
    // Keep a small balance table together; long sections retain their headings on every page.
    if (y + Math.min(sectionHeight, titleHeight + headerHeight + 9) > bottom || (sectionHeight <= bottom - 40 && y + sectionHeight > bottom)) nextPage(false);
    tableHeader(); renderRows(section.rows, section.totals);
  }
  if (report.footer) {
    const lines = wrap(report.footer, contentWidth, 8);
    y += 4;
    // y is already the text baseline; do not reserve another line below it.
    for (const line of lines) { if (y > bottom) { nextPage(false); } text(line, rtl ? pageWidth - margin : margin, y, 8, false, palette.muted, headingAlign); y += 4; }
  }
  for (let page = 1; page <= doc.getNumberOfPages(); page++) {
    doc.setPage(page); doc.setDrawColor(`#${palette.line}`); doc.setLineWidth(.25); doc.line(margin, pageHeight - 13, pageWidth - margin, pageHeight - 13);
    text("FMG AGENCY  |  SUPERHEROES WHO CREATE", margin, pageHeight - 8, 6.5, true, palette.muted, "left");
    text(`${page} / ${doc.getNumberOfPages()}`, pageWidth - margin, pageHeight - 8, 8, false, palette.muted);
  }
  return doc;
}

function download(bytes: Uint8Array, filename: string, type: string) {
  const copy = new Uint8Array(bytes.length); copy.set(bytes);
  const url = URL.createObjectURL(new Blob([copy.buffer], { type }));
  const anchor = document.createElement("a"); anchor.href = url; anchor.download = filename;
  document.body.appendChild(anchor); anchor.click(); anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export async function exportFinanceReport(report: FinanceReport, format: FinanceExportFormat) {
  const filename = (report.filename || "FMG-Finance").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/\.(pdf|xlsx|csv)$/i, "");
  const assets = await loadFinanceExportAssets();
  if (format === "pdf") {
    const doc = await createFinancePdf(report, assets);
    download(new Uint8Array(doc.output("arraybuffer")), `${filename}.pdf`, "application/pdf");
  } else {
    const workbook = await createFinanceWorkbook(report, assets);
    const bytes = await workbook.xlsx.writeBuffer();
    download(new Uint8Array(bytes), `${filename}.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  }
}

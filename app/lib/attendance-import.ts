import { adjacentDate, normalizeBiometricDay, type BiometricDay } from "./biometric-days";
import type ExcelJS from "exceljs";

type ParsedEmployee = {
  biometricCode: string;
  name: string;
  department: string;
  days: BiometricDay[];
};

function cellText(row: ExcelJS.Row, column: number) {
  try {
    return row.getCell(column).text.trim();
  } catch {
    return "";
  }
}

function timeMinutes(value: string) {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

function parsePunches(value: string) {
  return (value.match(/(?:[01]\d|2[0-3]):[0-5]\d/g) ?? []).sort((left, right) => timeMinutes(left) - timeMinutes(right));
}

function isoDate(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return "";
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function parseWorksheet(worksheet: ExcelJS.Worksheet) {
  let periodStart = "";
  let periodEnd = "";
  let dayRowNumber = 0;
  const dayColumns = new Map<number, number>();

  for (let rowNumber = 1; rowNumber <= worksheet.rowCount; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    const rowText = Array.from({ length: Math.max(worksheet.columnCount, row.cellCount) }, (_, index) => cellText(row, index + 1)).join(" ");
    const period = /(20\d{2}-\d{2}-\d{2})\s*[~–-]\s*(20\d{2}-\d{2}-\d{2})/.exec(rowText);
    if (period) [periodStart, periodEnd] = [period[1], period[2]];

    const firstTen = Array.from({ length: 10 }, (_, index) => Number(cellText(row, index + 1)));
    if (!dayRowNumber && firstTen.every((value, index) => value === index + 1)) {
      dayRowNumber = rowNumber;
      for (let column = 1; column <= worksheet.columnCount; column += 1) {
        const day = Number(cellText(row, column));
        if (Number.isInteger(day) && day >= 1 && day <= 31) dayColumns.set(column, day);
      }
    }
  }

  if (!periodStart || !periodEnd || !dayRowNumber || !dayColumns.size) {
    throw new Error("The workbook does not match the FMG biometric Attendance Record Report format.");
  }

  const year = Number(periodStart.slice(0, 4));
  const month = Number(periodStart.slice(5, 7));
  const employees: ParsedEmployee[] = [];

  for (let rowNumber = dayRowNumber + 1; rowNumber <= worksheet.rowCount; rowNumber += 1) {
    const header = worksheet.getRow(rowNumber);
    if (!/^ID\s*:?$/i.test(cellText(header, 1))) continue;

    let biometricCode = "";
    for (let column = 2; column <= Math.min(8, worksheet.columnCount); column += 1) {
      const value = cellText(header, column);
      if (value) { biometricCode = value; break; }
    }

    let name = "";
    let department = "";
    for (let column = 1; column <= worksheet.columnCount; column += 1) {
      if (/^Name\s*:?$/i.test(cellText(header, column))) {
        for (let valueColumn = column + 1; valueColumn <= worksheet.columnCount; valueColumn += 1) {
          const value = cellText(header, valueColumn);
          if (value) { name = value; break; }
        }
      }
      if (/^Dept\.?\s*:?$/i.test(cellText(header, column))) {
        for (let valueColumn = column + 1; valueColumn <= worksheet.columnCount; valueColumn += 1) {
          const value = cellText(header, valueColumn);
          if (value) { department = value; break; }
        }
      }
    }
    if (!name) continue;

    const dataRows: ExcelJS.Row[] = [];
    for (let nextRow = rowNumber + 1; nextRow <= worksheet.rowCount; nextRow += 1) {
      const candidate = worksheet.getRow(nextRow);
      if (/^ID\s*:?$/i.test(cellText(candidate, 1))) break;
      dataRows.push(candidate);
    }

    const days = Array.from(dayColumns.entries()).map(([column, day]) => {
      const date = isoDate(year, month, day);
      if (!date || date < periodStart || date > periodEnd) return null;
      const punches = dataRows.flatMap((row) => parsePunches(cellText(row, column))).sort((left, right) => timeMinutes(left) - timeMinutes(right));
      return {date,punches};
    }).filter((day): day is {date:string;punches:string[]} => Boolean(day));
    const raw = new Map(days.map(day=>[day.date,day.punches]));
    const normalized = days.map(day=>normalizeBiometricDay(day.date,day.punches,raw.get(adjacentDate(day.date,1)) || []));

    employees.push({ biometricCode, name, department, days:normalized });
  }

  if (!employees.length) throw new Error("No employee attendance rows were found in this workbook.");
  return { periodStart, periodEnd, employees };
}


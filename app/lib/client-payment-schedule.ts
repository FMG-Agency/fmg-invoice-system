/** Read only an explicit monthly payment day; dates, ranges and free-form notes are not guessed. */
export function parseClientPaymentDay(schedule: string): number | null {
  const normalized = schedule
    .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[\u064b-\u065f\u0670\u0640]/g, "")
    .trim().toLowerCase().replace(/\s+/g, " ");
  const english = normalized.match(/^(?:(?:due|payment|payable)\s+(?:on\s+)?(?:the\s+)?)?(?:day\s+)?(\d{1,2})(?:st|nd|rd|th)?(?:\s+(?:of\s+)?(?:every|each)\s+month|\s+monthly)?$/);
  const arabic = normalized.match(/^(?:(?:موعد\s+)?(?:السداد|الدفع|التحصيل)\s*)?(?:يوم\s*)?(\d{1,2})(?:\s*(?:من\s*)?كل\s*شهر|\s*شهريا?|\s*من\s*الشهر)?$/);
  const day = Number(english?.[1] ?? arabic?.[1]);
  return Number.isInteger(day) && day >= 1 && day <= 31 ? day : null;
}

/** Day 25 pays the upcoming month in advance, then the current month's other days follow. */
export function paymentDaySortKey(day: number | null): number {
  return day === 25 ? 0 : day ?? 99;
}

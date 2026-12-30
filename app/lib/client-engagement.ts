export type ClientType = "retainer" | "project";
export type ClientTrialTerms = {
  clientType?: ClientType;
  startDate: string;
  monthlyFee: number;
  postTrialMonthlyFee?: number | null;
  trialEnabled?: boolean;
};

export function inferClientType(type: unknown, monthlyFee: number): ClientType {
  return type === "retainer" || type === "project" ? type : monthlyFee > 0 ? "retainer" : "project";
}

/** Three calendar months, clamping month-end starts to the destination month's last day. */
export function clientTrialDates(startDate: string): { trialEndDate: string; feeEffectiveDate: string } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return null;
  const parsed = new Date(`${startDate}T12:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== startDate) return null;
  const [year, month, day] = startDate.split("-").map(Number);
  if (year < 2000 || year > 2100) return null;
  const endMonth = new Date(Date.UTC(year, month + 2, 1));
  const lastDay = new Date(Date.UTC(endMonth.getUTCFullYear(), endMonth.getUTCMonth() + 1, 0)).getUTCDate();
  const trialEndDate = new Date(Date.UTC(endMonth.getUTCFullYear(), endMonth.getUTCMonth(), Math.min(day, lastDay))).toISOString().slice(0, 10);
  const feeEffectiveDate = new Date(Date.UTC(endMonth.getUTCFullYear(), endMonth.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
  return { trialEndDate, feeEffectiveDate };
}

/** Price belongs to the service month, including day-25 invoices paid in advance. */
export function retainerFeeForMonth(terms: ClientTrialTerms, serviceMonth: string): number {
  const dates = clientTrialDates(terms.startDate);
  if (inferClientType(terms.clientType, terms.monthlyFee) === "retainer" && terms.trialEnabled && dates
    && typeof terms.postTrialMonthlyFee === "number" && Number.isFinite(terms.postTrialMonthlyFee) && terms.postTrialMonthlyFee >= 0
    && /^\d{4}-(0[1-9]|1[0-2])$/.test(serviceMonth) && serviceMonth >= dates.feeEffectiveDate.slice(0, 7)) return terms.postTrialMonthlyFee;
  return terms.monthlyFee;
}

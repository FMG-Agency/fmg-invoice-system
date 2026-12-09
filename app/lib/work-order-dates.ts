export const WORK_ORDER_DATE_ERROR = "Only an administrator can set a past production date. Choose today or a future date.";

export function cairoToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const value = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${value("year")}-${value("month")}-${value("day")}`;
}

export function canSetWorkOrderDate(workDate: string, isAdmin: boolean, previousWorkDate?: string, now = new Date()) {
  // Existing orders remain editable after their production date has passed.
  return isAdmin || workDate === previousWorkDate || workDate >= cairoToday(now);
}

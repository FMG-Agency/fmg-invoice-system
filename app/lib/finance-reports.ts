import type { FinanceReport, FinanceReportSection } from "./finance-export";
import type { ClientLedgerAccount, ClientLedgerEntry, ClientLedgerInvoice, ClientLedgerPlan, LedgerClientStatus } from "./client-ledger-types";
import type { TreasuryEntry, TreasuryState, TreasuryTransfer } from "./treasury";
import { summarizeStatementEntries, summarizeTreasuryEntries } from "./finance-totals";

const statusLabels: Record<LedgerClientStatus, string> = { active: "نشط", inactive: "غير نشط", hold: "موقوف مؤقتًا", prospect: "عميل محتمل", shoot: "تصوير" };
const agencyName = (key: string) => key === "digital_empire" ? "The Digital Empire" : key === "fmg" ? "FMG Agency" : key || "—";
const sum = <T,>(rows: T[], value: (row: T) => number) => rows.reduce((total, row) => total + value(row), 0) / 100;
const yearEnd = (month: string) => { const [year, number] = month.split("-").map(Number); return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10); };
type LedgerReportInput = { year: number; periodLabel: string; currency: string; filterLabel?: string };

export function clientAccountsReport(accounts: ClientLedgerAccount[], input: LedgerReportInput): FinanceReport {
  return {
    title: "Client Accounts", subtitle: [input.periodLabel, input.currency, `${accounts.length} accounts shown`, input.filterLabel].filter(Boolean).join(" · "),
    filename: `FMG-Client-Accounts-${input.year}-${input.currency}`, currency: input.currency, landscape: true, language: "en", direction: "ltr",
    columns: [
      { key: "name", label: "Client", width: 1.6 }, { key: "status", label: "Status", width: .8 },
      { key: "agency", label: "Company / Activity", width: 1.5 }, { key: "fee", label: "Monthly Fee · EGP", type: "money", width: 1 },
      { key: "schedule", label: "Payment Date", width: 1.3 }, { key: "opening", label: "Opening Balance", type: "money" },
      { key: "debit", label: "Debit", type: "money" }, { key: "credit", label: "Credit", type: "money" }, { key: "balance", label: "Balance", type: "money" },
    ],
    rows: accounts.map(account => ({ name: account.name, status: statusLabels[account.status], agency: [agencyName(account.agencyKey), account.activity].filter(Boolean).join(" / "), fee: account.monthlyFeeCents / 100, schedule: account.paymentSchedule || "—", opening: account.openingCents / 100, debit: account.debitCents / 100, credit: account.creditCents / 100, balance: account.balanceCents / 100 })),
    summary: [
      { label: "Opening Balance (Shown Accounts)", value: sum(accounts, account => account.openingCents), type: "money" },
      { label: "Debit (Shown Accounts)", value: sum(accounts, account => account.debitCents), type: "money" },
      { label: "Credit (Shown Accounts)", value: sum(accounts, account => account.creditCents), type: "money" },
      { label: "Balance (Shown Accounts)", value: sum(accounts, account => account.balanceCents), type: "money" },
    ],
    footer: `This report includes visible accounts in the same order as the screen. Balances are in ${input.currency}; monthly fees are in EGP.`,
  };
}

export function clientStatementReport(account: ClientLedgerAccount, entries: ClientLedgerEntry[], input: LedgerReportInput): FinanceReport {
  const visibleTotals = summarizeStatementEntries(entries);
  return {
    title: `Account Statement · ${account.name}`, subtitle: [input.periodLabel, input.currency, `${entries.length} transactions shown`, input.filterLabel].filter(Boolean).join(" · "),
    filename: `FMG-Client-${account.clientId}-${input.year}-${input.currency}`, currency: input.currency, landscape: true, language: "en", direction: "ltr",
    columns: [
      { key: "date", label: "Date", width: .9, type: "date" }, { key: "category", label: "Category / Source", width: 1.3 },
      { key: "description", label: "Description", width: 2.3 }, { key: "reference", label: "Reference / Payment Method", width: 1.4 },
      { key: "debit", label: "Debit", type: "money" }, { key: "credit", label: "Credit", type: "money" }, { key: "balance", label: "Running Balance", type: "money" },
    ],
    rows: entries.map(entry => ({ date: entry.date || "غير مسجل", category: `${entry.isOpening ? "رصيد افتتاحي" : entry.category || "—"}\n${entry.sourceLabel}`, description: entry.description || "—", reference: [entry.reference, entry.paymentMethod].filter(Boolean).join(" / ") || "—", debit: entry.isOpening ? null : entry.debitCents / 100, credit: entry.isOpening ? null : entry.creditCents / 100, balance: entry.balanceCents / 100 })),
    summary: [
      { label: "Opening Balance (Full Period)", value: account.openingCents / 100, type: "money" },
      { label: "Debit (Shown Transactions)", value: visibleTotals.debitCents / 100, type: "money" },
      { label: "Credit (Shown Transactions)", value: visibleTotals.creditCents / 100, type: "money" },
      { label: "Net (Shown Transactions)", value: visibleTotals.netCents / 100, type: "money" },
      { label: "Closing Balance (Full Period)", value: account.balanceCents / 100, type: "money" },
    ],
    footer: "Running and closing balances include all transactions, even when filtered. Debit and credit totals cover shown transactions only and exclude the opening balance row.",
  };
}

export function clientPlansReport(accounts: ClientLedgerAccount[], plans: ClientLedgerPlan[], year: number, months: string[]): FinanceReport {
  return {
    title: accounts.length === 1 ? `الخطة الشهرية · ${accounts[0].name}` : "الخطة الشهرية للعملاء", subtitle: `${year} · EGP · ${accounts.length} حساب ظاهر`,
    filename: `FMG-Monthly-Plans-${year}${accounts.length === 1 ? `-${accounts[0].clientId}` : ""}`, currency: "EGP", landscape: true,
    columns: [{ key: "client", label: "العميل", width: 2 }, ...months.map((label, index) => ({ key: `month${index + 1}`, label, type: "money" as const, width: 1 })), { key: "annual", label: "إجمالي السنة", type: "money", width: 1.2 }],
    rows: accounts.map(account => {
      const values: Record<string, string | number | null> = { client: account.name, annual: account.annualPlanCents / 100 };
      for (let month = 1; month <= 12; month += 1) {
        const plan = plans.find(item => item.clientId === account.clientId && item.year === year && item.month === month);
        values[`month${month}`] = !plan ? null : plan.status === "paused" ? `${(plan.amountCents / 100).toFixed(2)} (متوقف)` : plan.amountCents / 100;
      }
      return values;
    }),
    summary: [{ label: "إجمالي السنة للحسابات الظاهرة · EGP", value: sum(accounts, account => account.annualPlanCents), type: "money" }],
    footer: "الخطة للمتابعة فقط ولا تضيف مديونية. القيم المعلّمة «متوقف» تظهر للتوثيق ولا تدخل إجمالي السنة. الخانات الفارغة ليس لها خطة مسجلة.",
  };
}

export function clientInvoicesReport(account: ClientLedgerAccount, invoices: ClientLedgerInvoice[]): FinanceReport {
  const currencies = [...new Set(invoices.map(invoice => invoice.currency))];
  return {
    title: `فواتير · ${account.name}`, subtitle: `كل التواريخ · ${invoices.length} فاتورة ظاهرة`, filename: `FMG-Client-${account.clientId}-Invoices`, currency: currencies.length === 1 ? currencies[0] : currencies.length > 1 ? "عملات متعددة" : "حسب الفاتورة", landscape: true,
    columns: [
      { key: "code", label: "الفاتورة", width: 1.8 }, { key: "date", label: "التاريخ", type: "date" }, { key: "currency", label: "العملة", width: .7 },
      { key: "total", label: "قيمة الفاتورة", type: "money" }, { key: "paid", label: "مسدد", type: "money" }, { key: "remaining", label: "متبقي", type: "money" }, { key: "account", label: "الإضافة للحساب", width: 1.4 },
    ],
    rows: invoices.map(invoice => ({ code: invoice.code, date: invoice.date, currency: invoice.currency, total: invoice.totalCents / 100, paid: invoice.paidCents / 100, remaining: invoice.remainingCents / 100, account: invoice.excluded ? "مستبعدة لتجنب التكرار" : ["Sent", "Approved", "Paid", "Partially paid"].includes(invoice.status) ? "مضافة للحساب" : "غير مضافة للحساب" })),
    summary: currencies.map(currency => ({ label: `قيمة الفواتير الظاهرة · ${currency}`, value: sum(invoices.filter(invoice => invoice.currency === currency), invoice => invoice.totalCents), type: "money" })),
    footer: "هذا كشف بالفواتير المرتبطة بالعميل، وليس إجمالي مديونيته. الفاتورة المستبعدة أو غير المضافة لا تدخل رصيد الحساب. كل عملة محسوبة منفصلة.",
  };
}

const recordedInCairo = (value: string) => {
  if (!value) return "—";
  const date = new Date(/[zZ]$|[+-]\d\d:\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
};

function transferHistoryTable(transfers: TreasuryTransfer[]): Pick<FinanceReport, "columns" | "rows"> {
  return {
    columns: [
      { key: "date", label: "تاريخ التحويل", type: "date", width: .9 },
      { key: "from", label: "من", width: .8 }, { key: "to", label: "إلى", width: .8 },
      { key: "amount", label: "المبلغ EGP", type: "money", width: 1 },
      { key: "note", label: "ملاحظة / مرجع", width: 1.5 },
      { key: "author", label: "سجّله", width: .9 },
      { key: "createdAt", label: "وقت التسجيل · القاهرة", width: 1.3 },
      { key: "status", label: "الحالة / آخر تعديل", width: 1.8 },
    ],
    rows: transfers.map(transfer => ({
      date: transfer.date, from: transfer.fromMethodName, to: transfer.toMethodName,
      amount: transfer.amountCents / 100, note: [transfer.note, transfer.reference].filter(Boolean).join("\n") || "—",
      author: transfer.author, createdAt: recordedInCairo(transfer.createdAt),
      status: [
        transfer.cancelledAt ? ["ملغي", transfer.cancellationReason, transfer.cancelledBy, recordedInCairo(transfer.cancelledAt)].filter(Boolean).join(" · ") : "مُسجّل",
        transfer.updatedAt ? ["آخر تعديل", transfer.updatedBy, recordedInCairo(transfer.updatedAt)].filter(Boolean).join(" · ") : "",
      ].filter(Boolean).join("\n"),
    })),
  };
}

export function treasuryTransfersReport(state: TreasuryState, transfers: TreasuryTransfer[], periodLabel: string): FinanceReport {
  const active = transfers.filter(transfer => !transfer.cancelledAt);
  return {
    title: "الخزنة · سجل التحويلات الداخلية", subtitle: `${periodLabel} · ${transfers.length} تحويل ظاهر`,
    filename: `FMG-Treasury-Transfers-${state.month}`, currency: "EGP", landscape: true,
    ...transferHistoryTable(transfers),
    summary: [
      { label: "التحويلات المسجلة الظاهرة", value: active.length, type: "number" },
      { label: "مجموع مبالغ التحويلات المسجلة", value: sum(active, transfer => transfer.amountCents), type: "money" },
      { label: "التحويلات الملغاة الظاهرة", value: transfers.length - active.length, type: "number" },
      { label: "أثر التحويلات على إجمالي الخزنة", value: 0, type: "money" },
    ],
    footer: "التحويل الداخلي ينقل الرصيد بين وسائل الدفع ولا يمثل إيرادًا أو مصروفًا. التحويلات الملغاة محفوظة للمراجعة ومستبعدة من الأرصدة. وقت التسجيل والإلغاء بتوقيت القاهرة.",
  };
}

export function treasuryReport(state: TreasuryState, entries: TreasuryEntry[], periodLabel: string, filterLabel: string): FinanceReport {
  const visibleTotals = summarizeTreasuryEntries(entries);
  const includeTransfers = state.transfers !== undefined || state.balances?.some(balance => balance.transferInCents !== undefined || balance.transferOutCents !== undefined);
  const sections: FinanceReportSection[] = [];
  if (state.balances?.length) sections.push({
    title: "أرصدة وسائل الدفع · الشهر كاملًا",
    subtitle: `${periodLabel} · EGP · تشمل جميع حركات الشهر ولا تتأثر بالفلاتر`,
    columns: [
      { key: "method", label: "وسيلة الدفع", width: 1.8 },
      { key: "opening", label: "الرصيد الافتتاحي", type: "money" },
      { key: "income", label: "الإيرادات", type: "money" },
      { key: "expense", label: "المصروفات", type: "money" },
      ...(includeTransfers ? [
        { key: "transferIn", label: "تحويلات واردة", type: "money" as const },
        { key: "transferOut", label: "تحويلات صادرة", type: "money" as const },
      ] : []),
      { key: "closing", label: "الرصيد الختامي", type: "money" },
    ],
    rows: state.balances.map(balance => ({ method: balance.methodName || "غير موزع", opening: balance.openingCents / 100, income: balance.incomeCents / 100, expense: balance.expenseCents / 100, ...(includeTransfers ? { transferIn: (balance.transferInCents || 0) / 100, transferOut: (balance.transferOutCents || 0) / 100 } : {}), closing: balance.closingCents / 100 })),
    totals: { method: "إجمالي الخزنة للشهر", opening: state.openingCents / 100, income: state.incomeCents / 100, expense: state.expenseCents / 100, ...(includeTransfers ? { transferIn: sum(state.balances, balance => balance.transferInCents || 0), transferOut: sum(state.balances, balance => balance.transferOutCents || 0) } : {}), closing: state.closingCents / 100 },
  });
  if (state.transfers?.length) sections.push({
    title: "سجل التحويلات الداخلية · الشهر كاملًا",
    subtitle: `${periodLabel} · جميع تحويلات الشهر مستقلة عن فلاتر الإيرادات والمصروفات · وقت التسجيل بتوقيت القاهرة`,
    ...transferHistoryTable(state.transfers),
  });
  return {
    title: "الخزنة · كشف الحركات", subtitle: `${periodLabel} · EGP · ${entries.length} حركة ظاهرة${filterLabel ? ` · ${filterLabel}` : ""}`, filename: `FMG-Treasury-${state.month}`, currency: "EGP", landscape: true,
    columns: [
      { key: "number", label: "#", type: "number", width: .4 }, { key: "date", label: "التاريخ", type: "date", width: .9 }, { key: "description", label: "البيان", width: 1.9 },
      { key: "category", label: "التصنيف الرئيسي", width: 1.15 }, { key: "subcategory", label: "التصنيف الفرعي", width: 1.1 }, { key: "party", label: "العميل / المستفيد", width: 1.2 },
      { key: "method", label: "طريقة الدفع / المرجع", width: 1.2 }, { key: "income", label: "إيراد", type: "money" }, { key: "expense", label: "مصروف", type: "money" }, { key: "balance", label: "الرصيد بعد الحركة", type: "money", width: 1.15 },
    ],
    rows: [
      { date: `${state.month}-01`, description: `الرصيد الافتتاحي${state.openingSet ? "" : " · لم يتم تحديده"}`, balance: state.openingCents / 100 },
      ...entries.map(entry => ({ number: state.entries.findIndex(item => item.id === entry.id) + 1, date: entry.date, description: entry.description, category: entry.categoryName, subcategory: entry.subcategoryName || "—", party: state.clients.find(client => client.id === entry.clientId)?.name || entry.party || "—", method: [entry.methodName, entry.reference].filter(Boolean).join(" / "), income: entry.kind === "income" ? entry.amountCents / 100 : null, expense: entry.kind === "expense" ? entry.amountCents / 100 : null, balance: entry.balanceCents / 100 })),
      { date: yearEnd(state.month), description: "الرصيد الختامي للشهر كاملًا", income: state.incomeCents / 100, expense: state.expenseCents / 100, balance: state.closingCents / 100 },
    ],
    summary: [
      { label: "رصيد أول الشهر كاملًا", value: state.openingCents / 100, type: "money" },
      { label: "إيرادات الحركات الظاهرة", value: visibleTotals.incomeCents / 100, type: "money" },
      { label: "مصروفات الحركات الظاهرة", value: visibleTotals.expenseCents / 100, type: "money" },
      { label: "صافي الحركات الظاهرة", value: visibleTotals.netCents / 100, type: "money" },
      { label: "رصيد آخر الشهر كاملًا", value: state.closingCents / 100, type: "money" },
    ],
    sections: sections.length ? sections : undefined,
    footer: "تم تصدير الحركات الظاهرة فقط وبنفس ترتيبها. الرصيد بعد كل حركة يشمل جميع الحركات السابقة. صف الرصيد الختامي وإجمالياته وأرصدة وسائل الدفع وسجل التحويلات للشهر كاملًا؛ إجماليات الحركات الظاهرة موضحة منفصلة. التحويلات الداخلية لا تغيّر إجمالي الخزنة أو الإيرادات والمصروفات.",
  };
}

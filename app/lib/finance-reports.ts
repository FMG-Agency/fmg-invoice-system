import type { FinanceReport } from "./finance-export";
import type { ClientLedgerAccount, ClientLedgerEntry, ClientLedgerInvoice, ClientLedgerPlan, LedgerClientStatus } from "./client-ledger-types";
import type { TreasuryEntry, TreasuryState } from "./treasury";

const statusLabels: Record<LedgerClientStatus, string> = { active: "نشط", inactive: "غير نشط", hold: "موقوف مؤقتًا", prospect: "عميل محتمل", shoot: "تصوير" };
const agencyName = (key: string) => key === "digital_empire" ? "The Digital Empire" : key === "fmg" ? "FMG Agency" : key || "—";
const sum = <T,>(rows: T[], value: (row: T) => number) => rows.reduce((total, row) => total + value(row), 0) / 100;
const yearEnd = (month: string) => { const [year, number] = month.split("-").map(Number); return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10); };
type LedgerReportInput = { year: number; periodLabel: string; currency: string; filterLabel?: string };

export function clientAccountsReport(accounts: ClientLedgerAccount[], input: LedgerReportInput): FinanceReport {
  return {
    title: "حسابات العملاء", subtitle: [input.periodLabel, input.currency, `${accounts.length} حساب ظاهر`, input.filterLabel].filter(Boolean).join(" · "),
    filename: `FMG-Client-Accounts-${input.year}-${input.currency}`, currency: input.currency, landscape: true,
    columns: [
      { key: "name", label: "العميل", width: 1.6 }, { key: "status", label: "الحالة", width: .8 },
      { key: "agency", label: "الشركة / النشاط", width: 1.5 }, { key: "fee", label: "الاشتراك الشهري EGP", type: "money", width: 1 },
      { key: "schedule", label: "موعد السداد", width: 1.3 }, { key: "opening", label: "افتتاحي الفترة", type: "money" },
      { key: "debit", label: "مدين", type: "money" }, { key: "credit", label: "دائن", type: "money" }, { key: "balance", label: "الرصيد", type: "money" },
    ],
    rows: accounts.map(account => ({ name: account.name, status: statusLabels[account.status], agency: [agencyName(account.agencyKey), account.activity].filter(Boolean).join(" / "), fee: account.monthlyFeeCents / 100, schedule: account.paymentSchedule || "—", opening: account.openingCents / 100, debit: account.debitCents / 100, credit: account.creditCents / 100, balance: account.balanceCents / 100 })),
    summary: [
      { label: "افتتاحي الحسابات الظاهرة", value: sum(accounts, account => account.openingCents), type: "money" },
      { label: "مدين الحسابات الظاهرة", value: sum(accounts, account => account.debitCents), type: "money" },
      { label: "دائن الحسابات الظاهرة", value: sum(accounts, account => account.creditCents), type: "money" },
      { label: "رصيد الحسابات الظاهرة", value: sum(accounts, account => account.balanceCents), type: "money" },
    ],
    footer: `الملف يشمل الحسابات الظاهرة وبنفس ترتيب الشاشة. الأرصدة بعملة ${input.currency}، والاشتراكات الشهرية بالجنيه المصري EGP.`,
  };
}

export function clientStatementReport(account: ClientLedgerAccount, entries: ClientLedgerEntry[], input: LedgerReportInput): FinanceReport {
  return {
    title: `كشف حساب · ${account.name}`, subtitle: [input.periodLabel, input.currency, `${entries.length} حركة ظاهرة`, input.filterLabel].filter(Boolean).join(" · "),
    filename: `FMG-Client-${account.clientId}-${input.year}-${input.currency}`, currency: input.currency, landscape: true,
    columns: [
      { key: "date", label: "التاريخ", width: .9, type: "date" }, { key: "category", label: "التصنيف / المصدر", width: 1.3 },
      { key: "description", label: "البيان", width: 2.3 }, { key: "reference", label: "المرجع / طريقة السداد", width: 1.4 },
      { key: "debit", label: "مدين", type: "money" }, { key: "credit", label: "دائن", type: "money" }, { key: "balance", label: "الرصيد الجاري", type: "money" },
    ],
    rows: entries.map(entry => ({ date: entry.date || "غير مسجل", category: `${entry.isOpening ? "رصيد افتتاحي" : entry.category || "—"}\n${entry.sourceLabel}`, description: entry.description || "—", reference: [entry.reference, entry.paymentMethod].filter(Boolean).join(" / ") || "—", debit: entry.isOpening ? null : entry.debitCents / 100, credit: entry.isOpening ? null : entry.creditCents / 100, balance: entry.balanceCents / 100 })),
    summary: [
      { label: "رصيد بداية الفترة كاملة", value: account.openingCents / 100, type: "money" },
      { label: "مدين الحركات الظاهرة", value: sum(entries.filter(entry => !entry.isOpening), entry => entry.debitCents), type: "money" },
      { label: "دائن الحركات الظاهرة", value: sum(entries.filter(entry => !entry.isOpening), entry => entry.creditCents), type: "money" },
      { label: "رصيد نهاية الفترة كاملة", value: account.balanceCents / 100, type: "money" },
    ],
    footer: "الرصيد الجاري ورصيد نهاية الفترة محسوبان من جميع الحركات، حتى مع الفلترة. إجماليات المدين والدائن هنا للحركات الظاهرة فقط، ولا تشمل صف الرصيد الافتتاحي.",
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

export function treasuryReport(state: TreasuryState, entries: TreasuryEntry[], periodLabel: string, filterLabel: string): FinanceReport {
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
      { label: "إيرادات الحركات الظاهرة", value: sum(entries.filter(entry => entry.kind === "income"), entry => entry.amountCents), type: "money" },
      { label: "مصروفات الحركات الظاهرة", value: sum(entries.filter(entry => entry.kind === "expense"), entry => entry.amountCents), type: "money" },
      { label: "رصيد آخر الشهر كاملًا", value: state.closingCents / 100, type: "money" },
    ],
    sections: state.balances?.length ? [{
      title: "أرصدة وسائل الدفع · الشهر كاملًا",
      subtitle: `${periodLabel} · EGP · تشمل جميع حركات الشهر ولا تتأثر بالفلاتر`,
      columns: [
        { key: "method", label: "وسيلة الدفع", width: 1.8 },
        { key: "opening", label: "الرصيد الافتتاحي", type: "money" },
        { key: "income", label: "الإيرادات", type: "money" },
        { key: "expense", label: "المصروفات", type: "money" },
        { key: "closing", label: "الرصيد الختامي", type: "money" },
      ],
      rows: state.balances.map(balance => ({ method: balance.methodName || "غير موزع", opening: balance.openingCents / 100, income: balance.incomeCents / 100, expense: balance.expenseCents / 100, closing: balance.closingCents / 100 })),
      totals: { method: "إجمالي الخزنة للشهر", opening: state.openingCents / 100, income: state.incomeCents / 100, expense: state.expenseCents / 100, closing: state.closingCents / 100 },
    }] : undefined,
    footer: "تم تصدير الحركات الظاهرة فقط وبنفس ترتيبها. الرصيد بعد كل حركة يشمل جميع الحركات السابقة. صف الرصيد الختامي وإجمالياته وأرصدة وسائل الدفع للشهر كاملًا؛ إجماليات الحركات الظاهرة موضحة منفصلة.",
  };
}

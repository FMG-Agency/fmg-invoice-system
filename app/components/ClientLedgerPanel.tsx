"use client";

import { ArrowDownLeft, ArrowUpRight, ArrowRight, Building2, CalendarDays, CheckCircle2, ChevronLeft, CircleDollarSign, FileText, History, Info, LoaderCircle, Pencil, Plus, RefreshCw, Search, Trash2, Wallet, X } from "lucide-react";
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { ClientLedgerAccount, ClientLedgerEntry, ClientLedgerInvoice, ClientLedgerPlan, ClientLedgerState, LedgerClientStatus } from "../lib/client-ledger-types";
import styles from "./ClientLedgerPanel.module.css";
import { FinanceExportButton } from "./FinanceExportButton";
import { LedgerTreasuryEditor } from "./LedgerTreasuryEditor";
import { clientAccountsReport, clientInvoicesReport, clientPlansReport, clientStatementReport } from "../lib/finance-reports";
import { parseClientPaymentDay, paymentDaySortKey } from "../lib/client-payment-schedule";
import { summarizeStatementEntries } from "../lib/finance-totals";
import { matchesFilter } from "../lib/filters";
import { MultiSelectFilter } from "./MultiSelectFilter";

const money = (cents: number) => new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const months = Array.from({ length: 12 }, (_, index) => new Intl.DateTimeFormat("ar-EG", { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2026, index, 1))));
const statusLabels: Record<LedgerClientStatus, string> = { active: "نشط", inactive: "غير نشط", hold: "موقوف مؤقتًا", prospect: "عميل محتمل", shoot: "تصوير" };
const planLabels = { planned: "مخطط", confirmed: "مؤكد", paused: "متوقف" };
const transactionLabels = { charge: "مديونية / استحقاق", payment: "سداد في الحساب فقط", credit: "خصم / تسوية لصالح العميل", refund: "رد مبلغ للعميل" };
const agencyName = (key: string) => key === "digital_empire" ? "The Digital Empire" : key === "fmg" ? "FMG Agency" : key || "—";
const invoiceCountsAsDebit = (invoice: ClientLedgerInvoice) => !invoice.excluded && ["Sent", "Approved", "Paid", "Partially paid"].includes(invoice.status);
const accountSortLabels = { "payment-day": "موعد السداد · يوم 25 أولًا", name: "اسم العميل", "balance-desc": "الرصيد: الأعلى أولًا", "balance-asc": "الرصيد: الأقل أولًا", "fee-desc": "الاشتراك الشهري: الأعلى أولًا", "fee-asc": "الاشتراك الشهري: الأقل أولًا" };
type AccountSort = keyof typeof accountSortLabels;
const paymentDayLabel = (day: number | null) => day === null ? "موعد غير محدد" : `يوم ${day}`;
const paymentDayNote = (day: number | null) => day === 25 ? "مقدم اشتراك الشهر التالي" : day === null ? "راجع موعد السداد في بيانات الحساب" : "اشتراك الشهر الحالي";
const calendarDate = (date: string) => new Intl.DateTimeFormat("ar-EG", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));

type ProfileDraft = Omit<ClientLedgerAccount, "monthlyFeeCents"> & { monthlyFee: string };
type AmountSign = 1 | -1;
type TransactionDraft = { id?: number; version?: string; requestId: string; clientId: number; documentId: string; type: "charge" | "payment" | "credit" | "refund"; amount: string; amountSign: AmountSign; currency: string; date: string; category: string; description: string; paymentMethod: string; reference: string };
type HistoryDraft = { entry: ClientLedgerEntry; date: string; category: string; description: string; debit: string; debitSign: AmountSign; credit: string; creditSign: AmountSign; reference: string; paymentMethod: string; isOpening: boolean };
type OpeningDraft = { clientId: number; currency: string; date: string; amount: string; amountSign: AmountSign; version: string; existing: boolean };
type PlanDraft = { clientId: number; year: number; month: number; amount: string; status: ClientLedgerPlan["status"]; notes: string; version: string };
type DescriptionDraft = { entry: ClientLedgerEntry; description: string; descriptionMode: "default" | "custom"; category: string; categoryMode: "default" | "custom" };

function parseAmountCents(input: string, sign: AmountSign, allowZero = false): number | null {
  const value = input.trim().replace(/[٠-٩]/g, char => String(char.charCodeAt(0) - 1632)).replace(/[۰-۹]/g, char => String(char.charCodeAt(0) - 1776)).replace(/٫/g, ".");
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const cents = Number(whole || 0) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) && cents <= 100_000_000_000 && (allowZero || cents > 0) ? cents * sign : null;
}

function SignedAmountField({ label, value, sign, onChange, positiveHint, negativeHint, allowZero = false }: { label: string; value: string; sign: AmountSign; onChange: (value: string, sign: AmountSign) => void; positiveHint: string; negativeHint: string; allowZero?: boolean }) {
  const id = useId();
  function change(input: string) {
    const next = input.replace(/−/g, "-");
    if (/^\s*[+-]/.test(next)) onChange(next.replace(/^\s*[+-]/, ""), next.trimStart().startsWith("-") ? -1 : 1);
    else onChange(next, sign);
  }
  return <div className={styles.amountField}>
    <label htmlFor={id}>{label}</label>
    <div className={styles.amountControl}>
      <input id={id} type="text" inputMode="decimal" dir="ltr" required maxLength={20} placeholder="0.00" value={value} aria-invalid={Boolean(value) && parseAmountCents(value, sign, allowZero) === null} aria-describedby={id + "-hint"} onChange={event => change(event.target.value)} />
      <div className={styles.amountSigns} role="group" aria-label={"إشارة " + label}>
        <button type="button" className={sign === 1 ? styles.signPositive : ""} aria-pressed={sign === 1} onClick={() => onChange(value, 1)}><span aria-hidden="true">+</span>موجب</button>
        <button type="button" className={sign === -1 ? styles.signNegative : ""} aria-pressed={sign === -1} onClick={() => onChange(value, -1)}><span aria-hidden="true">−</span>سالب</button>
      </div>
    </div>
    <p id={id + "-hint"} className={styles.amountHint} aria-live="polite">{sign === -1 ? negativeHint : positiveHint}</p>
  </div>;
}

function LedgerDialog({ title, subtitle, busy, onClose, children }: { title: string; subtitle?: string; busy: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className={styles.dialog} dir="rtl" aria-labelledby={titleId} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header><div><small>FMG · CLIENT ACCOUNTS</small><h2 id={titleId}>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><button type="button" disabled={busy} onClick={onClose} aria-label="إغلاق"><X size={19} /></button></header>{children}
  </dialog>;
}

function Amount({ cents, currency, strong = false }: { cents: number; currency?: string; strong?: boolean }) {
  return <span className={`${styles.amount} ${strong ? styles.amountStrong : ""}`}><bdi>{money(cents)}</bdi>{currency && <small>{currency}</small>}</span>;
}

export function ClientLedgerPanel({ initialTab, showToast, onOpenInvoice, onOpenTreasury, clientRevision = "" }: { initialTab: "home" | "accounts"; showToast: (message: string) => void; onOpenInvoice?: (id: number) => void; onOpenTreasury?: () => void; clientRevision?: string }) {
  const now = today();
  const [year, setYear] = useState(Number(now.slice(0, 4)));
  const [month, setMonth] = useState("");
  const [currency, setCurrency] = useState("EGP");
  const [clientId, setClientId] = useState<number | null>(null);
  const [state, setState] = useState<ClientLedgerState | null>(null);
  const [loadedRequest, setLoadedRequest] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [reload, setReload] = useState(0), [section, setSection] = useState<"accounts" | "plans">("accounts"), [detailTab, setDetailTab] = useState<"statement" | "invoices" | "plans">("statement");
  const [status, setStatus] = useState<string[]>(["active"]), [search, setSearch] = useState(""), [sort, setSort] = useState<AccountSort>("payment-day");
  const [entrySearch, setEntrySearch] = useState(""), [entrySource, setEntrySource] = useState<string[]>([]), [entryCategory, setEntryCategory] = useState<string[]>([]);
  const [profile, setProfile] = useState<ProfileDraft | null>(null), [transaction, setTransaction] = useState<TransactionDraft | null>(null), [history, setHistory] = useState<HistoryDraft | null>(null), [opening, setOpening] = useState<OpeningDraft | null>(null), [plan, setPlan] = useState<PlanDraft | null>(null);
  const [descriptionDraft, setDescriptionDraft] = useState<DescriptionDraft | null>(null);
  const [treasuryEntry, setTreasuryEntry] = useState<ClientLedgerEntry | null>(null);
  const [descriptionConflict, setDescriptionConflict] = useState(false);
  const mutationLock = useRef(false);
  const query = useMemo(() => {
    const params = new URLSearchParams({ year: String(year), currency });
    if (month) params.set("month", month);
    if (clientId !== null) params.set("clientId", String(clientId));
    return params.toString();
  }, [year, month, currency, clientId]);
  const currentQuery = useRef(query);
  const directoryLoad = useRef<AbortController | null>(null), loadedDirectoryRequest = useRef<string | null>(null);
  const loading = loadedRequest !== `${query}:${reload}`;
  const modalOpen = Boolean(profile || transaction || history || opening || plan || descriptionDraft || treasuryEntry);
  const applyLedgerState = useCallback((result: ClientLedgerState) => {
    setState(result);
    setEntryCategory(current => current.filter(category => result.entries.some(entry => entry.category === category)));
  }, []);

  useEffect(() => {
    const requestKey = `${query}:${reload}:${clientRevision}`;
    if (busy || loadedDirectoryRequest.current === requestKey) return;
    const controller = new AbortController(); currentQuery.current = query;
    directoryLoad.current = controller;
    fetch("/api/client-ledger?" + query, { signal: controller.signal, cache: "no-store" }).then(async response => {
      const result = await response.json() as ClientLedgerState & { error?: string };
      if (!response.ok) throw new Error(result.error || "تعذر تحميل حسابات العملاء.");
      if (!controller.signal.aborted) { loadedDirectoryRequest.current = requestKey; applyLedgerState(result); setError(""); }
    }).catch(reason => { if (!controller.signal.aborted) { setError(reason instanceof Error ? reason.message : "تعذر تحميل الحسابات."); setState(current => current?.year === year && current?.month === (month ? Number(month) : null) && current?.currency === currency && current?.clientId === clientId ? current : null); } }).finally(() => { if (!controller.signal.aborted) setLoadedRequest(`${query}:${reload}`); });
    return () => controller.abort();
  }, [query, reload, applyLedgerState, clientRevision, busy, year, month, currency, clientId]);

  async function send(body: Record<string, unknown>) {
    if (mutationLock.current) return false;
    directoryLoad.current?.abort();
    mutationLock.current = true; setBusy(true); setError("");
    const target = query;
    try {
      const response = await fetch("/api/client-ledger?" + target, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json() as ClientLedgerState & { error?: string };
      if (!response.ok) {
        if (response.status === 409) {
          if (body.action === "saveEntryDescription") setDescriptionConflict(true);
          const fresh = await fetch("/api/client-ledger?" + target, { cache: "no-store" });
          if (fresh.ok && currentQuery.current === target) applyLedgerState(await fresh.json() as ClientLedgerState);
          if (body.action === "saveEntryDescription") throw new Error("الحركة اتغيرت أثناء التعديل. الاسم والتصنيف اللي كتبتهم محفوظين هنا؛ حدّث بيانات الحركة وراجع النسخة الحالية قبل الحفظ.");
        }
        throw new Error(result.error || "تعذر حفظ التعديل.");
      }
      if (currentQuery.current === target) applyLedgerState(result);
      return true;
    } catch (reason) { setError(reason instanceof Error ? reason.message : "تعذر حفظ التعديل."); return false; }
    finally { mutationLock.current = false; setBusy(false); }
  }

  const selected = state?.accounts.find(account => account.clientId === clientId);
  const accounts = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase();
    return (state?.accounts || []).filter(account => matchesFilter(status, account.status) && [account.name, account.activity, account.paymentSchedule, agencyName(account.agencyKey)].join(" ").toLocaleLowerCase().includes(needle)).sort((a, b) => {
      const comparison = sort === "payment-day" ? paymentDaySortKey(parseClientPaymentDay(a.paymentSchedule)) - paymentDaySortKey(parseClientPaymentDay(b.paymentSchedule))
        : sort === "balance-asc" ? a.balanceCents - b.balanceCents
          : sort === "balance-desc" ? b.balanceCents - a.balanceCents
            : sort === "fee-asc" ? a.monthlyFeeCents - b.monthlyFeeCents
              : sort === "fee-desc" ? b.monthlyFeeCents - a.monthlyFeeCents : 0;
      return comparison || a.name.localeCompare(b.name, "ar") || a.clientId - b.clientId;
    });
  }, [state?.accounts, status, search, sort]);
  const paymentGroups = useMemo(() => {
    const groups = new Map<number | null, { day: number | null; count: number; feeCents: number }>();
    for (const account of accounts) {
      const day = parseClientPaymentDay(account.paymentSchedule);
      const group = groups.get(day) ?? { day, count: 0, feeCents: 0 };
      group.count += 1;
      group.feeCents += account.monthlyFeeCents;
      groups.set(day, group);
    }
    return [...groups.values()].sort((a, b) => paymentDaySortKey(a.day) - paymentDaySortKey(b.day));
  }, [accounts]);
  const filteredTotals = accounts.reduce((sum, account) => ({ opening: sum.opening + account.openingCents, debit: sum.debit + account.debitCents, credit: sum.credit + account.creditCents, balance: sum.balance + account.balanceCents, plan: sum.plan + account.annualPlanCents, fee: sum.fee + account.monthlyFeeCents }), { opening: 0, debit: 0, credit: 0, balance: 0, plan: 0, fee: 0 });
  const entries = (state?.entries || []).filter(entry => matchesFilter(entrySource, entry.source) && matchesFilter(entryCategory, entry.category) && [entry.description, entry.reference, entry.category, entry.date, entry.sourceLabel].join(" ").toLocaleLowerCase().includes(entrySearch.trim().toLocaleLowerCase()));
  const entryTotals = summarizeStatementEntries(entries);
  const entryCategories = [...new Set((state?.entries || []).map(entry => entry.category).filter(Boolean))];
  const entrySources = [...new Set((state?.entries || []).map(entry => entry.source))].map(source => [source, ({ history: "حركات الشيت", transaction: "حركة حساب / خزنة", invoice: "فاتورة", "inferred-payment": "سداد فاتورة" })[source]]);
  const periodLabel = month ? `${months[Number(month) - 1]} ${year}` : `سنة ${year}`;
  const statementPeriodLabel = month ? `${new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(year, Number(month) - 1, 1)))} ${year}` : `Year ${year}`;
  const feedback = error ? <p className={styles.error} role="alert">{error}</p> : null;

  function openAccount(id: number) { setClientId(id); setDetailTab("statement"); setEntrySearch(""); setEntrySource([]); setEntryCategory([]); }
  function editProfile(account: ClientLedgerAccount) { setError(""); setProfile({ ...account, monthlyFee: String((account.baseMonthlyFeeCents ?? account.monthlyFeeCents) / 100) }); }
  function startTransaction(type: TransactionDraft["type"] = "charge", entry?: ClientLedgerEntry) {
    if (!selected) return;
    const cents = entry ? (entry.transactionType === "payment" || entry.transactionType === "credit" ? entry.creditCents : entry.debitCents) : 0;
    setError(""); setTransaction({ id: entry?.id, version: entry?.version, requestId: crypto.randomUUID(), clientId: selected.clientId, documentId: entry?.documentId ? String(entry.documentId) : "", type: entry?.transactionType || type, amount: entry ? String(Math.abs(cents) / 100) : "", amountSign: cents < 0 ? -1 : 1, currency, date: entry?.date || ((now.startsWith(String(year)) && (!month || Number(now.slice(5, 7)) === Number(month))) ? now : `${year}-${String(month || 1).padStart(2, "0")}-01`), category: entry?.category || "", description: entry?.description || "", paymentMethod: entry?.paymentMethod || "", reference: entry?.reference || "" });
  }
  function editEntry(entry: ClientLedgerEntry) {
    if (!entry.editable) return;
    if (entry.source === "history") { setError(""); setHistory({ entry, date: entry.date, category: entry.category, description: entry.description, debit: String(Math.abs(entry.debitCents) / 100), debitSign: entry.debitCents < 0 ? -1 : 1, credit: String(Math.abs(entry.creditCents) / 100), creditSign: entry.creditCents < 0 ? -1 : 1, reference: entry.reference, paymentMethod: entry.paymentMethod, isOpening: entry.isOpening }); }
    else startTransaction(entry.transactionType || "charge", entry);
  }
  function editDescription(entry: ClientLedgerEntry) {
    if (!entry.descriptionEditable || !["invoice", "transaction"].includes(entry.source)) return;
    setError(""); setDescriptionConflict(false); setDescriptionDraft({ entry, description: entry.description, descriptionMode: entry.descriptionOverride ? "custom" : "default", category: entry.category, categoryMode: entry.categoryOverride ? "custom" : "default" });
  }
  async function refreshDescriptionEntry() {
    if (!descriptionDraft || mutationLock.current) return;
    mutationLock.current = true; setBusy(true); setError("");
    const target = query, entryKey = descriptionDraft.entry.key;
    try {
      const response = await fetch("/api/client-ledger?" + target, { cache: "no-store" });
      const result = await response.json() as ClientLedgerState & { error?: string };
      if (!response.ok) throw new Error(result.error || "تعذر تحديث بيانات الحركة.");
      if (currentQuery.current !== target) return;
      applyLedgerState(result);
      const updated = result.entries.find(entry => entry.key === entryKey && entry.descriptionEditable);
      if (!updated) throw new Error("الحركة لم تعد متاحة للتعديل. أغلق النافذة وراجع كشف الحساب.");
      setDescriptionDraft(current => current?.entry.key === entryKey ? {
        ...current, entry: updated,
        description: current.descriptionMode === "default" ? updated.defaultDescription ?? updated.description : current.description,
        category: current.categoryMode === "default" ? updated.defaultCategory ?? updated.category : current.category,
      } : current);
      setDescriptionConflict(false);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "تعذر تحديث بيانات الحركة."); }
    finally { mutationLock.current = false; setBusy(false); }
  }
  async function saveDescription() {
    if (!descriptionDraft || descriptionConflict || busy) return;
    const { entry, description, descriptionMode, category, categoryMode } = descriptionDraft;
    if (!entry.descriptionEditable || !["invoice", "transaction"].includes(entry.source)) return;
    if (descriptionMode === "custom" && !description.trim()) { setError("اكتب اسم الحركة قبل الحفظ."); return; }
    if (categoryMode === "custom" && !category.trim()) { setError("اكتب التصنيف / المصدر في كشف الحساب، أو استعد التصنيف التلقائي."); return; }
    if (await send({ action: "saveEntryDescription", source: entry.source, id: entry.id, clientId: entry.clientId, version: entry.descriptionVersion ?? "", description: descriptionMode === "default" ? null : description, category: categoryMode === "default" ? null : category })) {
      setDescriptionDraft(null); setDescriptionConflict(false);
      showToast("تم حفظ بيانات الحركة في كشف الحساب.");
    }
  }
  function editOpening() {
    if (!selected) return;
    const entry = state?.openingEntry;
    const cents = entry ? entry.debitCents - entry.creditCents : 0;
    setError(""); setOpening({ clientId: selected.clientId, currency, date: `${year}-01-01`, amount: String(Math.abs(cents) / 100), amountSign: cents < 0 ? -1 : 1, version: entry?.version || "", existing: Boolean(entry) });
  }
  function editPlan(account: ClientLedgerAccount, number: number) {
    const existing = state?.plans.find(item => item.clientId === account.clientId && item.year === year && item.month === number);
    setError(""); setPlan({ clientId: account.clientId, year, month: number, amount: String((existing?.amountCents ?? account.monthlyFeeCents) / 100), status: existing?.status || "planned", notes: existing?.notes || "", version: existing?.version || "" });
  }
  async function deleteEntry(entry: ClientLedgerEntry) {
    if (!entry.editable || !["history", "transaction"].includes(entry.source)) return;
    if (!window.confirm(`حذف حركة «${entry.description || entry.category}» من حساب العميل؟ سيتم تحديث الرصيد.`)) return;
    if (await send({ action: "deleteEntry", id: entry.id, source: entry.source, version: entry.version })) showToast("تم حذف الحركة وتحديث الحساب.");
  }
  async function toggleInvoice(invoice: ClientLedgerInvoice) {
    const include = invoice.excluded;
    if (!window.confirm(include ? `إضافة الفاتورة ${invoice.code} إلى الحساب؟ الشيت هو أساس الأرصدة القديمة. تأكد أن قيمة هذه الفاتورة غير محسوبة بالفعل قبل إضافتها، لتجنب تكرار المديونية.` : `استبعاد الفاتورة ${invoice.code} من حساب العميل؟ ستظل الفاتورة موجودة ولن تدخل قيمتها في المديونية.`)) return;
    if (await send({ action: "includeInvoice", id: invoice.id, include })) showToast(include ? "تم تحديث إدراج الفاتورة في الحساب." : "تم استبعاد الفاتورة من الحساب.");
  }
  const accountFilterLabel = [status.length ? status.map(value => statusLabels[value as LedgerClientStatus]).join("، ") : "كل العملاء", search.trim() ? "بحث: " + search.trim() : "", `ترتيب: ${accountSortLabels[sort]}`].filter(Boolean).join(" · ");
  const statementFilterLabel = [entrySource.map(value => entrySources.find(([source]) => source === value)?.[1]).filter(Boolean).join("، "), entryCategory.join("، "), entrySearch.trim() ? "بحث: " + entrySearch.trim() : ""].filter(Boolean).join(" · ");

  function accountRow(account: ClientLedgerAccount) {
    const day = parseClientPaymentDay(account.paymentSchedule);
    return <tr key={account.clientId}><td><button className={styles.nameButton} onClick={() => openAccount(account.clientId)}><bdi>{account.name}</bdi><ChevronLeft size={14} /></button>{account.undatedCount > 0 && <small className={styles.undated}>{account.undatedCount} حركة بتاريخ غير مسجل</small>}</td><td><span className={`${styles.statusBadge} ${styles[account.status]}`}>{statusLabels[account.status]}</span></td><td><strong><bdi>{agencyName(account.agencyKey)}</bdi></strong><small dir="auto">{account.activity || "—"}</small></td><td><Amount cents={account.monthlyFeeCents} currency="EGP" /></td><td><div className={styles.paymentDayCell} dir="rtl"><span className={day === 25 ? styles.advanceDay : styles.paymentDayBadge}><CalendarDays size={13} />{paymentDayLabel(day)}{day === 25 ? " · مقدم" : ""}</span><small dir="auto">{account.paymentSchedule || "أضف موعد السداد من تعديل الحساب"}</small></div></td><td><Amount cents={account.openingCents} /></td><td><Amount cents={account.debitCents} /></td><td><Amount cents={account.creditCents} /></td><td className={styles.balanceCell} data-balance={account.balanceCents > 0 ? "due" : account.balanceCents < 0 ? "credit" : "settled"}><Amount cents={account.balanceCents} strong /><small>{account.balanceCents > 0 ? "مستحق على العميل" : account.balanceCents < 0 ? "رصيد لصالح العميل" : "الحساب متعادل"}</small></td><td><div className={styles.rowActions} dir="rtl"><button onClick={() => openAccount(account.clientId)}><FileText size={15} />كشف الحساب</button><button aria-label={`تعديل بيانات ${account.name}`} disabled={busy} onClick={() => editProfile(account)}><Pencil size={15} /></button></div></td></tr>;
  }

  function planTable(shown: ClientLedgerAccount[]) {
    return <><div className={styles.sectionHeading}><div><small>MONTHLY PLANS · {year} · EGP</small><h3>الخطة الشهرية للعملاء</h3><p>الخطة للمتابعة والتوقعات فقط، ولا تضيف مديونية تلقائيًا. الخطط المتوقفة لا تدخل الإجماليات.</p><p>إجمالي السنة للظاهر: <Amount cents={shown.reduce((sum, account) => sum + account.annualPlanCents, 0)} currency="EGP" strong /> · {month ? months[Number(month) - 1] : "الفترة المختارة"}: <Amount cents={shown.reduce((sum, account) => sum + account.selectedPlanCents, 0)} currency="EGP" strong /></p></div><FinanceExportButton label="تصدير الخطة" disabled={busy || loading} getReport={() => clientPlansReport(shown, state?.plans || [], year, months)} onSuccess={showToast} /></div><div className={styles.tableScroll} tabIndex={0} role="region" aria-label="جدول الخطط الشهرية قابل للتمرير"><table className={styles.planTable}><thead><tr><th>العميل</th>{months.map(name => <th key={name}>{name}</th>)}<th>إجمالي السنة</th></tr></thead><tbody>{shown.map(account => <tr key={account.clientId}><th scope="row"><strong>{account.name}</strong><small>{statusLabels[account.status]}</small></th>{months.map((name, index) => { const item = state?.plans.find(row => row.clientId === account.clientId && row.year === year && row.month === index + 1); return <td key={name}><button className={`${styles.planCell} ${item?.status === "paused" ? styles.planPaused : item?.status === "confirmed" ? styles.planConfirmed : ""}`} disabled={busy} onClick={() => editPlan(account, index + 1)} aria-label={`${item ? "تعديل" : "إضافة"} خطة ${account.name} لشهر ${name}`} title={item?.notes || ""}>{item ? <><bdi>{money(item.amountCents)}</bdi><small>{planLabels[item.status]}</small></> : <><Plus size={15} /><small>إضافة</small></>}</button></td>; })}<td><Amount cents={account.annualPlanCents} strong /></td></tr>)}</tbody><tfoot><tr><th>الإجمالي · EGP</th>{months.map((name, index) => <td key={name}><Amount cents={(state?.plans || []).filter(item => item.year === year && item.month === index + 1 && item.status !== "paused" && shown.some(account => account.clientId === item.clientId)).reduce((sum, item) => sum + item.amountCents, 0)} strong /></td>)}<td><Amount cents={shown.reduce((sum, account) => sum + account.annualPlanCents, 0)} strong /></td></tr></tfoot></table></div>{shown.length === 0 && <div className={styles.empty}>لا توجد حسابات مطابقة للفلاتر.</div>}</>;
  }

  return <div className={styles.workspace} dir="rtl">
    <section className={styles.hero}><div className={styles.identity}><span className={styles.heroIcon}><CircleDollarSign size={29} /></span><div><small>FMG FINANCE</small><h2>{selected?.name || (initialTab === "home" ? "الملخص المالي" : "حسابات العملاء")}</h2><p>{selected ? "كشف واضح لكل استحقاق وسداد ورصيد." : "العملاء، أرصدتهم، وخططهم الشهرية في مكان واحد."}</p></div></div><div className={styles.period}><label>السنة<select aria-label="سنة الحسابات" value={year} disabled={busy} onChange={event => setYear(Number(event.target.value))}>{Array.from({ length: Number(now.slice(0, 4)) - 1999 + 5 }, (_, index) => 2000 + index).map(value => <option key={value}>{value}</option>)}</select></label><label>الفترة<select aria-label="شهر الحسابات" value={month} disabled={busy} onChange={event => setMonth(event.target.value)}><option value="">السنة كاملة</option>{months.map((name, index) => <option key={name} value={index + 1}>{name}</option>)}</select></label><label>العملة<select aria-label="عملة الحسابات" value={currency} disabled={busy} onChange={event => setCurrency(event.target.value)}>{[...new Set([currency, ...(state?.currencies || ["EGP", "USD", "EUR", "SAR", "AED"])])].map(value => <option key={value}>{value}</option>)}</select></label><button type="button" aria-label="تحديث حسابات العملاء" disabled={loading || busy} onClick={() => setReload(value => value + 1)}><RefreshCw size={18} /></button></div></section>
    {!modalOpen && feedback}
    {loading ? <div className={styles.empty} role="status"><LoaderCircle className={styles.spin} size={27} /><h3>جاري تحميل الحسابات…</h3></div> : !state ? <div className={styles.empty}><h3>تعذر عرض الحسابات</h3><button onClick={() => setReload(value => value + 1)}>إعادة المحاولة</button></div> : <>
      {!selected ? <>
        <section className={styles.stats} aria-label="إجماليات جميع العملاء"><article><span>رصيد بداية الفترة</span><Amount cents={state.totals.openingCents} currency={currency} strong /><small>{periodLabel}</small></article><article><span><ArrowUpRight size={16} />إجمالي المدين</span><Amount cents={state.totals.debitCents} currency={currency} strong /><small>استحقاقات وحركات مدينة</small></article><article><span><ArrowDownLeft size={16} />إجمالي الدائن</span><Amount cents={state.totals.creditCents} currency={currency} strong /><small>سداد وتسويات دائنة</small></article><article className={styles.balanceStat}><span>صافي الرصيد</span><Amount cents={state.totals.balanceCents} currency={currency} strong /><small>الرصيد المجمع لكل العملاء</small></article><article><span>مستحقات لدى العملاء</span><Amount cents={state.totals.dueCents} currency={currency} strong /><small>إجمالي الأرصدة المستحقة</small></article><article><span>أرصدة لصالح العملاء</span><Amount cents={state.totals.advanceCents} currency={currency} strong /><small>دفعات مقدمة وأرصدة دائنة</small></article></section>
        <section className={styles.monthlyInvoiceNotice} aria-label="تجهيز الفواتير الشهرية"><FileText size={20} /><div><strong>الفواتير الشهرية</strong><p>الفواتير الشهرية تُجهز تلقائيًا؛ لا تُضاف للحساب إلا عبر <bdi>Send To</bdi> بواسطة الأدمن.</p><small>بدءًا من {calendarDate(state.monthlyBilling?.startDate || "2026-12-24")} · التجهيز الساعة 1:00 ظهرًا بتوقيت القاهرة، مع ضبط التوقيت الصيفي تلقائيًا.</small><small>سداد يوم 25 مقدم لاشتراك الشهر التالي.</small>
          {state.monthlyBilling && <><div className={styles.billingMetrics}><article><span>الموعد القادم · لجميع الحسابات المؤهلة</span><strong>{state.monthlyBilling.nextDueDate ? calendarDate(state.monthlyBilling.nextDueDate) : "لا يوجد موعد قادم"}</strong>{state.monthlyBilling.nextDueDate && <small>الساعة 1:00 ظهرًا · بتوقيت القاهرة</small>}<p>{state.monthlyBilling.nextDueCount} عميل · <Amount cents={state.monthlyBilling.nextDueTotalCents} currency="EGP" strong /></p></article><article><span>العملاء النشطون باشتراكات شهرية</span><strong>{state.monthlyBilling.eligibleClients} عميل</strong><p>اشتراكات شهرية <Amount cents={state.monthlyBilling.monthlyTotalCents} currency="EGP" strong /></p></article></div>
            {state.monthlyBilling.recent.length > 0 && <details className={styles.billingRecent}><summary><History size={15} />آخر الفواتير الشهرية<span>{state.monthlyBilling.recent.length}</span></summary><div>{state.monthlyBilling.recent.map(invoice => <article key={`${invoice.clientId}-${invoice.serviceMonth}`}><div><strong>{state.accounts.find(account => account.clientId === invoice.clientId)?.name || `عميل #${invoice.clientId}`}</strong><small><bdi>{invoice.code}</bdi> · اشتراك <bdi>{invoice.serviceMonth}</bdi></small></div><div><span className={invoice.outcome === "existing" ? styles.existingMonthlyInvoice : styles.createdMonthlyInvoice}>{invoice.outcome === "existing" ? "موجودة بالفعل · لم تُكرر" : "تم تجهيز الفاتورة"}</span><small>موعد السداد <bdi>{invoice.dueDate}</bdi></small></div>{invoice.available && onOpenInvoice ? <button type="button" onClick={() => onOpenInvoice(invoice.documentId)}><FileText size={14} />فتح الفاتورة</button> : !invoice.available ? <small>الفاتورة غير متاحة حاليًا</small> : null}</article>)}</div></details>}
          </>}
        </div></section>
        <section className={styles.panel}><div className={styles.panelTabs}><button className={section === "accounts" ? styles.activeTab : ""} onClick={() => setSection("accounts")}><Building2 size={16} />حسابات العملاء<span>{state.accounts.length}</span></button><button className={section === "plans" ? styles.activeTab : ""} onClick={() => setSection("plans")}><CalendarDays size={16} />الخطة الشهرية</button></div>
          <div className={styles.filters}><label className={styles.search}><Search size={17} /><input aria-label="بحث في حسابات العملاء" value={search} onChange={event => setSearch(event.target.value)} placeholder="ابحث باسم العميل، النشاط أو الشركة…" /></label><label className={styles.sortControl}><span>ترتيب الحسابات</span><select aria-label="ترتيب حسابات العملاء" value={sort} onChange={event => setSort(event.target.value as AccountSort)}>{Object.entries(accountSortLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>{section === "accounts" && <FinanceExportButton disabled={busy || loading} getReport={() => clientAccountsReport(accounts, { year, periodLabel: statementPeriodLabel, currency, filterLabel: accountFilterLabel })} onSuccess={showToast} />}</div>
          <div className={styles.filters}><MultiSelectFilter label="حالة العميل" ariaLabel="حالة العميل" value={status} onChange={setStatus} allLabel={`كل العملاء · ${state.accounts.length}`} options={(["active", "inactive", "hold", ...(["prospect", "shoot"] as const).filter(value => state.accounts.some(account => account.status === value))] as LedgerClientStatus[]).map(value => ({value, label: `${statusLabels[value]} · ${state.accounts.filter(account => account.status === value).length}`}))} /></div>
          <div className={styles.resultCaption}><span><strong>{accounts.length}</strong> حساب ظاهر</span><span>الاشتراكات الشهرية للظاهر: <Amount cents={filteredTotals.fee} currency="EGP" strong /> · الإجماليات أعلى الصفحة لكل العملاء</span></div>
          {section === "accounts" && paymentGroups.length > 0 && <section className={styles.paymentScheduleOverview} aria-label="ملخص مواعيد السداد للحسابات الظاهرة"><div className={styles.paymentScheduleHeading}><div><small>PAYMENT SCHEDULE</small><h3>مواعيد السداد</h3></div><p>يوم 25 مقدم للشهر التالي، ثم أيام سداد الشهر الحالي. الأرقام تخص الحسابات الظاهرة فقط.</p></div><div className={styles.paymentScheduleCards}>{paymentGroups.map(group => <article key={group.day ?? "unspecified"} className={group.day === 25 ? styles.advanceScheduleCard : ""}><header><span>{group.day === null ? <CalendarDays size={20} /> : <bdi>{group.day}</bdi>}</span><div><strong>{paymentDayLabel(group.day)}</strong><small>{paymentDayNote(group.day)}</small></div></header><footer><span><b>{group.count}</b> حساب</span><div><small>إجمالي الاشتراكات الشهرية</small><Amount cents={group.feeCents} currency="EGP" strong /></div></footer></article>)}</div></section>}
          {section === "plans" ? planTable(accounts) : <><div className={`${styles.tableScroll} ${styles.accountTableScroll}`} dir="ltr" tabIndex={0} role="region" aria-label="Client accounts, scroll horizontally to see all columns"><table className={styles.accountTable}><thead><tr><th>Client</th><th>Status</th><th>Company / Activity</th><th>Monthly Fee</th><th>Payment Date</th><th>Opening Balance</th><th>Debit</th><th>Credit</th><th>Balance</th><th>Account</th></tr></thead><tbody>{accounts.map((account, index) => {
              const day = parseClientPaymentDay(account.paymentSchedule);
              const group = paymentGroups.find(item => item.day === day)!;
              const startsGroup = sort === "payment-day" && (index === 0 || parseClientPaymentDay(accounts[index - 1].paymentSchedule) !== day);
              return <Fragment key={account.clientId}>{startsGroup && <tr className={styles.paymentGroupRow}><th colSpan={10} scope="rowgroup"><div><span dir="rtl"><CalendarDays size={16} /><strong>{paymentDayLabel(day)}</strong><small>{paymentDayNote(day)}</small></span><span dir="rtl">{group.count} حساب · <Amount cents={group.feeCents} currency="EGP" strong /></span></div></th></tr>}{accountRow(account)}</Fragment>;
            })}</tbody><tfoot><tr><th colSpan={3} scope="row">Visible Accounts Total · {accounts.length} accounts</th><td><Amount cents={filteredTotals.fee} currency="EGP" strong /></td><td /><td><Amount cents={filteredTotals.opening} /></td><td><Amount cents={filteredTotals.debit} /></td><td><Amount cents={filteredTotals.credit} /></td><td><Amount cents={filteredTotals.balance} strong /></td><td /></tr></tfoot></table></div>
            <section className={styles.filteredSummary} aria-label="إجمالي الحسابات الظاهرة">
              <header><strong>إجمالي النتائج الظاهرة</strong><small>{accounts.length} حساب · {periodLabel}</small></header>
              <div className={styles.summaryFigures}>
                <div><small>الاشتراكات الشهرية</small><Amount cents={filteredTotals.fee} currency="EGP" strong /></div>
                <div><small>افتتاحي الفترة</small><Amount cents={filteredTotals.opening} currency={currency} strong /></div>
                <div><small>مدين</small><Amount cents={filteredTotals.debit} currency={currency} strong /></div>
                <div><small>دائن</small><Amount cents={filteredTotals.credit} currency={currency} strong /></div>
                <div className={styles.summaryNet}><small>رصيد الحسابات الظاهرة</small><Amount cents={filteredTotals.balance} currency={currency} strong /></div>
              </div>
            </section>{accounts.length === 0 && <div className={styles.empty}><Search size={26} /><h3>لا توجد حسابات مطابقة</h3><p>جرّب تغيير حالة العميل أو كلمات البحث.</p></div>}</>}
        </section>
      </> : <>
        <div className={styles.accountNavigation}><button disabled={busy} onClick={() => setClientId(null)}><ArrowRight size={16} />كل حسابات العملاء</button><label>انتقال إلى حساب<select aria-label="اختيار حساب العميل" value={clientId || ""} disabled={busy} onChange={event => openAccount(Number(event.target.value))}>{state.accounts.map(account => <option key={account.clientId} value={account.clientId}>{account.name}</option>)}</select></label></div>
        <section className={styles.clientCard}><div className={styles.clientHeading}><div><span className={`${styles.statusBadge} ${styles[selected.status]}`}>{statusLabels[selected.status]}</span><h3>{selected.name}</h3><p>{agencyName(selected.agencyKey)}{selected.activity ? ` · ${selected.activity}` : ""}</p></div><button disabled={busy} onClick={() => editProfile(selected)}><Pencil size={15} />تعديل بيانات الحساب</button></div><div className={styles.profileGrid}><div><small>الاشتراك الشهري</small><Amount cents={selected.monthlyFeeCents} currency="EGP" strong /></div><div><small>موعد السداد</small><strong>{selected.paymentSchedule || "غير محدد"}</strong></div><div><small>تاريخ البدء</small><strong>{selected.startDate || "غير مسجل"}</strong></div><div><small>حالة العقد</small><strong>{selected.contractStatus || "غير محددة"}</strong></div><div><small>مرحلة العلاقة</small><strong>{selected.relationshipStage || "غير محددة"}</strong></div><div><small>الخطة السنوية</small><Amount cents={selected.annualPlanCents} currency="EGP" /></div></div>{selected.notes && <p className={styles.clientNote}>{selected.notes}</p>}</section>
        <section className={`${styles.stats} ${styles.accountStats}`} dir={detailTab === "statement" ? "ltr" : "rtl"} aria-label={detailTab === "statement" ? "Client account balances" : "أرصدة حساب العميل"}><article><span>{detailTab === "statement" ? "Opening Balance" : "رصيد بداية الفترة"}</span><Amount cents={selected.openingCents} currency={currency} strong /><button className={styles.smallButton} disabled={busy} onClick={editOpening}><Pencil size={13} />الرصيد الافتتاحي</button></article><article><span>{detailTab === "statement" ? "Period Debit" : "مدين خلال الفترة"}</span><Amount cents={selected.debitCents} currency={currency} strong /><small>{detailTab === "statement" ? statementPeriodLabel : periodLabel}</small></article><article><span>{detailTab === "statement" ? "Period Credit" : "دائن خلال الفترة"}</span><Amount cents={selected.creditCents} currency={currency} strong /><small>{detailTab === "statement" ? statementPeriodLabel : periodLabel}</small></article><article className={styles.balanceStat} data-balance={selected.balanceCents > 0 ? "due" : selected.balanceCents < 0 ? "credit" : "settled"}><span>{detailTab === "statement" ? "Closing Balance" : "رصيد نهاية الفترة"}</span><Amount cents={selected.balanceCents} currency={currency} strong /><small>{selected.balanceCents > 0 ? "مستحق على العميل" : selected.balanceCents < 0 ? "رصيد لصالح العميل" : "الحساب متعادل"}</small></article></section>
        <section className={styles.panel}><div className={styles.panelTabs}><button className={detailTab === "statement" ? styles.activeTab : ""} onClick={() => setDetailTab("statement")}><History size={16} />Account Statement<span>{state.entries.length}</span></button><button className={detailTab === "invoices" ? styles.activeTab : ""} onClick={() => setDetailTab("invoices")}><FileText size={16} />الفواتير<span>{state.invoices.length}</span></button><button className={detailTab === "plans" ? styles.activeTab : ""} onClick={() => setDetailTab("plans")}><CalendarDays size={16} />الخطة الشهرية</button></div>
          {detailTab === "statement" ? <div className={styles.statementSurface} dir="ltr"><div className={styles.sectionHeading}><div><small>CLIENT STATEMENT · {currency}</small><h3>Transactions · <bdi>{selected.name}</bdi></h3><p>{statementPeriodLabel} · Running balance includes all transactions, even when filtered.</p></div><div className={styles.actions} dir="rtl">{onOpenTreasury && <button className={styles.primary} onClick={onOpenTreasury}><Wallet size={16} />تسجيل سداد في الخزنة</button>}<button disabled={busy} onClick={() => startTransaction()}><Plus size={16} />إضافة حركة</button><FinanceExportButton label="تصدير الكشف" disabled={busy || loading} getReport={() => clientStatementReport(selected, entries, { year, periodLabel: statementPeriodLabel, currency, filterLabel: statementFilterLabel })} onSuccess={showToast} /></div></div>
            <div className={styles.filters} dir="rtl"><label className={styles.search}><Search size={16} /><input aria-label="بحث في كشف الحساب" value={entrySearch} onChange={event => setEntrySearch(event.target.value)} placeholder="ابحث بالبيان، التصنيف أو المرجع…" /></label><MultiSelectFilter label="مصدر حركة الحساب" ariaLabel="مصدر حركة الحساب" value={entrySource} onChange={setEntrySource} allLabel="كل المصادر" options={entrySources.map(([value, label]) => ({value, label: label || value}))} /><MultiSelectFilter label="تصنيف حركة الحساب" ariaLabel="تصنيف حركة الحساب" value={entryCategory} onChange={setEntryCategory} allLabel="كل التصنيفات" options={entryCategories.map(value => ({value, label:value}))} /></div>
            {selected.undatedCount > 0 && <p className={styles.notice} dir="rtl"><Info size={17} /><span>يوجد {selected.undatedCount} حركة بتاريخ غير مسجل في الشيت. تظهر عند اختيار السنة كاملة ولا تُنسب إلى شهر بعينه. قيمها محفوظة ويمكن تصحيح التاريخ من تعديل الحركة.</span></p>}
            <div className={styles.resultCaption}><span><strong>{entries.length}</strong> of {state.entries.length} transactions shown</span><span>Positive debit increases the amount due; positive credit reduces it. Negative amounts reverse the effect.</span></div>
            <div className={styles.tableScroll} tabIndex={0} role="region" aria-label="Client account statement, scroll horizontally to see all columns"><table className={styles.statementTable}><thead><tr><th>Date</th><th>Category / Source</th><th>Description</th><th>Reference / Payment Method</th><th>Debit</th><th>Credit</th><th>Running Balance</th><th>Actions</th></tr></thead><tbody>{entries.map(entry => <tr key={entry.key} className={entry.isOpening ? styles.openingRow : ""}><td>{entry.date ? <bdi>{entry.date}</bdi> : <span className={styles.undated}>غير مسجل في الشيت</span>}</td><td><strong dir="auto">{entry.isOpening ? "رصيد افتتاحي" : entry.category || "—"}</strong><span className={styles.sourceBadge} dir="auto">{entry.sourceLabel}</span></td><td><strong dir="auto">{entry.description || "—"}</strong>{entry.author && <small dir="auto">{entry.author}</small>}{entry.sourceSheet && <small dir="auto">{entry.sourceSheet}{entry.sourceRow ? ` · صف ${entry.sourceRow}` : ""}</small>}</td><td><bdi>{entry.reference || "—"}</bdi>{entry.paymentMethod && <small dir="auto">{entry.paymentMethod}</small>}</td><td>{entry.isOpening ? "—" : <Amount cents={entry.debitCents} />}</td><td>{entry.isOpening ? "—" : <Amount cents={entry.creditCents} />}</td><td><Amount cents={entry.balanceCents} strong /></td><td><div className={styles.rowActions} dir="rtl">{entry.documentId && onOpenInvoice && <button type="button" className={styles.sourceEditButton} title="تعديل الفاتورة الأصلية" aria-label={`تعديل الفاتورة ${entry.description}`} disabled={busy} onClick={() => onOpenInvoice(entry.documentId!)}><FileText size={15} /><span>تعديل الفاتورة</span></button>}{entry.treasuryEntryId && <button type="button" className={styles.sourceEditButton} title="تعديل كل بيانات الحركة في الخزنة وكشف الحساب" aria-label={`تعديل حركة الخزنة ${entry.description || entry.category}`} disabled={busy} onClick={() => { setError(""); setTreasuryEntry(entry); }}><Pencil size={15} /><span>تعديل الحركة</span></button>}{entry.editable && !entry.treasuryEntryId && <><button aria-label={`تعديل حركة ${entry.description || entry.category}`} disabled={busy} onClick={() => editEntry(entry)}><Pencil size={15} /></button><button aria-label={`حذف حركة ${entry.description || entry.category}`} className={styles.dangerButton} disabled={busy} onClick={() => void deleteEntry(entry)}><Trash2 size={15} /></button></>}{!entry.editable && !entry.treasuryEntryId && entry.descriptionEditable && ["invoice", "transaction"].includes(entry.source) && <button type="button" className={styles.renameEntryButton} title="تعديل الاسم والتصنيف في كشف الحساب" aria-label={`تعديل بيانات الحركة ${entry.description || entry.category}`} disabled={busy} onClick={() => editDescription(entry)}><Pencil size={15} /><span>بيانات الحركة</span></button>}{!entry.editable && !entry.treasuryEntryId && !entry.descriptionEditable && !entry.documentId && <small>من المصدر</small>}</div></td></tr>)}</tbody><tfoot><tr className={styles.filteredTotalRow}><th colSpan={4} scope="row">Visible Transactions Total · {entryTotals.count} transactions · {currency}<small>Excluding opening balance</small></th><td><Amount cents={entryTotals.debitCents} strong /></td><td><Amount cents={entryTotals.creditCents} strong /></td><td><small>Net Movement</small><Amount cents={entryTotals.netCents} strong /></td><td /></tr><tr className={styles.fullPeriodRow}><th colSpan={6} scope="row">Closing Balance · {statementPeriodLabel}</th><td><Amount cents={selected.balanceCents} strong /></td><td /></tr></tfoot></table></div>
            <section className={styles.filteredSummary} aria-label="Visible statement transaction totals">
              <header><strong>Visible Transactions Total</strong><small>{entryTotals.count} transactions · Excluding opening balance</small></header>
              <div className={styles.summaryFigures}>
                <div><small>Debit</small><Amount cents={entryTotals.debitCents} currency={currency} strong /></div>
                <div><small>Credit</small><Amount cents={entryTotals.creditCents} currency={currency} strong /></div>
                <div className={styles.summaryNet}><small>Net Movement · Debit − Credit</small><Amount cents={entryTotals.netCents} currency={currency} strong /></div>
              </div>
              <p>The net total covers visible transactions only. Closing balance includes all transactions and the opening balance.</p>
            </section>{entries.length === 0 && <div className={styles.empty}><FileText size={25} /><h3>No matching transactions</h3><p>Select the full year or adjust the statement filters.</p></div>}
          </div> : detailTab === "plans" ? planTable([selected]) : <><div className={styles.sectionHeading}><div><small>LINKED INVOICES</small><h3>فواتير العميل</h3><p>كل فواتير العميل عبر جميع التواريخ. استخدم Send To من All Data لإضافة الفاتورة إلى حساب العميل كمدين، مرة واحدة فقط.</p></div><FinanceExportButton label="تصدير الفواتير" disabled={busy || loading} getReport={() => clientInvoicesReport(selected, state.invoices)} onSuccess={showToast} /></div><div className={styles.invoiceList}>{state.invoices.map(invoice => <article key={invoice.id} className={styles.invoiceCard}><div><span className={styles.sourceBadge}>{invoice.excluded ? "مستبعدة من الحساب" : invoiceCountsAsDebit(invoice) ? "مسجلة في الحساب" : "لم تُرسل للحساب"}</span><h4>{invoice.code}</h4><small>{invoice.date} · {invoice.currency}</small></div><div><small>قيمة الفاتورة</small><Amount cents={invoice.totalCents} currency={invoice.currency} strong /><small>مسدد {money(invoice.paidCents)} · متبقٍ {money(invoice.remainingCents)}</small></div><p className={invoice.excluded ? styles.excludedNote : styles.invoiceNote}>{invoice.excluded ? "الشيت أساس الحساب، هذه الفاتورة غير مضافة مرة ثانية" : invoiceCountsAsDebit(invoice) ? "مضافة إلى حساب العميل" : "استخدم Send To من All Data لإضافتها كمدين"}</p><div className={styles.actions}>{onOpenInvoice && <button onClick={() => onOpenInvoice(invoice.id)}><FileText size={15} />فتح الفاتورة</button>}{state.canManageInvoicePosting && <button disabled={busy} onClick={() => void toggleInvoice(invoice)}>{invoice.excluded ? "إضافة للحساب يدويًا" : "استبعاد من الحساب"}</button>}</div></article>)}</div>{state.invoices.length === 0 && <div className={styles.empty}><FileText size={25} /><h3>لا توجد فواتير مرتبطة بهذا العميل</h3></div>}</>}
        </section>
      </>}
      {state.importInfo && <details className={styles.importInfo}><summary><Info size={16} />مصدر الأرصدة وملاحظات المطابقة<span>{state.importInfo.clients} عميل · {state.importInfo.rows} حركة</span></summary><div><p>تم استيراد الأرصدة من {state.importInfo.sourceFile}. عدد الفواتير القديمة المستبعدة من الحساب: {state.importInfo.excludedInvoices}.</p>{state.importInfo.notes.map((note, index) => <p key={index}>{note}</p>)}</div></details>}
    </>}

    {treasuryEntry?.treasuryEntryId && <LedgerTreasuryEditor clientOptions={state?.accounts.map(account => ({id: account.clientId, name: account.name}))} transactionId={treasuryEntry.id} clientId={treasuryEntry.clientId} treasuryEntryId={treasuryEntry.treasuryEntryId} onClose={() => setTreasuryEntry(null)} onSaved={() => { setTreasuryEntry(null); setReload(value => value + 1); showToast("تم تعديل الحركة في الخزنة وتحديث كشف حساب العميل."); }} />}

    {descriptionDraft && <LedgerDialog title="تعديل بيانات الحركة" subtitle={selected?.name} busy={busy} onClose={() => { setDescriptionDraft(null); setDescriptionConflict(false); setError(""); }}>
      <form className={`${styles.form} ${styles.descriptionForm}`} onSubmit={event => { event.preventDefault(); void saveDescription(); }}>
        {feedback}
        <div className={styles.descriptionSource}><span>{descriptionDraft.entry.source === "invoice" ? <FileText size={20} /> : <Wallet size={20} />}</span><div><small>{descriptionDraft.entry.source === "invoice" ? "فاتورة مرتبطة بالحساب" : "حركة مرتبطة بالحساب"}</small><strong>{descriptionDraft.entry.reference || descriptionDraft.entry.defaultDescription || descriptionDraft.entry.description || "حركة حساب"}</strong><p>عدّل الاسم والتصنيف الظاهرين في كشف الحساب. مصدر الحركة وقيمتها المالية يظلان كما هما.</p></div></div>
        {descriptionConflict && <div className={styles.descriptionConflict}><span>الاسم والتصنيف اللذان كتبتهما محفوظان. حمّل أحدث بيانات الحركة قبل المتابعة.</span><button type="button" disabled={busy} onClick={() => void refreshDescriptionEntry()}><RefreshCw size={15} />تحديث بيانات الحركة</button></div>}
        <fieldset className={styles.formGrid} disabled={busy}>
          <label className={styles.wide}>اسم الحركة<textarea autoFocus required={descriptionDraft.descriptionMode === "custom"} rows={3} maxLength={2000} value={descriptionDraft.description} onChange={event => setDescriptionDraft({ ...descriptionDraft, description: event.target.value, descriptionMode: "custom" })} placeholder="مثال: رسوم إدارة حساب شهر يناير" /></label>
          <div className={`${styles.wide} ${styles.entryFieldMeta}`}><small>{descriptionDraft.descriptionMode === "default" ? "الاسم تلقائي ويتحدّث من مصدر الحركة." : "اسم مخصص لهذه الحركة في كشف الحساب."}</small><button type="button" disabled={descriptionDraft.descriptionMode === "default" || descriptionConflict} onClick={() => setDescriptionDraft({ ...descriptionDraft, description: descriptionDraft.entry.defaultDescription ?? "", descriptionMode: "default" })}><RefreshCw size={13} />استعادة الاسم التلقائي</button></div>
          <label className={styles.wide}>التصنيف / المصدر في كشف الحساب<input required={descriptionDraft.categoryMode === "custom"} maxLength={200} value={descriptionDraft.category} onChange={event => setDescriptionDraft({ ...descriptionDraft, category: event.target.value, categoryMode: "custom" })} placeholder="مثال: اشتراك شهري أو تصوير" /></label>
          <div className={`${styles.wide} ${styles.entryFieldMeta}`}><small>التصنيف التلقائي: <strong>{descriptionDraft.entry.defaultCategory || "—"}</strong>{descriptionDraft.categoryMode === "default" ? " · مستخدم حاليًا" : ""}</small><button type="button" disabled={descriptionDraft.categoryMode === "default" || descriptionConflict} onClick={() => setDescriptionDraft({ ...descriptionDraft, category: descriptionDraft.entry.defaultCategory ?? "", categoryMode: "default" })}><RefreshCw size={13} />استعادة التصنيف التلقائي</button></div>
        </fieldset>
        <div className={styles.descriptionOriginal}><span>الاسم الحالي المسجّل</span><strong>{descriptionDraft.entry.description || "—"}</strong><span>الاسم التلقائي</span><p>{descriptionDraft.entry.defaultDescription || "—"}</p><span>المصدر الأصلي</span><strong>{descriptionDraft.entry.sourceLabel}</strong></div>
        <footer className={`${styles.formFooter} ${styles.descriptionFooter}`}>
          <div><button type="button" disabled={busy} onClick={() => { setDescriptionDraft(null); setDescriptionConflict(false); setError(""); }}>إلغاء</button><button className={styles.primary} disabled={busy || descriptionConflict || (descriptionDraft.descriptionMode === "custom" && !descriptionDraft.description.trim()) || (descriptionDraft.categoryMode === "custom" && !descriptionDraft.category.trim())}>{busy ? "جاري الحفظ…" : "حفظ التعديلات"}</button></div>
        </footer>
      </form>
    </LedgerDialog>}

    {profile && <LedgerDialog title="تعديل بيانات الحساب" subtitle={profile.name} busy={busy} onClose={() => setProfile(null)}><form className={styles.form} onSubmit={async event => { event.preventDefault(); if (await send({ action: "saveProfile", clientId: profile.clientId, version: profile.profileVersion, expectedDirectoryVersion: profile.directoryVersion ?? 0, agencyKey: profile.agencyKey, status: profile.status, activity: profile.activity, startDate: profile.startDate, paymentSchedule: profile.paymentSchedule, monthlyFeeCents: Math.round(Number(profile.monthlyFee) * 100), contractStatus: profile.contractStatus, relationshipStage: profile.relationshipStage, notes: profile.notes })) { setProfile(null); showToast("تم تحديث بيانات الحساب."); } }}>{feedback}<fieldset disabled={busy} className={styles.formGrid}><label>الشركة<select value={profile.agencyKey} onChange={event => setProfile({ ...profile, agencyKey: event.target.value })}><option value="fmg">FMG Agency</option><option value="digital_empire">The Digital Empire</option>{!["fmg", "digital_empire"].includes(profile.agencyKey) && <option value={profile.agencyKey}>{profile.agencyKey}</option>}</select></label><label>حالة العميل<select value={profile.status} onChange={event => setProfile({ ...profile, status: event.target.value as LedgerClientStatus })}>{Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><label>النشاط<input value={profile.activity} maxLength={200} onChange={event => setProfile({ ...profile, activity: event.target.value })} /></label><label>تاريخ البدء<input type="date" value={profile.startDate} onChange={event => setProfile({ ...profile, startDate: event.target.value })} /></label><label>الاشتراك الشهري · EGP<input type="number" required min="0" step="0.01" value={profile.monthlyFee} onChange={event => setProfile({ ...profile, monthlyFee: event.target.value })} /></label><label>موعد / نظام السداد<input value={profile.paymentSchedule} maxLength={300} placeholder="25th of every month" onChange={event => setProfile({ ...profile, paymentSchedule: event.target.value })} /><small className={styles.scheduleInputHelp}>مثال: يوم 25 من كل شهر. يوم 25 مقدم للشهر التالي؛ المواعيد غير الواضحة تظهر في مجموعة منفصلة.</small></label><label>حالة العقد<input value={profile.contractStatus} maxLength={100} onChange={event => setProfile({ ...profile, contractStatus: event.target.value })} /></label><label>مرحلة العلاقة<input value={profile.relationshipStage} maxLength={200} onChange={event => setProfile({ ...profile, relationshipStage: event.target.value })} /></label><label className={styles.wide}>ملاحظات<textarea rows={3} value={profile.notes} maxLength={5000} onChange={event => setProfile({ ...profile, notes: event.target.value })} /></label></fieldset><FormFooter busy={busy} onClose={() => setProfile(null)} /></form></LedgerDialog>}

    {transaction && <LedgerDialog title={transaction.id ? "تعديل حركة الحساب" : "إضافة حركة للحساب"} subtitle={selected?.name} busy={busy} onClose={() => setTransaction(null)}><form className={styles.form} onSubmit={async event => { event.preventDefault(); const amountCents = parseAmountCents(transaction.amount, transaction.amountSign); if (amountCents === null) { setError("أدخل مبلغًا أكبر من صفر بحد أقصى رقمين بعد العلامة العشرية ومليار جنيه، واختَر موجب أو سالب بجانبه."); return; } if (await send({ action: "saveTransaction", id: transaction.id, version: transaction.version, requestId: transaction.requestId, clientId: transaction.clientId, documentId: transaction.type !== "charge" && transaction.documentId ? Number(transaction.documentId) : null, type: transaction.type, amountCents, currency: transaction.currency, date: transaction.date, category: transaction.category, description: transaction.description, paymentMethod: transaction.paymentMethod, reference: transaction.reference })) { setTransaction(null); showToast("تم حفظ الحركة وتحديث الحساب."); } }}>{feedback}<p className={styles.formHint}>هذه حركة في حساب العميل فقط. لتسجيل سداد في الخزنة والحساب معًا، استخدم «تسجيل سداد في الخزنة».</p><fieldset disabled={busy} className={styles.formGrid}><label>نوع الحركة<select value={transaction.type} onChange={event => setTransaction({ ...transaction, type: event.target.value as TransactionDraft["type"], documentId: event.target.value === "charge" ? "" : transaction.documentId })}>{Object.entries(transactionLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><SignedAmountField label={"المبلغ · " + transaction.currency} value={transaction.amount} sign={transaction.amountSign} onChange={(amount, amountSign) => setTransaction({ ...transaction, amount, amountSign })} positiveHint={transaction.type === "payment" || transaction.type === "credit" ? "قيمة موجبة في الدائن تقلّل المستحق على العميل." : "قيمة موجبة في المدين تزيد المستحق على العميل."} negativeHint={transaction.type === "payment" || transaction.type === "credit" ? "قيمة سالبة في الدائن تعكس السداد أو الخصم، وتزيد المستحق على العميل." : "قيمة سالبة في المدين تقلّل المستحق على العميل."} /><label>التاريخ<input type="date" required value={transaction.date} onChange={event => setTransaction({ ...transaction, date: event.target.value })} /></label><label>التصنيف / المصدر في كشف الحساب<input required maxLength={200} value={transaction.category} onChange={event => setTransaction({ ...transaction, category: event.target.value })} placeholder="تصوير، اشتراك، تسوية…" /></label><label className={styles.wide}>البيان<input required maxLength={2000} value={transaction.description} onChange={event => setTransaction({ ...transaction, description: event.target.value })} /></label><label>طريقة السداد<input maxLength={100} value={transaction.paymentMethod} onChange={event => setTransaction({ ...transaction, paymentMethod: event.target.value })} placeholder="InstaPay، نقدي، تحويل بنكي…" /></label><label>المرجع<input maxLength={300} value={transaction.reference} onChange={event => setTransaction({ ...transaction, reference: event.target.value })} /></label><label className={styles.wide}>ربط بفاتورة <small>اختياري</small><select disabled={transaction.type === "charge"} value={transaction.documentId} onChange={event => setTransaction({ ...transaction, documentId: event.target.value })}><option value="">حركة عامة على الحساب</option>{state?.invoices.filter(invoice => invoice.currency === transaction.currency && ["Sent", "Approved", "Paid", "Partially paid"].includes(invoice.status)).map(invoice => <option key={invoice.id} value={invoice.id}>{invoice.code} · {money(invoice.totalCents)} {invoice.currency}</option>)}</select></label></fieldset><FormFooter busy={busy} onClose={() => setTransaction(null)} /></form></LedgerDialog>}

    {history && <LedgerDialog title="تعديل حركة مستوردة" subtitle={selected?.name} busy={busy} onClose={() => setHistory(null)}><form className={styles.form} onSubmit={async event => { event.preventDefault(); const debitCents = parseAmountCents(history.debit, history.debitSign, true), creditCents = parseAmountCents(history.credit, history.creditSign, true); if (debitCents === null || creditCents === null) { setError("راجع المدين والدائن: المبلغ بحد أقصى رقمين بعد العلامة العشرية ومليار جنيه، مع اختيار الإشارة. الصفر مسموح."); return; } if (await send({ action: "saveHistory", id: history.entry.id, version: history.entry.version, clientId: history.entry.clientId, date: history.date, category: history.category, description: history.description, debitCents, creditCents, reference: history.reference, paymentMethod: history.paymentMethod, isOpening: history.isOpening })) { setHistory(null); showToast("تم تحديث الحركة المستوردة."); } }}>{feedback}<p className={styles.formHint}>القيم السالبة والصفرية محفوظة كما وردت في الشيت. أدخل أي تصحيح بنفس إشارة القيمة الصحيحة.</p><fieldset disabled={busy} className={styles.formGrid}><label>التاريخ {!history.entry.date && <small>غير مسجل في الشيت · يمكن تركه فارغًا</small>}<input type="date" required={Boolean(history.entry.date)} value={history.date} onChange={event => setHistory({ ...history, date: event.target.value })} /></label><label>التصنيف / المصدر في كشف الحساب<input maxLength={200} value={history.category} onChange={event => setHistory({ ...history, category: event.target.value })} /></label><SignedAmountField label={"مدين · " + history.entry.currency} value={history.debit} sign={history.debitSign} allowZero onChange={(debit, debitSign) => setHistory({ ...history, debit, debitSign })} positiveHint="المدين الموجب يزيد المستحق على العميل." negativeHint="المدين السالب يقلّل المستحق على العميل." /><SignedAmountField label={"دائن · " + history.entry.currency} value={history.credit} sign={history.creditSign} allowZero onChange={(credit, creditSign) => setHistory({ ...history, credit, creditSign })} positiveHint="الدائن الموجب يقلّل المستحق على العميل." negativeHint="الدائن السالب يزيد المستحق على العميل." /><label className={styles.wide}>البيان<textarea rows={3} maxLength={2000} value={history.description} onChange={event => setHistory({ ...history, description: event.target.value })} /></label><label>المرجع<input value={history.reference} maxLength={300} onChange={event => setHistory({ ...history, reference: event.target.value })} /></label><label>طريقة السداد<input value={history.paymentMethod} maxLength={100} onChange={event => setHistory({ ...history, paymentMethod: event.target.value })} /></label><label className={styles.checkLabel}><input type="checkbox" checked={history.isOpening} onChange={event => setHistory({ ...history, isOpening: event.target.checked })} />رصيد افتتاحي</label></fieldset><FormFooter busy={busy} onClose={() => setHistory(null)} /></form></LedgerDialog>}

    {opening && <LedgerDialog title={opening.existing ? "تعديل الرصيد الافتتاحي" : "إضافة رصيد افتتاحي"} subtitle={selected?.name} busy={busy} onClose={() => setOpening(null)}><form className={styles.form} onSubmit={async event => { event.preventDefault(); const amountCents = parseAmountCents(opening.amount, opening.amountSign, true); if (amountCents === null) { setError("أدخل رصيدًا صحيحًا بحد أقصى رقمين بعد العلامة العشرية ومليار جنيه، مع اختيار الإشارة. الصفر مسموح."); return; } if (await send({ action: "saveOpening", clientId: opening.clientId, currency: opening.currency, date: opening.date, amountCents, version: opening.version })) { setOpening(null); showToast("تم تحديث الرصيد الافتتاحي."); } }}>{feedback}<p className={styles.formHint}>رصيد بداية السنة، ويُرحّل تلقائيًا عند عدم تحديد رصيد جديد. الموجب مستحق على العميل، والسالب رصيد لصالحه. التعديل هنا يحدد الرصيد الافتتاحي الكامل للسنة.</p><fieldset disabled={busy} className={styles.formGrid}><label>التاريخ<input required readOnly type="date" value={opening.date} /></label><SignedAmountField label={"الرصيد · " + opening.currency} value={opening.amount} sign={opening.amountSign} allowZero onChange={(amount, amountSign) => setOpening({ ...opening, amount, amountSign })} positiveHint="رصيد موجب: مبلغ مستحق على العميل." negativeHint="رصيد سالب: مبلغ لصالح العميل." /></fieldset><FormFooter busy={busy} onClose={() => setOpening(null)} /></form></LedgerDialog>}

    {plan && <LedgerDialog title={`${plan.version ? "تعديل" : "إضافة"} خطة ${months[plan.month - 1]} ${plan.year}`} subtitle={state?.accounts.find(account => account.clientId === plan.clientId)?.name} busy={busy} onClose={() => setPlan(null)}><form className={styles.form} onSubmit={async event => { event.preventDefault(); if (await send({ action: "savePlan", clientId: plan.clientId, year: plan.year, month: plan.month, amountCents: Math.round(Number(plan.amount) * 100), status: plan.status, notes: plan.notes, version: plan.version })) { setPlan(null); showToast("تم حفظ الخطة الشهرية."); } }}>{feedback}<p className={styles.formHint}>قيمة الخطة بالجنيه المصري، ولا تتحول إلى مديونية تلقائيًا.</p><fieldset disabled={busy} className={styles.formGrid}><label>قيمة الشهر · EGP<input type="number" required min="0" step="0.01" value={plan.amount} onChange={event => setPlan({ ...plan, amount: event.target.value })} /></label><label>الحالة<select value={plan.status} onChange={event => setPlan({ ...plan, status: event.target.value as ClientLedgerPlan["status"] })}>{Object.entries(planLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><label className={styles.wide}>ملاحظات<textarea rows={3} value={plan.notes} maxLength={2000} onChange={event => setPlan({ ...plan, notes: event.target.value })} /></label></fieldset>{plan.version && <button type="button" className={styles.dangerButton} disabled={busy} onClick={async () => { if (!window.confirm(`حذف خطة ${months[plan.month - 1]} ${plan.year}؟`)) return; if (await send({ action: "deletePlan", clientId: plan.clientId, year: plan.year, month: plan.month, version: plan.version })) { setPlan(null); showToast("تم حذف خطة الشهر."); } }}><Trash2 size={15} />حذف خطة الشهر</button>}<FormFooter busy={busy} onClose={() => setPlan(null)} /></form></LedgerDialog>}
  </div>;
}

function FormFooter({ busy, onClose }: { busy: boolean; onClose: () => void }) {
  return <footer className={styles.formFooter}><button type="button" disabled={busy} onClick={onClose}>إلغاء</button><button className={styles.primary} disabled={busy}>{busy ? <><LoaderCircle className={styles.spin} size={16} />جاري الحفظ…</> : <><CheckCircle2 size={16} />حفظ التعديلات</>}</button></footer>;
}

"use client";
import {mediaBundleGroups} from '../lib/media-bundles';
import {DocumentTablePreview} from "./DocumentTablePreview";
import {DocumentItemsEditor} from "./DocumentItemsEditor";
import {hasOwnQuotationAccess} from "../lib/permissions";
import {AccountViewBanner} from "./AccountViewBanner";
import {filteredDocumentTotals} from "../lib/document-totals";
import {matchesFilter} from "../lib/filters";
import {MultiSelectFilter} from "./MultiSelectFilter";
import {AuthScreen} from "./AuthScreen";
import { ManualRequestsPanel } from "./ManualRequestsPanel";
import { TrashPanel } from "./TrashPanel";

import { zodResolver } from "@hookform/resolvers/zod";
import {
  ArrowLeft,
  Building2,
  CalendarRange,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleDollarSign,
  ClipboardList,
  Clock3,
  Download,
  Eye,
  EyeOff,
  FileCheck2,
  FilePenLine,
  FilePlus2,
  FileText,
  FolderKanban,
  LayoutDashboard,
  House,
  LogOut,
  Menu,
  Moon,
  Pencil,
  Plus,
  Printer,
  ReceiptText,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Sun,
  Tag,
  Trash2,
  TrendingUp,
  UserRound,
  UsersRound,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { WorkspaceTabBar } from "./WorkspaceTabBar";
import { WorkspacePane, captureWorkspaceScroll } from "./WorkspacePane";
import { AttendanceWorkspace } from "./AttendanceWorkspace";
import { initialWorkspaceTabs, openWorkspaceTab, selectWorkspaceTab, closeWorkspaceTab, backWorkspaceTab, restrictWorkspaceTabs, type WorkspaceView as View, type WorkspaceTab } from "../lib/workspace-tabs";
import { useForm } from "react-hook-form";
import Image from "next/image";
import { z } from "zod";
import { generateDocumentPdf, pdfDataUri, savePdf } from "../lib/pdf";
import { formatDocumentDate, maskDocumentDate, parseDocumentDate } from "../lib/document-date";
import { canAccess, type AccessPermission } from "../lib/permissions";
import type { AppState, Category, Client, CompanyKey, DocumentDraft, DocumentRecord, HrState, LineItem, NotificationTargetView, QuotationCatalogItem, Settings } from "../types";
import { AccessPanel } from "./AccessPanel";
import { ClientPortalAdmin, ClientPortalShell } from "./ClientPortalPanel";
import { EmployeesPanel, type HrMutation } from "./HrPanels";
import { LoginCredentialsPanel } from "./LoginCredentialsPanel";
import { NotificationCenter } from "./NotificationCenter";
import { RequestsPanel } from "./RequestsPanel";
import { TasksPanel } from "./TasksPanel";
import { ProductionDirectoryPanel } from "./ProductionDirectoryPanel";
import { CrewLedgerPanel } from "./CrewLedgerPanel";
import { InvoiceSendAction } from "./InvoiceSendAction";
import { documentArchiveState, documentArchiveFilters } from "../lib/document-archive";
import { DocumentPdfPreview } from "./DocumentPdfPreview";
import { ReadingSize } from "./ReadingSize";
import { TreasuryPanel } from "./TreasuryPanel";
import { ClientLedgerPanel } from "./ClientLedgerPanel";
import { AUTO_RELOAD_EVENT, saveReloadView, takeReloadView } from "../lib/auto-reload-resume";
import { WorkOrderPanel } from "./WorkOrderPanel";
import { clientTrialDates, inferClientType } from "../lib/client-engagement";
import { parseClientPaymentDay } from "../lib/client-payment-schedule";
import clientDirectoryStyles from "./ClientDirectory.module.css";

type Mutation = (body: Record<string, unknown>) => Promise<AppState>;
const companyNames: Record<CompanyKey, string> = { fmg: "FMG Agency", digital_empire: "The Digital Empire" };
type AuthState = {
  preview?: boolean;
  checking: boolean;
  authenticated: boolean;
  setupRequired: boolean;
  userId: number;
  username: string;
  displayName: string;
  roleLabel: string;
  isAdmin: boolean;
  permissions: AccessPermission[];
  employeeId: number | null;
  clientId: number | null;
};

const signedOutAuth: AuthState = {
  checking: false,
  authenticated: false,
  setupRequired: false,
  userId: 0,
  username: "",
  displayName: "",
  roleLabel: "",
  isAdmin: false,
  permissions: [],
  employeeId: null,
  clientId: null,
};

type AuthPayload = Partial<Omit<AuthState, "checking">> & { error?: string };

function authFromPayload(payload: AuthPayload): AuthState {
  return {
    preview: Boolean(payload.preview),
    checking: false,
    authenticated: Boolean(payload.authenticated),
    setupRequired: Boolean(payload.setupRequired),
    userId: Number(payload.userId ?? 0),
    username: payload.username ?? "",
    displayName: payload.displayName ?? payload.username ?? "",
    roleLabel: payload.roleLabel ?? "Team Member",
    isAdmin: Boolean(payload.isAdmin),
    permissions: Array.isArray(payload.permissions) ? payload.permissions : [],
    employeeId: payload.employeeId === null || payload.employeeId === undefined ? null : Number(payload.employeeId),
    clientId: payload.clientId === null || payload.clientId === undefined ? null : Number(payload.clientId),
  };
}

const clientSchema = z.object({
  name: z.string().trim().min(1, "Brand name is required"),
  companyName: z.string().trim(),
  ownerName: z.string().trim(),
  phone: z.string().trim(),
  email: z.union([z.string().trim().email("Enter a valid email"), z.literal("")]),
  address: z.string().trim(),
  notes: z.string().trim(),
  agencyKey: z.enum(["fmg", "digital_empire"]),
  lifecycleStatus: z.enum(["active", "inactive", "hold", "shoot", "prospect"]),
  activity: z.string().trim(),
  startDate: z.string(),
  paymentSchedule: z.string().trim(),
  monthlyFee: z.number().min(0),
  contractStatus: z.enum(["contract", "no_contract", "not_set"]),
  relationshipStage: z.enum(["new", "old", ""]),
  clientType: z.enum(["retainer", "project"]),
  postTrialMonthlyFee: z.number().finite().min(0).nullable(),
  trialEnabled: z.boolean(),
}).superRefine((values, context) => {
  if (!values.ownerName) context.addIssue({ code: "custom", path: ["ownerName"], message: "Owner name is required" });
  if (!values.phone) context.addIssue({ code: "custom", path: ["phone"], message: "Owner phone is required" });
  if (values.clientType === "retainer" && values.trialEnabled) {
    if (!clientTrialDates(values.startDate)) context.addIssue({ code: "custom", path: ["startDate"], message: "Choose a valid trial start date" });
    if (parseClientPaymentDay(values.paymentSchedule) === null) context.addIssue({ code: "custom", path: ["paymentSchedule"], message: "Choose the monthly payment day" });
    if (values.postTrialMonthlyFee === null) context.addIssue({ code: "custom", path: ["postTrialMonthlyFee"], message: "Enter the monthly fee after the trial" });
  }
});

const categorySchema = z.object({
  name: z.string().trim().min(1, "Category name is required"),
  prefix: z.string().trim().min(1, "Prefix is required").max(6).regex(/^[A-Za-z0-9]+$/, "Use letters and numbers only"),
  footerText1: z.string().trim(),
  footerText2: z.string().trim(),
});

type ClientInput = z.infer<typeof clientSchema>;
type CategoryInput = z.infer<typeof categorySchema>;

const emptyState: AppState = {
  clients: [],
  categories: [],
  documents: [],
  quotationCatalog: [],
  settings: {
    id: 1,
    agencyName: "FMG Agency",
    defaultCurrency: "EGP",
    preparedBy: "Finance Department",
    defaultPaymentTerms: "50% advance payment • 50% upon completion",
    defaultTax: 0,
    phone: "",
    email: "",
    address: "",
    updatedAt: "",
  },
};

function currentPayrollMonth() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit" }).format(new Date());
}

const emptyHrState: HrState = {
  month: currentPayrollMonth(),
  employees: [],
  attendance: [],
  imports: [],
  adjustments: [],
  payroll: [],
  policy: {
    id: 1, policyVersion: 2, currency: "EGP", salaryDivisor: 30, workdayMinutes: 480, workdayStartsAt: "11:00", freeArrivalUntil: "11:05",
    minorLateUntil: "11:15", quarterDayUntil: "11:45", workdayEndsAt: "19:00", overtimeStartsAt: "19:15",
    overtimeApprovalAfter: "22:00", overtimeArrivalCutoff: "11:30", minutePenaltyMultiplier: 4, overtimeMultiplier: 2,
    earlyOvertimeMultiplier: 2.5,
    fridayMultiplier: 2, earlyLeaveDayMultiplier: 0.5, unpaidLeaveDayMultiplier: 1,
    urgentLeaveDeadline: "12:00", urgentLeaveYearLimit: 12, sickReportAfterDays: 2,
    resortLeaveDays: 7, resortNoticeDays: 14, normalLeaveNoticeDays: 2,
    absenceDeductionEnabled: false, absenceDayMultiplier: 1, updatedAt: "",
  },
};

const navItems: Array<{ id: View; label: string; eyebrow: string; icon: typeof LayoutDashboard; permission: AccessPermission | "users" }> = [
  { id: "finance-home", label: "Home", eyebrow: "Client balances & plans", icon: LayoutDashboard, permission: "finance" },
  { id: "client-ledger", label: "Client Accounts", eyebrow: "Statements & payments", icon: UsersRound, permission: "finance" },
  { id: "crew-ledger", label: "Talent Accounts", eyebrow: "Crew fees & payments", icon: Camera, permission: "finance" },
  { id: "treasury", label: "Treasury", eyebrow: "Income & expenses", icon: CircleDollarSign, permission: "finance" },
  { id: "home", label: "Home", eyebrow: "Your workspace", icon: House, permission: "dashboard" },
  { id: "dashboard", label: "Dashboard", eyebrow: "Overview", icon: LayoutDashboard, permission: "dashboard" },
  { id: "standard-tasks", label: "Standard Tasks", eyebrow: "Monthly plan calendar", icon: CalendarRange, permission: "tasks" },
  { id: "tasks", label: "Tasks", eyebrow: "Assign, deliver & track", icon: CheckCircle2, permission: "tasks" },
  { id: "invoice", label: "New Invoice", eyebrow: "Create", icon: ReceiptText, permission: "invoices" },
  { id: "quotation", label: "New Quotation", eyebrow: "Create", icon: FilePlus2, permission: "quotations" },
  { id: "media-guide", label: "Media Guide Catalog", eyebrow: "Bundles & add-ons", icon: Sparkles, permission: "quotations" },
  { id: "work-order", label: "Work Orders", eyebrow: "Approval pipeline", icon: FilePenLine, permission: "production" },
  { id: "production-directory", label: "Talent & Crew", eyebrow: "Models, photographers & crew", icon: Camera, permission: "production" },
  { id: "clients", label: "Client Directory", eyebrow: "Profiles & contacts", icon: UsersRound, permission: "clients" },
  { id: "client-portal-admin", label: "Client Portal", eyebrow: "Invoices & content plans", icon: Sparkles, permission: "client_portal" },
  { id: "employees", label: "Employees", eyebrow: "People & salaries", icon: UserRound, permission: "employees" },
  { id: "manual-requests", label: "Manual Requests", eyebrow: "Enter employee requests", icon: ClipboardList, permission: "attendance" },
  { id: "attendance", label: "Attendance", eyebrow: "Payroll & biometric", icon: Clock3, permission: "attendance" },
  { id: "requests", label: "Employee Requests", eyebrow: "Leave, excuses & missions", icon: ClipboardList, permission: "requests" },
  { id: "categories", label: "Categories", eyebrow: "Services", icon: Tag, permission: "categories" },
  { id: "data", label: "All Data", eyebrow: "Archive", icon: FolderKanban, permission: "all_data" },
  { id: "settings", label: "Settings", eyebrow: "Workspace", icon: Settings2, permission: "settings" },
  { id: "trash", label: "Trash", eyebrow: "Recently deleted", icon: Trash2, permission: "users" },
  { id: "users", label: "Users & Access", eyebrow: "Administrator", icon: ShieldCheck, permission: "users" },
];

type NavGroupId = "finance" | "production" | "documents" | "clients" | "services" | "people" | "administration";
type NavSection =
  | { id: "home" | "dashboard" | "tasks" | "standard-tasks"; item: View }
  | { id: NavGroupId; label: string; eyebrow: string; icon: typeof LayoutDashboard; items: View[] };

const navSections: NavSection[] = [
  { id: "home", item: "home" },
  { id: "dashboard", item: "dashboard" },
  { id: "tasks", item: "tasks" },
  { id: "standard-tasks", item: "standard-tasks" },
  { id: "production", label: "Production", eyebrow: "Orders, talent & crew", icon: FilePenLine, items: ["work-order", "production-directory"] },
  { id: "documents", label: "Documents", eyebrow: "Create & archive", icon: FileText, items: ["invoice", "quotation", "data"] },
  { id: "finance", label: "Finance", eyebrow: "Accounts & cashbook", icon: CircleDollarSign, items: ["finance-home", "client-ledger", "crew-ledger", "treasury"] },
  { id: "clients", label: "Clients", eyebrow: "Directory & experience", icon: UsersRound, items: ["clients", "client-portal-admin"] },
  { id: "services", label: "Services", eyebrow: "Catalog & categories", icon: Sparkles, items: ["media-guide", "categories"] },
  { id: "people", label: "Employees", eyebrow: "Team & payroll", icon: UserRound, items: ["employees", "manual-requests", "attendance", "requests"] },
  { id: "administration", label: "Administration", eyebrow: "Settings & access", icon: Settings2, items: ["settings", "users", "trash"] },
];

function canOpenDocumentArchive(access: AuthState) {
  return access.isAdmin || ["all_data", "invoices", "quotations"].some((permission) => access.permissions.includes(permission as AccessPermission));
}

function navGroupForView(next: View): NavGroupId | null {
  const section = navSections.find((entry) => !("item" in entry) && entry.items.includes(next));
  return section && !("item" in section) ? section.id : null;
}

const viewCopy: Record<View, { eyebrow: string; title: string; description: string }> = {
  "finance-home": { eyebrow: "FINANCE", title: "Finance overview", description: "Client balances, collections, advances, and monthly plans in one place." },
  "client-ledger": { eyebrow: "FINANCE", title: "Client accounts", description: "Review each client's statement, invoice charges, payments, and running balance." },
  "crew-ledger": { eyebrow: "TALENT ACCOUNTS", title: "Talent accounts", description: "Agreed shoot fees, payments, and a clear statement for every photographer, videographer, and model." },
  treasury: {eyebrow:"FINANCE",title:"Treasury",description:"Monthly cashbook · opening balance, income, expenses, and closing balance."},
  "manual-requests": {eyebrow:"PEOPLE OPERATIONS",title:"Manual requests",description:"Record assignments, overtime, departure and absence permissions for an employee."},
  trash: {eyebrow:"RECENTLY DELETED",title:"Trash",description:"Recover deleted records within 7 days."},
  home: { eyebrow: "WELCOME TO FMG", title: "Make great work happen.", description: "Your people, projects and next steps. One place to begin." },
  dashboard: { eyebrow: "FMG CONTROL CENTER", title: "Good evening, FMG.", description: "Your agency documents, clients, and activity in one calm workspace." },
  "standard-tasks": { eyebrow: "CLIENT PLANS", title: "Standard Tasks", description: "Monthly plan schedules and deliveries." },
  tasks: { eyebrow: "TEAM DELIVERY", title: "Tasks", description: "Assign daily work, keep briefs and references together, and measure every delivery against its deadline." },
  invoice: { eyebrow: "CREATE DOCUMENT", title: "New invoice", description: "Select a client and category, then add the billable work." },
  quotation: { eyebrow: "CREATE DOCUMENT", title: "New quotation", description: "Turn a scoped project into a polished client proposal." },
  "media-guide": { eyebrow: "MEDIA GUIDE SERVICES", title: "Bundles and add-ons", description: "Manage every reusable Media Guide bundle, included service, add-on, and EGP price." },
  "work-order": { eyebrow: "PRODUCTION WORKFLOW", title: "Work orders", description: "Create, complete, lock, route, and print Media Guide production work orders." },
  "production-directory": { eyebrow: "PRODUCTION RESOURCES", title: "Talent & Crew", description: "Manage models, photographers, videographers, phone numbers, and the shared model catalogue." },
  clients: { eyebrow: "CLIENT DIRECTORY", title: "Clients", description: "Client profiles, contacts, and relationship details." },
  "client-portal-admin": { eyebrow: "CLIENT EXPERIENCE", title: "Client Portal", description: "Publish each client's monthly content-plan links and prepare their private invoice dashboard." },
  employees: { eyebrow: "PEOPLE OPERATIONS", title: "Employees", description: "Titles, salaries, commissions, deductions, and biometric identities in one private directory." },
  attendance: { eyebrow: "ATTENDANCE & PAYROLL", title: "Attendance and payroll", description: "Import biometric Excel files, review every punch, and calculate payroll from the FMG Office Policy." },
  requests: { eyebrow: "EMPLOYEE SELF-SERVICE", title: "Employee requests", description: "Send, route, approve, and track leave, early-leave excuses, and work missions with automatic payroll impact." },
  categories: { eyebrow: "SERVICE LOGIC", title: "Categories", description: "Control prefixes, counters, and the PDF footer for each service." },
  data: { eyebrow: "DOCUMENT ARCHIVE", title: "All data", description: "Search, filter, preview, and manage every generated document." },
  settings: { eyebrow: "WORKSPACE SETTINGS", title: "Settings", description: "Set the defaults that power every new FMG document." },
  users: { eyebrow: "ACCESS CONTROL", title: "Employee and client users", description: "Manage internal employee access and private client portal accounts in separate, focused lists." },
};

function cx(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(" ");
}

function today() {
  const now = new Date();
  const offset = now.getTimezoneOffset();
  return new Date(now.getTime() - offset * 60_000).toISOString().slice(0, 10);
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T12:00:00`);
  value.setDate(value.getDate() + days);
  return value.toISOString().slice(0, 10);
}

function money(value: number, currency = "EGP") {
  return new Intl.NumberFormat("en-EG", { style: "currency", currency, maximumFractionDigits: 0 }).format(value);
}

function prettyDate(value: string) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" }).format(new Date(`${value.slice(0, 10)}T12:00:00`));
}

function DocumentDateInput({ value, onChange, label, required = false, min, max }: { value: string; onChange: (value: string) => void; label: string; required?: boolean; min?: string; max?: string }) {
  const [editedValue, setEditedValue] = useState<string | null>(null);
  const displayValue = editedValue ?? formatDocumentDate(value);

  function updateText(nextValue: string) {
    const masked = maskDocumentDate(nextValue);
    setEditedValue(masked);
    if (!masked) onChange("");
    const parsed = parseDocumentDate(masked);
    if (parsed) onChange(parsed);
  }

  return <div className="document-date-input">
    <input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      required={required}
      pattern="[0-3][0-9]/[0-1][0-9]/[0-9]{4}"
      placeholder="DD/MM/YYYY"
      value={displayValue}
      onChange={(event) => updateText(event.target.value)}
      onBlur={() => setEditedValue(null)}
      aria-label={label}
    />
    <span className="document-date-picker" title="Choose from calendar">
      <CalendarRange size={17} aria-hidden="true" />
      <input
        type="date"
        value={value}
        min={min}
        max={max}
        onChange={(event) => { setEditedValue(null); onChange(event.target.value); }}
        aria-label={`${label} calendar`}
        tabIndex={-1}
      />
    </span>
  </div>;
}

function initials(value: string) {
  return value.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("") || "FM";
}

function isMediaGuideCategory(category?: Category) {
  return category?.name.trim().toLowerCase() === "media guide";
}

function emptyItem(date = today()): LineItem {
  return { id: crypto.randomUUID(), date, description: "", qty: 1, unit: "Unit", unitPrice: 0, kind: "custom", catalogId: null, includedServices: [], inputs: [], outputs: [], appliesTo: "", bundleTotal: null };
}

function normalizedItem(item: LineItem): LineItem {
  return {
    ...item,
    kind: item.kind ?? "custom",
    catalogId: item.catalogId ?? null,
    includedServices: Array.isArray(item.includedServices) ? item.includedServices : [],
    inputs: Array.isArray(item.inputs) ? item.inputs : Array.isArray(item.includedServices) ? item.includedServices : [],
    outputs: Array.isArray(item.outputs) ? item.outputs : [],
    appliesTo: item.appliesTo ?? "",
    bundleTotal: item.bundleTotal ?? null,
  };
}

function draftFor(type: "invoice" | "quotation", settings: Settings, companyKey: CompanyKey): DocumentDraft {
  const date = today();
  return {
    type,
    companyKey,
    clientId: 0,
    categoryId: 0,
    date,
    validUntil: addDays(date, type === "quotation" ? 14 : 0),
    preparedBy: settings.preparedBy,
    currency: settings.defaultCurrency,
    project: "",
    status: "Draft",
    items: [emptyItem(date)],
    discount: 0,
    tax: 0,
    paymentTerms: type === "quotation" ? settings.defaultPaymentTerms : "",
    notesExclusions: "",
  };
}

function Modal({ title, description, onClose, children }: { title: string; description?: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="modal-layer" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="modal-card" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-heading">
          <div><span className="eyebrow">FMG RECORD</span><h2>{title}</h2>{description && <p>{description}</p>}</div>
          <button className="icon-button" onClick={onClose} aria-label="Close"><X size={19} /></button>
        </div>
        {children}
      </section>
    </div>
  );
}

function StatusBadge({ value }: { value: string }) {
  return <span className={cx("status-badge", `status-${value.toLowerCase().replace(/\s+/g, "-")}`)}><span />{value}</span>;
}

function EmptyPanel({ icon: Icon, title, body, action }: { icon: typeof FileText; title: string; body: string; action?: React.ReactNode }) {
  return <div className="empty-panel"><div className="empty-icon"><Icon size={24} /></div><h3>{title}</h3><p>{body}</p>{action}</div>;
}

export function FmgSystem() {
  const [state, setState] = useState<AppState>(emptyState);
  // Retained tabs reload their scoped data only when the shared client directory
  // actually changes, without remounting editors or resetting their drafts.
  const clientRevision = useMemo(() => JSON.stringify(state.clients), [state.clients]);
  const [hrState, setHrState] = useState<HrState>(emptyHrState);
  const [auth, setAuth] = useState<AuthState>({ ...signedOutAuth, checking: true });
  const [workspace, setWorkspace] = useState(initialWorkspaceTabs);
  const [dirtyTabs, setDirtyTabs] = useState<Record<string, boolean>>({});
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const activeTab = workspace.tabs.find(tab => tab.id === workspace.activeId) ?? workspace.tabs[0];
  const view = activeTab.view;
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [desktopMenuClosed, setDesktopMenuClosed] = useState(false);
  const [openNavGroup, setOpenNavGroup] = useState<NavGroupId | null>(null);
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [dark, setDark] = useState(false);
  const [preferredCompany, setCompanyKey] = useState<CompanyKey>("fmg");
  const companyKey = view === "invoice" || view === "quotation" ? activeTab.companyKey : preferredCompany;
  const [toast, setToast] = useState<string | null>(null);
  const onTabDirty = useCallback((id: string, dirty: boolean) => {
    setDirtyTabs(current => current[id] === dirty ? current : { ...current, [id]: dirty });
  }, []);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (Object.values(dirtyTabs).some(Boolean)) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirtyTabs]);

  useEffect(() => {
    const storedTheme = localStorage.getItem("fmg-theme");
    const storedCompany = localStorage.getItem("fmg-company");
    const shouldDark = storedTheme === "dark";
    const themeFrame = window.requestAnimationFrame(() => setDark(shouldDark));
    const companyFrame = window.requestAnimationFrame(() => {
      if (storedCompany === "digital_empire" || storedCompany === "fmg") setCompanyKey(storedCompany);
    });
    document.documentElement.dataset.theme = shouldDark ? "dark" : "light";
    void fetch("/api/auth", { cache: "no-store" }).then(async (response) => {
      const result = await response.json() as AuthPayload;
      if (!response.ok) throw new Error(result.error || "Could not check access.");
      const nextAuth = authFromPayload(result);
      setAuth(nextAuth);
      if (nextAuth.authenticated && nextAuth.clientId !== null) setLoading(false);
      else if (nextAuth.authenticated) await loadWorkspace(nextAuth);
      else setLoading(false);
    }).catch((error: Error) => {
      resetSession();
      setLoading(false);
      showToast(error.message);
    });
    return () => { window.cancelAnimationFrame(themeFrame); window.cancelAnimationFrame(companyFrame); };
    // Access is checked on each page load, including guarded automatic reloads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!auth.authenticated || auth.clientId !== null) return;
    const rememberView = () => { try { saveReloadView(window.sessionStorage, auth.username, view); } catch { /* Private browsing can disable storage. */ } };
    window.addEventListener(AUTO_RELOAD_EVENT, rememberView);
    return () => window.removeEventListener(AUTO_RELOAD_EVENT, rememberView);
  }, [auth.authenticated, auth.clientId, auth.username, view]);

  useEffect(() => {
    if (!auth.authenticated || auth.clientId !== null || loading) return;
    const timer = window.setTimeout(() => {
      const query = new URLSearchParams(window.location.search);
      const requestedView = query.get("view") as NotificationTargetView | null;
      let resumedView: View | null = null;
      try { resumedView = takeReloadView(window.sessionStorage, auth.username, navItems.filter(item => canOpenView(item.id)).map(item => item.id)) as View | null; } catch { /* Continue normally without session storage. */ }
      if (requestedView && canOpenView(requestedView)) {
        window.history.replaceState({}, "", window.location.pathname);
        const documentId = Number(query.get("document"));
        if ((requestedView === "invoice" || requestedView === "quotation") && query.has("document")) {
          if (Number.isSafeInteger(documentId) && documentId > 0) void openNotificationTarget(requestedView, documentId);
          else showToast("This document link is invalid.");
        } else {
          chooseView(requestedView);
          setOpenNavGroup(navGroupForView(requestedView));
        }
      } else if (!requestedView && resumedView) {
        chooseView(resumedView);
        setOpenNavGroup(navGroupForView(resumedView));
      }
    }, 0);
    return () => window.clearTimeout(timer);
    // Consume document links after permissions and the workspace are ready.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.authenticated, auth.clientId, auth.permissions, auth.isAdmin, loading]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(null), 3600);
  }, []);

  function canOpenView(next: View, access = auth) {
    const item = navItems.find((entry) => entry.id === next);
    if (!item) return false;
    if (next === "data") return canOpenDocumentArchive(access);
    if (next === "home") return access.authenticated && access.clientId === null;
    if (next === "settings") return access.authenticated && access.clientId === null;
    return item.permission === "users" ? access.isAdmin : canAccess(access.permissions, item.permission, access.isAdmin);
  }

  function openPage(next: View, options: { forceNew?: boolean; editing?: DocumentRecord; orderId?: number; crewId?: number; company?: CompanyKey } = {}) {
    if (!canOpenView(next)) return showToast("You do not have access to this area.");
    captureWorkspaceScroll();
    const candidate: WorkspaceTab = { id: crypto.randomUUID(), view: next, companyKey: options.editing?.companyKey || options.company || preferredCompany, editing: options.editing ?? null, orderId: options.orderId ?? null, crewId:options.crewId??null, generation: 0 };
    setWorkspace(current => openWorkspaceTab(current, candidate, options.forceNew));
    setOpenNavGroup(navGroupForView(next));
    setMenuOpen(false);
    setSearchOpen(false);
  }

  function chooseView(next: View) { openPage(next); }

  function selectTab(id: string) {
    const tab = workspace.tabs.find(item => item.id === id);
    if (!tab || !canOpenView(tab.view)) return;
    captureWorkspaceScroll();
    setWorkspace(current => selectWorkspaceTab(current, id));
    setOpenNavGroup(navGroupForView(tab.view));
  }

  function closeTab(id: string, saved = false) {
    const saving = document.getElementById(`workspace-panel-${id}`)?.querySelector('[data-workspace-busy="true"]');
    if (!saved && (busy || saving)) return showToast("Wait for the current operation to finish before closing this tab.");
    if (!saved && dirtyTabs[id] && !window.confirm("Close this tab and discard its unsaved changes? Other tabs will stay open.")) return;
    captureWorkspaceScroll();
    setWorkspace(current => closeWorkspaceTab(current, id));
    setDirtyTabs(current => { const next = { ...current }; delete next[id]; return next; });
  }

  function refreshTab() {
    if (document.getElementById(`workspace-panel-${activeTab.id}`)?.querySelector('[data-workspace-busy="true"]')) return showToast("Wait for this tab to finish saving before refreshing it.");
    if (dirtyTabs[activeTab.id] && !window.confirm("Reload this tab and discard its unsaved changes? Other tabs will stay open.")) return;
    const id = activeTab.id;
    captureWorkspaceScroll();
    void loadWorkspace().then(next => {
      if (!next) return;
      setWorkspace(current => ({ ...current, tabs: current.tabs.map(tab => tab.id === id ? { ...tab, editing: tab.editing ? next.documents.find(document => document.id === tab.editing?.id) ?? tab.editing : null, generation: tab.generation + 1 } : tab) }));
      onTabDirty(id, false);
    });
  }

  function documentSaved(id: string) {
    captureWorkspaceScroll();
    const target: WorkspaceTab = { id: crypto.randomUUID(), view: "data", companyKey: preferredCompany, editing: null, orderId: null, generation: 0 };
    setWorkspace(current => {
      const next = closeWorkspaceTab(current, id);
      return current.activeId === id && canOpenView("data") ? openWorkspaceTab(next, target) : next;
    });
    setDirtyTabs(current => { const next = { ...current }; delete next[id]; return next; });
  }

  async function openNotificationTarget(target: NotificationTargetView, entityId?: number | null) {
    if (!canOpenView(target)) return showToast("You do not have access to this area.");
    if ((target !== "invoice" && target !== "quotation") || !entityId) {
      chooseView(target);
      return;
    }
    try {
      // The sender may have created this document since the recipient loaded FMG.
      const response = await fetch("/api/state", { cache: "no-store" });
      const result = await response.json() as AppState & { error?: string };
      if (!response.ok) throw new Error(result.error || "Could not load this document.");
      const document = result.documents.find((item) => item.id === entityId && item.type === target && !item.deletedAt);
      if (!document) return showToast("This document was deleted or is no longer available to your account.");
      setState(result);
      openPage(target, { editing: document });
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not open this document.");
    }
  }

  function goBack() {
    captureWorkspaceScroll();
    setWorkspace(current => backWorkspaceTab(current));
  }

  function openLinkedWorkOrder(id: number) {
    openPage("work-order", { orderId: id });
  }

  function toggleTheme() {
    const next = !dark;
    setDark(next);
    document.documentElement.dataset.theme = next ? "dark" : "light";
    localStorage.setItem("fmg-theme", next ? "dark" : "light");
  }

  function switchCompany(next: CompanyKey) {
    setCompanyKey(next);
    localStorage.setItem("fmg-company", next);
    if (view === "invoice" || view === "quotation") openPage(view, { company: next });
    showToast(`${companyNames[next]} selected for new documents.`);
  }

  async function loadWorkspace(access = auth) {
    setLoading(true);
    try {
      const loadHrData = access.isAdmin || access.permissions.includes("employees") || access.permissions.includes("attendance");
      const [response, hrResponse] = await Promise.all([
        fetch("/api/state", { cache: "no-store" }),
        loadHrData ? fetch(`/api/hr?month=${encodeURIComponent(currentPayrollMonth())}`, { cache: "no-store" }) : Promise.resolve(null),
      ]);
      const result = await response.json() as AppState | { error?: string; code?: string };
      const hrResult = hrResponse ? await hrResponse.json() as HrState | { error?: string } : emptyHrState;
      if (response.status === 401 || hrResponse?.status === 401) {
        resetSession();
        setState(emptyState);
        setHrState(emptyHrState);
        return;
      }
      if (!response.ok) throw new Error("error" in result && result.error ? result.error : "Could not load your workspace");
      if (hrResponse && !hrResponse.ok) throw new Error("error" in hrResult && hrResult.error ? hrResult.error : "Could not load employee and attendance data");
      setState(result as AppState);
      setHrState(loadHrData ? hrResult as HrState : emptyHrState);
      const allowed = navItems.filter((item) => canOpenView(item.id, access));
      setWorkspace(current => restrictWorkspaceTabs(current, allowed.map(item => item.id)));
      setWorkspaceReady(true);
      return result as AppState;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not load your workspace");
    } finally {
      setLoading(false);
    }
  }

  function resetSession() {
    setAuth(signedOutAuth);
    setWorkspace(initialWorkspaceTabs());
    setDirtyTabs({});
    setWorkspaceReady(false);
  }

  async function handleAuthenticated() {
    const response = await fetch("/api/auth", { cache: "no-store" });
    const result = await response.json() as AuthPayload;
    if (!response.ok || !result.authenticated) throw new Error(result.error || "Could not load account access.");
    const nextAuth = authFromPayload(result);
    setWorkspace(initialWorkspaceTabs());
    setDirtyTabs({});
    setWorkspaceReady(false);
    setAuth(nextAuth);
    if (nextAuth.clientId !== null) setLoading(false);
    else await loadWorkspace(nextAuth);
  }

  async function logout() {
    try {
      if ("serviceWorker" in navigator) {
        const registration = await navigator.serviceWorker.getRegistration();
        const subscription = registration && "pushManager" in registration ? await registration.pushManager.getSubscription() : null;
        if (subscription) {
          await fetch("/api/notifications", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "unsubscribe", endpoint: subscription.endpoint }),
          }).catch(() => undefined);
          await subscription.unsubscribe().catch(() => false);
        }
      }
      await fetch("/api/auth", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "logout" }) });
    } finally {
      setState(emptyState);
      setHrState(emptyHrState);
      setWorkspace(initialWorkspaceTabs());
      setDirtyTabs({});
      setWorkspaceReady(false);
      resetSession();
      setMenuOpen(false);
    }
  }

  async function mutate(body: Record<string, unknown>) {
    setBusy(true);
    try {
      const response = await fetch("/api/state", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json() as AppState | { error?: string };
      if (response.status === 401) {
        resetSession();
        setState(emptyState);
        throw new Error("Your session expired. Please sign in again.");
      }
      if (!response.ok) throw new Error("error" in result && result.error ? result.error : "Could not save changes");
      setState(result as AppState);
      return result as AppState;
    } finally {
      setBusy(false);
    }
  }

  const mutateHr: HrMutation = async (body) => {
    setBusy(true);
    try {
      const response = await fetch("/api/hr", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json() as HrState | { error?: string };
      if (response.status === 401) {
        resetSession();
        setState(emptyState);
        setHrState(emptyHrState);
        throw new Error("Your session expired. Please sign in again.");
      }
      if (!response.ok) throw new Error("error" in result && result.error ? result.error : "Could not save HR changes");
      setHrState(result as HrState);
      return result as HrState;
    } finally {
      setBusy(false);
    }
  };

  async function loadHr(month: string) {
    setBusy(true);
    try {
      const response = await fetch(`/api/hr?month=${encodeURIComponent(month)}`, { cache: "no-store" });
      const result = await response.json() as HrState | { error?: string };
      if (!response.ok) throw new Error("error" in result && result.error ? result.error : "Could not load this payroll month");
      setHrState(result as HrState);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not load this payroll month");
    } finally {
      setBusy(false);
    }
  }

  const searchResults = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return [];
    const clientResults = canAccess(auth.permissions, "clients", auth.isAdmin) ? state.clients.filter((client) => [client.name, client.companyName, client.ownerName, client.phone, client.email].some((value) => value.toLowerCase().includes(query))).slice(0, 3).map((record) => ({ kind: "Client", title: record.companyName || record.name, meta: record.ownerName, view: "clients" as View })) : [];
    const docResults = canOpenDocumentArchive(auth) ? state.documents.filter((document) => [document.generatedCode, document.clientName, document.companyName, document.categoryName, document.type].some((value) => value.toLowerCase().includes(query))).slice(0, 4).map((record) => ({ kind: record.type === "invoice" ? "Invoice" : "Quotation", title: record.generatedCode, meta: record.companyName || record.clientName, view: "data" as View })) : [];
    const employeeResults = canAccess(auth.permissions, "employees", auth.isAdmin) ? hrState.employees.filter((employee) => [employee.name, employee.title, employee.department, employee.biometricCode].some((value) => value.toLowerCase().includes(query))).slice(0, 3).map((record) => ({ kind: "Employee", title: record.name, meta: record.title || `Biometric ID ${record.biometricCode}`, view: "employees" as View })) : [];
    return [...employeeResults, ...docResults, ...clientResults];
  }, [auth, hrState.employees, search, state]);

  const accessibleNavItems = navItems.filter((item) => canOpenView(item.id)).map(item=>item.id==="data" && hasOwnQuotationAccess(auth)?{...item,label:"My Quotations",eyebrow:"Created by me"}:item);
  const accessibleNavIds = new Set(accessibleNavItems.map((item) => item.id));
  function tabLabel(tab: WorkspaceTab) {
    if (tab.editing) return tab.editing.generatedCode;
    if (tab.orderId) return `Work order #${tab.orderId}`;
    const base = tab.view === "finance-home" ? "Finance Home" : accessibleNavItems.find(item => item.id === tab.view)?.label || tab.view;
    const siblings = workspace.tabs.filter(item => item.view === tab.view && !item.editing && !item.orderId);
    return siblings.length > 1 ? `${base} · ${siblings.findIndex(item => item.id === tab.id) + 1}` : base;
  }


  if (auth.checking || (auth.authenticated && loading && !workspaceReady)) return <div className="app-loader" data-auto-reload-blocked="true"><Image src="/fmg-logo-light.png" alt="FMG Agency" width={380} height={130} unoptimized /><span /><p>Preparing your agency workspace…</p></div>;
  if (!auth.authenticated) return <>{auth.preview&&<AccountViewBanner name="Unavailable account"/>}<AuthScreen setupRequired={auth.setupRequired} onAuthenticated={handleAuthenticated} /></>;
  if (auth.clientId !== null) return <>{auth.preview&&<AccountViewBanner name={auth.displayName||auth.username}/>}<ReadingSize key={auth.userId} userId={auth.userId} /><ClientPortalShell roleLabel={auth.roleLabel} userId={auth.userId} displayName={auth.displayName || auth.username} dark={dark} onToggleTheme={toggleTheme} onLogout={logout} showToast={showToast} />{toast && <div className="toast" role="status">{toast}</div>}</>;

  return (
    <div className={cx("app-shell", desktopMenuClosed && "desktop-menu-closed")} dir="ltr" data-auto-reload-blocked={busy || loading || workspace.tabs.length > 1 || Object.values(dirtyTabs).some(Boolean) ? "true" : undefined}>
      {auth.preview&&<AccountViewBanner name={auth.displayName||auth.username}/>}
      <ReadingSize key={auth.userId} userId={auth.userId} />
      <aside id="workspace-sidebar" className={cx("sidebar", menuOpen && "sidebar-open")} dir="ltr">
        <div className="brand-block">
          <Image src="/fmg-logo-light.png" alt="FMG Agency" width={380} height={130} unoptimized />
          <button className="mobile-close" onClick={() => { setMenuOpen(false); setDesktopMenuClosed(true); }} aria-label="Close menu"><X size={20} /></button>
        </div>
        <p className="side-label">Agency workspace</p>
        <nav aria-label="Main navigation">
          {navSections.map((section) => {
            if ("item" in section) {
              const item = navItems.find((entry) => entry.id === section.item);
              if (!item || !accessibleNavIds.has(item.id)) return null;
              const Icon = item.icon;
              const active = view === item.id;
              return <button key={section.id} className={cx("nav-item", active && "active")} onClick={() => chooseView(item.id)}><Icon size={19} /><span><strong>{item.label}</strong><small>{item.eyebrow}</small></span>{active && <i />}</button>;
            }
            const groupItems = section.items.map((id) => navItems.find((item) => item.id === id)).filter((item): item is (typeof navItems)[number] => Boolean(item && accessibleNavIds.has(item.id)));
            if (!groupItems.length) return null;
            const Icon = section.icon;
            const expanded = openNavGroup === section.id;
            const active = groupItems.some((item) => item.id === view);
            return <div key={section.id} className={cx("nav-group", active && "active", expanded && "expanded")}>
              <button className="nav-group-toggle" onClick={() => setOpenNavGroup((current) => current === section.id ? null : section.id)} aria-expanded={expanded}><Icon size={19} /><span><strong>{section.label}</strong><small>{section.eyebrow}</small></span><ChevronDown className="nav-group-chevron" size={15} /></button>
              {expanded && <div className="nav-submenu">{groupItems.map((item) => { const ItemIcon = item.icon; const itemActive = view === item.id; return <button key={item.id} className={cx("nav-subitem", itemActive && "active")} onClick={() => chooseView(item.id)}><span className="nav-subicon"><ItemIcon size={14} /></span><span><strong>{item.label}</strong><small>{item.eyebrow}</small></span>{itemActive && <i />}</button>; })}</div>}
            </div>;
          })}
        </nav>
        <div className="side-foot">
          <div className="workspace-chip"><div className="avatar">{initials(auth.displayName || auth.username)}</div><div><strong>{auth.displayName || auth.username}</strong><small>{auth.roleLabel}</small></div><button onClick={logout} aria-label="Sign out" title="Sign out"><LogOut size={17} /></button></div>
          <p><span /> All systems operational</p>
        </div>
      </aside>

      {menuOpen && <button className="sidebar-scrim" aria-label="Close menu" onClick={() => setMenuOpen(false)} />}

      <main className="main-area" dir="ltr">
        <header className="topbar">
          <label className={cx("company-switcher", companyKey === "digital_empire" && "digital-empire")}><Building2 size={17} /><span>Company</span><select data-auto-reload-safe-input="true" value={companyKey} onChange={(event) => switchCompany(event.target.value as CompanyKey)} aria-label="Select company"><option value="fmg">FMG Agency</option><option value="digital_empire">The Digital Empire</option></select><ChevronDown size={14} /></label>
          <div className="global-search">
            <Search size={18} />
            <input data-auto-reload-safe-input="true" value={search} onChange={(event) => { setSearch(event.target.value); setSearchOpen(true); }} onFocus={() => setSearchOpen(true)} placeholder="Search the areas you can access…" aria-label="Global search" />
            <kbd>⌘ K</kbd>
            {searchOpen && search && <div className="search-results">
              <div className="search-title"><span>Quick results</span><button onClick={() => setSearchOpen(false)}><X size={15} /></button></div>
              {searchResults.length ? searchResults.map((result, index) => <button key={`${result.kind}-${index}`} onClick={() => chooseView(result.view)}><span className="result-icon">{result.kind === "Client" ? <UserRound size={15} /> : <FileText size={15} />}</span><span><strong>{result.title}</strong><small>{result.kind} · {result.meta}</small></span><ArrowLeft size={15} /></button>) : <p className="no-search">No matching records yet.</p>}
            </div>}
          </div>
          <div className="top-actions">
            <button type="button" className="icon-button" disabled={busy || loading} title="Refresh current tab" aria-label="Refresh current tab" onClick={refreshTab}><RefreshCw size={18} /></button>
            <button className="icon-button theme-toggle" onClick={toggleTheme} aria-label="Toggle theme">{dark ? <Sun size={18} /> : <Moon size={18} />}</button>
            <NotificationCenter onNavigate={(target, entityId) => void openNotificationTarget(target, entityId)} showToast={showToast} />
            <div className="top-avatar">{initials(auth.displayName || auth.username)}</div>
          </div>
          <button className="desktop-menu-toggle icon-button" onClick={() => setDesktopMenuClosed((closed) => !closed)} aria-label={desktopMenuClosed ? "Open sidebar" : "Close sidebar"} aria-expanded={!desktopMenuClosed} aria-controls="workspace-sidebar"><Menu size={21} /></button>
          <button className="menu-button" aria-expanded={menuOpen} aria-controls="workspace-sidebar" onClick={() => setMenuOpen(true)} aria-label="Open menu"><Menu size={21} /></button>
        </header>

        <WorkspaceTabBar tabs={workspace.tabs.filter(tab => canOpenView(tab.view)).map(tab => ({
          id: tab.id, label: tabLabel(tab),
          subtitle: tab.view === "invoice" || tab.view === "quotation" ? companyNames[tab.companyKey] : undefined,
          icon: navItems.find(item => item.id === tab.view)?.icon, dirty: dirtyTabs[tab.id],
        }))} activeId={workspace.activeId} onSelect={selectTab} onClose={closeTab}
          choices={accessibleNavItems.map(item => ({ id: item.id, label: item.id === "finance-home" ? "Finance Home" : item.label, icon: item.icon }))}
          onNew={next => openPage(next as View, { forceNew: true })} />
        {workspace.tabs.filter(tab => canOpenView(tab.view)).map(tab => {
          const view = tab.view, copy = viewCopy[view];
          return <WorkspacePane key={tab.id} id={tab.id} active={tab.id === workspace.activeId} onDirtyChange={onTabDirty}>
          <div className="page-wrap" key={tab.generation}>
          <button className="workspace-back secondary-button" onClick={goBack} disabled={!workspace.history.some(id => id !== workspace.activeId && workspace.tabs.some(item => item.id === id))} title="Return to the previous section"><ArrowLeft size={17} /> Back</button>
          <div className="page-heading">
            <div><span className="eyebrow">{copy.eyebrow}</span><h1>{copy.title}</h1><p>{copy.description}</p></div>
            {view === "dashboard" && (canOpenView("invoice") || canOpenView("quotation")) && <button className="primary-button" onClick={() => chooseView(canOpenView("invoice") ? "invoice" : "quotation")}><Plus size={17} /> Create document</button>}
          </div>

          {(view === "finance-home" || view === "client-ledger") && <ClientLedgerPanel clientRevision={clientRevision} key={view} initialTab={view === "finance-home" ? "home" : "accounts"} showToast={showToast} onOpenTreasury={() => chooseView("treasury")} onOpenInvoice={canOpenView("invoice") ? (invoiceId) => void openNotificationTarget("invoice", invoiceId) : undefined} />}
          {view === "treasury" && <TreasuryPanel clientRevision={clientRevision} showToast={showToast} />}
          {view === "crew-ledger" && <CrewLedgerPanel initialCrewId={tab.crewId} showToast={showToast} onOpenWorkOrder={canOpenView("work-order") ? openLinkedWorkOrder : undefined} />}
          {view === "home" && <HomePage name={auth.displayName || auth.username} role={auth.roleLabel} chooseView={chooseView} canOpenView={canOpenView} />}
          {view === "dashboard" && <Dashboard state={state} hrState={hrState} chooseView={chooseView} canOpenView={canOpenView} />}
          {view === "trash" && auth.isAdmin && <TrashPanel showToast={showToast} onRestored={() => void loadWorkspace()} />}
          {(view === "tasks" || view === "standard-tasks") && <TasksPanel clientRevision={clientRevision} key={view} standard={view === "standard-tasks"} showToast={showToast} />}
          {view === "clients" && <ClientsPanel clients={state.clients} mutate={mutate} busy={busy} showToast={showToast} />}
          {view === "client-portal-admin" && <ClientPortalAdmin clientRevision={clientRevision} showToast={showToast} />}
          {view === "manual-requests" && <ManualRequestsPanel employees={hrState.employees} onSaved={async () => { await loadHr(hrState.month); }} />}
          {view === "employees" && <EmployeesPanel state={hrState} mutate={mutateHr} busy={busy} showToast={showToast} />}
          {view === "attendance" && <AttendanceWorkspace isAdmin={auth.isAdmin} initialState={hrState} showToast={showToast} onUnauthorized={resetSession} />}
          {view === "requests" && <RequestsPanel showToast={showToast} />}
          {view === "categories" && <CategoriesPanel categories={state.categories} mutate={mutate} busy={busy} showToast={showToast} />}
          {view === "media-guide" && <section className="panel catalog-page-panel"><QuotationCatalog catalog={state.quotationCatalog} mutate={mutate} busy={busy} showToast={showToast} /></section>}
          {view === "production-directory" && <ProductionDirectoryPanel showToast={showToast} onOpenAccount={canOpenView("crew-ledger") ? crewId=>openPage("crew-ledger",{crewId}) : undefined} />}
          {view === "work-order" && <WorkOrderPanel clientRevision={clientRevision} initialOrderId={tab.orderId} showToast={showToast} onWorkspaceChanged={async () => { await loadWorkspace(auth); }} onOpenDraftInvoice={(invoiceId) => {
            const invoice = state.documents.find((document) => document.id === invoiceId);
            if (!invoice) return showToast("Reload the workspace to open this Draft invoice.");
            if (!canOpenView("invoice")) return showToast("This account does not have access to invoices.");
            openPage("invoice", { editing: invoice });
          }} />}
          {(view === "invoice" || view === "quotation") && <DocumentEditor openWorkOrder={openLinkedWorkOrder} type={view} companyKey={tab.companyKey} state={state} mutate={mutate} busy={busy} editing={tab.editing} onDone={() => documentSaved(tab.id)} onDirtyChange={dirty => onTabDirty(tab.id, dirty)} showToast={showToast} />}
          {view === "data" && <DataPanel canSendInvoices={auth.isAdmin && !auth.preview} canConvert={canOpenView("invoice")} openWorkOrder={openLinkedWorkOrder} state={state} mutate={mutate} busy={busy} showToast={showToast} editDocument={(document) => {
            if (!canOpenView(document.type)) return showToast(`This account cannot edit ${document.type === "invoice" ? "invoices" : "quotations"}.`);
            openPage(document.type, { editing: document });
          }} />}
          {view === "settings" && (auth.isAdmin
            ? <SettingsPanel settings={state.settings} mutate={mutate} busy={busy} showToast={showToast} authUsername={auth.username} onCredentialsChanged={(username) => setAuth((current) => ({ ...current, username }))} />
            : <div className="settings-stack"><LoginCredentialsPanel key={auth.username} username={auth.username} onChanged={(username) => setAuth((current) => ({ ...current, username }))} /></div>)}
          {view === "users" && auth.isAdmin && <><section className="panel website-control"><span className="website-control-icon"><Building2 size={25}/></span><div className="website-control-copy"><span className="eyebrow">WEBSITE MANAGEMENT</span><h2>FMG website</h2><p>Open the existing website dashboard. Its own sign-in still applies.</p></div><a className="primary-button" href="https://fmg-control.vercel.app/" target="_blank" rel="noopener noreferrer">Manage fmg-adv.com ↗</a></section><AccessPanel clientRevision={clientRevision} showToast={showToast} /></>}
          </div></WorkspacePane>;
        })}
      </main>

      <nav className="mobile-nav" aria-label="Mobile navigation">
        {accessibleNavItems.filter((item) => ["home", "dashboard", "tasks", "invoice", "quotation", "work-order", "client-portal-admin", "employees", "attendance", "requests"].includes(item.id)).slice(0, 5).map((item) => { const Icon = item.icon; return <button key={item.id} className={view === item.id ? "active" : ""} onClick={() => chooseView(item.id)}><Icon size={19} /><span>{item.label.replace("New ", "")}</span></button>; })}
      </nav>
      {toast && <div className="toast"><Check size={17} /><span>{toast}</span></div>}
    </div>
  );
}

function HomePage({ name, role, chooseView, canOpenView }: { name: string; role: string; chooseView: (view: View) => void; canOpenView: (view: View) => boolean }) {
  const shortcuts = navItems.filter((item) => ["tasks", "work-order", "invoice", "quotation", "data", "clients", "requests", "attendance"].includes(item.id) && canOpenView(item.id));
  const primary = shortcuts[0];
  return <div className="home-page">
    <section className="home-hero">
      <div className="home-hero-copy"><span className="home-kicker"><span /> FMG AGENCY · THE WORKSPACE</span><p className="home-welcome">Welcome back, {name}.</p><h2>Big ideas.<br />Great people.<br /><em>Exceptional work.</em></h2><p className="home-intro">A little focus. A lot of possibility. Bring your next project to life with the team behind it.</p><div className="home-hero-actions">{primary && <button className="primary-button" onClick={() => chooseView(primary.id)}>Open {primary.label.toLowerCase()} <ArrowLeft size={17} /></button>}{canOpenView("dashboard") && <button className="home-dashboard-link" onClick={() => chooseView("dashboard")}>View dashboard <LayoutDashboard size={16} /></button>}</div><div className="home-person"><span>{name.slice(0, 1).toUpperCase()}</span><div><strong>{name}</strong><small>{role}</small></div></div></div>
      <div className="home-art" aria-hidden="true"><div className="home-orbit home-orbit-one" /><div className="home-orbit home-orbit-two" /><span className="home-art-label">SUPERHEROES WHO CREATE</span><div className="home-brand-logo"><Image src="/fmg-logo-light.png" alt="FMG Agency" width={1760} height={712} priority unoptimized /></div><div className="home-art-star"><Sparkles size={42} /></div><span className="home-art-bottom">CREATE. COLLABORATE. DELIVER.</span></div>
    </section>
    <section className="home-launchpad" aria-label="Workspace shortcuts"><header><div><span className="eyebrow">YOUR NEXT MOVE</span><h2>Where shall we start?</h2></div><span>Made for your workflow</span></header><div className="home-shortcuts">{shortcuts.map((item, index) => { const Icon = item.icon; return <button key={item.id} onClick={() => chooseView(item.id)}><div><span className="home-shortcut-icon"><Icon size={22} /></span><small>{String(index + 1).padStart(2, "0")}</small></div><h3>{item.label}</h3><p>{item.eyebrow}</p><ArrowLeft className="home-shortcut-arrow" size={18} /></button>; })}</div></section>
    <footer className="home-footer"><Sparkles size={18} /><span>Good work starts with a clear next step.</span><strong>LET’S MAKE IT HAPPEN.</strong></footer>
  </div>;
}

function Dashboard({ state, hrState, chooseView, canOpenView }: { state: AppState; hrState: HrState; chooseView: (view: View) => void; canOpenView: (view: View) => boolean }) {
  const invoices = state.documents.filter((document) => document.type === "invoice");
  const quotations = state.documents.filter((document) => document.type === "quotation");
  const revenue = invoices.reduce((sum, document) => sum + (document.paid || 0), 0);
  const recent = state.documents.slice(0, 5);
  const maxMonth = Math.max(1, ...Array.from({ length: 6 }, (_, index) => state.documents.filter((document) => new Date(document.date).getMonth() === ((new Date().getMonth() - (5 - index) + 12) % 12)).reduce((sum, document) => sum + document.total, 0)));
  const months = Array.from({ length: 6 }, (_, index) => {
    const date = new Date(); date.setMonth(date.getMonth() - (5 - index));
    const total = state.documents.filter((document) => new Date(document.date).getMonth() === date.getMonth()).reduce((sum, document) => sum + document.total, 0);
    return { label: date.toLocaleDateString("en", { month: "short" }), total, height: Math.max(7, (total / maxMonth) * 100) };
  });
  const stats = [
    { label: "Total clients", value: state.clients.length, note: state.clients.length ? "Stored in your directory" : "Add your first client", icon: UsersRound, tone: "yellow" },
    { label: "Invoices", value: invoices.length, note: `${invoices.filter((item) => item.status === "Paid").length} paid`, icon: ReceiptText, tone: "black" },
    { label: "Quotations", value: quotations.length, note: `${quotations.filter((item) => item.status === "Approved").length} approved`, icon: FileCheck2, tone: "white" },
    { label: "Collected revenue", value: money(revenue), note: "Payments received against invoices", icon: TrendingUp, tone: "white" },
  ];
  return <>
    {(canOpenView("invoice") || canOpenView("quotation")) && <section className="quick-create">
      <div className="quick-copy"><span className="spark"><Sparkles size={18} /></span><div><strong>Create something polished.</strong><p>Start with a client, choose the right category, and FMG handles the document number and layout.</p></div></div>
      <div className="quick-actions">{canOpenView("invoice") && <button onClick={() => chooseView("invoice")}><ReceiptText size={18} /><span><strong>New invoice</strong><small>Bill approved work</small></span><ArrowLeft size={17} /></button>}{canOpenView("quotation") && <button onClick={() => chooseView("quotation")}><FilePenLine size={18} /><span><strong>New quotation</strong><small>Scope a project</small></span><ArrowLeft size={17} /></button>}</div>
    </section>}
    {(canOpenView("employees") || canOpenView("attendance")) && <section className="hr-quick-grid">
      {canOpenView("employees") && <button className="hr-quick-card employees-card" onClick={() => chooseView("employees")}><span className="hr-quick-icon"><UsersRound size={23} /></span><span><small>FMG TEAM</small><strong>Employees & salaries</strong><p>{hrState.employees.filter((employee) => employee.active).length} active employees · titles, salary, commission, deductions</p></span><ArrowLeft size={18} /></button>}
      {canOpenView("attendance") && <button className="hr-quick-card attendance-card" onClick={() => chooseView("attendance")}><span className="hr-quick-icon"><Clock3 size={23} /></span><span><small>PEOPLE OPERATIONS</small><strong>Attendance & payroll</strong><p>{hrState.attendance.length ? `${hrState.attendance.length} attendance records in ${hrState.month}` : "Import the biometric Excel file and calculate the month"}</p></span><ArrowLeft size={18} /></button>}
    </section>}
    <section className="stats-grid">{stats.map((stat) => { const Icon = stat.icon; return <article key={stat.label} className={cx("stat-card", `stat-${stat.tone}`)}><div className="stat-top"><span>{stat.label}</span><i><Icon size={19} /></i></div><strong className="stat-value">{stat.value}</strong><small>{stat.note}</small></article>; })}</section>
    <section className="dashboard-grid">
      <article className="panel chart-panel"><div className="panel-heading"><div><span className="eyebrow">DOCUMENT VALUE</span><h2>Agency momentum</h2></div><span className="period-chip">Last 6 months <ChevronDown size={14} /></span></div><div className="chart-summary"><strong>{money(state.documents.reduce((sum, document) => sum + document.total, 0))}</strong><span>Total document value</span></div><div className="bar-chart">{months.map((month, index) => <div className="bar-column" key={`${month.label}-${index}`}><div className="bar-track"><i style={{ height: `${month.height}%` }} /></div><span>{month.label}</span></div>)}</div></article>
      <article className="panel recent-panel"><div className="panel-heading"><div><span className="eyebrow">RECENT ACTIVITY</span><h2>Latest documents</h2></div>{canOpenView("data") && <button className="text-button" onClick={() => chooseView("data")}>View all <ArrowLeft size={15} /></button>}</div>{recent.length ? <div className="recent-list">{recent.map((document) => <button key={document.id} onClick={() => canOpenView("data") && chooseView("data")} disabled={!canOpenView("data")}><span className={cx("file-icon", document.type)}>{document.type === "invoice" ? <ReceiptText size={18} /> : <FileText size={18} />}</span><span className="recent-copy"><strong>{document.generatedCode}</strong><small>{companyNames[document.companyKey || "fmg"]} · {document.companyName || document.clientName} · {prettyDate(document.date)}</small></span><span className="recent-value"><strong>{money(document.total, document.currency)}</strong><StatusBadge value={document.status} /></span></button>)}</div> : <EmptyPanel icon={ClipboardList} title="No documents yet" body="Your latest invoices and quotations will appear here." action={(canOpenView("invoice") || canOpenView("quotation")) ? <button className="small-primary" onClick={() => chooseView(canOpenView("invoice") ? "invoice" : "quotation")}><Plus size={15} /> Create the first</button> : undefined} />}</article>
    </section>
  </>;
}

function ClientsPanel({ clients, mutate, busy, showToast }: { clients: Client[]; mutate: Mutation; busy: boolean; showToast: (message: string) => void }) {
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<string[]>([]);
  const [editing, setEditing] = useState<Client | null>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [contractFile, setContractFile] = useState<File | null>(null);
  const [removeContract, setRemoveContract] = useState(false);
  const [contractError, setContractError] = useState("");
  const emptyClientInput: ClientInput = { name: "", companyName: "", ownerName: "", phone: "", email: "", address: "", notes: "", agencyKey: "fmg", lifecycleStatus: "active", activity: "", startDate: "", paymentSchedule: "", monthlyFee: 0, contractStatus: "not_set", relationshipStage: "", clientType: "retainer", postTrialMonthlyFee: null, trialEnabled: true };
  const form = useForm<ClientInput>({ resolver: zodResolver(clientSchema), defaultValues: emptyClientInput });
  const selectedType = form.watch("clientType");
  const trialEnabled = form.watch("trialEnabled");
  const startDate = form.watch("startDate");
  const paymentSchedule = form.watch("paymentSchedule");
  const postTrialFee = form.watch("postTrialMonthlyFee");
  const trialDates = clientTrialDates(startDate);
  const locked = busy || saving;
  const typeOf = (client: Client) => inferClientType(client.clientType, client.monthlyFee);
  const typeName = (type: "retainer" | "project") => type === "retainer" ? "Retainer Client" : "Project-Based Client";
  const counts = { retainer: clients.filter(client => typeOf(client) === "retainer").length, project: clients.filter(client => typeOf(client) === "project").length };
  const filtered = clients.filter(client => matchesFilter(typeFilter, typeOf(client)) && [client.name, client.companyName, client.ownerName, client.phone, client.email, client.activity].some(value => value.toLowerCase().includes(query.toLowerCase())));
  function openForm(client?: Client) {
    setEditing(client ?? null); setOpen(true); setSaveError(""); setContractError(""); setContractFile(null); setRemoveContract(false);
    form.reset(client ? { name: client.name, companyName: client.companyName, ownerName: client.ownerName, phone: client.phone, email: client.email, address: client.address, notes: client.notes, agencyKey: client.agencyKey, lifecycleStatus: client.lifecycleStatus, activity: client.activity, startDate: client.startDate, paymentSchedule: client.paymentSchedule, monthlyFee: client.monthlyFee, contractStatus: client.contractStatus, relationshipStage: client.relationshipStage, clientType: typeOf(client), postTrialMonthlyFee: client.postTrialMonthlyFee ?? null, trialEnabled: Boolean(client.trialEnabled) } : emptyClientInput);
  }
  function changeType(type: "retainer" | "project") {
    form.setValue("clientType", type, { shouldDirty: true });
    if (type === "project") form.setValue("trialEnabled", false, { shouldDirty: true });
    else if (!editing) form.setValue("trialEnabled", true, { shouldDirty: true });
    form.clearErrors();
  }
  function selectContract(file?: File) {
    if (!file) return;
    if (!["application/pdf", "image/jpeg", "image/png"].includes(file.type)) { setContractError("Choose a PDF, JPG or PNG contract."); return; }
    if (file.size > 3 * 1024 * 1024) { setContractError("Contract must be 3 MB or smaller."); return; }
    setContractError(""); setContractFile(file); setRemoveContract(false);
  }
  const submit = form.handleSubmit(async data => {
    setSaving(true); setSaveError("");
    try {
      let contractUpload: { name: string; type: string; data: string } | undefined;
      if (data.clientType === "retainer" && contractFile) {
        const base64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result || "").split(",")[1] || ""); reader.onerror = () => reject(new Error("Could not read the contract. Please select it again.")); reader.readAsDataURL(contractFile); });
        contractUpload = { name: contractFile.name, type: contractFile.type, data: base64 };
      }
      const payload = { ...data, ...(editing ? { expectedVersion: editing.directoryVersion ?? 0 } : {}), ...(contractUpload ? { contractUpload } : {}), ...(data.clientType === "retainer" && removeContract ? { removeContract: true } : {}) };
      await mutate(editing ? { action: "updateClient", id: editing.id, data: payload } : { action: "createClient", data: payload });
      setOpen(false); showToast(editing ? "Client updated." : "Client added. Client lists have been updated.");
    } catch (error) { const message = error instanceof Error ? error.message : "Could not save client"; setSaveError(message); showToast(message); }
    finally { setSaving(false); }
  });
  async function remove(client: Client) {
    if (!window.confirm("Delete " + client.name + "?")) return;
    try { await mutate({ action: "deleteClient", id: client.id }); showToast("Client deleted."); } catch (error) { showToast(error instanceof Error ? error.message : "Could not delete client"); }
  }
  return <section className={cx("panel data-panel", clientDirectoryStyles.directory)}>
    <div className={clientDirectoryStyles.directoryHeading}><div><span>CLIENT DIRECTORY</span><h2>Relationships, clearly organised.</h2><p>Monthly partnerships and individual projects, together in one place.</p></div><button className="primary-button" disabled={locked} onClick={() => openForm()}><Plus size={17} /> Add client</button></div>
    <div className={clientDirectoryStyles.filters}><MultiSelectFilter label="Client type" ariaLabel="Filter client type" value={typeFilter} onChange={setTypeFilter} allLabel={`All clients - ${clients.length}`} options={(["retainer", "project"] as const).map(type => ({value: type, label: `${typeName(type)} - ${counts[type]}`}))} /><div className="filter-search"><Search size={17} /><input aria-label="Search the client directory" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search brand, owner or phone" /></div></div>
    {filtered.length ? <div className="table-scroll"><table className={cx("data-table", clientDirectoryStyles.table)}><thead><tr><th>Brand</th><th>Client type</th><th>Owner & contact</th><th>Monthly agreement</th><th>Contract</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>{filtered.map(client => {
      const type = typeOf(client), dates = client.trialEnabled ? clientTrialDates(client.startDate) : null;
      return <tr key={client.id}>
        <td><div className="client-cell"><span className="avatar-soft">{initials(client.name)}</span><span><strong><bdi>{client.name}</bdi></strong><small>{client.agencyKey === "digital_empire" ? "The Digital Empire" : "FMG Agency"}</small></span></div><span className={cx("client-life", "client-life-" + client.lifecycleStatus)}>{client.lifecycleStatus}</span></td>
        <td><span className={cx(clientDirectoryStyles.typeBadge, type === "retainer" && clientDirectoryStyles.retainerBadge)}>{type === "retainer" ? <CalendarRange size={14} /> : <FolderKanban size={14} />}{typeName(type)}</span>{type === "retainer" && <small className="table-sub">{dates ? "Trial ends " + prettyDate(dates.trialEndDate) : "Trial details not confirmed"}</small>}</td>
        <td><strong className="table-main"><bdi>{client.ownerName || "Not provided"}</bdi></strong><small className="table-sub"><bdi>{client.phone || "No phone added"}</bdi></small>{client.email && <small className="table-sub"><bdi>{client.email}</bdi></small>}</td>
        <td>{type === "retainer" ? <div className={clientDirectoryStyles.agreement}><strong>{money(client.monthlyFee)}</strong><small><bdi>{client.paymentSchedule || "Payment day not set"}</bdi></small>{client.postTrialMonthlyFee != null && <span>After trial <b>{money(client.postTrialMonthlyFee)}</b></span>}{dates && <small>New fee from {prettyDate(dates.feeEffectiveDate)}</small>}</div> : <span className={clientDirectoryStyles.muted}>Per project</span>}</td>
        <td>{client.contractAvailable ? <a className={clientDirectoryStyles.contractLink} href={"/api/clients/" + client.id + "/contract"} target="_blank" rel="noopener noreferrer"><FileText size={16} />View contract</a> : <span className={clientDirectoryStyles.muted}>{type === "retainer" ? "Not uploaded" : "—"}</span>}</td>
        <td><div className="row-actions"><button disabled={locked} onClick={() => openForm(client)} aria-label={"Edit " + client.name}><Pencil size={16} /></button><button disabled={locked} className="danger" onClick={() => remove(client)} aria-label={"Delete " + client.name}><Trash2 size={16} /></button></div></td>
      </tr>;
    })}</tbody></table></div> : <EmptyPanel icon={UsersRound} title={query || typeFilter.length > 0 ? "No matching clients" : "Build your client directory"} body={query || typeFilter.length > 0 ? "Try another client type, brand name or owner." : "Create a monthly retainer or add a project-based client."} action={!query && typeFilter.length === 0 ? <button className="small-primary" disabled={locked} onClick={() => openForm()}><Plus size={15} /> Add first client</button> : undefined} />}
    {open && <Modal title={editing ? "Edit client" : "Add a client"} description="Choose the relationship, then add the details that matter." onClose={() => { if (!locked) setOpen(false); }}><form className={cx("modal-form client-profile-form", clientDirectoryStyles.form)} onSubmit={submit}>
      <fieldset disabled={locked} className={clientDirectoryStyles.fieldset}>
        <div className={clientDirectoryStyles.typePicker} role="group" aria-label="Client type">{(["retainer", "project"] as const).map(type => <button type="button" key={type} aria-pressed={selectedType === type} className={selectedType === type ? clientDirectoryStyles.selectedType : ""} onClick={() => changeType(type)}><span className={clientDirectoryStyles.typeIcon}>{type === "retainer" ? <CalendarRange size={22} /> : <FolderKanban size={22} />}</span><span><strong>{typeName(type)}</strong><small>{type === "retainer" ? "Monthly fees · 3-month trial" : "Individual projects & shoots"}</small></span><CheckCircle2 size={17} className={clientDirectoryStyles.selectedIcon} /></button>)}</div>
        {saveError && <p className={clientDirectoryStyles.error} role="alert">{saveError}</p>}
        <div className="client-form-section"><span>01 · Brand & owner</span><div className="form-grid"><Field label="Brand name" error={form.formState.errors.name?.message}><input {...form.register("name")} autoComplete="organization" placeholder="e.g. Eleve" /></Field><Field label="Owner name" error={form.formState.errors.ownerName?.message}><input {...form.register("ownerName")} autoComplete="name" placeholder="Full name" /></Field><Field label="Client status" hint="Active clients appear in active-only lists"><select {...form.register("lifecycleStatus")}><option value="active">Active</option><option value="inactive">Inactive</option><option value="hold">On hold</option><option value="shoot">One-off shoot</option><option value="prospect">Prospect</option></select></Field><Field label="Owner phone" error={form.formState.errors.phone?.message}><input type="tel" dir="ltr" {...form.register("phone")} autoComplete="tel" placeholder="+20…" /></Field></div></div>
        {selectedType === "retainer" && <>
          <div className="client-form-section"><span>02 · Monthly agreement</span><div className="form-grid"><Field label="Start date" hint="3-month trial" error={form.formState.errors.startDate?.message}><input type="date" {...form.register("startDate")} /></Field><Field label="Monthly payment day" error={form.formState.errors.paymentSchedule?.message}><select {...form.register("paymentSchedule")}><option value="">Choose a day</option>{paymentSchedule && !Array.from({ length: 31 }, (_, index) => String(index + 1)).includes(paymentSchedule) && <option value={paymentSchedule}>{paymentSchedule}</option>}{Array.from({ length: 31 }, (_, index) => <option key={index + 1} value={index + 1}>Day {index + 1} of every month</option>)}</select></Field><Field label="Monthly fee during trial · EGP" error={form.formState.errors.monthlyFee?.message}><input type="number" min="0" step="0.01" {...form.register("monthlyFee", { valueAsNumber: true })} /></Field><Field label="Monthly fee after trial · EGP" error={form.formState.errors.postTrialMonthlyFee?.message}><input type="number" min="0" step="0.01" {...form.register("postTrialMonthlyFee", { setValueAs: value => value === "" || value == null ? null : Number(value) })} placeholder="Enter the ongoing monthly fee" /></Field></div>
            {parseClientPaymentDay(paymentSchedule) === 25 && <p className={clientDirectoryStyles.hint}>Day 25 is paid in advance for the following month.</p>}
            <label className={cx(clientDirectoryStyles.trialToggle, !editing && clientDirectoryStyles.automaticTrial)}>{editing ? <input type="checkbox" {...form.register("trialEnabled")} /> : <CheckCircle2 size={18} />}<span><strong>{!editing ? "3-month trial tracking is enabled" : !editing.trialEnabled ? "Confirm trial details & enable reminders" : "Track the 3-month trial & send reminders"}</strong><small>{editing && !editing.trialEnabled ? "Review the start date and both fees before enabling this for an existing client." : "FMG and the client's account are notified when the trial ends."}</small></span></label>
            {trialEnabled && trialDates && <div className={clientDirectoryStyles.timeline}><div><small>Trial ends</small><strong>{prettyDate(trialDates.trialEndDate)}</strong></div><span><ArrowLeft size={15} /></span><div><small>New monthly fee starts</small><strong>{prettyDate(trialDates.feeEffectiveDate)}</strong>{postTrialFee != null && <b>{money(postTrialFee)}</b>}</div><p>The new fee starts in the month after the trial ends.</p></div>}
          </div>
          <div className="client-form-section"><span>03 · Client contract</span><div className={clientDirectoryStyles.contractBox}><div className={clientDirectoryStyles.contractIcon}><FileText size={23} /></div><div className={clientDirectoryStyles.contractCopy}><strong>{contractFile ? contractFile.name : editing?.contractAvailable && !removeContract ? editing.contractName || "Saved contract" : removeContract ? "Contract will be removed" : "Attach the client contract"}</strong><small>{contractFile ? (contractFile.size / 1024 / 1024).toFixed(2) + " MB · ready to save" : "PDF, JPG or PNG · up to 3 MB"}</small><div className={clientDirectoryStyles.contractActions}><label className={clientDirectoryStyles.uploadButton}><Plus size={14} />{contractFile || (editing?.contractAvailable && !removeContract) ? "Replace file" : "Choose file"}<input type="file" accept="application/pdf,image/jpeg,image/png" aria-label="Upload client contract" onChange={event => { selectContract(event.target.files?.[0]); event.target.value = ""; }} /></label>{editing?.contractAvailable && !removeContract && <a href={"/api/clients/" + editing.id + "/contract"} target="_blank" rel="noopener noreferrer"><Eye size={14} />View saved</a>}{contractFile && <button type="button" onClick={() => setContractFile(null)}><X size={14} />Clear selection</button>}{editing?.contractAvailable && !contractFile && <button type="button" onClick={() => setRemoveContract(value => !value)}><Trash2 size={14} />{removeContract ? "Undo removal" : "Remove contract"}</button>}</div></div></div>{contractError && <p className={clientDirectoryStyles.error} role="alert">{contractError}</p>}</div>
        </>}
        <details className={clientDirectoryStyles.additional}><summary><Settings2 size={15} /><span>Additional details</span><small>Agency & saved contact information</small><ChevronDown size={15} /></summary><div className="form-grid"><Field label="Agency"><select {...form.register("agencyKey")}><option value="fmg">FMG Agency</option><option value="digital_empire">The Digital Empire</option></select></Field><Field label="Company name" hint="Optional"><input {...form.register("companyName")} /></Field><Field label="Activity" hint="Optional"><input {...form.register("activity")} placeholder="Gold, fashion, systems…" /></Field><Field label="Email" hint="Optional" error={form.formState.errors.email?.message}><input {...form.register("email")} autoComplete="email" /></Field><Field label="Address" hint="Optional"><input {...form.register("address")} autoComplete="street-address" /></Field><Field label="Relationship stage"><select {...form.register("relationshipStage")}><option value="">Not set</option><option value="new">New</option><option value="old">Old</option></select></Field><Field label="Contract status"><select {...form.register("contractStatus")}><option value="not_set">Not set</option><option value="contract">Contract</option><option value="no_contract">No contract</option></select></Field><Field label="Internal notes" wide hint="Optional"><textarea {...form.register("notes")} rows={3} placeholder="Internal notes about this client" /></Field></div></details>
      </fieldset>
      <div className="modal-actions"><button type="button" className="secondary-button" disabled={locked} onClick={() => setOpen(false)}>Cancel</button><button className="primary-button" disabled={locked}>{locked ? "Saving…" : editing ? "Save changes" : "Add client"}</button></div>
    </form></Modal>}
  </section>;
}

function CategoriesPanel({ categories, mutate, busy, showToast }: { categories: Category[]; mutate: Mutation; busy: boolean; showToast: (message: string) => void }) {
  const [editing, setEditing] = useState<Category | null>(null);
  const [open, setOpen] = useState(false);
  const form = useForm<CategoryInput>({ resolver: zodResolver(categorySchema), defaultValues: { name: "", prefix: "", footerText1: "", footerText2: "" } });
  function openForm(category?: Category) { setEditing(category ?? null); setOpen(true); form.reset(category ? { name: category.name, prefix: category.prefix, footerText1: category.footerText1, footerText2: category.footerText2 } : { name: "", prefix: "", footerText1: "", footerText2: "" }); }
  const submit = form.handleSubmit(async (data) => { try { await mutate(editing ? { action: "updateCategory", id: editing.id, data } : { action: "createCategory", data }); setOpen(false); showToast(editing ? "Category updated." : "Category created."); } catch (error) { showToast(error instanceof Error ? error.message : "Could not save category"); } });
  async function remove(category: Category) { if (!window.confirm(`Delete ${category.name}?`)) return; try { await mutate({ action: "deleteCategory", id: category.id }); showToast("Category deleted."); } catch (error) { showToast(error instanceof Error ? error.message : "Could not delete category"); } }
  return <>
    <div className="section-actions"><div className="info-note"><Tag size={18} /><span><strong>Prefixes stay independent.</strong><small>Each category keeps its own document counter.</small></span></div><button className="primary-button" onClick={() => openForm()}><Plus size={17} /> Add category</button></div>
    <section className="category-grid">{categories.map((category, index) => <article className="category-card" key={category.id}><div className="category-top"><span className={cx("prefix-box", index % 3 === 0 && "yellow")}>{category.prefix}</span><div className="row-actions"><button onClick={() => openForm(category)} aria-label="Edit category"><Pencil size={16} /></button><button className="danger" onClick={() => remove(category)} aria-label="Delete category"><Trash2 size={16} /></button></div></div><h2>{category.name}</h2><p>Next document <strong>{category.prefix}{String(category.counter + 1).padStart(4, "0")}</strong></p><div className="category-footer-preview"><span>PDF footer</span><p>{category.footerText1 || "No first footer line"}</p><p>{category.footerText2 || "No second footer line"}</p></div><div className="category-counter"><span><FileText size={15} /> Last reserved number</span><strong>{category.counter}</strong></div></article>)}</section>
    {!categories.length && <EmptyPanel icon={Tag} title="No categories yet" body="Create a category to define its prefix, numbering, and PDF footer." action={<button className="small-primary" onClick={() => openForm()}><Plus size={15} /> Add category</button>} />}
    {open && <Modal title={editing ? "Edit category" : "New category"} description="The prefix and footer are automatically used in generated PDFs." onClose={() => setOpen(false)}><form className="modal-form" onSubmit={submit}><div className="form-grid"><Field label="Category name" error={form.formState.errors.name?.message}><input {...form.register("name")} placeholder="e.g. Events" /></Field><Field label="Invoice prefix" error={form.formState.errors.prefix?.message}><input {...form.register("prefix")} placeholder="EV" onChange={(event) => form.setValue("prefix", event.target.value.toUpperCase())} /></Field><Field label="Footer line 1" wide><input {...form.register("footerText1")} placeholder="First line shown at the bottom of the PDF" /></Field><Field label="Footer line 2" wide><input {...form.register("footerText2")} placeholder="Second line shown at the bottom of the PDF" /></Field></div><div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setOpen(false)}>Cancel</button><button className="primary-button" disabled={busy}>{busy ? "Saving…" : editing ? "Save changes" : "Create category"}</button></div></form></Modal>}
  </>;
}

type CatalogFormState = {
  kind: "package" | "addon";
  name: string;
  price: number;
  inputsText: string;
  outputsText: string;
  appliesTo: string;
  bundleTotal: number | null;
  active: boolean;
  sortOrder: number;
};

function catalogFormState(item?: QuotationCatalogItem): CatalogFormState {
  return item ? {
    kind: item.kind,
    name: item.name,
    price: item.price,
    inputsText: item.inputs.join("\n"),
    outputsText: item.outputs.join("\n"),
    appliesTo: item.appliesTo,
    bundleTotal: item.bundleTotal,
    active: item.active,
    sortOrder: item.sortOrder,
  } : { kind: "package", name: "", price: 0, inputsText: "", outputsText: "", appliesTo: "", bundleTotal: null, active: true, sortOrder: 100 };
}

function QuotationCatalog({ catalog, mutate, busy, showToast, onAdd }: { catalog: QuotationCatalogItem[]; mutate: Mutation; busy: boolean; showToast: (message: string) => void; onAdd?: (item: QuotationCatalogItem) => void }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<QuotationCatalogItem | null>(null);
  const [form, setForm] = useState<CatalogFormState>(() => catalogFormState());
  const packages = catalog.filter((item) => item.kind === "package");
  const addons = catalog.filter((item) => item.kind === "addon");

  function openForm(item?: QuotationCatalogItem) {
    setEditing(item ?? null);
    setForm(catalogFormState(item));
    setOpen(true);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const inputs = form.inputsText.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
    const outputs = form.outputsText.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
    if (!form.name.trim() || !inputs.length) return showToast("Enter a name and at least one input.");
    try {
      await mutate({
        action: editing ? "updateQuotationCatalogItem" : "createQuotationCatalogItem",
        ...(editing ? { id: editing.id } : {}),
        data: {
          kind: form.kind,
          name: form.name,
          price: form.price,
          inputs,
          outputs,
          appliesTo: form.kind === "addon" ? form.appliesTo : "",
          bundleTotal: form.kind === "addon" ? form.bundleTotal : null,
          active: form.active,
          sortOrder: form.sortOrder,
        },
      });
      setOpen(false);
      showToast(editing ? "Quotation catalog item updated." : "New quotation catalog item added.");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not save the quotation catalog item.");
    }
  }

  function catalogCard(item: QuotationCatalogItem) {
    return <article key={item.id} className={cx("catalog-card", item.kind, !item.active && "inactive")}>
      <div className="catalog-card-head"><div><span>{item.kind === "package" ? "PACKAGE" : "ADD-ON"}{!item.active ? " · INACTIVE" : ""}</span><h4>{item.name}</h4></div><strong>{money(item.price, "EGP")}</strong></div>
      <div className="catalog-io"><section><span>Inputs</span><ul>{item.inputs.map((value) => <li key={value}><Check size={13} /> {value}</li>)}</ul></section><section><span>Outputs</span>{item.outputs.length ? <ul>{item.outputs.map((value) => <li key={value}><Check size={13} /> {value}</li>)}</ul> : <small>Not specified yet</small>}</section></div>
      {item.kind === "addon" && (item.appliesTo || item.bundleTotal !== null) && <div className="catalog-addon-meta">{item.appliesTo && <span>For {item.appliesTo}</span>}{item.bundleTotal !== null && <strong>Total after add-on: {money(item.bundleTotal, "EGP")}</strong>}</div>}
      <div className="catalog-card-actions"><button type="button" className="secondary-button" onClick={() => openForm(item)}><Pencil size={14} /> Edit</button>{onAdd && <button type="button" className="small-primary" disabled={!item.active} onClick={() => onAdd(item)}><Plus size={14} /> Add to quotation</button>}</div>
    </article>;
  }

  return <>
    <section className="quotation-catalog">
      <div className="catalog-heading"><div><span className="eyebrow">FMG JEWELRY SERVICES · 2026</span><h3>Packages & add-ons</h3><p>{onAdd ? "Select a saved option or edit the catalog." : "Edit the reusable options shown in Media Guide invoices and quotations."} Catalog prices are always stored in Egyptian pounds.</p></div><button type="button" className="secondary-button" onClick={() => openForm()}><Plus size={15} /> New catalog item</button></div>
      <div className="catalog-group"><div className="catalog-group-title"><Sparkles size={16} /><span>Service packages</span><small>{packages.length}</small></div><div className="catalog-grid">{packages.map(catalogCard)}</div></div>
      <div className="catalog-group addons"><div className="catalog-group-title"><Plus size={16} /><span>Add-ons</span><small>{addons.length}</small></div><div className="catalog-grid">{addons.map(catalogCard)}</div></div>
    </section>
    {open && <Modal title={editing ? `Edit ${editing.name}` : "New Media Guide catalog item"} description="Update the reusable package or add-on shown in invoice and quotation creation." onClose={() => setOpen(false)}>
      <form className="modal-form" onSubmit={submit}><div className="form-grid">
        <Field label="Item type"><select value={form.kind} onChange={(event) => setForm({ ...form, kind: event.target.value as CatalogFormState["kind"] })}><option value="package">Package</option><option value="addon">Add-on</option></select></Field>
        <Field label="Name"><input required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Package or add-on name" /></Field>
        <Field label="Price · EGP"><input required type="number" min="0" step="0.01" value={form.price} onChange={(event) => setForm({ ...form, price: Number(event.target.value) })} /></Field>
        <Field label="Display order"><input type="number" min="0" step="1" value={form.sortOrder} onChange={(event) => setForm({ ...form, sortOrder: Number(event.target.value) })} /></Field>
        <Field label="Inputs" hint="One input per line" wide><textarea required rows={5} value={form.inputsText} onChange={(event) => setForm({ ...form, inputsText: event.target.value })} placeholder={"Videographer\nCamera\nModel"} /></Field>
        <Field label="Outputs" hint="One output per line" wide><textarea rows={5} value={form.outputsText} onChange={(event) => setForm({ ...form, outputsText: event.target.value })} placeholder={"Add the final deliverables here"} /></Field>
        {form.kind === "addon" && <><Field label="Applies to"><input value={form.appliesTo} onChange={(event) => setForm({ ...form, appliesTo: event.target.value })} placeholder="e.g. G1 Bundle" /></Field><Field label="Bundle total after add-on · EGP"><input type="number" min="0" step="0.01" value={form.bundleTotal ?? ""} onChange={(event) => setForm({ ...form, bundleTotal: event.target.value ? Number(event.target.value) : null })} /></Field></>}
        <label className="check-field field-wide"><input type="checkbox" checked={form.active} onChange={(event) => setForm({ ...form, active: event.target.checked })} /><span>Active and available to add to quotations</span></label>
      </div><div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setOpen(false)}>Cancel</button><button className="primary-button" disabled={busy}>{busy ? "Saving…" : editing ? "Save changes" : "Add item"}</button></div></form>
    </Modal>}
  </>;
}

function DocumentEditor({ type, companyKey, state, mutate, busy, editing, onDone, onDirtyChange, showToast, openWorkOrder }: { onDirtyChange: (dirty: boolean) => void; openWorkOrder: (id: number) => void; type: "invoice" | "quotation"; companyKey: CompanyKey; state: AppState; mutate: Mutation; busy: boolean; editing: DocumentRecord | null; onDone: () => void; showToast: (message: string) => void }) {
  const previewId = useId();
  const [previewVisible, setPreviewVisible] = useState(true);
  const [draft, setDraft] = useState<DocumentDraft>(() => editing && editing.type === type
    ? { id: editing.id, generatedCode: editing.generatedCode, type: editing.type, companyKey: editing.companyKey || "fmg", clientId: editing.clientId, categoryId: editing.categoryId, date: editing.date, validUntil: editing.validUntil, preparedBy: editing.preparedBy, currency: editing.currency, project: editing.project, status: editing.status, items: editing.items.map((item) => normalizedItem({ ...item, id: item.id || crypto.randomUUID() })), discount: editing.discount, tax: editing.tax, paymentTerms: editing.paymentTerms, notesExclusions: editing.notesExclusions }
    : draftFor(type, state.settings, companyKey));
  const [initialDraft] = useState(() => JSON.stringify(draft));
  useEffect(() => { onDirtyChange(JSON.stringify(draft) !== initialDraft); }, [draft, initialDraft, onDirtyChange]);
  const [generating, setGenerating] = useState(false);
  const client = state.clients.find((record) => record.id === draft.clientId);
  const category = state.categories.find((record) => record.id === draft.categoryId);
  const mediaGuideSelected = isMediaGuideCategory(category);
  const catalogBundles = state.quotationCatalog.filter((item) => item.kind === "package");
  const selectedBundleLine = draft.items.find((item) => item.kind === "package");
  const selectedBundle = catalogBundles.find((item) => item.id === selectedBundleLine?.catalogId || item.name === selectedBundleLine?.description);
  const activeBundles = catalogBundles.filter((item) => item.active);
  const availableAddons = state.quotationCatalog.filter((item) => item.kind === "addon" && item.active && draft.items.some(line => line.kind === "package" && (!item.appliesTo || item.appliesTo.toLowerCase() === line.description.toLowerCase())));
  const subtotal = draft.items.reduce((sum, item) => sum + Number(item.qty || 0) * Number(item.unitPrice || 0), 0);
  const rawTotal = subtotal - Number(draft.discount || 0) + Number(draft.tax || 0);
  const total = type === "invoice" ? rawTotal : Math.max(0, rawTotal);
  const provisionalCode = draft.generatedCode || editing?.generatedCode || (client && category ? `${(client.companyName || client.name).trim().replace(/[^A-Za-z0-9\u0600-\u06FF]+/g, "-").replace(/^-|-$/g, "")}-${type === "quotation" ? "Q" : ""}${category.prefix}${String((type === "quotation" ? category.quotationCounter || 0 : category.counter) + 1).padStart(4, "0")}` : "Select client + category");
  function patchDraft<Key extends keyof DocumentDraft>(key: Key, value: DocumentDraft[Key]) { setDraft((current) => ({ ...current, [key]: value })); }
  function catalogLineItem(item: QuotationCatalogItem, date: string): LineItem {
    return {
      id: crypto.randomUUID(),
      date,
      description: item.name,
      qty: 1,
      unit: item.kind === "addon" ? "Add-on" : "Package",
      unitPrice: item.price,
      kind: item.kind,
      catalogId: item.id,
      includedServices: [...item.inputs],
      inputs: [...item.inputs],
      outputs: [...item.outputs],
      appliesTo: item.appliesTo,
      bundleTotal: item.bundleTotal,
    };
  }
  function customItems(items: LineItem[]) {
    return items.filter((item) => item.kind === "custom" && (item.description.trim() || item.unitPrice !== 0 || item.inputs.length || item.outputs.length));
  }
  function selectCategory(categoryId: number) {
    setDraft((current) => {
      const nextCategory = state.categories.find((record) => record.id === categoryId);
      if (isMediaGuideCategory(nextCategory)) return { ...current, categoryId };
      const remaining = customItems(current.items);
      return { ...current, categoryId, items: remaining.length ? remaining : [emptyItem(current.date)] };
    });
  }
  function selectBundle(catalogId: number) {
    const bundle = activeBundles.find(item => item.id === catalogId);
    if (!bundle) return;
    setDraft(current => ({...current,currency:"EGP",items:[...current.items.filter(item => item.kind !== "custom" || item.description.trim() || item.unitPrice !== 0),catalogLineItem(bundle,current.date)]}));
  }
  function selectAddon(catalogId: number,parentBundleId:string) {
    const addon = availableAddons.find(item => item.id === catalogId);
    if (!addon) return;
    setDraft(current => ({...current,items:[...current.items,{...catalogLineItem(addon,current.date),parentBundleId,appliesTo:current.items.find(i=>i.id===parentBundleId)?.description||addon.appliesTo}]}));
  }
  async function submit() {
    if (!client || !category) return showToast("Choose a client and category first.");
    if (type === "quotation" && mediaGuideSelected && !selectedBundle) return showToast("Choose a Media Guide bundle first.");
    if (!draft.items.length || draft.items.some((item) => !item.description.trim())) return showToast("Add a description to every line item.");
    setGenerating(true);
    try {
      const firstPdf = await generateDocumentPdf(draft, client, category, provisionalCode);
      let next = await mutate({ action: "saveDocument", data: { ...draft, pdfBase64: pdfDataUri(firstPdf) } });
      const savedId = next.savedDocumentId ?? draft.id;
      let saved = next.documents.find((document) => document.id === savedId && document.type === type);
      if (!saved) throw new Error("The document was saved but its exact ID could not be confirmed. Check All Data before trying again.");
      const persistedId = saved.id, persistedCode = saved.generatedCode;
      setDraft(current => ({ ...current, id: persistedId, generatedCode: persistedCode }));
      let finalPdf = firstPdf;
      if (saved.generatedCode !== provisionalCode) {
        finalPdf = await generateDocumentPdf({ ...draft, id: saved.id, generatedCode: saved.generatedCode }, client, category, saved.generatedCode);
        next = await mutate({ action: "saveDocument", data: { ...draft, id: saved.id, pdfBase64: pdfDataUri(finalPdf) } });
        saved = next.documents.find((document) => document.id === saved?.id) ?? saved;
      }
      savePdf(finalPdf, saved.generatedCode);
      showToast(`${type === "invoice" ? "Invoice" : "Quotation"} ${saved.generatedCode} saved and downloaded.`);
      onDone();
    } catch (error) { showToast(error instanceof Error ? error.message : "Could not generate the PDF"); } finally { setGenerating(false); }
  }
  if (!state.clients.length) return <EmptyPanel icon={UsersRound} title="Add a client before creating a document" body="Client information is never typed twice. Add the client to your directory first, then return here." />;
  return <div className={cx("editor-layout", !previewVisible && "preview-hidden")} data-workspace-busy={generating ? "true" : undefined}>
    <section className="panel editor-panel">
      <div className="editor-preview-controls"><button type="button" className="secondary-button" onClick={() => setPreviewVisible((visible) => !visible)} aria-expanded={previewVisible} aria-controls={previewId}>{previewVisible ? <EyeOff size={16} /> : <Eye size={16} />}{previewVisible ? "Hide live preview" : "Show live preview"}</button></div>
      <div className={cx("document-brand-banner", draft.companyKey === "digital_empire" && "digital-empire")}><Image src={draft.companyKey === "digital_empire" ? "/digital-empire-logo.png" : "/fmg-logo-dark.png"} alt={companyNames[draft.companyKey]} width={380} height={130} unoptimized /><div><span>Issuing company</span><strong>{companyNames[draft.companyKey]}</strong></div></div>
      {editing && <div className="editing-banner"><FilePenLine size={17} /><span>You are editing <strong>{editing.generatedCode}</strong>. Its permanent code will not change.</span></div>}
      {editing && <div className="document-origin"><span>Created by <strong>{editing.createdByName || "Not recorded"}</strong>{editing.productionWorkOrderId ? " · From work-order approval" : ""}</span>{editing.productionWorkOrderId && <button className="secondary-button" onClick={() => openWorkOrder(editing.productionWorkOrderId!)}><ClipboardList size={16} /> WO-{String(editing.productionWorkOrderId).padStart(4, "0")}</button>}</div>}
      <div className="step-heading"><span>01</span><div><h2>Client & category</h2><p>The selected records drive contact details, numbering, and footer content.</p></div></div>
      <div className="form-grid editor-grid"><Field label="Select client"><select value={draft.clientId} onChange={(event) => patchDraft("clientId", Number(event.target.value))}><option value={0}>Choose a client</option>{state.clients.map((record) => <option key={record.id} value={record.id}>{record.companyName || record.name}</option>)}</select></Field><Field label="Select category"><select value={draft.categoryId} onChange={(event) => selectCategory(Number(event.target.value))}><option value={0}>Choose a category</option>{state.categories.map((record) => <option key={record.id} value={record.id}>{record.name} · {record.prefix}</option>)}</select></Field></div>
      {client && <div className="selected-client"><div className="avatar-soft">{initials(client.companyName || client.name)}</div><div><span>Client information</span><strong>{client.companyName || client.name}</strong><p>{client.ownerName} · {client.phone}{client.email ? ` · ${client.email}` : ""}</p></div><Check size={18} /></div>}
      <div className="step-heading"><span>02</span><div><h2>Document details</h2><p>Fields follow the uploaded FMG {type} template.</p></div></div>
      <div className="form-grid editor-grid"><Field label="Date"><DocumentDateInput required label="Document date" value={draft.date} onChange={(value) => { patchDraft("date", value); setDraft((current) => ({ ...current, items: current.items.map((item) => item.date ? item : { ...item, date: value }) })); }} /></Field><Field label="Valid until"><DocumentDateInput required label="Valid until" value={draft.validUntil} onChange={(value) => patchDraft("validUntil", value)} /></Field><Field label="Prepared by"><input value={draft.preparedBy} onChange={(event) => patchDraft("preparedBy", event.target.value)} /></Field><Field label="Currency"><select value={draft.currency} onChange={(event) => patchDraft("currency", event.target.value)}><option>EGP</option><option>USD</option><option>EUR</option><option>SAR</option><option>AED</option></select></Field>{type === "quotation" && <Field label="Project" wide><input value={draft.project} onChange={(event) => patchDraft("project", event.target.value)} placeholder="Project or campaign name" /></Field>}</div>
      {mediaGuideSelected && <><div className="step-heading"><span>03</span><div><h2>Media Guide bundles</h2><p>{type === "invoice" ? "Optional: choose a saved bundle or build the bundle manually in Scope & pricing below." : "Add one or more bundles, then choose their add-ons. Edit or remove each line below."}</p></div></div><section className="media-guide-selector"><div className="bundle-select-grid"><Field label="Bundle"><select value={0} onChange={(event) => selectBundle(Number(event.target.value))}><option value={0}>{type === "invoice" ? "Add a bundle · optional" : "Add a bundle"}</option>{activeBundles.map((item) => <option key={item.id} value={item.id}>{item.name} · {money(item.price, "EGP")}</option>)}</select></Field></div>{draft.items.filter(item => item.kind === "package").map(item => <div key={item.id} className="bundle-selection-summary"><div><span>Selected bundle</span><strong>{item.description}</strong><small>Inputs: {item.inputs.join(" · ")}{item.outputs.length ? ` · Outputs: ${item.outputs.join(" · ")}` : ""}</small></div><Field label="Add-on for this bundle"><select value={0} onChange={event=>selectAddon(Number(event.target.value),item.id)}><option value={0}>{availableAddons.some(a=>!a.appliesTo||a.appliesTo.toLowerCase()===item.description.toLowerCase())?"Add an add-on":"No add-ons available for this bundle"}</option>{state.quotationCatalog.filter(a=>a.kind==='addon'&&a.active&&(!a.appliesTo||a.appliesTo.toLowerCase()===item.description.toLowerCase())).map(a=><option key={a.id} value={a.id}>{a.name} · {money(a.price,'EGP')}</option>)}</select></Field><strong>{money(mediaBundleGroups(draft.items).find(g=>g.id===item.id)?.total||0, "EGP")}</strong><button type="button" className="delete-item" aria-label={`Remove ${item.description}`} onClick={() => patchDraft("items", draft.items.filter(line => !mediaBundleGroups(draft.items).find(g=>g.id===item.id)?.items.some(member=>member.id===line.id)))}><Trash2 size={15}/></button></div>)}</section></>}
      <div className="step-heading items-heading"><span>{mediaGuideSelected ? "04" : "03"}</span><div><h2>Scope & pricing</h2><p>{type === "invoice" ? "Add line items; use a negative unit price to apply previous client credit." : "Add or remove line items. Totals update automatically."}</p></div><button className="secondary-button" onClick={() => patchDraft("items", [...draft.items, {...emptyItem(draft.date),fontSize:draft.items[0]?.fontSize,tableFormat:draft.items[0]?.tableFormat,formatting:Object.fromEntries(Object.entries(draft.items[0]?.formatting || {}).map(([key,value])=>[key,{...value,marks:[]}]))}])}><Plus size={16} /> Add item</button></div>
      <DocumentItemsEditor items={draft.items} type={type} media={mediaGuideSelected} currency={draft.currency} onChange={items=>patchDraft("items",items)} />
      <div className={cx("document-bottom", type === "invoice" && "document-bottom-invoice")}>{type === "quotation" && <div className="document-notes"><Field label="Payment terms"><input value={draft.paymentTerms} onChange={(event) => patchDraft("paymentTerms", event.target.value)} placeholder="e.g. 50% advance · 50% upon completion" /></Field><Field label="Notes / exclusions"><textarea value={draft.notesExclusions} onChange={(event) => patchDraft("notesExclusions", event.target.value)} rows={3} placeholder="Optional notes shown on the quotation" /></Field></div>}<div className="totals-card"><div><span>Subtotal</span><strong>{money(subtotal, draft.currency)}</strong></div><div><span>Discount</span><input type="number" min="0" step="0.01" value={draft.discount} onChange={(event) => patchDraft("discount", Number(event.target.value))} /></div><div><span>Tax / VAT</span><input type="number" min="0" step="0.01" value={draft.tax} onChange={(event) => patchDraft("tax", Number(event.target.value))} /></div><div className="grand-total"><span>Grand total</span><strong>{money(total, draft.currency)}</strong></div></div></div>
      {type === "invoice" && <div className="invoice-account-note"><CircleDollarSign size={19} aria-hidden="true" /><div><strong>{editing?.ledgerPosted ? "Already in the client account" : "Send to the client account when ready"}</strong><p>{editing?.ledgerPosted ? "Saved edits update this invoice’s existing account entry." : "Save the invoice. An administrator can then use Send To in All Data to add it as a debit. Record payments in Treasury or Client Accounts."}</p></div></div>}
      <div className="editor-actions"><span><Clock3 size={15} /> Code: <strong>{provisionalCode}</strong></span><button className="primary-button generate-button" onClick={submit} disabled={busy || generating}><Printer size={17} /> {generating ? "Generating PDF…" : editing ? "Update & download PDF" : `Generate ${type} PDF`}</button></div>
    </section>
    {previewVisible && <aside id={previewId} className="preview-panel"><div className="preview-toolbar"><span><Eye size={16} /> Live preview</span><span>A4</span></div><DocumentPreview draft={draft} client={client} category={category} code={provisionalCode} /></aside>}
  </div>;
}

function DocumentPreview({ draft, client, category, code }: { draft: DocumentDraft; client?: Client; category?: Category; code: string }) {
  const subtotal = draft.items.reduce((sum, item) => sum + item.qty * item.unitPrice, 0);
  const total = subtotal - draft.discount + draft.tax;
  const digitalEmpire = draft.companyKey === "digital_empire";
  const mediaGuideDocument = isMediaGuideCategory(category);
  const showPaymentNotes = draft.type === "quotation";


  const catalogTable = (items: LineItem[], nameLabel: string, groupIndex:number) => <DocumentTablePreview groupNumber={groupIndex+1} showHeader={groupIndex===0} items={items} type={draft.type} media currency={draft.currency} nameLabel={nameLabel} />;
  return <div className={cx("paper-preview", digitalEmpire && "digital-empire")}>
    <div className="paper-slash" />
    <header><Image src={digitalEmpire ? "/digital-empire-logo.png" : "/fmg-logo-dark.png"} alt={companyNames[draft.companyKey]} width={digitalEmpire ? 900 : 380} height={130} unoptimized /><div><strong>{draft.type.toUpperCase()}</strong><span>{digitalEmpire ? "BRANDING • CONTENT • PERFORMANCE" : "CREATIVE • DIGITAL • PRODUCTION"}</span></div></header>
    <h4><i />{draft.type.toUpperCase()} INFORMATION /</h4>
    <div className="paper-grid"><b>{draft.type === "invoice" ? "INVOICE NO." : "QUOTATION NO."}</b><span>{code}</span><b>DATE</b><span>{formatDocumentDate(draft.date) || "—"}</span><b>VALID UNTIL</b><span>{formatDocumentDate(draft.validUntil) || "—"}</span><b>PREPARED BY</b><span>{draft.preparedBy || "—"}</span></div>
    <h4><i />CLIENT INFORMATION /</h4>
    <div className="paper-grid"><b>CLIENT / COMPANY</b><span>{client?.companyName || client?.name || "Choose client"}</span><b>CONTACT PERSON</b><span>{client?.ownerName || "—"}</span><b>EMAIL</b><span>{client?.email || "—"}</span><b>PHONE</b><span>{client?.phone || "—"}</span></div>
    {mediaGuideDocument ? <><h4><i />JEWELRY PACKAGES · 2026 /</h4><p className="paper-marketing">Curated production packages for jewelry brands · prices in Egyptian pounds.</p>{mediaBundleGroups(draft.items).map((group,groupIndex)=><section key={group.id} className="paper-bundle-group">{catalogTable(group.items, "BUNDLE / ADD-ON",groupIndex)}</section>)}</> : <><h4><i />SCOPE & PRICING /</h4><DocumentTablePreview items={draft.items} type={draft.type} media={false} currency={draft.currency} /></>}
    <div className="paper-totals"><span>SUBTOTAL <b>{subtotal.toLocaleString()} {draft.currency}</b></span><span>DISCOUNT <b>{draft.discount.toLocaleString()}</b></span><span>GRAND TOTAL <b>{total.toLocaleString()} {draft.currency}</b></span></div>
    {showPaymentNotes && <section className="paper-payment-notes"><div><b>PAYMENT TERMS</b><span>{draft.paymentTerms.trim() || "—"}</span></div><div><b>NOTES / EXCLUSIONS</b><span>{draft.notesExclusions.trim() || "—"}</span></div></section>}
    <footer><p>{category?.footerText1 || "Category footer line 1"}</p><p>{category?.footerText2 || "Category footer line 2"}</p><strong>{digitalEmpire ? "THE DIGITAL EMPIRE • POWERED BY FMG AGENCY" : "FMG AGENCY • SUPERHEROES WHO CREATE"}</strong></footer>
  </div>;
}

function DataPanel({ canSendInvoices, canConvert, state, mutate, busy, showToast, editDocument, openWorkOrder }: { canSendInvoices: boolean; canConvert: boolean; openWorkOrder: (id: number) => void; state: AppState; mutate: Mutation; busy: boolean; showToast: (message: string) => void; editDocument: (document: DocumentRecord) => void }) {

  const [previewDocument, setPreviewDocument] = useState<DocumentRecord | null>(null);
  const [pendingStatuses, setPendingStatuses] = useState<Record<number, string>>({});
  const [tab, setTab] = useState<"all" | "invoice" | "quotation">("all"); const [query, setQuery] = useState(""); const [category, setCategory] = useState<string[]>([]); const [status, setStatus] = useState<string[]>([]); const [sort, setSort] = useState("newest");
  const searched = useMemo(() => [...state.documents, ...(state.deletedDocuments || [])].filter((document) => [document.generatedCode, document.clientName, document.companyName, document.categoryName, document.createdByName || "", document.productionWorkOrderId ? `WO-${String(document.productionWorkOrderId).padStart(4, "0")}` : ""].some((value) => value.toLowerCase().includes(query.trim().toLowerCase()))), [state.documents, state.deletedDocuments, query]);
  const matchesTab = (document: DocumentRecord) => tab === "all" || document.type === tab;
  const matchesCategory = (document: DocumentRecord) => matchesFilter(category, document.categoryId);
  const matchesStatus = (document: DocumentRecord) => matchesFilter(status, documentArchiveState(document));
  const categoryOptions = searched.filter((document) => matchesTab(document) && matchesStatus(document));
  const statusOptions = searched.filter((document) => matchesTab(document) && matchesCategory(document));
  const tabOptions = searched.filter((document) => matchesCategory(document) && matchesStatus(document));
  const filtered = searched.filter((document) => matchesTab(document) && matchesCategory(document) && matchesStatus(document)).sort((a, b) => sort === "amount" ? b.total - a.total : sort === "client" ? (a.companyName || a.clientName).localeCompare(b.companyName || b.clientName) : new Date(b.date).getTime() - new Date(a.date).getTime());
  const totals=filteredDocumentTotals(filtered);
  async function setDocumentStatus(document: DocumentRecord, nextStatus: string) {
    if (document.type !== "quotation" || busy || pendingStatuses[document.id] !== undefined) return;
    setPendingStatuses(current => ({ ...current, [document.id]: nextStatus }));
    try {
      await mutate({ action: "setDocumentStatus", id: document.id, status: nextStatus });
      showToast("Document status updated.");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not update status");
    } finally {
      setPendingStatuses(current => {
        const next = { ...current };
        delete next[document.id];
        return next;
      });
    }
  }
  async function convertQuotation(document: DocumentRecord) {
    if (!document.convertedInvoiceId && !window.confirm('Create a Draft invoice from '+document.generatedCode+'? The quotation will be kept.')) return;
    try {
      const updated = document.convertedInvoiceId ? state : await mutate({action:"convertQuotation",id:document.id});
      const invoice = updated.documents.find(item=>item.sourceQuotationId===document.id || item.id===document.convertedInvoiceId);
      if (!invoice) throw new Error("Could not find the converted invoice. Refresh and try again.");
      editDocument(invoice); showToast("Invoice "+invoice.generatedCode+" is ready to review.");
    } catch(error) { showToast(error instanceof Error ? error.message : "Could not convert quotation"); }
  }
  async function remove(document: DocumentRecord) { if (!window.confirm(`Delete ${document.generatedCode}? Its serial will remain visible as a deleted record.`)) return; try { await mutate({ action: "deleteDocument", id: document.id }); showToast("Document deleted. Its serial has been preserved."); } catch (error) { showToast(error instanceof Error ? error.message : "Could not delete document"); } }
  return <><section className="panel data-panel"><div className="data-tabs"><button className={tab === "all" ? "active" : ""} onClick={() => { setTab("all"); setStatus([]); }}>All documents <span>{tabOptions.length}</span></button><button className={tab === "invoice" ? "active" : ""} onClick={() => { setTab("invoice"); setStatus([]); }}>Invoices <span>{tabOptions.filter((item) => item.type === "invoice").length}</span></button><button className={tab === "quotation" ? "active" : ""} onClick={() => { setTab("quotation"); setStatus([]); }}>Quotations <span>{tabOptions.filter((item) => item.type === "quotation").length}</span></button></div><div className="filters-row" data-auto-reload-safe-input="true"><div className="filter-search"><Search size={17} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search code, client or creator" /></div><MultiSelectFilter label="Category" ariaLabel="Filter documents by category" value={category} onChange={setCategory} allLabel={`All categories - ${categoryOptions.length}`} options={state.categories.map(record => ({value: String(record.id), label: `${record.name} - ${categoryOptions.filter(document => document.categoryId === record.id).length}`}))} /><MultiSelectFilter label={tab === "invoice" ? "Client account" : "Account / status"} ariaLabel={tab === "invoice" ? "Filter invoices by client account" : "Filter documents by account or quotation status"} value={status} onChange={setStatus} allLabel={`${tab === "invoice" ? "All invoices" : "All records"} - ${statusOptions.length}`} options={documentArchiveFilters(tab).map(({value,label}) => ({value, label: `${label} - ${statusOptions.filter(document => documentArchiveState(document) === value).length}`}))} /><select value={sort} onChange={(event) => setSort(event.target.value)}><option value="newest">Newest first</option><option value="amount">Highest value</option><option value="client">Client A–Z</option></select></div><div className="archive-results-summary" role="status" aria-live="polite">Total: <strong>{filtered.length}</strong><span>{filtered.length === 1 ? "document" : "documents"} shown</span><div className="filtered-value"><span className="filtered-value-label">Filtered value<small>Deleted documents excluded</small></span>{Object.entries(totals).length?Object.entries(totals).map(([currency,total])=><strong key={currency}>{money(total,currency)}</strong>):<strong>0</strong>}</div></div>{filtered.length ? <div className="table-scroll"><table className="data-table document-table"><thead><tr><th scope="col">#</th><th>Document</th><th>Created by</th><th>Client</th><th>Category</th><th>Date</th><th>Amount</th><th>{tab === "invoice" ? "Client account" : tab === "quotation" ? "Status" : "Account / status"}</th><th>Actions</th></tr></thead><tbody>{filtered.map((document, index) => <tr key={document.id} className={document.deletedAt ? "deleted-document-row" : ""}><td className="document-row-number">{index + 1}</td><td><div className="document-code"><span className={document.type}>{document.type === "invoice" ? <ReceiptText size={17} /> : <FileText size={17} />}</span><span><strong>{document.generatedCode}</strong>{document.deletedAt && <small>Deleted · serial reserved</small>}<small>{companyNames[document.companyKey || "fmg"]} · {document.type}</small></span></div></td><td><strong className="table-main">{document.createdByName || "Not recorded"}</strong>{document.productionWorkOrderId && <small className="table-sub">From work-order approval</small>}</td><td><strong className="table-main">{document.companyName || document.clientName}</strong><small className="table-sub">{document.ownerName}</small></td><td><span className="category-pill">{document.categoryPrefix}</span> {document.categoryName}</td><td>{prettyDate(document.date)}</td><td><strong className="table-main">{money(document.total, document.currency)}</strong>{document.type==="invoice"&&!document.deletedAt&&<><small className="table-sub">Paid: {money(document.paid || 0,document.currency)}</small><small className="table-sub">Remaining: {money(document.remaining ?? document.total,document.currency)}</small></>}</td><td>{document.deletedAt ? <span>Deleted</span> : document.type === "invoice" ? <InvoiceSendAction document={document} disabled={busy} canSend={canSendInvoices} onError={showToast} onSend={async confirmExcluded => { await mutate({action:"sendInvoiceToLedger",id:document.id,version:document.ledgerVersion,confirmExcluded}); showToast(`Invoice added to ${document.companyName || document.clientName}’s account as a debit.`); }} /> : <select className="status-select" aria-label={`Quotation status for ${document.generatedCode}`} value={pendingStatuses[document.id] ?? document.status} onChange={(event) => setDocumentStatus(document, event.currentTarget.value)} disabled={busy || pendingStatuses[document.id] !== undefined} aria-busy={pendingStatuses[document.id] !== undefined}>{["Draft", "Sent", "Approved", "Paid", "Rejected"].map((record) => <option key={record}>{record}</option>)}</select>}</td><td>{document.deletedAt ? <span>Deleted record</span> : <div className="document-actions">{document.type === "quotation" && canConvert && <button className="linked-work-order" disabled={busy} onClick={()=>convertQuotation(document)} title={document.convertedInvoiceId ? "Open converted invoice" : "Convert quotation to invoice"}><ReceiptText size={16}/>{document.convertedInvoiceId ? "View invoice" : "Convert to invoice"}</button>}{document.productionWorkOrderId && <button className="linked-work-order" onClick={() => openWorkOrder(document.productionWorkOrderId!)} title="Open linked work order"><ClipboardList size={16} /> WO-{String(document.productionWorkOrderId).padStart(4, "0")}</button>}<button onClick={() => setPreviewDocument(document)} title="Preview"><Eye size={16} /></button><a href={`/api/pdf/${document.id}?download=1`} title="Download"><Download size={16} /></a><button onClick={() => editDocument(document)} title="Edit"><Pencil size={16} /></button><button className="danger" onClick={() => remove(document)} title="Delete"><Trash2 size={16} /></button></div>}</td></tr>)}</tbody></table></div> : <EmptyPanel icon={FolderKanban} title={state.documents.length ? "No documents match these filters" : "Your archive is ready"} body={state.documents.length ? "Clear a filter or try a different search." : "Every generated invoice and quotation will be permanently stored here."} />}</section>{previewDocument && <DocumentPdfPreview key={previewDocument.id} id={previewDocument.id} code={previewDocument.generatedCode} onClose={() => setPreviewDocument(null)} />}</>;
}

function SettingsPanel({ settings, mutate, busy, showToast, authUsername, onCredentialsChanged }: { settings: Settings; mutate: Mutation; busy: boolean; showToast: (message: string) => void; authUsername: string; onCredentialsChanged: (username: string) => void }) {
  const schema = z.object({ agencyName: z.string().min(1), defaultCurrency: z.string().min(1), preparedBy: z.string().min(1), defaultPaymentTerms: z.string(), defaultTax: z.number().min(0).max(100), phone: z.string(), email: z.union([z.string().email(), z.literal("")]), address: z.string() });
  type Input = z.infer<typeof schema>;
  const form = useForm<Input>({ resolver: zodResolver(schema), values: { agencyName: settings.agencyName, defaultCurrency: settings.defaultCurrency, preparedBy: settings.preparedBy, defaultPaymentTerms: settings.defaultPaymentTerms, defaultTax: settings.defaultTax, phone: settings.phone, email: settings.email, address: settings.address } });
  const submit = form.handleSubmit(async (data) => { try { await mutate({ action: "updateSettings", data }); showToast("Workspace settings saved."); } catch (error) { showToast(error instanceof Error ? error.message : "Could not save settings"); } });
  return <div className="settings-stack"><form className="settings-layout" onSubmit={submit}><section className="panel settings-card"><div className="settings-heading"><div className="settings-icon"><Building2 size={20} /></div><div><h2>Agency profile</h2><p>Defaults used when preparing FMG documents.</p></div></div><div className="form-grid"><Field label="Agency name"><input {...form.register("agencyName")} /></Field><Field label="Prepared by"><input {...form.register("preparedBy")} /></Field><Field label="Phone" hint="Optional"><input {...form.register("phone")} placeholder="+20…" /></Field><Field label="Email" hint="Optional"><input {...form.register("email")} placeholder="finance@fmg.agency" /></Field><Field label="Address" wide hint="Optional"><input {...form.register("address")} placeholder="Agency address" /></Field></div></section><section className="panel settings-card"><div className="settings-heading"><div className="settings-icon yellow"><CircleDollarSign size={20} /></div><div><h2>Document defaults</h2><p>These values prefill new invoices and quotations.</p></div></div><div className="form-grid"><Field label="Default currency"><select {...form.register("defaultCurrency")}><option>EGP</option><option>USD</option><option>EUR</option><option>SAR</option><option>AED</option></select></Field><Field label="Default tax / VAT %"><input type="number" min="0" max="100" step="0.01" {...form.register("defaultTax", { valueAsNumber: true })} /></Field><Field label="Default payment terms" wide><textarea rows={3} {...form.register("defaultPaymentTerms")} /></Field></div></section><section className="settings-save"><div><Check size={16} /><span>Changes apply to new documents. Existing PDFs stay unchanged.</span></div><button className="primary-button" disabled={busy}>{busy ? "Saving…" : "Save settings"}</button></section></form><LoginCredentialsPanel key={authUsername} username={authUsername} allowUsernameChange onChanged={onCredentialsChanged} /></div>;
}

function Field({ label, hint, error, wide, children }: { label: string; hint?: string; error?: string; wide?: boolean; children: React.ReactNode }) {
  return <label className={cx("field", wide && "field-wide", error && "field-error")}><span>{label}{hint && <small>{hint}</small>}</span>{children}{error && <em>{error}</em>}</label>;
}

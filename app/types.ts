import type { AccessPermission } from "./lib/permissions";
import type { TaskTiming } from "./lib/task-timing";

export type CompanyKey = "fmg" | "digital_empire";

export type Client = {
  id: number;
  name: string;
  companyName: string;
  ownerName: string;
  phone: string;
  email: string;
  address: string;
  notes: string;
  agencyKey: CompanyKey;
  lifecycleStatus: "active" | "inactive" | "hold" | "shoot" | "prospect";
  activity: string;
  startDate: string;
  paymentSchedule: string;
  monthlyFee: number;
  clientType?: "retainer" | "project";
  postTrialMonthlyFee?: number | null;
  trialEnabled?: boolean;
  trialRevision?: number;
  directoryVersion?: number;
  contractName?: string;
  contractAvailable?: boolean;
  contractUpdatedAt?: string;
  contractStatus: "contract" | "no_contract" | "not_set";
  relationshipStage: "new" | "old" | "";
  portalLogoAvailable?: boolean;
  portalLogoUpdatedAt?: string;
  createdAt: string;
  updatedAt: string;
};

export type Category = {
  id: number;
  name: string;
  prefix: string;
  footerText1: string;
  footerText2: string;
  counter: number;
  quotationCounter?: number;
  createdAt: string;
  updatedAt: string;
};

export type TextMark = { start: number; end: number; fontSize?: number; bold?: boolean };
export type CellFormat = { fontSize?: number; bold?: boolean; align?: "left" | "center" | "right"; marks?: TextMark[] };
export type DocumentTextField = "description" | "includedServices" | "inputs" | "outputs" | "unit" | "qty" | "unitPrice" | "total" | "number";
export type LineItem = {
  parentBundleId?:string;
  id: string;
  date: string;
  description: string;
  textAlign?: "left" | "center" | "right";
  fontSize?: number;
  formatting?: Partial<Record<DocumentTextField, CellFormat>>;
  tableFormat?: CellFormat;
  qty: number;
  unit: string;
  unitPrice: number;
  kind: "package" | "addon" | "custom";
  catalogId: number | null;
  includedServices: string[];
  inputs: string[];
  outputs: string[];
  appliesTo: string;
  bundleTotal: number | null;
};

export type QuotationCatalogItem = {
  id: number;
  kind: "package" | "addon";
  name: string;
  price: number;
  includedServices: string[];
  inputs: string[];
  outputs: string[];
  appliesTo: string;
  bundleTotal: number | null;
  active: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export type DocumentRecord = {
  /** True only when this invoice contributes one debit to the client ledger. */
  ledgerPosted?: boolean;
  ledgerExcluded?: boolean;
  ledgerVersion?: string;
  paid?: number;
  remaining?: number;
  deletedAt?: string;
  id: number;
  type: "invoice" | "quotation";
  companyKey: CompanyKey;
  generatedCode: string;
  clientId: number;
  categoryId: number;
  clientName: string;
  companyName: string;
  ownerName: string;
  phone: string;
  email: string;
  address: string;
  categoryName: string;
  categoryPrefix: string;
  footerText1: string;
  footerText2: string;
  date: string;
  validUntil: string;
  preparedBy: string;
  currency: string;
  project: string;
  status: string;
  items: LineItem[];
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  paymentTerms: string;
  notesExclusions: string;
  pdfKey: string;
  createdAt: string;
  updatedAt: string;
  sourceQuotationId?: number | null;
  convertedInvoiceId?: number | null;
  productionWorkOrderId?: number | null;
  createdByUserId?: number | null;
  createdByName?: string;
};

export type Settings = {
  id: number;
  agencyName: string;
  defaultCurrency: string;
  preparedBy: string;
  defaultPaymentTerms: string;
  defaultTax: number;
  phone: string;
  email: string;
  address: string;
  updatedAt: string;
};

export type AppState = {
  /** Exact document affected by this save response; absent on normal reads. */
  savedDocumentId?: number;
  deletedDocuments?: DocumentRecord[];
  clients: Client[];
  categories: Category[];
  documents: DocumentRecord[];
  quotationCatalog: QuotationCatalogItem[];
  settings: Settings;
};

export type ClientFinancialTransactionType = "charge" | "payment" | "credit" | "refund";

export type ClientFinancialTransaction = {
  id: number;
  clientId: number;
  documentId: number | null;
  documentCode: string;
  type: ClientFinancialTransactionType;
  amount: number;
  currency: string;
  transactionDate: string;
  paymentMethod: string;
  reference: string;
  notes: string;
  sourceKey: string;
  createdBy: number | null;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
};

export type ClientAccountDocument = {
  id: number;
  type: "invoice" | "quotation";
  companyKey: CompanyKey;
  generatedCode: string;
  date: string;
  validUntil: string;
  project: string;
  status: string;
  total: number;
  currency: string;
  paid: number;
  credited: number;
  refunded: number;
  remaining: number;
  inferredPaid: number;
  ledgerPosted?: boolean;
  ledgerExcluded?: boolean;
};

export type ClientAccountCurrencySummary = {
  currency: string;
  totalInvoiced: number;
  totalCharges: number;
  draftValue: number;
  totalPaid: number;
  totalCredited: number;
  totalRefunded: number;
  outstanding: number;
  clientCredit: number;
};

export type ClientAccountState = {
  client: Client;
  invoices: ClientAccountDocument[];
  quotations: ClientAccountDocument[];
  transactions: ClientFinancialTransaction[];
  summaries: ClientAccountCurrencySummary[];
};

export type ClientMonthlyRetainerStatus = "planned" | "confirmed" | "paused";

export type ClientMonthlyRetainer = {
  id: number;
  clientId: number;
  year: number;
  month: number;
  amount: number;
  status: ClientMonthlyRetainerStatus;
  notes: string;
  sourceKey: string;
  createdAt: string;
  updatedAt: string;
};

export type ClientFinanceSummary = {
  clientId: number;
  totalInvoiced: number;
  totalCharges: number;
  totalPaid: number;
  totalCredited: number;
  totalRefunded: number;
  balance: number;
  plannedYear: number;
  currentMonthPlan: number;
};

export type ClientFinanceState = {
  year: number;
  clients: Client[];
  retainers: ClientMonthlyRetainer[];
  summaries: ClientFinanceSummary[];
  importedWorkbook: boolean;
};

export type ClientPortalPlanPart = {
  id: number;
  clientId: number;
  year: number;
  month: number;
  part: 1 | 2;
  title: string;
  url: string;
  notes: string;
  published: boolean;
  createdBy: number | null;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
};

export type ClientPortalFinancialEntry = {
  key: string;
  date: string;
  description: string;
  category: string;
  debitCents: number;
  creditCents: number;
  balanceCents: number;
  isOpening: boolean;
  reference: string;
  paymentMethod: string;
  documentId: number | null;
};

export type ClientPortalFinancialCurrency = {
  currency: string;
  openingCents: number;
  debitCents: number;
  creditCents: number;
  balanceCents: number;
  entries: ClientPortalFinancialEntry[];
};

export type ClientPortalState = {
  planning?: {
    canEditPresetTiming: boolean;
    managers?: {id:number; displayName:string}[];
    managerId: number | null;
    designers: {id:number; displayName:string}[];
    schedules: {slot:string; startAt:string; deadlineAt:string; designerId:number; status:string; hasPresetTiming:boolean}[];
  };
  viewerMode: "client" | "staff";
  client: Client | null;
  clients: Array<Client & { portalUsername: string }>;
  year: number;
  years: number[];
  invoices: ClientAccountDocument[];
  summaries: ClientAccountCurrencySummary[];
  financials?: { year: number; accounts: ClientPortalFinancialCurrency[] } | null;
  plans: ClientPortalPlanPart[];
};

export type Employee = {
  id: number;
  biometricCode: string;
  name: string;
  title: string;
  department: string;
  email: string;
  phone: string;
  hireDate: string;
  baseSalary: number;
  monthlyCommission: number;
  monthlyDeduction: number;
  active: boolean;
  notes: string;
  createdAt: string;
  updatedAt: string;
};

export type HrPolicy = {
  id: number;
  policyVersion: number;
  currency: string;
  salaryDivisor: number;
  workdayMinutes: number;
  workdayStartsAt: string;
  freeArrivalUntil: string;
  minorLateUntil: string;
  quarterDayUntil: string;
  workdayEndsAt: string;
  overtimeStartsAt: string;
  overtimeApprovalAfter: string;
  overtimeArrivalCutoff: string;
  minutePenaltyMultiplier: number;
  overtimeMultiplier: number;
  earlyOvertimeMultiplier: number;
  fridayMultiplier: number;
  earlyLeaveDayMultiplier: number;
  unpaidLeaveDayMultiplier: number;
  urgentLeaveDeadline: string;
  urgentLeaveYearLimit: number;
  sickReportAfterDays: number;
  resortLeaveDays: number;
  resortNoticeDays: number;
  normalLeaveNoticeDays: number;
  absenceDeductionEnabled: boolean;
  absenceDayMultiplier: number;
  updatedAt: string;
};

export type AttendanceStatus = "present" | "incomplete" | "absent" | "friday" | "vacation" | "occasional_leave" | "resort_leave" | "sick_leave" | "urgent_leave" | "normal_leave" | "assignment";

export type AttendanceRecord = {
  isRestDay?: boolean;
  salaryFactors?: Partial<Record<"lateDeduction" | "earlyLeaveDeduction" | "leaveDeduction" | "overtimePay" | "fridayPay", number>>;
  id: number;
  importId: number | null;
  employeeId: number;
  employeeName: string;
  biometricCode: string;
  workDate: string;
  firstIn: string;
  lastOut: string;
  lastOutNextDay?: boolean;
  punches: string[];
  status: AttendanceStatus;
  lateExcused: boolean;
  earlyLeaveExcused: boolean;
  leavePaid: boolean;
  overtimeApproved: boolean;
  earlyOvertimeApproved: boolean;
  notes: string;
  lateMinutes: number;
  penaltyMinutes: number;
  earlyLeaveMinutes: number;
  paidWeekendMinutes?: number;
  paidWeekendMissionMinutes?: number;
  normalOvertimeMinutes: number;
  overtimeMinutes: number;
  earlyOvertimeMinutes: number;
  missionOvertimeMinutes: number;
  normalMissionMinutes: number;
  earlyMissionMinutes: number;
  totalMissionMinutes: number;
  lateDeduction: number;
  earlyLeaveDeduction: number;
  leaveDeduction: number;
  overtimePay: number;
  fridayPay: number;
  createdAt: string;
  updatedAt: string;
};

export type AttendanceImport = {
  id: number;
  fileName: string;
  periodStart: string;
  periodEnd: string;
  employeeCount: number;
  recordCount: number;
  createdEmployees: number;
  importedAt: string;
};

export type PayrollAdjustment = {
  days?: number;
  id: number;
  employeeId: number;
  employeeName: string;
  periodMonth: string;
  type: "commission" | "bonus" | "allowance" | "deduction";
  label: string;
  amount: number;
  notes: string;
  createdAt: string;
};

export type PayrollSummary = {
  employeeId: number;
  employeeName: string;
  title: string;
  baseSalary: number;
  monthlyCommission: number;
  monthlyDeduction: number;
  manualAdditions: number;
  manualDeductions: number;
  lateDeduction: number;
  earlyLeaveDeduction: number;
  leaveDeduction: number;
  attendanceDeduction: number;
  overtimePay: number;
  fridayPay: number;
  netSalary: number;
  presentDays: number;
  absentDays: number;
  incompleteDays: number;
  lateDays: number;
  earlyLeaveDays: number;
  unpaidLeaveDays: number;
  lateMinutes: number;
  paidWeekendMinutes?: number;
  paidWeekendMissionMinutes?: number;
  normalOvertimeMinutes: number;
  overtimeMinutes: number;
  earlyOvertimeMinutes: number;
  missionOvertimeMinutes: number;
  normalMissionMinutes: number;
  earlyMissionMinutes: number;
  totalMissionMinutes: number;
};

export type HrState = {
  month: string;
  employees: Employee[];
  policy: HrPolicy;
  attendance: AttendanceRecord[];
  imports: AttendanceImport[];
  adjustments: PayrollAdjustment[];
  payroll: PayrollSummary[];
};

export type ManagedUser = {
  id: number;
  username: string;
  displayName: string;
  roleLabel: string;
  isAdmin: boolean;
  active: boolean;
  permissions: AccessPermission[];
  employeeId: number | null;
  employeeName: string;
  clientId: number | null;
  clientName: string;
  createdAt: string;
  updatedAt: string;
};

export type EmployeeRequestType = "friday_work" | "friday_exchange" | "leave" | "early_leave" | "late_arrival" | "mission" | "overtime" | "early_arrival";
export type EmployeeRequestStatus = "pending" | "approved" | "rejected" | "cancelled";
export type EmployeeLeaveKind = "vacation" | "occasional_leave" | "resort_leave" | "sick_leave" | "urgent_leave" | "normal_leave";

export type RequestApprovalStep = {key:string;name:string;userId:number|null;approvedAt:string;note:string};
export type EmployeeRequest = {
  approvalSteps?:RequestApprovalStep[];
  canReview?:boolean;
  limitExceeded?: boolean;
  limitValue?: number | null;
  isManual?: boolean;
  dayType?: "normal" | "holiday";
  reason?: "sick" | "normal" | "other";
  id: number;
  employeeId: number;
  employeeName: string;
  employeeTitle: string;
  requesterUserId: number;
  requesterName: string;
  type: EmployeeRequestType;
  leaveKind: EmployeeLeaveKind;
  dateFrom: string;
  dateTo: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  leavePaid: boolean | null;
  details: string;
  attachmentName: string;
  attachmentType: string;
  hasAttachment: boolean;
  status: EmployeeRequestStatus;
  assignedReviewerId: number | null;
  assignedReviewerName: string;
  reviewerNote: string;
  reviewedByUserId: number | null;
  reviewedByName: string;
  reviewedAt: string;
  createdAt: string;
  updatedAt: string;
};

export type RequestReviewer = {
  id: number;
  displayName: string;
  roleLabel: string;
};

export type RequestLimitRule = { teamName?:string;scopeId?:string;memberIds?:number[];employeeId:number;type:EmployeeRequestType;maxRequests:number;overflowMode:"block"|"warn" };
export type RequestsState = {
  sharedUsage?:{type:EmployeeRequestType;month:string;used:number}[];
  requestLimits?: RequestLimitRule[];
  limitEmployees?: {id:number;name:string;active:number}[];
  requests: EmployeeRequest[];
  reviewers: RequestReviewer[];
  overtimeStartsAt: string;
  workdayStartsAt: string;
  overtimeApprovalAfter: string;
  earlyOvertimeMultiplier: number;
  urgentLeaveDeadline: string;
  urgentLeaveYearLimit: number;
  sickReportAfterDays: number;
  resortLeaveDays: number;
  resortNoticeDays: number;
  normalLeaveNoticeDays: number;
  employeeId: number | null;
  employeeName: string;
  isAdmin: boolean;
  userId: number;
  pendingCount: number;
};

export type NotificationTargetView = "standard-tasks" | "client-portal-admin" | "dashboard" | "work-order" | "requests" | "tasks" | "invoice" | "quotation";

export type SystemNotification = {
  id: number;
  type: string;
  title: string;
  message: string;
  targetView: NotificationTargetView;
  entityId: number | null;
  read: boolean;
  createdAt: string;
};

export type NotificationsState = {
  notifications: SystemNotification[];
  unreadCount: number;
  pushConfigured: boolean;
  vapidPublicKey: string;
};

export type TaskReference = {
  label: string;
  url: string;
};

export type AgencyTaskStatus = "assigned" | "review" | "submitted";

export type TaskAssignee = {
  id: number;
  displayName: string;
  username: string;
  roleLabel: string;
  employeeId: number | null;
  employeeTitle: string;
};

export type TaskGridCell = "design" | "carousel" | "video";
export type TaskTeamMember = { id: number; displayName: string; roleLabel: string; part?: string };
export type TaskSubmission = { userId: number; userName: string; part: string; method: string; url: string; notes: string; submittedAt: string; lateMinutes: number };
export type AgencyTask = {
  timing: TaskTiming;
  revisions?: {userId:number;reviewer:string;note:string;date:string;delivery:string}[];
  reviewRequired?: boolean;
  creatorApproval?: string;
  adminApproval?: string;
  planTask?: boolean;
  planSlot?: string;
  submissions: TaskSubmission[];
  gridCells: TaskGridCell[];
  gridPostNotes: string[];
  assignedUsers: TaskTeamMember[];
  submissionMethod: string;
  submissionNotes: string;
  submittedByName: string;
  id: number;
  title: string;
  details: string;
  brief: string;
  notes: string;
  gridNotes: string;
  references: TaskReference[];
  startAt: string;
  deadlineAt: string;
  assignedUserId: number;
  assignedUserName: string;
  assignedUserRole: string;
  createdByUserId: number;
  createdByName: string;
  createdByRole: string;
  status: AgencyTaskStatus;
  submissionUrl: string;
  submittedAt: string;
  lateMinutes: number;
  liveLateMinutes: number;
  createdAt: string;
  updatedAt: string;
};

export type TasksState = {
  tasks: AgencyTask[];
  assignees: TaskAssignee[];
  userId: number;
  role: "administrator" | "operation_manager" | "account_manager" | "member";
  canCreate: boolean;
  canViewDaily: boolean;
  currentDate: string;
};

export type ProductionWorkflowRole = "account_manager" | "content_creator" | "production_manager" | "operation_manager" | "administrator" | "viewer";
export type ProductionWorkOrderStatus = "pending_content" | "pending_production" | "pending_operations" | "final_approved";

export type ProductionClientOption = {
  id: number;
  name: string;
};

export type ProductionCatalogOption = {
  id: number;
  kind: "package" | "addon";
  name: string;
  price: number;
  inputs: string[];
  outputs: string[];
  appliesTo: string;
  bundleTotal: number | null;
};

export type ProductionOptionType = "photographer" | "videographer" | "model" | "blogger" | "location" | "studio" | "hair_stylist" | "makeup_stylist" | "stylist" | "art_director" | "custom";

export type ProductionCrewCategory = "model" | "photographer" | "videographer";

export type ProductionCrewMember = {
  id: number;
  category: ProductionCrewCategory;
  name: string;
  phone: string;
  profileUrl: string;
  modelGroup: "stories" | "egyptian" | "foreign" | "influencers" | "ugc";
  photoUrl: string;
  modelNationality: "egyptian" | "foreign" | null;
  hourlyRate: number | null;
  dailyRate: number | null;
  notes: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ProductionCostOption = {
  id: string;
  type: ProductionOptionType;
  customLabel?: string;
  crewMemberId?: number | null;
  name: string;
  price: number;
  billingMode: "included" | "extra";
};

export type ProductionWorkOrderBundle = {
  id: string;
  catalogId: number;
  name: string;
  price: number;
  inputs: string[];
  outputs: string[];
  bundleTotal: number | null;
};

export type ProductionWorkOrderAddon = {
  id: string;
  catalogId: number | null;
  name: string;
  price: number;
  inputs: string[];
  outputs: string[];
  appliesTo: string;
  bundleTotal: number | null;
};

export type ProductionWorkOrder = {
  id: number;
  code: string;
  documentType: "media_guide";
  clientId: number;
  clientName: string;
  bundleCatalogId: number;
  bundleName: string;
  bundlePrice: number;
  bundleInputs: string[];
  bundleOutputs: string[];
  bundles: ProductionWorkOrderBundle[];
  bundlesTotal: number;
  addonCatalogId: number | null;
  addonName: string;
  addonPrice: number;
  addonInputs: string[];
  addonOutputs: string[];
  addons: ProductionWorkOrderAddon[];
  addonsTotal: number;
  workDate: string;
  callTime: string;
  location: string;
  modelName: string;
  photographerName: string;
  contentRequired: boolean;
  contentNote: string;
  contentReferences: string[];
  contentCreatorName: string;
  contentSubmittedAt: string;
  accountNote: string;
  productionNote: string;
  operationNote: string;
  productionOptions: ProductionCostOption[];
  productionOptionsTotal: number;
  workOrderTotal: number;
  status: ProductionWorkOrderStatus;
  createdByUserId: number;
  createdByName: string;
  createdByRole: string;
  productionManagerUserId: number | null;
  productionManagerName: string;
  operationManagerUserId: number | null;
  operationManagerName: string;
  accountSubmittedAt: string;
  productionSubmittedAt: string;
  finalApprovedAt: string;
  draftInvoiceId: number | null;
  draftInvoiceCode: string;
  invoiceLinkKind?: "converted" | "existing";
  createdAt: string;
  updatedAt: string;
};

export type ProductionState = {
  role: ProductionWorkflowRole;
  canConvertInvoices?: boolean;
  canLinkExistingInvoices?: boolean;
  orders: ProductionWorkOrder[];
  clients: ProductionClientOption[];
  catalog: ProductionCatalogOption[];
  crew: ProductionCrewMember[];
  modelCatalogUrl: string;
  canManageDirectory: boolean;
  pendingContentCount: number;
  pendingProductionCount: number;
  pendingOperationsCount: number;
  finalApprovedCount: number;
};

export type DocumentDraft = {
  id?: number;
  generatedCode?: string;
  type: "invoice" | "quotation";
  companyKey: CompanyKey;
  clientId: number;
  categoryId: number;
  date: string;
  validUntil: string;
  preparedBy: string;
  currency: string;
  project: string;
  status: string;
  items: LineItem[];
  discount: number;
  tax: number;
  paymentTerms: string;
  notesExclusions: string;
};

export const ACCESS_PERMISSIONS = [
  { key: "finance", label: "Finance", description: "Client and talent accounts, invoice balances, payments, monthly plans, and treasury income and expenses." },
  { key: "dashboard", label: "Dashboard", description: "Agency overview, activity, and headline totals." },
  { key: "invoices", label: "Invoices", description: "Create and edit invoices." },
  { key: "quotations", label: "Quotations", description: "Create and edit quotations." },
  { key: "clients", label: "Clients", description: "Client profiles, contacts, and relationship details." },
  { key: "client_portal", label: "Client Portal", description: "Publish monthly client plans and manage the client-facing invoice portal." },
  { key: "employees", label: "Employees", description: "Employee profiles, salaries, commissions, and deductions." },
  { key: "attendance", label: "Attendance & payroll", description: "Biometric imports, attendance reviews, payroll, and Excel exports." },
  { key: "requests", label: "Employee Requests", description: "Submit leave, early-leave excuse, and work-mission requests or review assigned requests." },
  { key: "production", label: "Production", description: "Create, complete, receive, and print locked Media Guide production work orders." },
  { key: "tasks", label: "Tasks", description: "Receive assigned work, submit completed tasks, and track daily delivery." },
  { key: "categories", label: "Categories", description: "Service categories, prefixes, counters, and document footers." },
  { key: "all_data", label: "All Data", description: "Document archive, statuses, downloads, and deletion." },
  { key: "settings", label: "Settings", description: "Personal login credentials; agency defaults remain administrator-only." },
] as const;

export type AccessPermission = (typeof ACCESS_PERMISSIONS)[number]["key"];

export const ALL_ACCESS_PERMISSIONS = ACCESS_PERMISSIONS.map((permission) => permission.key) as AccessPermission[];

export const OPERATION_MANAGER_PERMISSIONS: AccessPermission[] = [
  "dashboard",
  "invoices",
  "quotations",
  "clients",
  "client_portal",
  "categories",
  "all_data",
  "requests",
  "production",
  "tasks",
];

export const ACCOUNT_MANAGER_PERMISSIONS: AccessPermission[] = [
  "dashboard",
  "clients",
  "client_portal",
  "production",
  "tasks",
];

export const PRODUCTION_MANAGER_PERMISSIONS: AccessPermission[] = [
  "dashboard",
  "production",
  "tasks",
];

const permissionSet = new Set<string>(ALL_ACCESS_PERMISSIONS);

export function normalizePermissions(value: unknown): AccessPermission[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((permission): permission is AccessPermission => typeof permission === "string" && permissionSet.has(permission)))];
}

export function parsePermissions(value: string) {
  try {
    return normalizePermissions(JSON.parse(value));
  } catch {
    return [];
  }
}

function normalizedRole(value: string) {
  return value.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
}

export function isOperationManager(roleLabel: string) {
  const role = normalizedRole(roleLabel);
  return role === "operation manager" || role === "operations manager";
}

export function effectivePermissions(permissions: AccessPermission[], roleLabel: string, isAdmin = false) {
  if (isAdmin) return [...ALL_ACCESS_PERMISSIONS];
  const normalized = normalizePermissions(permissions);
  return isOperationManager(roleLabel) && !normalized.includes("invoices")
    ? [...normalized, "invoices" as AccessPermission]
    : normalized;
}

export function canAccess(permissions: AccessPermission[], permission: AccessPermission, isAdmin = false) {
  return isAdmin || permissions.includes(permission);
}

export const CONTENT_CREATOR_PERMISSIONS: AccessPermission[] = ["production", "tasks", "requests"];

export function hasOwnQuotationAccess(access: {isAdmin:boolean;permissions:AccessPermission[]}) {
  return !access.isAdmin && access.permissions.includes("quotations") && !access.permissions.includes("all_data") && !access.permissions.includes("invoices");
}

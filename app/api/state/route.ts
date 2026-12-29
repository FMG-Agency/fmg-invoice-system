import { convertQuotationToInvoice } from "../../lib/quotation-conversion";
import { notifyDocumentCreated } from "../../lib/document-notices";
import { hasOwnQuotationAccess } from "../../lib/permissions";
import { archiveStatement, trashDelete } from '../../lib/trash';
import type { DocumentRecord } from "../../types";
import { invoicePaymentSummary } from "../../lib/invoice-payments";
import { put } from "@vercel/blob";
import { z } from "zod";
import { ensureDocumentMetadata, reserveDocumentNumber, releaseDocumentSerial, releaseQuotationSerial } from "../../lib/document-metadata";
import { database } from "../../lib/database";
import { ClientLedgerError, ensureClientLedger, invoiceLedgerSql, sendInvoiceToLedger } from "../../lib/client-ledger";
import { getSession, requireAuth, type AuthSession } from "../../lib/auth-server";
import { canAccess, isOperationManager, type AccessPermission } from "../../lib/permissions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const optionalText = z.string().trim().max(5000).default("");
const clientPayload = z.object({
  name: z.string().trim().min(1).max(160),
  companyName: optionalText,
  ownerName: z.string().trim().max(160).default(""),
  phone: z.string().trim().max(80).default(""),
  email: z.union([z.string().trim().email(), z.literal("")]).default(""),
  address: optionalText,
  notes: optionalText,
  agencyKey: z.enum(["fmg", "digital_empire"]).default("fmg"),
  lifecycleStatus: z.enum(["active", "inactive", "shoot", "prospect"]).default("prospect"),
  activity: z.string().trim().max(160).default(""),
  startDate: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal("")]).default(""),
  paymentSchedule: z.string().trim().max(160).default(""),
  monthlyFee: z.number().finite().min(0).default(0),
  contractStatus: z.enum(["contract", "no_contract", "not_set"]).default("not_set"),
  relationshipStage: z.enum(["new", "old", ""]).default(""),
});

const categoryPayload = z.object({
  name: z.string().trim().min(1).max(120),
  prefix: z.string().trim().min(1).max(6).regex(/^[A-Za-z0-9]+$/).transform((value) => value.toUpperCase()),
  footerText1: optionalText,
  footerText2: optionalText,
});

const cellFormatPayload = z.object({
  fontSize: z.number().int().min(6).max(24).optional(), bold: z.boolean().optional(),
  align: z.enum(["left", "center", "right"]).optional(),
  marks: z.array(z.object({start:z.number().int().min(0).max(20000),end:z.number().int().min(0).max(20000),fontSize:z.number().int().min(6).max(24).optional(),bold:z.boolean().optional()}).refine(mark=>mark.end>mark.start)).max(2000).optional(),
});
const itemPayload = z.object({
  parentBundleId:z.string().max(100).optional(),
  id: z.string(),
  date: z.string().default(""),
  description: z.string().min(1).max(500).refine(value=>value.trim().length>0),
  textAlign: z.enum(["left", "center", "right"]).optional(),
  fontSize: z.number().int().min(6).max(24).optional(),
  tableFormat:cellFormatPayload.optional(),
  formatting:z.object({description:cellFormatPayload.optional(),includedServices:cellFormatPayload.optional(),inputs:cellFormatPayload.optional(),outputs:cellFormatPayload.optional(),unit:cellFormatPayload.optional(),qty:cellFormatPayload.optional(),unitPrice:cellFormatPayload.optional(),total:cellFormatPayload.optional(),number:cellFormatPayload.optional()}).optional(),
  qty: z.number().finite().min(0),
  unit: z.string().max(40).default("Unit"),
  unitPrice: z.number().finite(),
  kind: z.enum(["package", "addon", "custom"]).default("custom"),
  catalogId: z.number().int().positive().nullable().default(null),
  includedServices: z.array(z.string().max(300)).max(30).default([]),
  inputs: z.array(z.string().max(300)).max(30).default([]),
  outputs: z.array(z.string().max(300)).max(30).default([]),
  appliesTo: z.string().trim().max(160).default(""),
  bundleTotal: z.number().finite().min(0).nullable().default(null),
});

const quotationCatalogPayload = z.object({
  kind: z.enum(["package", "addon"]),
  name: z.string().trim().min(1).max(160),
  price: z.number().finite().min(0),
  inputs: z.array(z.string().trim().min(1).max(300)).min(1).max(30),
  outputs: z.array(z.string().trim().min(1).max(300)).max(30).default([]),
  appliesTo: z.string().trim().max(160).default(""),
  bundleTotal: z.number().finite().min(0).nullable().default(null),
  active: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
});

const documentPayload = z.object({
  id: z.number().int().positive().optional(),
  type: z.enum(["invoice", "quotation"]),
  companyKey: z.enum(["fmg", "digital_empire"]).default("fmg"),
  clientId: z.number().int().positive(),
  categoryId: z.number().int().positive(),
  date: z.string().min(1),
  validUntil: z.string().default(""),
  preparedBy: z.string().trim().min(1).max(160),
  currency: z.string().trim().min(1).max(12),
  project: z.string().trim().max(240).default(""),
  status: z.string().trim().min(1).max(40).default("Draft"),
  items: z.array(itemPayload).min(1).max(40),
  discount: z.number().finite().min(0).default(0),
  tax: z.number().finite().min(0).default(0),
  paymentTerms: optionalText,
  notesExclusions: optionalText,
  pdfBase64: z.string().min(20),
}).superRefine((data, context) => {
  if (data.type !== "quotation") return;
  data.items.forEach((item, index) => {
    if (item.unitPrice >= 0) return;
    context.addIssue({
      code: "custom",
      path: ["items", index, "unitPrice"],
      message: "Quotation item prices cannot be negative.",
    });
  });
});

const settingsPayload = z.object({
  agencyName: z.string().trim().min(1).max(160),
  defaultCurrency: z.string().trim().min(1).max(12),
  preparedBy: z.string().trim().min(1).max(160),
  defaultPaymentTerms: optionalText,
  defaultTax: z.number().finite().min(0).max(100),
  phone: optionalText,
  email: z.union([z.string().trim().email(), z.literal("")]).default(""),
  address: optionalText,
});

const actionPayload = z.discriminatedUnion("action", [
  z.object({ action: z.literal("createClient"), data: clientPayload }),
  z.object({ action: z.literal("updateClient"), id: z.number().int().positive(), data: clientPayload }),
  z.object({ action: z.literal("deleteClient"), id: z.number().int().positive() }),
  z.object({ action: z.literal("createCategory"), data: categoryPayload }),
  z.object({ action: z.literal("updateCategory"), id: z.number().int().positive(), data: categoryPayload }),
  z.object({ action: z.literal("deleteCategory"), id: z.number().int().positive() }),
  z.object({ action: z.literal("convertQuotation"), id: z.number().int().positive() }),
  z.object({ action: z.literal("saveDocument"), data: documentPayload }),
  z.object({ action: z.literal("sendInvoiceToLedger"), id: z.number().int().positive(), version: z.string().min(1).max(10000), confirmExcluded: z.boolean().default(false) }),
  z.object({ action: z.literal("setDocumentStatus"), id: z.number().int().positive(), status: z.string().trim().min(1).max(40), paidAmount: z.number().finite().positive().optional() }),
  z.object({ action: z.literal("deleteDocument"), id: z.number().int().positive() }),
  z.object({ action: z.literal("updateSettings"), data: settingsPayload }),
  z.object({ action: z.literal("createQuotationCatalogItem"), data: quotationCatalogPayload }),
  z.object({ action: z.literal("updateQuotationCatalogItem"), id: z.number().int().positive(), data: quotationCatalogPayload }),
]);

const schemaStatements = [
  `CREATE TABLE IF NOT EXISTS clients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    company_name TEXT NOT NULL DEFAULT '',
    owner_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    email TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    agency_key TEXT NOT NULL DEFAULT 'fmg',
    lifecycle_status TEXT NOT NULL DEFAULT 'prospect',
    activity TEXT NOT NULL DEFAULT '',
    start_date TEXT NOT NULL DEFAULT '',
    payment_schedule TEXT NOT NULL DEFAULT '',
    monthly_fee REAL NOT NULL DEFAULT 0,
    contract_status TEXT NOT NULL DEFAULT 'not_set',
    relationship_stage TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    prefix TEXT NOT NULL UNIQUE,
    footer_text_1 TEXT NOT NULL DEFAULT '',
    footer_text_2 TEXT NOT NULL DEFAULT '',
    counter INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL CHECK(type IN ('invoice','quotation')),
    company_key TEXT NOT NULL DEFAULT 'fmg' CHECK(company_key IN ('fmg','digital_empire')),
    generated_code TEXT NOT NULL UNIQUE,
    client_id INTEGER NOT NULL REFERENCES clients(id),
    category_id INTEGER NOT NULL REFERENCES categories(id),
    date TEXT NOT NULL,
    valid_until TEXT NOT NULL DEFAULT '',
    prepared_by TEXT NOT NULL DEFAULT 'Finance Department',
    currency TEXT NOT NULL DEFAULT 'EGP',
    project TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'Draft',
    items_json TEXT NOT NULL,
    subtotal REAL NOT NULL DEFAULT 0,
    discount REAL NOT NULL DEFAULT 0,
    tax REAL NOT NULL DEFAULT 0,
    total REAL NOT NULL DEFAULT 0,
    payment_terms TEXT NOT NULL DEFAULT '',
    notes_exclusions TEXT NOT NULL DEFAULT '',
    pdf_key TEXT NOT NULL,
    production_work_order_id INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    id INTEGER PRIMARY KEY,
    agency_name TEXT NOT NULL DEFAULT 'FMG Agency',
    default_currency TEXT NOT NULL DEFAULT 'EGP',
    prepared_by TEXT NOT NULL DEFAULT 'Finance Department',
    default_payment_terms TEXT NOT NULL DEFAULT '50% advance payment • 50% upon completion',
    default_tax REAL NOT NULL DEFAULT 0,
    phone TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS quotation_catalog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK(kind IN ('package','addon')),
    name TEXT NOT NULL,
    price REAL NOT NULL DEFAULT 0,
    included_services_json TEXT NOT NULL DEFAULT '[]',
    inputs_json TEXT NOT NULL DEFAULT '[]',
    outputs_json TEXT NOT NULL DEFAULT '[]',
    applies_to TEXT NOT NULL DEFAULT '',
    bundle_total REAL,
    active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(kind, name)
  )`,
  "CREATE INDEX IF NOT EXISTS idx_documents_client_id ON documents(client_id)",
  "CREATE INDEX IF NOT EXISTS idx_documents_category_id ON documents(category_id)",
  "CREATE INDEX IF NOT EXISTS idx_documents_type_date ON documents(type, date)",
  "CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status)",
  "CREATE INDEX IF NOT EXISTS idx_clients_name ON clients(name)",
  "CREATE INDEX IF NOT EXISTS idx_quotation_catalog_sort ON quotation_catalog(kind, sort_order)",
];

const defaultQuotationCatalog = [
  { id: 1, kind: "package", name: "Stories Package", price: 15_000, services: ["Videographer", "Camera", "Model"], appliesTo: "", bundleTotal: null, sortOrder: 10 },
  { id: 2, kind: "package", name: "Product Photography Package", price: 25_000, services: ["Photographer + Assistant", "Camera + Lights", "Studio + Props", "Retoucher"], appliesTo: "", bundleTotal: null, sortOrder: 20 },
  { id: 3, kind: "package", name: "G1 Bundle", price: 40_000, services: ["Videographer + Assistant", "Camera", "Foreign Model", "Location"], appliesTo: "", bundleTotal: null, sortOrder: 30 },
  { id: 4, kind: "package", name: "G1+ Bundle", price: 65_000, services: ["Mobile Content Creator", "Foreign Model", "Stylist", "Art Director"], appliesTo: "", bundleTotal: null, sortOrder: 40 },
  { id: 5, kind: "package", name: "G2 Bundle", price: 65_000, services: ["Photographer + Assistant", "Videographer + Assistant", "Foreign Model", "Studio", "Stylist", "Art Director"], appliesTo: "", bundleTotal: null, sortOrder: 50 },
  { id: 6, kind: "addon", name: "Photography Add-on", price: 10_000, services: ["Photography Add-on"], appliesTo: "G1 Bundle", bundleTotal: 50_000, sortOrder: 10 },
] as const;

async function ensureDatabase() {
  await database.batch(schemaStatements.map((statement) => database.prepare(statement)));
  const documentColumns = await database.prepare("PRAGMA table_info(documents)").all<Record<string, unknown>>();
  const documentColumnNames = new Set(documentColumns.results.map((column) => String(column.name)));
  if (!documentColumnNames.has("company_key")) {
    try {
      await database.prepare("ALTER TABLE documents ADD COLUMN company_key TEXT NOT NULL DEFAULT 'fmg'").run();
    } catch (error) {
      if (!/duplicate column name/i.test(error instanceof Error ? error.message : String(error))) throw error;
    }
  }
  if (!documentColumnNames.has("production_work_order_id")) {
    try {
      await database.prepare("ALTER TABLE documents ADD COLUMN production_work_order_id INTEGER").run();
      await database.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_production_work_order ON documents(production_work_order_id)").run();
    } catch (error) {
      if (!/duplicate column name|already exists/i.test(error instanceof Error ? error.message : String(error))) throw error;
    }
  }
  await database.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_production_work_order ON documents(production_work_order_id)").run();
  await ensureDocumentMetadata();
  const categoryCount = await database.prepare("SELECT COUNT(*) AS count FROM categories").first<{ count: number }>();
  if (!categoryCount?.count) {
    await database.batch([
      database.prepare("INSERT INTO categories (name, prefix, footer_text_1, footer_text_2) VALUES (?, ?, ?, ?)").bind("Media Guide", "MG", "Thank you for choosing FMG Agency.", "Media Guide services are delivered according to the approved scope."),
      database.prepare("INSERT INTO categories (name, prefix, footer_text_1, footer_text_2) VALUES (?, ?, ?, ?)").bind("Agency Fees", "AF", "Thank you for your partnership.", "Agency fees are subject to the agreed payment schedule."),
      database.prepare("INSERT INTO categories (name, prefix, footer_text_1, footer_text_2) VALUES (?, ?, ?, ?)").bind("Prints", "PR", "Print specifications must be approved before production.", "Color variation may occur within standard production tolerances."),
    ]);
  }
  await database.prepare(`INSERT OR IGNORE INTO settings
    (id, agency_name, default_currency, prepared_by, default_payment_terms, default_tax)
    VALUES (1, 'FMG Agency', 'EGP', 'Finance Department', '50% advance payment • 50% upon completion', 0)`).run();
  const catalogColumns = await database.prepare("PRAGMA table_info(quotation_catalog)").all<Record<string, unknown>>();
  const catalogColumnNames = new Set(catalogColumns.results.map((column) => String(column.name)));
  const catalogMigrations: Array<ReturnType<typeof database.prepare>> = [];
  const inputsColumnMissing = !catalogColumnNames.has("inputs_json");
  if (inputsColumnMissing) catalogMigrations.push(database.prepare("ALTER TABLE quotation_catalog ADD COLUMN inputs_json TEXT NOT NULL DEFAULT '[]'"));
  if (!catalogColumnNames.has("outputs_json")) catalogMigrations.push(database.prepare("ALTER TABLE quotation_catalog ADD COLUMN outputs_json TEXT NOT NULL DEFAULT '[]'"));
  for (const migration of catalogMigrations) {
    try {
      await migration.run();
    } catch (error) {
      if (!/duplicate column name/i.test(error instanceof Error ? error.message : String(error))) throw error;
    }
  }
  if (inputsColumnMissing) await database.prepare("UPDATE quotation_catalog SET inputs_json = included_services_json").run();
  await database.batch(defaultQuotationCatalog.map((item) => database.prepare(`INSERT OR IGNORE INTO quotation_catalog
    (id, kind, name, price, included_services_json, inputs_json, outputs_json, applies_to, bundle_total, active, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?, 1, ?)`).bind(
      item.id, item.kind, item.name, item.price, JSON.stringify(item.services), JSON.stringify(item.services), item.appliesTo, item.bundleTotal, item.sortOrder,
    )));
  await ensureClientLedger();
}

function responseError(error: unknown) {
  if (error instanceof ClientLedgerError) return Response.json({error:error.message},{status:error.status});
  if (/client_ledger_changed/.test(String(error))) return Response.json({error:"The invoice or its payments changed. Refresh and try again."},{status:409});
  const message = error instanceof z.ZodError
    ? error.issues[0]?.message ?? "Invalid data"
    : error instanceof Error
      ? error.message
      : "Unexpected error";
  const duplicate = /UNIQUE constraint failed/i.test(message);
  const referenced = /FOREIGN KEY constraint failed/i.test(message);
  return Response.json({ error: duplicate ? "This name or prefix already exists." : referenced ? "This record is linked to saved documents and cannot be deleted." : message }, { status: duplicate || referenced || error instanceof z.ZodError ? 400 : 500 });
}

function numberValue(value: unknown) {
  return Number(value ?? 0);
}

async function getState() {
  const [clientsResult, categoriesResult, documentsResult, catalogResult, settingsResult] = await Promise.all([
    database.prepare(`SELECT id, name, company_name AS companyName, owner_name AS ownerName, phone, email, address, notes,
      agency_key AS agencyKey, lifecycle_status AS lifecycleStatus, activity, start_date AS startDate,
      payment_schedule AS paymentSchedule, monthly_fee AS monthlyFee, contract_status AS contractStatus,
      relationship_stage AS relationshipStage, created_at AS createdAt, updated_at AS updatedAt
      FROM clients ORDER BY company_name COLLATE NOCASE, name COLLATE NOCASE`).all(),
    database.prepare("SELECT id, name, prefix, footer_text_1 AS footerText1, footer_text_2 AS footerText2, counter, COALESCE((SELECT counter FROM quotation_counters WHERE category_id=categories.id),0) AS quotationCounter, created_at AS createdAt, updated_at AS updatedAt FROM categories ORDER BY id").all(),
    database.prepare(`SELECT d.id, d.type, d.company_key AS companyKey, d.generated_code AS generatedCode, d.client_id AS clientId,
      d.category_id AS categoryId, d.date, d.valid_until AS validUntil, d.prepared_by AS preparedBy,
      d.currency, d.project, d.status, d.items_json AS itemsJson, d.subtotal, d.discount, d.tax,
      ${invoiceLedgerSql().posted} AS ledgerPosted,${invoiceLedgerSql().excluded} AS ledgerExcluded,${invoiceLedgerSql().version} AS ledgerVersion,
      (SELECT COALESCE(SUM(amount*ledger_sign),0) FROM client_financial_transactions WHERE document_id=d.id AND type='payment') AS paid,
      (SELECT COALESCE(SUM(amount*ledger_sign),0) FROM client_financial_transactions WHERE document_id=d.id AND type='credit') AS credited,
      (SELECT COALESCE(SUM(amount*ledger_sign),0) FROM client_financial_transactions WHERE document_id=d.id AND type='refund') AS refunded,
      d.total, d.payment_terms AS paymentTerms, d.notes_exclusions AS notesExclusions,
      d.source_quotation_id AS sourceQuotationId, (SELECT id FROM documents i WHERE i.source_quotation_id=d.id) AS convertedInvoiceId,
      d.pdf_key AS pdfKey, d.production_work_order_id AS productionWorkOrderId,
      d.created_at AS createdAt, d.updated_at AS updatedAt,
      d.created_by_user_id AS createdByUserId, d.created_by_name AS createdByName,
      c.name AS clientName, c.company_name AS companyName, c.owner_name AS ownerName, c.phone,
      c.email, c.address, cat.name AS categoryName, cat.prefix AS categoryPrefix,
      cat.footer_text_1 AS footerText1, cat.footer_text_2 AS footerText2
      FROM documents d
      JOIN clients c ON c.id = d.client_id
      JOIN categories cat ON cat.id = d.category_id
      ORDER BY d.created_at DESC, d.id DESC`).all<Record<string, unknown>>(),
    database.prepare(`SELECT id, kind, name, price, included_services_json AS includedServicesJson,
      inputs_json AS inputsJson, outputs_json AS outputsJson,
      applies_to AS appliesTo, bundle_total AS bundleTotal, active, sort_order AS sortOrder,
      created_at AS createdAt, updated_at AS updatedAt
      FROM quotation_catalog ORDER BY kind DESC, sort_order, id`).all<Record<string, unknown>>(),
    database.prepare("SELECT id, agency_name AS agencyName, default_currency AS defaultCurrency, prepared_by AS preparedBy, default_payment_terms AS defaultPaymentTerms, default_tax AS defaultTax, phone, email, address, updated_at AS updatedAt FROM settings WHERE id = 1").first(),
  ]);

  const documents = documentsResult.results.map((record) => {
    const row = record as Record<string, unknown>;
    return {
      ...row,
      items: JSON.parse(String(row.itemsJson ?? "[]")),
      subtotal: numberValue(row.subtotal),
      discount: numberValue(row.discount),
      tax: numberValue(row.tax),
      total: numberValue(row.total),
      ledgerPosted: Boolean(row.ledgerPosted),
      ledgerExcluded: Boolean(row.ledgerExcluded),
      ...invoicePaymentSummary(numberValue(row.total),String(row.status),numberValue(row.paid),numberValue(row.credited),numberValue(row.refunded)),
    };
  });

  return {
    clients: clientsResult.results,
    categories: categoriesResult.results,
    documents,
    deletedDocuments: (await database.prepare("SELECT snapshot_json, deleted_at FROM deleted_document_history WHERE datetime(deleted_at,'+7 days')>datetime('now') ORDER BY id DESC").all<{snapshot_json:string;deleted_at:string}>()).results.map(row=>({...JSON.parse(row.snapshot_json),deletedAt:row.deleted_at,status:"Deleted"} as DocumentRecord)),
    quotationCatalog: catalogResult.results.map((record) => ({
      ...record,
      price: numberValue(record.price),
      includedServices: JSON.parse(String(record.includedServicesJson ?? "[]")) as string[],
      inputs: JSON.parse(String(record.inputsJson ?? record.includedServicesJson ?? "[]")) as string[],
      outputs: JSON.parse(String(record.outputsJson ?? "[]")) as string[],
      bundleTotal: record.bundleTotal === null || record.bundleTotal === undefined ? null : numberValue(record.bundleTotal),
      active: numberValue(record.active) === 1,
      sortOrder: numberValue(record.sortOrder),
    })),
    settings: settingsResult,
  };
}

type WorkspaceState = Awaited<ReturnType<typeof getState>>;

function filterState(state: WorkspaceState, session: AuthSession): WorkspaceState {
  const allowed = (permission: AccessPermission) => canAccess(session.permissions, permission, session.isAdmin);
  const dashboardAccess = allowed("dashboard");
  const documents = state.documents.flatMap((document) => {
    if(hasOwnQuotationAccess(session) && ((document as Record<string, unknown>).type!=="quotation" || Number((document as Record<string, unknown>).createdByUserId)!==session.userId)) return [];
    const documentPermission = String((document as Record<string, unknown>).type) === "invoice" ? "invoices" : "quotations";
    if (allowed("all_data") || allowed(documentPermission)) return [document];
    if (!dashboardAccess) return [];
    return [{
      ...document,
      itemsJson: "[]",
      items: [],
      validUntil: "",
      preparedBy: "",
      project: "",
      discount: 0,
      tax: 0,
      paymentTerms: "",
      notesExclusions: "",
      pdfKey: "",
      ownerName: "",
      phone: "",
      email: "",
      address: "",
      footerText1: "",
      footerText2: "",
    }];
  });
  const clientAccess = allowed("clients") || allowed("all_data") || allowed("invoices") || allowed("quotations");
  const clients = clientAccess
    ? state.clients
    : dashboardAccess
      ? state.clients.map((client) => ({
        ...client, name: "", companyName: "", ownerName: "", phone: "", email: "", address: "", notes: "",
        activity: "", startDate: "", paymentSchedule: "", monthlyFee: 0, contractStatus: "not_set", relationshipStage: "",
      }))
      : [];
  return {
    clients,
    categories: allowed("categories") || allowed("all_data") || allowed("invoices") || allowed("quotations") ? state.categories : [],
    documents,
    deletedDocuments: state.deletedDocuments.filter(d => !hasOwnQuotationAccess(session) && (allowed("all_data") || allowed(d.type === "invoice" ? "invoices" : "quotations"))),
    quotationCatalog: allowed("quotations") ? state.quotationCatalog : [],
    settings: allowed("settings") || allowed("invoices") || allowed("quotations") ? state.settings : null,
  };
}

function accessDenied() {
  return Response.json({ error: "You do not have access to this area.", code: "ACCESS_DENIED" }, { status: 403 });
}

function decodeBase64(input: string) {
  const normalized = input.includes(",") ? input.slice(input.indexOf(",") + 1) : input;
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function documentMath(data: z.infer<typeof documentPayload>) {
  const subtotal = data.items.reduce((sum, item) => sum + item.qty * item.unitPrice, 0);
  const rawTotal = subtotal - data.discount + data.tax;
  const total = data.type === "invoice" ? rawTotal : Math.max(0, rawTotal);
  return { subtotal, total };
}

export async function GET(request: Request) {
  try {
    const authError = await requireAuth(request);
    if (authError) return authError;
    const session = await getSession(request);
    if (!session) return Response.json({ error: "Authentication required." }, { status: 401 });
    if (session.clientId !== null) return accessDenied();
    await ensureDatabase();
    return Response.json(filterState(await getState(), session));
  } catch (error) {
    return responseError(error);
  }
}

export async function POST(request: Request) {
  try {
    const authError = await requireAuth(request);
    if (authError) return authError;
    const session = await getSession(request);
    if (!session) return Response.json({ error: "Authentication required." }, { status: 401 });
    if (session.clientId !== null) return accessDenied();
    if (session.preview) return Response.json({error:"Account view is read-only."},{status:403});
    const origin=request.headers.get("origin");
    if (origin && origin!==new URL(request.url).origin) return Response.json({error:"Invalid request origin."},{status:403});
    await ensureDatabase();
    const payload = actionPayload.parse(await request.json());
    let savedDocumentId: number | undefined;
    const allowed = (permission: AccessPermission) => canAccess(session.permissions, permission, session.isAdmin);
    if (payload.action === "updateSettings" && !session.isAdmin) return accessDenied();
    if (payload.action === "sendInvoiceToLedger" && !session.isAdmin)
      return Response.json({error:"Only an administrator can send an invoice to the client account."},{status:403});
    let requiredPermission: AccessPermission = payload.action === "createClient" || payload.action === "updateClient" || payload.action === "deleteClient"
      ? "clients"
      : payload.action === "createCategory" || payload.action === "updateCategory" || payload.action === "deleteCategory"
        ? "categories"
        : payload.action === "createQuotationCatalogItem" || payload.action === "updateQuotationCatalogItem"
          ? "quotations"
        : payload.action === "convertQuotation" || payload.action === "sendInvoiceToLedger" ? "invoices"
        : payload.action === "saveDocument"
          ? payload.data.type === "invoice" ? "invoices" : "quotations"
          : payload.action === "setDocumentStatus" || payload.action === "deleteDocument"
            ? "all_data"
            : "settings";
    if (payload.action === "saveDocument" && payload.data.id) {
      const existing = await database.prepare("SELECT type,created_by_user_id AS createdByUserId FROM documents WHERE id = ?").bind(payload.data.id).first<{ type: "invoice" | "quotation"; createdByUserId:number }>();
      if (!existing) return Response.json({ error: "Document not found." }, { status: 404 });
      if(hasOwnQuotationAccess(session) && (existing.type!=="quotation" || Number(existing.createdByUserId)!==session.userId)) return accessDenied();
      if (existing.type !== payload.data.type) return Response.json({ error: "A document type cannot be changed after it is created." }, { status: 400 });
      requiredPermission = existing.type === "invoice" ? "invoices" : "quotations";
    }
    if (payload.action === "setDocumentStatus" || payload.action === "deleteDocument") {
      const existing = await database.prepare("SELECT type,created_by_user_id AS createdByUserId FROM documents WHERE id = ?").bind(payload.id).first<{ type: "invoice" | "quotation"; createdByUserId:number }>();
      if (!existing) return Response.json({ error: "Document not found." }, { status: 404 });
      if(hasOwnQuotationAccess(session) && (existing.type!=="quotation" || Number(existing.createdByUserId)!==session.userId)) return accessDenied();
      requiredPermission = existing.type === "invoice" ? "invoices" : "quotations";
    }
    const documentLifecycleAction = payload.action === "setDocumentStatus" || payload.action === "deleteDocument";
    if (documentLifecycleAction) {
      const operationManagerInvoiceAccess = requiredPermission === "invoices" && isOperationManager(session.roleLabel) && allowed("invoices");
      if (!allowed("all_data") && !operationManagerInvoiceAccess) return accessDenied();
    } else if (!allowed(requiredPermission)) return accessDenied();

    if (payload.action === "sendInvoiceToLedger") {
      await sendInvoiceToLedger(payload.id,payload.version,payload.confirmExcluded);
    }

    if (payload.action === "convertQuotation") {
      if (!allowed("quotations") && !allowed("all_data")) return accessDenied();
      const source = await database.prepare("SELECT type,created_by_user_id AS author FROM documents WHERE id=?").bind(payload.id).first();
      if (!source || source.type !== "quotation") return Response.json({error:"Quotation not found."},{status:404});
      if(hasOwnQuotationAccess(session) && Number(source.author)!==session.userId) return accessDenied();
      await convertQuotationToInvoice(payload.id,session.userId,session.displayName || session.username);
    }

    if (payload.action === "createClient" || payload.action === "updateClient") {
      const values = payload.data;
      if (payload.action === "createClient") {
        await database.prepare(`INSERT INTO clients
          (name, company_name, owner_name, phone, email, address, notes, agency_key, lifecycle_status, activity,
           start_date, payment_schedule, monthly_fee, contract_status, relationship_stage)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
          values.name, values.companyName, values.ownerName, values.phone, values.email, values.address, values.notes,
          values.agencyKey, values.lifecycleStatus, values.activity, values.startDate, values.paymentSchedule,
          values.monthlyFee, values.contractStatus, values.relationshipStage,
        ).run();
      } else {
        await database.prepare(`UPDATE clients SET name = ?, company_name = ?, owner_name = ?, phone = ?, email = ?, address = ?, notes = ?,
          agency_key = ?, lifecycle_status = ?, activity = ?, start_date = ?, payment_schedule = ?, monthly_fee = ?,
          contract_status = ?, relationship_stage = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
          .bind(values.name, values.companyName, values.ownerName, values.phone, values.email, values.address, values.notes,
            values.agencyKey, values.lifecycleStatus, values.activity, values.startDate, values.paymentSchedule,
            values.monthlyFee, values.contractStatus, values.relationshipStage, payload.id).run();
      }
    }

    if (payload.action === "deleteClient") {
      await trashDelete("clients", "id = ?", [payload.id], session);
    }

    if (payload.action === "createCategory" || payload.action === "updateCategory") {
      const values = payload.data;
      if (payload.action === "createCategory") {
        await database.prepare("INSERT INTO categories (name, prefix, footer_text_1, footer_text_2) VALUES (?, ?, ?, ?)")
          .bind(values.name, values.prefix, values.footerText1, values.footerText2).run();
      } else {
        await database.prepare("UPDATE categories SET name = ?, prefix = ?, footer_text_1 = ?, footer_text_2 = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
          .bind(values.name, values.prefix, values.footerText1, values.footerText2, payload.id).run();
      }
    }

    if (payload.action === "deleteCategory") {
      await trashDelete("categories", "id = ?", [payload.id], session);
    }

    if (payload.action === "createQuotationCatalogItem" || payload.action === "updateQuotationCatalogItem") {
      const values = payload.data;
      if (payload.action === "createQuotationCatalogItem") {
        await database.prepare(`INSERT INTO quotation_catalog
          (kind, name, price, included_services_json, inputs_json, outputs_json, applies_to, bundle_total, active, sort_order)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
            values.kind, values.name, values.price, JSON.stringify(values.inputs), JSON.stringify(values.inputs), JSON.stringify(values.outputs), values.appliesTo,
            values.bundleTotal, values.active ? 1 : 0, values.sortOrder,
          ).run();
      } else {
        await database.prepare(`UPDATE quotation_catalog SET kind = ?, name = ?, price = ?, included_services_json = ?, inputs_json = ?, outputs_json = ?,
          applies_to = ?, bundle_total = ?, active = ?, sort_order = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(
            values.kind, values.name, values.price, JSON.stringify(values.inputs), JSON.stringify(values.inputs), JSON.stringify(values.outputs), values.appliesTo,
            values.bundleTotal, values.active ? 1 : 0, values.sortOrder, payload.id,
          ).run();
      }
    }

    if (payload.action === "saveDocument") {
      const data = payload.data;
      const math = documentMath(data);
      let savedInvoice: Record<string,unknown> | null = null;
      if(data.type === "invoice" && data.id) {
        const paid = savedInvoice = await database.prepare(`SELECT d.client_id,d.currency,d.status,d.created_at,d.total,d.items_json,d.production_work_order_id,
          ${invoiceLedgerSql().posted} AS ledgerPosted,${invoiceLedgerSql().version} AS ledgerVersion,
          (SELECT COUNT(*) FROM client_financial_transactions WHERE document_id=d.id) AS entries,
          (SELECT COALESCE(SUM(CASE type WHEN 'payment' THEN amount*ledger_sign WHEN 'credit' THEN amount*ledger_sign WHEN 'refund' THEN -amount*ledger_sign ELSE 0 END),0) FROM client_financial_transactions WHERE document_id=d.id) AS settled
          FROM documents d WHERE d.id=?`).bind(data.id).first();
        if (!paid) return Response.json({error:"Invoice not found."},{status:404});
        if (paid.production_work_order_id !== null) {
          const linkedOrder = await database.prepare(`SELECT p.client_id AS clientId, COALESCE(c.agency_key,'fmg') AS companyKey
            FROM production_work_orders p JOIN clients c ON c.id=p.client_id WHERE p.id=?`)
            .bind(paid.production_work_order_id).first<{clientId:number;companyKey:string}>();
          if (linkedOrder && (linkedOrder.clientId !== data.clientId || linkedOrder.companyKey !== data.companyKey))
            return Response.json({error:"An invoice linked to a work order must keep the same client and company."},{status:409});
        }
        // Status is server-owned: saving never posts an invoice or manufactures a receipt.
        data.status=String(paid.status);
        if (paid.ledgerPosted && math.total<=0 && math.total!==Number(paid.total)) return Response.json({error:"A posted invoice must retain a positive debit. Record credits or adjustments from Client Accounts."},{status:400});
        if (paid.status==="Paid" && Number(paid.entries)===0 && (math.total!==Number(paid.total) || Number(paid.client_id)!==data.clientId || paid.currency!==data.currency)) return Response.json({error:"This historical invoice has an inferred payment. Record its actual settlement in Client Accounts before changing its amount, client, or currency."},{status:400});
        if ((paid.ledgerPosted || Number(paid.entries)>0) && (Number(paid.client_id)!==data.clientId || paid.currency!==data.currency)) return Response.json({error:"An invoice sent to an account or with recorded payments must keep its client and currency."},{status:400});
        if(paid && Number(paid.entries)>0) {
          if(math.total < Number(paid.settled)) return Response.json({error:"The new total is less than the settled amount. Correct the client account payments first."},{status:400});
          if(paid.status==="Paid" || paid.status==="Partially paid") data.status=math.total===Number(paid.settled)?"Paid":"Partially paid";
        }
      } else if(data.type === "invoice") data.status="Draft";
      let generatedCode = "";
      let pdfKey = "";

      if (data.id) {
        const existing = await database.prepare("SELECT generated_code AS generatedCode, pdf_key AS pdfKey FROM documents WHERE id = ?").bind(data.id).first<{ generatedCode: string; pdfKey: string }>();
        if (!existing) throw new Error("Document not found.");
        generatedCode = existing.generatedCode;
        // Keep the currently saved PDF intact until the guarded database update succeeds.
        pdfKey = `documents/${data.type}/${crypto.randomUUID()}/${generatedCode}.pdf`;
      } else {
        const category = await reserveDocumentNumber(data.categoryId, data.type);
        const client = await database.prepare("SELECT name, company_name AS companyName FROM clients WHERE id = ?").bind(data.clientId).first<{ name: string; companyName: string }>();
        if (!category || !client) throw new Error("Choose a valid client and category.");
        const clientPart = (client.companyName || client.name).trim().replace(/[^A-Za-z0-9\u0600-\u06FF]+/g, "-").replace(/^-|-$/g, "") || "CLIENT";
        generatedCode = `${clientPart}-${category.prefix}${String(category.counter).padStart(4, "0")}`;
        pdfKey = `documents/${data.type}/${crypto.randomUUID()}/${generatedCode}.pdf`;
      }

      await put(pdfKey, Buffer.from(decodeBase64(data.pdfBase64)), {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/pdf",
      });

      if (data.id) {
        const update = database.prepare(`UPDATE documents SET company_key = ?, client_id = ?, category_id = ?, date = ?, valid_until = ?, prepared_by = ?, currency = ?, project = ?, status = ?, items_json = ?, subtotal = ?, discount = ?, tax = ?, total = ?, payment_terms = ?, notes_exclusions = ?, pdf_key = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
          .bind(data.companyKey, data.clientId, data.categoryId, data.date, data.validUntil, data.preparedBy, data.currency, data.project, data.status, JSON.stringify(data.items), math.subtotal, data.discount, data.tax, math.total, data.paymentTerms, data.notesExclusions, pdfKey, data.id);
        if (savedInvoice) {
          // Blob upload can overlap a send or payment; reject stale edits atomically.
          await database.batch([
            database.prepare(`INSERT INTO client_ledger_guard(value) SELECT CASE WHEN NOT EXISTS (
              SELECT 1 FROM documents d JOIN production_work_orders p ON p.id=d.production_work_order_id
              JOIN clients c ON c.id=p.client_id WHERE d.id=? AND (p.client_id<>? OR COALESCE(c.agency_key,'fmg')<>?)
            ) THEN 1 ELSE 0 END`).bind(data.id,data.clientId,data.companyKey),
            database.prepare(`INSERT INTO client_ledger_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM documents d WHERE d.id=? AND d.created_at=? AND d.status=? AND d.client_id=? AND d.currency=? AND ${invoiceLedgerSql().posted}=? AND ${invoiceLedgerSql().version}=? AND d.items_json=? AND
              (SELECT COUNT(*) FROM client_financial_transactions WHERE document_id=d.id)=? AND
              (SELECT COALESCE(SUM(CASE type WHEN 'payment' THEN amount*ledger_sign WHEN 'credit' THEN amount*ledger_sign WHEN 'refund' THEN -amount*ledger_sign ELSE 0 END),0) FROM client_financial_transactions WHERE document_id=d.id)=?) THEN 1 ELSE 0 END`)
              .bind(data.id,savedInvoice.created_at,savedInvoice.status,savedInvoice.client_id,savedInvoice.currency,savedInvoice.ledgerPosted,savedInvoice.ledgerVersion,savedInvoice.items_json,savedInvoice.entries,savedInvoice.settled),
            update,database.prepare('DELETE FROM client_ledger_guard'),
          ]);
        } else await update.run();
        savedDocumentId = data.id;
      } else {
        const insert = database.prepare(`INSERT INTO documents (type, company_key, generated_code, client_id, category_id, date, valid_until, prepared_by, currency, project, status, items_json, subtotal, discount, tax, total, payment_terms, notes_exclusions, pdf_key, created_by_user_id, created_by_name)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(data.type, data.companyKey, generatedCode, data.clientId, data.categoryId, data.date, data.validUntil, data.preparedBy, data.currency, data.project, data.status, JSON.stringify(data.items), math.subtotal, data.discount, data.tax, math.total, data.paymentTerms, data.notesExclusions, pdfKey, session.userId, session.displayName || session.username);
        const results = await database.batch([insert]);
        savedDocumentId = Number(results[0].lastInsertRowid);
        await notifyDocumentCreated(savedDocumentId);
      }
    }

    if (payload.action === "setDocumentStatus") {
      const invoice = await database.prepare("SELECT type FROM documents WHERE id=?").bind(payload.id).first();
      if(invoice?.type === "invoice") return Response.json({error:"Use Send To to post the invoice. Record payments from Treasury or Client Accounts."},{status:400});
      if(!["Draft","Sent","Approved","Paid","Rejected"].includes(payload.status)) return Response.json({error:"Choose a valid quotation status."},{status:400});
      await database.prepare("UPDATE documents SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(payload.status, payload.id).run();
    }

    if (payload.action === "deleteDocument") {
      const snapshot = (await getState()).documents.find(d => Number((d as Record<string, unknown>).id) === payload.id);
      if (!snapshot) return Response.json({error:"Document not found."},{status:404});
      await database.batch([
        await archiveStatement("documents", "id = ?", [payload.id], session),
        database.prepare("INSERT INTO deleted_document_history (id, generated_code, snapshot_json) VALUES (?, ?, ?)").bind(payload.id, `${(snapshot as Record<string, unknown>).generatedCode}#deleted-${payload.id}`, JSON.stringify(snapshot)),
        database.prepare("UPDATE production_work_orders SET draft_invoice_id = NULL WHERE draft_invoice_id = ?").bind(payload.id),
        database.prepare("DELETE FROM documents WHERE id = ?").bind(payload.id),
        ...(String((snapshot as Record<string,unknown>).generatedCode).replace(/\d+$/, "").endsWith(`-Q${(snapshot as Record<string,unknown>).categoryPrefix}`) && (snapshot as Record<string,unknown>).type === "quotation" ? [releaseQuotationSerial(Number((snapshot as Record<string,unknown>).categoryId),Number(String((snapshot as Record<string,unknown>).generatedCode).match(/(\d+)$/)?.[1] || 0))] : []),
        ...((snapshot as Record<string, unknown>).type === "invoice" ? [releaseDocumentSerial(Number((snapshot as Record<string, unknown>).categoryId), Number(String((snapshot as Record<string, unknown>).generatedCode).match(/(\d+)$/)?.[1] || 0))] : []),
      ]);
    }

    if (payload.action === "updateSettings") {
      const values = payload.data;
      await database.prepare(`UPDATE settings SET agency_name = ?, default_currency = ?, prepared_by = ?, default_payment_terms = ?, default_tax = ?, phone = ?, email = ?, address = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1`)
        .bind(values.agencyName, values.defaultCurrency, values.preparedBy, values.defaultPaymentTerms, values.defaultTax, values.phone, values.email, values.address).run();
    }

    return Response.json({ ...filterState(await getState(), session), ...(savedDocumentId === undefined ? {} : { savedDocumentId }) });
  } catch (error) {
    return responseError(error);
  }
}

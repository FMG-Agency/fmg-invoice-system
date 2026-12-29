import {clientAccess} from './client-access';
import { ensureTasksDatabase, taskAssignees } from "./tasks";
import { parseTaskTiming } from "./task-timing";
import { database } from "./database";
import { ensureClientAccountsDatabase, getClientAccount } from "./client-accounts";
import { getClientPortalFinance } from './client-portal-finance';
import type { AuthSession } from "./auth-server";
import type { Client, ClientPortalPlanPart, ClientPortalState } from "../types";

const portalSchema = [
  `CREATE TABLE IF NOT EXISTS portal_shared_managers (
    user_id INTEGER NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    manager_id INTEGER NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    PRIMARY KEY(user_id,manager_id)
  )`,
  `CREATE TABLE IF NOT EXISTS portal_planners (user_id INTEGER PRIMARY KEY REFERENCES auth_users(id) ON DELETE CASCADE)`,
  `INSERT OR IGNORE INTO portal_planners SELECT id FROM auth_users WHERE (lower(username) IN ('hana','sandy') OR lower(replace(role_label,'_',' '))='account manager') AND client_id IS NULL AND active=1`,
  `CREATE TABLE IF NOT EXISTS portal_client_managers (
    client_id INTEGER PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
    manager_id INTEGER NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS client_portal_plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    year INTEGER NOT NULL CHECK(year BETWEEN 2020 AND 2100),
    month INTEGER NOT NULL CHECK(month BETWEEN 1 AND 12),
    part INTEGER NOT NULL CHECK(part IN (1, 2)),
    title TEXT NOT NULL DEFAULT 'Content plan',
    url TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    published INTEGER NOT NULL DEFAULT 1,
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(client_id, year, month, part)
  )`,
  "CREATE INDEX IF NOT EXISTS idx_client_portal_plans_client_year ON client_portal_plans(client_id, year, month)",
];

export async function ensureClientPortalDatabase() {
  await database.batch(portalSchema.map((statement) => database.prepare(statement)));
  const columns = await database.prepare("PRAGMA table_info(clients)").all<Record<string, unknown>>();
  const existing = new Set(columns.results.map((column) => String(column.name)));
  const additions = [
    ["portal_logo_key", "ALTER TABLE clients ADD COLUMN portal_logo_key TEXT NOT NULL DEFAULT ''"],
    ["portal_logo_type", "ALTER TABLE clients ADD COLUMN portal_logo_type TEXT NOT NULL DEFAULT ''"],
    ["portal_logo_updated_at", "ALTER TABLE clients ADD COLUMN portal_logo_updated_at TEXT NOT NULL DEFAULT ''"],
  ] as const;
  for (const [name, statement] of additions) {
    if (existing.has(name)) continue;
    try {
      await database.prepare(statement).run();
    } catch (error) {
      if (!/duplicate column name/i.test(error instanceof Error ? error.message : String(error))) throw error;
    }
  }
}

function numberValue(value: unknown) {
  return Number(value ?? 0);
}

function mapPlan(row: Record<string, unknown>): ClientPortalPlanPart {
  return {
    id: numberValue(row.id),
    clientId: numberValue(row.clientId),
    year: numberValue(row.year),
    month: numberValue(row.month),
    part: numberValue(row.part) === 2 ? 2 : 1,
    title: String(row.title || "Content plan"),
    url: String(row.url || ""),
    notes: String(row.notes || ""),
    published: numberValue(row.published) === 1,
    createdBy: row.createdBy === null || row.createdBy === undefined ? null : numberValue(row.createdBy),
    createdByName: String(row.createdByName || ""),
    createdAt: String(row.createdAt || ""),
    updatedAt: String(row.updatedAt || ""),
  };
}

export async function isPortalPlanner(session: AuthSession) {
  if (session.clientId !== null || session.isAdmin) return false;
  await ensureClientPortalDatabase();
  return Boolean(await database.prepare("SELECT 1 FROM portal_planners WHERE user_id=?").bind(session.userId).first());
}

export async function portalClientAllowed(session: AuthSession, clientId: number) {
  if (session.clientId !== null) return session.clientId === clientId;
  if (!await isPortalPlanner(session)) return true;
  return Boolean(await database.prepare("SELECT 1 FROM portal_client_managers m JOIN clients c ON c.id=m.client_id WHERE c.lifecycle_status='active' AND m.client_id=? AND m.manager_id IN (SELECT ? UNION SELECT manager_id FROM portal_shared_managers WHERE user_id=?)").bind(clientId,session.userId,session.userId).first());
}

export async function planningPeople(session: AuthSession) {
  const people = await taskAssignees(session);
  const planners = await database.prepare("SELECT user_id FROM portal_planners").all<{user_id:number}>();
  return {
    designers: people.filter(person => /\b(?:graphic|graghic|graphics)\s+designer\b/i.test(person.roleLabel + " " + person.employeeTitle)),
    managers: people.filter(person => planners.results.some(row => row.user_id === person.id)),
  };
}

async function listClients(session: AuthSession, scoped:boolean): Promise<Array<Client & { portalUsername: string }>> {
  const result = await database.prepare(`SELECT c.id, c.name, c.company_name AS companyName, c.owner_name AS ownerName,
      c.phone, c.email, c.address, c.notes, c.agency_key AS agencyKey, c.lifecycle_status AS lifecycleStatus,
      c.activity, c.start_date AS startDate, c.payment_schedule AS paymentSchedule, c.monthly_fee AS monthlyFee,
      c.contract_status AS contractStatus, c.relationship_stage AS relationshipStage,
      CASE WHEN c.portal_logo_key <> '' THEN 1 ELSE 0 END AS portalLogoAvailable,
      c.portal_logo_updated_at AS portalLogoUpdatedAt,
      c.created_at AS createdAt, c.updated_at AS updatedAt, COALESCE(u.username, '') AS portalUsername
    FROM clients c LEFT JOIN auth_users u ON u.id = (SELECT MIN(id) FROM auth_users WHERE client_id=c.id AND active=1)
    WHERE c.lifecycle_status='active' AND (?=0 OR EXISTS (SELECT 1 FROM portal_client_managers m WHERE m.client_id=c.id AND m.manager_id IN (SELECT ? UNION SELECT manager_id FROM portal_shared_managers WHERE user_id=?)))
    ORDER BY COALESCE(NULLIF(TRIM(c.company_name),''),c.name) COLLATE NOCASE, c.id`).bind(scoped?1:0,session.userId,session.userId).all<Record<string, unknown>>();
  return result.results.map((row) => ({
    id: numberValue(row.id),
    name: String(row.name || ""),
    companyName: String(row.companyName || ""),
    ownerName: String(row.ownerName || ""),
    phone: String(row.phone || ""),
    email: String(row.email || ""),
    address: String(row.address || ""),
    notes: String(row.notes || ""),
    agencyKey: String(row.agencyKey || "fmg") === "digital_empire" ? "digital_empire" : "fmg",
    lifecycleStatus: (["active", "inactive", "shoot", "prospect"].includes(String(row.lifecycleStatus)) ? String(row.lifecycleStatus) : "prospect") as Client["lifecycleStatus"],
    activity: String(row.activity || ""),
    startDate: String(row.startDate || ""),
    paymentSchedule: String(row.paymentSchedule || ""),
    monthlyFee: numberValue(row.monthlyFee),
    contractStatus: (["contract", "no_contract", "not_set"].includes(String(row.contractStatus)) ? String(row.contractStatus) : "not_set") as Client["contractStatus"],
    relationshipStage: (["new", "old"].includes(String(row.relationshipStage)) ? String(row.relationshipStage) : "") as Client["relationshipStage"],
    portalLogoAvailable: numberValue(row.portalLogoAvailable) === 1,
    portalLogoUpdatedAt: String(row.portalLogoUpdatedAt || ""),
    createdAt: String(row.createdAt || ""),
    updatedAt: String(row.updatedAt || ""),
    portalUsername: String(row.portalUsername || ""),
  }));
}

export async function getClientPortalState(session: AuthSession, requestedClientId: number | null, requestedYear: number): Promise<ClientPortalState> {
  await ensureClientPortalDatabase();
  await ensureClientAccountsDatabase();
  const scoped = await isPortalPlanner(session);
  const clients = session.clientId === null ? await listClients(session,scoped) : [];
  const clientId = session.clientId ?? clients.find(client => client.id === requestedClientId)?.id ?? clients[0]?.id ?? null;
  const currentYear = Number(new Intl.DateTimeFormat('en', {timeZone:'Africa/Cairo',year:'numeric'}).format(new Date()));
  const year = Number.isInteger(requestedYear) && requestedYear >= 2000 && requestedYear <= 2100 ? requestedYear : currentYear;
  if (!clientId) return { viewerMode: session.clientId === null ? "staff" : "client", client: null, clients, year, years: [currentYear], invoices: [], summaries: [], financials:null, plans: [] };

  let planning: ClientPortalState["planning"];
  if (session.clientId === null && (session.isAdmin || scoped)) {
    await ensureTasksDatabase();
    const people = await planningPeople(session);
    const manager = await database.prepare("SELECT manager_id FROM portal_client_managers WHERE client_id=?").bind(clientId).first<{manager_id:number}>();
    const schedules = await database.prepare("SELECT plan_slot AS slot,start_at AS startAt,deadline_at AS deadlineAt,assigned_user_id AS designerId,status,timing_json AS timingJson FROM agency_tasks WHERE plan_slot LIKE ?").bind(`${clientId}/${year}/%`).all<Omit<NonNullable<ClientPortalState["planning"]>["schedules"][number],"hasPresetTiming"> & {timingJson:string}>();
    planning = {canEditPresetTiming:session.isAdmin && !session.preview, managerId:manager?.manager_id ?? null, designers:people.designers, schedules:schedules.results.map(({timingJson,...schedule})=>({...schedule,hasPresetTiming:parseTaskTiming(timingJson).presetId !== null})), ...(session.isAdmin ? {managers:people.managers} : {})};
  }
  const account = await getClientAccount(clientId);
  if (!account) return { viewerMode: session.clientId === null ? "staff" : "client", client: null, clients, year, years: [currentYear], invoices: [], summaries: [], financials:null, plans: [] };
  const mayReadFinancials = session.clientId !== null ? clientAccess(session.roleLabel).invoices : session.isAdmin || session.permissions?.includes('finance');
  const [plansResult, yearsResult, logoResult, finance] = await Promise.all([
    database.prepare(`SELECT p.id, p.client_id AS clientId, p.year, p.month, p.part, p.title, p.url, p.notes,
        p.published, p.created_by AS createdBy, COALESCE(u.display_name, u.username, '') AS createdByName,
        p.created_at AS createdAt, p.updated_at AS updatedAt
      FROM client_portal_plans p LEFT JOIN auth_users u ON u.id = p.created_by
      WHERE p.client_id = ? AND p.year = ? ${session.clientId === null ? "" : "AND p.published = 1"}
      ORDER BY p.month, p.part`).bind(clientId, year).all<Record<string, unknown>>(),
    database.prepare(`SELECT DISTINCT year FROM (
        SELECT CAST(substr(date, 1, 4) AS INTEGER) AS year FROM documents WHERE client_id = ? AND type = 'invoice'
        UNION SELECT year FROM client_portal_plans WHERE client_id = ?
      ) WHERE year BETWEEN 2000 AND 2100 ORDER BY year DESC`).bind(clientId, clientId).all<Record<string, unknown>>(),
    database.prepare(`SELECT CASE WHEN portal_logo_key <> '' THEN 1 ELSE 0 END AS portalLogoAvailable,
      portal_logo_updated_at AS portalLogoUpdatedAt FROM clients WHERE id = ?`).bind(clientId).first<Record<string, unknown>>(),
    mayReadFinancials ? getClientPortalFinance(clientId,year) : Promise.resolve(null),
  ]);
  const years = [...new Set([currentYear, year, ...yearsResult.results.map((row) => numberValue(row.year)).filter(Boolean), ...(finance?.years || [])])].sort((left, right) => right - left);
  return {
    viewerMode: session.clientId === null ? "staff" : "client",
    planning,
    client: {
      ...account.client,
      ...(session.clientId !== null ? {notes:'',monthlyFee:0,paymentSchedule:'',contractStatus:'not_set' as const} : {}),
      portalLogoAvailable: numberValue(logoResult?.portalLogoAvailable) === 1,
      portalLogoUpdatedAt: String(logoResult?.portalLogoUpdatedAt || ""),
    },
    clients,
    year,
    years,
    invoices: session.clientId !== null && !clientAccess(session.roleLabel).invoices ? [] : account.invoices.map(invoice=>({...invoice,...finance?.invoicePosting.get(invoice.id)})),
    summaries: [],
    financials:finance?.financials ?? null,
    plans: session.clientId !== null && !clientAccess(session.roleLabel).plans ? [] : plansResult.results.map(mapPlan),
  };
}

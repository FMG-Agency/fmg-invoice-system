import { database } from "./database";
import { inferClientType } from "./client-engagement";

const columns = [
  ["client_type", "TEXT NOT NULL DEFAULT ''"],
  ["post_trial_monthly_fee", "REAL"],
  ["trial_enabled", "INTEGER NOT NULL DEFAULT 0"],
  ["trial_revision", "INTEGER NOT NULL DEFAULT 0"],
  ["directory_version", "INTEGER NOT NULL DEFAULT 0"],
  ["trial_enabled_at", "TEXT NOT NULL DEFAULT ''"],
  ["contract_key", "TEXT NOT NULL DEFAULT ''"],
  ["contract_name", "TEXT NOT NULL DEFAULT ''"],
  ["contract_type", "TEXT NOT NULL DEFAULT ''"],
  ["contract_updated_at", "TEXT NOT NULL DEFAULT ''"],
] as const;

let ready: Promise<void> | null = null;
export async function ensureClientEngagementDatabase() {
  ready ??= (async () => {
    const existing = (await database.prepare("PRAGMA table_info(clients)").all<{ name: string }>()).results;
    if (!existing.length) throw new Error("Client database has not been initialized.");
    for (const [name, definition] of columns) {
      if (existing.some(column => column.name === name)) continue;
      try { await database.prepare(`ALTER TABLE clients ADD COLUMN ${name} ${definition}`).run(); }
      catch (error) { if (!/duplicate column name/i.test(String(error))) throw error; }
    }
    // Preserve all legacy financial fields. Only classify; never enroll an old client in a trial.
    const profiles = await database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='client_ledger_profiles'").first();
    const fee = profiles ? "COALESCE((SELECT monthly_fee_cents / 100.0 FROM client_ledger_profiles p WHERE p.client_id=clients.id),monthly_fee,0)" : "COALESCE(monthly_fee,0)";
    await database.prepare(`UPDATE clients SET client_type=CASE WHEN ${fee}>0 THEN 'retainer' ELSE 'project' END WHERE client_type=''`).run();
  })();
  try { await ready; } catch (error) { ready = null; throw error; }
}

export function mapClientEngagement(row: Record<string, unknown>, monthlyFee = Number(row.monthlyFee || 0)) {
  return {
    clientType: inferClientType(row.clientType ?? row.client_type, monthlyFee),
    postTrialMonthlyFee: row.postTrialMonthlyFee == null && row.post_trial_monthly_fee == null ? null : Number(row.postTrialMonthlyFee ?? row.post_trial_monthly_fee),
    trialEnabled: Number(row.trialEnabled ?? row.trial_enabled ?? 0) === 1,
    trialRevision: Number(row.trialRevision ?? row.trial_revision ?? 0),
    directoryVersion: Number(row.directoryVersion ?? row.directory_version ?? 0),
    contractName: String(row.contractName ?? row.contract_name ?? ""),
    contractAvailable: Boolean(row.contractAvailable ?? row.contract_key),
    contractUpdatedAt: String(row.contractUpdatedAt ?? row.contract_updated_at ?? ""),
  };
}

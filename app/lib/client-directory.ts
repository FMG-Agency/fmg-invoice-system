import { z } from "zod";
import { database } from "./database";
import { clientTrialDates, inferClientType } from "./client-engagement";
import { ensureClientEngagementDatabase } from "./client-engagement-store";
import { parseClientPaymentDay } from "./client-payment-schedule";
import { deletePrivateFile, putPrivateFile } from "./file-storage";

const optionalText = z.string().trim().max(5000).default("");
const fee = z.number().finite().min(0).max(1_000_000_000).refine(value => Math.abs(value * 100 - Math.round(value * 100)) < 0.00001, "Use at most two decimal places.");
export const clientDirectoryPayload = z.object({
  name: z.string().trim().min(1).max(160), companyName: optionalText,
  ownerName: z.string().trim().max(160).default(""), phone: z.string().trim().max(80).default(""),
  email: z.union([z.string().trim().email(), z.literal("")]).default(""), address: optionalText, notes: optionalText,
  agencyKey: z.enum(["fmg", "digital_empire"]).default("fmg"),
  lifecycleStatus: z.enum(["active", "inactive", "hold", "shoot", "prospect"]).default("prospect"),
  activity: z.string().trim().max(160).default(""),
  startDate: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => clientTrialDates(value) !== null, "Choose a valid start date."), z.literal("")]).default(""),
  paymentSchedule: z.string().trim().max(160).default(""), monthlyFee: fee.default(0),
  contractStatus: z.enum(["contract", "no_contract", "not_set"]).default("not_set"),
  relationshipStage: z.enum(["new", "old", ""]).default(""),
  clientType: z.enum(["retainer", "project"]).optional(), postTrialMonthlyFee: fee.nullable().optional(),
  trialEnabled: z.boolean().optional(), expectedVersion: z.number().int().nonnegative().optional(),
  contractUpload: z.object({name: z.string().trim().min(1).max(240), type: z.enum(["application/pdf", "image/jpeg", "image/png"]), data: z.string().min(4).max(4_194_304)}).optional(),
  removeContract: z.boolean().optional(),
});

export class ClientDirectoryError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function decodeClientContract(upload: NonNullable<z.infer<typeof clientDirectoryPayload>["contractUpload"]>) {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(upload.data) || upload.data.length % 4 !== 0) throw new ClientDirectoryError("Invalid contract file.");
  const bytes = Buffer.from(upload.data, "base64");
  if (!bytes.length || bytes.length > 3 * 1024 * 1024) throw new ClientDirectoryError("Contract must be 3 MB or smaller.");
  const type = bytes.subarray(0, 5).toString() === "%PDF-" ? "application/pdf"
    : bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ? "image/png"
    : bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? "image/jpeg" : "";
  if (!type || type !== upload.type) throw new ClientDirectoryError("Use a valid PDF, JPG, or PNG contract.");
  return { bytes, type, extension: type === "application/pdf" ? "pdf" : type === "image/png" ? "png" : "jpg" };
}

/** One transaction saves the profile, its billing projection and private contract reference. */
export async function saveDirectoryClient(input: z.infer<typeof clientDirectoryPayload>, id?: number) {
  await ensureClientEngagementDatabase();
  const old = id ? await database.prepare("SELECT * FROM clients WHERE id=?").bind(id).first<Record<string, unknown>>() : null;
  if (id && !old) throw new ClientDirectoryError("Client not found.", 404);
  if (old && input.expectedVersion !== undefined && Number(old.directory_version) !== input.expectedVersion) throw new ClientDirectoryError("This client changed. Refresh before saving.", 409);
  const clientType = input.clientType ?? inferClientType(old?.client_type, input.monthlyFee);
  const postFee = input.postTrialMonthlyFee === undefined ? old?.post_trial_monthly_fee ?? null : input.postTrialMonthlyFee;
  const trialEnabled = clientType === "retainer" && (input.trialEnabled ?? Number(old?.trial_enabled ?? 0) === 1);
  if (!old && input.clientType === "retainer" && !trialEnabled) throw new ClientDirectoryError("Review and enable the three-month trial for a new retainer.");
  if (input.clientType && (!input.ownerName || !input.phone)) throw new ClientDirectoryError("Enter the owner's name and phone number.");
  if (trialEnabled && (!clientTrialDates(input.startDate) || parseClientPaymentDay(input.paymentSchedule) === null || postFee === null)) throw new ClientDirectoryError("Review the start date, monthly payment day and post-trial fee before enabling the trial.");
  if (input.contractUpload && input.removeContract) throw new ClientDirectoryError("Choose either a replacement contract or remove contract.");
  const trialChanged = !old || clientType !== old.client_type || input.startDate !== old.start_date || Number(input.monthlyFee) !== Number(old.monthly_fee)
    || postFee !== old.post_trial_monthly_fee || Number(trialEnabled) !== Number(old.trial_enabled);
  const revision = Number(old?.trial_revision ?? 0) + (trialChanged ? 1 : 0);
  const enabledAt = trialEnabled ? (trialChanged || !old?.trial_enabled_at ? new Date().toISOString() : String(old.trial_enabled_at)) : "";
  let key = input.removeContract ? "" : String(old?.contract_key ?? "");
  let contractName = input.removeContract ? "" : String(old?.contract_name ?? "");
  let contractType = input.removeContract ? "" : String(old?.contract_type ?? "");
  let contractUpdatedAt = String(old?.contract_updated_at ?? "");
  let uploadedKey = "";
  if (input.contractUpload) {
    const file = decodeClientContract(input.contractUpload);
    uploadedKey = `client-contracts/${crypto.randomUUID()}.${file.extension}`;
    await putPrivateFile(uploadedKey, file.bytes, file.type);
    key = uploadedKey; contractName = input.contractUpload.name; contractType = file.type; contractUpdatedAt = new Date().toISOString();
  } else if (input.removeContract) contractUpdatedAt = new Date().toISOString();
  try {
    const values = [input.name, input.companyName, input.ownerName, input.phone, input.email, input.address, input.notes, input.agencyKey, input.lifecycleStatus, input.activity,
      input.startDate, input.paymentSchedule, input.monthlyFee, input.contractStatus, input.relationshipStage, clientType, postFee as number | null, Number(trialEnabled), revision, enabledAt, key, contractName, contractType, contractUpdatedAt];
    if (!id) {
      await database.prepare(`INSERT INTO clients(name,company_name,owner_name,phone,email,address,notes,agency_key,lifecycle_status,activity,start_date,payment_schedule,monthly_fee,contract_status,relationship_stage,
        client_type,post_trial_monthly_fee,trial_enabled,trial_revision,trial_enabled_at,contract_key,contract_name,contract_type,contract_updated_at)
        VALUES(${values.map(() => "?").join(",")})`).bind(...values).run();
    } else {
      await database.batch([
        database.prepare("INSERT INTO client_ledger_guard(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM clients WHERE id=? AND directory_version=?) THEN 1 ELSE 0 END").bind(id,Number(old!.directory_version)),
        database.prepare("DELETE FROM client_ledger_guard"),
        database.prepare(`UPDATE clients SET name=?,company_name=?,owner_name=?,phone=?,email=?,address=?,notes=?,agency_key=?,lifecycle_status=?,activity=?,start_date=?,payment_schedule=?,monthly_fee=?,contract_status=?,relationship_stage=?,
          client_type=?,post_trial_monthly_fee=?,trial_enabled=?,trial_revision=?,trial_enabled_at=?,contract_key=?,contract_name=?,contract_type=?,contract_updated_at=?,directory_version=directory_version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(...values,id),
        database.prepare(`UPDATE client_ledger_profiles SET start_date=?,payment_schedule=?,monthly_fee_cents=?,
          agency_key=?,status=?,
          version=version+1,updated_at=CURRENT_TIMESTAMP WHERE client_id=?`).bind(input.startDate,input.paymentSchedule,Math.round(input.monthlyFee*100),input.agencyKey,input.lifecycleStatus,id),
      ]);
    }
  } catch (error) {
    if (uploadedKey) await deletePrivateFile(uploadedKey).catch(() => undefined);
    if (/client_ledger_changed/.test(String(error))) throw new ClientDirectoryError("This client changed. Refresh before saving.",409);
    throw error;
  }
  if (old?.contract_key && String(old.contract_key) !== key) await deletePrivateFile(String(old.contract_key)).catch(() => undefined);
}

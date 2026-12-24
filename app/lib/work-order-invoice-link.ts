import type { AuthSession } from "./auth-server";
import { database } from "./database";

export class InvoiceLinkError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export function canLinkExistingInvoices(session: AuthSession) {
  if (session.clientId != null) return false;
  if (session.isAdmin) return true;
  const role = session.roleLabel.toLowerCase().replace(/[^a-z]+/g, " ");
  return role.includes("account") && role.includes("manager") &&
    (session.permissions ?? []).some(permission => permission === "invoices" || permission === "all_data");
}

async function linkableOrder(session: AuthSession, id: number) {
  if (!canLinkExistingInvoices(session)) throw new InvoiceLinkError("Invoice access is required to link an existing invoice.", 403);
  const order = await database.prepare(`SELECT p.id, p.client_id AS clientId, p.draft_invoice_id AS invoiceId,
    COALESCE(c.agency_key, 'fmg') AS companyKey
    FROM production_work_orders p JOIN clients c ON c.id=p.client_id
    WHERE p.id=? AND (?=1 OR p.created_by_user_id=?)`)
    .bind(id, session.isAdmin ? 1 : 0, session.userId)
    .first<{id:number;clientId:number;invoiceId:number|null;companyKey:string}>();
  if (!order) throw new InvoiceLinkError("Work order not found or outside your access.", 404);
  return order;
}

export async function existingInvoiceOptions(session: AuthSession, orderId: number) {
  const order = await linkableOrder(session, orderId);
  if (order.invoiceId !== null) return [];
  const result = await database.prepare(`SELECT d.id, d.generated_code AS generatedCode, d.date, d.total, d.currency,
    d.project, c.name AS categoryName FROM documents d JOIN categories c ON c.id=d.category_id
    WHERE d.type='invoice' AND d.client_id=? AND d.company_key=? AND d.production_work_order_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM production_work_orders p WHERE p.draft_invoice_id=d.id)
    ORDER BY d.date DESC, d.id DESC`).bind(order.clientId, order.companyKey).all<{
      id:number;generatedCode:string;date:string;total:number;currency:string;project:string;categoryName:string;
    }>();
  return result.results;
}

export async function linkExistingInvoice(session: AuthSession, orderId: number, invoiceId: number) {
  if (session.preview) throw new InvoiceLinkError("Account view is read-only.", 403);
  const order = await linkableOrder(session, orderId);
  const invoice = await database.prepare(`SELECT id, type, client_id AS clientId, company_key AS companyKey,
    production_work_order_id AS orderId FROM documents WHERE id=?`).bind(invoiceId)
    .first<{id:number;type:string;clientId:number;companyKey:string;orderId:number|null}>();
  if (!invoice || invoice.type !== "invoice") throw new InvoiceLinkError("Invoice not found.", 404);
  if (invoice.clientId !== order.clientId || invoice.companyKey !== order.companyKey)
    throw new InvoiceLinkError("Choose an invoice for the same client and company as this work order.", 400);
  if (order.invoiceId === invoiceId && invoice.orderId === orderId) return;
  if (order.invoiceId !== null || invoice.orderId !== null || await database.prepare("SELECT id FROM production_work_orders WHERE draft_invoice_id=?").bind(invoiceId).first())
    throw new InvoiceLinkError("The invoice or work order is already linked. Refresh and choose an available invoice.", 409);

  // Recheck both sides inside the write transaction, including the current client
  // and owner. Linking never edits invoice content, counters, status or finances.
  await database.batch([
    database.prepare(`UPDATE documents SET production_work_order_id=? WHERE id=? AND type='invoice'
      AND production_work_order_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM production_work_orders WHERE draft_invoice_id=?)
      AND NOT EXISTS (SELECT 1 FROM documents WHERE production_work_order_id=?)
      AND EXISTS (SELECT 1 FROM production_work_orders p JOIN clients c ON c.id=p.client_id
        WHERE p.id=? AND p.draft_invoice_id IS NULL AND p.client_id=documents.client_id
          AND COALESCE(c.agency_key,'fmg')=documents.company_key AND (?=1 OR p.created_by_user_id=?))`)
      .bind(orderId, invoiceId, invoiceId, orderId, orderId, session.isAdmin ? 1 : 0, session.userId),
    database.prepare(`UPDATE production_work_orders SET draft_invoice_id=?, invoice_link_kind='existing', updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND draft_invoice_id IS NULL AND EXISTS (SELECT 1 FROM documents d
        WHERE d.id=? AND d.production_work_order_id=production_work_orders.id AND d.client_id=production_work_orders.client_id)`)
      .bind(invoiceId, orderId, invoiceId),
  ]);
  const linked = await database.prepare(`SELECT p.id FROM production_work_orders p JOIN documents d ON d.id=p.draft_invoice_id
    WHERE p.id=? AND d.id=? AND d.production_work_order_id=p.id`).bind(orderId, invoiceId).first();
  if (!linked) throw new InvoiceLinkError("The invoice or work order changed while linking. Refresh and try again.", 409);
}

export async function unlinkInvoice(session: AuthSession, orderId: number, invoiceId: number) {
  if (session.preview) throw new InvoiceLinkError("Account view is read-only.", 403);
  const order = await linkableOrder(session, orderId);
  const invoice = await database.prepare("SELECT id, production_work_order_id AS orderId FROM documents WHERE id=? AND type='invoice'")
    .bind(invoiceId).first<{id:number;orderId:number|null}>();
  if (!invoice) throw new InvoiceLinkError("Invoice not found. Refresh the work order.", 404);
  if (order.invoiceId === null && invoice.orderId === null) return;
  if (order.invoiceId !== invoiceId || invoice.orderId !== orderId)
    throw new InvoiceLinkError("This invoice link has changed. Refresh before unlinking.", 409);

  try {
    // The expected invoice guards stale tabs. Both pointers clear together; no
    // invoice content, payment, serial, or deletion operation belongs here.
    await database.batch([
      database.prepare(`INSERT INTO production_invoice_link_guard(value) SELECT CASE WHEN EXISTS (
        SELECT 1 FROM production_work_orders p JOIN documents d ON d.id=p.draft_invoice_id
        WHERE p.id=? AND d.id=? AND d.production_work_order_id=p.id AND (?=1 OR p.created_by_user_id=?)
      ) THEN 1 ELSE 0 END`).bind(orderId,invoiceId,session.isAdmin ? 1 : 0,session.userId),
      database.prepare("UPDATE documents SET production_work_order_id=NULL WHERE id=? AND production_work_order_id=?").bind(invoiceId,orderId),
      database.prepare("UPDATE production_work_orders SET draft_invoice_id=NULL, invoice_link_kind='converted', updated_at=CURRENT_TIMESTAMP WHERE id=? AND draft_invoice_id=?").bind(orderId,invoiceId),
      database.prepare("DELETE FROM production_invoice_link_guard"),
    ]);
  } catch (error) {
    if (/production_invoice_link_changed/.test(String(error))) {
      // Two simultaneous clicks may have already completed the same unlink.
      const cleared = await database.prepare(`SELECT p.id FROM production_work_orders p JOIN documents d ON d.id=?
        WHERE p.id=? AND p.draft_invoice_id IS NULL AND d.production_work_order_id IS NULL`)
        .bind(invoiceId,orderId).first();
      if (cleared) return;
      throw new InvoiceLinkError("This invoice link has changed. Refresh before unlinking.", 409);
    }
    throw error;
  }
}

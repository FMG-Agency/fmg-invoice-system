import { database } from "./database";
import { notifyDocumentCreated } from "./document-notices";

// Counter allocation and copying share one write transaction: repeated clicks cannot
// create multiple invoices or consume extra numbers for the same quotation.
export async function convertQuotationToInvoice(id: number, userId: number, author: string) {
  const source = await database.prepare(`SELECT c.name,c.company_name AS companyName FROM documents d JOIN clients c ON c.id=d.client_id WHERE d.id=? AND d.type='quotation'`).bind(id).first<{name:string;companyName:string}>();
  if (!source) throw new Error("Quotation not found.");
  const clientPart = (source.companyName || source.name).trim().replace(/[^A-Za-z0-9\u0600-\u06FF]+/g,"-").replace(/^-|-$/g,"") || "CLIENT";
  const date = new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  const results = await database.batch([
    database.prepare(`UPDATE categories SET counter=counter+CASE WHEN EXISTS(SELECT 1 FROM reusable_document_serials r WHERE r.category_id=categories.id) THEN 0 ELSE 1 END, updated_at=CURRENT_TIMESTAMP
      WHERE id=(SELECT category_id FROM documents WHERE id=? AND type='quotation') AND NOT EXISTS(SELECT 1 FROM documents WHERE source_quotation_id=?)`).bind(id,id),
    database.prepare(`INSERT INTO documents(type,company_key,generated_code,client_id,category_id,date,valid_until,prepared_by,currency,project,status,items_json,subtotal,discount,tax,total,payment_terms,notes_exclusions,pdf_key,created_by_user_id,created_by_name,source_quotation_id)
      SELECT 'invoice',d.company_key,? || '-' || c.prefix || printf('%04d',COALESCE((SELECT MIN(serial) FROM reusable_document_serials WHERE category_id=c.id),c.counter)),d.client_id,d.category_id,?,d.valid_until,d.prepared_by,d.currency,d.project,'Draft',d.items_json,d.subtotal,d.discount,d.tax,d.total,d.payment_terms,d.notes_exclusions,'',?,?,d.id
      FROM documents d JOIN categories c ON c.id=d.category_id WHERE d.id=? AND d.type='quotation' AND NOT EXISTS(SELECT 1 FROM documents WHERE source_quotation_id=?)`).bind(clientPart,date,userId,author,id,id),
    database.prepare(`DELETE FROM reusable_document_serials WHERE (category_id,serial) IN (SELECT category_id,CAST(substr(generated_code,length(rtrim(generated_code,'0123456789'))+1) AS INTEGER) FROM documents WHERE source_quotation_id=?)`).bind(id),
  ]);
  if (results[1].rowsAffected === 1) {
    await notifyDocumentCreated(Number(results[1].lastInsertRowid));
  }
}

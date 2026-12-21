import { database } from "./database";
import { administratorUserIds, notifyUsers } from "./notifications";

// Call only after a new row was inserted, never when updating or reusing a document.
export async function notifyDocumentCreated(documentId: number) {
  try {
    const document = await database.prepare(`SELECT d.type, d.generated_code AS code,
        d.created_by_name AS author, COALESCE(NULLIF(c.company_name, ''), c.name) AS clientName
      FROM documents d JOIN clients c ON c.id = d.client_id WHERE d.id = ?`)
      .bind(documentId).first<{ type: "invoice" | "quotation"; code: string; author: string; clientName: string }>();
    if (!document) return;
    const label = document.type === "invoice" ? "invoice" : "quotation";
    await notifyUsers(await administratorUserIds(), {
      type: `document_${label}_created`,
      title: `New ${label} · ${document.code}`,
      message: `${document.author || "An FMG user"} created ${label} ${document.code} for ${document.clientName}.`,
      targetView: document.type,
      entityId: documentId,
      // Every active administrator receives creation notices, including their own.
    });
  } catch {
    // A notification failure must not turn a successfully saved document into an error.
    console.error("Document creation notification failed");
  }
}

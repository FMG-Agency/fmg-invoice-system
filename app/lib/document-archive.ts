import type { DocumentRecord } from "../types";

export function documentArchiveState(document: Pick<DocumentRecord, "type" | "status" | "deletedAt" | "ledgerPosted">) {
  if (document.deletedAt) return "Deleted";
  return document.type === "invoice" ? document.ledgerPosted ? "ledger-posted" : "ledger-pending" : document.status;
}

export function documentArchiveFilters(tab: "all" | "invoice" | "quotation") {
  return [
    ...(tab !== "quotation" ? [{ value: "ledger-pending", label: "Not sent to account" }, { value: "ledger-posted", label: "In client account" }] : []),
    ...(tab !== "invoice" ? ["Draft", "Sent", "Approved", "Paid", "Rejected"].map(value => ({ value, label: tab === "all" ? `Quotation · ${value}` : value })) : []),
    { value: "Deleted", label: "Deleted" },
  ];
}

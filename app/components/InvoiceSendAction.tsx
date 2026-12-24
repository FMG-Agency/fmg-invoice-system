"use client";

import { CheckCircle2, LoaderCircle, Send } from "lucide-react";
import { useRef, useState } from "react";
import type { DocumentRecord } from "../types";
import styles from "./InvoiceSendAction.module.css";

export function InvoiceSendAction({ document, disabled, canSend, onSend, onError }: {
  document: DocumentRecord;
  disabled: boolean;
  canSend: boolean;
  onSend: (confirmExcluded: boolean) => Promise<void>;
  onError: (message: string) => void;
}) {
  const [sending, setSending] = useState(false);
  const locked = useRef(false);
  const name = document.companyName || document.clientName;
  const amount = `${new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(document.total)} ${document.currency}`;

  async function send() {
    if (locked.current || disabled || !canSend || document.ledgerPosted) return;
    if (document.ledgerExcluded && !window.confirm(`Send ${document.generatedCode} to ${name}'s account as a debit of ${amount}? This invoice was excluded from the imported balances. Only continue if its amount is not already included in the imported sheet.`)) return;
    locked.current = true;
    setSending(true);
    try { await onSend(Boolean(document.ledgerExcluded)); }
    catch (error) { onError(error instanceof Error ? error.message : "Could not send the invoice. Please try again."); }
    finally { locked.current = false; setSending(false); }
  }

  return <div className={styles.control}>
    {document.ledgerPosted ? <span className={styles.sent}><CheckCircle2 size={16} aria-hidden="true" />In client account</span>
      : canSend ? <button type="button" className={styles.send} disabled={disabled || sending} onClick={() => void send()} aria-label={`Send To ${name} · ${document.generatedCode}`} title={`Add ${amount} as a debit to ${name}'s account`}>
        {sending ? <LoaderCircle size={16} className={styles.spin} aria-hidden="true" /> : <Send size={16} aria-hidden="true" />}{sending ? "Sending…" : "Send To"}
      </button> : <span className={styles.pending}>Not sent to account</span>}
    <small>{name}</small>
    {!document.ledgerPosted && <span className={styles.hint}>{!canSend ? "Only an administrator can send invoices" : document.ledgerExcluded ? "Excluded from imported balances" : "Adds this invoice as a debit"}</span>}
  </div>;
}

import { database } from './database';
import { clientLedgerQuery, ensureClientLedger, getClientLedgerState, invoiceLedgerSql } from './client-ledger';
import type { ClientPortalFinancialCurrency } from '../types';

/** Read the Finance ledger for one authorized account, exposing only client-facing fields. */
export async function getClientPortalFinance(clientId: number, year: number) {
  const query = clientLedgerQuery.parse({clientId, year, month:null, currency:'EGP'});
  if (query.clientId === null) throw new Error('A client account is required.');
  await ensureClientLedger();
  const posting = invoiceLedgerSql('d');
  const [periodRows, invoiceRows] = await Promise.all([
    database.prepare(`SELECT currency, reporting_year AS year FROM client_ledger_history WHERE client_id=?
      UNION SELECT currency, CAST(substr(date,1,4) AS INTEGER) AS year FROM client_ledger_history WHERE client_id=? AND date<>''
      UNION SELECT currency, CAST(substr(transaction_date,1,4) AS INTEGER) AS year FROM client_financial_transactions WHERE client_id=?
      UNION SELECT currency, CAST(substr(date,1,4) AS INTEGER) AS year FROM documents WHERE client_id=? AND type='invoice'`)
      .bind(query.clientId,query.clientId,query.clientId,query.clientId).all<{currency:string;year:number}>(),
    database.prepare(`SELECT d.id,${posting.posted} AS posted,${posting.excluded} AS excluded
      FROM documents d WHERE d.client_id=? AND d.type='invoice'`).bind(query.clientId).all<{id:number;posted:number;excluded:number}>(),
  ]);
  const currencies = [...new Set(['EGP',...periodRows.results.map(row=>row.currency).filter(value=>/^[A-Z]{3}$/.test(value))])].sort();
  const accounts: ClientPortalFinancialCurrency[] = await Promise.all(currencies.map(async currency=>{
    const state = await getClientLedgerState({...query,currency},{clientOnly:true});
    const account = state.accounts.find(row=>row.clientId===query.clientId)!;
    return {
      currency,
      openingCents:account.openingCents,
      debitCents:account.debitCents,
      creditCents:account.creditCents,
      balanceCents:account.balanceCents,
      entries:state.entries.map(entry=>({
        key:entry.key,date:entry.date,description:entry.description,category:entry.category,
        debitCents:entry.debitCents,creditCents:entry.creditCents,balanceCents:entry.balanceCents,
        isOpening:entry.isOpening,reference:entry.reference,paymentMethod:entry.paymentMethod,
        documentId:entry.documentId,
      })),
    };
  }));
  return {
    financials:{year:query.year,accounts},
    years:[...new Set(periodRows.results.map(row=>Number(row.year)).filter(value=>Number.isInteger(value)&&value>=2000&&value<=2100))],
    invoicePosting:new Map(invoiceRows.results.map(row=>[Number(row.id),{ledgerPosted:Boolean(row.posted),ledgerExcluded:Boolean(row.excluded)}])),
  };
}

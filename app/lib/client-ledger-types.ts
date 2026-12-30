import type { TreasuryEntry, TreasuryState } from './treasury';

export type LedgerClientStatus = 'active' | 'inactive' | 'hold' | 'prospect' | 'shoot';
export type LedgerSource = 'invoice' | 'transaction' | 'history' | 'inferred-payment';
export type ClientLedgerProfile = {
  clientId:number; name:string; agencyKey:string; status:LedgerClientStatus; activity:string;
  startDate:string; paymentSchedule:string; monthlyFeeCents:number; contractStatus:string;
  relationshipStage:string; notes:string; profileVersion:number; directoryVersion?:number; imported:boolean;
  clientType?: 'retainer' | 'project'; trialEnabled?: boolean; postTrialMonthlyFee?: number | null; baseMonthlyFeeCents?: number;
};
export type ClientLedgerAccount = ClientLedgerProfile & {
  openingCents:number; debitCents:number; creditCents:number; balanceCents:number;
  /** Monthly plans are always EGP; these never enter the selected-currency ledger balance. */
  annualPlanCents:number; selectedPlanCents:number; undatedCount:number; entryCount:number;
};
export type ClientLedgerEntry = {
  key:string; id:number; clientId:number; documentId:number|null; date:string; year:number; currency:string;
  category:string; description:string; debitCents:number; creditCents:number; balanceCents:number;
  source:LedgerSource; sourceLabel:string; version:string; editable:boolean; isOpening:boolean;
  reference:string; paymentMethod:string; author:string; sourceSheet:string; sourceRow:number|null;
  transactionType:'charge'|'payment'|'credit'|'refund'|null;
  descriptionEditable?:boolean;
  descriptionVersion?:string;
  descriptionOverride?:boolean;
  defaultDescription?:string;
  categoryOverride?:boolean;
  defaultCategory?:string;
  treasuryEntryId?:string;
  treasuryMonth?:string;
};
export type ClientLedgerInvoice = {
  id:number; code:string; clientId:number; date:string; currency:string; totalCents:number;
  paidCents:number; remainingCents:number; status:string; excluded:boolean;
};
export type ClientLedgerPlan = {clientId:number;year:number;month:number;amountCents:number;status:'planned'|'confirmed'|'paused';notes:string;version:string};
export type ClientLedgerState = {
  canManageInvoicePosting?:boolean;
  monthlyBilling?:{
    startDate:string;eligibleClients:number;monthlyTotalCents:number;nextDueDate:string;nextDueCount:number;nextDueTotalCents:number;
    recent:{clientId:number;serviceMonth:string;dueDate:string;documentId:number;code:string;outcome:string;available:number}[];
  };
  year:number;month:number|null;currency:string;currencies:string[];clientId:number|null;
  accounts:ClientLedgerAccount[];entries:ClientLedgerEntry[];openingEntry:ClientLedgerEntry|null;invoices:ClientLedgerInvoice[];plans:ClientLedgerPlan[];
  totals:{openingCents:number;debitCents:number;creditCents:number;balanceCents:number;dueCents:number;advanceCents:number;annualPlanCents:number;selectedPlanCents:number};
  importInfo:{sourceFile:string;importedAt:string;clients:number;rows:number;excludedInvoices:number;notes:string[]}|null;
};
export type LedgerTreasuryEditContext = {
  state: TreasuryState;
  entry: TreasuryEntry;
  ledger: {transactionId:number;clientId:number;descriptionVersion:string;description:string|null;category:string|null;defaultCategory:string};
};

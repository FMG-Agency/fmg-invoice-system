export type CrewLedgerCategory = 'photographer' | 'videographer' | 'model';
export type CrewLedgerPerson = { crewId:number; name:string; category:CrewLedgerCategory; modelGroup:string; active:boolean; archived:boolean };
export type CrewLedgerAccount = CrewLedgerPerson & { openingCents:number; debitCents:number; creditCents:number; balanceCents:number; workOrderCount:number; unpricedCount:number };
export type CrewLedgerAssignment = {
  key:string; orderId:number; orderUid:string; orderCode:string; workDate:string; clientName:string;
  resourceName:string; category:CrewLedgerCategory; crewId:number|null; feeCents:number|null;
  description:string; version:number; sourceVersion:string; sourceActive:boolean;
};
export type CrewLedgerEntry = {
  key:string; id:number|null; crewId:number; date:string; category:string; description:string;
  reference:string; paymentMethod:string; debitCents:number; creditCents:number; balanceCents:number;
  isOpening:boolean; source:'work_order'|'manual'; editable:boolean; version:number;
  kind:'payment'|'charge'|'adjustment'|'opening'; side:'debit'|'credit'; amountCents:number;
  assignmentKey:string|null; orderId:number|null; orderCode:string; sourceActive:boolean;
};
export type CrewLedgerState = {
  year:number; month:number|null; crewId:number|null; accounts:CrewLedgerAccount[];
  people:CrewLedgerPerson[]; selected:CrewLedgerAccount|null; entries:CrewLedgerEntry[];
  assignments:CrewLedgerAssignment[]; canManage:boolean;
};

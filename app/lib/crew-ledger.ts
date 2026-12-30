import { createHash } from 'node:crypto';
import { z } from 'zod';
import { database, type DatabaseStatement } from './database';
import { ensureProductionDatabase } from './production-schema';
import { archiveStatement } from './trash';
import type { AuthSession } from './auth-server';
import type { CrewLedgerAccount, CrewLedgerAssignment, CrewLedgerCategory, CrewLedgerEntry, CrewLedgerPerson, CrewLedgerState } from './crew-ledger-types';

type Row = Record<string, unknown>;
const categories = ['photographer', 'videographer', 'model'] as const;
const money = z.number().int().min(-100_000_000_000).max(100_000_000_000);
const text = z.string().trim().max(2000);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value && value >= '2000-01-01' && value <= '2100-12-31';
}, 'Choose a valid date.');
export const crewLedgerQuery = z.object({ year:z.number().int().min(2000).max(2100), month:z.number().int().min(1).max(12).nullable().default(null), crewId:z.number().int().positive().nullable().default(null) });
export const crewLedgerAction = z.discriminatedUnion('action', [
  z.object({action:z.literal('saveAssignment'),key:z.string().min(1).max(300),crewId:z.number().int().positive(),feeCents:money.nonnegative().nullable(),description:text,expectedVersion:z.number().int().nonnegative(),expectedSourceVersion:z.string().length(64)}),
  z.object({action:z.literal('saveMovement'),id:z.number().int().positive().optional(),requestId:z.string().trim().min(8).max(100),crewId:z.number().int().positive(),date,kind:z.enum(['payment','charge','adjustment','opening']),side:z.enum(['debit','credit']),amountCents:money.refine(value=>value!==0,'Enter a non-zero amount.'),description:text.min(1),category:z.string().trim().max(200).default(''),paymentMethod:z.string().trim().max(160).default(''),reference:z.string().trim().max(200).default(''),assignmentKey:z.string().min(1).max(300).nullable().default(null),expectedVersion:z.number().int().nonnegative().optional()}),
  z.object({action:z.literal('deleteMovement'),id:z.number().int().positive(),expectedVersion:z.number().int().nonnegative()}),
]);
export class CrewLedgerError extends Error { constructor(message:string,readonly status=400){super(message);} }
type Query=z.infer<typeof crewLedgerQuery>;
type Action=z.infer<typeof crewLedgerAction>;
type Actor=Pick<AuthSession,'userId'|'displayName'|'username'>;

let ready:Promise<void>|null=null;
export async function ensureCrewLedger() {
  ready ??= (async()=>{
    await ensureProductionDatabase();
    await database.batch([
      database.prepare(`CREATE TABLE IF NOT EXISTS crew_ledger_people (crew_id INTEGER PRIMARY KEY,name TEXT NOT NULL,category TEXT NOT NULL,model_group TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`),
      database.prepare(`CREATE TABLE IF NOT EXISTS crew_ledger_assignments (key TEXT PRIMARY KEY,order_uid TEXT NOT NULL,option_id TEXT NOT NULL,order_id INTEGER NOT NULL,work_date TEXT NOT NULL,client_name TEXT NOT NULL,resource_name TEXT NOT NULL,category TEXT NOT NULL,source_binding TEXT NOT NULL,crew_id INTEGER NOT NULL,fee_cents INTEGER CHECK(fee_cents IS NULL OR (typeof(fee_cents)='integer' AND fee_cents>=0 AND fee_cents<=100000000000)),description TEXT NOT NULL,source_version TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,created_by INTEGER NOT NULL,updated_by INTEGER NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`),
      database.prepare(`CREATE TABLE IF NOT EXISTS crew_ledger_assignment_history (assignment_key TEXT NOT NULL,version INTEGER NOT NULL,snapshot_json TEXT NOT NULL,archived_by INTEGER NOT NULL,archived_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(assignment_key,version))`),
      database.prepare(`CREATE TABLE IF NOT EXISTS crew_ledger_movements (id INTEGER PRIMARY KEY AUTOINCREMENT,request_id TEXT NOT NULL UNIQUE,crew_id INTEGER NOT NULL,date TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('payment','charge','adjustment','opening')),side TEXT NOT NULL CHECK(side IN ('debit','credit')),amount_cents INTEGER NOT NULL CHECK(typeof(amount_cents)='integer' AND amount_cents<>0 AND abs(amount_cents)<=100000000000),description TEXT NOT NULL,category TEXT NOT NULL DEFAULT '',payment_method TEXT NOT NULL DEFAULT '',reference TEXT NOT NULL DEFAULT '',assignment_key TEXT,order_uid TEXT NOT NULL DEFAULT '',order_id INTEGER,order_code TEXT NOT NULL DEFAULT '',source_binding TEXT NOT NULL DEFAULT '',version INTEGER NOT NULL DEFAULT 1,created_by INTEGER NOT NULL,updated_by INTEGER NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`),
      // Durable request receipts survive movement deletion, so a delayed retry cannot undo a delete.
      database.prepare(`CREATE TABLE IF NOT EXISTS crew_ledger_requests (request_id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,token TEXT NOT NULL,movement_id INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`),
      database.prepare(`CREATE TABLE IF NOT EXISTS crew_ledger_guard (value INTEGER CONSTRAINT crew_ledger_changed CHECK(value=1))`),
      database.prepare('CREATE INDEX IF NOT EXISTS crew_ledger_movement_person_date ON crew_ledger_movements(crew_id,date,id)'),
      database.prepare('CREATE INDEX IF NOT EXISTS crew_ledger_assignment_person ON crew_ledger_assignments(crew_id,work_date)'),
    ]);
  })();
  try{await ready;}catch(error){ready=null;throw error;}
}
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const category=(value:unknown):CrewLedgerCategory|null=>categories.includes(value as CrewLedgerCategory)?value as CrewLedgerCategory:null;
const compatible=(left:CrewLedgerCategory,right:CrewLedgerCategory)=>left==='model'?right==='model':right!=='model';
const orderCode=(id:number)=>`WO-${String(id).padStart(4,'0')}`;
const idValue=(value:unknown)=>Number.isInteger(value)&&Number(value)>0?Number(value):null;
type Source = {assignment:CrewLedgerAssignment; row:Row; optionId:string; binding:string; automaticCrewId:number|null};
type Data={people:CrewLedgerPerson[];sources:Map<string,Source>;assignments:CrewLedgerAssignment[];stored:Map<string,Row>;movements:Row[]};

function inactiveAssignment(row:Row,historical=false):CrewLedgerAssignment {
  return{key:historical?`history:${String(row.key)}:${Number(row.version)}`:String(row.key),orderId:Number(row.order_id),orderUid:String(row.order_uid),orderCode:orderCode(Number(row.order_id)),workDate:String(row.work_date),clientName:String(row.client_name),resourceName:String(row.resource_name),category:category(row.category)!,crewId:Number(row.crew_id),feeCents:row.fee_cents===null?null:Number(row.fee_cents),description:String(row.description),version:Number(row.version),sourceVersion:String(row.source_version),sourceActive:false};
}

async function readData():Promise<Data> {
  const [crew,remembered,orders,saved,movements,history]=await Promise.all([
    database.prepare('SELECT id,name,category,model_group,active,deleted_at FROM production_crew_members').all(),
    database.prepare('SELECT * FROM crew_ledger_people').all(),
    database.prepare('SELECT id,ledger_uid,work_date,client_name,production_options_json,photographer_name,model_name FROM production_work_orders').all(),
    database.prepare('SELECT * FROM crew_ledger_assignments').all(),
    database.prepare('SELECT * FROM crew_ledger_movements ORDER BY date,id').all(),
    database.prepare('SELECT snapshot_json FROM crew_ledger_assignment_history').all(),
  ]);
  const people=new Map<number,CrewLedgerPerson>();
  for(const row of remembered.results) {const kind=category(row.category);if(kind)people.set(Number(row.crew_id),{crewId:Number(row.crew_id),name:String(row.name),category:kind,modelGroup:String(row.model_group),active:false,archived:true});}
  const livePeople=new Map<number,CrewLedgerPerson>();
  for(const row of crew.results) {const kind=category(row.category);if(!kind)continue;const person={crewId:Number(row.id),name:String(row.name),category:kind,modelGroup:String(row.model_group||''),active:Boolean(row.active)&&!row.deleted_at,archived:Boolean(row.deleted_at)};people.set(person.crewId,person);livePeople.set(person.crewId,person);}
  const stored=new Map(saved.results.map(row=>[String(row.key),row]));
  const sources=new Map<string,Source>();
  for(const row of orders.results) {
    if(!row.ledger_uid)continue;
    let options:Row[]=[];
    try{const parsed=JSON.parse(String(row.production_options_json||'[]'));if(Array.isArray(parsed))options=parsed.filter(value=>value&&typeof value==='object');}catch{/* Old orders fall back to their stored legacy names. */}
    if(!options.length) for(const [kind,value] of [['photographer',row.photographer_name],['model',row.model_name]] as const) if(String(value||'').trim())options.push({id:`legacy-${kind}`,type:kind,name:String(value)});
    const counts=new Map<string,number>();for(const option of options)counts.set(String(option.id||''),(counts.get(String(option.id||''))||0)+1);
    for(const option of options) {
      const kind=category(option.type),optionId=String(option.id||'').trim(),name=String(option.name||'').trim();
      // Duplicate/missing IDs cannot be safely linked to a financial agreement.
      if(!kind||!optionId||optionId.length>100||counts.get(optionId)!==1||!name)continue;
      const key=`${row.ledger_uid}:${optionId}`, prior=stored.get(key), rawCrewId=idValue(option.crewMemberId);
      const member=rawCrewId?livePeople.get(rawCrewId):undefined;
      const automaticCrewId=member&&compatible(kind,member.category)?rawCrewId:null;
      const archivedMember=rawCrewId?people.get(rawCrewId):undefined;
      const confirmedArchivedId=Boolean(prior&&Number(prior.crew_id)===rawCrewId&&archivedMember&&compatible(kind,archivedMember.category));
      const binding=JSON.stringify([kind,rawCrewId,automaticCrewId!==null||confirmedArchivedId?null:name]);
      const matched=Boolean(prior&&prior.source_binding===binding);
      const priorMember=matched?people.get(Number(prior!.crew_id)):undefined;
      const crewId=automaticCrewId??(matched&&priorMember&&compatible(kind,priorMember.category)?priorMember.crewId:null);
      const sourceVersion=hash([row.id,row.ledger_uid,row.work_date,row.client_name,row.production_options_json,row.photographer_name,row.model_name,optionId]);
      const assignment:CrewLedgerAssignment={key,orderId:Number(row.id),orderUid:String(row.ledger_uid),orderCode:orderCode(Number(row.id)),workDate:String(row.work_date),clientName:String(row.client_name),resourceName:name,category:kind,crewId,feeCents:matched&&crewId===Number(prior!.crew_id)&&prior!.fee_cents!==null?Number(prior!.fee_cents):null,description:matched?String(prior!.description):`${name} · ${String(row.client_name)}`,version:Number(prior?.version||0),sourceVersion,sourceActive:true};
      sources.set(key,{assignment,row,optionId,binding,automaticCrewId});
    }
  }
  const assignments=[...sources.values()].map(source=>source.assignment);
  const inactive=new Map<string,CrewLedgerAssignment>();
  for(const item of history.results){const snapshot=inactiveAssignment(JSON.parse(String(item.snapshot_json)) as Row,true);inactive.set(snapshot.key,snapshot);}
  for(const [key,row] of stored){
    const source=sources.get(key);
    if(!source){const snapshot=inactiveAssignment(row);inactive.set(snapshot.key,snapshot);}
    else if(source.binding!==row.source_binding||source.assignment.crewId!==Number(row.crew_id)){
      // Display the displaced agreement immediately, without writing during a read.
      // Saving its replacement archives the same version under the same display key.
      const snapshot=inactiveAssignment(row,true);inactive.set(snapshot.key,snapshot);
    }
  }
  assignments.push(...inactive.values());
  return {people:[...people.values()].sort((a,b)=>a.name.localeCompare(b.name)),sources,assignments,stored,movements:movements.results};
}
function period(query:Query){const start=`${query.year}-${String(query.month||1).padStart(2,'0')}-01`;const end=query.month?new Date(Date.UTC(query.year,query.month,0)).toISOString().slice(0,10):`${query.year}-12-31`;return{start,end};}
function entrySort(a:CrewLedgerEntry,b:CrewLedgerEntry){return a.date.localeCompare(b.date)||Number(b.isOpening)-Number(a.isOpening)||a.key.localeCompare(b.key,undefined,{numeric:true});}
export async function getCrewLedgerState(query:Query):Promise<CrewLedgerState> {
  await ensureCrewLedger();const data=await readData();const {start,end}=period(query);const entries:CrewLedgerEntry[]=[];
  for(const assignment of data.assignments)if(assignment.sourceActive&&assignment.crewId!==null&&assignment.feeCents!==null){entries.push({key:`work_order:${assignment.key}`,id:null,crewId:assignment.crewId,date:assignment.workDate,category:'Work order fee',description:assignment.description,reference:assignment.orderCode,paymentMethod:'',debitCents:0,creditCents:assignment.feeCents,balanceCents:0,isOpening:false,source:'work_order',editable:false,version:assignment.version,kind:'charge',side:'credit',amountCents:assignment.feeCents,assignmentKey:assignment.key,orderId:assignment.orderId,orderCode:assignment.orderCode,sourceActive:true});}
  for(const row of data.movements){const source=row.assignment_key?data.sources.get(String(row.assignment_key)):undefined;const sourceActive=!row.assignment_key||Boolean(source&&source.binding===row.source_binding&&source.assignment.crewId===Number(row.crew_id));const amount=Number(row.amount_cents),side=row.side as 'debit'|'credit';entries.push({key:`manual:${row.id}`,id:Number(row.id),crewId:Number(row.crew_id),date:String(row.date),category:String(row.category),description:String(row.description),reference:String(row.reference),paymentMethod:String(row.payment_method),debitCents:side==='debit'?amount:0,creditCents:side==='credit'?amount:0,balanceCents:0,isOpening:row.kind==='opening',source:'manual',editable:true,version:Number(row.version),kind:row.kind as CrewLedgerEntry['kind'],side,amountCents:amount,assignmentKey:row.assignment_key?String(row.assignment_key):null,orderId:sourceActive&&source?source.assignment.orderId:null,orderCode:String(row.order_code),sourceActive});}
  entries.sort(entrySort);
  const accounts:CrewLedgerAccount[]=data.people.map(person=>{
    const own=entries.filter(entry=>entry.crewId===person.crewId&&entry.date<=end);const prior=own.filter(entry=>entry.date<start).reduce((sum,row)=>sum+row.debitCents-row.creditCents,0);const current=own.filter(entry=>entry.date>=start);const openingCents=prior+current.filter(row=>row.isOpening).reduce((sum,row)=>sum+row.debitCents-row.creditCents,0);const debitCents=current.filter(row=>!row.isOpening).reduce((sum,row)=>sum+row.debitCents,0);const creditCents=current.filter(row=>!row.isOpening).reduce((sum,row)=>sum+row.creditCents,0);let balance=prior;for(const row of current){balance+=row.debitCents-row.creditCents;row.balanceCents=balance;}
    const assignments=data.assignments.filter(row=>row.sourceActive&&row.crewId===person.crewId&&row.workDate>=start&&row.workDate<=end);
    return{...person,openingCents,debitCents,creditCents,balanceCents:openingCents+debitCents-creditCents,workOrderCount:new Set(assignments.map(row=>row.orderUid)).size,unpricedCount:assignments.filter(row=>row.feeCents===null).length};
  });
  if(query.crewId!==null&&!data.people.some(person=>person.crewId===query.crewId))throw new CrewLedgerError('Talent account not found.',404);
  return{...query,accounts,people:data.people,selected:accounts.find(row=>row.crewId===query.crewId)||null,entries:entries.filter(row=>row.date>=start&&row.date<=end&&(query.crewId===null||row.crewId===query.crewId)),assignments:data.assignments.filter(row=>row.workDate>=start&&row.workDate<=end&&(query.crewId===null||row.crewId===query.crewId)).sort((a,b)=>b.workDate.localeCompare(a.workDate)||b.orderId-a.orderId||Number(b.sourceActive)-Number(a.sourceActive)||a.key.localeCompare(b.key)),canManage:true};
}
function personSnapshot(person:CrewLedgerPerson){return database.prepare(`INSERT INTO crew_ledger_people(crew_id,name,category,model_group) VALUES(?,?,?,?) ON CONFLICT(crew_id) DO UPDATE SET name=excluded.name,category=excluded.category,model_group=excluded.model_group,updated_at=CURRENT_TIMESTAMP`).bind(person.crewId,person.name,person.category,person.modelGroup);}
function guard(condition:string,args:unknown[]=[],skip?:{requestId:string;token:string}){return database.prepare(`INSERT INTO crew_ledger_guard(value) SELECT CASE WHEN ${skip?'NOT EXISTS(SELECT 1 FROM crew_ledger_requests WHERE request_id=? AND token=?) OR ':''}(${condition}) THEN 1 ELSE 0 END`).bind(...(skip?[skip.requestId,skip.token]:[]),...args);}
function sourceGuard(source:Source,skip?:{requestId:string;token:string}){const row=source.row;return guard('EXISTS(SELECT 1 FROM production_work_orders WHERE id=? AND ledger_uid=? AND work_date=? AND client_name=? AND production_options_json=? AND photographer_name=? AND model_name=?)',[row.id,row.ledger_uid,row.work_date,row.client_name,row.production_options_json,row.photographer_name,row.model_name],skip);}
function clearGuard(){return database.prepare('DELETE FROM crew_ledger_guard');}
async function write(statements:DatabaseStatement[]){try{await database.batch(statements);}catch(error){if(/crew_ledger_changed|UNIQUE constraint failed: crew_ledger/i.test(String(error)))throw new CrewLedgerError('This account or work order changed. Refresh and try again.',409);throw error;}}

export async function mutateCrewLedger(action:Action,actor:Actor) {
  await ensureCrewLedger();
  if(action.action==='deleteMovement'){
    const existing=await database.prepare('SELECT * FROM crew_ledger_movements WHERE id=?').bind(action.id).first();if(!existing)throw new CrewLedgerError('Movement not found.',404);
    await write([guard('EXISTS(SELECT 1 FROM crew_ledger_movements WHERE id=? AND version=?)',[action.id,action.expectedVersion]),clearGuard(),await archiveStatement('crew_ledger_movements','id=?',[action.id],actor),database.prepare('DELETE FROM crew_ledger_movements WHERE id=? AND version=?').bind(action.id,action.expectedVersion)]);return;
  }
  const data=await readData();const person=data.people.find(row=>row.crewId===action.crewId);if(!person)throw new CrewLedgerError('Select a person from Talent & Crew.',404);
  if(action.action==='saveAssignment'){
    const source=data.sources.get(action.key);if(!source)throw new CrewLedgerError('This work-order resource is no longer available.',409);
    const previous=data.stored.get(action.key);
    if(source.assignment.version!==action.expectedVersion||source.assignment.sourceVersion!==action.expectedSourceVersion)throw new CrewLedgerError('This work order changed. Refresh before saving its agreed fee.',409);
    if(!compatible(source.assignment.category,person.category))throw new CrewLedgerError('Select a matching talent or camera crew category.');
    if(source.automaticCrewId!==null&&source.automaticCrewId!==person.crewId)throw new CrewLedgerError('Change the assigned person in the work order first.',409);
    const row=source.assignment;
    const statements=[sourceGuard(source),guard(previous?'EXISTS(SELECT 1 FROM crew_ledger_assignments WHERE key=? AND version=?)':'NOT EXISTS(SELECT 1 FROM crew_ledger_assignments WHERE key=?)',previous?[action.key,action.expectedVersion]:[action.key]),clearGuard(),personSnapshot(person)];
    if(previous&&(previous.source_binding!==source.binding||Number(previous.crew_id)!==person.crewId))statements.push(database.prepare('INSERT OR IGNORE INTO crew_ledger_assignment_history(assignment_key,version,snapshot_json,archived_by) VALUES(?,?,?,?)').bind(action.key,Number(previous.version),JSON.stringify(previous),actor.userId));
    statements.push(database.prepare(`INSERT INTO crew_ledger_assignments(key,order_uid,option_id,order_id,work_date,client_name,resource_name,category,source_binding,crew_id,fee_cents,description,source_version,created_by,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET order_id=excluded.order_id,work_date=excluded.work_date,client_name=excluded.client_name,resource_name=excluded.resource_name,category=excluded.category,source_binding=excluded.source_binding,crew_id=excluded.crew_id,fee_cents=excluded.fee_cents,description=excluded.description,source_version=excluded.source_version,version=crew_ledger_assignments.version+1,updated_by=excluded.updated_by,updated_at=CURRENT_TIMESTAMP`).bind(row.key,row.orderUid,source.optionId,row.orderId,row.workDate,row.clientName,row.resourceName,row.category,source.binding,person.crewId,action.feeCents,action.description||`${person.name} · ${row.clientName}`,row.sourceVersion,actor.userId,actor.userId));
    await write(statements);return;
  }
  const fingerprint=hash(action),receipt=await database.prepare('SELECT fingerprint FROM crew_ledger_requests WHERE request_id=?').bind(action.requestId).first();
  if(receipt){if(receipt.fingerprint!==fingerprint)throw new CrewLedgerError('This save request was already used for different details.',409);return;}
  const previous=action.id?data.movements.find(row=>Number(row.id)===action.id):undefined;
  if(action.id&&!previous)throw new CrewLedgerError('Movement not found.',404);
  if(previous&&(Number(previous.crew_id)!==person.crewId||action.expectedVersion!==Number(previous.version)))throw new CrewLedgerError('This movement changed. Refresh before editing.',409);
  const source=action.assignmentKey?data.sources.get(action.assignmentKey):undefined;
  const retainsInactiveLink=Boolean(previous&&action.assignmentKey===previous.assignment_key&&action.crewId===Number(previous.crew_id));
  if(action.assignmentKey&&(!source||source.assignment.crewId!==person.crewId)&&!retainsInactiveLink)throw new CrewLedgerError('Select a work-order assignment belonging to this person.',409);
  const validSource=source&&source.assignment.crewId===person.crewId?source:undefined;
  const link={uid:validSource?.assignment.orderUid||String(previous?.order_uid||''),id:validSource?.assignment.orderId??previous?.order_id??null,code:validSource?.assignment.orderCode||String(previous?.order_code||''),binding:validSource?.binding||String(previous?.source_binding||'')};
  if(!action.assignmentKey){link.uid='';link.id=null;link.code='';link.binding='';}
  const token=crypto.randomUUID(),skip={requestId:action.requestId,token};
  const statements:DatabaseStatement[]=[database.prepare('INSERT OR IGNORE INTO crew_ledger_requests(request_id,fingerprint,token) VALUES(?,?,?)').bind(action.requestId,fingerprint,token),guard('EXISTS(SELECT 1 FROM crew_ledger_requests WHERE request_id=? AND fingerprint=?)',[action.requestId,fingerprint])];
  if(previous)statements.push(guard('EXISTS(SELECT 1 FROM crew_ledger_movements WHERE id=? AND crew_id=? AND version=?)',[action.id,person.crewId,action.expectedVersion],skip));
  if(validSource){
    statements.push(sourceGuard(validSource,skip));
    const linkedAgreement=data.stored.get(validSource.assignment.key);
    // A manual-name match can change independently of the work order itself.
    // Check its version as well before allocating a payment to that person.
    if(linkedAgreement)statements.push(guard('EXISTS(SELECT 1 FROM crew_ledger_assignments WHERE key=? AND crew_id=? AND source_binding=? AND version=?)',[validSource.assignment.key,linkedAgreement.crew_id,linkedAgreement.source_binding,linkedAgreement.version],skip));
    else statements.push(guard('NOT EXISTS(SELECT 1 FROM crew_ledger_assignments WHERE key=?)',[validSource.assignment.key],skip));
  }
  statements.push(clearGuard(),personSnapshot(person));
  const values=[action.date,action.kind,action.side,action.amountCents,action.description,action.category,action.paymentMethod,action.reference,action.assignmentKey,link.uid,link.id,link.code,link.binding,actor.userId];
  if(previous)statements.push(database.prepare(`UPDATE crew_ledger_movements SET date=?,kind=?,side=?,amount_cents=?,description=?,category=?,payment_method=?,reference=?,assignment_key=?,order_uid=?,order_id=?,order_code=?,source_binding=?,updated_by=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND EXISTS(SELECT 1 FROM crew_ledger_requests WHERE request_id=? AND token=?)`).bind(...values,action.id,action.requestId,token));
  else statements.push(database.prepare(`INSERT INTO crew_ledger_movements(date,kind,side,amount_cents,description,category,payment_method,reference,assignment_key,order_uid,order_id,order_code,source_binding,updated_by,request_id,crew_id,created_by) SELECT ${Array(17).fill('?').join(',')} WHERE EXISTS(SELECT 1 FROM crew_ledger_requests WHERE request_id=? AND token=?)`).bind(...values,action.requestId,person.crewId,actor.userId,action.requestId,token));
  statements.push(database.prepare('UPDATE crew_ledger_requests SET movement_id=COALESCE(?,(SELECT id FROM crew_ledger_movements WHERE request_id=?)) WHERE request_id=? AND token=?').bind(previous?Number(previous.id):null,action.requestId,action.requestId,token));
  await write(statements);
}

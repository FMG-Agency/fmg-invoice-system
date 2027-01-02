import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir,readFile,readdir} from 'node:fs/promises';

let fixtureNumber=0;const closers=[];
const blobStub=`
export async function put(key,bytes,options){
 const f=globalThis.directoryBlobFixture;
 if(options.access!=='private')throw new Error('Contracts must use private Blob storage');
 f.files.set(key,{bytes:Buffer.from(bytes),type:options.contentType});f.puts.push(key);
 if(f.afterPut)await f.afterPut(key);
 return {url:'https://fixture.invalid/'+key};
}
export async function get(key,options){
 if(options.access!=='private')throw new Error('Contracts must be read privately');
 const f=globalThis.directoryBlobFixture;f.gets.push(key);const file=f.files.get(key);
 if(!file)return null;
 return {statusCode:200,blob:{contentType:file.type},stream:new ReadableStream({start(controller){controller.enqueue(new Uint8Array(file.bytes));controller.close();}})};
}
export async function del(key){const f=globalThis.directoryBlobFixture;f.deletes.push(key);f.files.delete(key);}
`;
before(async()=>{
 process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;
 delete process.env.VAPID_PRIVATE_KEY;delete process.env.VAPID_PUBLIC_KEY;
 await mkdir('work',{recursive:true});
 await build({stdin:{contents:`
 export {POST as authenticate} from './app/api/auth/route';
 export {GET as stateGET,POST as statePOST} from './app/api/state/route';
 export {GET as contractGET} from './app/api/clients/[clientId]/contract/route';
 export {GET as ledgerGET,POST as ledgerPOST} from './app/api/client-ledger/route';
 export {GET as treasuryGET} from './app/api/treasury/route';
 export {GET as productionGET} from './app/api/production/route';
 export {GET as portalGET,POST as portalPOST} from './app/api/client-portal/route';
 export {ensureClientEngagementDatabase} from './app/lib/client-engagement-store';
 export {clientTrialDates,retainerFeeForMonth} from './app/lib/client-engagement';
 export {database,closeDirectoryFixture} from './app/lib/database';`,resolveDir:process.cwd()},outfile:'work/client-directory-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'isolated-directory-services',setup(b){
   b.onResolve({filter:/^@vercel\/blob$/},()=>({path:'blob',namespace:'directory-fixture'}));
   b.onLoad({filter:/.*/,namespace:'directory-fixture'},()=>({contents:blobStub}));
   b.onLoad({filter:/[\\/]app[\\/]lib[\\/]database\.ts$/},async({path})=>({contents:(await readFile(path,'utf8'))+'\nexport function closeDirectoryFixture(){client?.close();client=null;}\n',loader:'ts'}));
 }}]});
});
after(()=>{for(const close of closers)close();});
async function appFixture(){const app=await import(`../work/client-directory-test.mjs?fixture=${++fixtureNumber}`);closers.push(app.closeDirectoryFixture);return app;}
const req=(url,cookie='',body)=>new Request('https://fixture.test'+url,{method:body===undefined?'GET':'POST',headers:{cookie,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
const pdfBytes=Buffer.from('%PDF-1.7\nIsolated contract fixture\n%%EOF');
const pdf={name:'عقد العميل.pdf',type:'application/pdf',data:pdfBytes.toString('base64')};

test('legacy client classification respects effective finance fees and does not enroll trials or alter legacy data',async()=>{
 const app=await appFixture(),db=app.database;
 await db.prepare(`CREATE TABLE clients(id INTEGER PRIMARY KEY,name TEXT,owner_name TEXT,phone TEXT,monthly_fee REAL,start_date TEXT,payment_schedule TEXT)`).run();
 await db.prepare('CREATE TABLE client_ledger_profiles(client_id INTEGER PRIMARY KEY,monthly_fee_cents INTEGER)').run();
 await db.prepare("INSERT INTO clients VALUES(1,'Old retainer','Owner A','01001',0,'2020-01-15','25th of every month'),(2,'Old project','Owner B','01002',0,'',''),(3,'Finance zero','Owner C','01003',999,'2025-05-05','5')").run();
 await db.prepare('INSERT INTO client_ledger_profiles VALUES(1,1234500),(3,0)').run();
 const sourceSql='SELECT id,name,owner_name,phone,monthly_fee,start_date,payment_schedule FROM clients ORDER BY id';
 const original=(await db.prepare(sourceSql).all()).results;
 await Promise.all([app.ensureClientEngagementDatabase(),app.ensureClientEngagementDatabase()]);
 assert.deepEqual((await db.prepare(sourceSql).all()).results,original);
 assert.deepEqual((await db.prepare('SELECT id,client_type,trial_enabled,trial_revision,post_trial_monthly_fee FROM clients ORDER BY id').all()).results,[
  {id:1,client_type:'retainer',trial_enabled:0,trial_revision:0,post_trial_monthly_fee:null},
  {id:2,client_type:'project',trial_enabled:0,trial_revision:0,post_trial_monthly_fee:null},
  {id:3,client_type:'project',trial_enabled:0,trial_revision:0,post_trial_monthly_fee:null},
 ]);
 assert.deepEqual(app.clientTrialDates('2027-01-15'),{trialEndDate:'2027-04-15',feeEffectiveDate:'2027-05-01'});
 assert.deepEqual(app.clientTrialDates('2027-01-31'),{trialEndDate:'2027-04-30',feeEffectiveDate:'2027-05-01'});
 assert.deepEqual(app.clientTrialDates('2027-11-30'),{trialEndDate:'2028-02-29',feeEffectiveDate:'2028-03-01'});
 assert.equal(app.clientTrialDates('2027-02-30'),null);
});

test('client directory saves typed profiles, private contracts and synchronized billing through real authenticated APIs',async t=>{
 const app=await appFixture(),db=app.database;
 const blob={files:new Map(),puts:[],gets:[],deletes:[],afterPut:null};globalThis.directoryBlobFixture=blob;
 for(const file of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort())for(const sql of (await readFile('drizzle/'+file,'utf8')).split('--> statement-breakpoint').filter(s=>s.trim()))await db.prepare(sql).run();
 const password='DirectoryFixtureOnly123';
 const setup=await app.authenticate(req('/api/auth','',{action:'setup',username:'directory-admin',password}));assert.equal(setup.status,201);const admin=setup.headers.get('set-cookie').split(';')[0];
 const initial=await app.stateGET(req('/api/state',admin));assert.equal(initial.status,200,await initial.clone().text());
 const state=async(cookie=admin)=>{const response=await app.stateGET(req('/api/state',cookie));assert.equal(response.status,200,await response.clone().text());return response.json();};
 const post=async(action,cookie=admin)=>{const response=await app.statePOST(req('/api/state',cookie,action));return {status:response.status,data:await response.json()};};
 const input=client=>({...client,expectedVersion:client.directoryVersion});
 const create=async data=>{const response=await post({action:'createClient',data});assert.equal(response.status,200,JSON.stringify(response.data));return response.data.clients.find(client=>client.name===data.name);};
 const refresh=async id=>(await state()).clients.find(client=>client.id===id);
 const base={name:'Reviewed retainer',ownerName:'مالك البراند',phone:'01001234567',clientType:'retainer',lifecycleStatus:'active',startDate:'2027-01-15',paymentSchedule:'25th of every month',monthlyFee:1500.25,postTrialMonthlyFee:2100.75,trialEnabled:true,email:'owner@example.test',address:'Preserved address',notes:'ملاحظات محفوظة',activity:'Jewellery',companyName:'Saved company'};
 let retainer=await create({...base,contractUpload:pdf});
 const project=await create({name:'Project client',ownerName:'Project owner',phone:'01007654321',clientType:'project'});
 const other=await create({name:'Other client',ownerName:'Other owner',phone:'01000000000',clientType:'project'});
 const hash=await db.prepare('SELECT password_hash,password_salt,password_iterations FROM auth_users WHERE id=1').first();
 const people=[
  [2,'directory-staff','Team Member',null,['clients']],
  [3,'directory-finance','Finance',null,['finance']],
  [4,'directory-owner','Client Owner',retainer.id,['client_portal']],
  [5,'directory-client-finance','Client Finance',retainer.id,['client_portal']],
  [6,'directory-marketing','Client Marketing',retainer.id,['client_portal']],
  [7,'directory-other-owner','Client Owner',other.id,['client_portal']],
  [8,'directory-no-access','Team Member',null,['tasks']],
  [9,'directory-manager','Account Manager',null,['client_portal','production']],
 ];
 const cookies={};
 for(const [id,username,role,clientId,permissions] of people){
  await db.prepare('INSERT INTO auth_users(id,username,display_name,role_label,password_hash,password_salt,password_iterations,is_admin,active,permissions_json,client_id) VALUES(?,?,?,?,?,?,?,0,1,?,?)').bind(id,username,username,role,hash.password_hash,hash.password_salt,hash.password_iterations,JSON.stringify(permissions),clientId).run();
  const response=await app.authenticate(req('/api/auth','',{action:'login',username,password,accountType:clientId===null?'team':'client'}));assert.equal(response.status,200,await response.clone().text());cookies[username]=response.headers.get('set-cookie').split(';')[0];
 }
 const download=(id,cookie=admin)=>app.contractGET(req(`/api/clients/${id}/contract`,cookie),{params:Promise.resolve({clientId:String(id)})});
 const source=async id=>db.prepare('SELECT * FROM clients WHERE id=?').bind(id).first();

 await t.test('new clients immediately share one directory across treasury, ledger and work-order options while portal scope remains enforced',async()=>{
  const get=async(handler,url,cookie=admin)=>{const response=await handler(req(url,cookie));assert.equal(response.status,200,await response.clone().text());return response.json();};
  const treasuryBefore=await get(app.treasuryGET,'/api/treasury?month=2027-01');
  const movementsBefore=await db.prepare('SELECT (SELECT COUNT(*) FROM documents) documents,(SELECT COUNT(*) FROM client_financial_transactions) transactions,(SELECT COUNT(*) FROM treasury_entries) treasury').first();
  const added=[];
  for(const lifecycleStatus of ['active','prospect','inactive']){
   const client=await create({name:`New shared ${lifecycleStatus}`,ownerName:'Directory owner',phone:'01007770000',clientType:'project',lifecycleStatus});
   added.push(client);
   assert.equal(client.lifecycleStatus,lifecycleStatus,'An explicitly selected lifecycle status is preserved');
   assert.equal(await db.prepare('SELECT 1 FROM client_ledger_profiles WHERE client_id=?').bind(client.id).first(),null,'Creating a client does not require a duplicate financial profile');
  }
  const treasury=await get(app.treasuryGET,'/api/treasury?month=2027-01');
  const ledger=await get(app.ledgerGET,'/api/client-ledger?year=2027&currency=EGP');
  const production=await get(app.productionGET,'/api/production');
  const refreshed=await state();
  for(const client of added){
   assert.ok(!treasuryBefore.clients.some(row=>row.id===client.id));
   assert.equal(treasury.clients.find(row=>row.id===client.id)?.name,client.name);
   assert.equal(production.clients.find(row=>row.id===client.id)?.name,client.name);
   assert.equal(refreshed.clients.find(row=>row.id===client.id)?.name,client.name,'Invoice and quotation selectors use the same refreshed directory');
   const account=ledger.accounts.find(row=>row.clientId===client.id);
   assert.ok(account,'The account exists without a separate ledger profile');
   assert.equal(account.status,client.lifecycleStatus);
   assert.equal(account.balanceCents,0);
   assert.equal(account.entryCount,0);
  }
  assert.equal(treasury.closingCents,treasuryBefore.closingCents);
  assert.deepEqual(await db.prepare('SELECT (SELECT COUNT(*) FROM documents) documents,(SELECT COUNT(*) FROM client_financial_transactions) transactions,(SELECT COUNT(*) FROM treasury_entries) treasury').first(),movementsBefore,'Showing a client creates no financial movements');
  const portal=await get(app.portalGET,'/api/client-portal?year=2027');
  assert.ok(portal.clients.some(row=>row.id===added[0].id),'Active clients appear in the administrator portal list');
  assert.ok(added.slice(1).every(client=>!portal.clients.some(row=>row.id===client.id)),'Prospect and inactive clients stay outside active-only portal lists');
  const manager=cookies['directory-manager'];
  const unassigned=await get(app.portalGET,'/api/client-portal?year=2027',manager);
  assert.ok(!unassigned.clients.some(row=>row.id===added[0].id),'Creating a client does not grant an unrelated manager access');
  const assigned=await app.portalPOST(req('/api/client-portal',admin,{action:'manager',clientId:added[0].id,managerId:9,year:2027}));
  assert.equal(assigned.status,200,await assigned.clone().text());
  const scoped=await get(app.portalGET,'/api/client-portal?year=2027',manager);
  assert.deepEqual(scoped.clients.map(row=>row.id),[added[0].id],'The manager sees only their explicitly assigned active client');
  assert.equal((await app.treasuryGET(req('/api/treasury?month=2027-01',cookies['directory-owner']))).status,403,'Client portal logins cannot load internal treasury client options');
 });

 await t.test('retainer fields and the private attachment survive refresh without exposing storage keys',async()=>{
  retainer=await refresh(retainer.id);
  for(const [key,value] of Object.entries(base))assert.equal(retainer[key],value,key);
  assert.equal(retainer.contractName,pdf.name);assert.equal(retainer.contractAvailable,true);assert.equal(retainer.trialEnabled,true);
  assert.ok(retainer.trialRevision>0);assert.ok(retainer.contractUpdatedAt);
  const raw=await source(retainer.id);assert.equal(raw.monthly_fee,1500.25);assert.equal(raw.post_trial_monthly_fee,2100.75);
  assert.ok(raw.contract_key.startsWith('client-contracts/'));assert.equal(raw.contract_type,'application/pdf');
  assert.ok(!JSON.stringify(await state()).includes(raw.contract_key));assert.ok(!('contractKey' in retainer));
  assert.equal(project.monthlyFee,0);assert.equal(project.trialEnabled,false);assert.equal(project.postTrialMonthlyFee,null);
  assert.equal(project.clientType,'project');
 });

 await t.test('calendar dates, billing day, owner data, fees and attachment signatures are validated before writing',async()=>{
  const before=await source(retainer.id),puts=blob.puts.length;
  for(const change of [{startDate:'2027-02-30'},{paymentSchedule:'5 / 25'},{postTrialMonthlyFee:null},{ownerName:''},{phone:''},{monthlyFee:-1},{postTrialMonthlyFee:1.234},
   {contractUpload:{...pdf,type:'image/png'}},{contractUpload:{...pdf,data:Buffer.from('<html>not a contract</html>').toString('base64')}},{contractUpload:{...pdf,data:'not base64'}},
   {contractUpload:{...pdf,data:Buffer.alloc(3*1024*1024+1,65).toString('base64')}},{contractUpload:pdf,removeContract:true}]){
   const response=await post({action:'updateClient',id:retainer.id,data:{...input(retainer),...change}});assert.equal(response.status,400,JSON.stringify(change).slice(0,150));
  }
  assert.deepEqual(await source(retainer.id),before);assert.equal(blob.puts.length,puts);
  const incomplete={name:'Unreviewed retainer',ownerName:'Owner',phone:'0100',clientType:'retainer',monthlyFee:1000,trialEnabled:false};
  assert.equal((await post({action:'createClient',data:incomplete})).status,400,'New explicit retainers require reviewed trial terms');
  assert.equal((await post({action:'createClient',data:{...incomplete,trialEnabled:true}})).status,400,'Enabling a new trial without dates and the later fee is rejected');
  const inserted=await db.prepare("INSERT INTO clients(name,owner_name,phone,client_type,monthly_fee) VALUES('Legacy unreviewed retainer','Owner','0100','retainer',1000)").run();
  const legacy=await refresh(Number(inserted.meta.last_row_id));
  const legacySave=await post({action:'updateClient',id:legacy.id,data:{...input(legacy),notes:'Review pending'}});assert.equal(legacySave.status,200);
  const unreviewed=await refresh(legacy.id);assert.equal(unreviewed.trialEnabled,false);assert.equal(unreviewed.startDate,'','An old incomplete profile remains editable before explicit trial review');
 });

 await t.test('private contract download is limited to authorized staff and the same client Owner or Finance users',async()=>{
  for(const cookie of [admin,cookies['directory-staff'],cookies['directory-finance'],cookies['directory-owner'],cookies['directory-client-finance']]){
   const response=await download(retainer.id,cookie);assert.equal(response.status,200,await response.clone().text());
   assert.equal(response.headers.get('content-type'),'application/pdf');assert.equal(response.headers.get('cache-control'),'private, no-store');
   assert.match(response.headers.get('content-disposition'),/filename\*=UTF-8/);assert.equal(response.headers.get('x-content-type-options'),'nosniff');
   assert.deepEqual(Buffer.from(await response.arrayBuffer()),pdfBytes);
  }
  const reads=blob.gets.length;
  assert.equal((await download(retainer.id,'')).status,401);
  for(const cookie of [cookies['directory-marketing'],cookies['directory-other-owner'],cookies['directory-no-access']])assert.equal((await download(retainer.id,cookie)).status,403);
  assert.equal(blob.gets.length,reads,'Denied requests never access Blob contents');
  assert.equal((await download('not-a-client')).status,400);assert.equal((await download(project.id)).status,404);assert.equal((await download(99999)).status,404);
  for(const cookie of ['',cookies['directory-owner'],cookies['directory-marketing'],cookies['directory-no-access'],cookies['directory-finance']]){
   const response=await post({action:'updateClient',id:retainer.id,data:{...input(retainer),name:'Forbidden change'}},cookie);assert.ok([401,403].includes(response.status));
  }
 });

 await t.test('Project conversion preserves hidden legacy fields and disables the trial without discarding the contract',async()=>{
  const before=await refresh(retainer.id);
  const response=await post({action:'updateClient',id:retainer.id,data:{...input(before),clientType:'project'}},cookies['directory-staff']);assert.equal(response.status,200,JSON.stringify(response.data));
  const saved=await refresh(retainer.id);
  for(const key of ['name','ownerName','phone','email','address','notes','companyName','activity','startDate','paymentSchedule','monthlyFee','postTrialMonthlyFee','contractName'])assert.equal(saved[key],before[key],key);
  assert.equal(saved.clientType,'project');assert.equal(saved.trialEnabled,false);assert.equal(saved.contractAvailable,true);
  assert.equal((await post({action:'updateClient',id:retainer.id,data:{...input(saved),clientType:'retainer',trialEnabled:true}})).status,200);
  retainer=await refresh(retainer.id);
 });

 await t.test('directory versions reject stale or simultaneous edits and retain the winning values',async()=>{
  const before=await refresh(retainer.id);
  const concurrent=await Promise.all(['First edit','Second edit'].map(notes=>post({action:'updateClient',id:retainer.id,data:{...input(before),notes}})));
  assert.deepEqual(concurrent.map(item=>item.status).sort(),[200,409]);
  const saved=await refresh(retainer.id);assert.ok(['First edit','Second edit'].includes(saved.notes));assert.equal(saved.directoryVersion,before.directoryVersion+1);
  assert.equal(saved.trialRevision,before.trialRevision,'A notes-only change does not trigger another trial reminder');
  assert.equal((await post({action:'updateClient',id:retainer.id,data:{...input(before),notes:'Stale overwrite'}})).status,409);
  retainer=saved;
 });

 await t.test('a stale Finance form without an existing profile cannot overwrite a newer Directory save',async()=>{
  const client=await create({name:'Directory version fixture',ownerName:'Owner',phone:'0100123',clientType:'project'});
  const ledgerResponse=await app.ledgerGET(req(`/api/client-ledger?year=2027&currency=EGP&clientId=${client.id}`,admin));assert.equal(ledgerResponse.status,200,await ledgerResponse.clone().text());
  const account=(await ledgerResponse.json()).accounts.find(row=>row.clientId===client.id);
  assert.equal(account.profileVersion,0);assert.equal(account.directoryVersion,0);
  const changed=await post({action:'updateClient',id:client.id,data:{...input(client),notes:'Newer Directory details',phone:'0100999'}});assert.equal(changed.status,200);
  const current=await source(client.id);assert.equal(current.directory_version,1);
  assert.equal(await db.prepare('SELECT 1 FROM client_ledger_profiles WHERE client_id=?').bind(client.id).first(),null);
  const action={action:'saveProfile',clientId:client.id,version:account.profileVersion,expectedDirectoryVersion:account.directoryVersion,agencyKey:account.agencyKey,status:account.status,activity:account.activity,startDate:account.startDate,paymentSchedule:account.paymentSchedule,monthlyFeeCents:account.baseMonthlyFeeCents??account.monthlyFeeCents,contractStatus:account.contractStatus,relationshipStage:account.relationshipStage,notes:account.notes};
  const response=await app.ledgerPOST(req(`/api/client-ledger?year=2027&currency=EGP&clientId=${client.id}`,admin,action));assert.equal(response.status,409,await response.clone().text());
  assert.deepEqual(await source(client.id),current,'Rejected Finance writes preserve newer Directory values');
  assert.equal(await db.prepare('SELECT 1 FROM client_ledger_profiles WHERE client_id=?').bind(client.id).first(),null);
 });

 await t.test('Directory uses the effective Finance status and agency and synchronizes explicit changes to both sources',async()=>{
  for(const lifecycleStatus of ['inactive','hold']){
   const client=await create({name:`Legacy status ${lifecycleStatus}`,ownerName:'Owner',phone:'0100123',clientType:'project',agencyKey:'fmg',lifecycleStatus:'active'});
   await db.prepare("INSERT INTO client_ledger_profiles(client_id,agency_key,status) VALUES(?,'digital_empire',?)").bind(client.id,lifecycleStatus).run();
   let shown=await refresh(client.id);assert.equal(shown.lifecycleStatus,lifecycleStatus);assert.equal(shown.agencyKey,'digital_empire');
   const saved=await post({action:'updateClient',id:client.id,data:{...input(shown),notes:'Preserve effective status'}});assert.equal(saved.status,200,JSON.stringify(saved.data));
   let raw=await source(client.id),profile=await db.prepare('SELECT agency_key,status FROM client_ledger_profiles WHERE client_id=?').bind(client.id).first();
   assert.equal(raw.lifecycle_status,lifecycleStatus);assert.equal(raw.agency_key,'digital_empire');assert.deepEqual(profile,{agency_key:'digital_empire',status:lifecycleStatus});
   shown=await refresh(client.id);
   const activated=await post({action:'updateClient',id:client.id,data:{...input(shown),lifecycleStatus:'active',agencyKey:'fmg'}});assert.equal(activated.status,200,JSON.stringify(activated.data));
   raw=await source(client.id);profile=await db.prepare('SELECT agency_key,status FROM client_ledger_profiles WHERE client_id=?').bind(client.id).first();
   assert.equal(raw.lifecycle_status,'active');assert.equal(raw.agency_key,'fmg');assert.deepEqual(profile,{agency_key:'fmg',status:'active'});
  }
 });

 await t.test('replacing and removing contracts cleans old files; failed or raced saves clean new uploads and keep the original',async()=>{
  const before=await source(retainer.id);
  // A real SQLite write failure after Blob upload must remove only that newly
  // uploaded file. The temporary trigger exists solely in this in-memory DB.
  await db.prepare("CREATE TRIGGER fixture_contract_write_failure BEFORE INSERT ON clients WHEN NEW.name='Rejected contract write' BEGIN SELECT RAISE(ABORT,'UNIQUE constraint failed: fixture_contract_key'); END").run();
  try{const failed=await post({action:'createClient',data:{...base,name:'Rejected contract write',contractUpload:pdf}});assert.equal(failed.status,400);}
  finally{await db.prepare('DROP TRIGGER fixture_contract_write_failure').run();}
  assert.equal(blob.files.size,1);assert.ok(blob.files.has(before.contract_key));
  const jpeg={name:'updated.jpg',type:'image/jpeg',data:Buffer.from([255,216,255,219,1,2,3]).toString('base64')};
  let current=await refresh(retainer.id);
  assert.equal((await post({action:'updateClient',id:retainer.id,data:{...input(current),contractUpload:jpeg}})).status,200);
  let raw=await source(retainer.id);assert.notEqual(raw.contract_key,before.contract_key);assert.equal(blob.files.has(before.contract_key),false);assert.equal(blob.files.size,1);
  assert.equal((await download(retainer.id)).headers.get('content-type'),'image/jpeg');
  const original=raw.contract_key;current=await refresh(retainer.id);
  blob.afterPut=async()=>{await db.prepare('UPDATE clients SET directory_version=directory_version+1 WHERE id=?').bind(retainer.id).run();};
  try{assert.equal((await post({action:'updateClient',id:retainer.id,data:{...input(current),contractUpload:pdf}})).status,409);}finally{blob.afterPut=null;}
  assert.equal((await source(retainer.id)).contract_key,original);assert.equal(blob.files.size,1);assert.ok(blob.files.has(original));
  const maximum=Buffer.alloc(3*1024*1024,32);pdfBytes.copy(maximum);current=await refresh(retainer.id);
  assert.equal((await post({action:'updateClient',id:retainer.id,data:{...input(current),contractUpload:{...pdf,data:maximum.toString('base64')}}})).status,200,'A valid contract exactly at 3MiB is accepted');
  assert.equal(Buffer.from(await (await download(retainer.id)).arrayBuffer()).length,maximum.length);assert.equal(blob.files.size,1);
  const png={name:'signed.png',type:'image/png',data:Buffer.from([137,80,78,71,13,10,26,10,1,2,3]).toString('base64')};current=await refresh(retainer.id);
  assert.equal((await post({action:'updateClient',id:retainer.id,data:{...input(current),contractUpload:png}})).status,200);
  assert.equal((await download(retainer.id)).headers.get('content-type'),'image/png');assert.equal(blob.files.size,1);
  current=await refresh(retainer.id);assert.equal((await post({action:'updateClient',id:retainer.id,data:{...input(current),removeContract:true}})).status,200);
  raw=await source(retainer.id);assert.equal(raw.contract_key,'');assert.equal(raw.contract_name,'');assert.equal(raw.contract_type,'');assert.equal(blob.files.size,0);
  assert.equal((await refresh(retainer.id)).contractAvailable,false);assert.equal((await download(retainer.id)).status,404);
  retainer=await refresh(retainer.id);
 });

 await t.test('directory and Finance profile edits synchronize base billing terms and revisions without creating financial movements',async()=>{
  await db.prepare("INSERT INTO client_ledger_profiles(client_id,agency_key,status,activity,start_date,payment_schedule,monthly_fee_cents) VALUES(?,'fmg','active','Existing activity',?,?,?)").bind(retainer.id,retainer.startDate,retainer.paymentSchedule,Math.round(retainer.monthlyFee*100)).run();
  let saved=await post({action:'updateClient',id:retainer.id,data:{...input(retainer),monthlyFee:1750,startDate:'2027-02-10',paymentSchedule:'5th of every month'}});assert.equal(saved.status,200,JSON.stringify(saved.data));
  let profile=await db.prepare('SELECT * FROM client_ledger_profiles WHERE client_id=?').bind(retainer.id).first();assert.equal(profile.monthly_fee_cents,175000);assert.equal(profile.start_date,'2027-02-10');assert.equal(profile.payment_schedule,'5th of every month');assert.equal(profile.activity,'Existing activity');
  const current=await refresh(retainer.id),rawBefore=await source(retainer.id);
  const ledgerResponse=await app.ledgerGET(req(`/api/client-ledger?year=2027&currency=EGP&clientId=${retainer.id}`,admin));assert.equal(ledgerResponse.status,200,await ledgerResponse.clone().text());const account=(await ledgerResponse.json()).accounts.find(row=>row.clientId===retainer.id);
  const action={action:'saveProfile',clientId:retainer.id,version:account.profileVersion,expectedDirectoryVersion:account.directoryVersion,agencyKey:account.agencyKey,status:account.status,activity:account.activity,startDate:'2027-02-12',paymentSchedule:'10th of every month',monthlyFeeCents:180000,contractStatus:account.contractStatus,relationshipStage:account.relationshipStage,notes:account.notes};
  const response=await app.ledgerPOST(req(`/api/client-ledger?year=2027&currency=EGP&clientId=${retainer.id}`,admin,action));assert.equal(response.status,200,await response.clone().text());
  const refreshed=await refresh(retainer.id),raw=await source(retainer.id);assert.equal(refreshed.monthlyFee,1800);assert.equal(refreshed.startDate,'2027-02-12');assert.equal(refreshed.paymentSchedule,'10th of every month');assert.equal(refreshed.postTrialMonthlyFee,base.postTrialMonthlyFee);
  assert.equal(raw.directory_version,rawBefore.directory_version+1);assert.equal(raw.trial_revision,rawBefore.trial_revision+1);
  assert.equal((await post({action:'updateClient',id:retainer.id,data:input(current)})).status,409,'Finance changes invalidate stale directory forms');
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM documents').first()).n,0);assert.equal((await db.prepare('SELECT COUNT(*) n FROM client_financial_transactions').first()).n,0);
 });
});

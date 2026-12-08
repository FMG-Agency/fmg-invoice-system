import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir,writeFile} from 'node:fs/promises';
import ExcelJS from 'exceljs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

test('Attendance boundaries and manual batches use isolated payroll data',async t=>{
  process.env.TURSO_DATABASE_URL='file::memory:';delete process.env.TURSO_AUTH_TOKEN;
  globalThis.hrSession={userId:1,permissions:['attendance'],isAdmin:true,displayName:'Test admin',username:'admin'};
  await mkdir(new URL('../work/',import.meta.url),{recursive:true});
  const bundle=new URL('../work/hr-manual-test.mjs',import.meta.url);
  await build({stdin:{contents:"export * from './app/lib/hr'; export * from './app/lib/hr-export'; export * from './app/lib/manual-attendance'; export {database} from './app/lib/database'; export {parseWorksheet} from './app/lib/attendance-import'; export {POST as IMPORT} from './app/api/hr/import/route'; export {POST,GET,PATCH,DELETE} from './app/api/hr/manual-requests/route'; export {POST as HRPOST} from './app/api/hr/route'; export {restoreTrash} from './app/lib/trash';",resolveDir:process.cwd()},outfile:fileURLToPath(bundle),bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'auth',setup(b){b.onResolve({filter:/auth-server$/},()=>({path:'auth',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:"export async function getSession(){return globalThis.hrSession} export async function requireAnyPermission(request,permissions){return requirePermission(request,permissions.includes('attendance')?'attendance':permissions[0]);} export async function requirePermission(request,permission){return !globalThis.hrSession ? Response.json({error:'Login'}, {status:401}): !globalThis.hrSession.permissions.includes(permission) ? Response.json({error:'Denied'},{status:403}):null}"}));}}]});
  const app=await import(bundle.href),db=app.database;
  await db.prepare('CREATE TABLE auth_users(id INTEGER PRIMARY KEY)').run();await db.prepare('INSERT INTO auth_users VALUES(1)').run();
  await app.ensureHrDatabase();
  await db.prepare("INSERT INTO employees(id,name,base_salary) VALUES(1,'Fixture employee',14400)").run();
  const state=await app.getHrState('2026-10'),policy=state.policy,employee=state.employees[0];
  const source={id:1,employeeId:1,employeeName:'Fixture',biometricCode:'',importId:null,workDate:'2026-10-01',firstIn:'11:30',lastOut:'23:00',punches:[],status:'present',lateExcused:false,earlyLeaveExcused:false,leavePaid:true,overtimeApproved:false,earlyOvertimeApproved:false,missionOvertimeMinutes:0,notes:'',createdAt:'',updatedAt:''};
  const entry=(patch={})=>app.manualRequestSchema.parse({type:'mission',dateFrom:'2026-10-01',dateTo:'2026-10-01',startTime:'11:00',endTime:'19:00',details:'Approved fixture assignment',...patch});
  const math=(r,requests)=>app.manualAttendance(r,requests,employee,policy,app.attendanceMath);
  await t.test('Calendar breakdown counts real month lengths, paid leave subsets and Fridays without inferred absences',async()=>{
    for(const [month,n] of [['2026-04',30],['2026-10',31],['2026-02',28],['2024-02',29]]) assert.equal(app.monthDayBreakdown(month,[]).days,n);
    const records=[['01','present'],['02','absent'],['03','present'],['04','normal_leave'],['05','sick_leave'],['06','assignment'],['07','incomplete'],['10','absent'],['17','vacation']].map(([day,status])=>({...source,workDate:'2026-04-'+day,status,firstIn:status==='present'?'11:00':'',lastOut:status==='present'?'19:00':'',leavePaid:day!=='05'}));
    const d=app.monthDayBreakdown('2026-04',records);
    assert.deepEqual(d,{days:30,present:3,absent:1,leave:3,paidLeave:2,unpaidLeave:1,fridays:4,fridayRest:2,fridayWorked:1,incomplete:1,unrecorded:20});
    assert.equal(d.present+d.absent+d.leave+d.fridayRest+d.incomplete+d.unrecorded,d.days);
    assert.equal(app.monthDayBreakdown('2026-04',records,'2026-05-01').unrecorded,30);
    assert.equal(app.monthDayBreakdown('2026-04',[...records,records[0]]).present,3);
    const book=new ExcelJS.Workbook();await book.xlsx.load(await app.employeePayrollWorkbookBuffer(state,1));
    const sheet=book.worksheets[0];assert.equal(sheet.getCell('P10').value,31);assert.equal(sheet.getCell('P16').value,5);assert.equal(sheet.getCell('P12').value,0);assert.equal(sheet.getCell('P25').result,31);assert.equal(sheet.getCell('P25').formula,'SUM(P11:P13,P17,P19:P20)');
  });
  await t.test('11:30 inclusive, 11:31 excluded, automatic overtime capped at 22:00 on every date',()=>{
    for(const workDate of ['2026-10-01','2026-10-17']){
      assert.equal(app.attendanceMath({...source,workDate},employee,policy).normalOvertimeMinutes,165);
      assert.equal(app.attendanceMath({...source,workDate,firstIn:'11:31'},employee,policy).normalOvertimeMinutes,0);
    }
    assert.equal(app.attendanceMath({...source,lastOut:'22:01'},employee,policy).overtimePay,330);
    assert.equal(app.attendanceMath({...source,lastOut:'22:00'},employee,policy).overtimePay,330);
    assert.equal(app.attendanceMath({...source,lastOut:'19:15'},employee,policy).overtimePay,0);
  });
  await t.test('Extra and early intervals are paid once at their respective rates',()=>{
    const extra=entry({type:'overtime',startTime:'22:00',endTime:'23:00'});
    assert.equal(math(source,[extra,extra]).overtimePay,450);
    assert.equal(math({...source,firstIn:'11:31'},[extra]).overtimePay,0,'Admin approval cannot override late-arrival cutoff');
    assert.equal(math({...source,firstIn:'12:00',lateExcused:true},[extra]).overtimePay,0,'Late permission does not grant overtime eligibility');
    assert.equal(math({...source,firstIn:''},[extra]).overtimePay,0,'Missing attendance cannot grant overtime');
    const stricter={...policy,overtimeArrivalCutoff:'11:00'};
    assert.equal(app.manualAttendance({...source,firstIn:'11:01'},[extra],employee,stricter,app.attendanceMath).overtimePay,0,'Configured policy wins over approval');
    const early=entry({type:'early_arrival',startTime:'09:00',endTime:'11:00'});
    assert.equal(math({...source,firstIn:'09:00',lastOut:'19:00'},[early]).overtimePay,300);
    assert.equal(math({...source,firstIn:'09:00',lastOut:'19:00'},[]).overtimePay,0);
    assert.equal(app.manualRequestSchema.safeParse({...extra,startTime:'21:00'}).success,false);
    assert.equal(app.manualRequestSchema.safeParse({...early,dateFrom:'2026-02-30'}).success,false);
  });
  await t.test('Missions count as present without duplicating salary; Friday and holiday time doubles',()=>{
    const blank={...source,firstIn:'',lastOut:'',status:'absent'};
    const normal=math(blank,[entry()]);assert.equal(normal.status,'present');assert.equal(normal.overtimePay,0);assert.equal(normal.lateDeduction,0);assert.equal(normal.earlyLeaveDeduction,0);
    assert.equal(math({...blank,workDate:'2026-10-02'},[entry()]).fridayPay,960);
    assert.equal(math(blank,[entry({dayType:'holiday'})]).fridayPay,960);
    assert.equal(math(blank,[entry({startTime:'19:00',endTime:'21:00'})]).overtimePay,120);
  });
  await t.test('Paid weekend uses actual hours, doubles Mission Time, and never duplicates Friday or overlapping OT',()=>{
    const blank={...source,firstIn:'',lastOut:'',status:'absent'};
    for(const [endTime,minutes] of [['15:00',240],['19:00',480],['21:00',600]]){
      const r=math({...blank,workDate:'2026-10-02'},[entry({type:'paid_weekend',endTime})]);
      assert.equal(r.paidWeekendMinutes,minutes);assert.equal(r.overtimeMinutes,minutes);assert.equal(r.totalMissionMinutes,minutes*2);assert.equal(r.overtimePay,minutes*2);assert.equal(r.fridayPay,0);
    }
    const r=math({...source,workDate:'2026-10-02',firstIn:'11:00',lastOut:'23:00'},[entry({type:'paid_weekend',endTime:'23:00'}),entry({type:'overtime',startTime:'22:00',endTime:'23:00'})]);
    assert.equal(r.overtimeMinutes,720);assert.equal(r.overtimePay,1440);assert.equal(r.fridayPay,0);
    assert.equal(app.manualRequestSchema.safeParse({...entry({type:'paid_weekend'}),endTime:'10:00'}).success,false);
  });
  await t.test('Paid/unpaid absences and early departure permissions affect deductions',()=>{
    assert.equal(math(source,[entry({type:'leave',leavePaid:true})]).leaveDeduction,0);
    assert.equal(math(source,[entry({type:'leave',leavePaid:false,reason:'sick'})]).leaveDeduction,480);
    assert.equal(math({...source,lastOut:'17:00'},[entry({type:'early_leave',startTime:'17:00'})]).earlyLeaveDeduction,0);
  });
  const post=body=>app.POST(new Request('http://fixture/api/hr/manual-requests',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));
  await t.test('Authorization, atomic add, replay, conflict checks and biometric reimport',async()=>{
    const admin=globalThis.hrSession;globalThis.hrSession=null;
    assert.equal((await post({})).status,401);globalThis.hrSession={...admin,permissions:[]};assert.equal((await post({})).status,403);globalThis.hrSession=admin;
    const body={batchId:crypto.randomUUID(),employeeId:1,requests:[entry(),entry({type:'leave',dateFrom:'2026-10-04',dateTo:'2026-10-05',leavePaid:false})]};
    assert.equal((await post(body)).status,200);assert.equal((await post(body)).status,200);
    assert.equal((await db.prepare('SELECT count(*) AS n FROM employee_requests').first()).n,2);
    assert.equal((await post({...body,batchId:crypto.randomUUID()})).status,409);
    const before=await app.getHrState('2026-10');assert.equal(before.attendance.find(r=>r.workDate==='2026-10-01').status,'present');assert.equal(before.payroll[0].leaveDeduction,960);
    await db.prepare("UPDATE attendance_records SET first_in='',last_out='',status='absent'").run();
    const after=await app.getHrState('2026-10');assert.equal(after.attendance.find(r=>r.workDate==='2026-10-01').status,'present');assert.equal(after.payroll[0].leaveDeduction,960);
    const invalid={batchId:crypto.randomUUID(),employeeId:1,requests:[entry({dateFrom:'2026-10-06',dateTo:'2026-10-06'}),{...entry(),dateFrom:'2026-02-30'}]};
    assert.equal((await post(invalid)).status,400);assert.equal((await db.prepare('SELECT count(*) AS n FROM employee_requests').first()).n,2);
    globalThis.hrSession={...admin,userId:999};
    const rollback={batchId:crypto.randomUUID(),employeeId:1,requests:[entry({dateFrom:'2026-10-06',dateTo:'2026-10-06'})]};
    assert.equal((await post(rollback)).status,500);assert.equal(await db.prepare('SELECT id FROM hr_manual_batches WHERE id=?').bind(rollback.batchId).first(),null);globalThis.hrSession=admin;
  });
  await t.test('Paid weekend persists, exports separately, and can be edited and deleted',async()=>{
    const r=entry({type:'paid_weekend',dateFrom:'2026-10-09',dateTo:'2026-10-09'});
    assert.equal((await post({batchId:crypto.randomUUID(),employeeId:1,requests:[r]})).status,200);
    let state=await app.getHrState('2026-10');assert.equal(state.payroll[0].paidWeekendMinutes,480);
    const book=new ExcelJS.Workbook();await book.xlsx.load(await app.employeePayrollWorkbookBuffer(state,1));
    await writeFile(new URL('../work/weekend-report-fixture.xlsx',import.meta.url),await app.employeePayrollWorkbookBuffer(state,1));
    const summaryBook=await app.buildPayrollWorkbook(state);assert.equal(summaryBook.worksheets[0].getCell('AC9').result,480);
    const sheet=book.worksheets[0];assert.equal(sheet.getCell('E25').result,480);assert.equal(sheet.getCell('E26').result,960);assert.match(sheet.pageSetup.printArea,/Q/);
    let checked=false;sheet.eachRow(row=>{if(row.getCell(1).value instanceof Date && row.getCell(1).value.toISOString().startsWith('2026-10-09') && !row.getCell(2).formula){assert.equal(row.getCell(16).value,480);assert.equal(row.getCell(17).result,960);assert.match(row.getCell(14).formula,/P/);checked=true;}});assert.ok(checked);
    let saved=(await (await app.GET(new Request('http://fixture/api/hr/manual-requests?employeeId=1'))).json()).entries.find(e=>e.data.type==='paid_weekend');
    const req=(method,body)=>new Request('http://fixture/api/hr/manual-requests',{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await app.PATCH(req('PATCH',{...saved,data:{...saved.data,endTime:'15:00'}}))).status,200);
    assert.equal((await app.getHrState('2026-10')).payroll[0].paidWeekendMinutes,240);
    saved=(await (await app.GET(new Request('http://fixture/api/hr/manual-requests?employeeId=1'))).json()).entries.find(e=>e.data.type==='paid_weekend');
    assert.equal((await app.DELETE(req('DELETE',saved))).status,200);
    assert.equal((await app.getHrState('2026-10')).payroll[0].paidWeekendMinutes,0);
  });
  await t.test('Penalty days recalculate with salary and employee report keeps private data separate',async()=>{
    const penalty=days=>entry({type:'penalty',days,dateFrom:'2026-10-10',dateTo:'2026-10-10'});
    assert.equal((await post({batchId:crypto.randomUUID(),employeeId:1,requests:[penalty(.25),penalty(.5),penalty(2)]})).status,200);
    let state=await app.getHrState('2026-10');assert.equal(state.payroll[0].manualDeductions,1320);
    assert.equal(app.manualRequestSchema.safeParse({...penalty(1),days:0}).success,false);
    await db.prepare('UPDATE employees SET base_salary=28800 WHERE id=1').run();
    await db.prepare("INSERT INTO employees(id,name,base_salary) VALUES(2,'Private other employee',50000)").run();
    await db.prepare("INSERT INTO attendance_records(employee_id,work_date,first_in,last_out,status) VALUES(1,'2026-10-11','11:30','22:00','present')").run();
    state=await app.getHrState('2026-10');assert.equal(state.payroll.find(p=>p.employeeId===1).manualDeductions,2640);
    const buffer=await app.employeePayrollWorkbookBuffer(state,1);
    const book=new ExcelJS.Workbook();await book.xlsx.load(buffer);assert.equal(book.worksheets.length,1);
    const sheet=book.worksheets[0];assert.equal(sheet.getCell('B10').value,28800);assert.equal(sheet.getCell('E23').value,2.75);
    assert.ok([10,11,12].some(n=>sheet.getCell(`I${n}`).formula==='ROUND($B$10/$E$24*0.25,2)'));
    let impact=false,time=false;
    sheet.eachRow(row=>{if(row.getCell(1).value instanceof Date && row.getCell(1).value.toISOString().startsWith('2026-10-11')) {if(row.getCell(2).formula){impact=true;assert.match(row.getCell(5).formula,/ROUND\(\$B\$10\*/);}else{time=true;assert.equal(row.getCell(3).value,'11:30');}}});
    assert.ok(impact&&time);assert.ok(!JSON.stringify(sheet.model).includes('Private other employee'));
    await writeFile(new URL('../work/employee-report-fixture.xlsx',import.meta.url),buffer);
    await db.prepare('UPDATE employees SET base_salary=0 WHERE id=1').run();
    state=await app.getHrState('2026-10');const zero=state.attendance.find(r=>r.workDate==='2026-10-11');assert.equal(zero.overtimePay,0);assert.ok(zero.salaryFactors.overtimePay>0);
  });

  await t.test('Edit, delete, concurrency and Trash restoration preserve original punches',async()=>{
    const mutate=(method,entry,data)=>app[method](new Request('http://fixture/api/hr/manual-requests',{method,headers:{'content-type':'application/json'},body:JSON.stringify({kind:entry.kind,id:entry.id,version:entry.version,data})}));
    const list=async()=> (await (await app.GET(new Request('http://fixture/api/hr/manual-requests?employeeId=1'))).json()).entries;
    const admin=globalThis.hrSession;globalThis.hrSession=null;
    assert.equal((await app.GET(new Request('http://fixture/api/hr/manual-requests?employeeId=1'))).status,401);
    assert.equal((await mutate('PATCH',{})).status,401);assert.equal((await mutate('DELETE',{})).status,401);
    globalThis.hrSession={...admin,permissions:[]};assert.equal((await mutate('DELETE',{})).status,403);globalThis.hrSession=admin;
    await db.prepare('UPDATE employees SET base_salary=14400 WHERE id=1').run();
    const original=(await list()).find(e=>e.data.type==='mission');
    const changed={...original.data,dateFrom:'2026-10-06',dateTo:'2026-10-06',details:'Changed assignment'};
    assert.equal((await mutate('PATCH',original,changed)).status,200);
    assert.equal((await mutate('DELETE',original)).status,409);
    let state=await app.getHrState('2026-10');assert.equal(state.attendance.some(r=>r.workDate==='2026-10-01'),false);assert.equal(state.attendance.find(r=>r.workDate==='2026-10-06').status,'present');
    let current=(await list()).find(e=>e.id===original.id && e.kind==='request');
    assert.equal((await mutate('PATCH',current,{...changed,dateFrom:'2026-10-04',dateTo:'2026-10-04'})).status,409);
    const competing=await Promise.all([mutate('PATCH',current,{...changed,details:'First competing change'}),mutate('PATCH',current,{...changed,details:'Second competing change'})]);assert.deepEqual(competing.map(r=>r.status).sort(),[200,409]);
    current=(await list()).find(e=>e.id===original.id && e.kind==='request');
    assert.equal((await mutate('DELETE',current)).status,200);
    state=await app.getHrState('2026-10');assert.equal(state.attendance.some(r=>r.workDate==='2026-10-06'),false);
    const deleted=await db.prepare("SELECT id FROM trash_items WHERE source_table='employee_requests' AND source_id=?").bind(current.id).first();await app.restoreTrash(deleted.id);
    assert.equal((await app.getHrState('2026-10')).attendance.find(r=>r.workDate==='2026-10-06').status,'present');
    await db.prepare("UPDATE attendance_records SET manual_seed=0,first_in='11:10',last_out='19:00',status='present' WHERE work_date='2026-10-06'").run();
    current=(await list()).find(e=>e.id===original.id && e.kind==='request');assert.equal((await mutate('DELETE',current)).status,200);
    assert.equal((await app.getHrState('2026-10')).attendance.find(r=>r.workDate==='2026-10-06').firstIn,'11:10');
    const penalty=(await list()).find(e=>e.kind==='penalty' && e.data.days===2);
    assert.equal((await mutate('PATCH',penalty,{...penalty.data,days:1})).status,200);assert.equal((await app.getHrState('2026-10')).payroll.find(p=>p.employeeId===1).manualDeductions,840);
    const fresh=(await list()).find(e=>e.kind==='penalty' && e.id===penalty.id);assert.equal((await mutate('DELETE',fresh)).status,200);
    assert.equal((await app.getHrState('2026-10')).payroll.find(p=>p.employeeId===1).manualDeductions,360);
    const archived=await db.prepare("SELECT id FROM trash_items WHERE source_table='payroll_adjustments' AND source_id=?").bind(fresh.id).first();await app.restoreTrash(archived.id);
    assert.equal((await app.getHrState('2026-10')).payroll.find(p=>p.employeeId===1).manualDeductions,840);
    const result=await app.HRPOST(new Request('http://fixture/api/hr',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'updateAdjustment',id:fresh.id,month:'2026-10',data:{employeeId:1,type:'bonus',label:'Corrected bonus',amount:250,days:0,notes:'Correction'}})}));assert.equal(result.status,200);
    state=await app.getHrState('2026-10');assert.equal(state.payroll.find(p=>p.employeeId===1).manualAdditions,250);assert.equal(state.payroll.find(p=>p.employeeId===1).manualDeductions,360);
  });
  await t.test('Overnight imports preserve raw calendar punches, previous month exits and payroll approval limits',async()=>{
    async function file(month,punches){const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('Attendance');const n=new Date(Date.UTC(2026,Number(month),0)).getUTCDate();sheet.getCell('A1').value='2026-'+month+'-01 ~ 2026-'+month+'-'+n;for(let d=1;d<=31;d++)sheet.getRow(2).getCell(d).value=d;sheet.getCell('A3').value='ID:';sheet.getCell('B3').value='TEST-OVERNIGHT';sheet.getCell('D3').value='Name:';sheet.getCell('E3').value='Fixture employee';for(const [day,values] of Object.entries(punches))sheet.getRow(4).getCell(Number(day)).value=values;return {sheet,bytes:await book.xlsx.writeBuffer()};}
    const upload=async fixture=>{const form=new FormData();form.set('file',new File([fixture.bytes],'test.xlsx'));const response=await app.IMPORT(new Request('http://fixture/api/hr/import',{method:'POST',body:form}));const data=await response.json();assert.equal(response.status,200,JSON.stringify(data));return data;};
    await db.prepare("INSERT INTO attendance_records(employee_id,work_date,first_in,punches_json,status) VALUES(1,'2026-10-31','11:00','[\"11:00\"]','incomplete')").run();
    const fixture=await file('11',{1:'02:00 11:00',2:'02:00 11:00 20:00',3:'06:00 06:01 07:00 11:00 20:00',30:'11:00'});
    const parsed=app.parseWorksheet(fixture.sheet).employees[0].days;assert.equal(parsed[0].firstIn,'11:00');assert.equal(parsed[0].lastOut,'02:00');assert.equal(parsed[0].lastOutNextDay,true);assert.equal(parsed[1].firstIn,'11:00');assert.equal(parsed[1].lastOut,'06:00');assert.equal(parsed[2].firstIn,'06:01');
    let state=await upload(fixture);await upload(fixture);
    let day=state.attendance.find(r=>r.workDate==='2026-11-01');assert.equal(day.status,'present');assert.equal(day.lastOutNextDay,true);assert.equal(day.overtimeMinutes,165);assert.equal(day.earlyLeaveDeduction,0);
    const previous=await db.prepare("SELECT first_in,last_out,last_out_next_day,punches_json FROM attendance_records WHERE employee_id=1 AND work_date='2026-10-31'").first();assert.equal(previous.first_in,'11:00');assert.equal(previous.last_out,'02:00');assert.equal(previous.last_out_next_day,1);assert.equal(JSON.parse(previous.punches_json).length,2);
    const overtime=entry({type:'overtime',dateFrom:'2026-11-01',dateTo:'2026-11-01',startTime:'22:00',endTime:'02:00'});assert.equal((await post({batchId:crypto.randomUUID(),employeeId:1,requests:[overtime]})).status,200);
    assert.equal((await post({batchId:crypto.randomUUID(),employeeId:1,requests:[{...overtime,startTime:'23:00',endTime:'01:00'}]})).status,409);
    state=await app.getHrState('2026-11');day=state.attendance.find(r=>r.workDate==='2026-11-01');assert.equal(day.normalOvertimeMinutes,405);assert.equal(day.overtimePay,810);
    const review=(data)=>app.HRPOST(new Request('http://fixture/api/hr',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'updateAttendance',month:'2026-11',id:day.id,data})}));
    assert.equal((await review({...day,lastOut:'06:01',lastOutNextDay:true})).status,400);
    assert.equal((await review({...day,lastOut:'02:00',lastOutNextDay:true})).status,200);
    const report=new ExcelJS.Workbook();await report.xlsx.load(await app.employeePayrollWorkbookBuffer(state,1));assert.ok(JSON.stringify(report.worksheets[0].model).includes('02:00 (+1 day)'));
    await upload(await file('12',{1:'03:00 11:00 20:00'}));await upload(fixture);
    const boundary=await db.prepare("SELECT first_in,last_out,last_out_next_day FROM attendance_records WHERE employee_id=1 AND work_date='2026-11-30'").first();assert.equal(boundary.first_in,'11:00');assert.equal(boundary.last_out,'03:00');assert.equal(boundary.last_out_next_day,1);
  });

  await t.test('Late-arrival permissions preserve punches, excuse only lateness, and support edit/delete',async()=>{
    const late=entry({type:'late_arrival',startTime:'12:00',endTime:''});
    const punched={...source,firstIn:'12:00',lastOut:'17:00'};
    const allowed=math(punched,[late]);assert.equal(allowed.lateDeduction,0);assert.ok(allowed.earlyLeaveDeduction>0);assert.equal(allowed.firstIn,'12:00');
    assert.ok(math(punched,[]).lateDeduction>0);
    const data={...late,dateFrom:'2026-12-07',dateTo:'2026-12-07'};
    const payload={batchId:crypto.randomUUID(),employeeId:1,requests:[data]};
    const added=await post(payload);assert.equal(added.status,200,await added.text());
    assert.equal((await post({...payload,batchId:crypto.randomUUID()})).status,409);
    const getEntries=async()=> (await (await app.GET(new Request('http://fixture/api/hr/manual-requests?employeeId=1'))).json()).entries;
    let saved=(await getEntries()).find(e=>e.data.type==='late_arrival');assert.ok(saved);
    const req=(method,body)=>new Request('http://fixture/api/hr/manual-requests',{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await app.PATCH(req('PATCH',{...saved,data:{...data,startTime:'12:30'}}))).status,200);
    saved=(await getEntries()).find(e=>e.id===saved.id && e.kind==='request');assert.equal(saved.data.startTime,'12:30');
    assert.equal((await app.DELETE(req('DELETE',saved))).status,200);
  });
  await t.test('Schema upgrade preserves existing manual requests and attachments',async()=>{
    const before=(await db.prepare('SELECT * FROM employee_requests ORDER BY id').all()).results;
    assert.ok(before.length);
    const schema=(await db.prepare("SELECT sql FROM sqlite_master WHERE name='employee_requests'").first()).sql;
    const old=schema.replace(/employee_requests/, 'old_requests_fixture').replace(",'late_arrival'",'');
    await db.batch([db.prepare(old),db.prepare('INSERT INTO old_requests_fixture SELECT * FROM employee_requests'),db.prepare('DROP TABLE employee_requests'),db.prepare('ALTER TABLE old_requests_fixture RENAME TO employee_requests')]);
    await app.ensureEmployeeRequestPolicySchema();
    assert.deepEqual((await db.prepare('SELECT * FROM employee_requests ORDER BY id').all()).results,before);
  });

  await t.test('Every manual request reaches attendance, payroll and exported report, and removal reverses its effect',async()=>{
    await db.prepare("INSERT INTO employees(id,name,base_salary) VALUES(3,'End to end audit',14400)").run();
    const make=(day,patch)=>entry({dateFrom:'2027-01-'+day,dateTo:'2027-01-'+day,details:'Sheet audit '+day,...patch});
    const requests=[make('04',{}),make('05',{dayType:'holiday'}),make('08',{type:'paid_weekend'}),make('06',{type:'early_arrival',startTime:'09:00',endTime:'11:00'}),make('06',{type:'overtime',startTime:'22:00',endTime:'23:00'}),make('07',{type:'late_arrival',startTime:'12:00',endTime:''}),make('09',{type:'early_leave',startTime:'17:00',endTime:''}),make('10',{type:'leave',leavePaid:true}),make('11',{type:'leave',leavePaid:false}),make('12',{type:'penalty',days:.25})];
    for(const [day,first,last] of [['06','09:00','23:00'],['07','12:00','17:00'],['09','12:00','17:00']]) await db.prepare("INSERT INTO attendance_records(employee_id,work_date,first_in,last_out,status) VALUES(3,?,?,?,'present')").bind('2027-01-'+day,first,last).run();
    const response=await post({batchId:crypto.randomUUID(),employeeId:3,requests});assert.equal(response.status,200,await response.text());
    let state=await app.getHrState('2027-01');const records=state.attendance.filter(r=>r.employeeId===3),byDay=day=>records.find(r=>r.workDate==='2027-01-'+day);
    assert.equal(byDay('04').status,'present');assert.equal(byDay('04').overtimePay,0);
    assert.equal(byDay('05').fridayPay,960);assert.equal(byDay('08').paidWeekendMinutes,480);assert.equal(byDay('08').overtimePay,960);assert.equal(byDay('08').fridayPay,0);
    assert.equal(byDay('06').earlyOvertimeMinutes,120);assert.equal(byDay('06').normalOvertimeMinutes,225);assert.equal(byDay('06').overtimePay,750);
    assert.equal(byDay('07').lateDeduction,0);assert.equal(byDay('07').earlyLeaveDeduction,240);assert.equal(byDay('07').firstIn,'12:00');
    assert.ok(byDay('09').lateDeduction>0);assert.equal(byDay('09').earlyLeaveDeduction,0);
    assert.equal(byDay('10').leaveDeduction,0);assert.equal(byDay('11').leaveDeduction,480);
    const payroll=state.payroll.find(p=>p.employeeId===3);assert.equal(payroll.manualDeductions,120);assert.equal(payroll.overtimePay,1710);
    const book=new ExcelJS.Workbook();await book.xlsx.load(await app.employeePayrollWorkbookBuffer(state,3));const sheet=book.worksheets[0];
    for(const record of records){let found=false;sheet.eachRow(row=>{if(row.getCell(1).value instanceof Date && row.getCell(1).value.toISOString().slice(0,10)===record.workDate && row.getCell(2).formula){found=true;for(const [col,key] of [[2,'lateDeduction'],[3,'earlyLeaveDeduction'],[4,'leaveDeduction'],[5,'overtimePay'],[6,'fridayPay']])assert.equal(row.getCell(col).result,record[key],record.workDate+' '+key);assert.equal(row.getCell(12).value,record.notes);}});assert.ok(found,record.workDate);}
    const list=async()=> (await (await app.GET(new Request('http://fixture/api/hr/manual-requests?employeeId=3'))).json()).entries;
    const mutate=(method,saved,data)=>app[method](new Request('http://fixture/api/hr/manual-requests',{method,headers:{'content-type':'application/json'},body:JSON.stringify({...saved,data})}));
    let saved=(await list()).find(e=>e.data.type==='late_arrival');assert.equal((await mutate('PATCH',saved,{...saved.data,type:'early_leave',startTime:'17:00'})).status,200);
    state=await app.getHrState('2027-01');let changed=state.attendance.find(r=>r.employeeId===3&&r.workDate==='2027-01-07');assert.ok(changed.lateDeduction>0);assert.equal(changed.earlyLeaveDeduction,0);
    for(const saved of await list())assert.equal((await mutate('DELETE',saved)).status,200);
    state=await app.getHrState('2027-01');const remaining=state.attendance.filter(r=>r.employeeId===3);assert.equal(remaining.length,3);assert.ok(remaining.find(r=>r.workDate==='2027-01-07').lateDeduction>0);assert.equal(state.payroll.find(p=>p.employeeId===3).manualDeductions,0);assert.equal(state.payroll.find(p=>p.employeeId===3).paidWeekendMinutes,0);
  });

});

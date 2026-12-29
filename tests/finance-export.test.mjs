import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {build} from 'esbuild';
import ExcelJS from 'exceljs';
import {jsPDF} from 'jspdf';

await mkdir('work',{recursive:true});
await build({entryPoints:['app/lib/finance-export.ts'],outfile:'work/finance-export-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external'});
const {createFinancePdf,createFinanceWorkbook}=await import('../work/finance-export-test.mjs');
await build({entryPoints:['app/lib/finance-reports.ts'],outfile:'work/finance-export-reports-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external'});
const {treasuryReport,clientStatementReport}=await import('../work/finance-export-reports-test.mjs');
const assets={logo:'data:image/png;base64,'+(await readFile('public/fmg-logo-pdf.png')).toString('base64'),regularFont:(await readFile('public/arial.ttf')).toString('base64'),boldFont:(await readFile('public/arial-bold.ttf')).toString('base64')};
const report={
 title:'كشف حساب عميل',subtitle:'عميل تجريبي | ديسمبر 2026 | الحركات الظاهرة',filename:'FMG-Fixture',currency:'EGP',landscape:true,
 columns:[{key:'date',label:'التاريخ',type:'date',width:1.2},{key:'description',label:'البيان',type:'text',width:2.5},{key:'category',label:'التصنيف الرئيسي',type:'text',width:1.6},{key:'method',label:'طريقة السداد',type:'text',width:1.3},{key:'reference',label:'المرجع',type:'text',width:1.5},{key:'debit',label:'مدين',type:'money',width:1.2},{key:'credit',label:'دائن',type:'money',width:1.2},{key:'balance',label:'الرصيد',type:'money',width:1.3}],
 rows:[{date:'2026-12-01',description:'تطوير وتصميم موقع إلكتروني متجاوب',category:'خدمات تصميم',method:'InstaPay',reference:'INV-0001',debit:30000,credit:0,balance:30000},{date:'2026-12-03',description:'دفعة من العميل',category:'سداد',method:'تحويل بنكي',reference:'PAY-0001',debit:0,credit:1500.25,balance:28499.75}],
 summary:[{label:'رصيد بداية الفترة',value:0,type:'money'},{label:'مدين ظاهر',value:30000,type:'money'},{label:'دائن ظاهر',value:1500.25,type:'money'},{label:'رصيد نهاية الفترة',value:28499.75,type:'money'}],
 footer:'الأرصدة تخص الفترة المحددة. الحركات المصدرة تطابق الفلاتر الظاهرة.'
};

test('Excel export preserves visible data types, prices, Arabic, and literal formula-like text',async()=>{
 const source={...report,rows:[...report.rows,{date:'2026-12-04',description:'=HYPERLINK("https://example.invalid","text")',category:'+not a formula',method:'@literal',reference:'000012',debit:-125.50,credit:null,balance:28374.25}]};
 const workbook=await createFinanceWorkbook(source,assets);
 const bytes=await workbook.xlsx.writeBuffer();
 await writeFile('work/finance-export-review.xlsx',bytes);
 const reopened=new ExcelJS.Workbook();await reopened.xlsx.load(bytes);
 const sheet=reopened.getWorksheet('FMG Finance');
 assert.equal(reopened.worksheets.length,1);
 assert.equal(sheet.getCell('F9').value,30000);
 assert.equal(sheet.getCell('G10').value,1500.25);
 assert.equal(sheet.getCell('G11').value,null);
 assert.equal(sheet.getCell('E11').value,'000012');
 assert.equal(sheet.getCell('B11').value,source.rows[2].description);
 assert.equal(sheet.getCell('B11').type,ExcelJS.ValueType.String);
 assert.equal(sheet.getCell('F11').value,-125.5);
 assert.match(sheet.getCell('F11').numFmt,/#,##0\.00/);
 assert.ok(sheet.getCell('A9').value instanceof Date);
 assert.equal(sheet.getCell('A9').value.toISOString().slice(0,10),'2026-12-01');
 assert.equal(sheet.getCell('B9').value,source.rows[0].description);
 assert.equal(sheet.views[0].rightToLeft,true);
 assert.equal(sheet.views[0].ySplit,8);
 assert.equal(sheet.autoFilter,'A8:H11');
 assert.equal(sheet.pageSetup.printTitlesRow,'8:8');
 assert.equal(sheet.getCell('A8').fill.fgColor.argb,'171916');
 assert.equal(sheet.getImages().length,1);
 assert.equal(sheet.getCell('G6').value,28499.75);
});

test('Excel row heights preserve every explicit and wrapped line in statements and merged sections',async()=>{
 const longDescription='A'.repeat(30)+'\n\nLAST-LINE';
 const sectionDescription='B'.repeat(50)+'\r\n\r\nSECTION-LAST';
 const source={title:'Multiline statement',filename:'FMG-Multiline',currency:'EGP',columns:[
  {key:'category',label:'التصنيف / المصدر',width:1},{key:'description',label:'البيان',width:1.5},
  {key:'credit',label:'دائن',type:'money',width:1},{key:'balance',label:'الرصيد',type:'money',width:1},
 ],rows:[
  {category:'MG\nInvoice',description:'Short',credit:1234.56,balance:-50.25},
  {category:'Monthly\nTreasury receipt',description:longDescription,credit:-50.25,balance:1284.81},
 ],sections:[{title:'Method balances',columns:[{key:'description',label:'طريقة السداد'},{key:'amount',label:'الرصيد',type:'money'}],rows:[
  {description:'Method\nSource',amount:1234.56},{description:sectionDescription,amount:-50.25},
 ],totals:{description:'Total\nAll methods\nFINAL',amount:1184.31}}]};
 const workbook=await createFinanceWorkbook(source);
 const bytes=await workbook.xlsx.writeBuffer();
 await writeFile('work/finance-multiline-review.xlsx',bytes);
 const reopened=new ExcelJS.Workbook();await reopened.xlsx.load(bytes);
 const sheet=reopened.getWorksheet('FMG Finance');
 assert.equal(sheet.getCell('A7').value,'MG\nInvoice');
 assert.equal(sheet.getCell('B8').value,longDescription,'Final description line and the intentional blank line survive serialization');
 assert.ok(sheet.getRow(7).height>=39,'Both the category and source line have their own 15pt line plus padding');
 assert.ok(sheet.getRow(8).height>=69,'Two wrapped lines, a blank line and the final line all fit, rather than only the longest segment');
 assert.equal(sheet.getCell('A13').value,'Method\nSource');
 assert.equal(sheet.getCell('A14').value,sectionDescription.replace(/\r\n/g,'\n'),'Excel normalizes Windows line endings without dropping blank or final lines');
 assert.equal(sheet.getCell('B14').isMerged,true,'Section rows use combined column widths');
 assert.ok(sheet.getRow(13).height>=39,'Merged sections also allocate space for both explicit lines');
 assert.ok(sheet.getRow(14).height>=69,'Merged sections fit all wrapped and empty lines, including the final line');
 assert.ok(sheet.getRow(15).height>=54,'The same multiline sizing applies to section totals');
 for(const [address,value] of [['C7',1234.56],['D7',-50.25],['C8',-50.25],['D8',1284.81],['C13',1234.56],['C14',-50.25],['C15',1184.31]]){
  assert.equal(sheet.getCell(address).value,value);assert.equal(sheet.getCell(address).type,ExcelJS.ValueType.Number);
  assert.match(sheet.getCell(address).numFmt,/#,##0\.00/);
 }
});

test('PDF creates a readable branded Arabic report, and exports only provided rows',async()=>{
 const doc=await createFinancePdf(report,assets);
 assert.equal(doc.getNumberOfPages(),1);
 await writeFile('work/finance-export-review.pdf',new Uint8Array(doc.output('arraybuffer')));
 const empty=await createFinancePdf({...report,rows:[],summary:[]},assets);
 assert.equal(empty.getNumberOfPages(),1);
 await assert.rejects(()=>createFinancePdf({...report,columns:[]},assets),/أعمدة/);
});

test('PDF paginates long rows and broad monthly sheets without dropping data',async()=>{
 const long={...report,rows:Array.from({length:85},(_,i)=>({...report.rows[i%2],reference:`ROW-${i+1}`,description:i===10?'ملاحظات مطولة '.repeat(650)+' LONG-END':report.rows[i%2].description}))};
 const doc=await createFinancePdf(long,assets);
 assert.ok(doc.getNumberOfPages()>3);
 await writeFile('work/finance-export-long-review.pdf',new Uint8Array(doc.output('arraybuffer')));
 const months={...report,title:'الخطة الشهرية',columns:[{key:'client',label:'العميل',width:2},...Array.from({length:12},(_,i)=>({key:`m${i}`,label:`شهر ${i+1}`,type:'money'})),{key:'total',label:'الإجمالي',type:'money'}],rows:[{client:'عميل تجريبي',...Object.fromEntries(Array.from({length:12},(_,i)=>[`m${i}`,(i+1)*1000])),total:78000}]};
 const monthly=await createFinancePdf(months,assets);
 assert.equal(monthly.getNumberOfPages(),1);
 assert.ok(monthly.internal.pageSize.getWidth()>400);
 await writeFile('work/finance-export-monthly-review.pdf',new Uint8Array(monthly.output('arraybuffer')));
});

test('treasury method balances remain a styled numeric section separate from filtered movements',async()=>{
 const entry={id:'cash',date:'2026-12-02',kind:'income',amountCents:150000,description:'سداد تصوير منتجات',balanceCents:1200000,methodId:1,methodName:'Cash',reference:'TR-CASH',categoryName:'عملاء',subcategoryName:'تصوير',party:'عميل تجريبي'};
 const state={month:'2026-12',openingSet:true,openingCents:1050000,incomeCents:400000,expenseCents:70000,closingCents:1380000,entries:[entry],clients:[],balances:[
  {methodId:1,methodName:'Cash',openingCents:600000,incomeCents:150000,expenseCents:20000,closingCents:730000},
  {methodId:2,methodName:'InstaPay',openingCents:400000,incomeCents:250000,expenseCents:50000,closingCents:600000},
  {methodId:null,methodName:'غير موزع',openingCents:50000,incomeCents:0,expenseCents:0,closingCents:50000},
 ]};
 const source=treasuryReport(state,[entry],'December 2026','Cash only');
 const workbook=await createFinanceWorkbook(source,assets);
 const bytes=await workbook.xlsx.writeBuffer();
 await writeFile('work/finance-treasury-balances-review.xlsx',bytes);
 const reopened=new ExcelJS.Workbook();await reopened.xlsx.load(bytes);
 const sheet=reopened.getWorksheet('FMG Finance');
 assert.equal(sheet.autoFilter,'A8:J11','filter covers movements only');
 assert.equal(sheet.views[0].ySplit,8);
 assert.equal(sheet.getCell('C10').value,'سداد تصوير منتجات');
 assert.equal(sheet.getCell('A14').value,'أرصدة وسائل الدفع · الشهر كاملًا');
 assert.equal(sheet.getCell('A17').value,'Cash');assert.equal(sheet.getCell('A18').value,'InstaPay');assert.equal(sheet.getCell('A19').value,'غير موزع');
 assert.equal(sheet.getCell('C17').value,6000);assert.equal(sheet.getCell('E18').value,2500);assert.equal(sheet.getCell('G18').value,500);assert.equal(sheet.getCell('I18').value,6000);
 assert.equal(sheet.getCell('I20').value,13800);assert.equal(sheet.getCell('I20').fill.fgColor.argb,'FFF9CE');
 assert.equal(sheet.getCell('I20').type,ExcelJS.ValueType.Number);assert.match(sheet.getCell('I20').numFmt,/#,##0\.00/);
 const pdf=await createFinancePdf(source,assets);assert.equal(pdf.getNumberOfPages(),1);
 await writeFile('work/finance-treasury-balances-review.pdf',new Uint8Array(pdf.output('arraybuffer')));
 const longSection={...source,sections:[{...source.sections[0],rows:Array.from({length:35},(_,index)=>({...source.sections[0].rows[index%3],method:`METHOD-${index+1}`}))}]};
 const multiPage=await createFinancePdf(longSection,assets);assert.ok(multiPage.getNumberOfPages()>1);
 await writeFile('work/finance-treasury-balances-long-review.pdf',new Uint8Array(multiPage.output('arraybuffer')));
});

test('client account exports retain negative debit and credit columns and the resulting balance',async()=>{
 const account={clientId:1,name:'عميل تجريبي',openingCents:100000,debitCents:-12550,creditCents:-5000,balanceCents:92450};
 const debit={date:'2026-12-01',category:'تصحيح',sourceLabel:'Account movement',description:'Debit adjustment',reference:'D-1',paymentMethod:'',debitCents:-12550,creditCents:0,balanceCents:87450,isOpening:false};
 const credit={...debit,date:'2026-12-02',category:'تسوية',sourceLabel:'تسوية',description:'Credit adjustment',reference:'C-1',debitCents:0,creditCents:-5000,balanceCents:92450};
 const source=clientStatementReport(account,[debit,credit],{year:2026,currency:'EGP',periodLabel:'December 2026'});
 const workbook=await createFinanceWorkbook(source,assets);
 const reopened=new ExcelJS.Workbook();await reopened.xlsx.load(await workbook.xlsx.writeBuffer());
 const sheet=reopened.getWorksheet('FMG Finance');
 assert.equal(sheet.getCell('E9').value,-125.5);assert.equal(sheet.getCell('F9').value,0);assert.equal(sheet.getCell('G9').value,874.5);
 assert.equal(sheet.getCell('E10').value,0);assert.equal(sheet.getCell('F10').value,-50);assert.equal(sheet.getCell('G10').value,924.5);
 assert.equal(sheet.getCell('F10').type,ExcelJS.ValueType.Number);assert.match(sheet.getCell('F10').numFmt,/;\[Red\]\(#,##0\.00\);/);assert.match(sheet.getCell('B10').value,/تسوية/);
 assert.deepEqual(source.summary.map(row=>row.value),[1000,-125.5,-50,-75.5,924.5]);
 const rendered=[],listener=['preProcessText',function(args){rendered.push(args.text);}];jsPDF.API.events.push(listener);
 try{assert.equal((await createFinancePdf(source,assets)).getNumberOfPages(),1);}finally{jsPDF.API.events.splice(jsPDF.API.events.indexOf(listener),1);}
 const texts=rendered.flat(Infinity).filter(value=>typeof value==='string');
 assert.ok(texts.filter(value=>value==='-125.50').length>=2);assert.ok(texts.filter(value=>value==='-50.00').length>=2);assert.ok(texts.filter(value=>value==='924.50').length>=2);
});

test('English account statements export LTR headings while preserving Arabic row text and signed amounts',async()=>{
 const account={clientId:1,name:'عميل تجريبي',openingCents:0,debitCents:12345,creditCents:-2345,balanceCents:14690};
 const entries=[
  {date:'2026-12-01',category:'جلسات تصوير',sourceLabel:'Invoice',description:'تصوير منتجات\nتفاصيل التصوير',reference:'INV-0034',paymentMethod:'إنستا باي',debitCents:12345,creditCents:0,balanceCents:12345,isOpening:false},
  {date:'2026-12-02',category:'تسوية',sourceLabel:'تسوية',description:'Reversed receipt',reference:'RET-1',paymentMethod:'نقدي',debitCents:0,creditCents:-2345,balanceCents:14690,isOpening:false},
 ];
 const source=clientStatementReport(account,entries,{year:2026,currency:'EGP',periodLabel:'December 2026'});
 const unchanged=JSON.stringify(source);
 const workbook=await createFinanceWorkbook(source,assets),bytes=await workbook.xlsx.writeBuffer();
 const reopened=new ExcelJS.Workbook();await reopened.xlsx.load(bytes);
 const sheet=reopened.getWorksheet('FMG Finance');
 assert.equal(sheet.views[0].rightToLeft,false);
 assert.deepEqual(Array.from({length:7},(_,index)=>sheet.getCell(8,index+1).value),['Date','Category / Source','Description','Reference / Payment Method','Debit','Credit','Running Balance']);
 assert.equal(sheet.getCell('A1').value,'Account Statement · عميل تجريبي');
 assert.equal(sheet.getCell('B9').value,'جلسات تصوير\nInvoice');assert.equal(sheet.getCell('C9').value,entries[0].description);
 assert.equal(sheet.getCell('D9').value,'INV-0034 / إنستا باي');assert.equal(sheet.getCell('B10').value,'تسوية\nتسوية');
 assert.equal(sheet.getCell('D10').value,'RET-1 / نقدي');
 assert.equal(sheet.getCell('C9').alignment.readingOrder,'rtl');assert.equal(sheet.getCell('C9').alignment.horizontal,'right');
 assert.equal(sheet.getCell('C10').alignment.readingOrder,'ltr');assert.equal(sheet.getCell('C10').alignment.horizontal,'left');
 assert.equal(sheet.getCell('E9').value,123.45);assert.equal(sheet.getCell('E9').alignment.readingOrder,'ltr');
 assert.equal(sheet.getCell('F10').value,-23.45);assert.equal(sheet.getCell('F10').type,ExcelJS.ValueType.Number);
 assert.equal(sheet.getCell('G10').value,146.9);assert.match(sheet.getCell('F10').numFmt,/;\[Red\]\(#,##0\.00\);/);
 assert.ok(sheet.getCell('A9').value instanceof Date);assert.equal(sheet.getCell('A9').value.toISOString().slice(0,10),entries[0].date);
 const rendered=[],listener=['preProcessText',function(args){rendered.push({text:args.text,x:args.x,y:args.y});}];
 let pdf;
 jsPDF.API.events.push(listener);
 try{pdf=await createFinancePdf(source,assets);}finally{jsPDF.API.events.splice(jsPDF.API.events.indexOf(listener),1);}
 const positions=rendered.flatMap(item=>[item.text].flat(Infinity).filter(text=>typeof text==='string').map(text=>({...item,text})));
 const at=label=>positions.find(item=>item.text===label);
 const headers=['Date','Description','Debit','Credit'].map(at);assert.ok(headers.every(Boolean));
 for(let index=1;index<headers.length;index++)assert.ok(headers[index-1].x<headers[index].x,'PDF heading columns increase from left to right');
 assert.ok(at(entries[0].date).x<pdf.internal.pageSize.getWidth()/2,'Dates appear in the leftmost data column');
 assert.ok(at('146.90').x>at(entries[0].date).x,'Balances remain to the right of the date column');
 const opening=positions.find(item=>item.text.startsWith('Opening Balance')),closing=positions.find(item=>item.text.startsWith('Closing Balance'));
 assert.ok(opening&&closing);assert.ok(opening.x<closing.x,'Summary cards follow the same LTR order');
 assert.ok(positions.some(item=>item.text==='-23.45'),'PDF keeps the negative credit sign');
 assert.equal(JSON.stringify(source),unchanged,'Locale and direction are layout options, not row translations');
 await writeFile('work/finance-statement-english-ltr.xlsx',bytes);
 await writeFile('work/finance-statement-english-ltr.pdf',new Uint8Array(pdf.output('arraybuffer')));
});

test('negative expenses export in their own column with an increased closing balance',async()=>{
 const entry={id:'returned-expense',date:'2026-12-03',kind:'expense',amountCents:-12550,description:'Expense returned',balanceCents:22550,methodId:1,methodName:'نقدي',categoryName:'مصروفات',subcategoryName:'عام'};
 const state={month:'2026-12',openingSet:true,openingCents:10000,incomeCents:0,expenseCents:-12550,closingCents:22550,entries:[entry],clients:[],balances:[{methodId:1,methodName:'نقدي',openingCents:10000,incomeCents:0,expenseCents:-12550,closingCents:22550}]};
 const source=treasuryReport(state,[entry],'December 2026','');
 const workbook=await createFinanceWorkbook(source,assets);
 const reopened=new ExcelJS.Workbook();await reopened.xlsx.load(await workbook.xlsx.writeBuffer());
 const sheet=reopened.getWorksheet('FMG Finance');
 assert.equal(sheet.getCell('H10').value,null);assert.equal(sheet.getCell('I10').value,-125.5);assert.equal(sheet.getCell('I10').type,ExcelJS.ValueType.Number);
 assert.equal(sheet.getCell('J10').value,225.5);assert.equal(sheet.getCell('J11').value,225.5);assert.equal(sheet.getCell('G17').value,-125.5);assert.equal(sheet.getCell('I17').value,225.5);
 const rendered=[],listener=['preProcessText',function(args){rendered.push(args.text);}];jsPDF.API.events.push(listener);
 try{assert.equal((await createFinancePdf(source,assets)).getNumberOfPages(),1);}finally{jsPDF.API.events.splice(jsPDF.API.events.indexOf(listener),1);}
 const texts=rendered.flat(Infinity).filter(value=>typeof value==='string');
 assert.ok(texts.filter(value=>value==='-125.50').length>=4);assert.ok(texts.filter(value=>value==='225.50').length>=3);
});

test('negative treasury income exports as numeric red-parenthesized Excel and signed PDF values',async()=>{
 const entry={id:'negative-income',date:'2026-12-03',kind:'income',amountCents:-12550,description:'Income reversal',balanceCents:-2550,methodId:1,methodName:'نقدي',categoryName:'عملاء',subcategoryName:'تصوير'};
 const state={month:'2026-12',openingSet:true,openingCents:10000,incomeCents:-12550,expenseCents:0,closingCents:-2550,entries:[entry],clients:[],balances:[
  {methodId:1,methodName:'نقدي',openingCents:10000,incomeCents:-12550,expenseCents:0,closingCents:-2550},
 ]};
 const source=treasuryReport(state,[entry],'December 2026','');
 const workbook=await createFinanceWorkbook(source,assets);
 const reopened=new ExcelJS.Workbook();await reopened.xlsx.load(await workbook.xlsx.writeBuffer());
 const sheet=reopened.getWorksheet('FMG Finance');
 assert.equal(sheet.getCell('H10').value,-125.5);assert.equal(sheet.getCell('H10').type,ExcelJS.ValueType.Number);
 assert.equal(sheet.getCell('I10').value,null,'An income reversal is not reclassified as an expense');
 assert.equal(sheet.getCell('J10').value,-25.5);assert.equal(sheet.getCell('J11').value,-25.5);
 assert.match(sheet.getCell('H10').numFmt,/;\[Red\]\(#,##0\.00\);/);
 assert.equal(sheet.getCell('E17').value,-125.5);assert.equal(sheet.getCell('I17').value,-25.5);
 assert.match(sheet.getCell('I17').numFmt,/;\[Red\]\(#,##0\.00\);/);
 const rendered=[];
 const listener=['preProcessText',function(args){rendered.push(args.text);}];
 jsPDF.API.events.push(listener);
 try {
  const pdf=await createFinancePdf(source,assets);
  assert.equal(pdf.getNumberOfPages(),1);
  assert.ok(pdf.output('arraybuffer').byteLength>1000);
 } finally { jsPDF.API.events.splice(jsPDF.API.events.indexOf(listener),1); }
 const texts=rendered.flat(Infinity).filter(value=>typeof value==='string');
 assert.ok(texts.filter(value=>value==='-125.50').length>=4,'PDF preserves the negative sign in summary, movement, total and method balance');
 assert.ok(texts.filter(value=>value==='-25.50').length>=3,'Negative running and closing balances keep their sign');
});

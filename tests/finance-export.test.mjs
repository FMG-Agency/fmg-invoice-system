import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {build} from 'esbuild';
import ExcelJS from 'exceljs';

await mkdir('work',{recursive:true});
await build({entryPoints:['app/lib/finance-export.ts'],outfile:'work/finance-export-test.mjs',bundle:true,platform:'node',format:'esm',packages:'external'});
const {createFinancePdf,createFinanceWorkbook}=await import('../work/finance-export-test.mjs');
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

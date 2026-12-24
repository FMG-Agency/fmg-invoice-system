import {runTaskReminders} from '../../../lib/task-reminders';
import {runScheduledMonthlyFees} from '../../../lib/monthly-fee-scheduler';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;
export async function GET(request:Request){
 if(!process.env.TASK_REMINDER_SECRET || request.headers.get('authorization')!==`Bearer ${process.env.TASK_REMINDER_SECRET}`)return Response.json({error:'Unauthorized'},{status:401});
 const [reminders,billing]=await Promise.allSettled([runTaskReminders(),runScheduledMonthlyFees()]);
 // A billing failure must not disable the existing task-reminder schedule.
 if(billing.status==='rejected') console.error('Scheduled monthly billing failed');
 else if(billing.value.errors) console.error('Scheduled monthly billing has pending errors');
 if(reminders.status==='rejected') throw reminders.reason;
 return Response.json({...reminders.value,monthlyInvoices:billing.status==='fulfilled'?billing.value:{errors:1}},{headers:{'cache-control':'no-store'}});
}

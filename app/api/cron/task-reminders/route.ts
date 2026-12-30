import {runTaskReminders} from '../../../lib/task-reminders';
import {runScheduledMonthlyFees} from '../../../lib/monthly-fee-scheduler';
import {runClientTrialNotices} from '../../../lib/client-trial-notices';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;
export async function GET(request:Request){
 if(!process.env.TASK_REMINDER_SECRET || request.headers.get('authorization')!==`Bearer ${process.env.TASK_REMINDER_SECRET}`)return Response.json({error:'Unauthorized'},{status:401});
 const [reminders,billing,trials]=await Promise.allSettled([runTaskReminders(),runScheduledMonthlyFees(),runClientTrialNotices()]);
 // A billing failure must not disable the existing task-reminder schedule.
 if(billing.status==='rejected') console.error('Scheduled monthly billing failed');
 else if(billing.value.errors) console.error('Scheduled monthly billing has pending errors');
 if(trials.status==='rejected') console.error('Scheduled client trial notices failed');
 else if(trials.value.errors) console.error('Scheduled client trial notices have pending errors');
 if(reminders.status==='rejected') throw reminders.reason;
 return Response.json({...reminders.value,monthlyInvoices:billing.status==='fulfilled'?billing.value:{errors:1},clientTrials:trials.status==='fulfilled'?trials.value:{errors:1}},{headers:{'cache-control':'no-store'}});
}

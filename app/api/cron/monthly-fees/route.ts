import { runScheduledMonthlyFees } from '../../../lib/monthly-fee-scheduler';
import { runClientTrialNotices } from '../../../lib/client-trial-notices';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;

export async function GET(request: Request) {
  if(!process.env.CRON_SECRET || request.headers.get('authorization')!==`Bearer ${process.env.CRON_SECRET}`)
    return Response.json({error:'Unauthorized'},{status:401});
  const [billing,trials]=await Promise.allSettled([runScheduledMonthlyFees(),runClientTrialNotices()]);
  if(billing.status==='rejected') console.error('Scheduled monthly billing failed');
  if(trials.status==='rejected') console.error('Scheduled client trial notices failed');
  const monthlyInvoices=billing.status==='fulfilled'?billing.value:{errors:1};
  const clientTrials=trials.status==='fulfilled'?trials.value:{errors:1};
  return Response.json({monthlyInvoices,clientTrials},{status:monthlyInvoices.errors||clientTrials.errors?500:200,headers:{'Cache-Control':'no-store'}});
}

import { runScheduledMonthlyFees } from '../../../lib/monthly-fee-scheduler';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;

export async function GET(request: Request) {
  if(!process.env.CRON_SECRET || request.headers.get('authorization')!==`Bearer ${process.env.CRON_SECRET}`)
    return Response.json({error:'Unauthorized'},{status:401});
  const monthlyInvoices=await runScheduledMonthlyFees();
  return Response.json({monthlyInvoices},{status:monthlyInvoices.errors?500:200,headers:{'Cache-Control':'no-store'}});
}

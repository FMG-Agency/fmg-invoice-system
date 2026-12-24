import { getSession, requirePermission } from '../../lib/auth-server';
import { ClientLedgerError, clientLedgerAction, clientLedgerQuery, getClientLedgerState, mutateClientLedger } from '../../lib/client-ledger';
import { z } from 'zod';
import { monthlyFeeSummary } from '../../lib/monthly-fee-invoices';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function query(request: Request) {
  const params = new URL(request.url).searchParams;
  const currentYear = Number(new Intl.DateTimeFormat('en', {timeZone:'Africa/Cairo',year:'numeric'}).format(new Date()));
  return clientLedgerQuery.parse({year: params.has('year') ? Number(params.get('year')) : currentYear, month: params.get('month') ? Number(params.get('month')) : null, currency: params.get('currency') || 'EGP', clientId: params.get('clientId') ? Number(params.get('clientId')) : null});
}
async function access(request: Request) {
  const denied = await requirePermission(request, 'finance');
  if (denied) return denied;
  const session = await getSession(request);
  if (!session || session.clientId !== null) return Response.json({error:'Access denied.'},{status:403});
  return session;
}
function failure(error: unknown) {
  if (error instanceof z.ZodError) return Response.json({error:error.issues[0]?.message || 'Invalid data.'},{status:400});
  if (error instanceof ClientLedgerError) return Response.json({error:error.message},{status:error.status});
  console.error('Client ledger request failed',error);
  return Response.json({error:'Could not save the client account. Please try again.'},{status:500});
}
export async function GET(request: Request) {
  try {
    const auth = await access(request);
    if (auth instanceof Response) return auth;
    const state=await getClientLedgerState(query(request));
    return Response.json({...state,canManageInvoicePosting:auth.isAdmin && !auth.preview,monthlyBilling:await monthlyFeeSummary(state.accounts)},{headers:{'Cache-Control':'no-store'}});
  } catch (error) { return failure(error); }
}
export async function POST(request: Request) {
  try {
    const auth = await access(request);
    if (auth instanceof Response) return auth;
    if (auth.preview) return Response.json({error:'Account view is read-only.'},{status:403});
    const origin = request.headers.get('origin');
    if (origin && origin !== new URL(request.url).origin) return Response.json({error:'Invalid request origin.'},{status:403});
    const selected = query(request);
    const action=clientLedgerAction.parse(await request.json());
    if(action.action==='includeInvoice' && !auth.isAdmin) return Response.json({error:'Only an administrator can change invoice posting.'},{status:403});
    await mutateClientLedger(action,auth);
    const state=await getClientLedgerState(selected);
    return Response.json({...state,canManageInvoicePosting:auth.isAdmin && !auth.preview,monthlyBilling:await monthlyFeeSummary(state.accounts)},{headers:{'Cache-Control':'no-store'}});
  } catch (error) { return failure(error); }
}

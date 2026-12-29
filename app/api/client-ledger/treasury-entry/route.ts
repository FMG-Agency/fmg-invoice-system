import { z } from 'zod';
import { getSession, requirePermission } from '../../../lib/auth-server';
import { ClientLedgerError } from '../../../lib/client-ledger';
import { getLedgerTreasuryEditContext } from '../../../lib/client-ledger-treasury';

export const dynamic='force-dynamic';
export const runtime='nodejs';
const ids=z.object({transactionId:z.coerce.number().int().positive(),clientId:z.coerce.number().int().positive()});
const headers={'Cache-Control':'private, no-store','Vary':'Cookie'};

export async function GET(request:Request) {
  try {
    const denied=await requirePermission(request,'finance');
    if(denied)return denied;
    const session=await getSession(request);
    if(!session || session.clientId!==null || session.preview)return Response.json({error:'لا يمكن تعديل حساب العميل من هذا العرض.'},{status:403,headers});
    const origin=request.headers.get('origin');
    if(origin && origin!==new URL(request.url).origin)return Response.json({error:'Invalid request origin.'},{status:403,headers});
    const search=new URL(request.url).searchParams;
    const input=ids.parse({transactionId:search.get('transactionId'),clientId:search.get('clientId')});
    return Response.json(await getLedgerTreasuryEditContext(input.transactionId,input.clientId),{headers});
  } catch(error) {
    if(error instanceof z.ZodError)return Response.json({error:'اختر حركة وعميل صحيحين.'},{status:400,headers});
    if(error instanceof ClientLedgerError)return Response.json({error:error.message},{status:error.status,headers});
    console.error('Ledger treasury edit context failed',error);
    return Response.json({error:'تعذر تحميل حركة الخزنة. حاول مرة أخرى.'},{status:500,headers});
  }
}

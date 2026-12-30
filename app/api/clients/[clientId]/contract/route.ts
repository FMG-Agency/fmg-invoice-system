import { database } from "../../../../lib/database";
import { getSession, requireAuth } from "../../../../lib/auth-server";
import { canAccess } from "../../../../lib/permissions";
import { clientAccess } from "../../../../lib/client-access";
import { ensureClientEngagementDatabase } from "../../../../lib/client-engagement-store";
import { getPrivateFile } from "../../../../lib/file-storage";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request, context: {params: Promise<{clientId: string}>}) {
  const headers = {"Cache-Control":"private, no-store", "Vary":"Cookie"};
  try {
    const authError = await requireAuth(request);
    if (authError) return authError;
    const session = await getSession(request);
    if (!session) return Response.json({error:"Authentication required."},{status:401,headers});
    const {clientId} = await context.params;
    if (!/^\d+$/.test(clientId) || !Number.isSafeInteger(Number(clientId)) || Number(clientId)<1) return Response.json({error:"Invalid client."},{status:400,headers});
    const allowed = session.clientId !== null
      ? session.clientId === Number(clientId) && clientAccess(session.roleLabel).invoices
      : canAccess(session.permissions,"clients",session.isAdmin) || canAccess(session.permissions,"finance",session.isAdmin);
    if (!allowed) return Response.json({error:"Access denied."},{status:403,headers});
    await ensureClientEngagementDatabase();
    const client = await database.prepare("SELECT contract_key,contract_name,contract_type FROM clients WHERE id=?").bind(Number(clientId)).first<{contract_key:string;contract_name:string;contract_type:string}>();
    if (!client?.contract_key) return Response.json({error:"Contract not found."},{status:404,headers});
    const file = await getPrivateFile(client.contract_key);
    if (!file) return Response.json({error:"Contract not found."},{status:404,headers});
    return new Response(file.stream,{headers:{...headers,"Content-Type":client.contract_type || file.contentType,
      "Content-Disposition":`inline; filename="contract"; filename*=UTF-8''${encodeURIComponent(client.contract_name)}`,
      "X-Content-Type-Options":"nosniff","Content-Security-Policy":"sandbox"}});
  } catch {
    return Response.json({error:"Unable to load the contract."},{status:500,headers});
  }
}

import { requirePermission } from "../../lib/auth-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Retired pending the replacement finance module. Historical records are retained.
async function retired(request: Request) {
  const authError = await requirePermission(request, "clients");
  if (authError) return authError;
  return Response.json({error:"The finance module has been removed pending its redesign.",code:"FINANCE_RETIRED"},{status:410});
}
export const GET = retired;
export const POST = retired;

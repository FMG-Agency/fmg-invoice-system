import { z } from "zod";
import { getSession, requirePermission } from "../../lib/auth-server";
import { isPortalPlanner } from "../../lib/client-portal";
import { database } from "../../lib/database";
import { canCreateTasks } from "../../lib/tasks";
import { ensureTaskTimingPresets, getTaskTimingPresets } from "../../lib/task-timing-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const preset = z.object({
  name: z.string().trim().min(1).max(80),
  durationMinutes: z.number().int().min(1).max(43200),
});
const payloadSchema = z.discriminatedUnion("action", [
  preset.extend({ action: z.literal("create") }),
  preset.extend({ action: z.literal("update"), id: z.number().int().positive() }),
]);
const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };

function errorResponse(error: unknown) {
  if (error instanceof z.ZodError) return Response.json({ error: error.issues[0]?.message || "Invalid task type." }, { status: 400, headers });
  if (/unique constraint/i.test(String(error))) return Response.json({ error: "A task type with this name already exists." }, { status: 409, headers });
  return Response.json({ error: "Could not save task timing settings. Please try again." }, { status: 500, headers });
}

export async function GET(request: Request) {
  try {
    const authError = await requirePermission(request, "tasks");
    if (authError) return authError;
    const session = await getSession(request);
    if (!session) return Response.json({ error: "Authentication required." }, { status: 401, headers });
    if (session.clientId != null || (!canCreateTasks(session) && !await isPortalPlanner(session))) {
      return Response.json({ error: "Task assignment access required." }, { status: 403, headers });
    }
    return Response.json({ presets: await getTaskTimingPresets(), canManage: session.isAdmin && !session.preview }, { headers });
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(request.url).origin) return Response.json({ error: "Invalid request origin." }, { status: 403, headers });
    const session = await getSession(request);
    if (!session) return Response.json({ error: "Authentication required." }, { status: 401, headers });
    if (!session.isAdmin || session.clientId != null || session.preview) return Response.json({ error: "Only administrators can manage task types and durations." }, { status: 403, headers });
    const payload = payloadSchema.parse(await request.json());
    await ensureTaskTimingPresets();
    if (payload.action === "create") {
      await database.prepare("INSERT INTO task_timing_presets(name,duration_minutes,created_by,updated_by) VALUES(?,?,?,?)")
        .bind(payload.name, payload.durationMinutes, session.userId, session.userId).run();
    } else {
      const changed = await database.prepare("UPDATE task_timing_presets SET name=?,duration_minutes=?,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
        .bind(payload.name, payload.durationMinutes, session.userId, payload.id).run();
      if (!changed.meta.changes) return Response.json({ error: "Task type not found." }, { status: 404, headers });
    }
    return Response.json({ presets: await getTaskTimingPresets(), canManage: true }, { headers });
  } catch (error) { return errorResponse(error); }
}

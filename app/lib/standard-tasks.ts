import { database } from "./database";
import { administratorUserIds, notifyUsers } from "./notifications";
import { parseTaskTiming, taskDeadlineFromDuration } from "./task-timing";
import { TaskTimingError } from "./task-timing-server";

// Keep Cairo wall-clock time when moving a plan to a month of a different length.
function moveMonth(value: string, offset: number) {
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  const last = new Date(Date.UTC(year, month + offset, 0));
  last.setUTCDate(Math.min(day, last.getUTCDate()));
  return last.toISOString().slice(0, 10) + value.slice(10);
}

export async function prepareStandardMonth(calendar: string) {
  const [year, month] = calendar.split("-").map(Number);
  const monthIndex = year * 12 + month;
  const rows = await database.prepare(`SELECT t.id,t.plan_slot,t.start_at,t.deadline_at,t.timing_json,
      COALESCE(NULLIF(c.company_name,''),c.name) AS client
    FROM agency_tasks t JOIN clients c ON c.id=CAST(t.plan_slot AS INTEGER)
    JOIN auth_users u ON u.id=t.assigned_user_id
    WHERE t.plan_slot<>'' AND t.plan_generated='' AND c.lifecycle_status='active' AND u.active=1
      AND NOT EXISTS (SELECT 1 FROM agency_tasks instance WHERE instance.plan_slot=c.id||'/'||?||'/'||?||'/'||substr(t.plan_slot,-1))`)
    .bind(year,month).all<{id:number;plan_slot:string;start_at:string;deadline_at:string;timing_json:string;client:string}>();
  const templates = new Map<string,{source:typeof rows.results[number];offset:number}>();
  for (const source of rows.results) {
    const [client, sourceYear, sourceMonth, part] = source.plan_slot.split("/").map(Number);
    const offset = monthIndex - (sourceYear * 12 + sourceMonth);
    const slot = [client,year,month,part].join("/");
    if (offset > 0 && offset < (templates.get(slot)?.offset ?? Infinity)) templates.set(slot,{source,offset});
  }
  const inserts = Array.from(templates, ([slot,{source,offset}]) => {
    const start = moveMonth(source.start_at,offset);
    let deadline = moveMonth(source.deadline_at,offset);
    const timing = parseTaskTiming(source.timing_json);
    if (timing.mode === "duration" && timing.durationMinutes !== null) {
      deadline = taskDeadlineFromDuration(start,timing.durationMinutes);
      if (!deadline) throw new TaskTimingError("A recurring task needs a valid Cairo start time before its deadline can be calculated.");
    } else if (deadline <= start) {
      const duration = Date.parse(source.deadline_at+"Z") - Date.parse(source.start_at+"Z");
      deadline = new Date(Date.parse(start+"Z")+duration).toISOString().slice(0,16);
    }
    return database.prepare(`INSERT INTO agency_tasks(review_required,plan_slot,plan_generated,title,start_at,deadline_at,
      assigned_user_id,assigned_user_name,assigned_user_role,created_by_user_id,created_by_name,created_by_role,details,brief,task_notes,grid_notes,references_json,grid_cells_json,grid_post_notes_json,assigned_users_json,individual_tracking,timing_json)
      SELECT '1',?,'1',?,?,?,assigned_user_id,assigned_user_name,assigned_user_role,created_by_user_id,created_by_name,created_by_role,details,brief,task_notes,grid_notes,references_json,grid_cells_json,grid_post_notes_json,assigned_users_json,'1',timing_json
      FROM agency_tasks WHERE id=? AND NOT EXISTS (SELECT 1 FROM skipped_plan_months WHERE slot=?) ON CONFLICT(plan_slot) WHERE plan_slot<>'' DO NOTHING
      RETURNING id,title,deadline_at,assigned_user_id,assigned_users_json`)
      .bind(slot,source.client+" · "+month+"/"+year+" content plan · Part "+slot.slice(-1),start,deadline,source.id,slot);
  });
  if (!inserts.length) return;
  const administrators = await administratorUserIds();
  const created = await database.batch(inserts);
  // RETURNING only includes rows inserted by this call, so concurrent calendar
  // loads and repeated visits cannot send duplicate assignment notifications.
  // Dispatch separate tasks together: a slow device must not delay another
  // task's inbox notification until its push request finishes.
  await Promise.all(created.map(async result => {
    const task = result.rows[0];
    if (!task) return;
    const team = JSON.parse(String(task.assigned_users_json || "[]")) as { id: number }[];
    await notifyUsers([Number(task.assigned_user_id), ...team.map(person => Number(person.id)), ...administrators], {
      type: "task_assigned",
      title: "Monthly plan assigned",
      message: String(task.title) + " · Due " + String(task.deadline_at).replace("T", " "),
      targetView: "standard-tasks",
      entityId: Number(task.id),
    });
  }));
}

import { database } from "./database";
import {
  DEFAULT_TASK_PRESETS,
  emptyTaskTiming,
  parseTaskTiming,
  taskDeadlineFromDuration,
  type TaskTiming,
  type TaskTimingPreset,
} from "./task-timing";

export class TaskTimingError extends Error {}
export class TaskTimingPermissionError extends TaskTimingError {}

let presetsReady: Promise<void> | null = null;

export async function ensureTaskTimingPresets() {
  presetsReady ??= (async () => {
    await database.prepare(`CREATE TABLE IF NOT EXISTS task_timing_presets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      default_key TEXT UNIQUE,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      duration_minutes INTEGER NOT NULL CHECK(duration_minutes BETWEEN 1 AND 43200),
      created_by INTEGER,
      updated_by INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`).run();
    // The immutable key prevents renamed defaults from being re-created.
    await database.batch(DEFAULT_TASK_PRESETS.map((preset, index) => database.prepare(
      "INSERT INTO task_timing_presets(default_key,name,duration_minutes) VALUES(?,?,?) ON CONFLICT(default_key) DO NOTHING",
    ).bind(`initial-${index + 1}`, preset.name, preset.durationMinutes)));
  })();
  try { await presetsReady; }
  catch (error) { presetsReady = null; throw error; }
}

export async function getTaskTimingPresets(): Promise<TaskTimingPreset[]> {
  await ensureTaskTimingPresets();
  const rows = await database.prepare("SELECT id,name,duration_minutes AS durationMinutes FROM task_timing_presets ORDER BY id").all<TaskTimingPreset>();
  return rows.results;
}

/** Resolve names and durations on the server; a client cannot redefine a preset. */
export async function resolveTaskSchedule(
  startAt: string,
  deadlineAt: string,
  input: TaskTiming | undefined,
  existing?: { timingJson: unknown; startAt: string; deadlineAt: string },
  permissions: { canEditPresetTiming: boolean } = { canEditPresetTiming: false },
): Promise<{ timing: TaskTiming; deadlineAt: string }> {
  const previous = parseTaskTiming(existing?.timingJson);
  // Manual is a task with no saved type, not a client-supplied mode flag.
  // A saved type remains protected after an administrator overrides its deadline.
  if (!permissions.canEditPresetTiming && existing && previous.presetId !== null) {
    const scheduleUnchanged = startAt === existing.startAt && deadlineAt === existing.deadlineAt;
    const timingUnchanged = input === undefined || (
      input.presetId === previous.presetId && input.mode === previous.mode
      && input.durationMinutes === previous.durationMinutes && input.presetName === previous.presetName
    );
    if (!scheduleUnchanged || !timingUnchanged) {
      throw new TaskTimingPermissionError("Only an administrator or Sub Admin can change the timing or type of this scheduled task. Manual tasks can be adjusted by their sender.");
    }
    return { timing: previous, deadlineAt: existing.deadlineAt };
  }
  if (!permissions.canEditPresetTiming && input?.presetId != null && input.mode !== "duration") {
    throw new TaskTimingPermissionError("Only an administrator or Sub Admin can override a saved task duration. Choose Manual for a custom deadline.");
  }
  if (input === undefined) {
    // Old clients still own their explicit deadline and can safely edit old tasks.
    const scheduleUnchanged = existing && startAt === existing.startAt && deadlineAt === existing.deadlineAt;
    const timing = existing ? { ...previous, mode: scheduleUnchanged ? previous.mode : "manual" as const } : emptyTaskTiming();
    return { timing, deadlineAt };
  }

  let timing = emptyTaskTiming();
  if (input.presetId !== null) {
    const preset = (await getTaskTimingPresets()).find(item => item.id === input.presetId);
    if (!preset) throw new TaskTimingError("Choose an available task type.");
    const unchangedSnapshot = previous.presetId === preset.id
      && previous.durationMinutes !== null
      && input.durationMinutes === previous.durationMinutes;
    timing = {
      mode: input.mode,
      presetId: preset.id,
      presetName: unchangedSnapshot ? previous.presetName : preset.name,
      durationMinutes: unchangedSnapshot ? previous.durationMinutes : preset.durationMinutes,
    };
  } else if (input.mode === "duration") {
    throw new TaskTimingError("Choose a task type to calculate its deadline.");
  }

  if (timing.mode === "duration") {
    const calculated = taskDeadlineFromDuration(startAt, timing.durationMinutes!);
    if (!calculated) throw new TaskTimingError("Choose a valid Cairo start time and task duration.");
    return { timing, deadlineAt: calculated };
  }
  return { timing, deadlineAt };
}

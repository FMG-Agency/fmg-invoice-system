export type TaskTimingPreset = { id: number; name: string; durationMinutes: number };

export type TaskTiming = {
  mode: "manual" | "duration";
  presetId: number | null;
  presetName: string;
  durationMinutes: number | null;
};

export const DEFAULT_TASK_PRESETS = [
  { name: "Plan", durationMinutes: 480 },
  { name: "Editing", durationMinutes: 120 },
  { name: "Design", durationMinutes: 180 },
  { name: "Video Edit", durationMinutes: 360 },
] as const;

export const MAX_TASK_DURATION_MINUTES = 30 * 24 * 60;

export function emptyTaskTiming(): TaskTiming {
  return { mode: "manual", presetId: null, presetName: "", durationMinutes: null };
}

export function parseTaskTiming(value: unknown): TaskTiming {
  try {
    const item = typeof value === "string" ? JSON.parse(value) : value;
    if (!item || typeof item !== "object" || Array.isArray(item)) return emptyTaskTiming();
    const durationMinutes = Number.isInteger(item.durationMinutes) && item.durationMinutes > 0 && item.durationMinutes <= MAX_TASK_DURATION_MINUTES ? item.durationMinutes : null;
    const presetId = Number.isInteger(item.presetId) && item.presetId > 0 ? item.presetId : null;
    return {
      mode: item.mode === "duration" && durationMinutes && presetId ? "duration" : "manual",
      presetId,
      presetName: typeof item.presetName === "string" ? item.presetName.slice(0, 80) : "",
      durationMinutes,
    };
  } catch {
    return emptyTaskTiming();
  }
}

const cairoFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function cairoMinute(timestamp: number) {
  const p = Object.fromEntries(cairoFormatter.formatToParts(timestamp).map(part => [part.type, part.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

// Resolve Cairo wall-clock input independently of the user's device timezone.
// The earlier instant is used when the clock repeats at the end of DST.
function cairoMinuteEpoch(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(value)) return NaN;
  const guess = Date.parse(value + ":00Z");
  if (!Number.isFinite(guess) || new Date(guess).toISOString().slice(0, 16) !== value) return NaN;
  const candidates = [-36, 0, 36].map(hours => {
    const probe = guess + hours * 3_600_000;
    const offset = Date.parse(cairoMinute(probe) + ":00Z") - probe;
    return guess - offset;
  }).filter(timestamp => cairoMinute(timestamp) === value);
  return candidates.length ? Math.min(...candidates) : NaN;
}

/** Add elapsed minutes in Cairo, including midnight, month changes and DST. */
export function taskDeadlineFromDuration(startAt: string, durationMinutes: number): string {
  if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > MAX_TASK_DURATION_MINUTES) return "";
  const start = cairoMinuteEpoch(startAt);
  if (!Number.isFinite(start)) return "";
  const end = start + durationMinutes * 60_000;
  const deadline = cairoMinute(end);
  // A datetime-local value cannot identify the second instance of a repeated
  // hour. Require an explicit schedule instead of silently saving a wrong time.
  return cairoMinuteEpoch(deadline) === end ? deadline : "";
}

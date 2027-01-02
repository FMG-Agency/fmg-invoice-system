import type { AgencyTask, TasksState } from "../types";
import { matchesFilter } from "./filters";

export type TaskListScope = "mine" | "created" | "all";
export type TaskListStatus = "all" | "assigned" | "review" | "submitted" | "account_review" | "admin_review";
export type TaskListOptions = {
  userId: number;
  scope: TaskListScope;
  status: TaskListStatus | readonly TaskListStatus[];
  kind: "all" | "regular" | "plans" | readonly ("regular" | "plans")[];
  order: "asc" | "desc";
  date?: { month: string; day: string };
  personalStatus?: boolean;
};

export function defaultTaskListScope(role: TasksState["role"]): TaskListScope {
  if (role === "member") return "mine";
  if (role === "account_manager") return "created";
  return "all";
}

/** A teammate's delivery completes their part without completing everyone else's. */
export function personalTask(task: AgencyTask, userId: number): AgencyTask {
  const delivery = task.submissions.find((item) => item.userId === userId);
  return delivery ? {
    ...task,
    status: task.reviewRequired && task.status !== "submitted" ? "review" : "submitted",
    submittedAt: delivery.submittedAt,
    lateMinutes: delivery.lateMinutes,
    liveLateMinutes: delivery.lateMinutes,
  } : task;
}

function creationTime(value: string): number {
  // SQLite and ISO creation timestamps use different separators. Treat timestamps
  // without an offset consistently so browser locale cannot change their order.
  const normalized = value.trim().replace(/^(\d{4}-\d{2}-\d{2})\s+/, "$1T");
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized);
  return Date.parse(zoned ? normalized : `${normalized}Z`);
}

const cairoDateFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit",
});

/** Calendar day in the agency timezone, including Cairo's daylight-saving time. */
export function cairoTaskToday(now: Date = new Date()): string {
  if (!Number.isFinite(now.getTime())) return "";
  const parts = cairoDateFormatter.formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** Assignment filters use creation time, never the task start or deadline. */
export function taskAssignmentDate(createdAt: string): string {
  return cairoTaskToday(new Date(creationTime(createdAt)));
}

function matchesStatus(task: AgencyTask, status: TaskListStatus): boolean {
  if (status === "all") return true;
  if (status === "account_review") return task.status === "review" && !task.creatorApproval;
  if (status === "admin_review") return task.status === "review" && Boolean(task.creatorApproval);
  return task.status === status;
}

/** Filters the already-authorized API result; ownership and status stay separate. */
export function selectTaskList(tasks: readonly AgencyTask[], options: TaskListOptions): AgencyTask[] {
  const { userId, scope, status, kind, order, date } = options;
  const statuses = typeof status === "string" ? [status] : status;
  const kinds = typeof kind === "string" ? (kind === "all" ? [] : [kind]) : kind;
  return tasks.filter((task) => {
    if (scope === "mine" && !task.assignedUsers.some((assignee) => assignee.id === userId)) return false;
    if (scope === "created" && task.createdByUserId !== userId) return false;
    if (!matchesFilter(kinds, task.planTask ? "plans" : "regular")) return false;
    if (date && (date.month || date.day)) {
      const assignedDate = taskAssignmentDate(task.createdAt);
      if (!assignedDate || date.month && !assignedDate.startsWith(`${date.month}-`) || date.day && assignedDate !== date.day) return false;
    }
    return statuses.length === 0 || statuses.some(value => matchesStatus(scope === "mine" || options.personalStatus ? personalTask(task, userId) : task, value));
  }).sort((a, b) => {
    const comparison = (creationTime(a.createdAt) || 0) - (creationTime(b.createdAt) || 0) || a.id - b.id;
    return order === "desc" ? -comparison : comparison;
  });
}

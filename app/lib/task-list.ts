import type { AgencyTask, TasksState } from "../types";

export type TaskListScope = "mine" | "created" | "all";
export type TaskListStatus = "all" | "assigned" | "review" | "submitted" | "account_review" | "admin_review";
export type TaskListOptions = {
  userId: number;
  scope: TaskListScope;
  status: TaskListStatus;
  kind: "all" | "regular" | "plans";
  order: "asc" | "desc";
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
  const parsed = Date.parse(zoned ? normalized : `${normalized}Z`);
  return Number.isFinite(parsed) ? parsed : 0;
}

function matchesStatus(task: AgencyTask, status: TaskListStatus): boolean {
  if (status === "all") return true;
  if (status === "account_review") return task.status === "review" && !task.creatorApproval;
  if (status === "admin_review") return task.status === "review" && Boolean(task.creatorApproval);
  return task.status === status;
}

/** Filters the already-authorized API result; ownership and status stay separate. */
export function selectTaskList(tasks: readonly AgencyTask[], options: TaskListOptions): AgencyTask[] {
  const { userId, scope, status, kind, order } = options;
  return tasks.filter((task) => {
    if (scope === "mine" && !task.assignedUsers.some((assignee) => assignee.id === userId)) return false;
    if (scope === "created" && task.createdByUserId !== userId) return false;
    if (kind === "plans" && !task.planTask || kind === "regular" && task.planTask) return false;
    return matchesStatus(scope === "mine" ? personalTask(task, userId) : task, status);
  }).sort((a, b) => {
    const comparison = creationTime(a.createdAt) - creationTime(b.createdAt) || a.id - b.id;
    return order === "desc" ? -comparison : comparison;
  });
}

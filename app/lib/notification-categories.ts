import type { SystemNotification } from "../types";

export const notificationCategories = [
  { id: "tasks", label: "Tasks", description: "Task assignments, reviews and reminders" },
  { id: "work-orders", label: "Work Orders", description: "Work-order creation, changes and approvals" },
  { id: "requests", label: "Requests", description: "Employee requests and review decisions" },
  { id: "documents", label: "Doc", description: "Invoices and quotations" },
  { id: "other", label: "Other", description: "Client and device updates" },
] as const;

export type NotificationCategory = (typeof notificationCategories)[number]["id"];

export function getNotificationCategory(notification: Pick<SystemNotification, "type" | "targetView">): NotificationCategory {
  const { type } = notification;
  const target: string = notification.targetView;
  if (type.startsWith("document_") || type.startsWith("invoice_") || type.startsWith("quotation_") || target === "invoice" || target === "quotation") return "documents";
  if (type.startsWith("task_") || type.startsWith("standard_task_") || target === "tasks" || target === "standard-tasks") return "tasks";
  if (type.startsWith("work_order_") || target === "work-order") return "work-orders";
  if (type.startsWith("employee_request_") || target === "requests") return "requests";
  return "other";
}

import type { z } from "zod";
import type { CronDefinition, TaskDefinition } from "./define";
import { attendanceTasks, attendanceCron } from "../modules/attendance/tasks";
import { maintenanceTasks, maintenanceCron } from "./maintenance";
import { emailTasks, emailCron } from "../email/tasks";
import { webhookTasks, webhookCron } from "../modules/webhooks/tasks";
import { mailingTasks, mailingCron } from "../modules/mailings/tasks";
import { eventTasks, eventCron } from "../modules/events/tasks";
import { segmentTasks, segmentCron } from "../modules/segments/tasks";
import { auditTasks, auditCron } from "../modules/audit/tasks";
import { notificationTasks, notificationCron } from "../modules/notifications/tasks";

/**
 * Every background task and schedule. Each module exports its tasks from its
 * own `tasks.ts`; add new modules here.
 */
export const TASKS = [
  ...maintenanceTasks,
  ...attendanceTasks,
  ...emailTasks,
  ...webhookTasks,
  ...mailingTasks,
  ...eventTasks,
  ...segmentTasks,
  ...auditTasks,
  ...notificationTasks,
] as const;

export const CRON: CronDefinition[] = [
  ...maintenanceCron,
  ...attendanceCron,
  ...emailCron,
  ...webhookCron,
  ...mailingCron,
  ...eventCron,
  ...segmentCron,
  ...auditCron,
  ...notificationCron,
];

type AnyTask = (typeof TASKS)[number];
export type TaskName = AnyTask["name"];
export type TaskPayload<N extends TaskName> =
  Extract<AnyTask, { name: N }> extends TaskDefinition<infer S> ? z.input<S> : never;

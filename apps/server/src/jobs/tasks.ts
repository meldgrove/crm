import { pulse } from "../modules/status/tasks";
import { eventMailTask } from "../modules/events/tasks";
import { reminderTask } from "../modules/follow-ups/tasks";
import { hubSpotTasks } from "../modules/hubspot/tasks";
import { privacyTasks, privacyCron } from "../modules/privacy/tasks";
import type { z } from "zod";
import type { CronDefinition, TaskDefinition } from "./define";
import { attendanceTasks, attendanceCron } from "../modules/attendance/tasks";
import { maintenanceTasks, maintenanceCron } from "./maintenance";
import { emailTasks, emailCron } from "../email/tasks";
import { webhookTasks, webhookCron } from "../modules/webhooks/tasks";
import { mailingTasks, mailingCron } from "../modules/mailings/tasks";
import { segmentTasks, segmentCron } from "../modules/segments/tasks";
import { auditTasks, auditCron } from "../modules/audit/tasks";
import { notificationTasks, notificationCron } from "../modules/notifications/tasks";

/**
 * Every background task and schedule. Each module exports its tasks from its
 * own `tasks.ts`; add new modules here.
 */
export const TASKS = [
  pulse,
  reminderTask,
  eventMailTask,
  ...maintenanceTasks,
  ...attendanceTasks,
  ...hubSpotTasks,
  ...emailTasks,
  ...webhookTasks,
  ...mailingTasks,
  ...segmentTasks,
  ...auditTasks,
  ...privacyTasks,
  ...notificationTasks,
] as const;

export const CRON: CronDefinition[] = [
  { task: pulse.name, match: "* * * * *" },
  { task: reminderTask.name, match: "*/10 * * * *" },
  { task: eventMailTask.name, match: "* * * * *" },
  ...maintenanceCron,
  ...attendanceCron,
  ...emailCron,
  ...webhookCron,
  ...mailingCron,
  ...segmentCron,
  ...auditCron,
  ...privacyCron,
  ...notificationCron,
];

type AnyTask = (typeof TASKS)[number];
export type TaskName = AnyTask["name"];
export type TaskPayload<N extends TaskName> =
  Extract<AnyTask, { name: N }> extends TaskDefinition<infer S> ? z.input<S> : never;

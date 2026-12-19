import privacy from "./privacy/routes";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../http/env";
import setup from "./setup/routes";
import hub from "./hub/routes";
import hubspot from "./hubspot/routes";
import switcher from "./switcher/routes";
import me from "./me/routes";
import users from "./users/routes";
import teams from "./teams/routes";
import apiKeys from "./api-keys/routes";
import settings from "./settings/routes";
import audit from "./audit/routes";
import status from "./status/routes";
import updates from "./updates/routes";
import metadata from "./metadata/routes";
import views from "./views/routes";
import search from "./search/routes";
import sharing from "./sharing/routes";
import contacts from "./contacts/routes";
import organizations from "./organizations/routes";
import deals from "./deals/routes";
import attendance from "./attendance/routes";
import events from "./events/routes";
import activities from "./activities/routes";
import followUps from "./follow-ups/routes";
import appointments from "./appointments/routes";
import notifications from "./notifications/routes";
import segments from "./segments/routes";
import mailings from "./mailings/routes";
import emailTemplates from "./email-templates/routes";
import emailAccounts from "./email-accounts/routes";
import systemEmail from "./system-email/routes";
import emails from "./emails/routes";
import forms from "./forms/routes";
import imports from "./imports/routes";
import exports from "./exports/routes";
import webhooks from "./webhooks/routes";
import dashboard from "./dashboard/routes";

/**
 * Every REST module. Each module owns `src/modules/<name>/` with `routes.ts`
 * (OpenAPI routes, thin), `service.ts` (logic) and tests.
 */
export const API_MODULES: OpenAPIHono<AppEnv>[] = [
  setup,
  me,
  hub,
  hubspot,
  switcher,
  users,
  teams,
  apiKeys,
  settings,
  audit,
  status,
  updates,
  metadata,
  views,
  search,
  sharing,
  contacts,
  privacy,
  organizations,
  deals,
  attendance,
  events,
  activities,
  followUps,
  appointments,
  notifications,
  segments,
  mailings,
  emailTemplates,
  emailAccounts,
  systemEmail,
  emails,
  forms,
  imports,
  exports,
  webhooks,
  dashboard,
];

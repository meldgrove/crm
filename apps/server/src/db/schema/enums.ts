import { pgEnum } from "drizzle-orm/pg-core";
import { ROLES, TEAM_ROLES, ACCESS_LEVELS } from "@crm/shared/roles";
import { CUSTOM_FIELD_TYPES } from "@crm/shared/custom-fields";

export const userRole = pgEnum("user_role", ROLES);
export const teamRole = pgEnum("team_role", TEAM_ROLES);
export const accessLevel = pgEnum("access_level", ACCESS_LEVELS);
export const grantPrincipalType = pgEnum("grant_principal_type", ["user", "team", "api_key"]);
export const customFieldType = pgEnum("custom_field_type", CUSTOM_FIELD_TYPES);
export const emailStatus = pgEnum("contact_email_status", [
  "active",
  "unsubscribed",
  "bounced",
  "complained",
]);

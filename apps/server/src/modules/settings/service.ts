import { retentionKeys } from "@crm/shared/api/settings";
import sanitizeHtml from "sanitize-html";
import type { OrganizationSettings, SettingsResponse } from "@crm/shared/api/settings";
import { settings as settingsTable } from "../../db/schema";
import { audit, diff } from "../../core/audit";
import { requireAdminOrOperator, type AdminContext } from "../../core/context";
import { LIMITED_SPANS } from "../../core/sanitize";
import { getSettings, SETTINGS, type SettingKey } from "../../core/settings";
import { validationError } from "../../http/errors";
import { zodFieldErrors } from "../../http/openapi";

/** Settings whose change is a security event. */
const SECURITY_KEYS = new Set<string>(["requireTwoFactor", ...retentionKeys]);

/** HTML that emails may carry: formatting, links and images, no scripts or forms. */
export function sanitizeSignature(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: [
      "p",
      "br",
      "div",
      "span",
      "b",
      "strong",
      "i",
      "em",
      "u",
      "s",
      "small",
      "a",
      "img",
      "ul",
      "ol",
      "li",
      "hr",
      "table",
      "thead",
      "tbody",
      "tr",
      "td",
      "th",
    ],
    allowedAttributes: {
      a: ["href", "title", "target", "rel"],
      img: ["src", "alt", "width", "height"],
      td: ["colspan", "rowspan"],
      th: ["colspan", "rowspan"],
      "*": ["style"],
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowedSchemesByTag: { img: ["https", "data"] },
    allowedStyles: {
      "*": {
        color: [/^#[0-9a-f]{3,8}$/i, /^rgb\([\d\s,.%]+\)$/i, /^[a-z]+$/i],
        "background-color": [/^#[0-9a-f]{3,8}$/i, /^rgb\([\d\s,.%]+\)$/i, /^[a-z]+$/i],
        "font-size": [/^\d+(?:\.\d+)?(?:px|em|rem|%|pt)$/],
        "font-weight": [/^(?:normal|bold|\d{3})$/],
        "font-style": [/^(?:normal|italic)$/],
        "font-family": [/^[\w\s,"'-]+$/],
        "text-align": [/^(?:left|right|center|justify)$/],
        "text-decoration": [/^[a-z\s-]+$/],
        margin: [/^[\d\s.a-z%-]+$/i],
        padding: [/^[\d\s.a-z%-]+$/i],
        "line-height": [/^[\d.]+(?:px|em|rem|%)?$/],
        width: [/^\d+(?:px|%)$/],
        height: [/^\d+(?:px|%)$/],
      },
    },
    transformTags: {
      a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer" }),
      ...LIMITED_SPANS,
    },
  });
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function defaults(): Record<string, unknown> {
  return Object.fromEntries(Object.entries(SETTINGS).map(([key, definition]) => [key, definition.default()]));
}

export async function getOrganizationSettings(ctx: AdminContext): Promise<SettingsResponse> {
  requireAdminOrOperator(ctx);
  return { values: (await getSettings(ctx.db)) as OrganizationSettings, defaults: defaults() };
}

/**
 * Changes the given settings. Every key must exist in the catalog and every
 * value must pass its schema; otherwise nothing changes (422 per key).
 */
export async function updateOrganizationSettings(
  ctx: AdminContext,
  input: Record<string, unknown>,
): Promise<SettingsResponse> {
  const admin = requireAdminOrOperator(ctx);
  const fields: Record<string, string[]> = {};
  const values: Partial<Record<SettingKey, unknown>> = {};
  for (const [key, raw] of Object.entries(input)) {
    if (!Object.hasOwn(SETTINGS, key)) {
      fields[key] = ["Unknown setting"];
      continue;
    }
    const parsed = SETTINGS[key as SettingKey].schema.safeParse(raw);
    if (!parsed.success) {
      for (const [path, messages] of Object.entries(zodFieldErrors(parsed.error))) {
        fields[path === "_" ? key : `${key}.${path}`] = messages;
      }
      continue;
    }
    let value: unknown = parsed.data;
    if (key === "defaultTimeZone" && !isTimeZone(String(value))) {
      fields[key] = ["Choose a time zone from the list"];
      continue;
    }
    if (key === "emailSignatureHtml") value = sanitizeSignature(String(value));
    values[key as SettingKey] = value;
  }
  if (Object.keys(fields).length > 0) throw validationError(fields);

  await ctx.db.transaction(async (tx) => {
    const before = await getSettings(tx);
    const changes = diff(before, values);
    if (Object.keys(changes).length === 0) return;
    for (const key of Object.keys(changes)) {
      const value = values[key as SettingKey];
      await tx
        .insert(settingsTable)
        .values({ key, value, updatedBy: admin.id, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: settingsTable.key,
          set: { value, updatedBy: admin.id, updatedAt: new Date() },
        });
    }
    await audit(tx, ctx, {
      category: Object.keys(changes).some((key) => SECURITY_KEYS.has(key)) ? "security" : "record",
      action: "settings.updated",
      entityType: "settings",
      changes,
    });
  });
  return getOrganizationSettings(ctx);
}

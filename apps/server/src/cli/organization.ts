import { updateSettingsSchema } from "@crm/shared/api/settings";
import { parseInput } from "../http/openapi";
import { getOrganizationSettings, updateOrganizationSettings } from "../modules/settings/service";
import type { Setting } from "./settings";

/** `organization`: name, language, branding and sign-in rules (Settings, /api/v1/settings). */
export const organization: Setting = {
  name: "organization",
  label: "name, language, time zone, branding, signature (Settings)",
  list: false,
  async rows(ctx) {
    const { values, defaults } = await getOrganizationSettings(ctx);
    const changed = Object.entries(values).some(
      ([key, value]) => JSON.stringify(value) !== JSON.stringify(defaults[key]),
    );
    return [
      {
        name: "organization",
        state: changed ? "set" : "not set",
        hints: [
          values.organizationName,
          `language ${values.defaultLocale}`,
          `time zone ${values.defaultTimeZone}`,
          `currency ${values.defaultCurrency}`,
        ],
      },
    ];
  },
  show: (ctx) => getOrganizationSettings(ctx),
  async apply(ctx, body) {
    return { json: await updateOrganizationSettings(ctx, parseInput(updateSettingsSchema, body)) };
  },
};

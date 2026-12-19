import { MODULE_NAMES, moduleParams, moduleChange } from "@crm/shared/api/modules";
import { readModules, changeModule } from "../core/modules";
import { parseInput } from "../http/openapi";
import type { Setting } from "./settings";

export const modules: Setting = {
  name: "modules",
  label: "Events, Mailings, Automation and Deals",
  list: false,
  async rows(ctx) {
    const settings = await readModules(ctx.db);
    const off = MODULE_NAMES.filter((name) => !settings[name]);
    return [{ name: "modules", state: "set", hints: [off.length ? "off: " + off.join(", ") : "all on"] }];
  },
  show: (ctx) => readModules(ctx.db),
  async apply(ctx, body) {
    const { name, enabled } = parseInput(moduleChange.extend(moduleParams.shape), body);
    return { json: await changeModule(ctx, name, enabled) };
  },
};

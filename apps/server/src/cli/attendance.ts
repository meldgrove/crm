import { attendanceSettingSchema } from "@crm/shared/api/attendance";
import { parseInput } from "../http/openapi";
import { apply, settings } from "../modules/attendance/service";
import type { Setting } from "./settings";
export const attendance: Setting = {
  name: "attendance",
  label: "Event and Zoom Meetings attendance",
  list: false,
  async rows(ctx) {
    const { sources, occurrences } = await settings(ctx);
    return [
      {
        name: "attendance",
        state:
          sources.length === 0
            ? "not set"
            : sources.some((s) => s.issue) || occurrences.some((o) => o.issue)
              ? "incomplete"
              : "set",
        hints: sources.map((s) => s.provider),
      },
    ];
  },
  show: settings,
  async apply(ctx, body) {
    return { json: await apply(ctx, parseInput(attendanceSettingSchema, body)) };
  },
};

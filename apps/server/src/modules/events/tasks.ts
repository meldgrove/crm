import { z } from "zod";
import { moduleEnabled } from "../../core/modules";
import { defineTask } from "../../jobs/define";
import { deliverNext } from "./queue";

export const eventMailTask = defineTask("events.deliver", z.object({}), async () => {
  if (!(await moduleEnabled("events"))) return;
  for (let n = 0; n < 100; n++) if (!(await deliverNext())) break;
});

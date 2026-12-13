import { z } from "zod";
export const switchCommand = z.strictObject({ action: z.enum(["offer", "disconnect"]) });
export const switchStatus = z.object({
  applications: z.array(z.object({ id: z.string(), name: z.string(), origin: z.url() })),
});
export const pairSettings = z.object({
  peers: z.array(z.object({ id: z.string(), origin: z.url(), connected: z.boolean() })),
});
export const switchResult = z.object({
  action: z.enum(["offer", "disconnect"]),
  code: z.string().optional(),
});

import { z } from "zod";

export const switchNonce = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const request = { state: switchNonce, challenge: switchNonce };
export const switchRequest = z.strictObject(request);
export type SwitchRequest = z.infer<typeof switchRequest>;

export const switchCommand = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("start") }),
  z.strictObject({ action: z.literal("review"), ...request }),
  z.strictObject({ action: z.literal("decide"), ...request, approval: switchNonce, allow: z.boolean() }),
  z.strictObject({ action: z.literal("finish"), state: switchNonce, code: switchNonce }),
  z.strictObject({ action: z.literal("disconnect") }),
]);
export type SwitchCommand = z.infer<typeof switchCommand>;
export const switchResult = z.object({
  redirect: z.string().optional(),
  approval: switchNonce.optional(),
  origin: z.string().optional(),
});
export type SwitchResult = z.infer<typeof switchResult>;

export const switchStatus = z.object({
  configured: z.boolean(),
  connected: z.boolean(),
  sharing: z.boolean(),
  target: z.object({ id: z.enum(["crm", "hub"]), label: z.string(), href: z.string() }).nullable(),
});
export type SwitchStatus = z.infer<typeof switchStatus>;

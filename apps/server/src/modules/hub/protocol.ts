import { z } from "zod";

export const SCOPE = "contacts:lookup";
export const FOLLOW_UP_SCOPE = "follow-ups:manage";
export const COMBINED = SCOPE + " " + FOLLOW_UP_SCOPE;
export const callback = (hubOrigin: string) => hubOrigin + "/api/v1/connections/crm/callback";

const client = z.literal("meldgrove-hub");
export const authorization = z.strictObject({
  client_id: client,
  redirect_uri: z.string(),
  response_type: z.literal("code"),
  scope: z.enum([SCOPE, COMBINED]),
  state: z.string().regex(/^[A-Za-z0-9._~-]{16,512}$/),
  code_challenge_method: z.literal("S256"),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

export const tokenRequest = z.discriminatedUnion("grant_type", [
  z.strictObject({
    client_id: client,
    grant_type: z.literal("authorization_code"),
    code: z.string().min(1).max(200),
    redirect_uri: z.string(),
    code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  }),
  z.strictObject({
    client_id: client,
    grant_type: z.literal("refresh_token"),
    refresh_token: z.string().min(1).max(200),
  }),
]);
export type TokenRequest = z.infer<typeof tokenRequest>;

export const revocation = z.strictObject({
  client_id: client,
  token: z.string().min(1).max(200),
  token_type_hint: z.enum(["access_token", "refresh_token"]).optional(),
});

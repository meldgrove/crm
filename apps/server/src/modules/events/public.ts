import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { revision } from "@crm/shared/api/events";
import { config } from "../../config";
import { moduleEnabled } from "../../core/modules";
import { getPool } from "../../db/client";
import type { AppEnv } from "../../http/env";
import { badRequest, forbidden, notFound } from "../../http/errors";
import { rateLimit } from "../../http/rate-limit";
import { PUBLIC_BODY_LIMIT } from "../../public";
import { changeParticipant, confirmRegistration, register } from "./events";
import { guestPage } from "./service";

const router = new Hono<AppEnv>();
const tokenSchema = z.string().min(1).max(120);
const guestId = (token: string) => z.uuid().parse(token.split(".")[0]);
const body = (c: Context<AppEnv>) =>
  c.req.json<unknown>().catch(() => {
    throw badRequest("Invalid JSON");
  });

// Guest links use URL fragments. No staff session, API key or query string
// confers guest access and a simple GET never confirms or cancels a seat.
router.use(
  "*",
  bodyLimit({ maxSize: PUBLIC_BODY_LIMIT }),
  rateLimit("public:events", 120, 60),
  async (c, next) => {
    const origin = c.req.header("origin");
    if (
      origin &&
      origin !== new URL(config().publicUrl).origin &&
      origin !== new URL(config().APP_URL).origin
    )
      throw forbidden();
    if (c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
      throw badRequest("Send a JSON request.");
    if (!(await moduleEnabled("events"))) throw notFound();
    c.header("Cache-Control", "no-store");
    await next();
  },
);

router.post("/public/:id", async (c) => {
  const { token } = z.strictObject({ token: tokenSchema.optional() }).parse(await body(c));
  return c.json(await guestPage(z.uuid().parse(c.req.param("id")), token, config().ENCRYPTION_KEY));
});

router.post("/register/:id", rateLimit("public:event-registration", 30, 60), async (c) => {
  const result = await register(
    getPool(),
    z.uuid().parse(c.req.param("id")),
    await body(c),
    config().ENCRYPTION_KEY,
  );
  return c.json({ ok: true, ...result }, 202);
});

router.post("/confirm", async (c) => {
  const data = z.strictObject({ token: tokenSchema, revision: revision.optional() }).parse(await body(c));
  const state = await confirmRegistration(
    getPool(),
    guestId(data.token),
    data.token,
    config().ENCRYPTION_KEY,
    data.revision,
  );
  return c.json({ state });
});

router.post("/cancel", async (c) => {
  const { token } = z.strictObject({ token: tokenSchema }).parse(await body(c));
  await changeParticipant(getPool(), guestId(token), "cancel", { token, key: config().ENCRYPTION_KEY });
  return c.json({ ok: true });
});

export default router;

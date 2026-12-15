import { Hono } from "hono";
import { hasRequiredMigrations } from "../../db/migrate";
import type { AppEnv } from "../../http/env";

/** Liveness and readiness for container health checks (outside /api). */
const health = new Hono<AppEnv>();

health.get("/-/livez", (c) => c.json({ ok: true }));

health.get("/-/readyz", async (c) => {
  try {
    const ok = await hasRequiredMigrations();
    return c.json({ ok }, ok ? 200 : 503);
  } catch {
    return c.json({ ok: false }, 503);
  }
});

export default health;

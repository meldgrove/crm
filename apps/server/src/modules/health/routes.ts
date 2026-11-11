import { Hono } from "hono";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import type { AppEnv } from "../../http/env";

/** Liveness and readiness for container health checks (outside /api). */
const health = new Hono<AppEnv>();

health.get("/-/livez", (c) => c.json({ ok: true }));

health.get("/-/readyz", async (c) => {
  try {
    await getDb().execute(sql`select 1 from drizzle.__drizzle_migrations limit 1`);
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false }, 503);
  }
});

export default health;

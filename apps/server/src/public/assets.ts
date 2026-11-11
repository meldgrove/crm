import { Hono } from "hono";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { AppEnv } from "../http/env";
import { IS_BUNDLED, SERVER_ROOT } from "../paths";

// The build copies src/public/assets to dist/public-assets.
const ASSET_DIR =
  process.env.PUBLIC_ASSETS_DIR ??
  (IS_BUNDLED
    ? path.join(SERVER_ROOT, "dist", "public-assets")
    : path.join(SERVER_ROOT, "src", "public", "assets"));
const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

/** Static files of the public site (CSS, small scripts) from src/public/assets. */
export const publicAssets = new Hono<AppEnv>();

publicAssets.get("/public/assets/:file", async (c) => {
  const file = c.req.param("file");
  if (!/^[a-z0-9-]+\.(css|js)$/.test(file)) return c.notFound();
  try {
    const content = await readFile(path.join(ASSET_DIR, file));
    c.header("content-type", TYPES[path.extname(file)]!);
    c.header("cache-control", "public, max-age=3600");
    return c.body(content);
  } catch {
    return c.notFound();
  }
});

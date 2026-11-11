import { createRoute } from "@hono/zod-openapi";
import { authenticated, createRouter, errors } from "../../http/openapi";
import { ctx } from "../../http/context";
import { fullExport } from "./service";

/**
 * REST routes of the exports module, mounted under /api/v1. CSV exports of
 * one record type are `POST /<records>/export` in each record module.
 */
const router = createRouter();

router.openapi(
  createRoute({
    method: "post",
    path: "/exports/full",
    tags: ["Exports"],
    summary: "Download all data as one JSON document (administrators)",
    description:
      "Records, links, definitions, teams and users (without secrets), streamed from one consistent snapshot. Contains personal data. Audited.",
    security: authenticated,
    responses: {
      200: {
        description:
          "A JSON file (`application/json` attachment): `format`, `version`, `exportedAt`, `exportedBy`, `data` (one array per section) and `counts`.",
      },
      ...errors,
    },
  }),
  async (c) => {
    const file = await fullExport(ctx(c));
    return c.body(file.stream, 200, {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${file.filename}"`,
      "cache-control": "no-store",
    });
  },
);

export default router;

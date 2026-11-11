import { createRoute } from "@hono/zod-openapi";
import { idParamSchema, okSchema } from "@crm/shared/api/common";
import {
  createTeamSchema,
  setTeamMemberSchema,
  teamDetailSchema,
  teamListQuerySchema,
  teamListSchema,
  teamMemberParamSchema,
  updateTeamSchema,
} from "@crm/shared/api/teams";
import { createRouter, errors, json, jsonBody, authenticated, conflictResponse } from "../../http/openapi";
import { ctx } from "../../http/context";
import {
  createTeam,
  deleteTeam,
  getTeam,
  listTeams,
  removeTeamMember,
  setArchived,
  setTeamMember,
  updateTeam,
} from "./service";

/** REST routes of the teams module, mounted under /api/v1. */
const router = createRouter();
const tags = ["Teams"];

router.openapi(
  createRoute({
    method: "get",
    path: "/teams",
    tags,
    summary: "List teams",
    description: "Every signed-in person can list teams; API keys need the `metadata:read` scope.",
    security: authenticated,
    request: { query: teamListQuerySchema },
    responses: { 200: json(teamListSchema), ...errors },
  }),
  async (c) => c.json({ items: await listTeams(ctx(c), c.req.valid("query")) }, 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/teams",
    tags,
    summary: "Create a team (administrators)",
    security: authenticated,
    request: { body: jsonBody(createTeamSchema) },
    responses: { 200: json(teamDetailSchema), ...errors },
  }),
  async (c) => c.json(await createTeam(ctx(c), c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "get",
    path: "/teams/{id}",
    tags,
    summary: "A team with its members",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(teamDetailSchema), ...errors },
  }),
  async (c) => c.json(await getTeam(ctx(c), c.req.valid("param").id), 200),
);

router.openapi(
  createRoute({
    method: "patch",
    path: "/teams/{id}",
    tags,
    summary: "Rename a team or change its description or color (administrators)",
    security: authenticated,
    request: { params: idParamSchema, body: jsonBody(updateTeamSchema) },
    responses: { 200: json(teamDetailSchema), ...errors },
  }),
  async (c) => c.json(await updateTeam(ctx(c), c.req.valid("param").id, c.req.valid("json")), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/teams/{id}/archive",
    tags,
    summary: "Archive a team (administrators)",
    description: "Archived teams keep their records and history but grant no access.",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(teamDetailSchema), ...errors },
  }),
  async (c) => c.json(await setArchived(ctx(c), c.req.valid("param").id, true), 200),
);

router.openapi(
  createRoute({
    method: "post",
    path: "/teams/{id}/unarchive",
    tags,
    summary: "Unarchive a team (administrators)",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(teamDetailSchema), ...errors },
  }),
  async (c) => c.json(await setArchived(ctx(c), c.req.valid("param").id, false), 200),
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/teams/{id}",
    tags,
    summary: "Delete an unused team (administrators)",
    description: "Only teams no record, sharing grant or setting refers to. Archive the others.",
    security: authenticated,
    request: { params: idParamSchema },
    responses: { 200: json(okSchema), ...conflictResponse, ...errors },
  }),
  async (c) => {
    await deleteTeam(ctx(c), c.req.valid("param").id);
    return c.json({ ok: true as const }, 200);
  },
);

router.openapi(
  createRoute({
    method: "put",
    path: "/teams/{id}/members/{userId}",
    tags,
    summary: "Add a member or change their team role (administrators)",
    security: authenticated,
    request: { params: teamMemberParamSchema, body: jsonBody(setTeamMemberSchema) },
    responses: { 200: json(teamDetailSchema), ...conflictResponse, ...errors },
  }),
  async (c) => {
    const { id, userId } = c.req.valid("param");
    return c.json(await setTeamMember(ctx(c), id, userId, c.req.valid("json")), 200);
  },
);

router.openapi(
  createRoute({
    method: "delete",
    path: "/teams/{id}/members/{userId}",
    tags,
    summary: "Remove a member (administrators)",
    security: authenticated,
    request: { params: teamMemberParamSchema },
    responses: { 200: json(teamDetailSchema), ...errors },
  }),
  async (c) => {
    const { id, userId } = c.req.valid("param");
    return c.json(await removeTeamMember(ctx(c), id, userId), 200);
  },
);

export default router;

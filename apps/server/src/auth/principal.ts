import type { ApiScope, Role } from "@crm/shared/roles";
import type { Actor } from "@crm/shared/attribution";

/** A signed-in person. Team ids include only active (not archived) teams. */
export type UserPrincipal = {
  kind: "user";
  id: string;
  role: Role;
  name: string;
  email: string;
  teamIds: string[];
  /** Teams where the user is a lead. */
  leadTeamIds: string[];
  sessionId?: string;
  /** The active OIDC authorization source. Absent for legacy sessions. */
  oidc?: "local" | "groups";
  /**
   * Attribution of writes the person makes through another channel, e.g.
   * `{ kind: "import", id, label }` for records a CSV import creates. Access
   * checks still use the person.
   */
  via?: Actor;
};

/** An API key (REST API or MCP). API keys belong to no team. */
export type ApiKeyPrincipal = {
  kind: "api_key";
  id: string;
  role: Role;
  name: string;
  scopes: ApiScope[];
};

/** Background work acting on behalf of the system: full access. */
export type SystemPrincipal = {
  kind: "system";
  id: null;
  role: "admin";
  name: string;
};

export type Principal = UserPrincipal | ApiKeyPrincipal | SystemPrincipal;

const OPERATOR = Symbol("operator");

/**
 * Whoever runs the operator command (`cli …`) on the server, with an
 * administrator's rights over the settings pages. Only the command creates
 * one (src/cli): a request carries no symbol, so no route can stand for it.
 * Not a `Principal`: services that expect a `ServiceContext` never get one.
 */
export type OperatorPrincipal = {
  readonly [OPERATOR]: true;
  id: null;
  /** The command without its body, for the audit log, e.g. `cli settings apply system-email`. */
  readonly command: string;
};

/** The operator running `command`. Command line only. */
export function operator(command: string): OperatorPrincipal {
  return { [OPERATOR]: true, id: null, command };
}

export function isOperator(principal: unknown): principal is OperatorPrincipal {
  return typeof principal === "object" && principal !== null && OPERATOR in principal;
}

export function systemPrincipal(name = "System"): SystemPrincipal {
  return { kind: "system", id: null, role: "admin", name };
}

/** The attribution snapshot of a principal. */
export function actorOf(principal: Principal): Actor {
  switch (principal.kind) {
    case "user":
      return principal.via ?? { kind: "user", id: principal.id, label: principal.name };
    case "api_key":
      return { kind: "api_key", id: principal.id, label: principal.name };
    case "system":
      return { kind: "system", id: null, label: principal.name };
  }
}

/** Columns that record who created a record. */
export function createdByColumns(actor: Actor) {
  return {
    createdByKind: actor.kind,
    createdById: actor.id,
    createdByLabel: actor.label,
    updatedByKind: actor.kind,
    updatedById: actor.id,
    updatedByLabel: actor.label,
  };
}

/** Columns that record who last changed a record. */
export function updatedByColumns(actor: Actor) {
  return {
    updatedByKind: actor.kind,
    updatedById: actor.id,
    updatedByLabel: actor.label,
    updatedAt: new Date(),
  };
}

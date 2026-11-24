import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isOperator, operator } from "../auth/principal";
import { requireAdmin, requireAdminOrOperator, type AdminContext } from "../core/context";

const SRC = path.resolve(import.meta.dirname, "..");

const context = (principal: unknown) => ({ principal }) as AdminContext;

describe("the operator", () => {
  it("is created only by the command line, never by a route", () => {
    const callers = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      // A call, or an import of operator (also under another name).
      .filter((file) =>
        /\boperator\(|import\s*\{[^}]*\boperator\b[^}]*\}\s*from\s*"[^"]*auth\/principal"/.test(
          readFileSync(path.join(SRC, file), "utf8"),
        ),
      )
      .filter((file) => file !== path.join("auth", "principal.ts"));
    expect(callers.length).toBeGreaterThan(0);
    expect(
      callers.every((file) => file.startsWith(`cli${path.sep}`)),
      callers.join(),
    ).toBe(true);
  });

  it("does not survive JSON, so no request body can stand for it", () => {
    const real = operator("cli settings apply system-email");
    const copy: unknown = JSON.parse(JSON.stringify(real));
    expect(isOperator(real)).toBe(true);
    expect(isOperator(copy)).toBe(false);
    expect(requireAdminOrOperator(context(real))).toBe(real);
    expect(() => requireAdminOrOperator(context(copy))).toThrow("Only signed-in people can do this");
  });

  it("may only do what the settings pages do", () => {
    expect(() => requireAdmin(context(operator("cli settings list")) as never)).toThrow(
      "Only signed-in people can do this",
    );
  });

  it("gives API keys and other roles no way in", () => {
    for (const principal of [
      { kind: "api_key", id: "k", role: "admin", name: "Key", scopes: [] },
      { kind: "system", id: null, role: "admin", name: "System" },
      { kind: "user", id: "u", role: "manager", name: "U", email: "u@example.org", teamIds: [] },
      { kind: "operator", id: null, command: "cli settings list" },
    ]) {
      expect(() => requireAdminOrOperator(context(principal))).toThrow();
    }
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { DrizzleQueryError } from "drizzle-orm";
import pg from "pg";
import { logger } from "../logger";
import { runCli } from "./main";
import { organization } from "./organization";

const SECRET = "smtp-secret-query-parameter-3e8a";

async function list() {
  let stdout = "";
  let stderr = "";
  const code = await runCli(["settings", "list"], {
    readStdin: async () => "",
    out: (text) => void (stdout += text),
    err: (text) => void (stderr += text),
  });
  return { code, stdout, stderr };
}

afterEach(() => vi.restoreAllMocks());

describe("an unexpected error", () => {
  it("of the database prints the page's generic message, never the query's values", async () => {
    const logged = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    const cause = Object.assign(new pg.DatabaseError(`value "${SECRET}" is too long`, 0, "error"), {
      code: "22001",
    });
    for (const error of [new DrizzleQueryError("update settings set value = $1", [SECRET], cause), cause]) {
      vi.spyOn(organization, "rows").mockRejectedValue(error);
      expect(await list()).toEqual({
        code: 1,
        stdout: "",
        stderr: "Something went wrong. Try again. (database error 22001)\n",
      });
    }
    expect(logged).not.toHaveBeenCalled();
  });

  it("prints no text of its own", async () => {
    vi.spyOn(logger, "error").mockImplementation(() => undefined);
    vi.spyOn(organization, "rows").mockRejectedValue(new Error(SECRET));
    expect(await list()).toEqual({ code: 1, stdout: "", stderr: "Something went wrong. Try again.\n" });
  });
});

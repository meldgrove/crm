import { describe, expect, it } from "vitest";
import { serializeLogError } from "./logger";

describe("structured error logs", () => {
  it("keeps the type and frames while dropping error details and non-Error throws", () => {
    const error = Object.assign(
      new TypeError("internal data\nadditional internal data", { cause: new Error("nested data") }),
      { detail: "database data" },
    );
    expect(serializeLogError(error)).toMatchObject({
      type: "TypeError",
      message: "Error details omitted",
      stack: expect.stringContaining("at "),
    });
    expect(JSON.stringify(serializeLogError(error))).not.toContain(" data");
    expect(JSON.stringify(serializeLogError({ payload: "private" }))).not.toContain("private");
  });
});

import { expect, it } from "vitest";
import { isPermanentFailure } from "./handoff";

it("tells refusals for good from problems that may pass", () => {
  expect(isPermanentFailure({ responseCode: 550, code: "EENVELOPE" })).toBe(true);
  expect(isPermanentFailure({ responseCode: 451 })).toBe(false);
  expect(isPermanentFailure({ code: "ECONNECTION" })).toBe(false);
  expect(isPermanentFailure({ code: "EAUTH", responseCode: 535 })).toBe(false);
  expect(isPermanentFailure(new Error("socket hang up"))).toBe(false);
});

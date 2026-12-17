import { expect, it } from "vitest";
import { savedViewInputSchema } from "./views";

it("limits the settings of a saved view", () => {
  const view = { entityType: "contact", name: "Donors", filters: { connector: "and", groups: [] } };
  const accepts = (settings: Record<string, unknown>) =>
    savedViewInputSchema.safeParse({ ...view, columns: [], sort: null, settings }).success;
  expect(accepts({ density: "compact" })).toBe(true);
  expect(accepts({ density: "x".repeat(10_000) })).toBe(false);
});

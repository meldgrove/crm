import { describe, expect, it } from "vitest";
import { keyFromLabel, optionValueFromLabel, reorderedDisplayOrders } from "./api";

describe("keys from labels", () => {
  it("derives permanent keys and option values", () => {
    expect(keyFromLabel("Member since")).toBe("member_since");
    expect(keyFromLabel("Größe (cm)")).toBe("groesse_cm");
    expect(keyFromLabel("Café Owner")).toBe("cafe_owner");
    expect(keyFromLabel("2nd contact")).toBe("f_2nd_contact");
    expect(keyFromLabel("  ")).toBe("");
    expect(optionValueFromLabel("2026 Season")).toBe("2026_season");
  });
});

describe("reorderedDisplayOrders", () => {
  it("reuses the slots of the reordered fields", () => {
    const orders = reorderedDisplayOrders([
      { id: "c", displayOrder: 9 },
      { id: "a", displayOrder: 3 },
      { id: "b", displayOrder: 5 },
    ]);
    expect([...orders]).toEqual([
      ["c", 3],
      ["a", 5],
      ["b", 9],
    ]);
  });

  it("numbers from the lowest slot when slots repeat", () => {
    const orders = reorderedDisplayOrders([
      { id: "b", displayOrder: 0 },
      { id: "a", displayOrder: 0 },
    ]);
    expect([...orders]).toEqual([
      ["b", 0],
      ["a", 1],
    ]);
  });
});

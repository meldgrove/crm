import { describe, expect, it } from "vitest";
import { nextSearch } from "@/lib/records";
import { activeQuickFilter, dayIn, quickFilterSearch } from "./quick-filters";
import { meetingBody, meetingFormValues } from "./meeting-form";

const ME = "00000000-0000-4000-8000-0000000000a1";
const context = { userId: ME, today: "2030-05-04" };

describe("meeting quick filters", () => {
  it("round-trips every quick filter through the list search", () => {
    for (const filter of ["upcoming", "past", "mine", "all"] as const) {
      const search = nextSearch({ q: "board" }, quickFilterSearch(filter, context));
      expect(search.q).toBe("board");
      expect(activeQuickFilter(search, ME)).toBe(filter);
    }
  });

  it("sorts upcoming meetings soonest first and past ones latest first", () => {
    expect(quickFilterSearch("upcoming", context)).toMatchObject({ sort: "startAt", direction: "asc" });
    expect(quickFilterSearch("past", context)).toMatchObject({
      sort: "startAt",
      direction: "desc",
      filter: { groups: [{ rules: [{ field: "startAt", operator: "lt", value: "2030-05-04" }] }] },
    });
  });

  it("recognizes no quick filter in other filters and saved views", () => {
    const other = {
      filter: {
        connector: "and" as const,
        groups: [
          {
            connector: "and" as const,
            rules: [{ field: "location", operator: "contains" as const, value: "x" }],
          },
        ],
      },
    };
    expect(activeQuickFilter(other, ME)).toBeNull();
    expect(activeQuickFilter({ view: "00000000-0000-4000-8000-0000000000b1" }, ME)).toBeNull();
    const someoneElse = quickFilterSearch("mine", {
      ...context,
      userId: "00000000-0000-4000-8000-0000000000c1",
    });
    expect(activeQuickFilter(someoneElse, ME)).toBeNull();
  });

  it("finds today's date in a time zone", () => {
    const instant = new Date("2030-05-04T23:30:00Z");
    expect(dayIn("UTC", instant)).toBe("2030-05-04");
    expect(dayIn("Pacific/Auckland", instant)).toBe("2030-05-05");
    expect(dayIn("Not/AZone", instant)).toBe("2030-05-04");
  });
});

describe("meeting form body", () => {
  it("sends filled fields and links for a new meeting", () => {
    const values = {
      ...meetingFormValues(undefined, { contactId: ME }),
      title: "  Board ",
      location: " ",
      startAt: "2030-05-04T09:00:00.000Z",
      endAt: null,
    };
    expect(meetingBody(values)).toEqual({
      title: "Board",
      startAt: "2030-05-04T09:00:00.000Z",
      contactIds: [ME],
    });
  });

  it("sends only changed fields for an edit", () => {
    const initial = {
      ...meetingFormValues(),
      title: "Board",
      startAt: "2030-05-04T09:00:00.000Z",
      endAt: "2030-05-04T10:00:00.000Z",
      location: "Library",
    };
    expect(meetingBody({ ...initial, location: "" }, initial)).toEqual({ location: null });
    expect(meetingBody(initial, initial)).toEqual({});
  });
});

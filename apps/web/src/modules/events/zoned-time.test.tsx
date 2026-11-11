import { describe, expect, it } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { fromZonedInput, toZonedInput, ZonedDateTimeField } from "./zoned-time";
import { EventForm } from "./event-form";
import { EVENT_ID, testEvent } from "./test-fixtures";

const VIENNA = "Europe/Vienna";

describe("event times in the event's time zone", () => {
  it("converts wall-clock time in the zone, whatever the browser's zone", () => {
    expect(fromZonedInput("2027-06-12T14:00", VIENNA)).toEqual({ iso: "2027-06-12T12:00:00.000Z" });
    expect(fromZonedInput("2027-01-12T14:00", VIENNA)).toEqual({ iso: "2027-01-12T13:00:00.000Z" });
    expect(fromZonedInput("2027-06-12T14:00", "America/New_York")).toEqual({
      iso: "2027-06-12T18:00:00.000Z",
    });
    expect(toZonedInput("2027-06-12T12:00:00.000Z", VIENNA)).toBe("2027-06-12T14:00");
    expect(toZonedInput("2027-06-12T12:00:00.000Z", "Asia/Tokyo")).toBe("2027-06-12T21:00");
  });

  it("refuses a time skipped by the spring clock change and resolves the doubled autumn hour", () => {
    expect(fromZonedInput("2027-03-28T02:30", VIENNA)).toEqual({ error: "skipped" });
    const autumn = fromZonedInput("2027-10-31T02:30", VIENNA);
    expect(autumn).toHaveProperty("iso");
    const iso = (autumn as { iso: string }).iso;
    expect(["2027-10-31T00:30:00.000Z", "2027-10-31T01:30:00.000Z"]).toContain(iso);
    expect(toZonedInput(iso, VIENNA)).toBe("2027-10-31T02:30");
    expect(fromZonedInput("", VIENNA)).toEqual({ iso: null });
    expect(fromZonedInput("", VIENNA, true)).toEqual({ error: "missing" });
  });

  it("shows the zone and its offset at the chosen time", async () => {
    renderWithApp(
      <ZonedDateTimeField
        id="start"
        label="Starts"
        value="2027-01-12T14:00"
        timeZone={VIENNA}
        onChange={() => undefined}
      />,
    );
    expect(await screen.findByLabelText("Starts")).toHaveAttribute("type", "datetime-local");
    expect(screen.getByText("In Europe/Vienna (GMT+1).")).toBeInTheDocument();
  });

  it("saves edited times as instants in the event's zone and explains skipped times", async () => {
    const calls = stubApi({
      "GET /metadata/event/fields": () => ({ entityType: "event", fields: [], groups: [] }),
      [`PATCH /events/${EVENT_ID}`]: () => testEvent(),
    });
    const user = userEvent.setup();
    renderWithApp(<EventForm event={testEvent()} />);
    const start = await screen.findByLabelText(/^Starts/);
    expect(start).toHaveValue("2027-06-12T14:00");
    expect(screen.getAllByText("In Europe/Vienna (GMT+2).").length).toBeGreaterThan(0);

    await user.clear(start);
    await user.type(start, "2027-03-28T02:30");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/doesn't exist in Europe\/Vienna/)).toBeInTheDocument();
    expect(calls.some((call) => call.method === "PATCH")).toBe(false);

    await user.clear(start);
    await user.type(start, "2027-06-13T09:30");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    const patch = calls.find((call) => call.method === "PATCH")!;
    expect(patch.body).toEqual({ startAt: "2027-06-13T07:30:00.000Z", version: 3 });
  });
});

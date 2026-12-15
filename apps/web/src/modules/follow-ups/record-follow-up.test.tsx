import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { RecordFollowUp } from "./record-follow-up";
import { MyFollowUpsCard } from "./my-follow-ups";

afterEach(() => vi.unstubAllGlobals());

it("saves a date without a time, keeps failed input and completes the displayed revision", async () => {
  const user = userEvent.setup();
  const value = { action: "Call back", dueDate: "2027-03-28", remind: true };
  let saved = false;
  const calls = stubApi({
    "GET /follow-ups/deal/d": () => ({ followUp: saved ? { ...value, revision: "r" } : null }),
    "PUT /follow-ups/deal/d": () => {
      if (!saved) {
        saved = true;
        return new Response(null, { status: 409 });
      }
      return { ok: true };
    },
  });
  renderWithApp(<RecordFollowUp entityType="deal" entityId="d" canWrite owner="Alex" />);
  await user.click(await screen.findByText("Set next action"));
  await user.type(screen.getByLabelText("Next action"), value.action);
  fireEvent.change(screen.getByLabelText("Due date"), { target: { value: "0027-03-28" } });
  await user.click(screen.getByText("Save"));
  expect(await screen.findByText("Enter the year with four digits")).toBeInTheDocument();
  expect(calls).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Due date"), { target: { value: value.dueDate } });
  await user.click(screen.getByRole("switch"));
  await user.click(screen.getByText("Save"));
  await waitFor(() => expect(calls).toHaveLength(3));
  expect(calls[1]?.body).toEqual({ revision: null, value });
  expect(screen.getByLabelText("Next action")).toHaveValue(value.action);
  expect(await screen.findByRole("alert")).toHaveTextContent("cancel to see the latest version");
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  await user.click(screen.getByText("Cancel"));
  await user.click(await screen.findByText("Done"));
  expect(calls.findLast((call) => call.method === "PUT")?.body).toEqual({ revision: "r", value: null });
});

it("shows due and overdue items on Overview with links to their records", async () => {
  stubApi({
    "GET /follow-ups": () => ({
      today: "2027-03-28",
      items: ["27", "28", "29"].map((day) => ({
        revision: day,
        action: "Call " + day,
        label: "Garden",
        entityType: "organization",
        entityId: day,
        dueDate: "2027-03-" + day,
      })),
    }),
  });
  renderWithApp(<MyFollowUpsCard />);
  expect(await screen.findByRole("link", { name: /Call 27.*Overdue/ })).toHaveAttribute(
    "href",
    "/organizations/27",
  );
  expect(screen.getByRole("link", { name: /Call 28.*Today/ })).toBeVisible();
  expect(screen.queryByText("Call 29")).not.toBeInTheDocument();
  await userEvent.click(screen.getByText("Show all"));
  expect(screen.getByText("Call 29")).toBeVisible();
});

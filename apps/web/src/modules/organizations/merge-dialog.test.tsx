import { afterEach, expect, it, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { field, renderWithApp, stubApi } from "@/components/records/test-utils";
import { OrganizationMergeDialog } from "./merge-dialog";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("fills gaps, keeps conflicting values and resets field choices when switching records", async () => {
  const user = userEvent.setup();
  const a = { id: "a", name: "Club", phone: "123" };
  const b = { id: "b", name: "Group", phone: "456", website: "https://group.example.org" };
  stubApi({
    "GET /metadata/organization/fields": () => ({
      fields: [
        field({ key: "phone", kind: "phone", label: "Phone" }),
        field({ key: "website", kind: "url", label: "Website" }),
      ],
    }),
    "POST /organizations/merge/preview": ({ body }) => {
      const { targetId } = body as { targetId: string };
      return {
        revision: targetId,
        source: targetId === "a" ? b : a,
        target: targetId === "a" ? a : b,
        contacts: 0,
        children: 0,
        deals: 0,
        activities: 0,
      };
    },
  });
  renderWithApp(<OrganizationMergeDialog pair={{ sourceId: "b", targetId: "a" }} close={vi.fn()} />);
  expect(await screen.findByRole("radio", { name: "Website · Group" })).toBeChecked();
  expect(screen.getByRole("radio", { name: "Phone · Club" })).toBeChecked();
  await user.click(screen.getByRole("radio", { name: "Phone · Group" }));
  await user.click(screen.getByRole("button", { name: "Switch records" }));
  await screen.findByText("Keep Group");
  expect(screen.getByRole("radio", { name: "Phone · Group" })).toBeChecked();
});

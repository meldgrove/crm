import { afterEach, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp, stubApi, type ApiCall } from "@/components/records/test-utils";
import { ContactSegments } from "./contact-segments";

const CONTACT = "00000000-0000-4000-8000-0000000000c1";
const volunteers = {
  id: "00000000-0000-4000-8000-0000000000b1",
  name: "Volunteers",
  type: "static",
  access: "write",
};
const local = {
  id: "00000000-0000-4000-8000-0000000000b2",
  name: "Local",
  type: "dynamic",
  access: "manage",
};
const board = { id: "00000000-0000-4000-8000-0000000000b3", name: "Board", type: "static", access: "read" };
const members = `/contacts/${CONTACT}/segments`;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("links to both kinds and removes only writable static memberships", async () => {
  let items = [volunteers, local, board];
  const calls = stubApi({
    [`GET ${members}`]: () => ({ items, incomplete: true }),
    [`DELETE /segments/${volunteers.id}/members`]: () => {
      items = [local, board];
      return { changed: 1, skipped: [], memberCount: 0 };
    },
  });
  renderWithApp(<ContactSegments contactId={CONTACT} version={1} />);
  expect(await screen.findByRole("link", { name: "Local" })).toHaveAttribute("href", `/segments/${local.id}`);
  expect(screen.getByText("Dynamic")).toBeVisible();
  expect(screen.getByText(/Some dynamic segments/)).toBeVisible();
  expect(screen.getAllByRole("button", { name: /Remove contact/ })).toHaveLength(1);
  await userEvent.setup().click(screen.getByRole("button", { name: "Remove contact from “Volunteers”" }));
  await waitFor(() => expect(screen.queryByRole("link", { name: "Volunteers" })).not.toBeInTheDocument());
  expect(calls.find((call) => call.method === "DELETE")?.body).toEqual({ contactIds: [CONTACT] });
  expect(screen.getByRole("link", { name: "Board" })).toBeVisible();
});

it("searches writable static segments and omits groups the contact already belongs to", async () => {
  const target = { ...board, name: "Garden club", access: "manage" };
  let items = [volunteers];
  const calls = stubApi({
    [`GET ${members}`]: () => ({ items, incomplete: false }),
    "GET /segments": ({ url }: ApiCall) => ({
      items: url.searchParams.get("q") === "garden" ? [target] : [volunteers],
      total: 250,
    }),
    [`POST /segments/${target.id}/members`]: () => {
      items = [volunteers, target];
      return { changed: 1, skipped: [], memberCount: 1 };
    },
  });
  renderWithApp(<ContactSegments contactId={CONTACT} version={1} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Add to segment" }));
  await user.click(await screen.findByRole("combobox", { name: "Segment" }));
  expect(screen.queryByRole("option", { name: "Volunteers" })).not.toBeInTheDocument();
  await user.type(screen.getByPlaceholderText("Search segments…"), "garden");
  await user.click(await screen.findByRole("option", { name: "Garden club" }));
  await user.click(screen.getByRole("button", { name: "Add" }));
  expect(await screen.findByRole("link", { name: "Garden club" })).toBeVisible();
  const lookup = calls.find((call) => call.url.searchParams.get("q") === "garden");
  expect(lookup?.url.searchParams.get("minAccess")).toBe("write");
  expect(lookup?.url.searchParams.get("type")).toBe("static");
});

it("keeps a viewer's memberships read-only", async () => {
  stubApi({ [`GET ${members}`]: () => ({ items: [board], incomplete: false }) });
  renderWithApp(<ContactSegments contactId={CONTACT} version={1} />, { role: "viewer" });
  expect(await screen.findByRole("link", { name: "Board" })).toBeVisible();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

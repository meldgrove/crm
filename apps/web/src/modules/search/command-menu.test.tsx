import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { CommandMenu, groupResults } from "./command-menu";

const CONTACT = "66666666-6666-4666-8666-666666666666";
const ORGANIZATION = "77777777-7777-4777-8777-777777777777";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("groupResults", () => {
  it("groups by type in a fixed order", () => {
    const groups = groupResults([
      { type: "organization", id: ORGANIZATION, title: "Example Garden Club", subtitle: null },
      { type: "contact", id: CONTACT, title: "Ada Example", subtitle: "ada@example.org" },
    ]);
    expect(groups.map((group) => group.type)).toEqual(["contact", "organization"]);
  });
});

describe("CommandMenu", () => {
  it("opens with Ctrl+K, searches after two characters and lists pages", async () => {
    const calls = stubApi({
      "GET /search": () => ({
        results: [
          { type: "contact", id: CONTACT, title: "Ada Example", subtitle: "ada@example.org" },
          { type: "organization", id: ORGANIZATION, title: "Example Garden Club", subtitle: null },
        ],
      }),
    });
    const user = userEvent.setup();
    renderWithApp(<CommandMenu />);

    await screen.findByRole("button", { name: /Search/ });
    await user.keyboard("{Control>}k{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Search" });
    expect(within(dialog).getByRole("option", { name: "Contacts" })).toBeInTheDocument();

    await user.type(within(dialog).getByRole("combobox", { name: "Search" }), "e");
    expect(calls).toHaveLength(0);
    await user.type(within(dialog).getByRole("combobox", { name: "Search" }), "x");

    expect(await within(dialog).findByRole("option", { name: /Ada Example/ })).toBeInTheDocument();
    expect(within(dialog).getByRole("group", { name: "Contacts" })).toBeInTheDocument();
    expect(within(dialog).getByRole("group", { name: "Organizations" })).toBeInTheDocument();
    expect(calls[0]!.url.searchParams.get("q")).toBe("ex");

    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});

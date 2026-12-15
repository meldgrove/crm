import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { OrganizationContact, OrganizationContactList } from "@crm/shared/api/organizations";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { OrganizationContacts } from "./organization-contacts";
import { organizationInitials } from "./organization-page";
import { organizationKeys, websiteDomain, websiteHref } from "./api";

const ORG = "00000000-0000-4000-8000-0000000000aa";
const ADA = "00000000-0000-4000-8000-000000000001";
const BEN = "00000000-0000-4000-8000-000000000002";
const GRACE = "00000000-0000-4000-8000-000000000003";

function link(id: string, name: string, overrides: Partial<OrganizationContact> = {}): OrganizationContact {
  return {
    linkId: `10000000-0000-4000-8000-${id.slice(-12)}`,
    contact: { id, label: name },
    email: null,
    jobTitle: null,
    role: null,
    isPrimary: false,
    startDate: null,
    endDate: null,
    ...overrides,
  };
}

function list(items: OrganizationContact[], total = items.length): OrganizationContactList {
  return { items, total, page: 1, pageSize: 50 };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("OrganizationContacts", () => {
  it("lists linked contacts with role, dates and the primary badge", async () => {
    stubApi({
      [`GET /organizations/${ORG}/contacts`]: () =>
        list(
          [
            link(ADA, "Ada Example", { role: "Treasurer", isPrimary: true, startDate: "2024-03-01" }),
            link(BEN, "Ben Example", { jobTitle: "Gardener" }),
          ],
          120,
        ),
    });
    renderWithApp(<OrganizationContacts organizationId={ORG} canWrite={false} />);

    const ada = (await screen.findByRole("link", { name: "Ada Example" })).closest("li")!;
    expect(within(ada).getByText("Primary organization")).toBeInTheDocument();
    expect(within(ada).getByText("Treasurer · since 2024-03-01")).toBeInTheDocument();
    const ben = screen.getByRole("link", { name: "Ben Example" }).closest("li")!;
    expect(within(ben).queryByText("Primary organization")).not.toBeInTheDocument();
    expect(within(ben).getByText("Gardener")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ada Example" })).toHaveAttribute("href", `/contacts/${ADA}`);

    // More links than shown: the contact list filtered to this organization.
    const all = screen.getByRole("link", { name: "Show all 120 in the contact list" });
    const url = new URL(all.getAttribute("href")!, "http://localhost");
    expect(url.pathname).toBe("/contacts");
    expect(JSON.parse(url.searchParams.get("filter")!)).toEqual({
      connector: "and",
      groups: [{ connector: "and", rules: [{ field: "organizationId", operator: "in", value: [ORG] }] }],
    });

    // Read-only: no changes offered.
    expect(screen.queryByRole("button", { name: "Add contact" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Edit link/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Remove/ })).not.toBeInTheDocument();
  });

  it("adds a contact found by search and refreshes the list", async () => {
    const user = userEvent.setup();
    let linked = false;
    const calls = stubApi({
      [`GET /organizations/${ORG}/contacts`]: () =>
        list(
          linked
            ? [link(ADA, "Ada Example"), link(GRACE, "Grace Example", { role: "Chair", isPrimary: true })]
            : [link(ADA, "Ada Example")],
        ),
      "GET /search": () => ({
        results: [
          { type: "contact", id: ADA, title: "Ada Example", subtitle: null },
          { type: "contact", id: GRACE, title: "Grace Example", subtitle: "grace@example.org" },
        ],
      }),
      [`POST /organizations/${ORG}/contacts`]: () => {
        linked = true;
        return link(GRACE, "Grace Example", { role: "Chair", isPrimary: true });
      },
    });
    const { queryClient } = renderWithApp(<OrganizationContacts organizationId={ORG} canWrite />);
    const previous = organizationKeys.contacts("previous");
    queryClient.setQueryData(previous, list([link(GRACE, "Grace Example", { isPrimary: true })]));

    await user.click(await screen.findByRole("button", { name: "Add contact" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a contact" });
    await user.click(within(dialog).getByRole("combobox", { name: "Contact" }));
    await user.type(await screen.findByPlaceholderText("Search Contacts"), "exa");
    // Contacts already linked are not offered again.
    const option = await screen.findByRole("option", { name: /Grace Example/ });
    expect(screen.queryByRole("option", { name: /Ada Example/ })).not.toBeInTheDocument();
    await user.click(option);
    await user.type(within(dialog).getByLabelText("Role"), "Chair");
    await user.click(within(dialog).getByLabelText("This is the contact's primary organization"));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(queryClient.getQueryState(previous)?.isInvalidated).toBe(true);
    const post = calls.find((call) => call.method === "POST");
    expect(post?.body).toEqual({
      contactId: GRACE,
      role: "Chair",
      isPrimary: true,
      startDate: null,
      endDate: null,
    });
    expect(await screen.findByRole("link", { name: "Grace Example" })).toBeInTheDocument();
  });

  it("asks for a contact before saving and shows field errors from the server", async () => {
    const user = userEvent.setup();
    stubApi({
      [`GET /organizations/${ORG}/contacts`]: () => list([link(ADA, "Ada Example")]),
      [`PATCH /organizations/${ORG}/contacts/${link(ADA, "").linkId}`]: () =>
        new Response(
          JSON.stringify({
            error: {
              code: "validation_error",
              message: "Check the highlighted fields",
              fields: { endDate: ["The end date is before the start date"] },
            },
          }),
          { status: 422 },
        ),
    });
    renderWithApp(<OrganizationContacts organizationId={ORG} canWrite />);

    await user.click(await screen.findByRole("button", { name: "Add contact" }));
    let dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(within(dialog).getByText("Required")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Edit link to Ada Example" }));
    dialog = await screen.findByRole("dialog", { name: "Ada Example at this organization" });
    // The contact of an existing link can't be changed.
    expect(within(dialog).queryByRole("combobox", { name: "Contact" })).not.toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Start"), "2026-05-01");
    await user.type(within(dialog).getByLabelText("End"), "2026-01-01");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByText("The end date is before the start date")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Start")).toHaveValue("2026-05-01");
  });

  it("changes the role and primary flag of a link and removes a link after confirmation", async () => {
    const user = userEvent.setup();
    let links = [link(ADA, "Ada Example", { role: "Member" }), link(BEN, "Ben Example")];
    const calls = stubApi({
      [`GET /organizations/${ORG}/contacts`]: () => list(links),
      [`PATCH /organizations/${ORG}/contacts/${links[0]!.linkId}`]: (call) => {
        links = [{ ...links[0]!, ...(call.body as Partial<OrganizationContact>) }, links[1]!];
        return links[0];
      },
      [`DELETE /organizations/${ORG}/contacts/${links[1]!.linkId}`]: () => {
        links = [links[0]!];
        return { ok: true };
      },
    });
    renderWithApp(<OrganizationContacts organizationId={ORG} canWrite />);

    await user.click(await screen.findByRole("button", { name: "Edit link to Ada Example" }));
    const dialog = await screen.findByRole("dialog");
    const role = within(dialog).getByLabelText("Role");
    expect(role).toHaveValue("Member");
    await user.clear(role);
    await user.type(role, "Chair");
    await user.click(within(dialog).getByLabelText("This is the contact's primary organization"));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({
      role: "Chair",
      isPrimary: true,
    });
    const ada = (await screen.findByText("Chair")).closest("li")!;
    expect(within(ada).getByText("Primary organization")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Remove Ben Example from this organization" }));
    const confirm = await screen.findByRole("alertdialog", {
      name: "Remove Ben Example from this organization?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByRole("link", { name: "Ben Example" })).not.toBeInTheDocument());
    expect(calls.some((call) => call.method === "DELETE")).toBe(true);
  });

  it("refuses a two-digit year but saves the role of a link that holds one", async () => {
    const ada = link(ADA, "Ada Example", { startDate: "0024-03-01" });
    const calls = stubApi({
      [`GET /organizations/${ORG}/contacts`]: () => list([ada]),
      [`PATCH /organizations/${ORG}/contacts/${ada.linkId}`]: () => ada,
    });
    const patches = () => calls.filter((call) => call.method === "PATCH").map((call) => call.body);
    renderWithApp(<OrganizationContacts organizationId={ORG} canWrite />);
    await userEvent.click(await screen.findByRole("button", { name: "Edit link to Ada Example" }));
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.change(dialog.getByLabelText("End"), { target: { value: "0026-12-31" } });
    await userEvent.type(dialog.getByLabelText("Role"), "Chair");
    await userEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(await dialog.findByText("Enter the year with four digits")).toBeInTheDocument();
    expect(patches()).toEqual([]);

    fireEvent.change(dialog.getByLabelText("End"), { target: { value: "" } });
    await userEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patches()).toEqual([{ role: "Chair", isPrimary: false }]));
  });
});

describe("organization helpers", () => {
  it("derives initials, domains and safe website links", () => {
    expect(organizationInitials("Riverside Garden Club")).toBe("RG");
    expect(organizationInitials("Ärzte – ohne Grenzen")).toBe("ÄO");
    expect(organizationInitials("& Co")).toBe("C");
    expect(websiteDomain("https://www.example.org/about?x=1")).toBe("example.org");
    expect(websiteHref("example.org")).toBe("https://example.org");
    expect(websiteHref("example.org:8080/path")).toBe("https://example.org:8080/path");
    expect(websiteHref("http://example.org")).toBe("http://example.org");
    expect(websiteHref("javascript:alert(1)")).toBeNull();
    expect(websiteHref("  ")).toBeNull();
  });
});

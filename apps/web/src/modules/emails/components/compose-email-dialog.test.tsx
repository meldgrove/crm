import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { ComposeEmailDialog } from "./compose-email-dialog";

const CONTACT = "00000000-0000-4000-8000-0000000000c1";

beforeAll(() => {
  const rect = { x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0, toJSON: () => ({}) };
  Range.prototype.getBoundingClientRect = () => rect as DOMRect;
  Range.prototype.getClientRects = () =>
    ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  document.elementFromPoint = () => null;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function baseRoutes(overrides: Record<string, (call: { url: URL; body: unknown }) => unknown> = {}) {
  return {
    "GET /emails/accounts": () => ({ items: [] }),
    "GET /email-templates": () => ({ items: [], total: 0, page: 1, pageSize: 200 }),
    "GET /emails/recipients": ({ url }: { url: URL }) =>
      url.searchParams.get("ids") === CONTACT
        ? {
            items: [
              {
                contactId: CONTACT,
                name: "Ada Moreno",
                email: "ada@example.org",
                emailStatus: "unsubscribed",
                suppressed: "unsubscribed",
              },
            ],
            address: null,
          }
        : { items: [], address: { email: url.searchParams.get("q"), suppressed: null } },
    ...overrides,
  };
}

describe("ComposeEmailDialog", () => {
  it("warns about suppressed recipients and sends the message", async () => {
    const onSent = vi.fn();
    const calls = stubApi({
      ...baseRoutes(),
      "POST /emails/send": () => ({
        id: "00000000-0000-4000-8000-0000000000f1",
        status: "queued",
        recipients: [
          {
            email: "ada@example.org",
            name: "Ada Moreno",
            contactId: CONTACT,
            role: "to",
            suppressed: "unsubscribed",
          },
          { email: "grace@example.net", name: null, contactId: null, role: "to", suppressed: null },
        ],
      }),
    });
    renderWithApp(
      <ComposeEmailDialog
        open
        onOpenChange={() => undefined}
        onSent={onSent}
        options={{
          to: [{ contactId: CONTACT, email: "ada@example.org", name: "Ada Moreno" }],
          bodyHtml: "<p>Hello</p>",
        }}
      />,
    );
    const dialog = await screen.findByRole("dialog", { name: "Write email" });
    expect(await within(dialog).findByText("Some recipients opted out")).toBeInTheDocument();
    expect(within(dialog).getByText(/Ada Moreno: unsubscribed/)).toBeInTheDocument();

    const user = userEvent.setup();
    const to = within(dialog).getByLabelText("To");
    await user.type(to, "grace@example.net{Enter}");
    expect(within(dialog).getByRole("button", { name: "Remove grace@example.net" })).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Subject"), "Our meeting");
    await user.click(within(dialog).getByRole("button", { name: "Send" }));

    await waitFor(() => expect(onSent).toHaveBeenCalled());
    const send = calls.find((call) => call.method === "POST" && call.path === "/emails/send");
    expect(send?.body).toEqual({
      to: [{ contactId: CONTACT }, { email: "grace@example.net", name: null }],
      subject: "Our meeting",
      bodyHtml: "<p>Hello</p>",
      templateId: null,
      accountId: null,
      inReplyToEmailId: null,
    });
  });

  it("shows field errors from the server and keeps the input", async () => {
    stubApi({
      ...baseRoutes(),
      "POST /emails/send": () =>
        new Response(
          JSON.stringify({
            error: {
              code: "validation_error",
              message: "Personal merge fields work only with a single recipient",
              fields: { bodyHtml: ["Personal merge fields work only with a single recipient"] },
            },
          }),
          { status: 422 },
        ),
    });
    renderWithApp(
      <ComposeEmailDialog
        open
        onOpenChange={() => undefined}
        options={{
          to: [{ email: "a@example.org" }, { email: "b@example.org" }],
          subject: "Hi",
          bodyHtml: "<p>{{contact.firstName}}</p>",
        }}
      />,
    );
    const dialog = await screen.findByRole("dialog", { name: "Write email" });
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole("button", { name: "Send" }));
    expect(
      await within(dialog).findAllByText("Personal merge fields work only with a single recipient"),
    ).not.toHaveLength(0);
    expect(within(dialog).getByLabelText("Subject")).toHaveValue("Hi");
  });

  it("rejects text that is not an address", async () => {
    stubApi(baseRoutes());
    renderWithApp(<ComposeEmailDialog open onOpenChange={() => undefined} />);
    const dialog = await screen.findByRole("dialog", { name: "Write email" });
    const user = userEvent.setup();
    await user.type(within(dialog).getByLabelText("To"), "not an address{Enter}");
    expect(await within(dialog).findByText("Enter a valid email address")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("sends only with the Send button, not with Enter in a field", async () => {
    const calls = stubApi({
      ...baseRoutes(),
      "POST /emails/send": () => ({
        id: "00000000-0000-4000-8000-0000000000f1",
        status: "queued",
        recipients: [],
      }),
    });
    const onSent = vi.fn();
    renderWithApp(
      <ComposeEmailDialog
        open
        onOpenChange={() => undefined}
        onSent={onSent}
        options={{ subject: "Draft", bodyHtml: "<p>Hello</p>" }}
      />,
    );
    const dialog = await screen.findByRole("dialog", { name: "Write email" });
    const user = userEvent.setup();
    const sent = () => calls.filter((call) => call.path === "/emails/send").length;
    await user.type(within(dialog).getByLabelText("To"), "grace@example.net{Enter}{Enter}");
    expect(within(dialog).getByRole("button", { name: "Remove grace@example.net" })).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Subject"), "{Enter}");
    expect(sent()).toBe(0);

    within(dialog).getByRole("button", { name: "Send" }).focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(onSent).toHaveBeenCalled());
    expect(sent()).toBe(1);
  });

  it("takes only a suggestion that belongs to the text now typed", async () => {
    const people = [
      { contactId: CONTACT, name: "Anna Alt", email: "anna@example.org" },
      { contactId: "00000000-0000-4000-8000-0000000000c2", name: "Annemarie", email: "am@example.org" },
    ];
    stubApi({
      ...baseRoutes(),
      "GET /emails/recipients": ({ url }) => ({
        items: people
          .filter((person) => person.name.toLowerCase().includes(url.searchParams.get("q") ?? ""))
          .map((person) => ({ ...person, emailStatus: "active", suppressed: null })),
        address: null,
      }),
    });
    renderWithApp(<ComposeEmailDialog open onOpenChange={() => undefined} />);
    const dialog = await screen.findByRole("dialog", { name: "Write email" });
    const user = userEvent.setup();
    const to = within(dialog).getByLabelText("To");
    await user.type(to, "ann");
    expect(await within(dialog).findByRole("option", { name: /Anna Alt/ })).toBeInTheDocument();

    await user.type(to, "emarie{Enter}");
    expect(within(dialog).queryByRole("button", { name: /^Remove/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("option", { name: /Anna Alt/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByText("Enter a valid email address")).not.toBeInTheDocument();

    await within(dialog).findByRole("option", { name: /Annemarie/ });
    await user.type(to, "{Enter}");
    expect(within(dialog).getByRole("button", { name: "Remove Annemarie" })).toBeInTheDocument();

    await user.type(to, "grace@example.net{Enter}");
    expect(within(dialog).getByRole("button", { name: "Remove grace@example.net" })).toBeInTheDocument();
  });
});

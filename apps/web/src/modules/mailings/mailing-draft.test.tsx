import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import type { Role } from "@crm/shared/roles";
import type { Mailing, MailingAudienceInput } from "@crm/shared/api/mailings";
import { renderWithApp, stubApi, type ApiCall } from "@/components/records/test-utils";
import { useMailing } from "./api";
import { MailingEditor } from "./mailing-editor";
import type { MailingStep } from "./steps";

const ID = "00000000-0000-4000-8000-0000000000e1";
const person = (n: number) => `00000000-0000-4000-8000-0000000000a${n}`;
const ONE: MailingAudienceInput = { kind: "contacts", contactIds: [person(1)] };
const THREE: MailingAudienceInput = { kind: "contacts", contactIds: [person(1), person(2), person(3)] };
const NOT_SAVED = "The audience is not complete and was not saved.";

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
  vi.restoreAllMocks();
});

/** A mailing on a server that other people use too, and the editor opened on it. */
async function openEditor(
  options: { step?: MailingStep; role?: Role; audience?: MailingAudienceInput } = {},
) {
  let saved = {
    id: ID,
    name: "Spring news",
    subject: "Old subject",
    bodyHtml: "<p>Hello</p>",
    status: "draft",
    audience: options.audience ?? ONE,
    audienceLabel: null,
    template: null,
    account: null,
    trackOpens: false,
    trackClicks: false,
    scheduledAt: null,
    counts: { recipients: 0 },
    access: "manage",
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
  } as unknown as Mailing;
  let minute = 0;
  const change = (patch: Partial<Mailing>) => {
    minute += 1;
    saved = { ...saved, ...patch, updatedAt: `2026-11-01T10:0${minute}:00.000Z` };
    return saved;
  };
  const write = ({ body }: ApiCall) => {
    const { expectedUpdatedAt, ...patch } = body as Partial<Mailing> & { expectedUpdatedAt?: string };
    if (expectedUpdatedAt && expectedUpdatedAt !== saved.updatedAt) {
      return new Response(
        JSON.stringify({ error: { code: "conflict", message: "This mailing was changed by someone else." } }),
        { status: 409 },
      );
    }
    return change(patch);
  };
  const calls = stubApi({
    "GET /emails/accounts": () => ({ items: [] }),
    "GET /email-templates": () => ({ items: [], total: 0, page: 1, pageSize: 200 }),
    "GET /metadata/contact/fields": () => ({ entityType: "contact", fields: [], groups: [] }),
    "POST /mailings/preview": () => ({ subject: "x", html: "<p>x</p>", text: "x", unknownFields: [] }),
    [`GET /mailings/${ID}`]: () => saved,
    [`PATCH /mailings/${ID}`]: write,
    [`POST /mailings/${ID}/send`]: write,
    [`POST /mailings/${ID}/audience-preview`]: ({ body }) => ({
      recipients: (body as { audience: { contactIds: string[] } }).audience.contactIds.length,
      suppressed: 0,
      withoutEmail: 0,
      unreadable: 0,
      duplicates: 0,
      sample: [],
    }),
  });
  const control = { onStep: vi.fn(), go: (_step: MailingStep) => undefined as void };
  function Host() {
    const mailing = useMailing(ID);
    const [step, setStep] = useState<MailingStep>(options.step ?? "content");
    control.go = (next) => act(() => setStep(next));
    if (!mailing.data) return null;
    return (
      <MailingEditor
        mailing={mailing.data}
        step={step}
        onStep={(next) => {
          control.onStep(next);
          setStep(next);
        }}
      />
    );
  }
  const { queryClient } = renderWithApp(<Host />, { role: options.role });
  await screen.findByRole("heading", { name: "Spring news" });
  const success = vi.spyOn(toast, "success");
  const warning = vi.spyOn(toast, "warning");
  return {
    success,
    warning,
    user: userEvent.setup(),
    control,
    /** A colleague saves something; the app has not noticed yet. */
    colleague: change,
    /** The app reads the mailing again, as it does when somebody returns to the tab. */
    refresh: () =>
      act(async () => {
        await queryClient.invalidateQueries({ queryKey: ["mailings", "detail", ID] });
      }),
    patches: () => calls.filter((call) => call.method === "PATCH").map((call) => call.body),
    sends: () => calls.filter((call) => call.path.endsWith("/send")).map((call) => call.body),
    saved: () => saved,
  };
}

describe("a mailing draft that several people edit", () => {
  it("takes a colleague's newer draft while nothing is edited, and never writes the old one back", async () => {
    const { user, control, colleague, refresh, patches } = await openEditor();
    const subject = await screen.findByLabelText("Subject");
    expect(subject).toHaveValue("Old subject");
    colleague({ subject: "New subject", bodyHtml: "<p>New text</p>", audience: THREE });
    await refresh();
    await waitFor(() => expect(screen.getByLabelText("Subject")).toHaveValue("New subject"));
    expect(await screen.findByText("New text")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Next/ }));
    await waitFor(() => expect(control.onStep).toHaveBeenCalledWith("audience"));
    expect(patches()).toEqual([]);
  });

  it("keeps the typed text on a conflict and loads the newer draft on request", async () => {
    const { user, control, colleague, patches, saved } = await openEditor();
    const subject = await screen.findByLabelText("Subject");
    await user.clear(subject);
    await user.type(subject, "My subject");
    colleague({ subject: "New subject" });

    await user.click(screen.getByRole("button", { name: /Next/ }));
    expect(await screen.findByText(/Someone else changed this/)).toBeInTheDocument();
    expect(patches()).toEqual([{ subject: "My subject", expectedUpdatedAt: "2026-11-01T10:00:00.000Z" }]);
    expect(saved().subject).toBe("New subject");
    expect(screen.getByLabelText("Subject")).toHaveValue("My subject");
    expect(control.onStep).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Next/ })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(screen.getByLabelText("Subject")).toHaveValue("New subject"));
    expect(screen.queryByText(/Someone else changed this/)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Subject"), "!");
    await user.click(screen.getByRole("button", { name: /Next/ }));
    await waitFor(() => expect(saved().subject).toBe("New subject!"));
  });

  it("keeps the typed text when the newer draft arrives in the background", async () => {
    const { user, colleague, refresh } = await openEditor();
    await user.type(await screen.findByLabelText("Subject"), "!");
    colleague({ name: "Summer news" });
    await refresh();
    expect(await screen.findByText(/Someone else changed this/)).toBeInTheDocument();
    expect(screen.getByLabelText("Subject")).toHaveValue("Old subject!");
  });

  it("saves again after a save without taking it for a conflict", async () => {
    const { user, patches, saved, success } = await openEditor();
    await user.type(await screen.findByLabelText("Subject"), "!");
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(success).toHaveBeenCalledWith("Draft saved"));
    await user.type(screen.getByLabelText("Subject"), "?");
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(saved().subject).toBe("Old subject!?"));
    expect(patches()).toHaveLength(2);
    expect(screen.queryByText(/Someone else changed this/)).not.toBeInTheDocument();
  });
});

it("leaves a table in the text alone when another field is saved", async () => {
  const bodyHtml = "<table><tbody><tr><td>Mo</td><td>10:00</td></tr></tbody></table>";
  const { user, colleague, refresh, patches, saved } = await openEditor();
  colleague({ bodyHtml });
  await refresh();
  expect(await screen.findByRole("button", { name: "Edit anyway" })).toBeInTheDocument();
  await user.type(screen.getByLabelText("Subject"), "!");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saved().subject).toBe("Old subject!"));
  expect(patches()).toEqual([{ subject: "Old subject!", expectedUpdatedAt: "2026-11-01T10:01:00.000Z" }]);
  expect(saved().bodyHtml).toBe(bodyHtml);
});

describe("review and send", () => {
  it("counts the saved audience, not the one this page started with", async () => {
    const { user, colleague, refresh, sends } = await openEditor({ step: "review", role: "manager" });
    expect(await screen.findByText(/1 recipient$/)).toBeInTheDocument();
    colleague({ audience: THREE });
    await refresh();
    expect(await screen.findByText(/3 recipients$/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Send mailing" }));
    const question = await screen.findByRole("alertdialog");
    expect(question).toHaveTextContent("It goes to 3 recipients");
    await user.click(within(question).getByRole("button", { name: "Send mailing" }));
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()).toEqual([{ scheduledAt: null, expectedUpdatedAt: "2026-11-01T10:01:00.000Z" }]);
  });

  it("does not count an audience that is only edited on this page", async () => {
    const { user, control } = await openEditor({ step: "audience", role: "manager", audience: THREE });
    expect(await screen.findByText("3 recipients")).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: /^Remove/ })[0]!);
    expect(await screen.findByText("2 recipients")).toBeInTheDocument();
    // The browser's Forward button, without saving.
    control.go("review");
    expect(await screen.findByText(/3 recipients$/)).toBeInTheDocument();
    expect(screen.getByText(/You changed this mailing without saving/)).toBeInTheDocument();
  });

  it("does not send a version that was not shown", async () => {
    const { user, colleague, sends, saved } = await openEditor({ step: "review", role: "manager" });
    await screen.findByText(/1 recipient$/);
    await user.click(screen.getByRole("button", { name: "Send mailing" }));
    const question = await screen.findByRole("alertdialog");
    colleague({ audience: THREE, subject: "New subject" });
    await user.click(within(question).getByRole("button", { name: "Send mailing" }));

    expect(await screen.findByText(/Check it again before you send it/)).toBeInTheDocument();
    expect(sends()).toEqual([{ scheduledAt: null, expectedUpdatedAt: "2026-11-01T10:00:00.000Z" }]);
    expect(saved().status).toBe("draft");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(await screen.findByText(/3 recipients$/)).toBeInTheDocument();
    expect(screen.getByText("New subject")).toBeInTheDocument();
  });
});

describe("an incomplete audience", () => {
  it("is named instead of reported as saved, and blocks the review", async () => {
    const { user, control, patches, success, warning } = await openEditor({ step: "audience" });
    await user.click(await screen.findByRole("radio", { name: /^Segment/ }));
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(warning).toHaveBeenCalledWith(NOT_SAVED));
    expect(success).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /Next/ }));
    expect(await screen.findByText("Choose a segment before you continue.")).toBeInTheDocument();
    expect(control.onStep).not.toHaveBeenCalled();
    expect(patches()).toEqual([]);
  });

  it("is named when somebody goes back to the content", async () => {
    const { user, control, success, warning } = await openEditor({ step: "audience" });
    await user.click(await screen.findByRole("radio", { name: /^Segment/ }));
    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(warning).toHaveBeenCalledWith(NOT_SAVED));
    expect(control.onStep).toHaveBeenCalledWith("content");
    expect(await screen.findByLabelText("Subject")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(warning).toHaveBeenCalledTimes(2));
    expect(success).not.toHaveBeenCalled();
  });

  it("saves the content together with the audience", async () => {
    const { user, control, patches, success } = await openEditor();
    await user.type(await screen.findByLabelText("Subject"), "!");
    control.go("audience");
    await user.click(await screen.findByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(success).toHaveBeenCalledWith("Draft saved"));
    expect(patches()).toEqual([{ subject: "Old subject!", expectedUpdatedAt: "2026-11-01T10:00:00.000Z" }]);
  });
});

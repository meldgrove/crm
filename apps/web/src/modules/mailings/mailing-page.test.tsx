import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Mailing } from "@crm/shared/api/mailings";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { MailingPage } from "./mailing-page";

const ID = "00000000-0000-4000-8000-0000000000e1";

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

const draft = {
  id: ID,
  name: "Spring news",
  subject: "Hello",
  bodyHtml: "<p>Hello</p>",
  status: "draft",
  audience: null,
  audienceLabel: null,
  template: null,
  account: null,
  trackOpens: false,
  trackClicks: false,
  scheduledAt: null,
  access: "manage",
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
} as Mailing;

const failure = (status: number) =>
  new Response(JSON.stringify({ error: { code: "x", message: `Answer ${status}` } }), { status });

describe("MailingPage", () => {
  it("keeps the open editor when a background read fails, and closes it when the mailing is gone", async () => {
    let status = 200;
    stubApi({
      "GET /emails/accounts": () => ({ items: [] }),
      "GET /email-templates": () => ({ items: [], total: 0, page: 1, pageSize: 200 }),
      [`GET /mailings/${ID}`]: () => (status === 200 ? draft : failure(status)),
    });
    const { queryClient } = renderWithApp(<MailingPage id={ID} search={{}} />);
    const user = userEvent.setup();
    const subject = await screen.findByLabelText("Subject");
    await user.clear(subject);
    await user.type(subject, "Typed for an hour");

    const refetch = () => act(() => queryClient.invalidateQueries({ queryKey: ["mailings", "detail", ID] }));
    const failed = () =>
      waitFor(() => expect(queryClient.getQueryState(["mailings", "detail", ID])?.status).toBe("error"));
    status = 503;
    await refetch();
    await failed();
    expect(screen.getByLabelText("Subject")).toBe(subject);
    expect(subject).toHaveValue("Typed for an hour");

    status = 404;
    await refetch();
    expect(await screen.findByText("Not found")).toBeInTheDocument();
    expect(screen.queryByLabelText("Subject")).not.toBeInTheDocument();
  });
});

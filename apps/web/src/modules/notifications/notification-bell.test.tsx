import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Notification } from "@crm/shared/api/notifications";
import { mockApi, renderInApp } from "@/modules/activities/test-helpers";
import { NotificationBell } from "./notification-bell";

const CONTACT_ID = "00000000-0000-4000-8000-0000000000c1";

const assigned: Notification = {
  id: "00000000-0000-4000-8000-0000000000a1",
  type: "owner_assigned",
  title: "Grace Example",
  body: null,
  entity: { type: "contact", id: CONTACT_ID },
  readAt: null,
  createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
};
const other: Notification = {
  id: "00000000-0000-4000-8000-0000000000a2",
  type: "export_ready",
  title: "Your export is ready",
  body: "contacts.csv",
  entity: null,
  readAt: new Date().toISOString(),
  createdAt: new Date(Date.now() - 60 * 60_000).toISOString(),
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("NotificationBell", () => {
  it("shows the unread count, lists notifications and marks all as read", async () => {
    let unread = 1;
    const calls = mockApi({
      "GET /notifications/unread-count": () => ({ unreadCount: unread }),
      "GET /notifications": () => ({ items: [assigned, other], nextCursor: null, unreadCount: unread }),
      "POST /notifications/read": () => {
        unread = 0;
        return { updated: 1, unreadCount: 0 };
      },
    });
    const user = userEvent.setup();
    renderInApp(<NotificationBell />);

    const bell = await screen.findByRole("button", { name: "Notifications, 1 unread" });
    expect(calls.some((call) => call.url.pathname === "/api/v1/notifications")).toBe(false);
    await user.click(bell);

    expect(await screen.findByText("Grace Example")).toBeInTheDocument();
    expect(screen.getByText("Assigned to you")).toBeInTheDocument();
    expect(screen.getByText("Your export is ready")).toBeInTheDocument();
    expect(screen.getByText("contacts.csv")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Grace Example/ })).toHaveAttribute(
      "href",
      `/contacts/${CONTACT_ID}`,
    );

    await user.click(screen.getByRole("button", { name: "Mark all as read" }));
    await waitFor(() => expect(calls.find((call) => call.method === "POST")?.body).toEqual({ all: true }));
    expect(await screen.findByRole("button", { name: "Notifications" })).toBeInTheDocument();
  });

  it("marks a notification read when it is opened", async () => {
    const calls = mockApi({
      "GET /notifications/unread-count": () => ({ unreadCount: 1 }),
      "GET /notifications": () => ({ items: [assigned], nextCursor: null, unreadCount: 1 }),
      "POST /notifications/read": () => ({ updated: 1, unreadCount: 0 }),
    });
    const user = userEvent.setup();
    renderInApp(<NotificationBell />);
    await user.click(await screen.findByRole("button", { name: "Notifications, 1 unread" }));
    await user.click(await screen.findByRole("link", { name: /Grace Example/ }));
    await waitFor(() =>
      expect(calls.find((call) => call.method === "POST")?.body).toEqual({ ids: [assigned.id] }),
    );
  });

  it("says so when there is nothing to show", async () => {
    mockApi({
      "GET /notifications/unread-count": () => ({ unreadCount: 0 }),
      "GET /notifications": () => ({ items: [], nextCursor: null, unreadCount: 0 }),
    });
    const user = userEvent.setup();
    renderInApp(<NotificationBell />);
    await user.click(await screen.findByRole("button", { name: "Notifications" }));
    expect(await screen.findByText("You're all caught up")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark all as read" })).toBeDisabled();
  });
});

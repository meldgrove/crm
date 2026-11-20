import { describe, expect, it } from "vitest";
import { breadcrumbsFor, NAVIGATION, navMessages, recordOf, type NavKey } from "./navigation";

const ID = "66666666-6666-4666-8666-666666666666";

const items = NAVIGATION.flatMap((group) => group.items).map((item) => ({
  label: navMessages.en[item.key],
  href: item.to,
  newLabel: item.newKey ? navMessages.en[item.newKey] : undefined,
}));
const context = {
  items,
  label: (key: NavKey) => navMessages.en[key],
  settings: { href: "/settings", label: "Account settings" },
};

describe("NAVIGATION", () => {
  it("opens the start page with G then O, and gives each letter to one main page", () => {
    const shortcuts = NAVIGATION.flatMap((group) => group.items).filter((item) => item.shortcut);
    expect(shortcuts.map((item) => [item.shortcut, item.to])).toEqual([
      ["o", "/"],
      ["c", "/contacts"],
      ["d", "/deals"],
      ["e", "/events"],
      ["m", "/mailings"],
    ]);
    expect(new Set(shortcuts.map((item) => item.shortcut)).size).toBe(shortcuts.length);
  });

  it("gives administration pages no shortcuts", () => {
    const admin = NAVIGATION.find((group) => group.key === "admin")!;
    expect(admin.minRole).toBe("admin");
    expect(admin.items.every((item) => !item.shortcut)).toBe(true);
  });

  it("calls the start page Overview", () => {
    expect(navMessages.en[NAVIGATION[0]!.items[0]!.key]).toBe("Overview");
    expect(navMessages.de[NAVIGATION[0]!.items[0]!.key]).toBe("Übersicht");
  });
});

describe("recordOf", () => {
  it("finds the record of a record page and the pages below it", () => {
    expect(recordOf(`/contacts/${ID}`, items)).toEqual({ itemHref: "/contacts", id: ID });
    expect(recordOf(`/events/${ID}/check-in`, items)).toEqual({ itemHref: "/events", id: ID });
    expect(recordOf(`/admin/teams/${ID}`, items)).toEqual({ itemHref: "/admin/teams", id: ID });
  });

  it("finds none on lists, new forms and other pages", () => {
    for (const path of [
      "/",
      "/contacts",
      "/contacts/new",
      "/contacts/duplicates",
      "/emails/templates",
      "/x",
    ]) {
      expect(recordOf(path, items), path).toBeNull();
    }
  });
});

describe("breadcrumbsFor", () => {
  it("names the sidebar page itself", () => {
    expect(breadcrumbsFor("/", context)).toEqual([{ label: "Overview" }]);
    expect(breadcrumbsFor("/contacts", context)).toEqual([{ label: "Contacts" }]);
    expect(breadcrumbsFor("/admin/email-accounts", context)).toEqual([{ label: "Email accounts" }]);
    expect(breadcrumbsFor("/deals/", context)).toEqual([{ label: "Deals" }]);
  });

  it("leads back from a record, named once its page has loaded it", () => {
    expect(breadcrumbsFor(`/contacts/${ID}`, { ...context, recordName: "Ada Example" })).toEqual([
      { label: "Contacts", href: "/contacts" },
      { label: "Ada Example" },
    ]);
    expect(breadcrumbsFor(`/contacts/${ID}`, context)).toEqual([{ label: "Contacts", href: "/contacts" }]);
  });

  it("leads through the record to its edit and check-in pages", () => {
    expect(breadcrumbsFor(`/deals/${ID}/edit`, { ...context, recordName: "Roof repair" })).toEqual([
      { label: "Deals", href: "/deals" },
      { label: "Roof repair", href: `/deals/${ID}` },
      { label: "Edit" },
    ]);
    expect(breadcrumbsFor(`/events/${ID}/check-in`, { ...context, recordName: "Harvest supper" })).toEqual([
      { label: "Events", href: "/events" },
      { label: "Harvest supper", href: `/events/${ID}` },
      { label: "Check-in" },
    ]);
    expect(breadcrumbsFor(`/events/${ID}/check-in`, context)).toEqual([
      { label: "Events", href: "/events" },
      { label: "Check-in" },
    ]);
  });

  it("names the new forms and the other pages below an item", () => {
    expect(breadcrumbsFor("/contacts/new", context)).toEqual([
      { label: "Contacts", href: "/contacts" },
      { label: "New contact" },
    ]);
    expect(breadcrumbsFor("/mailings/new", context).at(-1)).toEqual({ label: "New mailing" });
    expect(breadcrumbsFor("/contacts/duplicates", context).at(-1)).toEqual({ label: "Duplicates" });
    expect(breadcrumbsFor("/emails/templates", context)).toEqual([
      { label: "Emails", href: "/emails" },
      { label: "Templates" },
    ]);
  });

  it("names the person's settings, and nothing outside the sidebar", () => {
    expect(breadcrumbsFor("/settings", context)).toEqual([{ label: "Account settings" }]);
    expect(breadcrumbsFor("/contacts-old", context)).toEqual([]);
    // Administration is not in the items of a member.
    const member = { ...context, items: items.filter((item) => !item.href.startsWith("/admin")) };
    expect(breadcrumbsFor(`/admin/teams/${ID}`, member)).toEqual([]);
  });
});

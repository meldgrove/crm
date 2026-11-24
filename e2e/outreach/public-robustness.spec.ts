import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { ADMIN_STATE } from "../support/accounts";
import { uniqueEmail, waitForMail } from "../support/mailpit";
import { api, createContact, createPublishedEvent, unique } from "./api";
import { expect, test } from "./fixtures";

/**
 * Serious and critical accessibility problems on the page (WCAG 2.1 A and AA, no experimental
 * rules). Email previews are left out: they are sandboxed frames where axe can't run, showing
 * content people write themselves.
 */
async function axeViolations(page: Page) {
  // A button that was just enabled fades in from half its opacity: measured then, its contrast is too low.
  await page.waitForFunction(
    () => !document.getAnimations().some((animation) => animation instanceof CSSTransition),
  );
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .exclude("iframe[srcdoc]")
    .analyze();
  return results.violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .filter((violation) => !violation.tags.includes("experimental"))
    .map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      targets: violation.nodes.slice(0, 5).map((node) => node.target.join(" ")),
    }));
}

test.describe("public pages", () => {
  test.use({ storageState: ADMIN_STATE });

  test("unknown addresses and broken links show friendly, translated pages", async ({
    visitor,
    problems,
  }) => {
    problems.allow(/\/public\//, 404);
    problems.allow(/\/public\//, 410);
    problems.allow(/\/public\/unsubscribe/, 400);
    const cases: { path: string; status: number; en: string; de: string }[] = [
      { path: "/public/events/no-such-event", status: 404, en: "Page not found", de: "Seite nicht gefunden" },
      { path: "/public/forms/no-such-form", status: 404, en: "Page not found", de: "Seite nicht gefunden" },
      { path: "/public/no-such-page", status: 404, en: "Page not found", de: "Seite nicht gefunden" },
      {
        path: "/public/events/confirm?token=damaged",
        status: 410,
        en: "This link is no longer valid",
        de: "Dieser Link ist nicht mehr gültig",
      },
      {
        path: "/public/events/manage?token=damaged",
        status: 410,
        en: "This link is no longer valid",
        de: "Dieser Link ist nicht mehr gültig",
      },
      {
        path: "/public/unsubscribe?token=damaged",
        status: 400,
        en: "This link doesn't work",
        de: "Dieser Link funktioniert nicht",
      },
      {
        path: "/public/t/c/damaged",
        status: 404,
        en: "This link doesn't work",
        de: "Dieser Link funktioniert nicht",
      },
    ];
    for (const item of cases) {
      for (const [lang, title] of [
        ["en", item.en],
        ["de", item.de],
      ] as const) {
        const separator = item.path.includes("?") ? "&" : "?";
        const response = await visitor.goto(`${item.path}${separator}lang=${lang}`);
        expect(response?.status(), item.path).toBe(item.status);
        await expect(visitor.getByRole("heading", { level: 1 })).toHaveText(title);
        await expect(visitor.locator("html")).toHaveAttribute("lang", lang);
        await expect(visitor.locator("body")).not.toContainText(/Error:|at .*\.ts:\d+|stack/);
      }
    }
  });

  test("a past event shows that it is over and offers no registration", async ({ page, visitor }) => {
    const event = await api<{ id: string; slug: string }>(page, "POST", "/events", {
      title: `Last year's picnic ${unique()}`,
      startAt: "2025-06-01T10:00:00Z",
      endAt: "2025-06-01T14:00:00Z",
      timeZone: "Europe/Amsterdam",
    });
    await api(page, "POST", `/events/${event.id}/publish`, {});
    await visitor.goto(`/public/events/${event.slug}`);
    await expect(visitor.getByText("This event has already taken place.")).toBeVisible();
    await expect(visitor.getByRole("button", { name: "Register" })).toHaveCount(0);
    await visitor.goto(`/public/events/${event.slug}?lang=de`);
    await expect(visitor.getByText("Diese Veranstaltung hat bereits stattgefunden.")).toBeVisible();
  });

  test("the registration form can be completed with the keyboard only", async ({ page, visitor }) => {
    const event = await createPublishedEvent(page, {
      title: `Keyboard meetup ${unique()}`,
      requireConfirmation: false,
    });
    const email = uniqueEmail("keyboard");
    await visitor.goto(`/public/events/${event.slug}`);
    await visitor.getByLabel("First name").focus();
    await visitor.keyboard.type("Kim");
    await visitor.keyboard.press("Tab");
    await visitor.keyboard.type("Keys");
    await visitor.keyboard.press("Tab");
    await visitor.keyboard.type(email);
    await visitor.keyboard.press("Tab");
    await expect(visitor.getByLabel("Which workshop?")).toBeFocused();
    await visitor.keyboard.press("ArrowDown");
    await visitor.keyboard.press("Tab");
    await expect(visitor.getByLabel(/I agree that my details are stored/)).toBeFocused();
    await visitor.keyboard.press("Space");
    await expect(visitor.getByText("Security check complete.")).toBeVisible();
    // Tab on to the button (past any links in the notices) and press Enter.
    for (let step = 0; step < 6; step++) {
      await visitor.keyboard.press("Tab");
      if (
        await visitor
          .getByRole("button", { name: "Register" })
          .evaluate((node) => node === document.activeElement)
      )
        break;
    }
    await expect(visitor.getByRole("button", { name: "Register" })).toBeFocused();
    await visitor.keyboard.press("Enter");
    await expect(visitor.getByRole("heading", { name: "Thank you" })).toBeVisible();
    await waitForMail(email, { subject: /You're registered/ });
  });

  test("public pages fit a 390 px wide phone screen", async ({ page, visitor }) => {
    const event = await createPublishedEvent(page, {
      title: `Phone check ${unique()} with a rather long title`,
    });
    const form = await api<{ id: string; slug: string }>(page, "POST", "/forms", {
      title: `Phone form ${unique()}`,
      fields: [
        { type: "short_text", label: "Name", required: true },
        {
          type: "single_choice",
          label: "Pick one",
          options: [{ label: "A rather long option label" }, { label: "Short" }],
        },
      ],
    });
    await api(page, "POST", `/forms/${form.id}/publish`, {});
    await visitor.setViewportSize({ width: 390, height: 844 });
    for (const path of ["/public/events", `/public/events/${event.slug}`, `/public/forms/${form.slug}`]) {
      await visitor.goto(path);
      const overflow = await visitor.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `${path} scrolls sideways`).toBeLessThanOrEqual(0);
    }
  });

  test("public pages have no serious accessibility problems", async ({ page, visitor }) => {
    const event = await createPublishedEvent(page, { title: `Accessible evening ${unique()}` });
    const form = await api<{ id: string; slug: string }>(page, "POST", "/forms", {
      title: `Accessible form ${unique()}`,
      fields: [
        { type: "short_text", label: "Name", required: true },
        { type: "email", label: "Email", required: true },
        { type: "single_choice", label: "Pick one", options: [{ label: "Yes" }, { label: "No" }] },
        { type: "multiple_choice", label: "Pick several", options: [{ label: "Red" }, { label: "Blue" }] },
        { type: "dropdown", label: "Choose", options: [{ label: "One" }, { label: "Two" }] },
        { type: "checkbox", label: "Keep me posted" },
        { type: "date", label: "Date" },
      ],
    });
    await api(page, "POST", `/forms/${form.id}/publish`, {});

    await visitor.goto("/public/events");
    expect(await axeViolations(visitor)).toEqual([]);
    await visitor.goto(`/public/events/${event.slug}`);
    expect(await axeViolations(visitor)).toEqual([]);
    await visitor.goto(`/public/forms/${form.slug}`);
    expect(await axeViolations(visitor)).toEqual([]);
  });
});

test.describe("staff pages", () => {
  test.use({ storageState: ADMIN_STATE });

  test("the event page, mailing editor and form builder have no serious accessibility problems", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const event = await createPublishedEvent(page, {
      title: `Accessible staff ${unique()}`,
      requireConfirmation: false,
    });
    const contact = await createContact(page, {
      firstName: "Ari",
      lastName: "Access",
      email: uniqueEmail("ari"),
    });
    await api(page, "POST", `/events/${event.id}/registrations`, { contactId: contact.id });
    for (const tab of ["", "?tab=registrations", "?tab=report", "?tab=emails"]) {
      await page.goto(`/events/${event.id}${tab}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByRole("tabpanel")).not.toBeEmpty();
      expect(await axeViolations(page), tab || "overview").toEqual([]);
    }

    await page.goto("/mailings/new");
    await expect(page.getByRole("heading", { name: "New mailing", level: 1 })).toBeVisible();
    expect(await axeViolations(page)).toEqual([]);
    const mailing = await api<{ id: string }>(page, "POST", "/mailings", {
      name: `Accessible mailing ${unique()}`,
      subject: "Hello",
      bodyHtml: "<p>Hello {{contact.firstName}}</p>",
      audience: { kind: "contacts", contactIds: [contact.id] },
    });
    for (const step of ["audience", "review"]) {
      await page.goto(`/mailings/${mailing.id}?step=${step}`);
      await expect(page.getByRole("button", { name: "Back" })).toBeVisible();
      await expect(page.getByText("Counting…")).toHaveCount(0);
      // The review step counts the recipients too, and enables the button once it knows them.
      if (step === "review") await expect(page.getByRole("button", { name: "Send mailing" })).toBeEnabled();
      expect(await axeViolations(page), step).toEqual([]);
    }

    const form = await api<{ id: string }>(page, "POST", "/forms", {
      title: `Accessible builder ${unique()}`,
      fields: [
        {
          type: "single_choice",
          label: "Pick one",
          required: true,
          options: [{ label: "Yes" }, { label: "No" }],
        },
      ],
    });
    for (const tab of ["", "?tab=settings", "?tab=share"]) {
      await page.goto(`/forms/${form.id}${tab}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      expect(await axeViolations(page), tab || "build").toEqual([]);
    }
  });
});

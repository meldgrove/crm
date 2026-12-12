import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { ADMIN_STATE } from "../support/accounts";
import { uniqueEmail } from "../support/mailpit";
import { api, createContact, unique } from "./api";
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
    problems.allow(/\/public\/unsubscribe/, 400);
    const cases: { path: string; status: number; en: string; de: string }[] = [
      { path: "/public/events/no-such-event", status: 404, en: "Page not found", de: "Seite nicht gefunden" },
      { path: "/public/forms/no-such-form", status: 404, en: "Page not found", de: "Seite nicht gefunden" },
      { path: "/public/no-such-page", status: 404, en: "Page not found", de: "Seite nicht gefunden" },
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

  test("public pages fit a 390 px wide phone screen", async ({ page, visitor }) => {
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
    for (const path of [`/public/forms/${form.slug}`]) {
      await visitor.goto(path);
      const overflow = await visitor.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `${path} scrolls sideways`).toBeLessThanOrEqual(0);
    }
  });

  test("public pages have no serious accessibility problems", async ({ page, visitor }) => {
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

    await visitor.goto(`/public/forms/${form.slug}`);
    expect(await axeViolations(visitor)).toEqual([]);
  });
});

test.describe("staff pages", () => {
  test.use({ storageState: ADMIN_STATE });

  test("the mailing editor and form builder have no serious accessibility problems", async ({ page }) => {
    test.setTimeout(120_000);
    const contact = await createContact(page, {
      firstName: "Ari",
      lastName: "Access",
      email: uniqueEmail("ari"),
    });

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

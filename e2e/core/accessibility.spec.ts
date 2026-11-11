import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { ADMIN_STATE, adminApi, expect, test, unique } from "./fixtures";

/** Serious and critical WCAG A/AA violations on the current page, readable in a failure message. */
async function violations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  return results.violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map((violation) => ({
      rule: violation.id,
      impact: violation.impact,
      help: violation.help,
      targets: violation.nodes.slice(0, 5).map((node) => node.target.join(" ")),
    }));
}

test.describe("accessibility", () => {
  test.use({ storageState: ADMIN_STATE });

  test("main pages have no serious or critical violations", async ({ page, browser }) => {
    test.setTimeout(180_000);
    const { api, dispose } = await adminApi(browser);
    const organization = await api.post("/organizations", { name: unique("Axe Gardens") });
    const contact = await api.post("/contacts", {
      firstName: "Ada",
      lastName: unique("Access"),
      email: `ada.${Date.now().toString(36)}@example.org`,
      jobTitle: "Volunteer",
      tags: ["a11y"],
      organizations: [{ organizationId: organization.id, role: "Member" }],
    });
    const pipeline = await api.post("/pipelines", {
      name: unique("Axe pipeline"),
      stages: [
        { name: "New", color: "blue" },
        { name: "Won", kind: "won", color: "green" },
      ],
    });
    await api.post("/deals", {
      title: unique("Axe deal"),
      pipelineId: pipeline.id,
      stageId: pipeline.stages[0]!.id,
      amount: 100,
      organizationId: organization.id,
    });
    await api.post("/api-keys", { name: unique("Axe key"), role: "viewer", scopes: ["contacts:read"] });
    await dispose();

    const pages: { path: string; ready: (page: Page) => Promise<void> }[] = [
      { path: "/", ready: (p) => expect(p.getByRole("heading", { level: 1 })).toBeVisible() },
      { path: "/contacts", ready: (p) => expect(p.getByRole("table")).toBeVisible() },
      {
        path: `/contacts/${contact.id}`,
        ready: (p) => expect(p.getByRole("heading", { level: 1 })).toHaveText(contact.name),
      },
      {
        path: `/contacts/${contact.id}?tab=timeline`,
        ready: (p) => expect(p.getByRole("button", { name: "Add note" })).toBeVisible(),
      },
      {
        path: `/deals?pipelineId=${pipeline.id}`,
        ready: (p) => expect(p.getByRole("region", { name: `Board of ${pipeline.name}` })).toBeVisible(),
      },
      { path: "/organizations", ready: (p) => expect(p.getByRole("table")).toBeVisible() },
      { path: "/admin/users", ready: (p) => expect(p.getByRole("table")).toBeVisible() },
      { path: "/admin/api-keys", ready: (p) => expect(p.getByRole("table")).toBeVisible() },
      {
        path: "/meetings/new",
        ready: (p) => expect(p.getByRole("textbox", { name: "Description" })).toBeVisible(),
      },
      { path: "/settings", ready: (p) => expect(p.getByRole("tab", { name: "Profile" })).toBeVisible() },
      {
        path: "/settings?tab=security",
        ready: (p) => expect(p.getByRole("button", { name: "Change password" })).toBeVisible(),
      },
    ];

    const found: Record<string, Awaited<ReturnType<typeof violations>>> = {};
    for (const { path, ready } of pages) {
      await page.goto(path);
      await ready(page);
      await page.waitForLoadState("networkidle");
      const list = await violations(page);
      if (list.length) found[path] = list;
    }
    // Dark mode has its own colors.
    await page.emulateMedia({ colorScheme: "dark" });
    for (const path of ["/", "/contacts", `/contacts/${contact.id}`]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const list = await violations(page);
      if (list.length) found[`${path} (dark)`] = list;
    }
    expect(found).toEqual({});
  });

  test("the signed-out pages have no serious or critical violations", async ({ newSession }) => {
    const { page } = await newSession();
    for (const path of ["/login", "/forgot-password"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      expect(await violations(page), path).toEqual([]);
    }
  });
});

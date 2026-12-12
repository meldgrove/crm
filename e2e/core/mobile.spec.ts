import type { Locator, Page } from "@playwright/test";
import { ADMIN_STATE, adminApi, expect, test, unique } from "./fixtures";

/** The page itself never scrolls sideways; wide content scrolls in its own box. */
async function expectNoPageOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, "horizontal overflow of the page in px").toBeLessThanOrEqual(0);
}

/** The element lies within the viewport's width, so it can be tapped. */
async function expectInViewport(page: Page, locator: Locator) {
  const box = (await locator.boundingBox())!;
  const width = page.viewportSize()!.width;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
}

test.describe("phone layout (390 px)", () => {
  test.use({ storageState: ADMIN_STATE, viewport: { width: 390, height: 844 }, hasTouch: true });

  test("lists, detail pages and the deal board stay usable", async ({ page, browser }) => {
    const { api, dispose } = await adminApi(browser);
    const organization = await api.post("/organizations", { name: unique("Narrow Street Kitchen") });
    const contact = await api.post("/contacts", {
      firstName: "Wen",
      lastName: unique("Narrow"),
      email: `wen.${Date.now().toString(36)}@example.org`,
      jobTitle: "Coordinator of very long titled volunteer programs",
      organizations: [{ organizationId: organization.id }],
    });
    const pipeline = await api.post("/pipelines", {
      name: unique("Phone pipeline"),
      stages: [{ name: "First" }, { name: "Second" }, { name: "Third" }, { name: "Done", kind: "won" }],
    });
    const deal = await api.post("/deals", {
      title: unique("Phone deal"),
      pipelineId: pipeline.id,
      stageId: pipeline.stages[0]!.id,
      amount: 250,
    });
    await dispose();

    // Contacts list: actions reachable, the table scrolls in its box.
    await page.goto(`/contacts?q=${encodeURIComponent(contact.lastName!)}`);
    await expect(page.getByRole("row", { name: new RegExp(contact.name) })).toBeVisible();
    await expectNoPageOverflow(page);
    await expectInViewport(page, page.getByRole("link", { name: "New contact" }).first());
    await expectInViewport(page, page.getByRole("button", { name: "Filters" }));
    await page.getByRole("link", { name: contact.name }).click();

    // Contact page.
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(contact.name);
    await expectNoPageOverflow(page);
    await expectInViewport(page, page.getByRole("link", { name: "Edit" }));
    await page.getByRole("tab", { name: "Timeline" }).click();
    await expectInViewport(page, page.getByRole("button", { name: "Add note" }));
    await expectNoPageOverflow(page);

    // Organization list and page.
    await page.goto("/organizations");
    await expectNoPageOverflow(page);
    await page.goto(`/organizations/${organization.id}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(organization.name);
    await expectNoPageOverflow(page);

    // Deal board: columns scroll sideways inside the board, not the page.
    await page.goto(`/deals?pipelineId=${pipeline.id}`);
    const board = page.getByRole("region", { name: `Board of ${pipeline.name}` });
    await expect(board).toContainText(deal.title);
    await expectNoPageOverflow(page);
    await expectInViewport(page, page.getByRole("link", { name: "New deal" }));
    const done = page.getByRole("region", { name: "Done", exact: true });
    await done.scrollIntoViewIfNeeded();
    await expectInViewport(page, done.getByRole("heading", { name: "Done" }));
    await expectNoPageOverflow(page);
    await page.getByRole("button", { name: `Move ${deal.title} to another stage` }).click();
    await page.getByRole("menuitem", { name: "Second" }).click();
    await expect(page.getByRole("region", { name: "Second", exact: true })).toContainText(deal.title);

    // Deal page and list mode.
    await page.getByRole("link", { name: deal.title }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(deal.title);
    await expectNoPageOverflow(page);
    await page.goto(`/deals?pipelineId=${pipeline.id}&mode=list`);
    await expect(page.getByRole("row", { name: new RegExp(deal.title) })).toBeVisible();
    await expectNoPageOverflow(page);

    // The navigation opens as a sheet.
    await page.getByRole("button", { name: "Show or hide the sidebar" }).click();
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Organizations" }).click();
    await expect(page).toHaveURL(/\/organizations$/);
    await expect(page.getByRole("heading", { level: 1, name: "Organizations" })).toBeVisible();
    await expectNoPageOverflow(page);
  });
});

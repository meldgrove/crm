import { ADMIN_STATE, adminApi, expect, test } from "./fixtures";

test.describe("global search", () => {
  test.use({ storageState: ADMIN_STATE });

  test("Ctrl+K finds contacts, organizations and deals and opens pages", async ({ page, browser }) => {
    const token = `q${Date.now().toString(36)}`;
    const { api, dispose } = await adminApi(browser);
    const contact = await api.post("/contacts", { firstName: "Søren", lastName: `Lund ${token}` });
    const organization = await api.post("/organizations", { name: `Meadow Trust ${token}` });
    const pipeline = await api.post("/pipelines", { name: `Search ${token}`, stages: [{ name: "Open" }] });
    const deal = await api.post("/deals", {
      title: `Roof repair ${token}`,
      pipelineId: pipeline.id,
      stageId: pipeline.stages[0]!.id,
    });
    await dispose();

    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", { name: "Search" });
    await expect(dialog).toBeVisible();
    const input = dialog.getByPlaceholder("Search records and pages…");
    await input.fill(token);
    await expect(dialog.getByRole("group", { name: "Contacts" }).getByRole("option")).toContainText([
      contact.name,
    ]);
    await expect(dialog.getByRole("group", { name: "Organizations" }).getByRole("option")).toContainText([
      organization.name,
    ]);
    await expect(dialog.getByRole("group", { name: "Deals" }).getByRole("option")).toContainText([
      deal.title,
    ]);

    // Accents don't matter, Enter opens the record.
    await input.fill(`Soren ${token}`);
    await expect(dialog.getByRole("option", { name: new RegExp(contact.name) })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/contacts/${contact.id}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(contact.name);

    // Clicking a result opens it, too.
    await page.keyboard.press("Control+k");
    await dialog.getByPlaceholder("Search records and pages…").fill(token);
    await dialog.getByRole("option", { name: new RegExp(deal.title) }).click();
    await expect(page).toHaveURL(new RegExp(`/deals/${deal.id}$`));

    // Pages: navigation entries work.
    await page.getByRole("button", { name: /^Search…/ }).click();
    await dialog.getByPlaceholder("Search records and pages…").fill("pipel");
    await dialog.getByRole("group", { name: "Pages" }).getByRole("option", { name: "Pipelines" }).click();
    await expect(page).toHaveURL(/\/admin\/pipelines$/);
    await expect(page.getByRole("heading", { level: 1, name: "Pipelines" })).toBeVisible();
  });
});

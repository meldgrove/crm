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
    const dialog = page.getByRole("dialog", { name: "Search CRM…" });
    await expect(dialog).toBeVisible();
    const input = dialog.getByPlaceholder("Search CRM…");
    await input.fill(token);
    const results = dialog.getByRole("group", { name: "Results" }).getByRole("option");
    await expect(results.filter({ hasText: contact.name })).toContainText("Contact");
    await expect(results.filter({ hasText: organization.name })).toContainText("Organization");
    await expect(results.filter({ hasText: deal.title })).toContainText("Deal");

    // Accents don't matter, Enter opens the best result.
    await input.fill(`Soren ${token}`);
    await expect(results.first()).toContainText(contact.name);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/contacts/${contact.id}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(contact.name);

    // Clicking a result opens it, too.
    await page.keyboard.press("Control+k");
    await dialog.getByPlaceholder("Search CRM…").fill(token);
    await dialog.getByRole("option", { name: new RegExp(deal.title) }).click();
    await expect(page).toHaveURL(new RegExp(`/deals/${deal.id}$`));

    // Pages: navigation entries work, from the button at the top of the sidebar.
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await dialog.getByPlaceholder("Search CRM…").fill("pipel");
    await dialog.getByRole("group", { name: "Pages" }).getByRole("option", { name: "Pipelines" }).click();
    await expect(page).toHaveURL(/\/admin\/pipelines$/);
    await expect(page.getByRole("heading", { level: 1, name: "Pipelines" })).toBeVisible();
  });
});

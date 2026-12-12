import { ADMIN_STATE, adminApi, expect, test, unique } from "./fixtures";
test.use({ storageState: ADMIN_STATE });

test("sharing one calendar item requires a preview, survives a lost response and can be retracted", async ({
  page,
  browser,
}) => {
  const { api, dispose } = await adminApi(browser);
  const contact = await api.post("/contacts", { firstName: "Robin", lastName: unique("Brook") });
  await dispose();
  const title = unique("Planning call");
  await page.goto(`/contacts/${contact.id}?tab=timeline`);
  await expect(page.getByRole("link", { name: "Meetings", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Log meeting" }).click();
  await page.getByText("Calendar", { exact: true }).click();
  await page.getByLabel("Calendar event link or UID").fill("single@example.org");
  await page.getByLabel("Meeting title").fill(title);
  await page.getByLabel("Meeting notes").fill("Shared summary");
  await page.getByRole("button", { name: "Preview meeting" }).click();
  const preview = page.getByRole("region", { name: "Preview meeting" });
  await expect(preview).toContainText(contact.name);
  await expect(preview).toContainText("Who can read this entry?");
  await expect(preview).toContainText("Shared summary");
  await expect(page.getByRole("button", { name: "Delete entry" })).toHaveCount(0);
  await page.route(
    "**/api/v1/meeting-activities/confirm",
    async (route) => {
      expect((await route.fetch()).ok()).toBe(true);
      await route.abort();
    },
    { times: 1 },
  );
  await preview.getByRole("button", { name: "Confirm and log meeting" }).click();
  await preview.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(preview).toHaveCount(0);
  await expect(page.getByText(title, { exact: true })).toHaveCount(1);
  await expect(page.getByText("single@example.org")).toHaveCount(0);
  await page.getByRole("button", { name: "Delete entry" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText(title, { exact: true })).toHaveCount(0);
});

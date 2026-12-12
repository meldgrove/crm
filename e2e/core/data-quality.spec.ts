import { readFile } from "node:fs/promises";
import { ADMIN_STATE, adminApi, expect, test, unique } from "./fixtures";

test.use({ storageState: ADMIN_STATE });

test("review missing fields and merge a pair without losing the website", async ({ page, browser }) => {
  const { api, dispose } = await adminApi(browser);
  const name = unique("Garden Group");
  const a = await api.post("/organizations", { name });
  const b = await api.post("/organizations", { name: name + " Inc", website: "https://garden.example.org" });
  const contact = await api.post("/contacts", { firstName: unique("Noaddress") });
  await dispose();
  await page.goto("/contacts");
  await page.getByRole("link", { name: "Data quality" }).click();
  await page.getByRole("link", { name: /Contacts without an email address/ }).click();
  await expect(page.getByRole("link", { name: contact.name }).first()).toBeVisible();
  await page.goto("/data-quality");
  const pair = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: a.name, exact: true }) })
    .filter({ hasText: b.name });
  await pair.getByRole("button", { name: "Review and merge" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/Keep Garden Group/)).toBeVisible();
  if (await dialog.getByText("Keep " + b.name, { exact: true }).isVisible())
    await dialog.getByRole("button", { name: "Switch records" }).click();
  await expect(dialog.getByText("Keep " + a.name, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Merge organizations" }).click();
  await expect(page).toHaveURL("/organizations/" + a.id);
  await expect(page.getByRole("link", { name: /Open the website garden.example.org/ })).toBeVisible();
});

test("review one contact's download and explicitly confirm anonymization at phone width", async ({
  page,
  browser,
}) => {
  const { api, dispose } = await adminApi(browser);
  const contact = await api.post("/contacts", {
    firstName: unique("River"),
    email: `river${Date.now()}@example.org`,
    notes: "Keep this out of the report",
  });
  await api.post("/activities", {
    entityType: "contact",
    entityId: contact.id,
    type: "note",
    body: "Quarterly call",
  });
  await dispose();
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/contacts/" + contact.id);
  await page.getByRole("button", { name: "Contact privacy" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Keep this out of the report")).toBeVisible();
  await expect(dialog.getByRole("checkbox", { name: /Keep this out/ })).not.toBeChecked();
  const file = page.waitForEvent("download");
  await dialog.getByRole("button", { name: /Download selected/ }).click();
  const json = await readFile(await (await file).path(), "utf8");
  expect(json).toContain(contact.email);
  expect(json).not.toContain("Keep this out");
  await dialog.getByRole("tab", { name: "Erase" }).click();
  const erase = dialog.getByRole("button", { name: "Anonymize" });
  await expect(erase).toBeDisabled();
  await dialog.getByRole("checkbox", { name: /I verified/ }).check();
  await erase.click();
  await expect(page).toHaveURL("/contacts");
  await page.goto("/admin/settings");
  await expect(page.getByText("Anonymized activities by year and type")).toBeVisible();
  await page.getByLabel("Contacts after deletion (days)").fill("60");
  await expect(page.getByRole("button", { name: "Save settings", exact: true })).toBeDisabled();
  await page.getByLabel(/I understand that nightly cleanup/).check();
  await expect(page.getByRole("button", { name: "Save settings", exact: true })).toBeEnabled();
});

import type { Page } from "@playwright/test";
import { ADMIN_STATE, adminApi, expect, test, unique } from "./fixtures";

type NewProperty = {
  label: string;
  type: "Text" | "Number" | "Date" | "Choice";
  options?: { label: string; color: string }[];
  searchable?: boolean;
};

/** Creates a contact property in /admin/properties, shown as a list column. */
async function createProperty(page: Page, property: NewProperty) {
  await page.getByRole("button", { name: "New property" }).first().click();
  const dialog = page.getByRole("dialog", { name: "New property" });
  await dialog.getByLabel("Label", { exact: true }).fill(property.label);
  await dialog.getByRole("combobox", { name: "Type" }).click();
  await page.getByRole("option", { name: property.type, exact: true }).click();
  for (const [index, option] of (property.options ?? []).entries()) {
    const number = index + 1;
    if (index > 0 || (await dialog.getByLabel(`Label of option ${number}`).count()) === 0) {
      await dialog.getByRole("button", { name: "Add option" }).click();
    }
    await dialog.getByLabel(`Label of option ${number}`).fill(option.label);
    await dialog.getByRole("combobox", { name: `Color of option ${number}` }).click();
    await page.getByRole("option", { name: option.color, exact: true }).click();
  }
  if (property.searchable) await dialog.getByRole("switch", { name: "Searchable" }).click();
  await dialog.getByRole("switch", { name: "In table" }).click();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Property created").last()).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(property.label, { exact: true })).toBeVisible();
}

test.describe("custom properties", () => {
  test.use({ storageState: ADMIN_STATE });

  test("contact properties appear in the form, detail, list columns, filters and search", async ({
    page,
    browser,
  }) => {
    const suffix = unique("").trim();
    const tier = `Tier ${suffix}`;
    const amount = `Pledge ${suffix}`;
    const joined = `Joined ${suffix}`;
    const skills = `Skills ${suffix}`;

    await page.goto("/admin/properties");
    await expect(page.getByRole("tab", { name: "Contacts", selected: true })).toBeVisible();
    await createProperty(page, {
      label: tier,
      type: "Choice",
      options: [
        { label: "Gold", color: "Amber" },
        { label: "Silver", color: "Gray" },
      ],
    });
    await createProperty(page, { label: amount, type: "Number" });
    await createProperty(page, { label: joined, type: "Date" });
    await createProperty(page, { label: skills, type: "Text", searchable: true });

    // The contact form offers every property.
    const lastName = unique("Okafor");
    await page.goto("/contacts/new");
    await page.getByLabel("First name").fill("Ada");
    await page.getByLabel("Last name").fill(lastName);
    await page.getByRole("combobox", { name: tier }).click();
    await page.getByRole("option", { name: "Gold" }).click();
    await page.getByLabel(amount).fill("250");
    await page.getByLabel(joined).fill("2025-04-12");
    await page.getByLabel(skills).fill("Carpentry and bookkeeping");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText(lastName);

    // The detail page shows the values.
    const main = page.locator("#main");
    await expect(main).toContainText(tier);
    await expect(main).toContainText("Gold");
    await expect(main).toContainText("250");
    await expect(main).toContainText("2025-04-12");
    await expect(main).toContainText("Carpentry and bookkeeping");

    // The list has a column per property.
    await page.goto("/contacts");
    for (const label of [tier, amount, joined, skills]) {
      await expect(page.getByRole("columnheader", { name: label })).toBeVisible();
    }
    const row = page.getByRole("row", { name: new RegExp(lastName) });
    await expect(row).toContainText("Gold");
    await expect(row).toContainText("250");
    await expect(row).toContainText("2025-04-12");

    // List search finds the searchable text property.
    await page.getByPlaceholder("Search Contacts").fill("bookkeeping");
    await expect(page.getByRole("row", { name: new RegExp(lastName) })).toBeVisible();
    await page.getByPlaceholder("Search Contacts").fill("");

    // Filter on the choice property.
    await page.getByRole("button", { name: "Filters" }).click();
    const filters = page.getByRole("dialog", { name: "Filters" });
    await filters.getByRole("button", { name: "Add condition" }).click();
    await filters.getByRole("combobox", { name: "Field" }).click();
    await page.getByRole("option", { name: tier }).click();
    await filters.getByRole("button", { name: "Value" }).click();
    await page.getByRole("checkbox", { name: "Gold" }).check();
    await page.keyboard.press("Escape");
    await filters.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByRole("button", { name: "Filters 1" })).toBeVisible();
    await expect(page.getByRole("row", { name: new RegExp(lastName) })).toBeVisible();
    await expect(page.getByRole("row")).toHaveCount(2);

    // Archiving hides a property from forms and lists; its values stay.
    await page.goto("/admin/properties");
    await page.getByRole("button", { name: `Archive ${skills}` }).click();
    await expect(page.getByText(`${skills} archived`)).toBeVisible();
    await page.goto("/contacts/new");
    await expect(page.getByLabel(tier)).toBeVisible();
    await expect(page.getByLabel(skills)).toHaveCount(0);

    // Keep later runs tidy: archive the other test properties too.
    const { api, dispose } = await adminApi(browser);
    const fields = (await api.get("/metadata/contact/custom-fields")) as { id: string; label: string }[];
    for (const field of fields.filter((item) => item.label.endsWith(suffix) && item.label !== skills)) {
      await api.post(`/metadata/custom-fields/${field.id}/archive`, {});
    }
    await dispose();
  });
});

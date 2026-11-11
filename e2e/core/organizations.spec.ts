import { ADMIN_STATE, adminApi, expect, pickRecord, test, unique } from "./fixtures";

test.describe("organizations", () => {
  test.use({ storageState: ADMIN_STATE });

  test("similar names warn; parents, linked contacts and their timeline", async ({ page, browser }) => {
    const token = Date.now().toString(36);
    const parentName = `Riverside Youth Club ${token}`;
    const { api, dispose } = await adminApi(browser);
    await api.post("/organizations", { name: parentName });
    const contact = await api.post("/contacts", { firstName: "Noor", lastName: unique("Haddad") });
    await api.post("/activities", {
      entityType: "contact",
      entityId: contact.id,
      type: "note",
      body: `Offered to coach on Thursdays ${token}`,
    });
    await dispose();

    // A similar name shows the existing organization before saving.
    await page.goto("/organizations");
    await page.getByRole("link", { name: "New organization" }).first().click();
    await page.getByRole("textbox", { name: "Name", exact: true }).fill(`Riverside Youth Clubs ${token}`);
    const similar = page.getByRole("status", { name: "Possible duplicates" });
    await expect(similar).toContainText(parentName);
    await expect(similar).toContainText("Similar name");

    // Make it a child of the existing one instead.
    const childName = `Riverside Youth Club North ${token}`;
    await page.getByRole("textbox", { name: "Name", exact: true }).fill(childName);
    await pickRecord(page, page, "Parent organization", parentName);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(childName);
    const structure = page.getByRole("region", { name: "Parent organization" });
    await expect(structure).toContainText(parentName);

    // The parent lists the child.
    await page.getByRole("link", { name: parentName }).first().click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(parentName);
    await expect(page.getByRole("region", { name: "Child organizations" })).toContainText(childName);

    // Link a contact with a role.
    await page.getByRole("button", { name: "Add contact" }).click();
    const dialog = page.getByRole("dialog", { name: "Add a contact" });
    await pickRecord(page, dialog, "Contact", contact.lastName!);
    await dialog.getByLabel("Role").fill("Volunteer coach");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Contact linked")).toBeVisible();
    const contacts = page.getByRole("listitem").filter({ hasText: contact.name });
    await expect(contacts).toContainText("Volunteer coach");

    // The contact shows the organization.
    await page.getByRole("link", { name: contact.name }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(contact.name);
    await expect(page.locator("#main")).toContainText(parentName);
    await page.goBack();

    // The organization's timeline includes what happened with linked contacts.
    await page.getByRole("tab", { name: "Timeline" }).click();
    await expect(page.getByRole("switch", { name: "Include linked contacts" })).toBeChecked();
    await expect(page.getByText(`Offered to coach on Thursdays ${token}`)).toBeVisible();
    await page.getByRole("switch", { name: "Include linked contacts" }).click();
    await expect(page.getByText(`Offered to coach on Thursdays ${token}`)).toHaveCount(0);
  });
});

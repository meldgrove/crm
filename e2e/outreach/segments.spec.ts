import { ADMIN_STATE } from "../support/accounts";
import { uniqueEmail } from "../support/mailpit";
import { api, createContact, createStaticSegment, unique } from "./api";
import { expect, test } from "./fixtures";

test.use({ storageState: ADMIN_STATE });

test("a contact joins a segment and the segment becomes a mailing audience", async ({ page }) => {
  const suffix = unique();
  const contact = await createContact(page, {
    firstName: "Ada",
    lastName: `Example${suffix}`,
    email: uniqueEmail("member"),
  });
  const segment = await createStaticSegment(page, `Volunteers ${suffix}`, []);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(`/contacts/${contact.id}`);
  await page.getByRole("button", { name: "Add to segment" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Segment", { exact: true }).click();
  await page.keyboard.type(suffix);
  await page.getByRole("option", { name: segment.name }).click();
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("link", { name: segment.name }).click();
  await expect(page.getByText(/^1 contact you can read, counted/)).toBeVisible();
  await expect(page.getByText("1 contact you can read", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "New mailing", exact: true }).click();
  await expect(page.getByText(segment.name, { exact: true })).toBeVisible();
  await page.getByLabel("Name", { exact: true }).fill(`News ${suffix}`);
  await page.getByLabel("Subject").fill("Volunteer news");
  await page.getByRole("textbox", { name: "Message" }).fill("Hello volunteers");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("radio", { name: /^Segment/ })).toBeChecked();
  await expect(page.getByRole("combobox", { name: "Segment" })).toContainText(segment.name);
  await expect(page.getByRole("region", { name: "Recipients" })).toContainText(contact.email!);
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Segment" })).toContainText(segment.name);

  await page.goto(`/contacts/${contact.id}`);
  await page.getByRole("button", { name: `Remove contact from “${segment.name}”` }).click();
  await expect(page.getByRole("link", { name: segment.name })).toHaveCount(0);
  await page.goto(`/segments/${segment.id}`);
  await expect(page.getByText("No contacts yet")).toBeVisible();
  // The draft keeps the segment ID, so a change in membership changes its audience.
  await page.getByRole("link", { name: `News ${suffix}` }).click();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("region", { name: "Recipients" })).toContainText(
    "Nobody would receive this mailing yet.",
  );
});

test("a dynamic segment counts matching contacts live and can be copied as a static one", async ({
  page,
}) => {
  const suffix = unique();
  const city = `Rivertown${suffix}`;
  for (const firstName of ["Ash", "Briar", "Cedar"]) {
    await createContact(page, {
      firstName,
      lastName: `Dyn${suffix}`,
      email: uniqueEmail("dyn"),
      addressCity: city,
    });
  }
  await createContact(page, { firstName: "Dale", lastName: `Dyn${suffix}`, email: uniqueEmail("dyn") });

  await page.goto("/segments");
  await page.getByRole("link", { name: "New segment" }).first().click();
  await page.getByLabel("Name").fill(`Rivertown ${suffix}`);
  await page.getByLabel(/^Dynamic/).check();
  await page.getByRole("button", { name: "Add condition" }).click();
  await page.getByRole("combobox", { name: "Field" }).click();
  await page.getByRole("option", { name: "City", exact: true }).click();
  await page.getByRole("combobox", { name: "Condition" }).click();
  await page.getByRole("option", { name: "is", exact: true }).click();
  await page.getByRole("textbox", { name: "Value" }).fill(city);
  await expect(page.getByText("3 matching contacts you can read")).toBeVisible();
  await page.getByRole("button", { name: "Create segment" }).click();
  await expect(page.getByText("Segment created")).toBeVisible();

  await expect(page.getByRole("heading", { name: `Rivertown ${suffix}`, level: 1 })).toBeVisible();
  await expect(page.getByText("3 contacts you can read", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(`Dyn${suffix}`) })).toHaveCount(3);

  // A snapshot keeps today's members.
  await page.getByRole("button", { name: "Copy as static segment" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name of the copy").fill(`Rivertown copy ${suffix}`);
  await dialog.getByRole("button", { name: "Copy as static segment" }).click();
  await expect(page.getByText("Static copy created")).toBeVisible();
  await expect(page.getByRole("heading", { name: `Rivertown copy ${suffix}`, level: 1 })).toBeVisible();
  await expect(page.getByText("Static", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(`Dyn${suffix}`) })).toHaveCount(3);
});

test("contacts selected in the list are added to a new static segment", async ({ page }) => {
  const suffix = unique();
  for (const firstName of ["Elm", "Fern", "Gale"]) {
    await createContact(page, { firstName, lastName: `Bulk${suffix}`, email: uniqueEmail("bulk") });
  }
  await page.goto(`/contacts?q=Bulk${suffix}`);
  await expect(page.getByRole("row").filter({ hasText: `Bulk${suffix}` })).toHaveCount(3);
  await page.getByRole("checkbox", { name: "Select all rows on this page" }).check();
  await expect(page.getByText("3 selected")).toBeVisible();
  await page.getByRole("button", { name: "Add to segment" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Segment").click();
  await page.getByRole("option", { name: "New static segment" }).click();
  await dialog.getByLabel("Name of the new segment").fill(`Bulk ${suffix}`);
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText(`3 contacts added to “Bulk ${suffix}”`)).toBeVisible();

  await page.goto("/segments");
  await page.getByRole("searchbox").fill(`Bulk ${suffix}`);
  await page.getByRole("link", { name: `Bulk ${suffix}` }).click();
  await expect(page.getByText("3 contacts you can read", { exact: true })).toBeVisible();
  // Remove one member again.
  await page.getByRole("button", { name: `Remove Elm Bulk${suffix} from the segment` }).click();
  await expect(page.getByText(`Elm Bulk${suffix} removed`)).toBeVisible();
  await expect(page.getByText("2 contacts you can read", { exact: true })).toBeVisible();
});

test("the conditions of a dynamic segment are changed and saved; a segment is deleted", async ({ page }) => {
  const suffix = unique();
  const city = `Lakeside${suffix}`;
  for (const [firstName, tag] of [
    ["Hazel", "donor"],
    ["Iris", "volunteer"],
  ] as const) {
    await createContact(page, {
      firstName,
      lastName: `Cond${suffix}`,
      email: uniqueEmail("cond"),
      addressCity: city,
      tags: [tag],
    });
  }
  const segment = await api<{ id: string }>(page, "POST", "/segments", {
    name: `Lakeside ${suffix}`,
    type: "dynamic",
    filters: {
      connector: "and",
      groups: [{ connector: "and", rules: [{ field: "addressCity", operator: "equals", value: city }] }],
    },
  });
  await page.goto(`/segments/${segment.id}`);
  await expect(page.getByText("2 contacts you can read", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Add condition" }).first().click();
  await page.getByRole("combobox", { name: "Field" }).nth(1).click();
  await page.getByRole("option", { name: "First name", exact: true }).click();
  await page.getByRole("combobox", { name: "Condition" }).nth(1).click();
  await page.getByRole("option", { name: "is", exact: true }).click();
  await page.getByRole("textbox", { name: "Value" }).nth(1).fill("Iris");
  await expect(page.getByText("The conditions have unsaved changes.")).toBeVisible();
  await expect(page.getByText("1 matching contact you can read")).toBeVisible();
  await page.getByRole("button", { name: "Save conditions" }).click();
  await expect(page.getByText("Conditions saved")).toBeVisible();
  await expect(page.getByText("1 contact you can read", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(`Iris Cond${suffix}`) })).toBeVisible();

  await page.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("Segment deleted")).toBeVisible();
  await expect(page).toHaveURL(/\/segments$/);
});

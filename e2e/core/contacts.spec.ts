import { readFile } from "node:fs/promises";
import { ADMIN_STATE, adminApi, expect, pickRecord, test, unique } from "./fixtures";

test.describe("contacts", () => {
  test.use({ storageState: ADMIN_STATE });

  test("create with an organization, edit, and keep a timeline", async ({ page, browser }) => {
    const { api, dispose } = await adminApi(browser);
    const organization = await api.post("/organizations", { name: unique("Harbor Food Bank") });
    await dispose();
    const lastName = unique("Lindqvist");

    await page.goto("/contacts");
    await page.getByRole("link", { name: "New contact" }).first().click();
    await expect(page).toHaveURL(/\/contacts\/new$/);
    await page.getByLabel("First name").fill("Mira");
    await page.getByLabel("Last name").fill(lastName);
    const email = `mira.${Date.now()}@example.org`;
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Job title").fill("Volunteer coordinator");
    await pickRecord(page, page, "Organization", organization.name);
    await page.getByLabel("Role").fill("Coordinator");
    await page.getByRole("button", { name: "Save", exact: true }).click();

    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Mira ${lastName}`);
    const contactUrl = page.url();
    await expect(page.getByText(`Volunteer coordinator · ${organization.name}`)).toBeVisible();
    await expect(page.getByRole("link", { name: organization.name }).first()).toBeVisible();

    // Edit on the edit page.
    await page.getByRole("link", { name: "Edit" }).click();
    await expect(page).toHaveURL(/\/edit$/);
    await page.getByLabel("Job title").fill("Volunteer lead");
    await page.getByLabel("City").fill("Springfield");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page).toHaveURL(contactUrl);
    await expect(page.getByText(`Volunteer lead · ${organization.name}`)).toBeVisible();
    await expect(page.locator("#main")).toContainText("Springfield");

    // Timeline: add, edit and delete a note.
    await page.getByRole("tab", { name: "Timeline" }).click();
    await page.getByLabel("Text").fill("Met at the spring fair; wants to help with sorting.");
    await page.getByRole("button", { name: "Add note" }).click();
    const entry = page.getByRole("article").filter({ hasText: "Met at the spring fair" });
    await expect(entry).toBeVisible();
    await entry.getByRole("button", { name: "Edit entry" }).click();
    await page
      .locator("form")
      .filter({ has: page.getByRole("button", { name: "Save" }) })
      .getByLabel("Text")
      .fill("Met at the spring fair; will help with sorting on Saturdays.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const edited = page.getByRole("article").filter({ hasText: "on Saturdays" });
    await expect(edited).toBeVisible();
    await edited.getByRole("button", { name: "Delete entry" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await expect(page.getByRole("article").filter({ hasText: "on Saturdays" })).toHaveCount(0);

    // History (administrators) lists the changes.
    await page.getByRole("tab", { name: "History" }).click();
    await expect(page.locator("#main")).toContainText("Volunteer lead");

    // Another contact can't take the same address; the form says why.
    await page.goto("/contacts/new");
    await page.getByLabel("First name").fill("Second");
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Another contact uses ${email}`).first()).toBeVisible();
    await expect(page.getByText(/changed this record/)).toHaveCount(0);
    await expect(page).toHaveURL(/\/contacts\/new$/);
  });
  test("inline cell edits of text, choice, date and tags, and a conflict", async ({ page, browser }) => {
    const { api, dispose } = await adminApi(browser);
    const suffix = unique("").trim().replace(/\W/g, "");
    const status = await api.post("/metadata/contact/custom-fields", {
      key: `status_${suffix}`,
      label: `Status ${suffix}`,
      type: "select",
      options: [
        { value: "active", label: "Active", color: "green" },
        { value: "paused", label: "Paused", color: "gray" },
      ],
    });
    const lastName = unique("Inline");
    const contact = await api.post("/contacts", { firstName: "Ines", lastName, jobTitle: "Driver" });

    await page.goto(
      `/contacts?q=${encodeURIComponent(lastName)}&columns=name,jobTitle,birthday,tags,custom.${status.key}`,
    );
    const row = page.getByRole("row", { name: new RegExp(lastName) });
    await expect(row).toContainText("Driver");

    // Text: Enter saves.
    await row.getByRole("button", { name: "Edit Job title" }).click();
    await row.getByRole("textbox", { name: "Edit Job title" }).fill("Route planner");
    await row.getByRole("textbox", { name: "Edit Job title" }).press("Enter");
    await expect(row.getByRole("button", { name: "Edit Job title" })).toHaveText("Route planner");

    // Choice: picking an option saves.
    await row.getByRole("button", { name: `Edit ${status.label}` }).click();
    await page.getByRole("option", { name: "Active" }).click();
    await expect(row.getByRole("button", { name: `Edit ${status.label}` })).toHaveText("Active");

    // Date.
    await row.getByRole("button", { name: "Edit Birthday" }).click();
    await row.getByLabel("Edit Birthday").fill("1990-05-17");
    await row.getByLabel("Edit Birthday").press("Enter");
    await expect(row.getByRole("button", { name: "Edit Birthday" })).toHaveText("1990-05-17");

    // Tags: add two and apply.
    await row.getByRole("button", { name: "Edit Tags" }).click();
    const tags = page.getByRole("dialog", { name: "Edit Tags" });
    await tags.getByRole("combobox", { name: "Tags" }).fill("driver");
    await tags.getByRole("combobox", { name: "Tags" }).press("Enter");
    await tags.getByRole("combobox", { name: "Tags" }).fill("weekend");
    await tags.getByRole("combobox", { name: "Tags" }).press("Enter");
    await tags.getByRole("button", { name: "Apply" }).click();
    await expect(row.getByRole("button", { name: "Edit Tags" })).toContainText("driver");
    await expect(row.getByRole("button", { name: "Edit Tags" })).toContainText("weekend");

    const saved = await api.get(`/contacts/${contact.id}`);
    expect(saved).toMatchObject({
      jobTitle: "Route planner",
      birthday: "1990-05-17",
      tags: expect.arrayContaining(["driver", "weekend"]),
      customFields: { [status.key]: "active" },
    });

    // Someone else edits the contact meanwhile: the cell keeps our draft until we reload.
    await api.patch(`/contacts/${contact.id}`, { jobTitle: "Dispatcher", version: saved.version });
    await row.getByRole("button", { name: "Edit Job title" }).click();
    await row.getByRole("textbox", { name: "Edit Job title" }).fill("Mechanic");
    await row.getByRole("textbox", { name: "Edit Job title" }).press("Enter");
    await expect(page.getByText("Someone else changed this record.", { exact: false })).toBeVisible();
    await expect(row.getByText("Mechanic", { exact: true })).toBeVisible();
    await row.getByRole("button", { name: "Reload" }).click();
    await expect(row.getByRole("button", { name: "Edit Job title" })).toHaveText("Dispatcher");
    expect((await api.get(`/contacts/${contact.id}`)).jobTitle).toBe("Dispatcher");

    await api.post(`/metadata/custom-fields/${status.id}/archive`, {});
    await dispose();
  });

  test("list search ignores accents; filters with groups, sorting and columns", async ({ page, browser }) => {
    const { api, dispose } = await adminApi(browser);
    const token = `t${Date.now().toString(36)}`;
    const anke = await api.post("/contacts", {
      firstName: `Anke${token}`,
      lastName: "Müller",
      addressCity: "Hamburg",
      tags: [token],
    });
    const bert = await api.post("/contacts", {
      firstName: `Bert${token}`,
      lastName: "Schmidt",
      addressCity: "Lisbon",
      tags: [token],
    });
    const cora = await api.post("/contacts", {
      firstName: `Cora${token}`,
      lastName: "Weiß",
      addressCity: "Hamburg",
      jobTitle: "Treasurer",
      tags: [token],
    });
    await dispose();
    const rowOf = (contact: { name: string }) => page.getByRole("row", { name: new RegExp(contact.name) });

    // Search without the umlaut finds Müller.
    await page.goto("/contacts");
    await page.getByRole("searchbox", { name: "Search this list" }).fill(`Muller ${token}`);
    await expect(rowOf(anke)).toBeVisible();
    await expect(rowOf(bert)).toHaveCount(0);
    await page.getByRole("searchbox", { name: "Search this list" }).fill(`Weiss`);
    await expect(rowOf(cora)).toBeVisible();
    await expect(rowOf(anke)).toHaveCount(0);

    // Two groups: tagged with the token AND (in Lisbon OR treasurer).
    await page.getByRole("searchbox", { name: "Search this list" }).fill("");
    await expect(page).not.toHaveURL(/q=/);
    await page.getByRole("button", { name: "Filters" }).click();
    const filters = page.getByRole("dialog", { name: "Filters" });
    await filters.getByRole("button", { name: "Add condition" }).click();
    let condition = filters.getByRole("listitem", { name: "Condition 1" });
    await condition.getByRole("combobox", { name: "Field" }).click();
    await page.getByRole("option", { name: "Tags", exact: true }).click();
    await condition.getByRole("combobox", { name: "Value" }).fill(token);
    await condition.getByRole("combobox", { name: "Value" }).press("Enter");

    await filters.getByRole("button", { name: "Add group" }).click();
    const group2 = filters.getByRole("region", { name: "Group 2" });
    condition = group2.getByRole("listitem", { name: "Condition 1" });
    await condition.getByRole("combobox", { name: "Field" }).click();
    await page.getByRole("option", { name: "City", exact: true }).click();
    await condition.getByRole("combobox", { name: "Condition" }).click();
    await page.getByRole("option", { name: "is", exact: true }).click();
    await condition.getByRole("textbox", { name: "Value" }).fill("Lisbon");
    await group2.getByRole("button", { name: "Add condition" }).click();
    condition = group2.getByRole("listitem", { name: "Condition 2" });
    await condition.getByRole("combobox", { name: "Field" }).click();
    await page.getByRole("option", { name: "Job title", exact: true }).click();
    await condition.getByRole("textbox", { name: "Value" }).fill("Treasurer");
    await group2.getByRole("radio", { name: "Or" }).click();
    await filters.getByRole("button", { name: "Apply" }).click();

    await expect(rowOf(bert)).toBeVisible();
    await expect(rowOf(cora)).toBeVisible();
    await expect(rowOf(anke)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Filters/ })).toContainText("3");

    // Sorting by name, ascending then descending.
    await page.getByRole("button", { name: "Sort by Name" }).click();
    await expect(page.getByRole("columnheader", { name: "Sort by Name" })).toHaveAttribute(
      "aria-sort",
      "ascending",
    );
    const names = page.getByRole("table").locator("tbody tr td:nth-child(2)");
    await expect(names).toHaveText([bert.name, cora.name]);
    await page.getByRole("button", { name: "Sort by Name" }).click();
    await expect(names).toHaveText([cora.name, bert.name]);

    // The column chooser shows and hides columns.
    await page.getByRole("button", { name: "Columns" }).click();
    await page.getByRole("checkbox", { name: "Show City" }).click();
    await expect(page.getByRole("checkbox", { name: "Hide City" })).toBeChecked();
    await expect(page.getByRole("columnheader", { name: "Sort by City" })).toBeVisible();
    await page.getByRole("checkbox", { name: "Hide Phone" }).click();
    await expect(page.getByRole("checkbox", { name: "Show Phone" })).not.toBeChecked();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("columnheader", { name: /Phone/ })).toHaveCount(0);
    await expect(rowOf(bert)).toContainText("Lisbon");

    // The whole list state lives in the URL and survives a reload.
    await page.reload();
    await expect(page.getByRole("columnheader", { name: "Sort by City" })).toBeVisible();
    await expect(names).toHaveText([cora.name, bert.name]);
  });

  test("saved views: save, make default and share", async ({ page, browser, newSession, colleague }) => {
    const { api, dispose } = await adminApi(browser);
    const token = `v${Date.now().toString(36)}`;
    const city = `Bremen ${token}`;
    const kept = await api.post("/contacts", {
      firstName: "Hana",
      lastName: `Ito ${token}`,
      addressCity: city,
    });
    await api.post("/contacts", { firstName: "Olaf", lastName: `Berg ${token}`, addressCity: "Kiel" });
    await api.delete("/views/default/contact");
    await dispose();
    const viewName = unique("Bremen people");

    // A view keeps filters, sorting and columns (not the search box).
    await page.goto("/contacts");
    await page.getByRole("button", { name: "Filters" }).click();
    const filters = page.getByRole("dialog", { name: "Filters" });
    await filters.getByRole("button", { name: "Add condition" }).click();
    await filters.getByRole("combobox", { name: "Field" }).click();
    await page.getByRole("option", { name: "City", exact: true }).click();
    await filters.getByRole("textbox", { name: "Value" }).fill(city);
    await filters.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByRole("row", { name: new RegExp(kept.name) })).toBeVisible();
    await expect(page.getByRole("row")).toHaveCount(2);

    // Save the list as a view.
    await page.getByRole("button", { name: "All records" }).click();
    await page.getByRole("menuitem", { name: "Save as new view…" }).click();
    const dialog = page.getByRole("dialog", { name: "Save view" });
    await dialog.getByLabel("Name").fill(viewName);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("button", { name: viewName })).toBeVisible();

    // Make it the personal default: /contacts opens it.
    await page.getByRole("button", { name: viewName }).click();
    await page.getByRole("menuitem", { name: "Make my default" }).click();
    await expect(page.getByText("This view now opens by default")).toBeVisible();
    await page.goto("/contacts");
    await expect(page.getByRole("button", { name: viewName })).toBeVisible();
    await expect(page.getByRole("row")).toHaveCount(2);
    await expect(page.getByRole("row", { name: new RegExp(kept.name) })).toBeVisible();

    // Share it; a colleague finds it in their menu.
    await page.getByRole("button", { name: viewName }).click();
    await page.getByRole("menuitem", { name: "Share with everyone" }).click();
    await expect(page.getByText("View updated")).toBeVisible();
    const other = await newSession(colleague.state);
    await other.page.goto("/contacts");
    await other.page.getByRole("button", { name: "All records" }).click();
    await other.page.getByRole("menuitem", { name: viewName }).click();
    await expect(other.page.getByRole("button", { name: viewName })).toBeVisible();
    await expect(other.page).toHaveURL(/view=/);
    await other.page.getByRole("button", { name: viewName }).click();
    await expect(other.page.getByRole("menuitem", { name: "Delete view…" })).toHaveCount(0);
    await other.page.keyboard.press("Escape");

    // Back to all records for the administrator.
    await page.goto("/contacts");
    await page.getByRole("button", { name: viewName }).click();
    await page.getByRole("menuitem", { name: "Remove my default" }).click();
    await expect(page.getByText("Default view removed")).toBeVisible();
  });

  test("preview, CSV export and bulk tags, owner and delete", async ({ page, browser, colleague }) => {
    const owner = colleague;
    const { api, dispose } = await adminApi(browser);
    const token = `b${Date.now().toString(36)}`;
    const people = [];
    for (const first of ["Ada", "Bo", "Cy"]) {
      people.push(
        await api.post("/contacts", { firstName: first, lastName: `Bulk ${token}`, jobTitle: "Helper" }),
      );
    }
    await dispose();
    const rowOf = (contact: { name: string }) => page.getByRole("row", { name: new RegExp(contact.name) });

    await page.goto(`/contacts?q=${token}`);
    await expect(page.getByRole("row")).toHaveCount(4);

    // The preview sheet shows key facts and links to the record.
    await page.getByRole("button", { name: `Preview ${people[0]!.name}` }).click();
    const preview = page.getByRole("dialog", { name: people[0]!.name });
    await expect(preview).toContainText("Helper");
    await expect(page).toHaveURL(/preview=/);
    await preview.getByRole("link", { name: "Open full record" }).click();
    await expect(page).toHaveURL(new RegExp(`/contacts/${people[0]!.id}$`));
    await page.goBack();
    await page.keyboard.press("Escape");
    await expect(page).not.toHaveURL(/preview=/);

    // Export the current view as CSV.
    const downloading = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export CSV" }).click();
    await page.getByRole("menuitem", { name: "Current view (all pages)" }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/\.csv$/);
    const csv = await readFile((await download.path())!, "utf8");
    for (const person of people) expect(csv).toContain(person.name);
    expect(csv.split(/\r?\n/)[0]).toContain("Name");
    expect(csv.trim().split(/\r?\n/)).toHaveLength(4);

    // Bulk: tag everyone.
    await page.getByRole("checkbox", { name: "Select all rows on this page" }).check();
    await expect(page.getByText("3 selected")).toBeVisible();
    await page.getByRole("button", { name: "Add tags" }).click();
    let dialog = page.getByRole("dialog", { name: "Add tags to 3 records" });
    await dialog.getByLabel("Tags").fill(`bulk-${token}`);
    await dialog.getByLabel("Tags").press("Enter");
    await dialog.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByText("3 records updated")).toBeVisible();
    for (const person of people) await expect(rowOf(person)).toContainText(`bulk-${token}`);

    // Bulk: give two of them another owner.
    await page.getByRole("button", { name: "Clear selection" }).click();
    await page.getByRole("checkbox", { name: `Select ${people[0]!.name}` }).check();
    await page.getByRole("checkbox", { name: `Select ${people[1]!.name}` }).check();
    await page.getByRole("button", { name: "Change owner" }).click();
    dialog = page.getByRole("dialog", { name: "Change the owner of 2 records" });
    await dialog.getByRole("combobox", { name: "Owner" }).click();
    await page.getByPlaceholder("Search people").fill(owner.name);
    await page.getByRole("option", { name: new RegExp(owner.name) }).click();
    await dialog.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByText("2 records updated")).toBeVisible();
    await expect(rowOf(people[0]!)).toContainText(owner.name);
    await expect(rowOf(people[1]!)).toContainText(owner.name);
    await expect(rowOf(people[2]!)).not.toContainText(owner.name);

    // Bulk: delete one.
    await page.getByRole("button", { name: "Clear selection" }).click();
    await page.getByRole("checkbox", { name: `Select ${people[2]!.name}` }).check();
    await page.getByRole("button", { name: "Delete" }).click();
    await page
      .getByRole("alertdialog", { name: "Delete 1 record?" })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(rowOf(people[2]!)).toHaveCount(0);
    await expect(page.getByRole("row")).toHaveCount(3);
  });

  test("duplicates are found and merged", async ({ page, browser }) => {
    const { api, dispose } = await adminApi(browser);
    const email = `dup.${Date.now().toString(36)}@example.org`;
    const lastName = unique("Duplicate");
    const first = await api.post("/contacts", { firstName: "Theo", lastName, email, jobTitle: "Gardener" });
    await api.post("/contacts", { firstName: "Theo", lastName, phone: "+1 555 0100" });
    await dispose();

    await page.goto("/contacts");
    await page.getByRole("link", { name: "Duplicates" }).click();
    await expect(page.getByRole("heading", { name: "Possible duplicates" })).toBeVisible();
    const pair = page.getByRole("listitem").filter({ hasText: email }).first();
    await expect(pair).toContainText("Similar name");
    await pair.getByRole("button", { name: "Review" }).click();

    const dialog = page.getByRole("dialog", { name: "Merge contacts" });
    await dialog
      .getByRole("radio", { name: `Keep ${first.name}` })
      .first()
      .check();
    await expect(dialog).toContainText("Gardener");
    await expect(dialog).toContainText("+1 555 0100");
    await dialog.getByRole("button", { name: "Merge" }).click();
    await expect(page.getByText("Contacts merged")).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: email })).toHaveCount(0);

    // One contact remains with the values of both.
    await page.goto(`/contacts?q=${encodeURIComponent(lastName)}`);
    await expect(page.getByRole("row")).toHaveCount(2);
    await page.getByRole("link", { name: first.name }).click();
    await expect(page.locator("#main")).toContainText("Gardener");
    await expect(page.locator("#main")).toContainText("+1 555 0100");
  });

  test("sharing a contact with a colleague gives them access", async ({
    page,
    browser,
    newSession,
    colleague,
  }) => {
    const person = colleague;
    const other = await newSession(colleague.state);
    const { api, dispose } = await adminApi(browser);
    const contact = await api.post("/contacts", { firstName: "Private", lastName: unique("Person") });
    await dispose();

    // Not visible to the colleague yet.
    await other.page.goto(`/contacts/${contact.id}`);
    await expect(other.page.getByRole("heading", { level: 1, name: contact.name })).toHaveCount(0);
    await expect(other.page.locator("#main")).toContainText(/not found|unavailable|doesn't exist/i);

    // Share with edit rights.
    await page.goto(`/contacts/${contact.id}`);
    await page.getByRole("button", { name: "Share" }).click();
    const dialog = page.getByRole("dialog", { name: `Share “${contact.name}”` });
    await dialog.getByRole("combobox", { name: "Add people or teams" }).click();
    await page.getByPlaceholder("Search people").fill(person.name);
    await page.getByRole("option", { name: new RegExp(person.name) }).click();
    await dialog.getByRole("combobox", { name: `Access of ${person.name}` }).click();
    await page.getByRole("option", { name: "Can edit" }).click();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Sharing saved")).toBeVisible();

    // The colleague now sees and edits it.
    await other.page.reload();
    await expect(other.page.getByRole("heading", { level: 1 })).toHaveText(contact.name);
    await expect(other.page.getByRole("link", { name: "Edit" })).toBeVisible();
    await other.page.goto(`/contacts?q=${encodeURIComponent(contact.lastName!)}`);
    await expect(other.page.getByRole("row", { name: new RegExp(contact.name) })).toBeVisible();
  });

  test("a new owner is notified; deleting can be undone", async ({
    page,
    browser,
    newSession,
    colleague,
  }) => {
    const person = colleague;
    const other = await newSession(colleague.state);
    const { api, dispose } = await adminApi(browser);
    const contact = await api.post("/contacts", { firstName: "Owned", lastName: unique("Contact") });
    await dispose();

    // Assign the contact to the colleague from the details card.
    await page.goto(`/contacts/${contact.id}`);
    await page.getByRole("button", { name: "Edit Owner" }).click();
    await page.getByPlaceholder("Search people").fill(person.name);
    await page.getByRole("option", { name: new RegExp(person.name) }).click();
    await expect(page.getByRole("button", { name: "Edit Owner" })).toHaveText(person.name);

    await other.page.goto("/");
    const bell = other.page.getByRole("button", { name: /^Notifications, \d+ unread$/ });
    await expect(bell).toBeVisible();
    await bell.click();
    const item = other.page
      .getByRole("list", { name: "Notifications" })
      .getByRole("listitem")
      .filter({ hasText: contact.name });
    await expect(item).toContainText("Assigned to you");
    await expect(item).toContainText(contact.name);
    await item.getByRole("link").first().click();
    await expect(other.page).toHaveURL(new RegExp(`/contacts/${contact.id}$`));

    // Delete, then undo from the message.
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await expect(page).toHaveURL(/\/contacts$/);
    const toast = page.getByRole("listitem").filter({ hasText: `“${contact.name}” deleted` });
    await toast.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText("Contact restored")).toBeVisible();
    await page.goto(`/contacts?q=${encodeURIComponent(contact.lastName!)}`);
    await expect(page.getByRole("row", { name: new RegExp(contact.name) })).toBeVisible();
  });
});

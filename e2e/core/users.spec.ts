import { ADMIN_STATE, adminApi, expect, invitePerson, signIn, test, unique } from "./fixtures";

test.describe("administration of people", () => {
  test.use({ storageState: ADMIN_STATE });

  test("an ordinary admin can manage people without managing integrations or superadmins", async ({
    page,
    newSession,
  }) => {
    const { page: admin } = await newSession();
    await invitePerson(page, admin, { name: unique("Alex Admin"), role: "Administrator" });
    await admin.getByRole("link", { name: "Open the administration" }).click();
    await expect(admin.getByRole("button", { name: "Invite person" })).toBeVisible();
    await expect(admin.getByRole("button", { name: "Avery Admin" })).toBeDisabled();
    const nav = admin.getByRole("navigation", { name: "Administration" });
    for (const name of ["Webhooks", "Audit log", "API keys", "Email accounts"]) {
      await expect(nav.getByRole("link", { name })).toHaveCount(0);
    }
    await nav.getByRole("link", { name: "Suppressions" }).click();
    await expect(admin.getByRole("heading", { name: "Suppressions", level: 1 })).toBeVisible();
    await expect(admin.getByRole("tab", { name: "Accounts" })).toHaveCount(0);
  });

  test("invited members and viewers sign in with the role they were given", async ({
    page,
    browser,
    newSession,
  }) => {
    // A team record both of them can see.
    const { api, dispose } = await adminApi(browser);
    const team = await api.post("/teams", { name: unique("Field team") });
    const contact = await api.post("/contacts", {
      firstName: "Rowan",
      lastName: unique("Readable"),
      teamId: team.id,
    });
    await dispose();

    const memberSession = await newSession();
    const member = await invitePerson(page, memberSession.page, {
      name: unique("Morgan Member"),
      role: "Member",
      teams: [team.name],
    });
    const viewerSession = await newSession();
    const viewer = await invitePerson(page, viewerSession.page, {
      name: unique("Vic Viewer"),
      role: "Viewer",
      teams: [team.name],
    });

    // The administrator sees both in the user list with their roles.
    await page.goto("/admin/users");
    await expect(page.getByRole("row", { name: new RegExp(member.name) })).toContainText("Member");
    await expect(page.getByRole("row", { name: new RegExp(viewer.name) })).toContainText("Viewer");
    await expect(page.getByRole("row", { name: new RegExp(viewer.name) })).toContainText("Active");

    // A member can create records but has no administration.
    const asMember = memberSession.page;
    await asMember.goto("/contacts");
    await expect(asMember.getByRole("link", { name: "New contact" }).first()).toBeVisible();
    await expect(asMember.getByRole("link", { name: contact.name })).toBeVisible();
    await expect(asMember.getByRole("link", { name: "Open the administration" })).toHaveCount(0);
    await asMember.goto(`/contacts/${contact.id}`);
    await expect(asMember.getByRole("link", { name: /^Edit/ })).toBeVisible();

    // A viewer reads but finds no way to change anything.
    const asViewer = viewerSession.page;
    await asViewer.goto("/contacts");
    await expect(asViewer.getByRole("heading", { name: "Contacts" })).toBeVisible();
    await expect(asViewer.getByRole("link", { name: contact.name })).toBeVisible();
    await expect(asViewer.getByRole("button", { name: "New contact" })).toHaveCount(0);
    await expect(asViewer.getByRole("link", { name: "New contact" })).toHaveCount(0);
    await expect(asViewer.getByRole("button", { name: "Export CSV" })).toHaveCount(0);
    const viewerRow = asViewer.getByRole("row", { name: new RegExp(contact.name) });
    await expect(viewerRow.getByRole("button", { name: /^Edit / })).toHaveCount(0);
    await viewerRow.getByRole("checkbox").check();
    await expect(asViewer.getByRole("button", { name: "Add tags" })).toHaveCount(0);
    await expect(asViewer.getByRole("button", { name: "Delete" })).toHaveCount(0);
    await asViewer.goto(`/contacts/${contact.id}`);
    await expect(asViewer.getByRole("heading", { level: 1 })).toContainText("Rowan");
    await expect(asViewer.getByRole("button", { name: /^Edit/ })).toHaveCount(0);
    await expect(asViewer.getByRole("link", { name: /^Edit/ })).toHaveCount(0);
    await expect(asViewer.getByRole("button", { name: "More actions" })).toHaveCount(0);
    await expect(asViewer.getByRole("button", { name: "Share" })).toHaveCount(0);
    await expect(asViewer.getByText("Read only", { exact: true })).toBeVisible();
    await asViewer.getByRole("tab", { name: "Timeline" }).click();
    await expect(asViewer.getByRole("button", { name: "Add note" })).toHaveCount(0);
    // The server refuses changes as well.
    const refused = await asViewer.request.patch(`/api/v1/contacts/${contact.id}`, {
      headers: { origin: test.info().project.use.baseURL! },
      data: { jobTitle: "Changed by a viewer" },
    });
    expect(refused.status()).toBe(403);
    await asViewer.goto("/admin/users");
    await expect(asViewer.getByRole("heading", { name: "Users" })).toHaveCount(0);

    // Deactivation ends access: the viewer cannot sign in again.
    await page.goto("/admin/users");
    await page.getByRole("button", { name: viewer.name }).click();
    const sheet = page.getByRole("dialog", { name: new RegExp(viewer.name) });
    await sheet.getByRole("switch", { name: "Active" }).click();
    await sheet.getByRole("button", { name: "Save" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Deactivate" }).click();
    await expect(page.getByRole("row", { name: new RegExp(viewer.name) })).toContainText("Deactivated");

    const again = await newSession();
    await signIn(again.page, viewer.email, viewer.password);
    await expect(again.page.getByText(/email or password|could not sign you in|not valid/i)).toBeVisible();
    await expect(again.page).toHaveURL(/\/login/);
  });

  test("teams get members and a lead", async ({ page, colleague }) => {
    const lead = colleague;
    const teamName = unique("Outreach team");

    await page.goto("/admin/teams");
    await page.getByRole("button", { name: "Create team" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Create a team" });
    await dialog.getByLabel("Name").fill(teamName);
    await dialog.getByLabel("Description").fill("Volunteers who run the street outreach.");
    await dialog.getByRole("button", { name: "Create team" }).click();
    await expect(page.getByRole("heading", { level: 1, name: teamName })).toBeVisible();

    // Add the invited person as lead and the administrator as member.
    await page.getByRole("button", { name: "Add member" }).click();
    let add = page.getByRole("dialog", { name: "Add a member" });
    await add.getByRole("combobox", { name: "Person" }).click();
    await page.getByPlaceholder("Choose a person…").fill(lead.name);
    await page.getByRole("option", { name: new RegExp(lead.name) }).click();
    await add.getByRole("combobox", { name: "Team role" }).click();
    await page.getByRole("option", { name: "Lead" }).click();
    await add.getByRole("button", { name: "Add member" }).click();
    await expect(page.getByRole("row", { name: new RegExp(lead.name) })).toBeVisible();

    await page.getByRole("button", { name: "Add member" }).click();
    add = page.getByRole("dialog", { name: "Add a member" });
    await add.getByRole("combobox", { name: "Person" }).click();
    await page.getByPlaceholder("Choose a person…").fill("Avery");
    await page.getByRole("option", { name: /Avery Admin/ }).click();
    await add.getByRole("button", { name: "Add member" }).click();
    await expect(page.getByRole("row", { name: /Avery Admin/ })).toBeVisible();
    await expect(page.getByText("2 members")).toBeVisible();

    // The user list shows the memberships, the lead marked as such.
    const teamUrl = page.url();
    await page.goto("/admin/users");
    await expect(page.getByRole("row", { name: new RegExp(lead.name) })).toContainText(`${teamName} · Lead`);
    await page.goto("/admin/teams");
    await expect(page.getByRole("row", { name: new RegExp(teamName) })).toContainText("2");

    // Change a team role, remove a member, archive the team.
    await page.goto(teamUrl);
    await page.getByRole("combobox", { name: "Team role: Avery Admin" }).click();
    await page.getByRole("option", { name: "Lead" }).click();
    await expect(page.getByText("Team role changed")).toBeVisible();
    await page.getByRole("button", { name: `Remove: ${lead.name}` }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
    await expect(page.getByRole("row", { name: new RegExp(lead.name) })).toHaveCount(0);
    await expect(page.getByText("1 member", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Archive" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Archive" }).click();
    await expect(page.getByText("This team is archived.")).toBeVisible();
    await page.goto("/admin/teams");
    await expect(page.getByRole("row", { name: new RegExp(teamName) })).toHaveCount(0);
    await page.getByLabel(/Show archived teams/).click();
    await expect(page.getByRole("row", { name: new RegExp(teamName) })).toContainText("Archived");
  });
});

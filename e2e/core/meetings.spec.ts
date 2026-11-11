import { readFile } from "node:fs/promises";
import { ADMIN_STATE, adminApi, expect, pickRecord, test, unique } from "./fixtures";

test.describe("meetings", () => {
  test.use({ storageState: ADMIN_STATE });

  test("a meeting with participants and an organization, its calendar file and related sections", async ({
    page,
    browser,
  }) => {
    const { api, dispose } = await adminApi(browser);
    const organization = await api.post("/organizations", { name: unique("Hillside Shelter") });
    const first = await api.post("/contacts", {
      firstName: "Lena",
      lastName: unique("Ortiz"),
      email: `lena.${Date.now().toString(36)}@example.org`,
    });
    const second = await api.post("/contacts", { firstName: "Marek", lastName: unique("Jansen") });
    await dispose();
    const title = unique("Volunteer kickoff");

    await page.goto("/meetings");
    await page.getByRole("link", { name: "New meeting" }).first().click();
    await page.getByLabel("Title").fill(title);
    await page.getByLabel("Starts").fill("2030-06-14T18:00");
    await page.getByLabel("Ends").fill("2030-06-14T19:30");
    await page.getByLabel("Location").fill("Community hall");
    await pickRecord(page, page, "Add participant", first.lastName!);
    await pickRecord(page, page, "Add participant", second.lastName!);
    await pickRecord(page, page, "Add organization", organization.name);
    await page.getByRole("button", { name: "Save", exact: true }).click();

    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
    const main = page.locator("#main");
    await expect(main).toContainText("2030-06-14");
    await expect(main).toContainText("18:00");
    await expect(main).toContainText("Community hall");
    await expect(main.getByRole("link", { name: first.name })).toBeVisible();
    await expect(main.getByRole("link", { name: second.name })).toBeVisible();
    await expect(main.getByRole("link", { name: organization.name })).toBeVisible();
    const meetingUrl = page.url();

    // The calendar file.
    const downloading = page.waitForEvent("download");
    await page
      .getByRole("link", { name: "Download .ics" })
      .or(page.getByRole("link", { name: /calendar/i }))
      .first()
      .click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/\.ics$/);
    const ics = await readFile((await download.path())!, "utf8");
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain(`SUMMARY:${title}`);
    expect(ics).toContain("DTSTART:20300614T180000Z");
    expect(ics).toContain("LOCATION:Community hall");

    // Related sections of the participant and the organization.
    const related = page
      .locator("[data-slot=card]")
      .filter({ has: page.getByText("Meetings", { exact: true }) });
    await page.goto(`/contacts/${first.id}`);
    await expect(related.getByRole("link", { name: title })).toBeVisible();
    await page.goto(`/organizations/${organization.id}`);
    await expect(related.getByRole("link", { name: title })).toBeVisible();
    await related.getByRole("link", { name: title }).click();
    await expect(page).toHaveURL(meetingUrl);

    // The list shows it among upcoming meetings.
    await page.goto("/meetings");
    await expect(page.getByRole("row", { name: new RegExp(title) })).toBeVisible();
  });
});

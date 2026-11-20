import { ADMIN_STATE } from "../support/accounts";
import { uniqueEmail, waitForMail } from "../support/mailpit";
import { api, createContact, createPublishedEvent, createStaticSegment, unique, wallTime } from "./api";
import { expect, test } from "./fixtures";

test.use({ storageState: ADMIN_STATE });

test("staff create an event in its own time zone, add sessions and questions, and publish it", async ({
  page,
}) => {
  const suffix = unique();
  const title = `Spring assembly ${suffix}`;
  await page.goto("/events");
  await page.getByRole("link", { name: "New event" }).first().click();
  await expect(page.getByRole("heading", { name: "New event", level: 1 })).toBeVisible();

  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Summary").fill("Our yearly assembly with workshops.");
  await page.getByLabel("Time zone").click();
  await page.keyboard.type("Amsterdam");
  await page.getByRole("option", { name: /Europe\/Amsterdam/ }).click();
  // Clocks in Amsterdam jump from 02:00 to 03:00 on 28 March 2027: 02:30 doesn't exist.
  await page.getByLabel("Starts").fill("2027-03-28T02:30");
  await page.getByLabel("Ends").fill("2027-03-28T17:00");
  await expect(page.getByText("In Europe/Amsterdam").first()).toBeVisible();
  await page.getByLabel("Location").fill("Community hall");
  await page.getByLabel("Capacity").fill("50");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("This time doesn't exist in Europe/Amsterdam")).toBeVisible();
  await page.getByLabel("Starts").fill("2027-03-28T10:00");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Event created")).toBeVisible();

  await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  // The overview shows the time as entered, in the event's zone (GMT+2 after the change).
  await expect(page.getByText(/10:00/).first()).toBeVisible();
  await expect(page.getByText(/GMT\+2|CEST|Europe\/Amsterdam/).first()).toBeVisible();

  // Sessions
  await page.getByRole("tab", { name: "Sessions" }).click();
  await page.getByRole("button", { name: "Add session" }).first().click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Title").fill("Welcome");
  await dialog.getByLabel("Starts").fill("2027-03-28T10:00");
  await dialog.getByLabel("Room or location").fill("Main room");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Session saved")).toBeVisible();
  await page.getByRole("button", { name: "Add session" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Title").fill("Workshops");
  await dialog.getByLabel("Starts").fill("2027-03-28T11:00");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Session saved").first()).toBeVisible();
  await expect(page.getByText("Workshops")).toBeVisible();
  await page.getByRole("button", { name: "Move Workshops up" }).click();
  await expect(page.getByRole("main").getByRole("listitem").first()).toContainText("Workshops");

  // Registration questions
  await page.getByRole("tab", { name: "Registration form" }).click();
  await page.getByRole("button", { name: "Add question" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Question").fill("Which workshop?");
  await dialog.getByLabel("Answer type").click();
  await page.getByRole("option", { name: "One choice" }).click();
  await dialog.getByRole("button", { name: "Add option" }).click();
  await dialog.getByLabel("Label").nth(0).fill("Gardening");
  await dialog.getByRole("button", { name: "Add option" }).click();
  await dialog.getByLabel("Label").nth(1).fill("Cooking");
  await dialog.getByLabel("Required").check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Question saved")).toBeVisible();
  await expect(page.getByText("Which workshop?")).toBeVisible();

  // Publish
  await page.getByRole("button", { name: "Status" }).click();
  await page.getByRole("menuitem", { name: "Publish" }).click();
  await expect(page.getByText("Event published")).toBeVisible();
  await page.getByRole("tab", { name: "Overview" }).click();
  const publicLink = page.getByRole("link", { name: "Open" });
  const href = await publicLink.getAttribute("href");
  expect(href).toMatch(/\/public\/events\/spring-assembly-/);

  // The public listing and the event page, in English and German.
  await page.goto("/public/events");
  await expect(page.getByRole("link", { name: title })).toBeVisible();
  await page.getByRole("link", { name: title }).click();
  await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await expect(page.getByText("Community hall").first()).toBeVisible();
  await expect(page.getByText(/10:00/).first()).toBeVisible();
  await expect(page.getByText("Workshops").first()).toBeVisible();
  await expect(page.getByLabel("Which workshop?").first()).toBeVisible();
  await page.goto(`${new URL(href!, page.url()).pathname}?lang=de`);
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await expect(page.getByRole("button", { name: /Anmelden/ })).toBeVisible();
  await expect(page.getByText(/März 2027/).first()).toBeVisible();
});

test("staff manage registrations, check people in at the door and read the report", async ({ page }) => {
  const suffix = unique();
  const event = await createPublishedEvent(page, {
    title: `Volunteer evening ${suffix}`,
    capacity: 10,
    requireConfirmation: false,
  });
  await createContact(page, {
    firstName: "Nova",
    lastName: `Door${suffix}`,
    email: uniqueEmail("nova"),
  });
  const ben = await createContact(page, {
    firstName: "Ellis",
    lastName: `Door${suffix}`,
    email: uniqueEmail("ellis"),
  });
  const cy = await createContact(page, {
    firstName: "Robin",
    lastName: `Door${suffix}`,
    email: uniqueEmail("robin"),
  });
  await api(page, "POST", `/events/${event.id}/registrations`, {
    contactId: ben.id,
    answers: { workshop: "cooking" },
  });
  await api(page, "POST", `/events/${event.id}/registrations`, { contactId: cy.id });

  await page.goto(`/events/${event.id}?tab=registrations`);
  // Add a registration through the dialog.
  await page.getByRole("button", { name: "Add registration" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Contact" }).click();
  await page.keyboard.type(`Nova Door${suffix}`);
  await page.getByRole("option", { name: new RegExp(`Nova Door${suffix}`) }).click();
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText("Registration added: Registered")).toBeVisible();
  await expect(page.getByText("3 of 10 places taken")).toBeVisible();

  // Search and change a status.
  await page.getByRole("searchbox", { name: "Search by name or email…" }).fill("Robin");
  await expect(page.getByRole("row")).toHaveCount(2);
  await page.getByRole("button", { name: `Actions for Robin Door${suffix}` }).click();
  await page.getByRole("menuitem", { name: "No-show" }).click();
  await expect(page.getByText("Registration updated")).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "Robin" })).toContainText("No-show");
  await page.getByRole("searchbox", { name: "Search by name or email…" }).fill("");
  await expect(page.getByRole("row")).toHaveCount(4);

  // Export
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  const download = await downloadPromise;
  const csv = await (await import("node:fs/promises")).readFile((await download.path())!, "utf8");
  expect(csv).toContain("Which workshop?");
  expect(csv.split("\n").find((line) => line.startsWith("Ellis,"))).toContain("Cooking");
  expect(csv.split("\n").filter((line) => line.includes(`Door${suffix}`))).toHaveLength(3);
  await expect(page.getByText("Export downloaded")).toBeVisible();

  // Check-in at the door
  await page.goto(`/events/${event.id}/check-in`);
  await expect(page.getByText("0 of 2 checked in")).toBeVisible();
  await page.getByRole("searchbox", { name: "Search by name or email…" }).fill("Nova");
  await page.getByRole("button", { name: `Check in: Nova Door${suffix}` }).click();
  await expect(page.getByText("1 of 2 checked in")).toBeVisible();
  await page.getByRole("button", { name: `Undo check-in: Nova Door${suffix}` }).click();
  await expect(page.getByText("0 of 2 checked in")).toBeVisible();
  await page.getByRole("searchbox", { name: "Search by name or email…" }).fill("Ellis");
  await page.getByRole("button", { name: `Check in: Ellis Door${suffix}` }).click();
  await expect(page.getByText("1 of 2 checked in")).toBeVisible();

  // Report: Ellis came, Nova is registered, Robin didn't come.
  await page.goto(`/events/${event.id}?tab=report`);
  await expect(page.getByText("Attendance rate")).toBeVisible();
  await expect(page.getByText("33%")).toBeVisible();
  await expect(page.getByText("3 / 10")).toBeVisible();
});

test("inviting a segment registers its contacts and sends the invitation", async ({ page }) => {
  test.setTimeout(150_000);
  const suffix = unique();
  const event = await createPublishedEvent(page, {
    title: `Garden party ${suffix}`,
    requireConfirmation: false,
  });
  const emails = [uniqueEmail("guest"), uniqueEmail("guest")];
  const guests = await Promise.all(
    emails.map((email, index) =>
      createContact(page, { firstName: `Guest${index + 1}`, lastName: `Party${suffix}`, email }),
    ),
  );
  const segment = await createStaticSegment(
    page,
    `Guests ${suffix}`,
    guests.map((guest) => guest.id),
  );

  await page.goto(`/events/${event.id}?tab=registrations`);
  await page.getByRole("button", { name: "Invite a segment" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Segment").click();
  await page.keyboard.type(segment.name);
  await page.getByRole("option", { name: segment.name }).click();
  await dialog.getByRole("button", { name: "Invite a segment" }).click();
  await expect(page.getByText("Invitation started")).toBeVisible();

  const runs = page
    .getByRole("region", { name: "Invitations" })
    .or(page.locator('[data-slot="card"]').filter({ hasText: "Invitations" }));
  await expect(async () => {
    await page.reload();
    await expect(runs.getByText("2 invited, 0 already registered")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByRole("row").filter({ hasText: `Guest1 Party${suffix}` })).toContainText("Invited");

  // The invitation email becomes a mailing within a minute and reaches each guest.
  const invitation = await waitForMail(emails[0]!, { subject: /You're invited/, timeoutMs: 120_000 });
  expect(invitation.subject).toBe(`You're invited: Garden party ${suffix}`);
  expect(invitation.text).toContain("Hello Guest1");
  expect(invitation.text).toMatch(/Saturday, 12 June 2027|12 June 2027/);
  const manage = invitation.links.find((link) => link.includes("/public/events/manage"));
  expect(manage).toBeTruthy();
});

test("a scheduled reminder becomes a mailing with the event's merge fields", async ({ page }) => {
  test.setTimeout(150_000);
  const suffix = unique();
  const event = await createPublishedEvent(page, {
    title: `Board meeting ${suffix}`,
    requireConfirmation: false,
  });
  const email = uniqueEmail("reminded");
  const contact = await createContact(page, { firstName: "Jules", lastName: `Reminded${suffix}`, email });
  await api(page, "POST", `/events/${event.id}/registrations`, { contactId: contact.id });

  await page.goto(`/events/${event.id}?tab=emails`);
  await page.getByRole("button", { name: "Schedule email" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Kind").click();
  await page.getByRole("option", { name: "Reminder" }).click();
  await dialog.getByLabel("Send at").fill(wallTime("Europe/Amsterdam"));
  await dialog.getByLabel("Registered").check();
  await dialog.getByLabel("Subject").fill("Reminder: {{event.title}}");
  const editor = dialog.getByRole("textbox", { name: "Message" });
  await editor.click();
  await editor.pressSequentially(
    "Hi {{contact.firstName}}, see you on {{event.date}} at {{event.startTime}} in {{event.location}}.",
  );
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Email scheduled")).toBeVisible();
  await expect(page.getByText("Scheduled", { exact: true })).toBeVisible();

  const reminder = await waitForMail(email, { subject: /Reminder: Board meeting/, timeoutMs: 120_000 });
  expect(reminder.subject).toBe(`Reminder: Board meeting ${suffix}`);
  expect(reminder.text).toContain("Hi Jules, see you on");
  expect(reminder.text).toContain("10:00");
  expect(reminder.text).toContain("in Community hall.");
  await page.reload();
  await expect(page.getByText("Prepared", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "View mailing" }).click();
  await expect(page).toHaveURL(/\/mailings\//);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Reminder");
});

test("editing the time zone keeps the wall-clock times; duplicate and cancel", async ({ page, visitor }) => {
  const event = await createPublishedEvent(page, { title: `Choir rehearsal ${unique()}` });
  await page.goto(`/events/${event.id}`);
  await expect(page.getByText(/12 Jun 2027, 10:00–17:00 \(Europe\/Amsterdam\)/).first()).toBeVisible();

  // Change the zone: the times stay 10:00–17:00, now in New York.
  await page.getByRole("link", { name: "Edit" }).click();
  await expect(page.getByLabel("Starts")).toHaveValue("2027-06-12T10:00");
  await page.getByLabel("Time zone").click();
  await page.keyboard.type("New_York");
  await page.getByRole("option", { name: /America\/New_York/ }).click();
  await expect(page.getByLabel("Starts")).toHaveValue("2027-06-12T10:00");
  await expect(page.getByText("In America/New_York (GMT-4).").first()).toBeVisible();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Event saved")).toBeVisible();
  await expect(page.getByText(/12 Jun 2027, 10:00–17:00 \(America\/New_York\)/).first()).toBeVisible();
  const saved = await api<{ startAt: string }>(page, "GET", `/events/${event.id}`);
  expect(saved.startAt).toBe("2027-06-12T14:00:00.000Z");

  // The calendar file of the public page.
  const ics = await visitor.request.get(`/public/events/${event.slug}/ics`);
  expect(ics.status()).toBe(200);
  expect(ics.headers()["content-type"]).toContain("text/calendar");
  expect(await ics.text()).toContain("DTSTART");

  // Duplicate: a draft copy with the questions.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  await expect(page.getByText("Copy created")).toBeVisible();
  await expect(page.getByText("Draft", { exact: true }).first()).toBeVisible();
  await page.getByRole("tab", { name: "Registration form" }).click();
  await expect(page.getByText("Which workshop?")).toBeVisible();

  // Delete the copy: back to the list, which no longer shows it.
  const copyTitle = await page.getByRole("heading", { level: 1 }).innerText();
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText(`${copyTitle} deleted`)).toBeVisible();
  await expect(page).toHaveURL(/\/events$/);
  await expect(page.getByRole("link", { name: copyTitle, exact: true })).toHaveCount(0);

  // Cancel the original: its page says so and takes no registrations.
  await page.goto(`/events/${event.id}`);
  await page.getByRole("button", { name: "Status" }).click();
  await page.getByRole("menuitem", { name: "Cancel event" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel event" }).click();
  await expect(page.getByText("Event cancelled")).toBeVisible();
  await visitor.goto(`/public/events/${event.slug}`);
  await expect(visitor.getByText("This event has been cancelled.")).toBeVisible();
  await expect(visitor.getByRole("button", { name: "Register" })).toHaveCount(0);
});

test("an open edit keeps its draft when the program changes meanwhile, and saving it reports the conflict", async ({
  page,
  problems,
}) => {
  problems.allow(/\/api\/v1\/events\/[^/]+$/, 409);
  const event = await createPublishedEvent(page, { title: `Board retreat ${unique()}` });
  await page.goto(`/events/${event.id}/edit`);
  await page.getByLabel("Location").fill("Lakeside lodge");

  // Someone adds a session (a new event version) while this tab is in the background.
  await api(page, "POST", `/events/${event.id}/sessions`, {
    title: "Welcome",
    startAt: "2027-06-12T08:30:00.000Z",
  });
  await page.waitForTimeout(16_000); // past the queries' 15-second freshness
  const refetches: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "GET" && request.url().endsWith(`/api/v1/events/${event.id}`)) {
      refetches.push(request.url());
    }
  });
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await page.waitForTimeout(1_000);
  expect(refetches).toEqual([]);
  await expect(page.getByLabel("Location")).toHaveValue("Lakeside lodge");

  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Someone else changed this event.")).toBeVisible();
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(page.getByLabel("Location")).toHaveValue("Community hall");
});

test("a scheduled event email to a segment is listed and can be cancelled", async ({ page }) => {
  const suffix = unique();
  const event = await createPublishedEvent(page, { title: `Garden day ${suffix}` });
  const contact = await createContact(page, {
    firstName: "Olive",
    lastName: `Seg${suffix}`,
    email: uniqueEmail("olive"),
  });
  const segment = await createStaticSegment(page, `Gardeners ${suffix}`, [contact.id]);
  await page.goto(`/events/${event.id}?tab=emails`);
  await page.getByRole("button", { name: "Schedule email" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Send at").fill("2027-06-01T09:00");
  await dialog.getByRole("radio", { name: "A segment" }).check();
  await dialog.getByRole("combobox", { name: "Segment" }).click();
  await page.keyboard.type(segment.name);
  await page.getByRole("option", { name: segment.name }).click();
  await dialog.getByLabel("Subject").fill("Save the date: {{event.title}}");
  const editor = dialog.getByRole("textbox", { name: "Message" });
  await editor.click();
  await editor.pressSequentially("See you on {{event.date}}.");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Email scheduled")).toBeVisible();
  const item = page.getByRole("listitem").filter({ hasText: "Save the date: {{event.title}}" });
  await expect(item).toContainText(`Segment: ${segment.name}`);
  await expect(item).toContainText("Scheduled");
  await expect(item).toContainText("09:00");

  await item.getByRole("button", { name: "Cancel email" }).click();
  await expect(page.getByText("Email cancelled")).toBeVisible();
  await expect(item).toContainText("Cancelled");
});

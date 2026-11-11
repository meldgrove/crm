import type { Page } from "@playwright/test";
import { ADMIN, ADMIN_STATE } from "../support/accounts";
import { uniqueEmail, waitForMail } from "../support/mailpit";
import { api, createContact, createPublishedEvent, createStaticSegment, unique, wallTime } from "./api";
import { expect, test } from "./fixtures";

test.use({ storageState: ADMIN_STATE });

/** The value of a counter on the mailing report ("Sent", "Opened", …). */
function counter(page: Page, label: string) {
  return page
    .locator("dl > div")
    .filter({ has: page.locator("dt", { hasText: new RegExp(`^${label}$`) }) })
    .locator("dd");
}

async function untilReportShows(page: Page, label: string, value: string, timeout = 60_000) {
  await expect(async () => {
    await page.reload();
    await expect(counter(page, label)).toHaveText(value, { timeout: 1000 });
  }).toPass({ timeout });
}

test("a mailing to a segment is previewed, tested, sent, tracked and unsubscribed from", async ({
  page,
  visitor,
}) => {
  test.setTimeout(120_000);
  const suffix = unique();
  const emails = [uniqueEmail("reader"), uniqueEmail("reader")];
  const readers = [
    await createContact(page, { firstName: "Indigo", lastName: `Reader${suffix}`, email: emails[0]! }),
    await createContact(page, { firstName: "Juniper", lastName: `Reader${suffix}`, email: emails[1]! }),
  ];
  await createStaticSegment(
    page,
    `Readers ${suffix}`,
    readers.map((reader) => reader.id),
  );
  const template = `Newsletter ${suffix}`;
  await api(page, "POST", "/email-templates", {
    name: template,
    subject: "News for {{contact.firstName}}",
    bodyHtml:
      '<p>Hello {{contact.firstName}},</p><p>our spring news are out. <a href="https://example.org/news">Read the news</a></p><p>{{sender.organization}}</p>',
  });

  // 1. Content
  await page.goto("/mailings");
  await page.getByRole("link", { name: "New mailing" }).first().click();
  await page.getByLabel("Name").fill(`Spring news ${suffix}`);
  await page.getByLabel("Template").click();
  await page.getByRole("option", { name: template }).click();
  await expect(page.getByLabel("Subject")).toHaveValue("News for {{contact.firstName}}");
  await page.getByLabel("Subject").fill(`Spring news ${suffix} for {{contact.firstName}}`);
  // Add a merge field from the editor's menu at the end of the message.
  const body = page.getByRole("textbox", { name: "Message" });
  await body.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Best wishes to the ");
  await page.getByRole("button", { name: "Insert field" }).click();
  await page.getByRole("menuitem", { name: /\{\{contact\.lastName\}\}/ }).click();
  await page.keyboard.type(" family.");
  await page.getByLabel("Count opens").check();
  await page.getByLabel("Count clicks").check();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Draft created")).toBeVisible();

  // 2. Audience
  await page.getByRole("radio", { name: /^Segment/ }).check();
  await page.getByRole("combobox", { name: "Segment" }).click();
  await page.getByRole("option", { name: new RegExp(`Readers ${suffix}`) }).click();
  await expect(page.getByRole("region", { name: "Recipients" })).toContainText("2 recipients");
  await page.getByRole("button", { name: "Next" }).click();

  // 3. Review: preview as a contact, send a test, send.
  await expect(page.getByText("Opens and clicks are counted.")).toBeVisible();
  await page.getByLabel("Preview as").click();
  await page.keyboard.type(`Indigo Reader${suffix}`);
  await page.getByRole("option", { name: new RegExp(`Indigo Reader${suffix}`) }).click();
  await expect(page.getByText(`Spring news ${suffix} for Indigo`)).toBeVisible();
  await expect(page.frameLocator("iframe").getByText("Hello Indigo,")).toBeVisible();
  await page.getByRole("button", { name: "Send test to me" }).click();
  await expect(page.getByText(`Test sent to ${ADMIN.email}`)).toBeVisible();
  const testCopy = await waitForMail(ADMIN.email, {
    subject: new RegExp(`\\[Test\\] Spring news ${suffix}`),
  });
  expect(testCopy.text).toContain("Hello Indigo,");

  await page.getByRole("button", { name: "Send mailing" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Send mailing" }).click();
  await expect(page.getByText("Sending started")).toBeVisible();
  await expect(page.getByRole("heading", { name: `Spring news ${suffix}`, level: 1 })).toBeVisible();

  // The worker delivers a personal copy to each recipient.
  const mail = await waitForMail(emails[0]!, { subject: new RegExp(`Spring news ${suffix}`) });
  expect(mail.subject).toBe(`Spring news ${suffix} for Indigo`);
  expect(mail.text).toContain("Hello Indigo,");
  expect(mail.text).toContain("Example Nonprofit");
  expect(mail.text).toContain(`Best wishes to the Reader${suffix} family.`);
  await waitForMail(emails[1]!, { subject: new RegExp(`Spring news ${suffix} for Juniper`) });
  await untilReportShows(page, "Sent", "2");
  await expect(page.getByText("Sent", { exact: true }).first()).toBeVisible();

  // Tracking: the open image and a click on the tracked link.
  const pixel = /<img[^>]+src="([^"]+\/public\/t\/o\/[^"]+)"/.exec(mail.html)?.[1];
  expect(pixel).toBeTruthy();
  const opened = await visitor.request.get(pixel!.replaceAll("&amp;", "&"));
  expect(opened.status()).toBe(200);
  const tracked = mail.links.find((link) => link.includes("/public/t/c/"));
  expect(tracked).toBeTruthy();
  const click = await visitor.request.get(tracked!, { maxRedirects: 0 });
  expect(click.status()).toBe(302);
  expect(click.headers().location).toBe("https://example.org/news");
  await untilReportShows(page, "Opened", "1");
  await expect(counter(page, "Clicked")).toHaveText("1");

  // Unsubscribe: opening the link changes nothing; the button does.
  const unsubscribe = mail.links.find((link) => link.includes("/public/unsubscribe"));
  expect(unsubscribe).toBeTruthy();
  await visitor.goto(unsubscribe!);
  await expect(visitor.getByRole("button", { name: /Unsubscribe/ })).toBeVisible();
  let contact = await api<{ emailStatus: string }>(page, "GET", `/contacts/${readers[0]!.id}`);
  expect(contact.emailStatus).toBe("active");
  await visitor.getByRole("button", { name: /Unsubscribe/ }).click();
  await expect(visitor.getByRole("heading", { level: 1 })).toContainText(/unsubscribed/i);
  contact = await api<{ emailStatus: string }>(page, "GET", `/contacts/${readers[0]!.id}`);
  expect(contact.emailStatus).toBe("unsubscribed");
  await page.goto(`/contacts/${readers[0]!.id}`);
  await expect(page.getByText("Unsubscribed").first()).toBeVisible();

  // The report lists the recipients.
  await page.goBack();
  const rows = page.getByRole("listitem").filter({ hasText: `Reader${suffix}` });
  await expect(rows).toHaveCount(2);
  const indigo = rows.filter({ hasText: "Indigo" });
  await expect(indigo).toContainText("Opened");
  await expect(indigo).toContainText("Clicked");
  await expect(indigo).toContainText("Sent");
});

test("a scheduled mailing starts at its time and a schedule can be cancelled", async ({ page }) => {
  test.setTimeout(200_000);
  const suffix = unique();
  const email = uniqueEmail("scheduled");
  const contact = await createContact(page, { firstName: "Kestrel", lastName: `Later${suffix}`, email });
  const me = await api<{ preferences: { timeZone: string } }>(page, "GET", "/me");
  const zone = me.preferences.timeZone;
  const mailings = await Promise.all(
    ["soon", "later"].map((name) =>
      api<{ id: string }>(page, "POST", "/mailings", {
        name: `Scheduled ${name} ${suffix}`,
        subject: `Scheduled ${name} ${suffix}`,
        bodyHtml: "<p>Hello {{contact.firstName}}, this went out on schedule.</p>",
        audience: { kind: "contacts", contactIds: [contact.id] },
      }),
    ),
  );

  for (const [index, mailing] of mailings.entries()) {
    await page.goto(`/mailings/${mailing.id}?step=review`);
    await page.getByLabel("Schedule", { exact: true }).check();
    await page.getByLabel("Send at").fill(wallTime(zone, index === 0 ? 1 : 120));
    await page.getByRole("button", { name: "Schedule mailing" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Schedule mailing" }).click();
    await expect(page.getByText("Mailing scheduled")).toBeVisible();
    await expect(page.getByText(/Sends on .*, scheduled by Avery Admin\./)).toBeVisible();
  }

  // Cancel the later one: it goes back to draft.
  await page.getByRole("button", { name: "Cancel schedule" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel schedule" }).click();
  await expect(page.getByText("Back to draft")).toBeVisible();
  await expect(page.getByRole("button", { name: "Next" })).toBeVisible();

  // The first one starts within a minute of its time.
  const mail = await waitForMail(email, {
    subject: new RegExp(`Scheduled soon ${suffix}`),
    timeoutMs: 150_000,
  });
  expect(mail.text).toContain("Hello Kestrel, this went out on schedule.");
  await page.goto(`/mailings/${mailings[0]!.id}`);
  await untilReportShows(page, "Sent", "1", 30_000);
  const later = await api<{ status: string }>(page, "GET", `/mailings/${mailings[1]!.id}`);
  expect(later.status).toBe("draft");
});

test("audiences: event registrants by status and contacts matching conditions; drafts can be deleted", async ({
  page,
}) => {
  const suffix = unique();
  const event = await createPublishedEvent(page, {
    title: `Quiz night ${suffix}`,
    requireConfirmation: false,
  });
  const came = await createContact(page, {
    firstName: "Cam",
    lastName: `Quiz${suffix}`,
    email: uniqueEmail("came"),
  });
  const away = await createContact(page, {
    firstName: "Ava",
    lastName: `Quiz${suffix}`,
    email: uniqueEmail("away"),
  });
  await api(page, "POST", `/events/${event.id}/registrations`, { contactId: came.id, status: "attended" });
  await api(page, "POST", `/events/${event.id}/registrations`, { contactId: away.id, status: "no_show" });
  const draft = await api<{ id: string }>(page, "POST", "/mailings", {
    name: `Quiz follow-up ${suffix}`,
    subject: "Thanks for the quiz",
    bodyHtml: "<p>Hello {{contact.firstName}}</p>",
  });

  await page.goto(`/mailings/${draft.id}?step=audience`);
  const recipients = page.getByRole("region", { name: "Recipients" });
  await page.getByRole("radio", { name: /^Event registrants/ }).check();
  await page.getByLabel("Event", { exact: true }).click();
  await page.keyboard.type(`Quiz night ${suffix}`);
  await page.getByRole("option", { name: new RegExp(`Quiz night ${suffix}`) }).click();
  await page.getByLabel("Checked in").check();
  await expect(recipients).toContainText("1 recipient");
  await expect(recipients).toContainText(`Cam Quiz${suffix}`);
  await page.getByLabel("No-show").check();
  await expect(recipients).toContainText("2 recipients");

  // Conditions: last name is the suffix and first name starts with "A".
  await page.getByRole("radio", { name: /^Contacts matching conditions/ }).check();
  await page.getByRole("button", { name: "Add condition" }).click();
  await page.getByRole("combobox", { name: "Field" }).click();
  await page.getByRole("option", { name: "Last name", exact: true }).click();
  await page.getByRole("combobox", { name: "Condition" }).click();
  await page.getByRole("option", { name: "is", exact: true }).click();
  await page.getByRole("textbox", { name: "Value" }).fill(`Quiz${suffix}`);
  await expect(recipients).toContainText("2 recipients");
  await page.getByRole("button", { name: "Add condition" }).first().click();
  await page.getByRole("combobox", { name: "Field" }).nth(1).click();
  await page.getByRole("option", { name: "First name", exact: true }).click();
  await page.getByRole("combobox", { name: "Condition" }).nth(1).click();
  await page.getByRole("option", { name: "starts with", exact: true }).click();
  await page.getByRole("textbox", { name: "Value" }).nth(1).fill("A");
  await expect(recipients).toContainText("1 recipient");
  await expect(recipients).toContainText(`Ava Quiz${suffix}`);
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("Draft saved")).toBeVisible();
  const saved = await api<{ audience: { kind: string } }>(page, "GET", `/mailings/${draft.id}`);
  expect(saved.audience.kind).toBe("filter");

  // Delete the draft.
  await page.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("Mailing deleted")).toBeVisible();
  await expect(page).toHaveURL(/\/mailings$/);
});

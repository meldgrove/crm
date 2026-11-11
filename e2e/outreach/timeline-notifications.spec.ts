import { ADMIN_STATE } from "../support/accounts";
import { uniqueEmail, waitForMail } from "../support/mailpit";
import { api, createContact, createPublishedEvent, unique } from "./api";
import { expect, test } from "./fixtures";

test.use({ storageState: ADMIN_STATE });

test("timeline entries of registrations, form submissions and mailings open the right pages", async ({
  page,
  visitor,
}) => {
  const suffix = unique();
  const email = uniqueEmail("timeline");
  const contact = await createContact(page, { firstName: "Tamsin", lastName: `Timeline${suffix}`, email });

  const event = await createPublishedEvent(page, {
    title: `Harvest supper ${suffix}`,
    requireConfirmation: false,
  });
  await api(page, "POST", `/events/${event.id}/registrations`, { contactId: contact.id });

  const form = await api<{ id: string; slug: string }>(page, "POST", "/forms", {
    title: `Feedback ${suffix}`,
    fields: [
      { id: "email", type: "email", label: "Email", required: true },
      { id: "comment", type: "long_text", label: "Comment" },
    ],
    contactMode: "contact",
    contactMapping: { email: "email" },
  });
  await api(page, "POST", `/forms/${form.id}/publish`, {});
  await visitor.goto(`/public/forms/${form.slug}`);
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByLabel("Comment").fill("The soup was great.");
  await expect(visitor.getByText("Security check complete.")).toBeVisible();
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(visitor.getByText(/Thank you/).first()).toBeVisible();

  const mailing = await api<{ id: string }>(page, "POST", "/mailings", {
    name: `Thanks ${suffix}`,
    subject: `Thanks for coming ${suffix}`,
    bodyHtml: "<p>Thank you, {{contact.firstName}}.</p>",
    audience: { kind: "contacts", contactIds: [contact.id] },
  });
  await api(page, "POST", `/mailings/${mailing.id}/send`, {});
  await waitForMail(email, { subject: new RegExp(`Thanks for coming ${suffix}`) });

  await page.goto(`/contacts/${contact.id}?tab=timeline`);
  const entry = (name: string | RegExp) => page.getByRole("article", { name });

  // Registration → event
  await expect(entry(`Registered: Harvest supper ${suffix}`)).toContainText("Registered");
  await entry(`Registered: Harvest supper ${suffix}`).getByRole("link", { name: "Open event" }).click();
  await expect(page).toHaveURL(new RegExp(`/events/${event.id}$`));
  await expect(page.getByRole("heading", { name: `Harvest supper ${suffix}`, level: 1 })).toBeVisible();
  await page.goBack();

  // Form submission → form
  await expect(entry(`Feedback ${suffix}`)).toContainText("Unverified match");
  await entry(`Feedback ${suffix}`).getByRole("link", { name: "Open form" }).click();
  await expect(page).toHaveURL(new RegExp(`/forms/${form.id}`));
  await expect(page.getByRole("heading", { name: `Feedback ${suffix}`, level: 1 })).toBeVisible();
  await page.goBack();

  // Mailing → the message the contact got
  await expect(async () => {
    await page.reload();
    await expect(entry(`Thanks ${suffix}`)).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await expect(entry(`Thanks ${suffix}`)).toContainText("Sent");
  await entry(`Thanks ${suffix}`)
    .getByRole("link", { name: /Open (email|mailing)/ })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(`Thanks`);
});

test("the bell shows mailing notifications and marks them read", async ({ page }) => {
  const suffix = unique();
  const email = uniqueEmail("bell");
  const contact = await createContact(page, { firstName: "Bellamy", lastName: `Bell${suffix}`, email });
  const mailing = await api<{ id: string }>(page, "POST", "/mailings", {
    name: `Bell test ${suffix}`,
    subject: `Bell test ${suffix}`,
    bodyHtml: "<p>Hello {{contact.firstName}}.</p>",
    audience: { kind: "contacts", contactIds: [contact.id] },
  });
  await api(page, "POST", `/mailings/${mailing.id}/send`, {});
  await waitForMail(email, { subject: new RegExp(`Bell test ${suffix}`) });

  await page.goto("/");
  const bell = page.getByRole("button", { name: /^Notifications/ });
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("button", { name: /Notifications, \d+ unread/ })).toBeVisible({
      timeout: 1000,
    });
  }).toPass({ timeout: 20_000 });
  await bell.click();
  const list = page.getByRole("list", { name: "Notifications" });
  const item = list.getByRole("listitem").filter({ hasText: `Bell test ${suffix}` });
  await expect(item).toContainText("Mailing sent");
  await page.getByRole("button", { name: "Mark all as read" }).click();
  await expect(item.getByRole("button", { name: "Mark as read" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();

  // Opening a notification goes to the mailing.
  await item.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/mailings/${mailing.id}`));
  await expect(page.getByRole("heading", { name: `Bell test ${suffix}`, level: 1 })).toBeVisible();
});

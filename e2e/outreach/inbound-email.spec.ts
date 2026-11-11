import { ADMIN, ADMIN_STATE } from "../support/accounts";
import { api, createContact, unique } from "./api";
import { uniqueEmail, waitForMail } from "../support/mailpit";
import { expect, test } from "./fixtures";

test.use({ storageState: ADMIN_STATE });

/** A raw message as a mail server would post it, with a trusted authentication result. */
function rawMessage(options: {
  authservId: string;
  from: string;
  to: string;
  subject: string;
  body: string;
  fromName?: string;
  toName?: string;
}) {
  const domain = options.from.split("@")[1]!;
  return [
    `Authentication-Results: ${options.authservId}; dkim=pass header.d=${domain}; spf=pass smtp.mailfrom=${domain}`,
    `From: ${options.fromName ?? "Avery Admin"} <${options.from}>`,
    `To: ${options.toName ?? "Morgan Partner"} <${options.to}>`,
    `Subject: ${options.subject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${unique()}@mail.example.org>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    options.body,
    "",
  ].join("\r\n");
}

test("mail posted to the inbound webhook is logged and creates the contact", async ({ page }) => {
  const suffix = unique();
  const name = `Logging ${suffix}`;
  const authservId = `mx-${suffix}.example.org`;
  const external = `morgan-${suffix}@partner.example.org`;
  const subject = `Our call on ${suffix}`;

  // An account with a trusted authentication server and a webhook secret.
  await page.goto("/admin/email-accounts");
  await page.getByRole("button", { name: "Add account" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByLabel("Sender name").fill("Example Nonprofit");
  await dialog.getByLabel("Sender address").fill("log@example.org");
  await dialog.getByLabel("Server", { exact: true }).fill("localhost");
  await dialog.getByLabel("Security").click();
  await page.getByRole("option", { name: "None (development only)" }).click();
  await dialog.getByLabel("Port", { exact: true }).fill("1025");
  await dialog.getByLabel("Trusted authentication server").fill(authservId);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Account saved")).toBeVisible();

  const card = page.locator('[data-slot="card"]').filter({ hasText: name });
  await card.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Generate webhook secret" }).click();
  const secretDialog = page.getByRole("dialog", { name: "Webhook secret" });
  const secret = await secretDialog.getByLabel("Secret").inputValue();
  const inboundUrl = await secretDialog.getByLabel("Inbound URL (raw messages)").inputValue();
  expect(inboundUrl).toMatch(/\/api\/v1\/inbound-email\/[0-9a-f-]{36}$/);
  await secretDialog.getByRole("button", { name: "Close" }).first().click();
  await expect(card.getByText("Webhook", { exact: true })).toBeVisible();

  const response = await page.request.post(new URL(inboundUrl).pathname, {
    headers: { authorization: `Bearer ${secret}`, "content-type": "message/rfc822" },
    data: rawMessage({
      authservId,
      from: ADMIN.email,
      to: external,
      subject,
      body: "Thanks for the call today. Here are the notes we talked about.",
    }),
  });
  expect(response.status()).toBe(202);
  expect(await response.json()).toMatchObject({ duplicate: false });

  // The worker logs it in the background.
  await page.goto("/emails");
  await page.getByRole("searchbox").fill(subject);
  const row = page.getByRole("listitem").filter({ hasText: subject });
  await expect(async () => {
    await page.reload();
    await expect(row).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await expect(row).toContainText(external);
  await row.getByRole("link").first().click();
  await expect(page.getByRole("heading", { name: subject })).toBeVisible();
  await expect(page.getByText("Thanks for the call today.")).toBeVisible();

  // The new address became a contact with the email on its timeline.
  await page
    .getByRole("link", { name: /Morgan Partner/ })
    .first()
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Morgan Partner");
  await page.getByRole("tab", { name: "Timeline" }).click();
  await expect(page.getByText(subject).first()).toBeVisible();
});

test("received mail is logged from the contact and answered with Reply", async ({ page }) => {
  const suffix = unique();
  const authservId = `mx-${suffix}.example.org`;
  const account = await api<{ id: string }>(page, "POST", "/email-accounts", {
    name: `Replies ${suffix}`,
    fromName: "Example Nonprofit",
    fromEmail: "hello@example.org",
    smtpHost: "localhost",
    smtpPort: 1025,
    smtpSecurity: "none",
    trustedAuthservId: authservId,
  });
  const { secret } = await api<{ secret: string }>(
    page,
    "POST",
    `/email-accounts/${account.id}/inbound-secret`,
  );
  const external = `sky-${suffix}@partner.example.org`;
  const subject = `Question about volunteering ${suffix}`;
  const response = await page.request.post(`/api/v1/inbound-email/${account.id}`, {
    headers: { authorization: `Bearer ${secret}`, "content-type": "message/rfc822" },
    data: rawMessage({
      authservId,
      from: external,
      fromName: "Sky Partner",
      to: ADMIN.email,
      toName: "Avery Admin",
      subject,
      body: "Hello, can I help at the summer fair?",
    }),
  });
  expect(response.status()).toBe(202);

  await page.goto("/emails?direction=inbound");
  await page.getByRole("searchbox").fill(subject);
  const row = page.getByRole("listitem").filter({ hasText: subject });
  await expect(async () => {
    await page.reload();
    await expect(row).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await row.getByRole("link").first().click();
  await expect(page.getByText("Received by Avery Admin")).toBeVisible();
  await page.getByRole("button", { name: "Reply" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Subject")).toHaveValue(`Re: ${subject}`);
  const editor = dialog.getByRole("textbox", { name: "Message" });
  await editor.click();
  await editor.pressSequentially("Yes, of course. See you there.");
  await dialog.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Email queued for sending")).toBeVisible();

  const reply = await waitForMail(external, { subject: new RegExp(`Re: ${subject}`) });
  expect(reply.text).toContain("Yes, of course. See you there.");
  await expect(async () => {
    await page.reload();
    await expect(page.getByText("2 messages")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 20_000 });
});

test("a hard bounce reported by the mail server suppresses the address", async ({ page }) => {
  const suffix = unique();
  const account = await api<{ id: string }>(page, "POST", "/email-accounts", {
    name: `Events ${suffix}`,
    fromName: "Example Nonprofit",
    fromEmail: "events@example.org",
    smtpHost: "localhost",
    smtpPort: 1025,
    smtpSecurity: "none",
  });
  const { secret } = await api<{ secret: string }>(
    page,
    "POST",
    `/email-accounts/${account.id}/inbound-secret`,
  );
  const email = uniqueEmail("bounced");
  const contact = await createContact(page, { firstName: "Bo", lastName: `Bounce${suffix}`, email });
  const response = await page.request.post(`/api/v1/email-events/${account.id}`, {
    headers: { authorization: `Bearer ${secret}` },
    data: { events: [{ type: "bounce", bounceType: "hard", email }] },
  });
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ applied: 1 });

  await page.goto(`/contacts/${contact.id}`);
  await expect(page.getByText("Bounced").first()).toBeVisible();
  await page.goto(`/admin/email-accounts?tab=suppressions&q=${encodeURIComponent(email)}`);
  const entry = page.getByRole("row").filter({ hasText: email });
  await expect(entry).toContainText("Bounced");
});

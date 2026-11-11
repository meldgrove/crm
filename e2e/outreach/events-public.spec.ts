import type { Page } from "@playwright/test";
import { ADMIN_STATE } from "../support/accounts";
import { uniqueEmail, waitForMail } from "../support/mailpit";
import {
  api,
  createContact,
  createPublishedEvent,
  createStaticSegment,
  unique,
  type EventRecord,
} from "./api";
import { expect, test } from "./fixtures";

type Registration = { id: string; status: string; answers: Record<string, unknown> };

/** Fills and sends the public registration form once the security check is solved. */
async function register(
  page: Page,
  event: EventRecord,
  person: { firstName: string; lastName: string; email: string; workshop?: string },
) {
  await page.goto(`/public/events/${event.slug}`);
  await page.getByLabel("First name").fill(person.firstName);
  await page.getByLabel("Last name").fill(person.lastName);
  await page.getByLabel("Email").fill(person.email);
  await page.getByLabel("Which workshop?").selectOption({ label: person.workshop ?? "Gardening" });
  await page.getByLabel(/I agree that my details are stored/).check();
  await expect(page.getByText("Security check complete.")).toBeVisible();
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page.getByRole("heading", { name: "Thank you" })).toBeVisible();
}

async function registrations(page: Page, event: EventRecord, email: string): Promise<Registration[]> {
  const list = await api<{ items: Registration[] }>(
    page,
    "GET",
    `/events/${event.id}/registrations?q=${encodeURIComponent(email)}`,
  );
  return list.items;
}

test.describe("public registration", () => {
  test.use({ storageState: ADMIN_STATE });

  test("a visitor registers, confirms by email, manages and cancels the registration", async ({
    page,
    visitor,
  }) => {
    const event = await createPublishedEvent(page, { title: `Open day ${unique()}` });
    const email = uniqueEmail("visitor");

    await register(visitor, event, { firstName: "Sasha", lastName: "Visitor", email });
    await expect(visitor.getByText("we've sent an email to the address you entered")).toBeVisible();

    const confirm = await waitForMail(email, { subject: /Please confirm your registration/ });
    expect(confirm.text).toContain("Sasha");
    const confirmLink = confirm.links.find((link) => link.includes("/public/events/confirm"));
    expect(confirmLink).toBeTruthy();

    // Opening the link changes nothing; the button confirms.
    await visitor.goto(confirmLink!);
    await expect(visitor.getByRole("heading", { name: "Confirm your registration" })).toBeVisible();
    expect((await registrations(page, event, email))[0]?.status).toBe("pending");
    await visitor.getByRole("button", { name: "Confirm registration" }).click();
    await expect(visitor.getByRole("heading", { name: "You're registered" })).toBeVisible();
    expect((await registrations(page, event, email))[0]?.status).toBe("registered");

    const confirmed = await waitForMail(email, { subject: /You're registered/ });
    expect(confirmed.attachments.map((file) => file.contentType)).toContainEqual(
      expect.stringContaining("text/calendar"),
    );
    const manageLink = confirmed.links.find((link) => link.includes("/public/events/manage"));
    expect(manageLink).toBeTruthy();

    // Registering again shows the same neutral page and emails the link to the registration.
    await register(visitor, event, { firstName: "Someone", lastName: "Else", email });
    const existing = await waitForMail(email, { subject: /Your registration for/ });
    expect(existing.links.some((link) => link.includes("/public/events/manage"))).toBe(true);
    expect(existing.text).not.toContain("Someone");

    // The manage page: change the answers, then cancel.
    await visitor.goto(manageLink!);
    await expect(visitor.getByRole("heading", { name: "Your registration" })).toBeVisible();
    await visitor.getByLabel("Which workshop?").selectOption({ label: "Cooking" });
    await visitor.getByRole("button", { name: "Save answers" }).click();
    await expect(visitor.getByRole("heading", { name: "Saved" })).toBeVisible();
    expect((await registrations(page, event, email))[0]?.answers).toMatchObject({ workshop: "cooking" });

    await visitor.goto(manageLink!);
    await visitor.getByLabel("Yes, cancel my registration.").check();
    await visitor.getByRole("button", { name: "Cancel registration" }).click();
    await expect(visitor.getByRole("heading", { name: "Registration cancelled" })).toBeVisible();
    expect((await registrations(page, event, email))[0]?.status).toBe("cancelled");
  });

  test("with one place, the second registrant waits and moves up when the first cancels", async ({
    page,
    visitor,
  }) => {
    const event = await createPublishedEvent(page, {
      title: `Small workshop ${unique()}`,
      capacity: 1,
      waitlistEnabled: true,
      requireConfirmation: false,
    });
    const first = uniqueEmail("first");
    const second = uniqueEmail("second");

    await register(visitor, event, { firstName: "Kai", lastName: "First", email: first });
    const registered = await waitForMail(first, { subject: /You're registered/ });
    await visitor.goto(`/public/events/${event.slug}`);
    await expect(visitor.getByText("Fully booked: register to join the waitlist.")).toBeVisible();

    await register(visitor, event, { firstName: "Lee", lastName: "Second", email: second });
    await waitForMail(second, { subject: /You're on the waitlist/ });
    expect((await registrations(page, event, second))[0]?.status).toBe("waitlisted");

    await visitor.goto(registered.links.find((link) => link.includes("/public/events/manage"))!);
    await visitor.getByLabel("Yes, cancel my registration.").check();
    await visitor.getByRole("button", { name: "Cancel registration" }).click();
    await expect(visitor.getByRole("heading", { name: "Registration cancelled" })).toBeVisible();

    const promoted = await waitForMail(second, { subject: /A place is free for you/ });
    expect(promoted.attachments.length).toBeGreaterThan(0);
    expect((await registrations(page, event, second))[0]?.status).toBe("registered");
  });
});

test.describe("invitations and languages", () => {
  test.use({ storageState: ADMIN_STATE });

  test("an invited contact accepts on the manage page, another declines", async ({ page, visitor }) => {
    const event = await createPublishedEvent(page, {
      title: `Members' evening ${unique()}`,
      requireConfirmation: false,
    });
    const yes = uniqueEmail("rsvp-yes");
    const no = uniqueEmail("rsvp-no");
    const contacts = [
      await createContact(page, { firstName: "Yara", lastName: "Accepts", email: yes }),
      await createContact(page, { firstName: "Noel", lastName: "Declines", email: no }),
    ];
    const segment = await createStaticSegment(
      page,
      `Members ${unique()}`,
      contacts.map((contact) => contact.id),
    );
    await api(page, "POST", `/events/${event.id}/invite`, {
      segmentId: segment.id,
      email: {
        subject: "You're invited: {{event.title}}",
        bodyHtml: '<p>Hello {{contact.firstName}}, <a href="{{registration.manageUrl}}">answer here</a>.</p>',
      },
    });

    const invitationYes = await waitForMail(yes, { subject: /You're invited/, timeoutMs: 120_000 });
    const answerYes = invitationYes.links.find((link) => link.includes("/public/events/manage"))!;
    await visitor.goto(answerYes);
    await expect(visitor.getByRole("heading", { name: "You're invited" })).toBeVisible();
    await visitor.getByLabel("Which workshop?").selectOption({ label: "Cooking" });
    await visitor.getByRole("button", { name: "Yes, I'll come" }).click();
    await expect(visitor.getByText("Thank you! Your place is confirmed.")).toBeVisible();
    await waitForMail(yes, { subject: /You're registered/ });
    expect((await registrations(page, event, yes))[0]).toMatchObject({
      status: "registered",
      answers: { workshop: "cooking" },
    });

    const invitationNo = await waitForMail(no, { subject: /You're invited/, timeoutMs: 60_000 });
    await visitor.goto(invitationNo.links.find((link) => link.includes("/public/events/manage"))!);
    await visitor.getByRole("button", { name: "No, I can't come" }).click();
    await expect(visitor.getByRole("heading", { name: "Thanks for letting us know" })).toBeVisible();
    expect((await registrations(page, event, no))[0]?.status).toBe("cancelled");
  });

  test("a German visitor registers and gets German emails", async ({ page, visitor }) => {
    test.setTimeout(90_000);
    const event = await createPublishedEvent(page, { title: `Sommerfest ${unique()}` });
    const email = uniqueEmail("besuch");
    await visitor.goto(`/public/events/${event.slug}?lang=de`);
    await visitor.getByLabel("Vorname").fill("Mika");
    await visitor.getByLabel("Nachname").fill("Besuch");
    await visitor.getByLabel("E-Mail").fill(email);
    await visitor.getByLabel("Which workshop?").selectOption({ label: "Gardening" });
    await visitor.getByLabel(/Ich bin einverstanden/).check();
    await expect(visitor.getByText("Sicherheitsprüfung abgeschlossen.")).toBeVisible();
    await visitor.getByRole("button", { name: "Anmelden" }).click();
    await expect(visitor.getByRole("heading", { name: "Vielen Dank" })).toBeVisible();

    const confirm = await waitForMail(email, { subject: /Bitte bestätige deine Anmeldung/ });
    await visitor.goto(confirm.links.find((link) => link.includes("/public/events/confirm"))!);
    await expect(visitor.locator("html")).toHaveAttribute("lang", "de");
    await visitor.getByRole("button", { name: "Anmeldung bestätigen" }).click();
    await expect(visitor.getByRole("heading", { name: "Du bist angemeldet" })).toBeVisible();
    const confirmed = await waitForMail(email, { subject: /Du bist angemeldet/ });
    expect(confirmed.text).toMatch(/Juni 2027/);
  });
});

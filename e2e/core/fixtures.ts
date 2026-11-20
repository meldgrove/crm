import { createHmac } from "node:crypto";
import { join } from "node:path";
import {
  test as base,
  expect,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  type APIRequestContext,
} from "@playwright/test";
import type { Activity } from "@crm/shared/api/activities";
import type { CreatedApiKey } from "@crm/shared/api/api-keys";
import type { Contact } from "@crm/shared/api/contacts";
import type { Deal, Pipeline } from "@crm/shared/api/deals";
import type { Event } from "@crm/shared/api/events";
import type { Meeting } from "@crm/shared/api/meetings";
import type { Organization } from "@crm/shared/api/organizations";
import type { Team } from "@crm/shared/api/teams";
import type { Webhook } from "@crm/shared/api/webhooks";
import type { CustomFieldDefinition } from "@crm/shared/custom-fields";
import { ADMIN, ADMIN_STATE } from "../support/accounts";
import { uniqueEmail, waitForMail } from "../support/mailpit";

export { expect, ADMIN, ADMIN_STATE };

/**
 * Collects what goes wrong in a browser page: uncaught errors, React and
 * console errors, and server errors (5xx). Client errors (4xx) are expected
 * in some journeys (a viewer trying something, a conflict) and only fail a
 * test when it asserts them.
 */
export function watchPage(page: Page, problems: string[]) {
  page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    // The browser logs every non-2xx response; responses are checked below.
    if (/Failed to load resource/.test(text)) return;
    problems.push(`console error: ${text}`);
  });
  page.on("response", (response) => {
    if (response.status() >= 500) {
      problems.push(`${response.status()} ${response.request().method()} ${response.url()}`);
    }
  });
}

type Fixtures = {
  /** Problems seen in any page of the test's contexts; the test fails if any remain. */
  problems: string[];
  /** Opens a separate browser session (another person), watched like the main page. */
  newSession: (storageState?: string) => Promise<{ context: BrowserContext; page: Page }>;
};

type WorkerFixtures = {
  /**
   * A member invited once per test run and shared by the tests that need a
   * second person. Invitation links are rate-limited (30 requests per client
   * per 10 minutes), so tests invite fresh people only when the invitation or
   * the account itself is what they test. `state` is their saved sign-in.
   */
  colleague: Person & { state: string };
};

export const test = base.extend<Fixtures, WorkerFixtures>({
  colleague: [
    async ({ browser }, use, workerInfo) => {
      const baseURL = workerInfo.project.use.baseURL!;
      const admin = await browser.newContext({ storageState: ADMIN_STATE, baseURL });
      const own = await browser.newContext({ baseURL });
      const person = await invitePerson(await admin.newPage(), await own.newPage(), {
        name: unique("Casey Colleague"),
        role: "Member",
        prefix: "colleague",
      });
      const state = join(workerInfo.project.outputDir, `colleague-${workerInfo.workerIndex}.json`);
      await own.storageState({ path: state });
      await admin.close();
      await own.close();
      await use({ ...person, state });
    },
    { scope: "worker" },
  ],
  problems: [
    async ({ context }, use) => {
      const problems: string[] = [];
      context.pages().forEach((page) => watchPage(page, problems));
      context.on("page", (page) => watchPage(page, problems));
      await use(problems);
      expect(problems, "errors in the browser or 5xx responses").toEqual([]);
    },
    { auto: true },
  ],
  newSession: async ({ browser, problems }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async (storageState) => {
      const context = await browser.newContext({
        storageState,
        baseURL: test.info().project.use.baseURL,
        locale: "en-US",
        timezoneId: "UTC",
      });
      contexts.push(context);
      context.on("page", (page) => watchPage(page, problems));
      const page = await context.newPage();
      return { context, page };
    });
    for (const context of contexts) await context.close();
  },
});

/** A name that is unique per run, so tests can run again on the same database. */
export function unique(prefix: string): string {
  return `${prefix} ${Date.now().toString(36).slice(-5)}${Math.floor(Math.random() * 100)}`;
}

/**
 * Signs in on the sign-in page. Sign-in attempts are rate-limited per client
 * (a few per 10 seconds); a refused attempt is repeated after the window.
 */
export async function signIn(page: Page, email: string, password: string) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    const answer = page.waitForResponse((response) => response.url().includes("/api/auth/sign-in/email"));
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    if ((await answer).status() !== 429 || attempt >= 3) return;
    await expect(page.getByText("Too many attempts. Wait a minute, then try again.")).toBeVisible();
    await page.waitForTimeout(10_000);
  }
}

export type Person = { name: string; email: string; password: string };

/**
 * Invites a person from /admin/users as the signed-in administrator, opens the
 * invitation from the email in a fresh session, sets the password and lands on
 * the home page signed in as them.
 */
export async function invitePerson(
  adminPage: Page,
  personPage: Page,
  options: {
    name: string;
    role: "Viewer" | "Member" | "Manager" | "Administrator";
    /** Names of teams the person joins. */
    teams?: string[];
    prefix?: string;
  },
): Promise<Person> {
  const email = uniqueEmail(options.prefix ?? options.role.toLowerCase());
  const password = `pw-${Math.random().toString(36).slice(2)}-e2e`;
  await adminPage.goto("/admin/users");
  await adminPage.getByRole("button", { name: "Invite person" }).click();
  const dialog = adminPage.getByRole("dialog", { name: "Invite a person" });
  await dialog.getByLabel("Name").fill(options.name);
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByLabel("Role").click();
  await adminPage.getByRole("option", { name: new RegExp(`^${options.role}`) }).click();
  for (const team of options.teams ?? []) await dialog.getByRole("checkbox", { name: team }).check();
  await dialog.getByRole("button", { name: "Send invitation" }).click();
  await expect(dialog.getByLabel("Invitation link")).toHaveValue(/\/invite\//);
  await dialog.getByRole("button", { name: "Done" }).click();

  const mail = await waitForMail(email, { subject: /invit/i });
  const link = mail.links.find((href) => href.includes("/invite/"));
  expect(link, "invitation link in the email").toBeTruthy();
  await personPage.goto(link!);
  await expect(personPage.getByLabel("Email")).toHaveValue(email);
  await personPage.getByLabel("Password", { exact: true }).fill(password);
  await personPage.getByLabel("Repeat password").fill(password);
  await personPage.getByRole("button", { name: "Activate account" }).click();
  await expect(personPage).toHaveURL(/\/$/);
  await expect(personPage.getByRole("heading", { level: 1 })).toBeVisible();
  return { name: options.name, email, password };
}

/** The current TOTP code (RFC 6238, SHA-1, 6 digits, 30 seconds) of a base32 secret. */
export function totp(secret: string, at = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = secret.replace(/=+$/, "").replace(/\s/g, "").toUpperCase();
  let bits = "";
  for (const char of clean) bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  const bytes = Buffer.alloc(Math.floor(bits.length / 8));
  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = parseInt(bits.slice(index * 8, index * 8 + 8), 2);
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const hmac = createHmac("sha1", bytes).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 0xf;
  const code = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return code.toString().padStart(6, "0");
}

/** What the REST API answers on the paths the tests use (from the shared contracts). */
type Created = {
  "/contacts": Contact;
  "/organizations": Organization;
  "/deals": Deal;
  "/events": Event;
  "/pipelines": Pipeline;
  "/meetings": Meeting;
  "/teams": Team;
  "/activities": Activity;
  "/api-keys": CreatedApiKey;
  "/metadata/contact/custom-fields": CustomFieldDefinition;
};
type Read<P extends string> = P extends `/contacts/${string}`
  ? Contact
  : P extends "/pipelines"
    ? { items: Pipeline[] }
    : P extends "/webhooks"
      ? { items: Webhook[] }
      : unknown;
type Written<P extends string> = P extends keyof Created
  ? Created[P]
  : P extends `/contacts/${string}`
    ? Contact
    : unknown;

/** JSON calls to the REST API with the session of a page's context (sends the Origin header). */
export function apiOf(request: APIRequestContext, baseURL: string) {
  const headers = { origin: baseURL };
  const check = async (response: Awaited<ReturnType<APIRequestContext["get"]>>) => {
    if (!response.ok()) throw new Error(`${response.status()} ${response.url()}: ${await response.text()}`);
    const text = await response.text();
    return text ? (JSON.parse(text) as unknown) : undefined;
  };
  return {
    get: async <P extends string>(path: P) =>
      (await check(await request.get(`/api/v1${path}`, { headers }))) as Read<P>,
    post: async <P extends string>(path: P, data: unknown) =>
      (await check(await request.post(`/api/v1${path}`, { headers, data }))) as Written<P>,
    patch: async <P extends string>(path: P, data: unknown) =>
      (await check(await request.patch(`/api/v1${path}`, { headers, data }))) as Written<P>,
    delete: async (path: string) => {
      await check(await request.delete(`/api/v1${path}`, { headers }));
    },
  };
}

/** The REST API as the administrator, in a new request context. */
export async function adminApi(browser: Browser) {
  const baseURL = test.info().project.use.baseURL!;
  const context = await browser.newContext({ storageState: ADMIN_STATE, baseURL });
  return { api: apiOf(context.request, baseURL), dispose: () => context.close() };
}

/**
 * Chooses a record in a search combobox (organization, contact, person…): opens
 * it, types the query and picks the first matching option.
 */
export async function pickRecord(
  page: Page,
  scope: Page | Locator,
  combobox: string,
  query: string,
  option: string | RegExp = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
) {
  await scope.getByRole("combobox", { name: combobox }).click();
  await page.getByPlaceholder(/^Search /).fill(query);
  await page.getByRole("option", { name: option }).first().click();
  await expect(page.getByPlaceholder(/^Search /)).toHaveCount(0);
}

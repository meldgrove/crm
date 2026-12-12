import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { ADMIN_STATE, adminApi, expect, test, unique } from "./fixtures";

type Received = { headers: IncomingHttpHeaders; body: { topic?: string; data?: { id?: string } } };

/** A local HTTP endpoint that records what it receives. */
async function startReceiver() {
  const received: Received[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    request.on("end", () => {
      try {
        received.push({ headers: request.headers, body: JSON.parse(body) });
      } catch {
        received.push({ headers: request.headers, body: {} });
      }
      response.writeHead(204).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/hooks/crm`,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test.describe("integrations", () => {
  test.use({ storageState: ADMIN_STATE });

  test("API keys are shown once, work with the REST API and can be revoked", async ({ page, playwright }) => {
    const name = unique("Volunteer sync");
    await page.goto("/admin/api-keys");
    await page.getByRole("button", { name: "Create API key" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Create API key" });
    await dialog.getByLabel("Name").fill(name);
    await dialog.getByRole("button", { name: "All read scopes" }).click();
    await expect(dialog.getByRole("checkbox", { name: "Contacts: Read" })).toBeChecked();
    await dialog.getByRole("button", { name: "Create", exact: true }).click();

    const reveal = page.getByRole("dialog", { name: "Copy your new API key" });
    await expect(reveal).toContainText("This is the only time the key is shown.");
    const token = await reveal.getByLabel("API key").inputValue();
    expect(token.length).toBeGreaterThan(20);
    await reveal.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("row", { name: new RegExp(name) })).toContainText("Active");

    // The key reads contacts through the REST API, without a session.
    const client = await playwright.request.newContext({ baseURL: test.info().project.use.baseURL });
    const response = await client.get("/api/v1/contacts", { headers: { authorization: `Bearer ${token}` } });
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(Array.isArray(body.items)).toBe(true);
    // It has no write scope.
    const write = await client.post("/api/v1/contacts", {
      headers: { authorization: `Bearer ${token}` },
      data: { firstName: "Not", lastName: "Allowed" },
    });
    expect(write.status()).toBe(403);

    // Revoked keys stop working at once.
    await page.getByRole("button", { name: `Actions for ${name}` }).click();
    await page.getByRole("menuitem", { name: "Revoke" }).click();
    await page
      .getByRole("alertdialog", { name: `Revoke “${name}”?` })
      .getByRole("button", { name: "Revoke" })
      .click();
    await expect(page.getByRole("row", { name: new RegExp(name) })).toContainText("Revoked");
    const after = await client.get("/api/v1/contacts", { headers: { authorization: `Bearer ${token}` } });
    expect(after.status()).toBe(401);
    await client.dispose();
  });

  test("webhooks deliver events to a receiver and log the deliveries", async ({ page, browser }) => {
    const receiver = await startReceiver();
    try {
      const name = unique("Volunteer portal");
      await page.goto("/admin/webhooks");
      await page.getByRole("button", { name: "Create webhook" }).first().click();
      const dialog = page.getByRole("dialog", { name: "Create webhook" });
      await dialog.getByLabel("Name").fill(name);
      await dialog.getByLabel("Endpoint URL").fill(receiver.url);
      await dialog.getByRole("checkbox", { name: /contact\.created/ }).check();
      await dialog.getByRole("button", { name: "Create" }).click();
      const secret = page.getByRole("dialog", { name: "Copy the signing secret" });
      await expect(secret.getByLabel("Signing secret")).not.toHaveValue("");
      await secret.getByRole("button", { name: "Done" }).click();
      await expect(page.getByRole("row", { name: new RegExp(name) })).toContainText("Active");

      // Creating a contact sends contact.created.
      const { api, dispose } = await adminApi(browser);
      const contact = await api.post("/contacts", { firstName: "Hook", lastName: unique("Receiver") });
      await dispose();
      await expect
        .poll(() => receiver.received.find((item) => item.body.data?.id === contact.id)?.body.topic, {
          timeout: 30_000,
        })
        .toBe("contact.created");
      const delivery = receiver.received.find((item) => item.body.data?.id === contact.id)!;
      expect(Object.keys(delivery.headers).some((header) => /signature/i.test(header))).toBe(true);

      // The delivery log shows it.
      await page.getByRole("link", { name }).click();
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
      const row = page.getByRole("row").filter({ hasText: "Contacts · Created" }).first();
      await expect(row).toContainText("Delivered");
      await expect(row).toContainText("204");
      await row.getByRole("link", { name: /Show delivery/ }).click();
      await expect(page.getByRole("dialog")).toContainText(contact.id);
    } finally {
      await receiver.close();
      // Remove the webhook so later runs don't retry deliveries to the closed receiver.
      const { api, dispose } = await adminApi(browser);
      const webhooks = await api.get("/webhooks");
      for (const webhook of webhooks.items) {
        if (webhook.urlHint === new URL(receiver.url).origin) await api.delete(`/webhooks/${webhook.id}`);
      }
      await dispose();
    }
  });

  test("the developer page explains the API", async ({ page }) => {
    await page.goto("/admin/api");
    await expect(page.getByRole("heading", { level: 1, name: "API" })).toBeVisible();
    await expect(page.locator("#main")).toContainText("/api/v1");
    await expect(page.locator("#main")).toContainText("Bearer");
    await expect(page.getByRole("link", { name: /openapi/i }).first()).toBeVisible();
  });
});

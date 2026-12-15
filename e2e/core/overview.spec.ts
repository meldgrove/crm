import { ADMIN, ADMIN_STATE, adminApi, expect, signIn, test, unique } from "./fixtures";

const isoDay = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

test.describe("overview pages", () => {
  test.use({ storageState: ADMIN_STATE });

  test("the home page shows deals, activity and records", async ({ page, browser }) => {
    const { api, dispose } = await adminApi(browser);
    const pipelines = await api.get("/pipelines");
    const pipeline =
      pipelines.items.find((item) => item.isActive) ??
      (await api.post("/pipelines", { name: unique("Home"), stages: [{ name: "Open" }] }));
    const deal = await api.post("/deals", {
      title: unique("Spring appeal"),
      pipelineId: pipeline.id,
      stageId: pipeline.stages.find((stage) => stage.kind === "open")!.id,
      amount: 750,
      expectedCloseDate: isoDay(-400),
    });
    const contact = await api.post("/contacts", { firstName: "Dana", lastName: unique("Reyes") });
    await api.post("/activities", {
      entityType: "contact",
      entityId: contact.id,
      type: "call",
      title: unique("Thanked for the donation"),
    });
    await dispose();

    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(ADMIN.name.split(" ")[0]!);
    const totals = page
      .getByRole("list", { name: "Totals" })
      .or(page.getByRole("region", { name: "Totals" }));
    await expect(totals.getByRole("link", { name: /^Contacts \d/ })).toBeVisible();
    await expect(page.getByRole("region", { name: "My open deals" })).toContainText(deal.title);
    await expect(page.getByRole("region", { name: "Upcoming meetings" })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Recent activity" })).toContainText(
      "Thanked for the donation",
    );
    await expect(page.getByRole("region", { name: "Your records" })).toContainText(contact.name);
    await page.getByRole("region", { name: "My open deals" }).getByRole("link", { name: deal.title }).click();
    await expect(page).toHaveURL(new RegExp(`/deals/${deal.id}$`));
  });

  test("retry a failed follow-up, reschedule it from Overview and complete it", async ({ page, browser }) => {
    const { api, dispose } = await adminApi(browser);
    const contact = await api.post("/contacts", { firstName: "Kai", lastName: unique("Reed") });
    await dispose();
    const path = `/api/v1/follow-ups/contact/${contact.id}`;
    const action = unique("Call back");
    await page.goto(`/contacts/${contact.id}`);
    await page.getByRole("button", { name: "Set next action" }).click();
    const draft = page.getByLabel("Next action", { exact: true });
    const due = page.getByLabel("Due date", { exact: true });
    const save = page.getByRole("button", { name: "Save", exact: true });
    await draft.fill(action);
    const earlier = isoDay(-2);
    await due.fill(earlier);
    await page.route(path, (route) => route.abort("connectionreset"), { times: 1 });
    const failed = page.waitForEvent(
      "requestfailed",
      (request) => request.method() === "PUT" && request.url().endsWith(path),
    );
    await save.click();
    await failed;
    await expect(draft).toHaveValue(action);
    await expect(due).toHaveValue(earlier);
    await save.click();
    const section = page.getByRole("region", { name: "Next action" });
    await expect(section).toContainText(action);
    await page.goto("/");
    const link = page.getByRole("link").filter({ hasText: action });
    await expect(link).toContainText("Overdue");
    await link.click();
    await section.getByRole("button", { name: "Edit or reschedule" }).click();
    const later = isoDay(3);
    await due.fill(later);
    await save.click();
    await expect(section.locator("time")).toHaveAttribute("datetime", later);
    await section.getByRole("button", { name: "Done" }).click();
    await expect(section.getByRole("button", { name: "Set next action" })).toBeVisible();
    const refreshed = page.waitForResponse("**/api/v1/follow-ups");
    await page.goto("/");
    expect(await (await refreshed).json()).toMatchObject({
      items: expect.not.arrayContaining([expect.objectContaining({ entityId: contact.id })]),
    });
    await expect(link).toHaveCount(0);
  });

  test("the audit log lists security events", async ({ page, browser, newSession }) => {
    // A failed sign-in and a new API key.
    const stranger = await newSession();
    await signIn(stranger.page, ADMIN.email, "not-the-password");
    await expect(stranger.page.getByText(/email or password/i)).toBeVisible();
    const { api, dispose } = await adminApi(browser);
    const key = await api.post("/api-keys", {
      name: unique("Audit probe"),
      role: "viewer",
      scopes: ["contacts:read"],
    });
    await dispose();

    await page.goto("/admin/audit-log");
    await expect(page.getByRole("heading", { level: 1, name: "Audit log" })).toBeVisible();
    await page.getByRole("combobox", { name: "Category" }).click();
    await page.getByRole("option", { name: "Security" }).click();
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/category=security/);
    const rows = page.getByRole("row");
    await expect(rows.filter({ hasText: "Sign-in failed" }).first()).toBeVisible();
    await expect(rows.filter({ hasText: "Signed in" }).first()).toBeVisible();
    const created = rows.filter({ hasText: "API key created" }).filter({ hasText: key.apiKey.id });
    await expect(created.first()).toBeVisible();
    await created.first().getByRole("button", { name: "Show details" }).click();
    await expect(page.getByText("IP address")).toBeVisible();
    // Every entry shown is a security event.
    const entries = rows.filter({ has: page.getByRole("button", { name: /^(Show|Hide) details$/ }) });
    for (const entry of (await entries.all()).slice(0, 10)) await expect(entry).toContainText("Security");
  });

  test("the status page shows the database and the worker", async ({ page }) => {
    await page.goto("/admin/status");
    await expect(page.getByRole("heading", { level: 1, name: "Status" })).toBeVisible();
    const main = page.locator("#main");
    await expect(main).toContainText("Database");
    await expect(main).toContainText("Background jobs");
    await expect(main).toContainText("Jobs by task");
    await expect(main.getByText("OK", { exact: true }).first()).toBeVisible();
    await expect(main).toContainText(/migrations applied/);
  });
});

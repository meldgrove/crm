import type { Page } from "@playwright/test";
import { ADMIN_STATE, adminApi, expect, pickRecord, test, unique } from "./fixtures";

const column = (page: Page, stage: string) => page.getByRole("region", { name: stage, exact: true });

test.describe("deals", () => {
  test.use({ storageState: ADMIN_STATE });

  test("administrators set up a pipeline and its stages", async ({ page }) => {
    const name = unique("Grants");
    await page.goto("/admin/pipelines");
    await page.getByRole("button", { name: "New pipeline" }).first().click();
    const dialog = page.getByRole("dialog", { name: "New pipeline" });
    await dialog.getByLabel("Name").fill(name);
    await dialog.getByLabel("Description").fill("Applications to foundations");
    await dialog.getByRole("button", { name: "Create pipeline" }).click();
    await expect(page.getByText("Pipeline created")).toBeVisible();

    const stages = page.getByRole("list", { name: `Stages of ${name}` });
    await expect(stages.getByRole("textbox", { name: "Stage name" })).toHaveCount(4);
    await expect(stages.getByRole("textbox", { name: "Stage name" }).first()).toHaveValue("Qualified");

    // Add a stage and change its probability.
    const card = page
      .getByRole("region", { name })
      .or(page.locator("[aria-labelledby]").filter({ has: stages }));
    await card.getByLabel("Name of the new stage").fill("Submitted");
    await card.getByRole("button", { name: "Add stage" }).click();
    await expect(page.getByText("Stage added")).toBeVisible();
    await expect(stages.getByRole("textbox", { name: "Stage name" })).toHaveCount(5);
    const submitted = stages
      .getByRole("listitem")
      .filter({ has: page.getByRole("button", { name: "Reorder Submitted" }) });
    await submitted.getByRole("spinbutton", { name: "Probability (%)" }).fill("40");
    await submitted.getByRole("button", { name: "Save Submitted" }).click();
    await expect(page.getByText("Stage saved")).toBeVisible();

    await page.reload();
    const reloaded = page
      .getByRole("list", { name: `Stages of ${name}` })
      .getByRole("listitem")
      .filter({ has: page.getByRole("button", { name: "Reorder Submitted" }) });
    await expect(reloaded.getByRole("spinbutton", { name: "Probability (%)" })).toHaveValue("40");
  });

  test("deals on the board, in the list and on their page", async ({ page, browser }) => {
    const { api, dispose } = await adminApi(browser);
    const pipeline = await api.post("/pipelines", {
      name: unique("Partnerships"),
      stages: [
        { name: "Lead", probability: 10 },
        { name: "Talks", probability: 50 },
        { name: "Signed", kind: "won", probability: 100 },
        { name: "Dropped", kind: "lost", probability: 0 },
      ],
    });
    const lead = pipeline.stages[0]!;
    const organization = await api.post("/organizations", { name: unique("Lakeside Library") });
    const contact = await api.post("/contacts", { firstName: "Iris", lastName: unique("Novak") });
    const other = await api.post("/deals", {
      title: unique("Reading program"),
      pipelineId: pipeline.id,
      stageId: lead.id,
      amount: 500,
    });
    await dispose();

    // Create a deal in the form.
    const title = unique("Book drive sponsorship");
    await page.goto("/deals/new");
    await page.getByLabel("Title").fill(title);
    await page.getByRole("combobox", { name: "Pipeline" }).click();
    await page.getByRole("option", { name: pipeline.name }).click();
    await page.getByRole("combobox", { name: "Stage" }).click();
    await page.getByRole("option", { name: "Lead" }).click();
    await page.getByLabel("Amount").fill("1500");
    await pickRecord(page, page, "Organization", organization.name);
    await pickRecord(page, page, "Contact", contact.lastName!);
    await page.getByLabel("Role").fill("Sponsor contact");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
    const dealUrl = page.url();

    // The board shows both deals in the first stage with totals.
    await page.goto("/deals");
    await page.getByRole("combobox", { name: "Pipeline" }).click();
    await page.getByRole("option", { name: pipeline.name }).click();
    await expect(page.getByRole("region", { name: `Board of ${pipeline.name}` })).toBeVisible();
    await expect(column(page, "Lead")).toContainText("2 deals");
    await expect(column(page, "Lead")).toContainText("2,000");
    await expect(column(page, "Lead")).toContainText(title);

    // Move with the "Move to" menu.
    await page.getByRole("button", { name: `Move ${title} to another stage` }).click();
    await page.getByRole("menuitem", { name: "Talks" }).click();
    await expect(page.getByText(`${title} moved to Talks`)).toBeVisible();
    await expect(column(page, "Talks")).toContainText(title);
    await expect(column(page, "Lead")).toContainText("1 deal");
    await expect(column(page, "Talks")).toContainText("1,500");

    // Move with the keyboard (drag handle).
    const announcements = page.locator('[id^="DndLiveRegion"]');
    await page.getByRole("button", { name: `Move ${other.title}`, exact: true }).focus();
    await page.keyboard.press("Space");
    await expect(announcements).toContainText(`${other.title} is over Lead`);
    // The drag library listens for keys a moment after the pick-up; retry
    // the first arrow key until it lands.
    await expect(async () => {
      if ((await announcements.textContent())?.includes(`${other.title} is over Lead`)) {
        await page.keyboard.press("ArrowRight");
      }
      await expect(announcements).toContainText(`${other.title} is over Talks`, { timeout: 1000 });
    }).toPass();
    const movedOnServer = () =>
      page.waitForResponse((response) => response.url().endsWith(`/deals/${other.id}/move`) && response.ok());
    let saved = movedOnServer();
    await page.keyboard.press("Space");
    await expect(announcements).toContainText(`${other.title} was dropped in Talks`);
    await saved;
    await expect(column(page, "Talks")).toContainText(other.title);
    await expect(column(page, "Talks")).toContainText("2 deals");
    await expect(column(page, "Lead")).toContainText("No deals");

    // And with the mouse: drag it back.
    const handle = page.getByRole("button", { name: `Move ${other.title}`, exact: true });
    const from = (await handle.boundingBox())!;
    const to = (await column(page, "Lead").boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y + 10, { steps: 5 });
    await page.mouse.move(to.x + to.width / 2, to.y + 120, { steps: 15 });
    await expect(announcements).toContainText(`${other.title} is over Lead`);
    saved = movedOnServer();
    await page.mouse.up();
    await saved;
    await expect(column(page, "Lead")).toContainText(other.title);
    await expect(column(page, "Talks")).not.toContainText(other.title);

    // List mode.
    await page.getByRole("radio", { name: "List" }).click();
    await expect(page.getByRole("row", { name: new RegExp(title) })).toBeVisible();
    await expect(page.getByRole("row", { name: new RegExp(title) })).toContainText("Talks");
    await page.getByRole("radio", { name: "Board" }).click();
    await expect(column(page, "Talks")).toBeVisible();

    // The deal page: move to won, see the stage history.
    await page.goto(dealUrl);
    const progress = page.getByRole("navigation", { name: "Stages" });
    await progress.getByRole("button", { name: "Move to Signed" }).click();
    await expect(page.getByText(`${title} moved to Signed`)).toBeVisible();
    await expect(page.getByText(/· Closed on /)).toBeVisible();
    await page.getByRole("tab", { name: "Stage history" }).click();
    const history = page.getByRole("tabpanel");
    await expect(history).toContainText("Lead");
    await expect(history).toContainText("Talks");
    await expect(history).toContainText("Signed");

    // Contacts on the deal.
    await page.getByRole("tab", { name: "Overview" }).click();
    const contacts = page
      .getByRole("region", { name: "Contacts" })
      .or(page.locator("[data-slot=card]").filter({ has: page.getByText("Contacts", { exact: true }) }));
    await expect(contacts).toContainText(contact.name);
    await expect(contacts).toContainText("Sponsor contact");
    await contacts.getByRole("button", { name: `Edit the role of ${contact.name}` }).click();
    const role = page.getByRole("dialog", { name: `Edit the role of ${contact.name}` });
    await role.getByLabel("Role").fill("Decision maker");
    await role.getByRole("button", { name: "Save" }).click();
    await expect(contacts).toContainText("Decision maker");

    // Related sections on the contact and the organization.
    const related = page
      .locator("[data-slot=card]")
      .filter({ has: page.getByText("Deals", { exact: true }) });
    await page.goto(`/contacts/${contact.id}`);
    await expect(related.getByRole("link", { name: title })).toBeVisible();
    await expect(related).toContainText("Signed");
    await page.goto(`/organizations/${organization.id}`);
    await expect(related.getByRole("link", { name: title })).toBeVisible();
    await related.getByRole("link", { name: title }).click();
    await expect(page).toHaveURL(dealUrl);
  });
});

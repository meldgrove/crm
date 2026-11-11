import { test as base, expect, type Page } from "@playwright/test";

/**
 * Problems a page reported while a test ran: console errors, uncaught exceptions and
 * failed requests (HTTP 5xx always; 4xx unless the test expects them).
 */
export type PageProblems = {
  list: string[];
  /** Accepts responses whose URL and status match (for intentional 4xx). */
  allow: (pattern: RegExp, status?: number) => void;
  /** Watches another page (for example in another browser context). */
  watch: (page: Page) => void;
};

type Allowed = { pattern: RegExp; status?: number }[];

function watch(page: Page, problems: string[], allowed: Allowed) {
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    // The browser logs every failed request once more; those are reported below.
    if (/Failed to load resource/.test(text)) return;
    // Playwright's trace recorder can't run inside sandboxed email frames (not an app error).
    if (/^Blocked script execution in 'about:srcdoc'/.test(text)) return;
    problems.push(`console: ${text}`);
  });
  page.on("pageerror", (error) => problems.push(`exception: ${error.message}`));
  page.on("response", (response) => {
    const status = response.status();
    if (status < 400) return;
    const url = response.url();
    if (allowed.some((entry) => entry.pattern.test(url) && (!entry.status || entry.status === status)))
      return;
    problems.push(`HTTP ${status} ${response.request().method()} ${url}`);
  });
}

export const test = base.extend<{ problems: PageProblems; visitor: Page }>({
  problems: [
    async ({ page }, use) => {
      const list: string[] = [];
      const allowed: Allowed = [];
      watch(page, list, allowed);
      page.context().on("page", (other) => watch(other, list, allowed));
      await use({
        list,
        allow: (pattern, status) => allowed.push({ pattern, status }),
        watch: (other) => watch(other, list, allowed),
      });
      expect(list, "the pages reported errors").toEqual([]);
    },
    { auto: true },
  ],
  /** A page of someone without a CRM account (its own browser context, no session). */
  visitor: async ({ browser, problems, baseURL }, use) => {
    const context = await browser.newContext({ baseURL, storageState: undefined });
    const page = await context.newPage();
    problems.watch(page);
    await use(page);
    await context.close();
  },
});

export { expect };

// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { issueChallenge } from "../captcha";
import { CaptchaField } from "../captcha-field";

/**
 * The browser script of the security check, in jsdom. jsdom has no Web
 * Worker, so this exercises the main-thread fallback; the worker runs the
 * same `search` function.
 */
/** The few DOM members the test uses (the server's TypeScript setup has no DOM library). */
type DomEvent = { defaultPrevented: boolean; preventDefault(): void };
type DomElement = {
  disabled: boolean;
  value: string;
  textContent: string | null;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  querySelector(selector: string): DomElement | null;
  addEventListener(type: string, listener: (event: DomEvent) => void): void;
  requestSubmit(): void;
};
const document = (
  globalThis as unknown as {
    document: { body: { innerHTML: string }; querySelector(s: string): DomElement | null };
  }
).document;

const script = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "captcha.js"), "utf8");

function setUp(options: { expiresIn?: number } = {}) {
  const challenge = { ...issueChallenge({ difficulty: 3000 }), ...options };
  document.body.innerHTML = `<form data-captcha method="post" action="/public/x">
    <input name="name" value="Ada" />
    ${CaptchaField({ challenge, locale: "en" })!.toString()}
    <button type="submit">Send</button>
  </form>`;
  const form = document.querySelector("form")!;
  const submits: boolean[] = [];
  // Runs after the script's listener; records whether it let the submit through.
  const record = (event: DomEvent) => {
    submits.push(!event.defaultPrevented);
    event.preventDefault();
  };
  new Function(script)();
  form.addEventListener("submit", record);
  return {
    form,
    submits,
    button: form.querySelector("button")!,
    input: form.querySelector("[data-captcha-input]")!,
    status: form.querySelector("[data-captcha-status]")!,
  };
}

function isSolution(value: string): boolean {
  const [salt, challenge, , , , number] = value.split(".");
  return createHash("sha256").update(`${salt}${number}`).digest("hex") === challenge;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("captcha.js", () => {
  it("solves in the background with the submit button disabled and an announced status", async () => {
    const { form, button, input, status } = setUp();
    expect(button.disabled).toBe(true);
    expect(form.getAttribute("aria-busy")).toBe("true");
    expect(status.textContent).toBe("Running a quick security check…");

    await vi.waitFor(() => expect(input.value).not.toBe(""), { timeout: 5000 });
    expect(isSolution(input.value)).toBe(true);
    expect(button.disabled).toBe(false);
    expect(form.hasAttribute("aria-busy")).toBe(false);
    expect(status.textContent).toBe("Security check complete.");
  });

  it("holds a submit until the check is done, then sends the form", async () => {
    const { form, input, submits } = setUp();
    form.requestSubmit();
    expect(submits).toEqual([false]);
    await vi.waitFor(() => expect(submits).toEqual([false, true]), { timeout: 5000 });
    expect(isSolution(input.value)).toBe(true);
  });

  it("fetches and solves a fresh challenge when the current one has expired", async () => {
    const fresh = issueChallenge({ difficulty: 3000 });
    const fetchMock = vi.fn(async () => Response.json({ challenge: fresh.token, expiresIn: 600 }));
    vi.stubGlobal("fetch", fetchMock);
    const { form, input, submits } = setUp({ expiresIn: 0 });
    await vi.waitFor(() => expect(input.value).not.toBe(""), { timeout: 5000 });

    form.requestSubmit();
    expect(submits).toEqual([false]);
    await vi.waitFor(() => expect(submits).toEqual([false, true]), { timeout: 5000 });
    expect(fetchMock).toHaveBeenCalledWith("/public/captcha/challenge", expect.anything());
    expect(input.value.startsWith(fresh.token)).toBe(true);
    expect(isSolution(input.value)).toBe(true);
  });

  it("reports a failure and lets the person try again", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 429 })),
    );
    const { form, button, status } = setUp({ expiresIn: 0 });
    await vi.waitFor(() => expect(status.textContent).toBe("Security check complete."), { timeout: 5000 });
    form.requestSubmit();
    await vi.waitFor(() => expect(status.textContent).toContain("didn't work"), { timeout: 5000 });
    expect(button.disabled).toBe(false);
  });
});

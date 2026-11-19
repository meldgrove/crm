import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdaterStatus } from "@crm/shared/api/updates";
import { resetConfigForTests } from "../../config";
import { callUpdater, UPDATER_TIMEOUTS } from "./client";

const STATUS: UpdaterStatus = {
  updater: "0.2.0",
  mode: "host",
  channel: "stable",
  channelLocked: null,
  installed: "0.2.0",
  available: null,
  attention: null,
  installing: null,
  last: null,
  checking: false,
  checkedAt: "2026-11-19T08:00:00.000Z",
  error: null,
  automatic: true,
  cooldown: "3d",
  window: null,
  timezone: "UTC",
};

function answer(status: number, body: unknown) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
}

describe("callUpdater", () => {
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    process.env.UPDATER_URL = "http://updater.test:8080/";
    resetConfigForTests();
    fetchMock = vi.fn<typeof fetch>(async () => answer(200, STATUS));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    delete process.env.UPDATER_URL;
    resetConfigForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("returns the status and sends each call with its own timeout", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    expect(await callUpdater({ call: "status" })).toEqual({ kind: "ok", status: STATUS });
    await callUpdater({ call: "check" });
    await callUpdater({ call: "install", version: "0.2.1" });
    await callUpdater({ call: "channel", channel: "preview" });

    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([3_000, 35_000, 10_000, 35_000]);
    expect(UPDATER_TIMEOUTS).toEqual({ status: 3_000, check: 35_000, install: 10_000, channel: 35_000 });
    const requests = fetchMock.mock.calls.map(([url, init]) => ({
      url,
      method: init?.method,
      body: init?.body,
    }));
    expect(requests).toEqual([
      { url: "http://updater.test:8080/v1/status", method: "GET", body: undefined },
      { url: "http://updater.test:8080/v1/check", method: "POST", body: undefined },
      { url: "http://updater.test:8080/v1/install", method: "POST", body: '{"version":"0.2.1"}' },
      { url: "http://updater.test:8080/v1/channel", method: "POST", body: '{"channel":"preview"}' },
    ]);
  });

  it("is off without a call when UPDATER_URL is empty", async () => {
    process.env.UPDATER_URL = " ";
    resetConfigForTests();
    expect(await callUpdater({ call: "status" })).toMatchObject({ kind: "unreachable" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes on the updater's reason when it refuses", async () => {
    fetchMock.mockResolvedValueOnce(answer(409, { error: "0.2.1 is being installed." }));
    expect(await callUpdater({ call: "install", version: "0.2.1" })).toEqual({
      kind: "refused",
      error: "0.2.1 is being installed.",
      code: 409,
    });
    fetchMock.mockResolvedValueOnce(answer(500, "boom"));
    expect(await callUpdater({ call: "check" })).toEqual({
      kind: "refused",
      error: "The update service refused the request (HTTP 500).",
      code: 500,
    });
  });

  it("refuses an answer that is not a status", async () => {
    fetchMock.mockResolvedValueOnce(answer(200, { ...STATUS, mode: "sideways" }));
    expect(await callUpdater({ call: "status" })).toMatchObject({ kind: "refused", code: 200 });
    fetchMock.mockResolvedValueOnce(answer(200, "<html>"));
    expect(await callUpdater({ call: "status" })).toMatchObject({ kind: "refused" });
  });

  it("is unreachable when the connection fails or the updater takes too long", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await callUpdater({ call: "status" })).toEqual({
      kind: "unreachable",
      error: "The update service is not reachable.",
    });
    fetchMock.mockRejectedValueOnce(new DOMException("The operation timed out.", "TimeoutError"));
    expect(await callUpdater({ call: "check" })).toEqual({
      kind: "unreachable",
      error: "The update service did not answer in time.",
    });
  });
});

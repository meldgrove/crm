import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import * as Sentry from "@sentry/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { resetConfigForTests } from "./config";
import { errorForLog, logger } from "./logger";
import { createApp } from "./http/app";
import { auth } from "./auth/auth";
import {
  errorReportRelease,
  errorReportingSources,
  startErrorReporting,
  withErrorReportingSettings,
} from "./error-reporting";

// Built at runtime, so source lines quoted in a report never contain it.
const { PRIVATE } = vi.hoisted(() => ({ PRIVATE: ["ada.moreno", "example.org"].join("@") }));

// Routes that fail, mounted where the health routes are.
vi.mock("./modules/health/routes", async () => {
  const { Hono } = await import("hono");
  const { notFound } = await import("./http/errors");
  return {
    default: new Hono()
      .get("/-/fail/:reference", () => {
        throw new Error(`Query failed\nparams: ${PRIVATE}`, { cause: new Error(PRIVATE) });
      })
      .get("/-/missing", () => {
        throw notFound();
      }),
  };
});

type Report = Record<string, unknown> & {
  exception?: { values: Record<string, unknown>[] };
  contexts?: Record<string, unknown>;
};

/** A stand-in for Sentry's ingest endpoint that keeps the events it receives. */
const received: Report[] = [];
const ingest = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    const body = Buffer.concat(chunks);
    const text = (request.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body).toString();
    const lines = text.split("\n");
    for (let index = 1; index + 1 < lines.length; index += 2) {
      if (JSON.parse(lines[index]!).type === "event") received.push(JSON.parse(lines[index + 1]!));
    }
    response.writeHead(200).end("{}");
  });
});

async function reported() {
  await Sentry.flush(2000);
  return received.splice(0);
}

let dsn = "";

beforeAll(async () => {
  await new Promise<void>((resolve) => ingest.listen(0, "127.0.0.1", resolve));
  dsn = `http://public@127.0.0.1:${(ingest.address() as AddressInfo).port}/1`;
  const web = await mkdtemp(path.join(tmpdir(), "crm-web-"));
  await writeFile(path.join(web, "index.html"), "<html><head><title>CRM</title></head><body></body></html>");
  Object.assign(process.env, {
    SENTRY_DSN: dsn,
    SENTRY_ENVIRONMENT: "test-reports",
    APP_VERSION: "1.2.3",
    WEB_DIST_DIR: web,
  });
  resetConfigForTests();
  startErrorReporting();
  logger.level = "error";
});

afterAll(async () => {
  logger.level = "silent";
  await Sentry.close(2000);
  ingest.close();
  delete process.env.SENTRY_DSN;
  delete process.env.SENTRY_ENVIRONMENT;
  delete process.env.APP_VERSION;
  delete process.env.WEB_DIST_DIR;
  resetConfigForTests();
});

describe("error reports", () => {
  it("keeps stack frames when an error is formatted before a subclass sets its name", () => {
    class LookupError extends Error {
      constructor() {
        super(`Query failed\n    at ${PRIVATE}`);
        void this.stack;
        this.name = "LookupError";
      }
    }
    const error = errorForLog(new LookupError());
    expect(error.stack).toContain("LookupError: Error details omitted");
    expect(error.stack).toContain("error-reporting.test.ts");
    expect(error.stack).not.toContain(PRIVATE);
  });

  it("report a failed request with its route and stack, without request data", async () => {
    using log = vi.spyOn(logger, "error");
    const response = await createApp().request(`/-/fail/${PRIVATE}?email=${PRIVATE}`, {
      headers: { cookie: `crm.session_token=${PRIVATE}`, "x-request-id": "request-0001" },
    });
    expect(response.status).toBe(500);
    const logged = log.mock.lastCall?.[0];
    expect(logged).toMatchObject({
      err: { message: "Error details omitted", stack: expect.stringContaining("error-reporting.test.ts") },
    });
    expect(logged).toMatchObject({ err: { stack: expect.not.stringContaining(PRIVATE) } });
    expect(logged).not.toHaveProperty("err.cause");
    expect(logged).not.toHaveProperty("path");
    const [report, ...others] = await reported();
    expect(others).toEqual([]);
    const [exception] = report!.exception!.values;
    expect(exception).toMatchObject({ type: "Error" });
    expect(exception).not.toHaveProperty("value");
    expect(report).toMatchObject({
      transaction: "GET /-/fail/:reference",
      message: "unhandled error",
      environment: "test-reports",
      release: "crm@1.2.3",
      tags: { role: "all" },
    });
    expect(report!.contexts!.pino).toEqual({
      msg: "unhandled error",
      requestId: "request-0001",
      route: "GET /-/fail/:reference",
    });
    for (const field of ["request", "user", "breadcrumbs", "extra"]) expect(report).not.toHaveProperty(field);
    expect(JSON.stringify(report)).not.toContain("ada.moreno");
  });

  it("logs Better Auth failures with safe diagnostics", async () => {
    using log = vi.spyOn(logger, "error");
    const context = await auth().$context;
    context.logger.error(`SDK message: ${PRIVATE}`, new Error(PRIVATE));
    expect(log.mock.lastCall).toEqual([
      { err: expect.objectContaining({ message: "Error details omitted" }) },
      "authentication library",
    ]);
    const [report] = await reported();
    expect(report?.message).toBe("authentication library");
    expect(JSON.stringify(report)).not.toContain(PRIVATE);
  });

  it("leave out errors that are answers to the client", async () => {
    const response = await createApp().request("/-/missing");
    expect(response.status).toBe(404);
    expect(await reported()).toEqual([]);
  });

  it("report logged errors with their message, ids and codes", async () => {
    logger.error(
      { task: "send_mailing", jobId: "7", issues: [{ received: PRIVATE }] },
      "invalid job payload",
    );
    // The same failure of another job is a report of its own.
    logger.error({ task: "send_mailing", jobId: "8" }, "invalid job payload");
    logger.error({ mailingId: "m-1", err: new Error(PRIVATE) }, "mailing message could not be built");
    logger.warn({ err: new Error(PRIVATE) }, "mailing send failed temporarily");
    const reports = await reported();
    // Reports are sent in parallel and can arrive in any order.
    const summaries = reports.map((report) => [report.message, report.level, report.contexts!.pino]);
    expect(summaries.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual([
      ["invalid job payload", "error", { msg: "invalid job payload", task: "send_mailing", jobId: "7" }],
      ["invalid job payload", "error", { msg: "invalid job payload", task: "send_mailing", jobId: "8" }],
      [
        "mailing message could not be built",
        "error",
        { msg: "mailing message could not be built", mailingId: "m-1" },
      ],
    ]);
    expect(JSON.stringify(reports)).not.toContain("ada.moreno");
  });

  it("add no trace headers to outgoing requests", async () => {
    let headers: IncomingHttpHeaders = {};
    const target = createServer((request, response) => {
      headers = request.headers;
      response.end();
    });
    await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
    await fetch(`http://127.0.0.1:${(target.address() as AddressInfo).port}/`);
    target.close();
    expect(headers.host).toBeDefined();
    for (const name of ["sentry-trace", "baggage", "traceparent"]) expect(headers).not.toHaveProperty(name);
  });

  it("let only the report address through to the web app", async () => {
    const response = await createApp().request("/contacts", { headers: { accept: "text/html" } });
    expect(response.headers.get("content-security-policy")).toContain(
      `connect-src 'self' ${new URL(dsn).origin};`,
    );
    const content = (await response.text()).match(/<meta name="crm-error-reporting" content="([^"]+)"/)?.[1];
    expect(JSON.parse(content!.replaceAll("&quot;", '"'))).toEqual({
      dsn,
      environment: "test-reports",
      release: "crm@1.2.3",
    });
  });

  it("name the release after SENTRY_RELEASE, else the version of a release image", () => {
    expect(errorReportRelease({ SENTRY_RELEASE: "abc123", APP_VERSION: "1.2.3" })).toBe("abc123");
    expect(errorReportRelease({ SENTRY_RELEASE: undefined, APP_VERSION: "1.2.3" })).toBe("crm@1.2.3");
    expect(errorReportRelease({ SENTRY_RELEASE: undefined, APP_VERSION: undefined })).toBeUndefined();
  });

  it("stay off without SENTRY_DSN", () => {
    delete process.env.SENTRY_DSN;
    resetConfigForTests();
    try {
      expect(errorReportingSources()).toEqual([]);
      expect(withErrorReportingSettings("<head></head>")).toBe("<head></head>");
    } finally {
      process.env.SENTRY_DSN = dsn;
      resetConfigForTests();
    }
  });
});

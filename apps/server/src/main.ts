import { serve } from "@hono/node-server";
import type { Runner } from "graphile-worker";
import { config } from "./config";
import { logger } from "./logger";
import { closeDb, getDb } from "./db/client";
import { assertAppointmentsArchived } from "./db/appointment-guard";
import { assertEventTransferComplete, runAllMigrations } from "./db/migrate";
import { createApp } from "./http/app";
import { startMonitoring } from "./modules/status/monitor";
import { startWorker } from "./jobs/worker";
import { sealWebhookUrls } from "./modules/webhooks/url";
import { flushErrorReports, startErrorReporting } from "./error-reporting";

/**
 * One entry point for every process. APP_ROLE selects what runs:
 *   all      web server and background worker (default, simplest deployment)
 *   web      web server only
 *   worker   background worker only
 *   migrate  apply database migrations, then exit
 */
async function main() {
  const settings = config();
  startErrorReporting();
  const role = settings.APP_ROLE;
  if (role === "migrate" || settings.RUN_MIGRATIONS) await runAllMigrations();
  await assertAppointmentsArchived();
  await assertEventTransferComplete();
  if (role === "migrate") {
    await closeDb();
    return;
  }
  let runner: Runner | undefined;
  let server: ReturnType<typeof serve> | undefined;
  if (role === "all" || role === "worker") {
    // Not before: a worker of 0.2.3 that still runs could not deliver to an encrypted URL.
    await sealWebhookUrls(getDb());
    runner = await startWorker();
  }
  if (role === "all" || role === "web") {
    const app = createApp();
    server = serve({ fetch: app.fetch, port: settings.PORT, hostname: settings.HOST }, (info) => {
      logger.info({ port: info.port, url: settings.APP_URL }, "web server listening");
    });
  }
  const stopMonitoring = server ? startMonitoring() : undefined;
  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    stopMonitoring?.();
    logger.info({ signal }, "shutting down");
    await Promise.allSettled([
      server ? new Promise<void>((resolve) => server!.close(() => resolve())) : Promise.resolve(),
      runner?.stop(),
    ]);
    await closeDb();
    // Jobs that failed while stopping may have queued reports.
    await flushErrorReports();
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
}

main().catch(async (error: unknown) => {
  logger.fatal({ err: error }, "startup failed");
  await flushErrorReports();
  process.exit(1);
});

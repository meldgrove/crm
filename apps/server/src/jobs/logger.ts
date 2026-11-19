import { Logger } from "graphile-worker";
import { errorForLog, logger } from "../logger";

export const workerLogger = new Logger(() => (level, _message, meta) => {
  // SDK messages can interpolate the thrown error or include the whole job.
  // Job failures already get a structured log from the app's event handlers.
  if (meta.failure === true || (level !== "error" && level !== "warning")) return;
  const error = [meta.error, meta.fatalError].find((value) => value instanceof Error);
  logger[level === "warning" ? "warn" : "error"](
    { err: error ? errorForLog(error) : undefined },
    "background worker library",
  );
});

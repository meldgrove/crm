import { pino } from "pino";

/** Keep the error type and code locations without logging query values or causes. */
export function errorForLog(error: Error): Error {
  const safe = new Error("Error details omitted");
  safe.name = error.constructor.name;
  const header = Error.prototype.toString.call(error);
  const stack = error.stack;
  safe.stack = stack?.startsWith(`${header}\n`)
    ? safe.toString() + stack.slice(header.length)
    : safe.toString();
  return safe;
}

/**
 * Structured JSON logs. Never log request bodies, email contents, tokens or
 * other personal data; log identifiers instead.
 */
export const logger = pino({
  level: process.env.LOG_LEVEL?.trim() || (process.env.NODE_ENV === "test" ? "silent" : "info"),
  base: { role: process.env.APP_ROLE?.trim() || "all" },
  redact: {
    paths: ["password", "token", "secret", "*.password", "*.token", "*.secret", "authorization", "cookie"],
    censor: "[redacted]",
  },
  ...(process.env.NODE_ENV === "development" && process.stdout.isTTY
    ? { transport: { target: "pino-pretty", options: { colorize: true, ignore: "pid,hostname" } } }
    : {}),
});

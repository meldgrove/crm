import { pino } from "pino";
import { logTarget } from "./log-target";

/** Keep the error type and code locations without logging query values or causes. */
export function errorForLog(error: unknown): Error {
  const safe = new Error("Error details omitted");
  if (!(error instanceof Error)) {
    safe.stack = safe.toString();
    return safe;
  }
  safe.name = error.constructor.name;
  const stack = error.stack;
  // V8 can format the stack before a subclass sets its name. Match the full message either way.
  const header = [
    Error.prototype.toString.call(error),
    error.message ? `Error: ${error.message}` : "Error",
  ].find((candidate) => stack?.startsWith(`${candidate}\n`));
  safe.stack = safe.toString() + (stack && header ? stack.slice(header.length) : "");
  return safe;
}

/** Exceptions and even non-Error throws can carry personal data and secrets. */
export function serializeLogError(value: unknown) {
  if (!(value instanceof Error)) return { type: "Error", message: "Error details omitted" };
  const error = errorForLog(value);
  return { type: error.name, message: error.message, stack: error.stack };
}

const toStderr = logTarget() === "stderr";

/**
 * Structured JSON logs. Never log request bodies, email contents, tokens or
 * other personal data; log identifiers instead. The operator command (cli.ts)
 * logs to stderr: its stdout carries only its output.
 */
export const logger = pino(
  {
    level: process.env.LOG_LEVEL?.trim() || (process.env.NODE_ENV === "test" ? "silent" : "info"),
    base: { role: toStderr ? "cli" : process.env.APP_ROLE?.trim() || "all" },
    serializers: { err: serializeLogError },
    redact: {
      paths: [
        "password",
        "token",
        "secret",
        "smtpUrl",
        "smtpPassword",
        "imapPassword",
        "*.password",
        "*.token",
        "*.secret",
        "*.smtpUrl",
        "*.smtpPassword",
        "*.imapPassword",
        "authorization",
        "cookie",
      ],
      censor: "[redacted]",
    },
    ...(process.env.NODE_ENV === "development" && process.stdout.isTTY && !toStderr
      ? { transport: { target: "pino-pretty", options: { colorize: true, ignore: "pid,hostname" } } }
      : {}),
  },
  toStderr ? pino.destination({ fd: 2, sync: true }) : undefined,
);

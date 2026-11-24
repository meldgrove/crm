/**
 * A short, readable reason for a failed SMTP or IMAP operation. Connection
 * errors can be an AggregateError (one per address tried) with an empty
 * message; their first inner error or code says more.
 */
export function mailErrorMessage(
  error: unknown,
  fallback = "The mail server refused the connection",
): string {
  if (!(error instanceof Error)) return fallback;
  const inner = error instanceof AggregateError ? error.errors.find((item) => item instanceof Error) : null;
  const code = (error as { code?: unknown }).code;
  const message =
    error.message || (inner instanceof Error ? inner.message : "") || (typeof code === "string" ? code : "");
  return message.replace(/\s+/g, " ").trim().slice(0, 500) || fallback;
}

/** The app's own sentence about a failure, with the error's code: never the error's text. */
export function failureWithCode(sentence: string, error: unknown): string {
  const { originalCode, code, authenticationFailed } = (error ?? {}) as Record<string, unknown>;
  // The code of a refused IMAP login is the server's text: this is the one the protocol has for it.
  const known = [originalCode, code, authenticationFailed === true ? "AUTHENTICATIONFAILED" : null].find(
    (value) => typeof value === "string" && /^\w{1,60}$/.test(value),
  );
  return known ? `${sentence} (${String(known)}).` : `${sentence}.`;
}

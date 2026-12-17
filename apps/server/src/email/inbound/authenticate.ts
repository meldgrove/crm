import { dkimVerify, type DNSResolver } from "mailauth";
import { getAlignment } from "mailauth/lib/tools";
import { domainOf, hasRepeatedHeaders, headerLines } from "./mime";

/**
 * Sender authentication for logged mail. A From address alone can be forged,
 * so a message is logged only when the From domain vouches for it, the way
 * DMARC checks it (relaxed alignment: same organizational domain):
 *
 * 1. Trusted Authentication-Results: when the account names the
 *    `authserv-id` of its receiving mail server, the topmost
 *    Authentication-Results header with that id is read. It passes with
 *    `dmarc=pass` for the From domain, or `dkim=pass` / `spf=pass` for an
 *    aligned domain. Only the topmost header counts: one the sender added
 *    themselves sits below the server's own.
 * 2. DKIM, verified here: a valid signature (strict RFC 6376/8301/8463, so no
 *    RSA-SHA1 and no partial-body `l=` signatures, no test keys) whose
 *    signing domain aligns with the From domain, over a message with exactly
 *    one From address.
 *
 * Neither counts for a message that repeats its subject, recipients or a
 * similar header.
 *
 * `temperror`: a DNS lookup failed for a signature that could pass; the
 * caller retries later.
 */
export type SenderVerdict = {
  result: "pass" | "fail" | "temperror";
  method: "dkim" | "authentication-results" | null;
  fromDomain: string | null;
  /** Signing domains and results, for logs (no addresses). */
  dkim: { domain: string; result: string; aligned: boolean }[];
};

// Each signature costs a DNS lookup; real mail carries one to three.
const MAX_DKIM_SIGNATURES = 10;

/** Relaxed alignment: both domains share their organizational domain. */
export function domainsAlign(a: string, b: string): boolean {
  return getAlignment(a.toLowerCase(), [b.toLowerCase()]) !== false;
}

/** Removes RFC 5322 comments (parenthesized, possibly nested) from a header value. */
function stripComments(value: string): string {
  let result = "";
  let depth = 0;
  let quoted = false;
  for (let index = 0; index < value.length; index++) {
    const char = value[index]!;
    if (char === "\\" && index + 1 < value.length) {
      if (depth === 0) result += char + value[index + 1];
      index++;
      continue;
    }
    if (char === '"' && depth === 0) quoted = !quoted;
    if (!quoted && char === "(") {
      depth++;
      continue;
    }
    if (!quoted && char === ")" && depth > 0) {
      depth--;
      continue;
    }
    if (depth === 0) result += char;
  }
  return result;
}

/**
 * Splits at separators outside quoted strings. A sender chooses the local part
 * of their address, which the server repeats quoted: `"x; dmarc=pass y"@…`
 * must not read as a result of its own.
 */
function splitUnquoted(value: string, separator: RegExp): string[] {
  const parts = [""];
  let quoted = false;
  for (let index = 0; index < value.length; index++) {
    const char = value[index]!;
    if (char === "\\" && index + 1 < value.length) {
      parts[parts.length - 1] += char + value[++index]!;
      continue;
    }
    if (char === '"') quoted = !quoted;
    if (!quoted && separator.test(char)) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts;
}

export type AuthResult = { method: string; result: string; props: Record<string, string> };

/** Parses an Authentication-Results value (RFC 8601) into its authserv-id and results. */
export function parseAuthenticationResults(value: string): { authservId: string; results: AuthResult[] } {
  const parts = splitUnquoted(stripComments(value), /;/);
  const authservId = (parts.shift() ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  const results: AuthResult[] = [];
  for (const part of parts) {
    const tokens = splitUnquoted(part, /\s/).filter(Boolean);
    const head = tokens.shift();
    const match = head ? /^([a-z0-9_-]+)(?:\/[0-9]+)?=([a-z]+)$/i.exec(head) : null;
    if (!match) continue;
    const props: Record<string, string> = {};
    for (const token of tokens) {
      const prop = /^([a-z0-9_-]+\.[a-z0-9_.-]+)=(.+)$/i.exec(token);
      if (prop) props[prop[1]!.toLowerCase()] = prop[2]!.replace(/^"|"$/g, "");
    }
    results.push({ method: match[1]!.toLowerCase(), result: match[2]!.toLowerCase(), props });
  }
  return { authservId, results };
}

/** True when the trusted server's verdict vouches for the From domain. */
export function authResultsPass(results: AuthResult[], fromDomain: string): boolean {
  return results.some((entry) => {
    if (entry.result !== "pass") return false;
    if (entry.method === "dmarc") return entry.props["header.from"]?.toLowerCase() === fromDomain;
    if (entry.method === "dkim") {
      const domain = entry.props["header.d"] ?? domainOf(entry.props["header.i"] ?? "");
      return Boolean(domain && domainsAlign(fromDomain, domain));
    }
    if (entry.method === "spf") {
      const mailFrom = entry.props["smtp.mailfrom"] ?? "";
      const domain = mailFrom.includes("@") ? domainOf(mailFrom) : mailFrom.toLowerCase();
      return Boolean(domain && domainsAlign(fromDomain, domain));
    }
    return false;
  });
}

/** The topmost Authentication-Results header from the trusted server, parsed, or null. */
export function trustedAuthenticationResults(raw: Buffer, authservId: string): AuthResult[] | null {
  const prefix = "authentication-results:";
  for (const line of headerLines(raw)) {
    if (!line.toLowerCase().startsWith(prefix)) continue;
    const parsed = parseAuthenticationResults(line.slice(prefix.length));
    if (parsed.authservId === authservId.toLowerCase()) return parsed.results;
  }
  return null;
}

export async function authenticateSender(
  raw: Buffer,
  options: {
    /** The From address the logging decision uses. */
    from: string;
    trustedAuthservId?: string | null;
    resolver?: DNSResolver;
    /** Signatures are checked as of receipt, so a retry judges the same message. */
    now?: Date;
  },
): Promise<SenderVerdict> {
  const from = options.from.trim().toLowerCase();
  const fromDomain = domainOf(from);
  const verdict: SenderVerdict = { result: "fail", method: null, fromDomain, dkim: [] };
  // For both ways: the receiving server's DMARC check passes on a signature too.
  if (!fromDomain || hasRepeatedHeaders(raw)) return verdict;

  if (options.trustedAuthservId) {
    const results = trustedAuthenticationResults(raw, options.trustedAuthservId);
    if (results && authResultsPass(results, fromDomain)) {
      return { ...verdict, result: "pass", method: "authentication-results" };
    }
  }

  const signatures = headerLines(raw).filter((line) => /^dkim-signature\s*:/i.test(line)).length;
  if (signatures === 0 || signatures > MAX_DKIM_SIGNATURES) return verdict;
  const verified = await dkimVerify(raw, { resolver: options.resolver, curTime: options.now, strict: true });
  const sameAuthor =
    verified.fromFields === 1 &&
    verified.fromSyntax === "valid" &&
    verified.headerFrom.length === 1 &&
    verified.headerFrom[0]!.toLowerCase() === from;
  const checked = verified.results.map((signature) => {
    const domain = (signature.signingDomain ?? "").toLowerCase();
    return {
      domain,
      result: signature.status.result,
      aligned: sameAuthor && domain !== "" && domainsAlign(fromDomain, domain),
      complete: !signature.status.testing && !signature.status.underSized,
    };
  });
  verdict.dkim = checked.map(({ domain, result, aligned }) => ({ domain, result, aligned }));
  if (checked.some((entry) => entry.aligned && entry.complete && entry.result === "pass")) {
    return { ...verdict, result: "pass", method: "dkim" };
  }
  if (checked.some((entry) => entry.aligned && entry.result === "temperror")) {
    return { ...verdict, result: "temperror" };
  }
  return verdict;
}

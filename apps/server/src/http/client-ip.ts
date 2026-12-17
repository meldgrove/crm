import { isIP, isIPv6 } from "node:net";
import type { Context } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import { config } from "../config";
import { clientAddressKey } from "../core/crypto";

/** Request header carrying the client IP from the app to the authentication library. */
export const CLIENT_IP_HEADER = "x-crm-client-ip";

/**
 * The client address in an X-Forwarded-For header behind `hops` trusted
 * proxies. Each proxy appends the address it received the request from, so
 * the client is the `hops`-th entry from the right; entries further left
 * come from the client itself and can be forged.
 */
export function forwardedClient(header: string | null | undefined, hops: number): string | null {
  if (!header || hops < 1) return null;
  const entries = header
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return entries.length >= hops ? entries[entries.length - hops]! : null;
}

/** The request's headers with the client IP the app trusts, for calls into the authentication library. */
export function trustedAuthHeaders(c: Context): Headers {
  const headers = new Headers(c.req.raw.headers);
  headers.set(CLIENT_IP_HEADER, clientIp(c) ?? "unknown");
  return headers;
}

/** The client's IP address: from X-Forwarded-For behind trusted proxies (TRUST_PROXY), else the socket address. */
export function clientIp(c: Context): string | null {
  const forwarded = forwardedClient(c.req.header("x-forwarded-for"), config().TRUST_PROXY);
  if (forwarded) return forwarded;
  try {
    return getConnInfo(c).remote.address ?? null;
  } catch {
    return null;
  }
}

/**
 * An address for the audit log's `inet` column, or null. A proxy may forward
 * something else (an address with a port), which must not fail the change
 * that is being recorded.
 */
export function auditIp(value: string | null | undefined): string | null {
  const address = value?.split("%")[0];
  return address && isIP(address) ? address : null;
}

/**
 * What a rate limit counts as one client: an IPv4 address, or the /64 network
 * of an IPv6 address. One connection gets a whole /64, so counting single
 * addresses would let it start anew with every request.
 */
export function clientNetwork(ip: string): string {
  const address = ip.split("%")[0]!;
  if (!isIPv6(address)) return ip;
  // The URL parser writes every spelling of an address in one short form.
  const short = new URL(`http://[${address}]`).hostname.slice(1, -1);
  const [head = [], tail = []] = short.split("::").map((part) => part.split(":").filter(Boolean));
  const groups = [...head, ...Array<string>(8 - head.length - tail.length).fill("0"), ...tail];
  // An IPv4 client of a server that listens on IPv6 (::ffff:192.0.2.1).
  if (short.startsWith("::ffff:") && tail.length === 3) {
    const [high, low] = [parseInt(tail[1]!, 16), parseInt(tail[2]!, 16)];
    return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
  }
  return `${groups.slice(0, 4).join(":")}::/64`;
}

/**
 * The rate-limit identity of the client: a keyed hash, so the counters never
 * store addresses. Behind a reverse proxy, set TRUST_PROXY, or every visitor
 * shares one counter.
 */
export function clientKey(c: Context): string {
  const ip = clientIp(c);
  return clientAddressKey(ip ? clientNetwork(ip) : "unknown");
}

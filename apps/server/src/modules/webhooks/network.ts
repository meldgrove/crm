import http from "node:http";
import https from "node:https";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { isIP, type LookupFunction } from "node:net";
import { config } from "../../config";

/**
 * Network rules for webhook URLs. Deliveries go only to public addresses,
 * checked after DNS resolution and pinned for the connection, so a hostname
 * cannot be pointed at the internal network (server-side request forgery).
 * Redirects are not followed.
 */
export type NetworkPolicy = { allowHttp: boolean; allowPrivateNetworks: boolean };

export function networkPolicy(): NetworkPolicy {
  const settings = config();
  return {
    allowHttp: settings.NODE_ENV === "development" || settings.WEBHOOK_ALLOW_HTTP,
    allowPrivateNetworks: settings.WEBHOOK_ALLOW_PRIVATE_NETWORKS,
  };
}

/** A target that will never be delivered to under the current rules (no retries). */
export class RefusedTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RefusedTargetError";
  }
}

function parseIpv4(address: string): number[] | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN));
  return octets.every((octet) => octet >= 0 && octet <= 255) ? octets : null;
}

/** Special-purpose IPv4 ranges: everything a public webhook receiver never uses. */
function isSpecialIpv4(octets: number[]): boolean {
  const [a = 0, b = 0, c = 0] = octets;
  if (a === 0) return true; // 0.0.0.0/8 this network
  if (a === 10) return true; // 10.0.0.0/8 private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 shared address space
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local (cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 relay anycast
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 documentation
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 documentation
  return a >= 224; // multicast, reserved and broadcast
}

/** The eight 16-bit groups of an IPv6 address, or null when it does not parse. */
function parseIpv6(address: string): number[] | null {
  let value = address.toLowerCase();
  const zone = value.indexOf("%");
  if (zone >= 0) value = value.slice(0, zone);
  // A trailing dotted IPv4 part (::ffff:10.0.0.1) becomes two groups.
  const lastColon = value.lastIndexOf(":");
  const tail = value.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = parseIpv4(tail);
    if (!octets) return null;
    const [a = 0, b = 0, c = 0, d = 0] = octets;
    value = `${value.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = value.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...rest];
  const numbers = groups.map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : Number.NaN));
  return numbers.some(Number.isNaN) ? null : numbers;
}

function isSpecialIpv6(groups: number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  const embeddedIpv4 = [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff];
  const firstFiveZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  if (firstFiveZero && g5 === 0xffff) return isSpecialIpv4(embeddedIpv4); // ::ffff:0:0/96 IPv4-mapped
  if (firstFiveZero && g5 === 0) return true; // ::/96: unspecified, loopback, IPv4-compatible
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) return true; // ::ffff:0:0:0/96 IPv4-translated
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isSpecialIpv4(embeddedIpv4); // 64:ff9b::/96 NAT64
  }
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 1) return true; // 64:ff9b:1::/48 local NAT64
  if (g0 === 0x2002) return isSpecialIpv4([g1 >> 8, g1 & 0xff, g2 >> 8, g2 & 0xff]); // 6to4
  if (g0 === 0x100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // 100::/64 discard
  if (g0 === 0x2001 && g1 < 0x0200) return true; // 2001::/23 protocol assignments: Teredo, ORCHID
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // 2001:db8::/32 documentation
  if (g0 === 0x3fff && g1 < 0x1000) return true; // 3fff::/20 documentation
  if (g0 === 0x5f00) return true; // 5f00::/16 segment routing
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
  return (g0 & 0xff00) === 0xff00; // ff00::/8 multicast
}

/**
 * True for addresses on the public internet. Private, loopback, link-local,
 * unique-local, multicast, documentation and other special ranges are not
 * public, including IPv4 addresses embedded in IPv6 (mapped, NAT64, 6to4).
 * Anything that does not parse is not public.
 */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address.split("%")[0] ?? "");
  if (family === 4) {
    const octets = parseIpv4(address);
    return octets !== null && !isSpecialIpv4(octets);
  }
  if (family === 6) {
    const groups = parseIpv6(address);
    return groups !== null && !isSpecialIpv6(groups);
  }
  return false;
}

function bareHostname(url: URL): string {
  const host = url.hostname.toLowerCase();
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function isLocalName(host: string): boolean {
  return host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local");
}

/**
 * Checks a webhook URL before it is saved: https (or http when allowed), no
 * credentials, and, unless private networks are allowed, no local names or
 * literal non-public addresses. Returns the normalized URL or a message.
 */
export function checkWebhookUrl(raw: string, policy: NetworkPolicy): { url: string } | { error: string } {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { error: "Enter a complete URL, e.g. https://example.org/hooks/crm" };
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && policy.allowHttp)) {
    return { error: "The URL must start with https://" };
  }
  if (url.username || url.password) return { error: "The URL must not contain a user name or password" };
  const host = bareHostname(url);
  if (!host) return { error: "The URL has no host name" };
  if (!policy.allowPrivateNetworks && (isLocalName(host) || (isIP(host) !== 0 && !isPublicAddress(host)))) {
    return { error: "The URL points to a private or local network address" };
  }
  url.hash = "";
  return { url: url.toString() };
}

export type ResolvedTarget = { url: URL; addresses: LookupAddress[] };
export type Resolver = (hostname: string) => Promise<LookupAddress[]>;

const systemResolver: Resolver = (hostname) =>
  new Promise((resolve, reject) => {
    dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) =>
      error ? reject(error) : resolve(addresses),
    );
  });

/**
 * Resolves a webhook URL for one delivery attempt. Every address the name
 * resolves to must be public (unless private networks are allowed); the
 * connection then uses only these addresses.
 */
export async function resolveTarget(
  raw: string,
  policy: NetworkPolicy,
  resolver: Resolver = systemResolver,
): Promise<ResolvedTarget> {
  const checked = checkWebhookUrl(raw, policy);
  if ("error" in checked) throw new RefusedTargetError(checked.error);
  const url = new URL(checked.url);
  const host = bareHostname(url);
  const family = isIP(host);
  let addresses: LookupAddress[];
  if (family !== 0) {
    addresses = [{ address: host, family }];
  } else {
    try {
      addresses = await resolver(host);
    } catch {
      throw new Error(`Could not resolve ${host}`);
    }
    if (addresses.length === 0) throw new Error(`Could not resolve ${host}`);
  }
  if (!policy.allowPrivateNetworks) {
    const refused = addresses.find((entry) => !isPublicAddress(entry.address));
    if (refused) {
      throw new RefusedTargetError(
        `Refused: ${host} resolves to ${refused.address}, a private or local network address`,
      );
    }
  }
  return { url, addresses };
}

/** A lookup that answers only with the vetted addresses (no second DNS query). */
function pinnedLookup(addresses: LookupAddress[]): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all) {
      (callback as (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void)(
        null,
        addresses,
      );
      return;
    }
    const first = addresses[0]!;
    callback(null, first.address, first.family);
  };
}

export type PostResult = { status: number; body: string };

/**
 * POSTs a body or GETs a document from a resolved target. No redirects are followed (a 3xx is
 * just a response) and at most `maxResponseBytes` of the response are read.
 */
export function postToTarget(
  target: ResolvedTarget,
  headers: Record<string, string>,
  body: string | null,
  options: { timeoutMs?: number; maxResponseBytes?: number } = {},
): Promise<PostResult> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxBytes = options.maxResponseBytes ?? 4096;
  const transport = target.url.protocol === "https:" ? https : http;
  return new Promise<PostResult>((resolve, reject) => {
    let settled = false;
    const request = transport.request(
      target.url,
      {
        method: body === null ? "GET" : "POST",
        headers: body === null ? headers : { ...headers, "content-length": String(Buffer.byteLength(body)) },
        lookup: pinnedLookup(target.addresses),
        agent: false,
        signal: AbortSignal.timeout(timeoutMs),
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
        };
        response.on("data", (chunk: Buffer) => {
          if (size >= maxBytes) return;
          const part = chunk.subarray(0, maxBytes - size);
          chunks.push(part);
          size += part.length;
          if (size >= maxBytes) {
            finish();
            response.destroy();
          }
        });
        response.on("end", finish);
        response.on("close", finish);
        response.on("error", (error) => {
          if (settled) return;
          settled = true;
          reject(error);
        });
      },
    );
    request.on("error", (error) => {
      if (settled) return;
      settled = true;
      reject(
        error.name === "AbortError" || error.name === "TimeoutError"
          ? new Error(`No response within ${Math.round(timeoutMs / 1000)} seconds`)
          : error,
      );
    });
    request.end(body ?? undefined);
  });
}

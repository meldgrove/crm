import { describe, expect, it } from "vitest";
import { auditIp, clientNetwork, forwardedClient } from "./client-ip";

describe("forwardedClient", () => {
  it("takes the entry the trusted proxies added, not what the client sent", () => {
    expect(forwardedClient("203.0.113.9", 1)).toBe("203.0.113.9");
    // A client-supplied header that the proxy appended to.
    expect(forwardedClient("10.0.0.1, 203.0.113.9", 1)).toBe("203.0.113.9");
    expect(forwardedClient("10.0.0.1, 203.0.113.9, 198.51.100.2", 2)).toBe("203.0.113.9");
  });

  it("ignores the header without trusted proxies or with too few entries", () => {
    expect(forwardedClient("203.0.113.9", 0)).toBeNull();
    expect(forwardedClient("203.0.113.9", 2)).toBeNull();
    expect(forwardedClient(null, 1)).toBeNull();
    expect(forwardedClient(" , ", 1)).toBeNull();
  });
});

describe("clientNetwork", () => {
  it("keeps IPv4 addresses, also when they arrive as IPv6", () => {
    expect(clientNetwork("203.0.113.9")).toBe("203.0.113.9");
    expect(clientNetwork("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(clientNetwork("::FFFF:cb00:7109")).toBe("203.0.113.9");
    expect(clientNetwork("unknown")).toBe("unknown");
  });

  // One connection has 2^64 addresses to pick from.
  it("takes every address of an IPv6 /64 as one client", () => {
    for (const address of [
      "2001:db8:1:2::1",
      "2001:0db8:1:2:aaaa:bbbb:cccc:dddd",
      "2001:DB8:1:2:ffff::%eth0",
    ]) {
      expect(clientNetwork(address)).toBe("2001:db8:1:2::/64");
    }
    expect(clientNetwork("2001:db8:1:3::1")).toBe("2001:db8:1:3::/64");
    expect(clientNetwork("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(clientNetwork("::1")).toBe("0:0:0:0::/64");
  });
});

describe("auditIp", () => {
  it("keeps addresses the audit log can store and nothing else", () => {
    expect(auditIp("203.0.113.9")).toBe("203.0.113.9");
    expect(auditIp("fe80::1%eth0")).toBe("fe80::1");
    for (const value of ["203.0.113.9:4711", "999.1.1.1", "unknown", "", null, undefined]) {
      expect(auditIp(value)).toBeNull();
    }
  });
});

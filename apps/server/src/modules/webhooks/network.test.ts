import { describe, expect, it } from "vitest";
import { checkWebhookUrl, isPublicAddress, RefusedTargetError, resolveTarget } from "./network";

const strict = { allowHttp: false, allowPrivateNetworks: false };

describe("isPublicAddress", () => {
  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "100.127.255.255",
    "127.0.0.1",
    "127.255.0.9",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.254",
    "192.0.0.8",
    "192.0.2.10",
    "192.168.1.1",
    "198.18.0.1",
    "198.51.100.7",
    "203.0.113.9",
    "224.0.0.1",
    "240.0.0.1",
    "255.255.255.255",
  ])("refuses the IPv4 address %s", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    "::",
    "::1",
    "0:0:0:0:0:0:0:1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:10.0.0.1",
    "::ffff:169.254.169.254",
    "::127.0.0.1",
    "64:ff9b::a00:1",
    "64:ff9b:1::1",
    "2002:7f00:1::",
    "2002:c0a8:101::1",
    "fc00::1",
    "fd12:3456:789a::1",
    "fe80::1",
    "fe80::1%eth0",
    "febf::1",
    "fec0::1",
    "ff02::1",
    "2001:db8::1",
    "2001::7f00:1",
    "2001:20::1",
    "3fff::1",
    "5f00::1",
    "::ffff:0:7f00:1",
    "100::1",
  ])("refuses the IPv6 address %s", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    "1.1.1.1",
    "8.8.8.8",
    "100.63.255.255",
    "100.128.0.1",
    "172.15.255.255",
    "172.32.0.1",
    "192.169.0.1",
    "223.255.255.254",
    "2606:4700:4700::1111",
    "2a00:1450:4001:80b::200e",
    "2001:4860:4860::8888",
    "2001:200::1",
    "::ffff:8.8.8.8",
    "64:ff9b::808:808",
    "2002:808:808::1",
  ])("accepts the public address %s", (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each(["", "example.org", "256.1.1.1", "1.2.3", "1::2::3", "12345::1", "::ffff:999.0.0.1"])(
    "treats %j as not public",
    (address) => {
      expect(isPublicAddress(address)).toBe(false);
    },
  );
});

describe("checkWebhookUrl", () => {
  it("accepts https URLs and drops the fragment", () => {
    expect(checkWebhookUrl(" https://hooks.example.org/in?x=1#part ", strict)).toEqual({
      url: "https://hooks.example.org/in?x=1",
    });
  });

  it("requires https unless http is allowed", () => {
    expect(checkWebhookUrl("http://hooks.example.org/in", strict)).toHaveProperty("error");
    expect(checkWebhookUrl("http://hooks.example.org/in", { ...strict, allowHttp: true })).toEqual({
      url: "http://hooks.example.org/in",
    });
    expect(checkWebhookUrl("ftp://hooks.example.org/in", { ...strict, allowHttp: true })).toHaveProperty(
      "error",
    );
  });

  it("rejects credentials, garbage and local targets", () => {
    expect(checkWebhookUrl("https://user:pass@hooks.example.org/", strict)).toHaveProperty("error");
    expect(checkWebhookUrl("not a url", strict)).toHaveProperty("error");
    for (const url of [
      "https://localhost/hook",
      "https://api.localhost/hook",
      "https://printer.local/hook",
      "https://127.0.0.1/hook",
      "https://[::1]/hook",
      "https://[::ffff:127.0.0.1]/hook",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.5:8443/hook",
    ]) {
      expect(checkWebhookUrl(url, strict), url).toHaveProperty("error");
    }
  });

  it("allows local targets when private networks are allowed", () => {
    const open = { allowHttp: true, allowPrivateNetworks: true };
    expect(checkWebhookUrl("http://localhost:8080/hook", open)).toEqual({
      url: "http://localhost:8080/hook",
    });
    expect(checkWebhookUrl("http://127.0.0.1:9000/", open)).toEqual({ url: "http://127.0.0.1:9000/" });
  });
});

describe("resolveTarget", () => {
  it("refuses a name that resolves to any private address", async () => {
    const resolver = async () => [
      { address: "93.184.215.14", family: 4 },
      { address: "10.0.0.7", family: 4 },
    ];
    await expect(resolveTarget("https://hooks.example.org/", strict, resolver)).rejects.toBeInstanceOf(
      RefusedTargetError,
    );
  });

  it("refuses IPv4-mapped loopback answers", async () => {
    const resolver = async () => [{ address: "::ffff:127.0.0.1", family: 6 }];
    await expect(resolveTarget("https://hooks.example.org/", strict, resolver)).rejects.toThrow(/private/);
  });

  it("returns the vetted addresses for public names", async () => {
    const resolver = async () => [{ address: "93.184.215.14", family: 4 }];
    const target = await resolveTarget("https://hooks.example.org/in", strict, resolver);
    expect(target.addresses).toEqual([{ address: "93.184.215.14", family: 4 }]);
    expect(target.url.toString()).toBe("https://hooks.example.org/in");
  });

  it("reports resolution failures as retryable errors", async () => {
    const resolver = async () => {
      throw new Error("ENOTFOUND");
    };
    const failure = resolveTarget("https://missing.example.org/", strict, resolver);
    await expect(failure).rejects.toThrow("Could not resolve missing.example.org");
    await expect(failure).rejects.not.toBeInstanceOf(RefusedTargetError);
  });

  it("allows private answers when configured", async () => {
    const resolver = async () => [{ address: "192.168.0.10", family: 4 }];
    const target = await resolveTarget(
      "https://hooks.example.org/",
      { allowHttp: false, allowPrivateNetworks: true },
      resolver,
    );
    expect(target.addresses[0]?.address).toBe("192.168.0.10");
  });
});

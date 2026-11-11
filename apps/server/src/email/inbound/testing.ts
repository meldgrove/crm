import { generateKeyPairSync } from "node:crypto";
import { dkimSign, type DNSResolver } from "mailauth";

/**
 * Test fixtures for received mail: raw messages, a DKIM key for a domain and a
 * DNS resolver that serves its public key. Used by unit and integration tests.
 */
export type TestMessage = {
  from: string;
  to?: string[];
  cc?: string[];
  subject?: string;
  messageId?: string;
  inReplyTo?: string;
  references?: string[];
  date?: Date;
  text?: string;
  html?: string;
  headers?: string[];
};

export function rawMessage(message: TestMessage): string {
  const lines = [
    ...(message.headers ?? []),
    `From: ${message.from}`,
    ...(message.to?.length ? [`To: ${message.to.join(", ")}`] : []),
    ...(message.cc?.length ? [`Cc: ${message.cc.join(", ")}`] : []),
    `Subject: ${message.subject ?? "Hello"}`,
    `Date: ${(message.date ?? new Date()).toUTCString()}`,
    `Message-ID: ${message.messageId ?? `<${Math.random().toString(36).slice(2)}@mail.example.org>`}`,
    ...(message.inReplyTo ? [`In-Reply-To: ${message.inReplyTo}`] : []),
    ...(message.references ? [`References: ${message.references.join(" ")}`] : []),
    "MIME-Version: 1.0",
  ];
  if (message.html) {
    const boundary = "b1_test_boundary";
    lines.push(
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      "Content-Type: text/plain; charset=utf-8",
      "",
      message.text ?? "",
      `--${boundary}`,
      "Content-Type: text/html; charset=utf-8",
      "",
      message.html,
      `--${boundary}--`,
      "",
    );
  } else {
    lines.push("Content-Type: text/plain; charset=utf-8", "", message.text ?? "Hello there.", "");
  }
  return lines.join("\r\n");
}

export type DkimKey = { domain: string; selector: string; privateKey: string; record: string };

export function dkimKey(domain: string, selector = "s1"): DkimKey {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    domain,
    selector,
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    record: `v=DKIM1; k=rsa; p=${publicKey.export({ type: "spki", format: "der" }).toString("base64")}`,
  };
}

/** Prepends a DKIM-Signature made with the key. */
export async function signMessage(raw: string, key: DkimKey): Promise<Buffer> {
  const signed = await dkimSign(raw, {
    canonicalization: "relaxed/relaxed",
    signatureData: [{ signingDomain: key.domain, selector: key.selector, privateKey: key.privateKey }],
  });
  return Buffer.from(signed.signatures + raw);
}

/** A resolver that knows the keys' TXT records; `fail` simulates a DNS outage. */
export function stubResolver(keys: DkimKey[], options: { fail?: boolean } = {}): DNSResolver {
  return async (name, type) => {
    if (options.fail) throw Object.assign(new Error("DNS timeout"), { code: "ETIMEOUT" });
    const key = keys.find((candidate) => name === `${candidate.selector}._domainkey.${candidate.domain}`);
    if (type === "TXT" && key) return [[key.record]];
    throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
  };
}

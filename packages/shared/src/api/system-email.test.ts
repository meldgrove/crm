import { describe, expect, it } from "vitest";
import { parseSender, smtpUrlProblem, systemEmailInputSchema } from "./system-email";

describe("smtpUrlProblem", () => {
  it.each([
    "smtps://user:password@smtp.example.org:465",
    "smtp://localhost:1025",
    "smtp://user@smtp.example.org",
    "smtps://crm%40example.org:a%2Fb%23c%3F@smtp.example.org",
    "smtp://smtp.example.org:587/?requireTLS=true&name=crm.example.org",
    "smtps://[2001:db8::1]:465?tls.rejectUnauthorized=false",
  ])("takes %s", (url) => expect(smtpUrlProblem(url)).toBeNull());

  it.each([
    ["smtp.example.org", "Enter a URL such as"],
    ["https://smtp.example.org", "must start with smtps:// or smtp://"],
    ["smtp:smtp.example.org", "no server name"],
    ["smtps://user:12/34@smtp.example.org", "Encode special characters"],
    ["smtps://user:pass#word@smtp.example.org", "Enter a URL such as"],
    ["smtps://smtp.example.org#x", "Encode special characters"],
  ])("refuses %s", (url, message) => expect(smtpUrlProblem(url)).toContain(message));

  it("refuses the options that make nodemailer run programs, log messages or send nowhere", () => {
    for (const option of [
      "sendmail=true",
      "path=/bin/sh",
      "args=-c",
      "logger=true",
      "debug=true",
      "jsonTransport=true",
      "streamTransport=true",
      "proxy=http://10.0.0.1",
      "socket=1",
      "url=smtp://elsewhere.example.org",
    ]) {
      expect(smtpUrlProblem(`smtp://smtp.example.org?requireTLS=true&${option}`)).toContain("these options");
    }
  });

  it("never repeats the URL", () => {
    for (const url of ["nope-secret-1", "ftp://u:secret-1@x", "smtp://u:secret-1@x?secret-1=1"]) {
      expect(smtpUrlProblem(url)).not.toContain("secret-1");
    }
  });
});

describe("systemEmailInputSchema", () => {
  it("takes a sender with or without a name, and refuses other text", () => {
    const from = (value: unknown) => systemEmailInputSchema.safeParse({ from: value }).success;
    for (const value of ["crm@example.org", "Example <crm@example.org>", "<crm@example.org>", "", null]) {
      expect(from(value), String(value)).toBe(true);
    }
    for (const value of ["crm", "Example <crm>", "A\nBcc: x@example.org <crm@example.org>"]) {
      expect(from(value), value).toBe(false);
    }
  });

  it("splits a sender", () => {
    expect(parseSender("Example Nonprofit <crm@example.org>")).toEqual({
      name: "Example Nonprofit",
      email: "crm@example.org",
    });
    expect(parseSender("<crm@example.org>")).toEqual({ name: null, email: "crm@example.org" });
    expect(parseSender("crm@example.org")).toBeNull();
  });
});

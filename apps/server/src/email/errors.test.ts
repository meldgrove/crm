import { describe, expect, it } from "vitest";
import { failureWithCode } from "./errors";

describe("failureWithCode", () => {
  it("adds the error's code, never its text", () => {
    const refused = Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:25"), { code: "ECONNREFUSED" });
    expect(failureWithCode("The email was not sent", refused)).toBe("The email was not sent (ECONNREFUSED).");
    // Nodemailer keeps the code of the connection next to its own.
    const wrapped = Object.assign(new Error("x"), { code: "ESOCKET", originalCode: "ECONNREFUSED" });
    expect(failureWithCode("The email was not sent", wrapped)).toBe("The email was not sent (ECONNREFUSED).");
    const login = Object.assign(new Error("Command failed"), {
      authenticationFailed: true,
      serverResponseCode: "text_of_the_server",
    });
    expect(failureWithCode("The mailbox could not be opened", login)).toBe(
      "The mailbox could not be opened (AUTHENTICATIONFAILED).",
    );
    for (const error of [new Error("secret"), Object.assign(new Error("x"), { code: "a b" }), "x", null]) {
      expect(failureWithCode("The email was not sent", error)).toBe("The email was not sent.");
    }
  });
});

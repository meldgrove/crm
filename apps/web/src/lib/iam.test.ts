import { afterEach, expect, it, vi } from "vitest";
import { queryClient } from "./query";
import { finishSignOut, signingOut, verifyIdentity } from "./iam";

afterEach(() => {
  vi.restoreAllMocks();
});

function captureForm() {
  const capture =
    vi.fn<
      (action: string, method: string, target: string, values: Record<string, FormDataEntryValue>) => void
    >();
  vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(function (this: HTMLFormElement) {
    capture(this.action, this.method, this.target, Object.fromEntries(new FormData(this)));
  });
  return capture;
}

it("posts the hint with the registered return address and leaves no form behind", () => {
  const capture = captureForm();
  const clear = vi.spyOn(queryClient, "clear").mockImplementation(() => {
    expect(signingOut).toBe(true);
  });
  finishSignOut(
    "https://login.example.org/session/end?id_token_hint=example&post_logout_redirect_uri=https%3A%2F%2Fcrm.example.org%2Flogin",
    true,
  );
  expect(clear).toHaveBeenCalledOnce();
  expect(capture).toHaveBeenCalledWith("https://login.example.org/session/end", "post", "", {
    id_token_hint: "example",
    post_logout_redirect_uri: "https://crm.example.org/login",
  });
  expect(document.querySelector("input[name=id_token_hint]")).toBeNull();
});

it("opens a new verification request without carrying the rejected write", () => {
  const capture = captureForm();
  verifyIdentity();
  expect(capture).toHaveBeenCalledWith(
    window.location.origin + "/api/auth/sign-in/social",
    "post",
    "_blank",
    { provider: "oidc", fresh: "1" },
  );
});

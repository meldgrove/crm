import { queryClient } from "./query";

function submit(action: string, params: URLSearchParams, newTab = false) {
  const form = document.createElement("form");
  form.method = "post";
  form.action = action;
  if (newTab) {
    form.target = "_blank";
    form.rel = "noopener";
  }
  for (const [name, value] of params) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = value;
    form.append(input);
  }
  document.body.append(form);
  form.submit();
  form.remove();
}

// Clearing the cache can refetch /me. Its 401 must not interrupt a slow
// provider logout with a new sign-in. Both exits load a new document.
export let signingOut = false;

export function finishSignOut(value: string | undefined, oidc: boolean) {
  signingOut = true;
  queryClient.clear();
  if (!value) {
    window.location.assign(oidc ? "/login?error=logout" : "/login");
    return;
  }
  // Send the hint in the POST body, outside browser history and proxy URLs.
  const url = new URL(value);
  submit(url.origin + url.pathname, url.searchParams);
}

// Preserve an unsaved form in the original tab. Never replay a mutation.
export function verifyIdentity() {
  submit("/api/auth/sign-in/social", new URLSearchParams({ provider: "oidc", fresh: "1" }), true);
}

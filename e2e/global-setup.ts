import { mkdir } from "node:fs/promises";
import { request, type FullConfig } from "@playwright/test";
import { ADMIN, ADMIN_STATE } from "./support/accounts";

/** Saves the seeded superadmin session for the browser suite. */
export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0]!.use.baseURL!;
  const api = await request.newContext({ baseURL, extraHTTPHeaders: { origin: baseURL } });
  const signIn = await api.post("/api/auth/sign-in/email", {
    data: { email: ADMIN.email, password: ADMIN.password },
  });
  if (!signIn.ok()) throw new Error(`Sign-in failed: ${signIn.status()} ${await signIn.text()}`);
  await mkdir("e2e/.auth", { recursive: true });
  await api.storageState({ path: ADMIN_STATE });
  await api.dispose();
}

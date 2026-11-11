import { mkdir } from "node:fs/promises";
import { request, type FullConfig } from "@playwright/test";
import { ADMIN, ADMIN_STATE } from "./support/accounts";

/** Creates the first administrator (empty database) and saves their signed-in state. */
export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0]!.use.baseURL!;
  const api = await request.newContext({ baseURL, extraHTTPHeaders: { origin: baseURL } });
  const authConfig = await (await api.get("/api/v1/auth-config")).json();
  if (authConfig.needsSetup) {
    const setup = await api.post("/api/v1/setup", { data: ADMIN });
    if (!setup.ok()) throw new Error(`Setup failed: ${setup.status()} ${await setup.text()}`);
  }
  const signIn = await api.post("/api/auth/sign-in/email", {
    data: { email: ADMIN.email, password: ADMIN.password },
  });
  if (!signIn.ok()) throw new Error(`Sign-in failed: ${signIn.status()} ${await signIn.text()}`);
  await mkdir("e2e/.auth", { recursive: true });
  await api.storageState({ path: ADMIN_STATE });
  await api.dispose();
}

import { spawn } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "../../db/client";
import { webhookSubscriptions } from "../../db/schema";
import { decryptSecret, encryptSecret } from "../../core/crypto";
import { SERVER_ROOT } from "../../paths";
import { resetDatabase } from "../../test/helpers";

const URL_0_2_3 = "https://hooks.example.org/in/path-token-9e2b";

async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Starts a process and stops it once it runs. */
async function start(role: string) {
  const port = await freePort();
  return new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", path.join(SERVER_ROOT, "src/main.ts")], {
      cwd: SERVER_ROOT,
      env: { ...process.env, NODE_ENV: "production", LOG_LEVEL: "info", APP_ROLE: role, PORT: String(port) },
      timeout: 25_000,
    });
    let output = "";
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      if (/web server listening|worker started/.test(output)) child.kill("SIGTERM");
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
  });
}

describe("the URLs that 0.2.3 stored", () => {
  beforeEach(resetDatabase);

  it("are encrypted once by a worker that starts, not by a web server a worker of 0.2.3 can run next to", async () => {
    await getDb()
      .insert(webhookSubscriptions)
      .values({ name: "Old", url: URL_0_2_3, topics: ["*"], secretEncrypted: encryptSecret("whsec_x") });
    const stored = async () => (await getDb().select().from(webhookSubscriptions))[0]!.url;

    expect(await start("web")).toMatchObject({ code: 0 });
    expect(await stored()).toBe(URL_0_2_3);

    const worker = await start("worker");
    expect(worker).toMatchObject({ code: 0 });
    expect(worker.output).toContain("webhook URLs encrypted");
    expect(worker.output).not.toContain("path-token");
    const sealed = await stored();
    expect(sealed).not.toContain("example.org");
    expect(decryptSecret(sealed)).toBe(URL_0_2_3);

    expect((await start("worker")).output).not.toContain("webhook URLs encrypted");
    expect(await stored()).toBe(sealed);
  });
});

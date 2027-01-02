import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const SCRIPT = "export const example = 1;\n";
let root: string;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "crm-web-"));
  await mkdir(path.join(root, "assets"));
  await writeFile(path.join(root, "assets/app-1.js"), SCRIPT);
  await writeFile(path.join(root, "assets/app-1.js.br"), brotliCompressSync(SCRIPT));
  await writeFile(path.join(root, "assets/plain-1.js"), SCRIPT);
  vi.stubEnv("WEB_DIST_DIR", root);
  vi.resetModules();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true });
});

describe("web app assets", () => {
  const get = async (file: string, encoding?: string) => {
    const { webApp } = await import("./static");
    return webApp().request(`/assets/${file}`, { headers: encoding ? { "accept-encoding": encoding } : {} });
  };

  it("sends the compressed file to browsers that accept it", async () => {
    const response = await get("app-1.js", "gzip, deflate, br, zstd");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-encoding")).toBe("br");
    expect(response.headers.get("vary")).toMatch(/accept-encoding/i);
    expect(response.headers.get("content-type")).toMatch(/javascript/);
    expect(response.headers.get("cache-control")).toContain("immutable");
    expect(brotliDecompressSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(SCRIPT);
  });

  it("sends the original otherwise", async () => {
    for (const response of [await get("app-1.js"), await get("plain-1.js", "br")]) {
      expect(response.status).toBe(200);
      expect(response.headers.get("content-encoding")).toBeNull();
      expect(response.headers.get("vary")).toMatch(/accept-encoding/i);
      expect(await response.text()).toBe(SCRIPT);
    }
  });
});

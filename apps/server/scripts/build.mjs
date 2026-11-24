// Bundles the server into dist/main.mjs. npm dependencies stay external (they
// are installed in the image); workspace packages (@crm/shared) and the
// imported devDependencies (@sentry/node, whose package tree is ~85 MB) are bundled.
// So is @meldgrove/ui/updates/server: a root devDependency, so the image installs no React with it.
import { build } from "esbuild";
import { cp, mkdir, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const external = Object.keys(pkg.dependencies).filter((name) => !name.startsWith("@crm/"));

await rm(path.join(root, "dist"), { recursive: true, force: true });
await build({
  entryPoints: [path.join(root, "src/main.ts")],
  outfile: path.join(root, "dist/main.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node26",
  external,
  sourcemap: true,
  jsx: "automatic",
  jsxImportSource: "hono/jsx",
  legalComments: "none",
  logLevel: "info",
  // Some dependencies still call require(); give the ESM bundle one.
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
});

// Static files of the public site.
const assets = path.join(root, "src/public/assets");
const target = path.join(root, "dist/public-assets");
await mkdir(target, { recursive: true });
for (const file of await readdir(assets)) {
  if (/\.(css|js)$/.test(file) && !/\.test\./.test(file))
    await cp(path.join(assets, file), path.join(target, file));
}

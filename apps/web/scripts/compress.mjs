// Writes a .br and a .gz next to every script and style of the built web app.
// The server sends those (apps/server/src/http/static.ts), so a page loads
// fast behind any reverse proxy, and no request spends time on compressing.
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

const assets = path.resolve(import.meta.dirname, "../dist/assets");
const brotli = promisify(brotliCompress);
const deflate = promisify(gzip);

const files = (await readdir(assets)).filter((file) => /\.(js|css|svg)$/.test(file));
await Promise.all(
  files.map(async (file) => {
    const source = await readFile(path.join(assets, file));
    const variants = {
      br: await brotli(source, {
        params: {
          [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
          [constants.BROTLI_PARAM_SIZE_HINT]: source.length,
        },
      }),
      gz: await deflate(source, { level: 9 }),
    };
    for (const [extension, content] of Object.entries(variants)) {
      // A tiny file can grow; then the server sends the original.
      if (content.length < source.length) await writeFile(path.join(assets, `${file}.${extension}`), content);
    }
  }),
);

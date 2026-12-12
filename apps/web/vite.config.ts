import path from "node:path";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const server = process.env.CRM_SERVER_URL ?? "http://localhost:3000";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Separate caches let several dev servers of this project run at once.
  cacheDir: process.env.VITE_CACHE_DIR ?? "node_modules/.vite",
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  server: {
    port: Number(process.env.VITE_PORT ?? 5173),
    // The API, sign-in and public pages come from the server; keep the Host
    // header so cookies and origins match APP_URL (http://localhost:5173).
    proxy: {
      "/oauth": { target: server, changeOrigin: false },
      "/api": { target: server, changeOrigin: false },
      "/public": { target: server, changeOrigin: false },
      "/mcp": { target: server, changeOrigin: false },
      "/-": { target: server, changeOrigin: false },
    },
  },
  build: { outDir: "dist", sourcemap: true, chunkSizeWarningLimit: 1500 },
  test: {
    environment: "jsdom",
    setupFiles: ["src/test-setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
  },
});

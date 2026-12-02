import { defineConfig } from "vite";

// Dev: `STARBLOOM_API_PORT=4517 npx vite --port 4518` while `node server/cli.ts demo-vault --port 4517` runs.
const apiPort = process.env.STARBLOOM_API_PORT ?? "4517";

export default defineConfig({
  root: "client",
  build: { outDir: "../dist", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  server: {
    proxy: { "^/api/": { target: `http://127.0.0.1:${apiPort}`, changeOrigin: false } },
  },
});

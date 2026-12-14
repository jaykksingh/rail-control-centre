import { defineConfig } from "vite";

// `rcc serve` listens on 8080. With it running, the dev server forwards /api
// there and the page switches to live mode; without it the proxy fails and
// the page falls back to replaying public/sample-run.json.
export default defineConfig({
  server: {
    proxy: {
      "/api": { target: "http://127.0.0.1:8080", changeOrigin: false },
    },
  },
});

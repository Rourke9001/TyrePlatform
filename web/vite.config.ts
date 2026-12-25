import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { configDefaults, defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react";

function preloadRuntimeConfig(): Plugin {
  return {
    name: "preload-runtime-config",
    apply: "build",
    transformIndexHtml: () => [
      {
        tag: "link",
        attrs: { rel: "preload", as: "fetch", href: "/config.json", crossorigin: true },
        injectTo: "head",
      },
    ],
  };
}

function previewHeaders(): Record<string, string> {
  const file = fileURLToPath(new URL("./dist/staticwebapp.config.json", import.meta.url));
  if (!existsSync(file)) {
    throw new Error(`${file} is missing: run scripts/write-web-config.mjs after the build`);
  }
  const config = JSON.parse(readFileSync(file, "utf8")) as {
    globalHeaders: Record<string, string>;
  };
  return config.globalHeaders;
}

export default defineConfig(({ isPreview }) => ({
  plugins: [react(), preloadRuntimeConfig()],
  define: {
    __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? "dev"),
  },
  server: {
    proxy: {
      "/api": "http://localhost:8080",
    },
  },
  build: { manifest: true, chunkSizeWarningLimit: 600 },
  ...(isPreview ? { preview: { headers: previewHeaders() } } : {}),
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    css: { include: [/\.css\?raw$/] },
    exclude: [...configDefaults.exclude, "e2e/**"],
  },
}));

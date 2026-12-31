import { existsSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

import { configDefaults, defineConfig } from "vitest/config";
import { normalizePath, type Plugin } from "vite";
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

function paintBeforeAppStyles(): Plugin {
  return {
    name: "paint-before-app-styles",
    apply: "build",
    transformIndexHtml: (html) =>
      html.replaceAll('<link rel="stylesheet"', '<link rel="preload" as="style"'),
  };
}

// Vite's manifest does not say which files were folded into a chunk.
function listChunkModules(): Plugin {
  const root = fileURLToPath(new URL(".", import.meta.url));
  return {
    name: "list-chunk-modules",
    apply: "build",
    generateBundle(_, bundle) {
      const modules: Record<string, string[]> = {};
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        modules[chunk.fileName] = chunk.moduleIds
          .map((id) => normalizePath(relative(root, id)))
          .filter((path) => path.startsWith("src/"));
      }
      this.emitFile({
        type: "asset",
        fileName: ".vite/chunk-modules.json",
        source: JSON.stringify(modules),
      });
    },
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
  plugins: [react(), preloadRuntimeConfig(), paintBeforeAppStyles(), listChunkModules()],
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
    unstubEnvs: true,
    css: { include: [/\.css\?raw$/] },
    exclude: [...configDefaults.exclude, "e2e/**"],
  },
}));

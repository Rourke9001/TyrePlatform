// The sketch lives outside web/, so a package name such as "react" is looked up as if web/src/main.tsx
// had asked for it. Nothing in web/ is changed or written to.
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(here, "../../../../../web");
const fromWeb = createRequire(resolve(WEB, "package.json"));
const react = (await import(pathToFileURL(fromWeb.resolve("@vitejs/plugin-react")).href)).default;

const slashed = (path: string) => path.replace(/\\/g, "/");
const inside = (path: string | undefined) =>
  path !== undefined && slashed(path).startsWith(slashed(here));

const packagesFromWeb = {
  name: "packages-from-web",
  enforce: "pre",
  async resolveId(this: any, id: string, importer: string | undefined, options: object) {
    if (!/^[a-z@][\w@./-]*$/i.test(id) || /^[a-z]:/i.test(id) || !inside(importer)) return null;
    return this.resolve(id, resolve(WEB, "src/main.tsx"), { ...options, skipSelf: true });
  },
};

export default {
  root: here,
  cacheDir: resolve(WEB, "node_modules/.vite-sketch"),
  plugins: [packagesFromWeb, react()],
  resolve: { alias: { "@web": resolve(WEB, "src") } },
  // Vite otherwise allows only the folder it was started from, and web/ is outside it.
  server: { fs: { strict: false } },
  define: { __APP_VERSION__: JSON.stringify("sketch") },
  test: {
    environment: "jsdom",
    setupFiles: [resolve(WEB, "src/test/setup.ts")],
    include: ["**/*.test.{ts,tsx}"],
  },
};

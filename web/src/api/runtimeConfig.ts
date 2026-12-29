import { deadline } from "./deadline";

export class RuntimeConfigError extends Error {}

export function parseApiOrigin(body: unknown): string {
  const value =
    typeof body === "object" && body !== null && "apiOrigin" in body ? body.apiOrigin : undefined;
  if (typeof value !== "string") {
    throw new RuntimeConfigError("config.json names no apiOrigin");
  }
  let origin: string;
  try {
    origin = new URL(value).origin;
  } catch {
    throw new RuntimeConfigError("config.json's apiOrigin is not a URL");
  }
  if (origin !== value) {
    throw new RuntimeConfigError("config.json's apiOrigin must be an origin alone");
  }
  return value;
}

export interface RuntimeConfig {
  load(): Promise<void>;
  apiUrl(path: string): string;
}

export function createRuntimeConfig(
  dev: boolean,
  fetchFn: (input: string, init: RequestInit) => Promise<Response>,
): RuntimeConfig {
  let origin: string | null = dev ? "" : null;
  let cache: RequestCache = "default";
  return {
    async load() {
      if (origin !== null) return;
      const bound = deadline("config.json");
      try {
        const res = await bound.within(fetchFn("/config.json", { cache, signal: bound.signal }));
        if (!res.ok) throw new RuntimeConfigError(`config.json answered ${res.status}`);
        origin = parseApiOrigin(await bound.within(res.json()));
      } catch (error) {
        cache = "reload";
        if (error instanceof RuntimeConfigError) throw error;
        throw new RuntimeConfigError("config.json could not be read", { cause: error });
      } finally {
        bound.end();
      }
    },
    apiUrl(path) {
      if (origin === null) throw new RuntimeConfigError("the API origin is not loaded yet");
      return origin + path;
    },
  };
}

const runtime = createRuntimeConfig(import.meta.env.DEV, (input, init) => fetch(input, init));

export function loadRuntimeConfig(): Promise<void> {
  return runtime.load();
}

export function apiUrl(path: string): string {
  return runtime.apiUrl(path);
}

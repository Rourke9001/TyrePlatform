import { vi } from "vitest";

export function bearerSession(): void {
  window.localStorage.setItem("tyre.dev.auth", "bearer");
  vi.stubEnv("VITE_AUTH_AUTHORITY", "https://idp.test/");
  vi.stubEnv("VITE_AUTH_CLIENT_ID", "pwa");
  vi.stubEnv("VITE_AUTH_API_SCOPE", "api://tyre-api/access_as_user");
}

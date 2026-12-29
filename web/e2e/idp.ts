import { type Page } from "@playwright/test";

import config from "../playwright.config";
import { SANDBOX_DRIVER_HEADERS } from "./sandbox";

export interface IdpSettings {
  authority: string;
  clientId: string;
  apiScope: string;
  webOrigin: string;
}

const DEV_IDP: IdpSettings = {
  authority: "https://idp.test/",
  clientId: "e2e-pwa",
  apiScope: "api://e2e-api/access_as_user",
  webOrigin: new URL(config.use?.baseURL ?? "").origin,
};

export const FIRST_DRIVER = "e2e-oid-a";
const BEARER = "Bearer e2e-at-";

interface ApiCall {
  method: string;
  path: string;
}

export interface IdpStub {
  nextTokenOid: string;
  failNextAuthorize: boolean;
  refuseSubmits: boolean;
  authorizeUrls: URL[];
  endSessionUrls: URL[];
  bearerCalls: (ApiCall & { oid: string })[];
  withoutBearer: ApiCall[];
  withDevHeaders: ApiCall[];
}

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function idToken(idp: IdpSettings, oid: string): string {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: idp.authority,
    aud: idp.clientId,
    sub: `pairwise-${oid}`,
    oid,
    iat: now,
    exp: now + 3600,
  };
  return `${b64url({ alg: "RS256", typ: "JWT" })}.${b64url(claims)}.c2ln`;
}

export async function stubIdentityProvider(
  page: Page,
  idp: IdpSettings = DEV_IDP,
  opts: { swapBearerForDevHeaders?: boolean } = {},
): Promise<IdpStub> {
  const base = idp.authority.replace(/\/$/, "");
  const origin = idp.webOrigin;
  const cors = { "Access-Control-Allow-Origin": origin };
  const scope = `openid profile offline_access ${idp.apiScope}`;
  const stub: IdpStub = {
    nextTokenOid: FIRST_DRIVER,
    failNextAuthorize: false,
    refuseSubmits: false,
    authorizeUrls: [],
    endSessionUrls: [],
    bearerCalls: [],
    withoutBearer: [],
    withDevHeaders: [],
  };

  await page.route(
    (url) => url.href === `${base}/.well-known/openid-configuration`,
    (route) =>
      route.fulfill({
        headers: cors,
        json: {
          issuer: idp.authority,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          end_session_endpoint: `${base}/logout`,
          jwks_uri: `${base}/keys`,
        },
      }),
  );

  await page.route(
    (url) => url.href.startsWith(`${base}/authorize?`),
    (route) => {
      const url = new URL(route.request().url());
      stub.authorizeUrls.push(url);
      const back = new URL(`${origin}/`);
      back.searchParams.set("state", url.searchParams.get("state") ?? "");
      if (stub.failNextAuthorize) {
        stub.failNextAuthorize = false;
        back.searchParams.set("error", "access_denied");
      } else {
        back.searchParams.set("code", "e2e-code");
      }
      // WebKit refuses a redirect as a stubbed answer.
      return route.fulfill({
        contentType: "text/html",
        body: `<script>location.replace(${JSON.stringify(back.href)})</script>`,
      });
    },
  );

  await page.route(
    (url) => url.href === `${base}/token`,
    (route) => {
      if (route.request().method() === "OPTIONS") {
        return route.fulfill({
          status: 204,
          headers: {
            ...cors,
            "Access-Control-Allow-Methods": "POST",
            "Access-Control-Allow-Headers": "*",
          },
        });
      }
      return route.fulfill({
        headers: cors,
        json: {
          access_token: `e2e-at-${stub.nextTokenOid}`,
          id_token: idToken(idp, stub.nextTokenOid),
          refresh_token: `e2e-rt-${stub.nextTokenOid}`,
          token_type: "Bearer",
          expires_in: 3600,
          scope,
        },
      });
    },
  );

  await page.route(
    (url) => url.href.startsWith(`${base}/logout?`),
    (route) => {
      const url = new URL(route.request().url());
      stub.endSessionUrls.push(url);
      return route.fulfill({
        status: 302,
        headers: { location: url.searchParams.get("post_logout_redirect_uri") ?? `${origin}/` },
      });
    },
  );

  if (opts.swapBearerForDevHeaders === false) return stub;

  await page.route(
    (url) => url.origin === origin && url.pathname.startsWith("/api/"),
    (route) => {
      const request = route.request();
      const bearer = request.headers()["authorization"];
      const call = { method: request.method(), path: new URL(request.url()).pathname };
      if (!bearer?.startsWith(BEARER)) {
        stub.withoutBearer.push(call);
        return route.fulfill({ status: 401, json: { code: "unauthorized", message: "no bearer" } });
      }
      stub.bearerCalls.push({ ...call, oid: bearer.slice(BEARER.length) });
      const sent = request.headers();
      if (sent["x-tenant-id"] !== undefined || sent["x-user-id"] !== undefined) {
        stub.withDevHeaders.push(call);
      }
      if (stub.refuseSubmits && call.method === "POST" && call.path === "/api/inspections") {
        return route.fulfill({
          status: 401,
          json: { code: "unauthorized", message: "refused by the stub" },
        });
      }
      const headers = { ...request.headers() };
      delete headers["authorization"];
      return route.continue({
        headers: { ...headers, ...SANDBOX_DRIVER_HEADERS },
      });
    },
  );

  return stub;
}

export function storedUser(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const key = Object.keys(window.localStorage).find((k) => k.startsWith("oidc.user:"));
    return key === undefined ? null : window.localStorage.getItem(key);
  });
}

export async function lapseSession(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith("oidc.user:")) window.localStorage.removeItem(key);
    }
  });
}

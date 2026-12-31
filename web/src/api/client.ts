import { getDevActorId, getDevTenantId } from "./devTenant";
import { ApiError, type ErrorCode } from "./apiError";
import { apiUrl } from "./runtimeConfig";
import { deadline } from "./deadline";
import { authUnavailable, freshTokenWasRefused, recordRefusal, sender, type Sender } from "./token";

export { ApiError } from "./apiError";

export const AUTH_HEADER = "Authorization";

interface Refusal {
  code: ErrorCode | null;
  message: string | null;
  detail: unknown;
}

function refusal(text: string): Refusal {
  const none = { code: null, message: null, detail: null };
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body !== "object" || body === null) return none;
    return {
      code: "code" in body && typeof body.code === "string" ? (body.code as ErrorCode) : null,
      message: "message" in body && typeof body.message === "string" ? body.message : null,
      detail: "detail" in body ? body.detail : null,
    };
  } catch {
    return none;
  }
}

interface SendInit {
  json?: unknown;
  bytes?: { data: ArrayBuffer; type: string };
  as?: Sender;
  timeoutMs?: number;
  read?: "json" | "blob";
}

async function signedInSender(): Promise<Sender> {
  try {
    return await sender();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, "the sign-in could not be renewed", "not_renewed");
  }
}

async function send<T>(method: string, path: string, init: SendInit = {}): Promise<T> {
  const { json, bytes, as, timeoutMs, read = "json" } = init;
  const headers: Record<string, string> = {};
  if (bytes !== undefined) headers["Content-Type"] = bytes.type;
  else if (json !== undefined) headers["Content-Type"] = "application/json";
  if (as !== undefined && freshTokenWasRefused()) throw authUnavailable();
  const who = as ?? (await signedInSender());
  if (who.accessToken !== null) {
    headers[AUTH_HEADER] = `Bearer ${who.accessToken}`;
  } else if (import.meta.env.DEV) {
    const devTenant = getDevTenantId();
    const devActor = getDevActorId();
    if (devTenant) headers["X-Tenant-ID"] = devTenant;
    if (devActor) headers["X-User-ID"] = devActor;
  }

  const bound = deadline("request", timeoutMs);
  try {
    const res = await bound.within(
      fetch(apiUrl(path), {
        method,
        headers,
        cache: "no-store",
        signal: bound.signal,
        ...(bytes !== undefined
          ? { body: bytes.data }
          : json !== undefined
            ? { body: JSON.stringify(json) }
            : {}),
      }),
    );
    if (!res.ok) {
      if (res.status === 401) {
        void res.body?.cancel().catch(() => undefined);
        if (who.accessToken !== null && recordRefusal(who.accessToken)) throw authUnavailable();
        throw new ApiError(401, `${method} ${path} failed: 401`, "token_refused");
      }
      const { code, message, detail } = refusal(await bound.within(res.text()));
      const said = message ?? `${method} ${path} failed: ${res.status}`;
      throw new ApiError(res.status, said, code, detail);
    }
    if (res.status === 204) {
      return undefined as unknown as T;
    }
    if (read === "blob") return (await bound.within(res.blob())) as T;
    return await bound.within(res.json() as Promise<T>);
  } finally {
    bound.end();
  }
}

export function apiGet<T>(path: string): Promise<T> {
  return send<T>("GET", path);
}

export function apiPost<T>(path: string, body: unknown): Promise<T> {
  return send<T>("POST", path, { json: body });
}

export function apiPostAs<T>(path: string, body: unknown, as: Sender): Promise<T> {
  return send<T>("POST", path, { json: body, as });
}

export function apiPutBytesAs<T>(
  path: string,
  bytes: ArrayBuffer,
  contentType: string,
  as: Sender,
  timeoutMs: number,
): Promise<T> {
  return send<T>("PUT", path, { bytes: { data: bytes, type: contentType }, as, timeoutMs });
}

export function apiGetBlob(path: string): Promise<Blob> {
  return send<Blob>("GET", path, { read: "blob" });
}

export function apiPatch<T>(path: string, body: unknown): Promise<T> {
  return send<T>("PATCH", path, { json: body });
}

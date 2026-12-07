// The photograph calls (TYRE-152, ADR-0026): the phone's upload and the
// office's read, each through the API, never a signed URL.

import { apiGetBlob, apiPutBytesAs } from "./client";
import type { Sender } from "./token";

// The server's cap (api/internal/httpapi/photos.go maxPhotoBytes), a
// transport limit as the submit's is (Lead's call 11).
export const PHOTO_MAX_BYTES = 1024 * 1024;

// 400 KB on a weak 3G uplink is a little over a minute; the server waits
// 150 seconds for the body, longer than this (Lead's call 11).
export const PHOTO_UPLOAD_TIMEOUT_MS = 120_000;

// The upload route's own refusals: a photograph that meets one is marked
// failed, never retried (spec D7, web/lint/refusal.test.ts).
export const PHOTO_REFUSAL_CODES = [
  "TY032",
  "TY033",
  "TY034",
  "photo_too_large",
  "photo_not_jpeg",
] as const;

export interface PhotoUpload {
  inspectionClientUuid: string;
  photoClientUuid: string;
  vehicleId: string;
  positionId: string;
  capturedAt: string;
  bytes: ArrayBuffer;
}

export function uploadPhoto(p: PhotoUpload, as: Sender): Promise<{ photoId: string }> {
  const q = new URLSearchParams({
    vehicleId: p.vehicleId,
    positionId: p.positionId,
    capturedAt: p.capturedAt,
  });
  const path = `/api/inspections/${encodeURIComponent(p.inspectionClientUuid)}/photos/${encodeURIComponent(p.photoClientUuid)}?${q.toString()}`;
  return apiPutBytesAs<{ photoId: string }>(
    path,
    p.bytes,
    "image/jpeg",
    as,
    PHOTO_UPLOAD_TIMEOUT_MS,
  );
}

export function fetchPhoto(id: string): Promise<Blob> {
  return apiGetBlob(`/api/photos/${encodeURIComponent(id)}`);
}

// A photograph in a list; its bytes are fetched one at a time (spec D5).
export interface PhotoRef {
  id: string;
  capturedAt: string;
  sizeBytes: number;
}

export interface ExceptionPhoto extends PhotoRef {
  inspectionId: string;
  inspectionAt: string;
  positionCode: string;
}

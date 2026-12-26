import { apiGetBlob, apiPutBytesAs } from "./client";
import type { RefusalCode } from "./refusalCode";
import type { Sender } from "./token";

export const PHOTO_MAX_BYTES = 1024 * 1024;

const PHOTO_UPLOAD_TIMEOUT_MS = 120_000;

export const PHOTO_REFUSAL_CODES = [
  "TY032",
  "TY033",
  "TY034",
  "photo_too_large",
  "photo_not_jpeg",
] as const satisfies readonly RefusalCode[];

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

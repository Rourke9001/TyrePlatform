import { useCallback, useEffect, useRef, useState } from "react";

import type { Photo } from "../ui/PhotoCapture";
import type { CapturePosition } from "./captureContext";
import { photoRefusalWords } from "./photoAsk";
import {
  addPhoto,
  heldPhotosAt,
  ofAnotherTyre,
  type PhotoSettings,
  removeHeldPhoto,
} from "./photoQueue";
import { writeFailed } from "./storageFaults";

export interface CellPhotos {
  photos: Photo[];
  room: number;
  add: (file: File) => void;
  remove: (clientUuid: string) => void;
  refusal: string | null;
  storageLow: boolean;
  adding: boolean;
}

export function useCellPhotos(
  inspection: string,
  { vehicleId, id: positionId, tyreId }: Pick<CapturePosition, "vehicleId" | "id" | "tyreId">,
  settings: PhotoSettings | null,
  onEnded: () => void,
): CellPhotos {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [storageLow, setStorageLow] = useState(false);
  const [inFlight, setInFlight] = useState(0);
  const urls = useRef(new Map<string, string>());
  const alive = useRef(true);
  const lastTry = useRef(0);
  const ended = useRef(onEnded);
  useEffect(() => {
    ended.current = onEnded;
  });

  const load = useCallback(async () => {
    let rows;
    try {
      rows = await heldPhotosAt(inspection, vehicleId, positionId);
    } catch {
      return;
    }
    if (!alive.current) return;
    const next = new Map<string, string>();
    for (const r of rows) {
      next.set(
        r.clientUuid,
        urls.current.get(r.clientUuid) ??
          URL.createObjectURL(new Blob([r.bytes], { type: "image/jpeg" })),
      );
    }
    for (const [id, url] of urls.current) if (!next.has(id)) URL.revokeObjectURL(url);
    urls.current = next;
    setPhotos(
      rows.map((r) => ({
        id: r.clientUuid,
        src: next.get(r.clientUuid) ?? "",
        state: ofAnotherTyre(r.tyreId, tyreId) ? "oldTyre" : "saved",
      })),
    );
  }, [inspection, vehicleId, positionId, tyreId]);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
      for (const url of urls.current.values()) URL.revokeObjectURL(url);
      urls.current = new Map();
    };
  }, [load]);

  const add = useCallback(
    (file: File) => {
      if (settings === null) return;
      setInFlight((n) => n + 1);
      lastTry.current += 1;
      const thisTry = lastTry.current;
      void addPhoto(inspection, file, { vehicleId, positionId, tyreId }, settings)
        .then(async (result) => {
          if (!result.ok && result.reason === "write_failed") writeFailed();
          if (!alive.current) return;
          if (!result.ok && result.reason === "no_draft") {
            ended.current();
            return;
          }
          if (result.ok) await load();
          if (thisTry !== lastTry.current) return;
          if (result.ok) {
            setRefusal(null);
            setStorageLow(false);
          } else if (result.reason === "no_room") {
            setRefusal(null);
            setStorageLow(true);
          } else {
            setStorageLow(false);
            setRefusal(photoRefusalWords(result.reason));
          }
        })
        .catch(() => {
          writeFailed();
          if (!alive.current || thisTry !== lastTry.current) return;
          setStorageLow(false);
          setRefusal(photoRefusalWords("write_failed"));
        })
        .finally(() => {
          if (alive.current) setInFlight((n) => n - 1);
        });
    },
    [inspection, vehicleId, positionId, tyreId, settings, load],
  );

  const remove = useCallback(
    (clientUuid: string) => {
      setRefusal(null);
      setStorageLow(false);
      void removeHeldPhoto(clientUuid)
        .catch(() => undefined)
        .then(load);
    },
    [load],
  );

  const room = settings === null ? 0 : Math.max(0, settings.maxPerPosition - photos.length);
  return { photos, room, add, remove, refusal, storageLow, adding: inFlight > 0 };
}

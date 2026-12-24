// A cell's held photographs as the tyre sheet shows them, and the sheet's
// add and Remove (spec D4, TYRE-448). The photograph store is the record;
// this holds only the object URLs the thumbnails draw from.

import { useCallback, useEffect, useRef, useState } from "react";

import type { Photo } from "../ui/PhotoCapture";
import { photoRefusalWords } from "./photoAsk";
import { addPhoto, heldPhotosAt, removeHeldPhoto, type PhotoSettings } from "./photoQueue";
import { writeFailed } from "./storageFaults";

export interface CellPhotos {
  photos: Photo[];
  room: number;
  add: (files: File[]) => void;
  remove: (clientUuid: string) => void;
  refusal: string | null;
  storageLow: boolean;
  // A photograph is being kept, so the sheet stays open to show what came of
  // it (CR-2).
  adding: boolean;
}

export function useCellPhotos(
  inspection: string,
  vehicleId: string,
  positionId: string,
  settings: PhotoSettings | null,
  onEnded: () => void,
): CellPhotos {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [storageLow, setStorageLow] = useState(false);
  const [inFlight, setInFlight] = useState(0);
  // Each URL holds its bytes in memory until revoked, so one is made per
  // photograph and released when it leaves the cell or the sheet closes.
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
      // A failed read shows what was shown; the store still holds them.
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
      rows.map((r) => ({ id: r.clientUuid, src: next.get(r.clientUuid) ?? "", state: "saved" })),
    );
  }, [inspection, vehicleId, positionId]);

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
    (files: File[]) => {
      const file = files[0];
      if (file === undefined || settings === null) return;
      setInFlight((n) => n + 1);
      lastTry.current += 1;
      const thisTry = lastTry.current;
      void addPhoto(inspection, file, vehicleId, positionId, settings)
        .then(async (result) => {
          // A failed photo write is the store failing, as a reading's is,
          // whether or not the sheet is still open (TYRE-448).
          if (!result.ok && result.reason === "write_failed") writeFailed();
          if (!alive.current) return;
          if (!result.ok && result.reason === "no_draft") {
            ended.current();
            return;
          }
          if (result.ok) await load();
          // The notice answers the last try, so an earlier one settling
          // after it says nothing, and each outcome sets both of its halves
          // (TYRE-448).
          if (thisTry !== lastTry.current) return;
          if (result.ok) {
            setRefusal(null);
            setStorageLow(false);
          } else if (result.reason === "no_room") {
            // FR-OFF-008: readings are never held up for a photograph.
            setRefusal(null);
            setStorageLow(true);
          } else {
            setStorageLow(false);
            setRefusal(photoRefusalWords(result.reason));
          }
        })
        // A store read that rejects inside addPhoto kept nothing (TYRE-448).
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
    [inspection, vehicleId, positionId, settings, load],
  );

  const remove = useCallback(
    (clientUuid: string) => {
      // A Remove is the driver's latest act, so neither half of the notice
      // about an earlier try stands (TYRE-448).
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

import { plural } from "../format/numbers";
import { Button } from "../ui/Button";
import { PhotoGallery } from "../ui/PhotoGallery";
import { usePhotoSources } from "./photos.data";
import "./fleet.css";

export interface ShelfPhoto {
  id: string;
  // What it shows, "Position 3"; names the thumbnail and the viewer.
  caption: string;
  // When, already in the tenant's timezone (rule 6).
  meta?: string;
}

// The office's photographs on Tread's gallery (TYRE-152, spec D8). Mounted
// only where they are to be seen, since mounting fetches every one; those
// still loading or refused are counted in words beside the ones shown.
export function PhotoShelf({ photos }: { photos: readonly ShelfPhoto[] }) {
  const { sources, loading, failed, retry } = usePhotoSources(
    photos.map((p) => p.id),
    true,
  );
  const shown = photos.flatMap((p) => {
    const src = sources.get(p.id);
    return src === undefined ? [] : [{ ...p, src }];
  });

  return (
    <div className="tr-stack">
      {shown.length > 0 && <PhotoGallery photos={shown} />}
      {loading > 0 && (
        <p className="fleet-hint">{`Loading ${plural(loading, "photo", "photos")}…`}</p>
      )}
      {failed > 0 && (
        <div className="fleet-photo-line">
          {/* The alert holds the words only, so Retry is not read into it. */}
          <p className="fleet-hint" role="alert">
            {`${plural(failed, "photo", "photos")} could not be loaded.`}
          </p>
          <Button variant="secondary" onClick={retry}>
            Retry
          </Button>
        </div>
      )}
    </div>
  );
}

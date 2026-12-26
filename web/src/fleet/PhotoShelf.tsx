import { plural } from "../format/numbers";
import { Button } from "../ui/Button";
import { PhotoGallery } from "../ui/PhotoGallery";
import { usePhotoSources } from "./photos.data";
import "./fleet.css";

export interface ShelfPhoto {
  id: string;
  caption: string;
  meta?: string;
}

export function PhotoShelf({ photos }: { photos: readonly ShelfPhoto[] }) {
  const { urlByPhotoId, loading, failed, retry } = usePhotoSources(
    photos.map((p) => p.id),
    true,
  );
  const shown = photos.flatMap((p) => {
    const src = urlByPhotoId.get(p.id);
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

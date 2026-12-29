import { plural } from "../format/numbers";
import { CouldNotLoad } from "../office/Load";
import { loading as loadingWords } from "../office/words";
import { PhotoGallery } from "../ui/PhotoGallery";
import { usePhotoSources } from "./photos.data";
import "./fleet.css";

export interface ShelfPhoto {
  id: string;
  caption: string;
  meta?: string;
}

export function PhotoShelf({ photos }: { photos: readonly ShelfPhoto[] }) {
  const { urlByPhotoId, loading, failed, press, askAgain } = usePhotoSources(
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
        <p className="fleet-hint">{loadingWords(plural(loading, "photo", "photos"))}</p>
      )}
      {failed !== null && (
        <CouldNotLoad
          what={plural(failed.count, "photo", "photos")}
          failure={failed.error}
          press={press}
          onAsk={askAgain}
        />
      )}
    </div>
  );
}

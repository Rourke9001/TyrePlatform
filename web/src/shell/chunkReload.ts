const PRELOAD_ERROR_EVENT = "vite:preloadError";
const STAMP_KEY = "chunkReloadAt";

const RELOAD_GUARD_WINDOW_MS = 10_000;

function stampReload(storage: Pick<Storage, "getItem" | "setItem"> | undefined, now: number) {
  try {
    const store = storage ?? window.sessionStorage;
    const stamp = store.getItem(STAMP_KEY);
    const age = stamp === null ? NaN : now - Number(stamp);
    if (age >= 0 && age < RELOAD_GUARD_WINDOW_MS) return false;
    store.setItem(STAMP_KEY, String(now));
    return true;
  } catch {
    return false;
  }
}

export interface ChunkReloadDeps {
  reload: () => void;
  storage: Pick<Storage, "getItem" | "setItem">;
  now: () => number;
}

export function installChunkReload(deps: Partial<ChunkReloadDeps> = {}): () => void {
  const reload = deps.reload ?? (() => window.location.reload());
  const now = deps.now ?? Date.now;

  function handlePreloadError() {
    if (stampReload(deps.storage, now())) reload();
  }

  window.addEventListener(PRELOAD_ERROR_EVENT, handlePreloadError);
  return () => window.removeEventListener(PRELOAD_ERROR_EVENT, handlePreloadError);
}

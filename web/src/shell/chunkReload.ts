const STAMP_KEY = "chunkReloadAt";

const RELOAD_GUARD_WINDOW_MS = 10_000;

export function mayReloadNow(
  storage?: Pick<Storage, "getItem" | "setItem">,
  now = Date.now(),
): boolean {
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

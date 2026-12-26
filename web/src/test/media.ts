import { vi } from "vitest";

export class TestMediaQueryList extends EventTarget implements MediaQueryList {
  onchange: MediaQueryList["onchange"] = null;

  constructor(
    readonly media: string,
    public matches: boolean,
  ) {
    super();
  }

  addListener = (): void => undefined;
  removeListener = (): void => undefined;

  change(matches: boolean): void {
    this.matches = matches;
    this.dispatchEvent(new Event("change"));
  }
}

export function forceNarrow(): () => void {
  const spy = vi
    .spyOn(window, "matchMedia")
    .mockImplementation((query) => new TestMediaQueryList(query, query.includes("(max-width:")));
  return () => spy.mockRestore();
}

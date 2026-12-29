import { lazy, type ComponentType } from "react";

import { REQUEST_TIMEOUT_SECONDS } from "../api/deadline";

export const PAGE_CODE_LIMIT_MS = REQUEST_TIMEOUT_SECONDS * 1_000;

export class NoPageCode extends Error {
  constructor(readonly afterTheLimit: boolean) {
    super("a page's code did not load");
    this.name = "NoPageCode";
  }
}

export function pageCode<Props>(code: () => Promise<ComponentType<Props>>) {
  return lazy(async () => {
    const askedAt = performance.now();
    try {
      return { default: await code() };
    } catch {
      throw new NoPageCode(performance.now() - askedAt >= PAGE_CODE_LIMIT_MS);
    }
  });
}

export function notShown({ noSignal, still }: { noSignal: boolean; still: boolean }): string {
  if (noSignal) return "You have no signal, so this page could not be shown.";
  return still ? "This page still cannot be shown." : "This page could not be shown.";
}

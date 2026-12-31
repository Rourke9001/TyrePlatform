export const REQUEST_TIMEOUT_SECONDS = 10;

export class TimedOut extends Error {
  constructor(what: string) {
    super(`${what} timed out`);
    this.name = "TimedOut";
  }
}

export function deadline(what = "request", ms = REQUEST_TIMEOUT_SECONDS * 1000) {
  const controller = new AbortController();
  const expired = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener("abort", () => reject(new TimedOut(what)));
  });
  // A rejection nobody awaits raises unhandledrejection, so it is handled here.
  expired.catch(() => undefined);
  const timer = setTimeout(() => controller.abort(), ms);
  return {
    signal: controller.signal,
    within: <R>(work: Promise<R>): Promise<R> => Promise.race([work, expired]),
    end: () => clearTimeout(timer),
  };
}

export async function bounded<T>(work: Promise<T>, what: string): Promise<T> {
  const bound = deadline(what);
  try {
    return await bound.within(work);
  } finally {
    bound.end();
  }
}

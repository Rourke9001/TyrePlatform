import { deadline } from "./deadline";

// The sign-in library's timeout ends at the headers, so discovery is fetched
// here under one deadline that bounds the body too. A bad status or a body
// that is not JSON is a plain Error, read as no signal.
export async function fetchDiscovery(url: string): Promise<unknown> {
  const bound = deadline("sign-in discovery");
  try {
    const res = await bound.within(
      fetch(url, { headers: { Accept: "application/json" }, signal: bound.signal }),
    );
    if (!res.ok) throw new Error(`sign-in discovery failed: ${res.status}`);
    const body: unknown = await bound.within(res.json());
    return body;
  } finally {
    bound.end();
  }
}

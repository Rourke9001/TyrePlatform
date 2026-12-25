import { deadline } from "./deadline";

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

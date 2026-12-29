import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";

export async function throughAServer(
  origin: string,
  hangs: (path: string) => boolean,
  visit: (origin: string) => Promise<void>,
): Promise<void> {
  const server = createServer((req, res) => {
    const path = req.url ?? "/";
    if (hangs(path)) return;
    const { method, headers } = req;
    const onward = request(new URL(path, origin), { method, headers }, (from) => {
      res.writeHead(from.statusCode ?? 500, from.headers);
      from.pipe(res);
    });
    onward.on("error", () => res.destroy());
    req.pipe(onward);
  });
  await new Promise<void>((listening) => server.listen(0, "localhost", listening));
  try {
    await visit(`http://localhost:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

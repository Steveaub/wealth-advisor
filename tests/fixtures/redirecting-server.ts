import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Two fictional local HTTP servers for redirect tests: `origin` answers every request with the
 * given 3xx status pointing at `target`, which records anything that reaches it. Both record each
 * request's path and headers. Real sockets, so the real `fetch` decides whether to follow. Playwright only: unit tests
 * have no network (src/test/network-guard.ts).
 */
export interface RedirectRig {
  originUrl: string;
  origin: { path: string; headers: IncomingHttpHeaders }[];
  target: { path: string; headers: IncomingHttpHeaders }[];
  setStatus(status: number): void;
  close(): Promise<void>;
}

function listen(server: Server): Promise<string> {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    ),
  );
}

export async function redirectRig(): Promise<RedirectRig> {
  const rig = { origin: [], target: [] } as unknown as RedirectRig;
  let status = 307;
  const target = createServer((req, res) => {
    rig.target.push({ path: req.url ?? '', headers: req.headers });
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end('[{"status":"ok","revision":4}]');
  });
  const targetUrl = await listen(target);
  const origin = createServer((req, res) => {
    rig.origin.push({ path: req.url ?? '', headers: req.headers });
    req.resume();
    res.writeHead(status, { location: `${targetUrl}${req.url}` }).end();
  });
  rig.originUrl = await listen(origin);
  rig.setStatus = (s) => (status = s);
  rig.close = async () => {
    await new Promise((r) => origin.close(r));
    await new Promise((r) => target.close(r));
  };
  return rig;
}

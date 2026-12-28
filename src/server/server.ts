import type { Server } from "bun";
import { createApp } from "./app.ts";
import { buildWebAssets } from "./assets.ts";
import type { Ctx } from "./domain/context.ts";
import { SessionStore } from "./security.ts";

/** The only address this app ever listens on. */
export const LOOPBACK = "127.0.0.1";

export async function startServer(opts: {
  ctx: Ctx;
  port: number;
  production: boolean;
}): Promise<Server<undefined>> {
  const assets = await buildWebAssets({ production: opts.production });
  let boundPort = opts.port;
  const app = createApp({
    ctx: opts.ctx,
    sessions: new SessionStore(),
    assets,
    port: () => boundPort,
  });
  const server = Bun.serve({
    hostname: LOOPBACK,
    port: opts.port,
    maxRequestBodySize: 2_200_000,
    fetch: app.fetch,
  });
  boundPort = server.port ?? opts.port;
  return server;
}

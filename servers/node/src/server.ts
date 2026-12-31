import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Store } from "./store.ts";

const binary = "application/octet-stream";

export interface Options {
  maxBlobBytes: number;
  /** Optional deployment extension, separate from API v1. */
  creationLifetimes?: ReadonlyMap<string, number>;
}

export function buildServer(store: Store, options: Options) {
  function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Cache-Control", "no-store");

    function reply(status: number, blob?: Buffer) {
      req.resume();
      if (blob) res.setHeader("Content-Type", binary);
      res.writeHead(status).end(blob);
    }

    const url = req.url ?? "";
    const path = url.split("?", 1)[0];
    const expiring = options.creationLifetimes !== undefined && path === "/api/expiring/create";
    const create = path === "/api/v1/create" || expiring;
    if (!create && path !== "/api/v1/retrieve") return reply(404);
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return reply(405);
    }
    if (url.includes("?")) return reply(400);
    if (req.headers["content-type"]?.toLowerCase() !== binary ||
        req.headers["content-encoding"] !== undefined) return reply(415);

    const ttlMs = expiring ? options.creationLifetimes?.get(String(req.headers["once-ttl"])) : undefined;
    if (expiring && ttlMs === undefined) return reply(400);

    const limit = create ? 64 + options.maxBlobBytes : 64;
    const overflow = create ? 413 : 400;
    if (Number(req.headers["content-length"]) > limit) return reply(overflow);

    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      if (res.writableEnded) return;
      size += chunk.length;
      if (size > limit) {
        chunks.length = 0;
        return reply(overflow);
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!req.complete || res.writableEnded) return;
      if (size < (create ? 65 : 64)) return reply(400);
      try {
        const body = Buffer.concat(chunks, size);
        const first = body.subarray(0, 32);
        const second = body.subarray(32, 64);
        if (create) return reply(store.create(first, second, body.subarray(64), ttlMs) ? 201 : 409);
        const blob = store.retrieve(first, second);
        reply(blob ? 200 : 404, blob);
      } catch {
        reply(500);
      }
    });
  }

  return createServer({ joinDuplicateHeaders: true }, handle);
}

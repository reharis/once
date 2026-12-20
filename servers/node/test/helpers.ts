import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { buildServer, type Options } from "../src/server.ts";
import { createStore } from "../src/store.ts";

export const create = "/api/v1/create";
export const retrieve = "/api/v1/retrieve";
export const binary = "application/octet-stream";

export async function local(t: { after(fn: () => void): void }, store = createStore(3),
                            options: Options = { maxBlobBytes: 1048576 }) {
  const server = buildServer(store, options);
  t.after(() => {
    store.stop();
    server.close();
    server.closeAllConnections();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  return { origin: `http://127.0.0.1:${address.port}`, server };
}

export function record(size = 284) {
  const id = randomBytes(32);
  const token = randomBytes(32);
  const blob = randomBytes(size);
  const hashes = [id, token].map(bytes => createHash("sha256").update(bytes).digest());
  return {
    creation: Buffer.concat([...hashes, blob]),
    credentials: Buffer.concat([id, token]),
    wrong: Buffer.concat([id, randomBytes(32)]),
    blob,
  };
}

export async function send(origin: string, path: string, body?: Uint8Array,
                           method = "POST", headers: Record<string, string> = { "Content-Type": binary }) {
  const response = await fetch(origin + path, {
    method, headers, body: body ? Uint8Array.from(body) : null, redirect: "error",
  });
  assert.equal(response.headers.get("cache-control")?.toLowerCase(), "no-store");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (response.status === 200) {
    assert.equal(response.headers.get("content-type")?.toLowerCase(), binary);
    assert.equal(response.headers.get("content-encoding"), null);
  } else assert.equal(bytes.length, 0);
  if (response.status === 405) assert.equal(response.headers.get("allow"), "POST");
  return { status: response.status, headers: response.headers, bytes };
}

export async function check(origin: string, path: string, body: Uint8Array,
                            status: number, blob?: Uint8Array) {
  const result = await send(origin, path, body);
  assert.equal(result.status, status);
  if (blob) assert.deepEqual(result.bytes, blob);
}

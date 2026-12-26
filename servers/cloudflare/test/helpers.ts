import assert from "node:assert/strict";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { unstable_getMiniflareWorkerOptions } from "wrangler";

const root = join(import.meta.dirname, "..");
export const create = "/api/v1/create";
export const expiring = "/api/expiring/create";
export const retrieve = "/api/v1/retrieve";
export const binary = "application/octet-stream";

// Runs the Worker in workerd with the bindings from the real wrangler.jsonc.
// Static files come from a temporary folder, so the tests need no web build.
export async function start(limit?: number) {
  const directory = mkdtempSync(join(tmpdir(), "once-assets-"));
  writeFileSync(join(directory, "index.html"), "home");
  writeFileSync(join(directory, "s.html"), "reveal");
  writeFileSync(join(directory, "_headers"), "/*\n  Referrer-Policy: no-referrer\n");
  const { workerOptions } = unstable_getMiniflareWorkerOptions(
    join(root, "../../wrangler.jsonc"), undefined, { overrides: { assets: { directory } } });
  if (limit) {
    for (const limiter of Object.values(workerOptions.ratelimits ?? {})) limiter.simple.limit = limit;
  }
  const mf = new Miniflare(convertV4MiniflareOptions({
    workers: [{
      ...workerOptions,
      modules: [{
        type: "ESModule", path: "index.js",
        contents: stripTypeScriptTypes(readFileSync(join(root, "src/index.ts"), "utf8")),
      }],
    }],
  }));
  const db = await mf.getD1Database("DB");
  for (const name of readdirSync(join(root, "migrations")).sort()) {
    const sql = readFileSync(join(root, "migrations", name), "utf8").replace(/--.*$/gm, "");
    for (const statement of sql.split(";")) if (statement.trim()) await db.prepare(statement).run();
  }
  return {
    mf, db,
    origin: (await mf.ready).origin,
    async stop() {
      await mf.dispose();
      rmSync(directory, { recursive: true });
    },
  };
}

export type Database = Awaited<ReturnType<typeof start>>["db"];

export function record(size = 284) {
  const id = randomBytes(32);
  const token = randomBytes(32);
  const blob = randomBytes(size);
  const [lookup, verifier] = [id, token].map(b => createHash("sha256").update(b).digest()) as [Buffer, Buffer];
  return {
    id, token, blob, verifier,
    key: lookup.toString("base64"),
    creation: Buffer.concat([lookup, verifier, blob]),
    credentials: Buffer.concat([id, token]),
    wrong: Buffer.concat([id, randomBytes(32)]),
  };
}

export function row(db: Database, key: string) {
  return db.prepare("SELECT *, expires_at - unixepoch() AS ttl FROM secrets WHERE lookup_key = ?").bind(key)
    .first<{ verifier: string; failures: number; blob: string; ttl: number }>();
}

export async function expire(db: Database, key: string) {
  await db.prepare("UPDATE secrets SET expires_at = unixepoch() WHERE lookup_key = ?").bind(key).run();
}

export async function send(origin: string, path: string, body?: Uint8Array,
                           headers: Record<string, string> = {}, method = "POST") {
  const response = await fetch(origin + path, {
    method, headers: { "Content-Type": binary, ...headers },
    body: body ? Uint8Array.from(body) : null, redirect: "error",
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  if (response.status === 200) assert.equal(response.headers.get("content-type"), binary);
  else assert.equal(bytes.length, 0);
  return { status: response.status, headers: response.headers, bytes };
}

// workerd has this function. Node.js does not, and race.test.ts runs the Worker in Node.js.
Object.assign(crypto.subtle, { timingSafeEqual });

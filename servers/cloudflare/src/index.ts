export interface Env {
  DB: D1Database;
  CREATE_LIMIT: RateLimit;
  RETRIEVE_LIMIT: RateLimit;
}

const FAILURE_THRESHOLD = 3;
const MAX_BLOB_BYTES = 1048576; // D1 limits a row to 2,000,000 bytes, and base64 adds one third.
const DEFAULT_TTL = 604800;
const TTLS = new Set(["3600", "86400", "259200", "604800"]);
const PURGE_BATCH = 1000;

const binary = "application/octet-stream";
const paths = new Set(["/api/v1/create", "/api/v1/retrieve", "/api/expiring/create"]);

// The _headers file covers static files only, so set these on every Worker response.
const security = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
};

function reply(status: number, headers: Record<string, string> = {}, body: Uint8Array<ArrayBuffer> | null = null) {
  return new Response(body, { status, headers: { ...security, ...headers } });
}

async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

// One IPv6 client usually controls a full /64, so count the /64 as one client.
function clientKey(request: Request) {
  const ip = request.headers.get("cf-connecting-ip") ?? "";
  if (!ip.includes(":")) return ip;
  const [left = "", right = ""] = ip.split("::");
  const head = left.split(":").filter(Boolean);
  const tail = right.split(":").filter(Boolean);
  const zeros = Array(Math.max(0, 8 - head.length - tail.length)).fill("0");
  return [...head, ...zeros, ...tail].slice(0, 4).join(":");
}

// Returns undefined when the body is longer than the limit.
async function readBody(request: Request, limit: number) {
  if (Number(request.headers.get("content-length")) > limit) return;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.length;
    if (size > limit) return;
    chunks.push(chunk);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  return body;
}

async function create(db: D1Database, body: Uint8Array<ArrayBuffer>, ttl: number) {
  const row = await db.prepare(
    `INSERT INTO secrets (lookup_key, verifier, expires_at, blob)
     VALUES (?, ?, unixepoch() + ?, ?)
     ON CONFLICT DO NOTHING RETURNING 1 AS created`,
  ).bind(
    body.subarray(0, 32).toBase64(), body.subarray(32, 64).toBase64(), ttl, body.subarray(64).toBase64(),
  ).first();
  return row !== null;
}

// D1 runs each statement and each batch atomically, but other requests can run
// between the read and the write. Each write therefore checks the verifier and
// the expiry again. If the record changed, the write has no effect and the
// result is the same as for a request that found no record.
async function retrieve(db: D1Database, body: Uint8Array<ArrayBuffer>) {
  const key = (await sha256(body.subarray(0, 32))).toBase64();
  const candidate = await sha256(body.subarray(32));
  const found = await db.prepare("SELECT verifier FROM secrets WHERE lookup_key = ?")
    .bind(key).first<{ verifier: string }>();
  if (!found) return;

  if (crypto.subtle.timingSafeEqual(candidate, Uint8Array.fromBase64(found.verifier))) {
    const taken = await db.prepare(
      `DELETE FROM secrets WHERE lookup_key = ? AND verifier = ?
       RETURNING blob, expires_at > unixepoch() AS live`,
    ).bind(key, found.verifier).first<{ blob: string; live: number }>();
    return taken?.live ? Uint8Array.fromBase64(taken.blob) : undefined;
  }

  await db.batch([
    db.prepare(
      `UPDATE secrets SET failures = failures + 1
       WHERE lookup_key = ? AND verifier = ? AND expires_at > unixepoch()`,
    ).bind(key, found.verifier),
    db.prepare(
      "DELETE FROM secrets WHERE lookup_key = ? AND (failures >= ? OR expires_at <= unixepoch())",
    ).bind(key, FAILURE_THRESHOLD),
  ]);
  return;
}

async function handle(request: Request, env: Env) {
  const path = new URL(request.url).pathname;
  if (!paths.has(path)) return reply(404);
  if (request.method !== "POST") return reply(405, { Allow: "POST" });
  if (request.url.includes("?")) return reply(400);
  if (request.headers.get("content-type")?.toLowerCase() !== binary ||
      request.headers.has("content-encoding")) return reply(415);

  let ttl = DEFAULT_TTL;
  if (path === "/api/expiring/create") {
    const value = request.headers.get("once-ttl") ?? "";
    if (!TTLS.has(value)) return reply(400);
    ttl = Number(value);
  }

  const retrieving = path === "/api/v1/retrieve";
  const limiter = retrieving ? env.RETRIEVE_LIMIT : env.CREATE_LIMIT;
  if (!(await limiter.limit({ key: clientKey(request) })).success) return reply(429, { "Retry-After": "60" });

  if (retrieving) {
    const body = await readBody(request, 64);
    if (body?.length !== 64) return reply(400);
    const blob = await retrieve(env.DB, body);
    return blob ? reply(200, { "Content-Type": binary }, blob) : reply(404);
  }
  const body = await readBody(request, 64 + MAX_BLOB_BYTES);
  if (!body) return reply(413);
  if (body.length < 65) return reply(400);
  return reply(await create(env.DB, body, ttl) ? 201 : 409);
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch {
      // Do not log the error. Its text could contain request data.
      console.error("Request failed");
      return reply(500);
    }
  },

  async scheduled(_event, env) {
    await env.DB.prepare(
      `DELETE FROM secrets WHERE rowid IN
       (SELECT rowid FROM secrets WHERE expires_at <= unixepoch() LIMIT ?)`,
    ).bind(PURGE_BATCH).run();
  },
} satisfies ExportedHandler<Env>;

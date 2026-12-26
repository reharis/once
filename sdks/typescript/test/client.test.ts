import assert from "node:assert/strict";
import { createHash, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { test, type TestContext } from "node:test";
import { createClient, OnceApiError, OnceError, prepareRetrieval } from "../src/index.ts";
import { sealWith } from "../src/seal.ts";

const secret = { content: Uint8Array.of(0, 13, 10), mimeType: "text/plain" };
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest();
const unknownOutcome = (error: unknown): error is OnceApiError => error instanceof OnceApiError &&
  error.code === "outcome-unknown" && error.status === null && error.cause instanceof Error;

async function service(t: TestContext, deliver?: (res: ServerResponse, blob: Buffer) => void) {
  const records = new Map<string, { verifier: Buffer; blob: Buffer; failures: number }>();
  let requests = 0;
  const server = createServer(async (req, res) => {
    requests++;
    res.setHeader("Cache-Control", "no-store");
    const end = (status: number) => res.writeHead(status).end();
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (req.method !== "POST") return end(405);
    if (req.headers["content-type"] !== "application/octet-stream" ||
        req.headers["content-encoding"]) return end(415);
    const first = body.subarray(0, 32);
    const second = body.subarray(32, 64);
    if (req.url === "/api/v1/create") {
      if (body.length <= 64) return end(400);
      const key = first.toString("hex");
      if (records.has(key)) return end(409);
      records.set(key, { verifier: second, blob: body.subarray(64), failures: 0 });
      return end(201);
    }
    if (req.url !== "/api/v1/retrieve") return end(404);
    if (body.length !== 64) return end(400);
    const key = hash(first).toString("hex");
    const record = records.get(key);
    if (!record) return end(404);
    if (!timingSafeEqual(hash(second), record.verifier)) {
      if (++record.failures >= 2) records.delete(key);
      return end(404);
    }
    records.delete(key);
    res.setHeader("Content-Type", "application/octet-stream");
    if (deliver) return deliver(res, record.blob);
    res.end(record.blob);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { origin: `http://127.0.0.1:${address.port}`, count: () => requests };
}

test("only HTTPS and local HTTP origins", () => {
  for (const origin of ["https://example.org/", "http://localhost:80", "http://[::1]:8080"]) {
    createClient({ origin });
  }
  for (const origin of [
    "http://example.org", "http://localhost.example", "http://127.0.0.2", "http://127.1", "ftp://localhost",
    "https://user:password@example.org", "https://@example.org", "https://example.org?",
    "https://example.org#", "https://example.org/path", "https://example.org/..", "bad",
  ]) assert.throws(() => createClient({ origin }), TypeError);
});

test("exact wire bytes and fetch policy, then 404 after consumption", async (t) => {
  const { origin, count } = await service(t, (res, blob) => {
    res.setHeader("Content-Type", "text/html");
    res.end(blob);
  });
  const bodies: Buffer[] = [];
  const client = createClient({
    origin,
    async fetch(input, init) {
      assert.equal(this, globalThis);
      const operation = bodies.length === 0 ? "create" : "retrieve";
      assert.equal(input, origin + "/api/v1/" + operation);
      assert.equal(init?.method, "POST");
      assert.deepEqual(init.headers, { "Content-Type": "application/octet-stream" });
      assert.equal(init.redirect, "manual");
      assert.equal(init.credentials, "omit");
      assert.equal(init.cache, "no-store");
      assert.equal(init.referrerPolicy, "no-referrer");
      assert.ok(init.body instanceof ArrayBuffer);
      bodies.push(Buffer.from(init.body));
      return fetch(input, init);
    },
  });
  const result = await client.create(secret);
  const { token } = result;
  assert.deepEqual(result, { token, link: `${origin}/s#${token}` });
  assert.deepEqual(await client.retrieve(token), secret);
  await assert.rejects(client.retrieve(token), { status: 404, code: "not-found" });
  assert.equal(count(), 3);
  const key = Buffer.from(token, "base64url").subarray(2);
  const nonce = new Uint8Array(bodies[0]!.subarray(64, 76));
  const sealed = await sealWith(secret, key, nonce);
  const { secretId, retrievalToken } = await prepareRetrieval(token);
  assert.deepEqual(bodies[0], Buffer.concat([hash(secretId), hash(retrievalToken), sealed.blob]));
  for (const body of bodies.slice(1)) assert.deepEqual(body, Buffer.concat([secretId, retrievalToken]));
  for (const body of bodies) {
    assert.ok(!body.includes(token) && !body.includes(key));
  }
});

test("wrong passphrase counts once and a correct one still works", async (t) => {
  const { origin, count } = await service(t);
  const client = createClient({ origin });
  const { token } = await client.create({ ...secret, passphrase: "correct" });
  await assert.rejects(client.retrieve(token, "wrong"), { status: 404 });
  assert.deepEqual(await client.retrieve(token, "correct"), secret);
  assert.equal(count(), 3);
});

test("validation and pre-dispatch aborts never reach fetch", async () => {
  let calls = 0;
  const client = createClient({
    origin: "https://example.org",
    async fetch() { calls++; throw new Error(); },
  });
  const token = (v: number, cost: number) => Buffer.from([v, cost, ...Buffer.alloc(32)]).toString("base64url");
  for (const value of ["bad", token(2, 0), token(1, 2), token(1, 1)]) {
    await assert.rejects(client.retrieve(value), OnceError);
  }
  await assert.rejects(client.retrieve(token(1, 1), "\0"), OnceError);
  await assert.rejects(client.create({ ...secret, mimeType: "bad" }), OnceError);
  await assert.rejects(client.create({ ...secret, passphrase: "" }), OnceError);
  const controller = new AbortController();
  const pending = client.create(secret, controller);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await assert.rejects(client.retrieve(token(1, 0), undefined, controller), { name: "AbortError" });
  assert.equal(calls, 0);
});

test("HTTP status codes and Retry-After, without retries", async () => {
  const statuses = {
    200: "unexpected-status", 400: "bad-request", 404: "not-found", 405: "method-not-allowed",
    409: "conflict", 413: "payload-too-large", 415: "unsupported-media-type",
    429: "rate-limited", 500: "internal-server-error", 503: "service-unavailable",
  };
  for (const [key, code] of Object.entries(statuses)) {
    const status = Number(key);
    let calls = 0;
    const client = createClient({
      origin: "https://example.org",
      async fetch() {
        calls++;
        const headers = new Headers();
        if (status === 429) headers.set("Retry-After", "30");
        if (status === 503) headers.set("Retry-After", "Sun, 06 Nov 1994 08:49:37 GMT");
        return new Response("private", { status, headers, statusText: "private" });
      },
    });
    await assert.rejects(client.create(secret), (error) => {
      assert.ok(error instanceof OnceApiError);
      assert.equal(error.status, status);
      assert.equal(error.code, code);
      assert.equal(error.retryAfterSeconds, status === 429 ? 30 : status === 503 ? 0 : undefined);
      assert.ok(!error.message.includes("private"));
      return true;
    });
    assert.equal(calls, 1);
  }
});

test("network failure retains its cause", async () => {
  const cause = new TypeError("offline");
  let calls = 0;
  const client = createClient({
    origin: "https://example.org",
    async fetch() { calls++; throw cause; },
  });
  await assert.rejects(client.create(secret), (error) => unknownOutcome(error) && error.cause === cause);
  assert.equal(calls, 1);
});

for (const failure of ["redirect", "interrupt", "abort"]) {
  test(`${failure} after consumption never replays the POST`, async (t) => {
    const controller = new AbortController();
    const { origin, count } = await service(t, (res, blob) => {
      if (failure === "redirect") res.writeHead(307, { Location: "/other" }).end();
      else if (failure === "abort") controller.abort();
      else {
        res.writeHead(200, { "Content-Length": blob.length, Connection: "close" });
        res.end(blob.subarray(0, 10));
      }
    });
    const client = createClient({ origin });
    const { token } = await client.create(secret);
    await assert.rejects(client.retrieve(token, undefined, controller), failure === "redirect" ? { status: 307 } : unknownOutcome);
    assert.equal(count(), 2);
    await assert.rejects(client.retrieve(token), { status: 404 });
  });
}

test("completed corrupt response is a protocol error", async (t) => {
  const client = createClient(await service(t, (res) => res.end("short")));
  const { token } = await client.create(secret);
  await assert.rejects(client.retrieve(token), { name: "OnceError", code: "authentication-failure" });
});

test("a 201 confirms creation even if its body fails", async () => {
  const client = createClient({
    origin: "https://example.org",
    async fetch() {
      const body = new ReadableStream({ start: (c) => c.error(new Error("reset")) });
      return new Response(body, { status: 201 });
    },
  });
  assert.equal((await client.create(secret)).token.length, 46);
});

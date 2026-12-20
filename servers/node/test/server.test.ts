import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { test } from "node:test";
import { createClient } from "../../../sdks/typescript/src/index.ts";
import { createStore } from "../src/store.ts";
import { binary, check, create, local, record, retrieve, send } from "./helpers.ts";

test("mismatch and conflict do not extend expiry", async t => {
  let now = 0;
  const { origin } = await local(t, createStore(2, 10, () => now));
  const r = record();
  await check(origin, create, r.creation, 201);
  now = 9;
  await check(origin, retrieve, r.wrong, 404);
  await check(origin, create, r.creation, 409);
  now = 10;
  await check(origin, retrieve, r.credentials, 404);
});

test("expired keys conflict until the background timer purges them", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let now = 0;
  const { origin } = await local(t, createStore(2, 10, () => now));
  const r = record();
  await check(origin, create, r.creation, 201);
  now = 10;
  await check(origin, create, r.creation, 409);
  t.mock.timers.tick(1000);
  await check(origin, create, r.creation, 201);
  t.mock.timers.tick(1000);
  await check(origin, retrieve, r.credentials, 200, r.blob);
});

test("lower limits apply only to new creations", async t => {
  const options = { maxBlobBytes: 284 };
  const { origin } = await local(t, createStore(1), options);
  const r = record();
  await check(origin, create, r.creation, 201);
  options.maxBlobBytes--;
  await check(origin, create, r.creation, 413);
  await check(origin, retrieve, r.credentials, 200, r.blob);
});

test("chunked overflow returns an empty error and leaves no changes", async t => {
  const { origin } = await local(t, createStore(1), { maxBlobBytes: 1 });
  const r = record(1);
  for (const [path, body, code] of [[create, r.creation, 413], [retrieve, r.wrong, 400]] as const) {
    const req = request(origin + path, { method: "POST", headers: { "Content-Type": binary } });
    req.write(body);
    req.end(Buffer.alloc(128 * 1024));
    const [res] = await once(req, "response");
    assert.equal(res.statusCode, code);
    assert.equal(res.headers["cache-control"], "no-store");
    for await (const chunk of res) assert.fail("Unexpected response data");
    if (path === create) await check(origin, create, r.creation, 201);
  }
  await check(origin, retrieve, r.credentials, 200, r.blob);
});

test("aborted uploads cannot create or consume", async t => {
  const { origin, server } = await local(t);
  const r = record();
  for (const [path, body] of [[create, r.creation], [retrieve, r.credentials]] as const) {
    const closed = new Promise<void>(resolve => {
      server.once("request", req => {
        req.once("data", () => req.socket.destroy());
        req.once("close", resolve);
      });
    });
    const req = request(origin + path, { method: "POST", headers: { "Content-Type": binary } });
    req.on("error", () => {});
    req.write(body);
    await closed;
    if (path === create) await check(origin, create, r.creation, 201);
  }
  await check(origin, retrieve, r.credentials, 200, r.blob);
});

test("disconnect after commit leaves the record consumed", async t => {
  const { origin, server } = await local(t);
  const r = record();
  await check(origin, create, r.creation, 201);
  server.once("request", (_, res) => {
    res.writeHead = function (status) {
      assert.equal(status, 200);
      this.destroy();
      return this;
    };
  });
  await assert.rejects(send(origin, retrieve, r.credentials), TypeError);
  await check(origin, retrieve, r.credentials, 404);
});

test("routing, media type and coding errors leave the record intact", async t => {
  const { origin } = await local(t, createStore(1));
  const r = record();
  await check(origin, create, r.creation, 201);
  await check(origin, "/unknown", r.credentials, 404);
  await check(origin, retrieve + "?x", r.credentials, 400);
  for (const headers of [{}, { "Content-Type": binary + "; charset=utf-8" },
                         { "Content-Type": binary, "Content-Encoding": "gzip" }]) {
    assert.equal((await send(origin, retrieve, r.wrong, "POST", headers)).status, 415);
  }
  for (const path of [create, retrieve]) {
    for (const method of ["OPTIONS", "GET", "PUT"]) {
      const result = await send(origin, path, undefined, method, { Origin: "https://app.example" });
      assert.equal(result.status, 405);
      assert.equal(result.headers.has("access-control-allow-origin"), false);
    }
  }
  const result = await send(origin, retrieve, r.credentials, "POST", { "Content-Type": binary.toUpperCase() });
  assert.deepEqual(result.bytes, r.blob);
});

const app = "https://app.example";
for (const allowed of [app, "*"]) {
  test(`CORS for ${allowed}`, async t => {
    const { origin } = await local(t, createStore(1), { maxBlobBytes: 284, origins: [allowed] });
    for (const path of [create, retrieve]) {
      const preflight = await send(origin, path, undefined, "OPTIONS", {
        Origin: app, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type",
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get("access-control-allow-origin"), allowed);
      assert.equal(preflight.headers.get("access-control-allow-methods"), "POST");
      assert.equal(preflight.headers.get("access-control-allow-headers"), "Content-Type");
    }
    for (const source of [app, "https://other.example"]) {
      const { headers } = await send(origin, retrieve, record().credentials, "POST",
        { Origin: source, "Content-Type": binary });
      assert.equal(headers.get("vary"), "Origin");
      assert.equal(headers.has("access-control-allow-credentials"), false);
      if (source === app || allowed === "*") {
        assert.equal(headers.get("access-control-allow-origin"), allowed);
        assert.equal(headers.get("access-control-expose-headers"), "Retry-After");
      } else assert.equal(headers.has("access-control-allow-origin"), false);
    }
  });
}

test("SDK round trip", async t => {
  const { origin } = await local(t);
  const client = createClient({ origin });
  const content = new TextEncoder().encode("hello");
  const { token } = await client.create({ content, mimeType: "text/plain" });
  assert.deepEqual(await client.retrieve(token), { content, mimeType: "text/plain" });
});

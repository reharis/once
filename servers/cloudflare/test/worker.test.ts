import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { request } from "node:http";
import { join } from "node:path";
import { after, test } from "node:test";
import { binary, create, expire, expiring, record, retrieve, row, send, start } from "./helpers.ts";

const { origin, db, mf, stop } = await start(100000);
after(stop);

async function status(path: string, body: Uint8Array, headers?: Record<string, string>) {
  return (await send(origin, path, body, headers)).status;
}

async function fresh(size?: number) {
  const r = record(size);
  assert.equal(await status(create, r.creation), 201);
  return r;
}

test("the shared API v1 conformance suite passes", async () => {
  const child = spawn(process.execPath, ["--test", join(import.meta.dirname, "../../node/test/conformance.test.ts")], {
    env: { PATH: process.env.PATH, ONCE_ORIGIN: origin, ONCE_THRESHOLD: "3" },
  });
  let output = "";
  child.stdout.on("data", chunk => output += chunk);
  child.stderr.on("data", chunk => output += chunk);
  const [code] = await once(child, "close");
  assert.equal(code, 0, output);
  assert.doesNotMatch(output, /# SKIP/);
});

test("v1 creation lasts seven days and stores no raw credentials", async () => {
  const r = await fresh();
  const saved = await row(db, r.key);
  assert(saved && saved.ttl > 604790 && saved.ttl <= 604800);
  assert.equal(saved.failures, 0);
  const text = JSON.stringify(saved);
  for (const secret of [r.id, r.token]) {
    assert(!text.includes(secret.toString("base64")) && !text.includes(secret.toString("hex")));
  }
});

test("expiring creation accepts only the four lifetimes", async () => {
  for (const ttl of [3600, 86400, 259200, 604800]) {
    const r = record();
    assert.equal(await status(expiring, r.creation, { "Once-TTL": String(ttl) }), 201);
    const saved = await row(db, r.key);
    assert(saved && saved.ttl > ttl - 10 && saved.ttl <= ttl);
    assert.equal(await status(expiring, r.creation, { "Once-TTL": "3600" }), 409);
    assert.deepEqual((await send(origin, retrieve, r.credentials)).bytes, r.blob);
  }
  const r = record();
  assert.equal(await status(expiring, r.creation), 400);
  for (const ttl of ["", "0", "-3600", "3601", "03600", "3600.0", "3.6e3", "3600s", "3600, 3600", "Infinity"]) {
    assert.equal(await status(expiring, r.creation, { "Once-TTL": ttl }), 400, ttl);
  }
  assert.equal(await row(db, r.key), null);
});

test("an expired record is unavailable before the purge, and retrieval deletes it", async () => {
  for (const body of ["credentials", "wrong"] as const) {
    const r = await fresh();
    await expire(db, r.key);
    assert.equal(await status(create, r.creation), 409);
    assert.equal(await status(retrieve, r[body]), 404);
    assert.equal(await row(db, r.key), null);
  }
});

test("mismatches do not extend the expiry", async () => {
  const r = await fresh();
  await db.prepare("UPDATE secrets SET expires_at = unixepoch() + 100 WHERE lookup_key = ?").bind(r.key).run();
  await status(retrieve, r.wrong);
  const saved = await row(db, r.key);
  assert(saved && saved.failures === 1 && saved.ttl <= 100);
});

test("the scheduled purge removes only expired records", async () => {
  const [old, live] = [await fresh(), await fresh()];
  await expire(db, old.key);
  const worker = await mf.getWorker();
  await worker.scheduled({ cron: "*/5 * * * *" });
  assert.equal(await row(db, old.key), null);
  assert.equal((await send(origin, retrieve, live.credentials)).status, 200);
});

test("one of many concurrent readers receives the blob", async () => {
  for (let round = 0; round < 5; round++) {
    const r = await fresh();
    const results = await Promise.all(Array.from({ length: 20 }, () => send(origin, retrieve, r.credentials)));
    const wins = results.filter(result => result.status === 200);
    assert.equal(wins.length, 1);
    assert.deepEqual(wins[0]?.bytes, r.blob);
    assert(results.every(result => result.status === 200 || result.status === 404));
  }
});

test("one of many concurrent creations wins", async () => {
  const r = record();
  const bodies = Array.from({ length: 10 }, (_, i) => Buffer.concat([r.creation, Buffer.from([i])]));
  const codes = await Promise.all(bodies.map(body => status(create, body)));
  assert.equal(codes.filter(code => code === 201).length, 1);
  assert.equal(codes.filter(code => code === 409).length, 9);
  const winner = bodies[codes.indexOf(201)];
  assert.deepEqual((await send(origin, retrieve, r.credentials)).bytes, winner?.subarray(64));
});

test("concurrent mismatches lose no increments", async () => {
  const r = await fresh();
  await Promise.all([1, 2].map(() => status(retrieve, r.wrong)));
  assert.equal((await row(db, r.key))?.failures, 2);
  await Promise.all(Array.from({ length: 10 }, () => status(retrieve, r.wrong)));
  assert.equal(await row(db, r.key), null);
});

test("a 1 MiB blob is accepted and one more byte is not", async () => {
  const r = await fresh(1048576);
  assert.deepEqual((await send(origin, retrieve, r.credentials)).bytes, r.blob);
  const large = record(1048577);
  assert.equal(await status(create, large.creation), 413);
  assert.equal(await row(db, large.key), null);
});

test("a stored blob above the creation limit can still be retrieved", async () => {
  const r = record(1048577);
  await db.prepare("INSERT INTO secrets (lookup_key, verifier, expires_at, blob) VALUES (?, ?, unixepoch() + 60, ?)")
    .bind(r.key, r.verifier.toString("base64"), r.blob.toString("base64")).run();
  assert.deepEqual((await send(origin, retrieve, r.credentials)).bytes, r.blob);
});

test("bodies without a declared length obey the limits", async () => {
  const r = await fresh();
  for (const [path, size, code] of [[create, 1048576 + 65, 413], [retrieve, 65, 400]] as const) {
    const req = request(origin + path, { method: "POST", headers: { "Content-Type": binary } });
    req.on("error", () => {});
    const response = once(req, "response");
    req.write(r.wrong);
    req.end(Buffer.alloc(size - 64));
    const [res] = await response;
    res.resume();
    assert.equal(res.statusCode, code);
  }
  assert.equal((await row(db, r.key))?.failures, 0);
});

test("invalid requests change nothing", async () => {
  const r = await fresh();
  for (const path of [create, expiring, retrieve]) {
    for (const method of ["GET", "HEAD", "PUT", "OPTIONS"]) {
      const result = await send(origin, path, undefined, {}, method);
      assert.equal(result.status, 405);
      assert.equal(result.headers.get("allow"), "POST");
    }
    for (const query of ["?", "?x=1"]) assert.equal(await status(path + query, r.wrong), 400);
    for (const headers of [{ "Content-Type": binary + "; charset=utf-8" }, { "Content-Type": "" },
                           { "Content-Encoding": "gzip" }]) {
      assert.equal(await status(path, r.wrong, headers as Record<string, string>), 415);
    }
  }
  for (const path of ["/api", "/api/", "/api/v1", "/api/v1/create/", "/api/v2/create"]) {
    assert.equal(await status(path, r.wrong), 404);
  }
  assert.equal((await row(db, r.key))?.failures, 0);
  const result = await send(origin, retrieve, r.credentials, { "Content-Type": binary.toUpperCase() });
  assert.deepEqual(result.bytes, r.blob);
});

test("static files use clean paths and cannot shadow the API", async () => {
  for (const [path, text] of [["/", "home"], ["/s", "reveal"]] as const) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(await response.text(), text);
  }
  assert.equal((await send(origin, "/missing", undefined, {}, "GET")).status, 404);
});

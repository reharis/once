import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import flow from "../../../specs/vectors/v1/flow.json" with { type: "json" };
import { check, create, local, record, retrieve, send } from "./helpers.ts";
import { createStore } from "../src/store.ts";

const remote = process.env.ONCE_ORIGIN;
const threshold = Number(process.env.ONCE_THRESHOLD ?? (remote === undefined ? 3 : NaN));
if (!Number.isSafeInteger(threshold) || threshold < 1) throw new Error("Set a positive ONCE_THRESHOLD");
if (remote !== undefined && (!/^https?:\/\//.test(remote) || new URL(remote).origin !== remote)) {
  throw new Error("Set ONCE_ORIGIN to an HTTP or HTTPS origin without a trailing slash");
}
const origin = remote ?? (await local({ after }, createStore(threshold))).origin;

async function fresh() {
  const r = record();
  await check(origin, create, r.creation, 201);
  return r;
}

test("one retrieval returns the exact blob", async () => {
  const r = await fresh();
  await check(origin, retrieve, r.credentials, 200, r.blob);
  await check(origin, retrieve, r.credentials, 404);
});

test("conflict preserves the first blob and verifier", async () => {
  const r = await fresh();
  const replacement = record().creation;
  r.creation.copy(replacement, 0, 0, 32);
  await check(origin, create, replacement, 409);
  await check(origin, retrieve, r.credentials, 200, r.blob);
});

for (const size of [63, 65]) {
  test(`${size}-byte retrieval has no effect`, async () => {
    const r = await fresh();
    const invalid = Buffer.concat([r.wrong, Buffer.alloc(1)]).subarray(0, size);
    for (let i = 0; i < threshold; i++) await check(origin, retrieve, invalid, 400);
    await check(origin, retrieve, r.credentials, 200, r.blob);
  });
}

test("unknown IDs do not count", async () => {
  const r = await fresh();
  for (let i = 0; i < threshold; i++) await check(origin, retrieve, randomBytes(64), 404);
  await check(origin, retrieve, r.credentials, 200, r.blob);
});

test("duplicate creation preserves the failure count", async () => {
  const r = await fresh();
  for (let i = 1; i < threshold; i++) await check(origin, retrieve, r.wrong, 404);
  await check(origin, create, r.creation, 409);
  await check(origin, retrieve, r.wrong, 404);
  await check(origin, retrieve, r.credentials, 404);
});

test("one attempt remains below threshold", async () => {
  const r = await fresh();
  for (let i = 1; i < threshold; i++) await check(origin, retrieve, r.wrong, 404);
  await check(origin, retrieve, r.credentials, 200, r.blob);
});

test("concurrent mismatches all count", async () => {
  const r = await fresh();
  await Promise.all(Array.from({ length: threshold }, () => check(origin, retrieve, r.wrong, 404)));
  await check(origin, retrieve, r.credentials, 404);
});

test("GET cannot consume", async () => {
  const r = await fresh();
  assert.equal((await send(origin, retrieve, undefined, "GET")).status, 405);
  await check(origin, retrieve, r.credentials, 200, r.blob);
});

test("one byte is enough, zero is invalid", async () => {
  const r = record(1);
  await check(origin, create, r.creation.subarray(0, 64), 400);
  await check(origin, create, r.creation, 201);
  await check(origin, retrieve, r.credentials, 200, r.blob);
});

test("only one concurrent reader succeeds", async () => {
  const r = await fresh();
  const results = await Promise.all([1, 2].map(() => send(origin, retrieve, r.credentials)));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 404]);
  assert.deepEqual(results.find(r => r.status === 200)?.bytes, r.blob);
});

test("flow.json exchanges", async t => {
  for (const { request, response } of flow.exchanges) {
    const result = await send(origin, request.path, Buffer.from(request.body, "hex"),
      request.method, { "Content-Type": request.contentType });
    if (remote && response.status === 201 && result.status === 409) {
      return t.skip("The remote server already has the fixed flow key");
    }
    assert.equal(result.status, response.status);
    assert.deepEqual(result.bytes, Buffer.from(response.body, "hex"));
    assert.equal(result.headers.get("cache-control")?.toLowerCase(), response.cacheControl);
    if (response.contentType) assert.equal(result.headers.get("content-type")?.toLowerCase(), response.contentType);
  }
});

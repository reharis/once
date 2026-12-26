import assert from "node:assert/strict";
import { after, test } from "node:test";
import worker, { type Env } from "../src/index.ts";
import { binary, create, expire, record, retrieve, row, start, type Database } from "./helpers.ts";

// These tests run the Worker in Node.js against the local D1 database. They
// make another operation commit exactly between the Worker's read and write.
const { db, stop } = await start();
after(stop);

const open = { limit: async () => ({ success: true }) };

function call(path: string, body: Uint8Array, between?: () => Promise<unknown>) {
  const DB = !between ? db : {
    batch: (statements: Parameters<Database["batch"]>[0]) => db.batch(statements),
    prepare(sql: string) {
      if (!sql.startsWith("SELECT")) return db.prepare(sql);
      return {
        bind: (key: string) => ({
          async first() {
            const found = await db.prepare(sql).bind(key).first();
            assert(found);
            await between();
            return found;
          },
        }),
      };
    },
  };
  const request = new Request("https://once.example" + path, {
    method: "POST", headers: { "Content-Type": binary }, body: Uint8Array.from(body),
  });
  return worker.fetch(request as never, { DB, CREATE_LIMIT: open, RETRIEVE_LIMIT: open } as unknown as Env);
}

async function fresh() {
  const r = record();
  assert.equal((await call(create, r.creation)).status, 201);
  return r;
}

// A new record at the same key, but with a different verifier and blob.
function replacement(r: ReturnType<typeof record>) {
  const next = record();
  return {
    creation: Buffer.concat([r.creation.subarray(0, 32), next.verifier, next.blob]),
    credentials: Buffer.concat([r.id, next.token]),
    blob: next.blob,
  };
}

test("a reader that consumes first wins", async () => {
  const r = await fresh();
  let first: Response | undefined;
  const second = await call(retrieve, r.credentials, async () => { first = await call(retrieve, r.credentials) as never; });
  assert.equal(first?.status, 200);
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), r.blob);
  assert.equal(second.status, 404);
});

test("a mismatch that reaches the threshold first defeats a correct reader", async () => {
  const r = await fresh();
  const result = await call(retrieve, r.credentials, async () => {
    for (let i = 0; i < 3; i++) await call(retrieve, r.wrong);
  });
  assert.equal(result.status, 404);
  assert.equal(await row(db, r.key), null);
});

test("expiry between the read and the write returns 404", async () => {
  for (const body of ["credentials", "wrong"] as const) {
    const r = await fresh();
    const result = await call(retrieve, r[body], () => expire(db, r.key));
    assert.equal(result.status, 404);
    assert.equal(await row(db, r.key), null);
  }
});

test("a mismatch does not lose an increment that commits first", async () => {
  const r = await fresh();
  await call(retrieve, r.wrong, () => call(retrieve, r.wrong));
  assert.equal((await row(db, r.key))?.failures, 2);
});

test("a stale request cannot change a newer record at the same key", async () => {
  for (const body of ["credentials", "wrong"] as const) {
    const r = await fresh();
    const next = replacement(r);
    const result = await call(retrieve, r[body], async () => {
      await call(retrieve, r.credentials);
      assert.equal((await call(create, next.creation)).status, 201);
    });
    assert.equal(result.status, 404);
    assert.equal((await row(db, r.key))?.failures, 0);
    const taken = await call(retrieve, next.credentials);
    assert.deepEqual(Buffer.from(await taken.arrayBuffer()), next.blob);
  }
});

test("a storage failure returns an empty 500 and logs no details", async t => {
  const log = t.mock.method(console, "error", () => {});
  const r = await fresh();
  const result = await call(retrieve, r.credentials, () => Promise.reject(new Error("private")));
  assert.equal(result.status, 500);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.equal(await result.text(), "");
  assert.deepEqual(log.mock.calls.map(c => c.arguments), [["Request failed"]]);
});

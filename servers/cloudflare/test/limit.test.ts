import assert from "node:assert/strict";
import { after, test } from "node:test";
import { create, record, retrieve, row, send, start } from "./helpers.ts";

const { origin, db, stop } = await start(2);
after(stop);

function from(ip: string) {
  return { "CF-Connecting-IP": ip };
}

test("limited requests change nothing, and other clients are not affected", async () => {
  const r = record();
  assert.equal((await send(origin, create, r.creation, from("192.0.2.1"))).status, 201);
  for (let i = 0; i < 2; i++) {
    assert.equal((await send(origin, retrieve, record().credentials, from("192.0.2.1"))).status, 404);
  }
  const limited = await send(origin, retrieve, r.wrong, from("192.0.2.1"));
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal((await row(db, r.key))?.failures, 0);
  assert.equal((await send(origin, retrieve, r.credentials, from("192.0.2.2"))).status, 200);
});

test("addresses in one IPv6 /64 share a limit", async () => {
  const codes: number[] = [];
  for (const ip of ["2001:db8::1", "2001:db8:0:0:9::2", "2001:db8:0:0:1:2:3:4", "2001:db8:0:1::1"]) {
    codes.push((await send(origin, create, record().creation, from(ip))).status);
  }
  assert.deepEqual(codes, [201, 201, 429, 201]);
});

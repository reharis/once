import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import cases from "../../../specs/vectors/v1/sdk-cases.json" with { type: "json" };
import flow from "../../../specs/vectors/v1/flow.json" with { type: "json" };
import {
  createClient, OnceApiError, OnceError, OnceLimitError, requiresPassphrase, seal, type CostLevel,
} from "../src/index.ts";

const { input, sealed, opened } = flow.unprotected;
const secret = { content: Buffer.from(input.content, "hex"), mimeType: input.mimeType };
const blob = Buffer.from(sealed.blob, "hex");

test("SDK origins and canonical links", async () => {
  for (const { input: origin, want } of cases.origins) {
    if (want === undefined) {
      assert.throws(() => createClient({ origin }), TypeError, origin);
      continue;
    }
    const client = createClient({ origin, fetch: async () => new Response(null, { status: 201 }) });
    const { link, token } = await client.create(secret);
    assert.equal(link, want + "/s#" + token, origin);
  }
});

test("SDK protection defaults", async () => {
  for (const { cost, passphrase, want } of cases.protection) {
    try {
      const { token } = await seal({ ...secret, cost: cost as CostLevel | undefined, passphrase });
      assert.equal(String(Buffer.from(token, "base64url")[1]), want);
      assert.equal(requiresPassphrase(token), want === "1");
    } catch (error) {
      if (!(error instanceof OnceError)) throw error;
      assert.equal(error.code, want);
    }
  }
});

type Scenario = typeof cases.transport[number];

function respond(res: ServerResponse, { reply, status }: Scenario) {
  res.setHeader("Content-Type", "application/octet-stream");
  res.statusCode = status ?? 200;
  switch (reply) {
    case "cancel-invalid":
    case "disconnect": return res.destroy();
    case "truncate":
      res.setHeader("Content-Length", blob.length);
      res.setHeader("Connection", "close");
      return res.end(blob.subarray(0, 3));
    case "over-default":
      res.setHeader("Content-Length", 1_048_577);
      res.setHeader("Connection", "close");
      return res.end();
    case "short": return res.end(blob.subarray(0, 3));
    case "false-gzip": res.setHeader("Content-Encoding", "gzip"); return res.end(blob);
    case "wrong-type": res.setHeader("Content-Type", "text/plain"); return res.end(blob);
    case "blob": return res.end(blob);
    case "chunked": res.write(blob.subarray(0, 10)); return res.end(blob.subarray(10));
    case "redirect": res.setHeader("Location", "/redirect"); return res.end();
    case "retry-after": res.setHeader("Retry-After", "0"); return res.end();
    case "empty": return res.end();
    default: assert.fail(reply);
  }
}

for (const scenario of cases.transport) {
  const { op, reply, status, limit, want } = scenario;
  test(`SDK ${op} ${reply} ${status ?? ""} → ${want}`, { timeout: 5000 }, async t => {
    const requests: unknown[] = [];
    const server = createServer(async (req, res) => {
      let length = 0;
      for await (const chunk of req) length += chunk.length;
      requests.push([req.method, req.url, length]);
      respond(res, scenario);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.close();
      server.closeAllConnections();
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const origin = "http://127.0.0.1:" + address.port;
    const client = createClient(limit === undefined ? { origin } : { origin, maxBlobBytes: limit });
    const cancel = reply === "cancel-invalid";
    const signal = cancel ? AbortSignal.abort() : AbortSignal.timeout(4000);
    let got: string;
    try {
      if (op === "create") {
        const result = await client.create(cancel ? { ...secret, mimeType: "bad" } : secret, { signal });
        assert.equal(result.link, origin + "/s#" + result.token);
        got = "created";
      } else {
        assert.equal(op, "retrieve");
        const result = await client.retrieve(cancel ? "bad" : sealed.token, undefined, { signal });
        assert.equal(result.mimeType, opened.mimeType);
        assert.equal(Buffer.from(result.content).toString("hex"), opened.content);
        got = "opened";
      }
    } catch (error) {
      if (error === signal.reason && cancel) got = "canceled";
      else if (error instanceof OnceApiError) got = error.status === null ? error.code : String(error.status);
      else if (error instanceof OnceLimitError) got = "limit";
      else if (error instanceof OnceError) got = error.code;
      else throw error;
    }
    if (status === 421) await delay(100); // A Fetch retry may arrive after rejection.
    assert.deepEqual(requests, cancel ? [] : [
      ["POST", "/api/v1/" + op, op === "create" ? 64 + blob.length : 64],
    ]);
    assert.equal(got, want);
  });
}

test("SDK limit configuration", () => {
  const origin = "https://example.org";
  for (const { bytes: maxBlobBytes, valid } of cases.limits) {
    const make = () => createClient({ origin, maxBlobBytes });
    if (valid) assert.doesNotThrow(make);
    else assert.throws(make, RangeError);
  }
});

test("Fetch fallback bounds unannounced bodies and handles opaque redirects", async () => {
  const origin = "https://example.com";
  for (const maxBlobBytes of [1.5, Infinity]) {
    assert.throws(() => createClient({ origin, maxBlobBytes }), RangeError);
  }
  const large = createClient({ origin, fetch: async () => new Response(new Uint8Array(1_048_577)) });
  await assert.rejects(large.retrieve(sealed.token), OnceLimitError);
  const opaque = createClient({ origin, fetch: async () => Response.error() });
  await assert.rejects(opaque.retrieve(sealed.token), { code: "outcome-unknown" });
});

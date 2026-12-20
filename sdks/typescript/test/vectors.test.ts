import assert from "node:assert/strict";
import { createCipheriv, createHash, hkdfSync, pbkdf2Sync } from "node:crypto";
import { test } from "node:test";
import derivations from "../../../specs/vectors/v1/derivation.json" with { type: "json" };
import envelopes from "../../../specs/vectors/v1/envelope.json" with { type: "json" };
import errors from "../../../specs/vectors/v1/errors.json" with { type: "json" };
import flow from "../../../specs/vectors/v1/flow.json" with { type: "json" };
import { createClient } from "../src/client.ts";
import { deriveAll, encodePassphrase, sha256 } from "../src/crypto.ts";
import { decodeEnvelope, encodeEnvelope, paddedSize } from "../src/envelope.ts";
import { OnceError, prepareRetrieval } from "../src/index.ts";
import { sealWith } from "../src/seal.ts";
import { assertCostLevel, decodeToken, encodeToken } from "../src/token.ts";

const bytes = (s: string) => Buffer.from(s, "hex");
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const code = (expected: string) => (e: unknown) => e instanceof OnceError && e.code === expected;
const hkdf = (input: Uint8Array, label: string) =>
  Buffer.from(hkdfSync("sha256", input, "", "once/v1/" + label, 32));
const hash = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

test("token and derivation vectors agree with node:crypto and the SDK", async () => {
  for (const v of derivations) {
    const { cost, passphrase } = v;
    assertCostLevel(cost);
    const key = bytes(v.key);
    const raw = Buffer.from([1, cost, ...key]);
    assert.equal(hex(raw), v.tokenBytes);
    assert.equal(raw.toString("base64url"), v.token);
    assert.equal(encodeToken({ key, cost }), v.token);
    const decoded = decodeToken(v.token);
    assert.equal(decoded.cost, cost);
    assert.equal(hex(decoded.key), v.key);

    assert.equal(v.iterations, cost === 0 ? 0 : 600_000);
    let ikm = key;
    let encoded;
    if (cost === 1) {
      assert.ok(passphrase);
      encoded = encodePassphrase(passphrase);
      const p = Buffer.from(passphrase.normalize("NFC"));
      assert.equal(hex(encoded), v.normalizedUtf8);
      assert.equal(hex(p), v.normalizedUtf8);
      const salt = hkdf(key, "passphrase/salt");
      const d = pbkdf2Sync(p, salt, 600_000, 32, "sha256");
      assert.equal(hex(salt), v.salt);
      assert.equal(hex(d), v.pbkdf2);
      ikm = Buffer.concat([key, d]);
    } else {
      assert.deepEqual([passphrase, v.normalizedUtf8, v.salt, v.pbkdf2], [null, null, null, null]);
    }
    assert.equal(hex(ikm), v.ikm);
    const id = hkdf(key, "id");
    const retrieval = hkdf(ikm, "retrieval");
    assert.equal(hex(id), v.secretId);
    assert.equal(hex(retrieval), v.retrievalToken);
    assert.equal(hex(hkdf(ikm, "encryption")), v.encryptionKey);
    assert.equal(hash(id), v.lookupKey);
    assert.equal(hash(retrieval), v.verifier);

    const derived = await deriveAll(decoded, encoded);
    assert.equal(hex(derived.secretId), v.secretId);
    assert.equal(hex(derived.retrievalToken), v.retrievalToken);
    assert.equal(hex(derived.encryptionKey), v.encryptionKey);
    assert.equal(hex(await sha256(derived.secretId)), v.lookupKey);
    assert.equal(hex(await sha256(derived.retrievalToken)), v.verifier);
  }
});

test("padding, envelope and classification vectors", () => {
  for (const v of envelopes.padding) {
    if (v.error) assert.throws(() => paddedSize(Number(v.n)), code(v.error));
    else assert.equal(String(paddedSize(Number(v.n))), v.padded);
  }
  for (const v of envelopes.roundTrip) {
    assert.equal(hex(encodeEnvelope(bytes(v.content), v.mimeType)), v.envelope);
  }
  for (const v of [...envelopes.roundTrip, ...envelopes.decode]) {
    const opened = decodeEnvelope(bytes(v.envelope));
    assert.equal(hex(opened.content), v.content);
    assert.equal(opened.mimeType, v.classified);
  }
  for (const v of envelopes.malformed) {
    assert.throws(() => decodeEnvelope(bytes(v.envelope)), code(v.error));
  }
});

function gcm(key: Buffer, nonce: Buffer, aad: Buffer, plaintext: string) {
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(bytes(plaintext)), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { ciphertext: hex(ciphertext), tag: hex(tag), blob: hex(nonce) + hex(ciphertext) + hex(tag) };
}

test("writer failures and reader error precedence", async () => {
  const key = bytes(flow.input.key);
  const nonce = bytes(flow.input.nonce);
  for (const v of errors.writer) {
    const { cost, mimeType, passphrase } = v;
    assertCostLevel(cost);
    const options = { cost, mimeType, passphrase, content: new Uint8Array() };
    await assert.rejects(sealWith(options, key, nonce), code(v.error));
  }
  let requests = 0;
  const client = createClient({
    origin: flow.origin,
    fetch: async () => {
      requests++;
      return new Response(null, { status: 404 });
    },
  });
  for (const v of errors.beforeRetrieval) {
    const p = v.passphrase;
    const passphrase = Array.isArray(p) ? String.fromCharCode(...p) : p ?? undefined;
    await assert.rejects(client.retrieve(v.token, passphrase), code(v.error));
  }
  assert.equal(requests, 0);
  for (const v of errors.afterRetrieval) {
    if (v.envelope) {
      const raw = Buffer.from(v.token, "base64url");
      const aes = hkdf(raw.subarray(2), "encryption");
      assert.equal(gcm(aes, nonce, raw.subarray(0, 2), v.envelope).blob, v.blob);
    }
    const reader = await prepareRetrieval(v.token);
    await assert.rejects(reader.open(bytes(v.blob)), code(v.error));
  }
});

test("fixed seal and create, retrieve, then unavailable", async t => {
  const { input, sealed, exchanges, origin } = flow;
  const { cost, passphrase, mimeType } = input;
  assertCostLevel(cost);
  assert.ok(passphrase);
  const key = bytes(input.key);
  const nonce = bytes(input.nonce);
  const options = { cost, passphrase, mimeType, content: bytes(input.content) };
  const v = derivations.find(d => d.token === sealed.token && d.passphrase === passphrase);
  assert.ok(v);
  assert.equal(flow.link, origin + "/s#" + sealed.token);
  assert.equal(flow.aad, hex(Buffer.from([1, cost])));
  assert.equal(flow.envelope, hex(encodeEnvelope(options.content, mimeType)));
  assert.deepEqual(gcm(bytes(v.encryptionKey), nonce, bytes(flow.aad), flow.envelope), {
    ciphertext: flow.ciphertext, tag: flow.tag, blob: sealed.blob,
  });
  const result = await sealWith(options, key, nonce);
  assert.equal(result.token, sealed.token);
  assert.equal(hex(result.blob), sealed.blob);
  assert.equal(hex(result.lookupKey), sealed.lookupKey);
  assert.equal(hex(result.verifier), sealed.verifier);

  const random = [key, nonce];
  t.mock.method(crypto, "getRandomValues", (target: Uint8Array) => {
    const next = random.shift();
    assert.equal(next?.length, target.length);
    target.set(next!);
    return target;
  });
  let index = 0;
  const client = createClient({
    origin,
    fetch: async (url, init) => {
      const { request, response } = exchanges[index++]!;
      const actual = new Request(url, init);
      assert.equal(actual.url, origin + request.path);
      assert.equal(actual.method, request.method);
      assert.equal(actual.headers.get("content-type"), request.contentType);
      assert.equal(hex(new Uint8Array(await actual.arrayBuffer())), request.body);
      const headers = new Headers({ "Cache-Control": response.cacheControl });
      if (response.contentType) headers.set("Content-Type", response.contentType);
      return new Response(bytes(response.body), { status: response.status, headers });
    },
  });
  assert.deepEqual(exchanges.map(e => e.response.status), [201, 200, 404]);
  assert.equal(exchanges[1]!.response.body, sealed.blob);
  const { token, link } = await client.create(options);
  assert.equal(token, sealed.token);
  assert.equal(link, flow.link);
  const opened = await client.retrieve(token, passphrase);
  assert.deepEqual({ content: hex(opened.content), mimeType: opened.mimeType }, flow.opened);
  await assert.rejects(client.retrieve(token, passphrase), { name: "OnceApiError", status: 404 });
  assert.equal(index, exchanges.length);
});

test("fixed seal and open without a passphrase", async () => {
  const { input, sealed, opened } = flow.unprotected;
  const key = bytes(input.key);
  const nonce = bytes(input.nonce);
  assert.equal(input.cost, 0);
  const independent = gcm(hkdf(key, "encryption"), nonce, Buffer.from([1, 0]), flow.envelope);
  assert.equal(independent.blob, sealed.blob);
  assert.equal(hash(hkdf(key, "id")), sealed.lookupKey);
  assert.equal(hash(hkdf(key, "retrieval")), sealed.verifier);

  const content = bytes(input.content);
  const result = await sealWith({ content, mimeType: input.mimeType }, key, nonce);
  assert.equal(result.token, sealed.token);
  assert.equal(hex(result.blob), sealed.blob);
  assert.equal(hex(result.lookupKey), sealed.lookupKey);
  assert.equal(hex(result.verifier), sealed.verifier);
  const reader = await prepareRetrieval(sealed.token);
  const actual = await reader.open(bytes(sealed.blob));
  assert.deepEqual({ content: hex(actual.content), mimeType: actual.mimeType }, opened);
});

import assert from "node:assert/strict";
import { createDecipheriv, createHash, hkdfSync, pbkdf2Sync } from "node:crypto";
import { test } from "node:test";
import { encrypt } from "../src/crypto.ts";
import { decodeEnvelope, encodeEnvelope, paddedSize } from "../src/envelope.ts";
import { OnceError, prepareRetrieval, requiresPassphrase, seal } from "../src/index.ts";
import type { OnceErrorCode } from "../src/index.ts";
import { sealWith } from "../src/seal.ts";

const utf8 = (s: string) => new TextEncoder().encode(s);
const code = (c: OnceErrorCode) => (e: unknown) => e instanceof OnceError && e.code === c;
const KEY = Uint8Array.from({ length: 32 }, (_, i) => i);
const NONCE = new Uint8Array(12).fill(9);
const tokenOf = (...head: number[]) => Buffer.from([...head, ...KEY]).toString("base64url");

test("padded size matches the spec table", () => {
  const table: [number, number][] = [
    [0, 256], [255, 256], [256, 256], [257, 272], [272, 272], [273, 288], [511, 512],
    [512, 512], [513, 544], [1023, 1024], [1024, 1024], [1025, 1088], [65535, 65536],
    [65536, 65536], [65537, 67584], [68182605824, 68182605824],
  ];
  for (const [n, want] of table) assert.equal(paddedSize(n), want, String(n));
  for (const n of [-1, 68182605825, 68719476704, 68719476705]) {
    assert.throws(() => paddedSize(n), code("oversized-payload"));
  }
});

for (const passphrase of [undefined, " Cafe\u0301 🔑 "]) {
  const label = passphrase === undefined ? "cost 0" : "cost 1";

  test(`round trip, ${label}`, async () => {
    const content = utf8("\uFEFF hello\r\n\0");
    const sealed = await seal({ content, mimeType: "Text/Plain", passphrase });
    assert.equal(requiresPassphrase(sealed.token), passphrase !== undefined);
    // Composed and decomposed forms must give the same key.
    const r = await prepareRetrieval(sealed.token, passphrase?.normalize("NFC"));
    assert.deepEqual(new Uint8Array(createHash("sha256").update(r.secretId).digest()), sealed.lookupKey);
    assert.deepEqual(new Uint8Array(createHash("sha256").update(r.retrievalToken).digest()), sealed.verifier);
    assert.deepEqual(await r.open(sealed.blob), { content, mimeType: "text/plain" });
  });

  test(`output agrees with node:crypto, ${label}`, async () => {
    const sealed = await sealWith({ content: utf8("hi"), mimeType: "text/plain", passphrase }, KEY, NONCE);
    const hkdf = (ikm: Uint8Array, info: string) => Buffer.from(hkdfSync("sha256", ikm, "", info, 32));
    const cost = passphrase === undefined ? 0 : 1;
    const ikm = passphrase === undefined ? KEY : Buffer.concat([
      KEY,
      pbkdf2Sync(passphrase.normalize("NFC"), hkdf(KEY, "once/v1/passphrase/salt"), 600_000, 32, "sha256"),
    ]);
    const hash = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
    assert.equal(sealed.token, tokenOf(1, cost));
    assert.equal(Buffer.from(sealed.lookupKey).toString("hex"), hash(hkdf(KEY, "once/v1/id")));
    assert.equal(Buffer.from(sealed.verifier).toString("hex"), hash(hkdf(ikm, "once/v1/retrieval")));
    assert.equal(sealed.blob.length, 284);
    const d = createDecipheriv("aes-256-gcm", hkdf(ikm, "once/v1/encryption"), sealed.blob.subarray(0, 12));
    d.setAAD(Uint8Array.of(1, cost));
    d.setAuthTag(sealed.blob.subarray(-16));
    const plain = Buffer.concat([d.update(sealed.blob.subarray(12, -16)), d.final()]);
    const want = Buffer.alloc(256);
    want.set(Buffer.from("0014" + "0000000000000002" + "000a", "hex"));
    want.write("text/plainhi", 12);
    assert.deepEqual(plain, want);
  });
}

test("token errors, in order", async () => {
  const good = tokenOf(1, 0);
  // 46 characters carry 4 spare bits, so a changed last character can be noncanonical.
  const noncanonical = good.slice(0, -1) + String.fromCharCode(good.charCodeAt(45) + 1);
  for (const t of ["", good.slice(1), good + "=", good + "\n", " " + good.slice(1), noncanonical, tokenOf(0, 9)]) {
    await assert.rejects(prepareRetrieval(t), code("invalid-token"), JSON.stringify(t));
  }
  await assert.rejects(prepareRetrieval(tokenOf(2, 9)), code("unsupported-version"));
  await assert.rejects(prepareRetrieval(tokenOf(1, 2), "\0"), code("unsupported-cost-level"));
});

test("passphrase rules", async () => {
  const bad = [undefined, "", "a\0b", "\uD800", "x\uDC00", "a".repeat(1025), "é".repeat(513)];
  for (const p of bad) {
    await assert.rejects(prepareRetrieval(tokenOf(1, 1), p), code("invalid-passphrase"));
    await assert.rejects(
      seal({ content: KEY, mimeType: "text/plain", passphrase: p, cost: 1 }),
      code("invalid-passphrase"),
    );
  }
  await prepareRetrieval(tokenOf(1, 1), "\uFFFD");
  await prepareRetrieval(tokenOf(1, 1), "e\u0301".repeat(512)); // 1,024 bytes after NFC
  await prepareRetrieval(tokenOf(1, 0), "ignored");
  await assert.rejects(
    seal({ content: KEY, mimeType: "text/plain", passphrase: "x", cost: 0 }),
    code("unexpected-passphrase"),
  );
});

test("writer MIME rules", () => {
  const long = "a".repeat(127);
  encodeEnvelope(KEY, `${long}/${long}`);
  for (const m of ["", "text", "text/", "a/b/c", "text/plain; charset=utf-8", "text/plain\n", "-a/b", `${long}a/b`, "té/x"]) {
    assert.throws(() => encodeEnvelope(KEY, m), code("invalid-mime-type"), m);
  }
});

test("content classification", () => {
  const type = (c: Uint8Array, m: string) => decodeEnvelope(encodeEnvelope(c, m)).mimeType;
  assert.equal(type(new Uint8Array(0), "text/plain"), "text/plain");
  assert.equal(type(Uint8Array.of(0xff), "text/plain"), "application/octet-stream");
  assert.equal(type(utf8("<b>"), "text/html"), "application/octet-stream");
});

test("envelope validation", () => {
  const raw = (h: number, n: bigint, m: number, rest: Uint8Array) => {
    const b = Buffer.alloc(12 + rest.length);
    b.writeUInt16BE(h); b.writeBigUInt64BE(n, 2); b.writeUInt16BE(m, 10); b.set(rest, 12);
    return new Uint8Array(b);
  };
  // Uppercase type, two extension bytes, nonzero padding, no minimum size.
  assert.deepEqual(decodeEnvelope(raw(22, 2n, 10, utf8("TEXT/PLAINxxhi!"))), {
    content: utf8("hi"), mimeType: "text/plain",
  });
  const bad = [
    new Uint8Array(0), new Uint8Array(1), new Uint8Array(2),
    raw(9, 0n, 0, utf8("a/b")),
    raw(14, 0n, 3, utf8("a/b")),
    raw(13, 0n, 4, utf8("a/bc")),
    raw(13, 0n, 3, utf8("a;b")),
    raw(13, 0n, 3, Uint8Array.of(0xe1, 0x2f, 0x62)),
    raw(13, 2n, 3, utf8("a/bc")),
    raw(13, 2n ** 64n - 1n, 3, utf8("a/bc")),
    raw(13, 2n ** 32n, 3, utf8("a/bc")),
  ];
  for (const b of bad) assert.throws(() => decodeEnvelope(b), code("malformed-envelope"));
});

test("blob authentication comes before envelope validation", async () => {
  const sealed = await seal({ content: KEY, mimeType: "application/octet-stream" });
  const r = await prepareRetrieval(sealed.token);
  for (const i of [0, 12, sealed.blob.length - 1]) {
    const blob = sealed.blob.slice();
    blob[i]! ^= 1;
    await assert.rejects(r.open(blob), code("authentication-failure"));
  }
  for (const n of [0, 27, 28]) {
    await assert.rejects(r.open(sealed.blob.slice(0, n)), code("authentication-failure"));
  }
  // An authentic but empty plaintext is malformed, not unauthenticated.
  const key = Buffer.from(hkdfSync("sha256", KEY, "", "once/v1/encryption", 32));
  const empty = await encrypt(key, NONCE, 0, new Uint8Array(0));
  assert.equal(empty.length, 28);
  await assert.rejects((await prepareRetrieval(tokenOf(1, 0))).open(empty), code("malformed-envelope"));
});

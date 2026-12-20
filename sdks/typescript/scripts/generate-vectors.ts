import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { deriveAll, encodePassphrase, encrypt, sha256 } from "../src/crypto.ts";
import { encodeEnvelope, paddedSize } from "../src/envelope.ts";
import { sealWith } from "../src/seal.ts";
import { associatedData, encodeToken, iterationsFor, type CostLevel } from "../src/token.ts";

const directory = new URL("../../../specs/vectors/v1/", import.meta.url);
const check = process.argv.includes("--check");
if (!check) mkdirSync(directory, { recursive: true });

function emit(name: string, data: unknown) {
  const file = new URL(name, directory);
  const json = JSON.stringify(data, null, 2) + "\n";
  if (!check) writeFileSync(file, json);
  else if (readFileSync(file, "utf8") !== json) throw new Error("Stale vectors in " + name);
}

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const bytes = (s: string) => Buffer.from(s, "hex");
const key = Uint8Array.from({ length: 32 }, (_, i) => i);
const nonce = Uint8Array.from({ length: 12 }, (_, i) => 0xa0 + i);
const binary = "application/octet-stream";
const text = "text/plain";

// The SDK keeps these intermediate values private.
async function stretch(password: Uint8Array, iterations: number) {
  const { subtle } = crypto;
  const input = await subtle.importKey("raw", key, "HKDF", false, ["deriveBits"]);
  const info = new TextEncoder().encode("once/v1/passphrase/salt");
  const salt = await subtle.deriveBits({
    name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info,
  }, input, 256);
  const p = await subtle.importKey("raw", new Uint8Array(password), "PBKDF2", false, ["deriveBits"]);
  const d = await subtle.deriveBits({
    name: "PBKDF2", hash: "SHA-256", salt, iterations,
  }, p, 256);
  return { salt: hex(new Uint8Array(salt)), pbkdf2: hex(new Uint8Array(d)) };
}

async function derivation(passphrase?: string) {
  const cost: CostLevel = passphrase === undefined ? 0 : 1;
  const iterations = iterationsFor(cost);
  const p = cost === 0 ? undefined : encodePassphrase(passphrase);
  const extra = p ? await stretch(p, iterations) : { salt: null, pbkdf2: null };
  const derived = await deriveAll({ key, cost }, p);
  return {
    key: hex(key), cost, passphrase: passphrase ?? null, iterations,
    normalizedUtf8: p ? hex(p) : null, ...extra, ikm: hex(key) + (extra.pbkdf2 ?? ""),
    secretId: hex(derived.secretId), retrievalToken: hex(derived.retrievalToken),
    encryptionKey: hex(derived.encryptionKey), lookupKey: hex(await sha256(derived.secretId)),
    verifier: hex(await sha256(derived.retrievalToken)),
    tokenBytes: hex(associatedData(cost)) + hex(key), token: encodeToken({ key, cost }),
  };
}

const plain = await derivation();
const protectedCase = await derivation(" Cafe\u0301 🔑\t");
emit("derivation.json", [
  plain, protectedCase, await derivation(" Café 🔑\t"), await derivation(" \t\n"),
  // Some libraries insert U+034F into long runs of combining marks. NFC does not.
  await derivation("e" + "\u0301".repeat(40) + "\u0327"),
]);

const content = hex(Buffer.from("\uFEFF hello\r\n\0"));
const mimeType = "Text/Plain";
function envelope(content: string, mimeType: string, classified: string) {
  return { content, mimeType, envelope: hex(encodeEnvelope(bytes(content), mimeType)), classified };
}

const sizes = [
  0, 255, 256, 257, 272, 273, 511, 512, 513, 1023, 1024, 1025, 65535, 65536, 65537,
  68182605824,
];
emit("envelope.json", {
  padding: [
    ...sizes.map(n => ({ n: String(n), padded: String(paddedSize(n)) })),
    ...[-1, 68182605825, 68719476704, 68719476705].map(n => ({
      n: String(n), error: "oversized-payload",
    })),
  ],
  roundTrip: [
    envelope(content, mimeType, text), envelope("", text, text),
    envelope("ff", text, binary), envelope("3c623e", "TEXT/HTML", binary),
    envelope("00".repeat(221), binary, binary),
  ],
  decode: [
    {
      envelope: "00160000000000000002000a544558542f504c41494edead6869ff01",
      mimeType: "TEXT/PLAIN", extensions: "dead", content: "6869", padding: "ff01", classified: text,
    },
    {
      envelope: "000d00000000000000010003412f4261",
      mimeType: "A/B", extensions: "", content: "61", padding: "", classified: binary,
    },
  ],
  malformed: [
    "", "00", "000900000000000000000000", "000e00000000000000000003612f62",
    "000d00000000000000000004612f6263", "000d00000000000000000003613b62",
    "000d00000000000000020003612f6263", "000dffffffffffffffff0003612f6263",
  ].map(envelope => ({ envelope, error: "malformed-envelope" })),
});

const tokenOf = (version: number, cost: number) =>
  Buffer.from([version, cost, ...key]).toString("base64url");
const malformed = await encrypt(bytes(plain.encryptionKey), nonce, 0, Uint8Array.of(0));
const damaged = malformed.slice();
damaged[damaged.length - 1]! ^= 1;
emit("errors.json", {
  writer: [
    { cost: 0, passphrase: "", mimeType: text, error: "unexpected-passphrase" },
    { cost: 0, mimeType: "text/plain; charset=utf-8", error: "invalid-mime-type" },
    { cost: 0, mimeType: "-a/b", error: "invalid-mime-type" },
  ],
  beforeRetrieval: [
    ...[
      plain.token.slice(1), plain.token + "=", " " + plain.token.slice(1),
      tokenOf(2, 9).slice(0, -1) + "x", tokenOf(0, 9),
    ].map(token => ({ token, passphrase: "\0", error: "invalid-token" })),
    { token: tokenOf(2, 9), passphrase: "\0", error: "unsupported-version" },
    { token: tokenOf(1, 9), passphrase: "\0", error: "unsupported-cost-level" },
    ...[null, "", "a\0b", [0xd800], [120, 0xdc00], "é".repeat(513)].map(passphrase => ({
      token: protectedCase.token, passphrase, error: "invalid-passphrase",
    })),
  ],
  afterRetrieval: [
    { token: plain.token, blob: "00".repeat(27), error: "authentication-failure" },
    { token: plain.token, blob: hex(damaged), error: "authentication-failure" },
    { token: plain.token, blob: hex(malformed), envelope: "00", error: "malformed-envelope" },
  ],
});

const { cost, passphrase, secretId, retrievalToken } = protectedCase;
const options = { cost, passphrase: passphrase!, content: bytes(content), mimeType };
const sealed = await sealWith(options, key, nonce);
const blob = hex(sealed.blob);
const lookupKey = hex(sealed.lookupKey);
const verifier = hex(sealed.verifier);
const retrieve = {
  method: "POST", path: "/api/v1/retrieve", contentType: binary, body: secretId + retrievalToken,
};
const cacheControl = "no-store";
const open = await sealWith({ content: options.content, mimeType }, key, nonce);
emit("flow.json", {
  origin: "https://once.example", link: "https://once.example/s#" + sealed.token,
  input: { key: hex(key), nonce: hex(nonce), cost, passphrase, mimeType, content },
  envelope: hex(encodeEnvelope(options.content, mimeType)), aad: hex(associatedData(cost)),
  ciphertext: blob.slice(24, -32), tag: blob.slice(-32),
  sealed: { token: sealed.token, lookupKey, verifier, blob },
  exchanges: [
    {
      request: {
        method: "POST", path: "/api/v1/create", contentType: binary, body: lookupKey + verifier + blob,
      },
      response: { status: 201, cacheControl, body: "" },
    },
    { request: retrieve, response: { status: 200, cacheControl, contentType: binary, body: blob } },
    { request: retrieve, response: { status: 404, cacheControl, body: "" } },
  ],
  opened: { content, mimeType: text },
  unprotected: {
    input: { key: hex(key), nonce: hex(nonce), cost: 0, passphrase: null, mimeType, content },
    sealed: {
      token: open.token, lookupKey: hex(open.lookupKey), verifier: hex(open.verifier),
      blob: hex(open.blob),
    },
    opened: { content, mimeType: text },
  },
});

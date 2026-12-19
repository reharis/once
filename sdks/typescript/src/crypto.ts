import { OnceError } from "./errors.ts";
import { associatedData, iterationsFor, type Token } from "./token.ts";

export const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const MAX_PASSPHRASE_BYTES = 1024;

export interface Derived {
  readonly secretId: Uint8Array;
  readonly retrievalToken: Uint8Array;
  readonly encryptionKey: Uint8Array;
}

// TypeScript 5.7 and later make Uint8Array generic over its buffer, and Web
// Crypto types exclude shared buffers. This keeps the public types simple.
const source = (bytes: Uint8Array): BufferSource => bytes as unknown as BufferSource;

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", source(bytes)));
}

/** Validates a passphrase and returns its NFC form as UTF-8. */
export function encodePassphrase(passphrase: string | undefined): Uint8Array {
  if (typeof passphrase !== "string") {
    throw new OnceError("invalid-passphrase", "A passphrase is required");
  }
  // With the u flag, this class matches only unpaired surrogates.
  if (/[\uD800-\uDFFF]/u.test(passphrase)) {
    throw new OnceError("invalid-passphrase", "Passphrase is not well-formed Unicode");
  }
  if (passphrase.includes("\0")) {
    throw new OnceError("invalid-passphrase", "Passphrase must not contain U+0000");
  }
  const bytes = new TextEncoder().encode(passphrase.normalize("NFC"));
  if (bytes.length < 1 || bytes.length > MAX_PASSPHRASE_BYTES) {
    throw new OnceError("invalid-passphrase", "Passphrase must be 1 to 1,024 UTF-8 bytes");
  }
  return bytes;
}

/** `passphrase` is the output of encodePassphrase, or undefined at cost level 0. */
export async function deriveAll(
  { key, cost }: Token,
  passphrase: Uint8Array | undefined,
): Promise<Derived> {
  let ikm = key;
  if (cost !== 0) {
    if (passphrase === undefined) throw new TypeError("Missing encoded passphrase");
    const salt = await hkdf(key, "once/v1/passphrase/salt");
    const stretched = await pbkdf2(passphrase, salt, iterationsFor(cost));
    ikm = new Uint8Array(key.length + stretched.length);
    ikm.set(key);
    ikm.set(stretched, key.length);
  }
  const [secretId, retrievalToken, encryptionKey] = await Promise.all([
    hkdf(key, "once/v1/id"),
    hkdf(ikm, "once/v1/retrieval"),
    hkdf(ikm, "once/v1/encryption"),
  ]);
  return { secretId, retrievalToken, encryptionKey };
}

export async function encrypt(
  encryptionKey: Uint8Array,
  nonce: Uint8Array,
  cost: Token["cost"],
  envelope: Uint8Array,
): Promise<Uint8Array> {
  const key = await importKey(encryptionKey, "AES-GCM", "encrypt");
  const sealed = await crypto.subtle.encrypt(gcm(nonce, cost), key, source(envelope));
  const blob = new Uint8Array(nonce.length + sealed.byteLength);
  blob.set(nonce);
  blob.set(new Uint8Array(sealed), nonce.length);
  return blob;
}

export async function decrypt(
  encryptionKey: Uint8Array,
  cost: Token["cost"],
  blob: Uint8Array,
): Promise<Uint8Array> {
  if (blob.length < NONCE_BYTES + TAG_BYTES) throw authenticationFailure();
  const key = await importKey(encryptionKey, "AES-GCM", "decrypt");
  const params = gcm(blob.subarray(0, NONCE_BYTES), cost);
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt(params, key, source(blob.subarray(NONCE_BYTES))),
    );
  } catch (error) {
    if (error instanceof DOMException && error.name === "OperationError") {
      throw authenticationFailure();
    }
    throw error;
  }
}

function gcm(nonce: Uint8Array, cost: Token["cost"]): AesGcmParams {
  return {
    name: "AES-GCM",
    iv: source(nonce),
    additionalData: source(associatedData(cost)),
    tagLength: TAG_BYTES * 8,
  };
}

async function hkdf(input: Uint8Array, label: string): Promise<Uint8Array> {
  const key = await importKey(input, "HKDF", "deriveBits");
  const params = {
    name: "HKDF",
    hash: "SHA-256",
    salt: new Uint8Array(0),
    info: new TextEncoder().encode(label),
  };
  return new Uint8Array(await crypto.subtle.deriveBits(params, key, 256));
}

async function pbkdf2(
  passphrase: Uint8Array,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  const key = await importKey(passphrase, "PBKDF2", "deriveBits");
  const params = { name: "PBKDF2", hash: "SHA-256", salt: source(salt), iterations };
  return new Uint8Array(await crypto.subtle.deriveBits(params, key, 256));
}

function importKey(bytes: Uint8Array, algorithm: string, usage: KeyUsage): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", source(bytes), algorithm, false, [usage]);
}

function authenticationFailure(): OnceError {
  return new OnceError("authentication-failure", "Blob authentication failed");
}

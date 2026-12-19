import { deriveAll, encodePassphrase, encrypt, NONCE_BYTES, sha256 } from "./crypto.ts";
import { encodeEnvelope } from "./envelope.ts";
import { OnceError } from "./errors.ts";
import { assertCostLevel, encodeToken, KEY_BYTES, type CostLevel } from "./token.ts";

export interface SealOptions {
  readonly content: Uint8Array;
  /** Base MIME type without parameters, such as `text/plain`. */
  readonly mimeType: string;
  readonly passphrase?: string | undefined;
  /** Defaults to 1 when a passphrase is given, and to 0 when it is not. */
  readonly cost?: CostLevel | undefined;
}

export interface SealedSecret {
  /** Link token. It contains the key: share it, but never send it to the API. */
  readonly token: string;
  /** SHA-256 of the secret ID, for the creation request. */
  readonly lookupKey: Uint8Array;
  /** SHA-256 of the retrieval token, for the creation request. */
  readonly verifier: Uint8Array;
  readonly blob: Uint8Array;
}

/** Encrypts content under a fresh random key. */
export function seal(options: SealOptions): Promise<SealedSecret> {
  return sealWith(
    options,
    crypto.getRandomValues(new Uint8Array(KEY_BYTES)),
    crypto.getRandomValues(new Uint8Array(NONCE_BYTES)),
  );
}

/**
 * Internal. Takes fixed randomness so that test vectors are reproducible.
 * Do not export it from the package: reuse of a key and nonce breaks AES-GCM.
 */
export async function sealWith(
  options: SealOptions,
  key: Uint8Array,
  nonce: Uint8Array,
): Promise<SealedSecret> {
  const { content, mimeType, passphrase } = options;
  const cost: number = options.cost ?? (passphrase === undefined ? 0 : 1);
  assertCostLevel(cost);
  if (cost === 0 && passphrase !== undefined) {
    throw new OnceError("unexpected-passphrase", "Cost level 0 does not use a passphrase");
  }
  const encodedPassphrase = cost === 0 ? undefined : encodePassphrase(passphrase);
  const envelope = encodeEnvelope(content, mimeType);

  const token = { cost, key };
  const derived = await deriveAll(token, encodedPassphrase);
  const [blob, lookupKey, verifier] = await Promise.all([
    encrypt(derived.encryptionKey, nonce, cost, envelope),
    sha256(derived.secretId),
    sha256(derived.retrievalToken),
  ]);
  return { token: encodeToken(token), lookupKey, verifier, blob };
}

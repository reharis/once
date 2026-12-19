import { decrypt, deriveAll, encodePassphrase } from "./crypto.ts";
import { decodeEnvelope, type OpenedContent } from "./envelope.ts";
import { decodeToken } from "./token.ts";

export interface Retrieval {
  /** Raw secret ID, for the retrieval request body. */
  readonly secretId: Uint8Array;
  /** Raw retrieval token, for the retrieval request body. */
  readonly retrievalToken: Uint8Array;
  /** Authenticates and decodes the blob that the API returned. */
  open(blob: Uint8Array): Promise<OpenedContent>;
}

/** Validates a token locally and tells whether it needs a passphrase. */
export function requiresPassphrase(token: string): boolean {
  return decodeToken(token).cost !== 0;
}

/**
 * Derives the credentials that retrieve a secret. Retrieval consumes the
 * secret, so this reports all token and passphrase format errors first.
 * A passphrase is ignored when the token does not need one.
 */
export async function prepareRetrieval(token: string, passphrase?: string): Promise<Retrieval> {
  const decoded = decodeToken(token);
  const encodedPassphrase = decoded.cost === 0 ? undefined : encodePassphrase(passphrase);
  const { secretId, retrievalToken, encryptionKey } = await deriveAll(decoded, encodedPassphrase);
  return {
    secretId,
    retrievalToken,
    open: async (blob) => decodeEnvelope(await decrypt(encryptionKey, decoded.cost, blob)),
  };
}

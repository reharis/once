import { serviceOrigin } from "./origin.ts";
import { post } from "./transport.ts";
import type { OpenedContent } from "./envelope.ts";
import { prepareRetrieval } from "./open.ts";
import { seal, type SealOptions } from "./seal.ts";

export interface ClientOptions {
  readonly origin: string;
  /** Maximum retrieval size in blob bytes. Defaults to 1 MiB. */
  readonly maxBlobBytes?: number;
  /** Overrides the default transport, including raw HTTP on Node. */
  readonly fetch?: typeof globalThis.fetch | undefined;
}

export interface RequestOptions {
  /** Before dispatch, abort rejects with the signal reason. During transport the outcome is unknown. */
  readonly signal?: AbortSignal | undefined;
}

/** Both values contain the link key. Share either one, but keep both out of logs. */
export interface CreatedSecret {
  readonly token: string;
  /** The service origin, then `/s#`, then the token. */
  readonly link: string;
}

export interface Client {
  create(options: SealOptions, request?: RequestOptions): Promise<CreatedSecret>;
  retrieve(token: string, passphrase?: string, request?: RequestOptions): Promise<OpenedContent>;
}

export function createClient(options: ClientOptions): Client {
  const origin = serviceOrigin(options.origin);
  const limit = options.maxBlobBytes ?? 1_048_576;
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError("Invalid blob limit");
  const send = options.fetch;

  return {
    async create(options, { signal } = {}) {
      signal?.throwIfAborted();
      const { token, lookupKey, verifier, blob } = await seal(options);
      const body = new Uint8Array(64 + blob.length);
      body.set(lookupKey);
      body.set(verifier, 32);
      body.set(blob, 64);
      await post(origin, "create", body.buffer, signal, limit, send);
      return { token, link: `${origin}/s#${token}` };
    },

    async retrieve(token, passphrase, { signal } = {}) {
      signal?.throwIfAborted();
      const { secretId, retrievalToken, open } = await prepareRetrieval(token, passphrase);
      const body = new Uint8Array(64);
      body.set(secretId);
      body.set(retrievalToken, 32);
      return open(await post(origin, "retrieve", body.buffer, signal, limit, send));
    },
  };
}

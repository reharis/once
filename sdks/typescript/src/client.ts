import { OnceApiError } from "./api-error.ts";
import type { OpenedContent } from "./envelope.ts";
import { prepareRetrieval } from "./open.ts";
import { seal, type SealOptions } from "./seal.ts";

export interface ClientOptions {
  readonly origin: string;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

export interface RequestOptions {
  /** Before fetch, abort rejects with the signal reason. During transport the outcome is unknown. */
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

function serviceOrigin(value: string): string {
  // Reject paths and empty delimiters before URL normalization can hide them.
  const https = /^https:\/\/[^\s\\/?#@]+\/?$/i;
  const local = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/i;
  if (typeof value === "string" && (https.test(value) || local.test(value))) {
    try {
      return new URL(value).origin;
    } catch {
      // URL errors can include the supplied value.
    }
  }
  throw new TypeError("Invalid Once service origin");
}

export function createClient(options: ClientOptions): Client {
  const origin = serviceOrigin(options.origin);
  const send = options.fetch ?? globalThis.fetch;

  async function post(
    operation: "create" | "retrieve",
    body: ArrayBuffer,
    signal: AbortSignal | undefined,
  ): Promise<Uint8Array> {
    signal?.throwIfAborted();
    let response: Response;
    try {
      response = await send.call(globalThis, `${origin}/api/v1/${operation}`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body,
        signal: signal ?? null,
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
      });
      if (operation === "retrieve" && response.status === 200) {
        return new Uint8Array(await response.arrayBuffer());
      }
    } catch (cause) {
      throw new OnceApiError(null, { cause });
    }
    void response.body?.cancel().catch(() => {});
    // The 201 status alone confirms creation, so a broken body does not matter.
    if (operation === "create" && response.status === 201) return new Uint8Array(0);
    throw new OnceApiError(response);
  }

  return {
    async create(options, { signal } = {}) {
      signal?.throwIfAborted();
      const { token, lookupKey, verifier, blob } = await seal(options);
      const body = new Uint8Array(64 + blob.length);
      body.set(lookupKey);
      body.set(verifier, 32);
      body.set(blob, 64);
      await post("create", body.buffer, signal);
      return { token, link: `${origin}/s#${token}` };
    },

    async retrieve(token, passphrase, { signal } = {}) {
      signal?.throwIfAborted();
      const { secretId, retrievalToken, open } = await prepareRetrieval(token, passphrase);
      const body = new Uint8Array(64);
      body.set(secretId);
      body.set(retrievalToken, 32);
      return open(await post("retrieve", body.buffer, signal));
    },
  };
}

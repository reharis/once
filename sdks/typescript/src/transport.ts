import { OnceApiError } from "./api-error.ts";

export class OnceLimitError extends Error {
  override readonly name = "OnceLimitError";
  constructor() {
    super("Retrieval exceeds the local blob size limit");
  }
}

interface Reply {
  status: number;
  headers: Headers;
  chunks: AsyncIterable<Uint8Array>;
  close(): void;
}

// Use HTTP/1 directly where available. Fetch can decode a mislabeled blob,
// hide redirect statuses and send another POST on a 421.
function rawPost(
  request: typeof import("node:http").request, url: string, body: ArrayBuffer,
  signal: AbortSignal | undefined,
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: "POST", agent: false, signal,
      headers: { "Content-Type": "application/octet-stream", "Content-Length": body.byteLength },
    }, res => {
      const headers = new Headers();
      for (const name of ["content-length", "retry-after"]) {
        const value = res.headers[name];
        if (value !== undefined) headers.set(name, String(value));
      }
      resolve({ status: res.statusCode!, headers, chunks: res, close: () => res.destroy() });
    });
    req.on("error", reject);
    req.end(new Uint8Array(body));
  });
}

async function fetchPost(
  send: typeof fetch, url: string, body: ArrayBuffer, signal: AbortSignal | undefined,
): Promise<Reply> {
  const response = await send.call(globalThis, url, {
    method: "POST", headers: { "Content-Type": "application/octet-stream" }, body,
    signal: signal ?? null, redirect: "manual", credentials: "omit", cache: "no-store",
    referrerPolicy: "no-referrer",
  });
  async function* chunks() {
    const reader = response.body?.getReader();
    if (!reader) return;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return;
        yield value;
      }
    } finally {
      reader.releaseLock();
    }
  }
  return {
    status: response.status, headers: response.headers, chunks: chunks(),
    close() { void response.body?.cancel().catch(() => {}); },
  };
}

async function readBlob(reply: Reply, limit: number): Promise<Uint8Array> {
  if (Number(reply.headers.get("content-length")) > limit) throw new OnceLimitError();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of reply.chunks) {
    length += chunk.length;
    if (length > limit) throw new OnceLimitError();
    chunks.push(chunk);
  }
  const blob = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    blob.set(chunk, offset);
    offset += chunk.length;
  }
  return blob;
}

export async function post(
  origin: string, operation: "create" | "retrieve", body: ArrayBuffer,
  signal: AbortSignal | undefined, limit: number, send: typeof fetch | undefined,
): Promise<Uint8Array> {
  signal?.throwIfAborted();
  const url = origin + "/api/v1/" + operation;
  let reply: Reply | undefined;
  try {
    const request = !send && globalThis.process?.getBuiltinModule?.(
      url.startsWith("https:") ? "node:https" : "node:http",
    )?.request;
    reply = request ? await rawPost(request, url, body, signal)
      : await fetchPost(send ?? globalThis.fetch, url, body, signal);
    if (operation === "create" && reply.status === 201) return new Uint8Array(0);
    if (operation === "retrieve" && reply.status === 200) return await readBlob(reply, limit);
    throw new OnceApiError(reply.status === 0 ? null : reply);
  } catch (cause) {
    if (cause instanceof OnceApiError || cause instanceof OnceLimitError) throw cause;
    throw new OnceApiError(null, { cause });
  } finally {
    reply?.close();
  }
}

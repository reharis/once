import { OnceError } from "./errors.ts";

const MAX_ENVELOPE_BYTES = 68_719_476_704; // 2^36 - 32, the AES-GCM limit
const MIN_ENVELOPE_BYTES = 256;
const MIME_OFFSET = 12;
const FIXED_HEADER_BYTES = 10; // the N and M fields

const MIME_PART = "[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}";
const MIME_TYPE = new RegExp(`^${MIME_PART}/${MIME_PART}$`);

export type ContentType = "text/plain" | "application/octet-stream";

export interface OpenedContent {
  /** The original content bytes, unchanged. */
  readonly content: Uint8Array;
  /** `text/plain` only when the content is also valid UTF-8. */
  readonly mimeType: ContentType;
}

export function paddedSize(n: number): number {
  if (!Number.isSafeInteger(n) || n < 0 || n > MAX_ENVELOPE_BYTES) throw oversized();
  const x = Math.max(n, MIN_ENVELOPE_BYTES);
  // Plain numbers, not 32-bit shifts: sizes can exceed 2^32.
  const e = x.toString(2).length - 1;
  const s = e.toString(2).length;
  const q = 2 ** (e - s);
  const target = Math.ceil(x / q) * q;
  if (target > MAX_ENVELOPE_BYTES) throw oversized();
  return target;
}

export function encodeEnvelope(content: Uint8Array, mimeType: string): Uint8Array {
  if (typeof mimeType !== "string" || !MIME_TYPE.test(mimeType)) {
    throw new OnceError("invalid-mime-type", "MIME type must be type/subtype without parameters");
  }
  const mime = new TextEncoder().encode(mimeType.toLowerCase());
  const headerLength = FIXED_HEADER_BYTES + mime.length;
  const contentStart = 2 + headerLength;

  const envelope = new Uint8Array(paddedSize(contentStart + content.length));
  const view = new DataView(envelope.buffer);
  view.setUint16(0, headerLength);
  view.setBigUint64(2, BigInt(content.length));
  view.setUint16(10, mime.length);
  envelope.set(mime, MIME_OFFSET);
  envelope.set(content, contentStart);
  return envelope;
}

/** Call only with authenticated plaintext. */
export function decodeEnvelope(envelope: Uint8Array): OpenedContent {
  const view = new DataView(envelope.buffer, envelope.byteOffset, envelope.byteLength);
  if (envelope.length < 2) throw malformed();
  const headerLength = view.getUint16(0);
  if (headerLength < FIXED_HEADER_BYTES || headerLength > envelope.length - 2) throw malformed();

  const contentLength = view.getBigUint64(2);
  const mimeLength = view.getUint16(10);
  if (mimeLength > headerLength - FIXED_HEADER_BYTES) throw malformed();

  // Non-ASCII bytes never decode to characters that MIME_TYPE accepts.
  const mime = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    envelope.subarray(MIME_OFFSET, MIME_OFFSET + mimeLength),
  );
  if (!MIME_TYPE.test(mime)) throw malformed();

  const start = 2 + headerLength;
  if (contentLength > BigInt(envelope.length - start)) throw malformed();
  const content = envelope.slice(start, start + Number(contentLength));

  const isText = mime.toLowerCase() === "text/plain" && isUtf8(content);
  return { content, mimeType: isText ? "text/plain" : "application/octet-stream" };
}

function isUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch (error) {
    if (error instanceof TypeError) return false;
    throw error;
  }
}

function oversized(): OnceError {
  return new OnceError("oversized-payload", "Padded envelope exceeds the AES-GCM limit");
}

function malformed(): OnceError {
  return new OnceError("malformed-envelope", "Decrypted envelope is malformed");
}

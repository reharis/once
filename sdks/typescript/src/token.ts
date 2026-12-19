import { OnceError } from "./errors.ts";

export const VERSION = 0x01;
export const KEY_BYTES = 32;

/** PBKDF2 iterations for each cost level. Level 0 uses no passphrase. */
const ITERATIONS = { 0: 0, 1: 600_000 } as const;

export type CostLevel = keyof typeof ITERATIONS;

export interface Token {
  readonly cost: CostLevel;
  /** Random link key K. Keep it out of API requests and logs. */
  readonly key: Uint8Array;
}

export function iterationsFor(cost: CostLevel): number {
  return ITERATIONS[cost];
}

export function assertCostLevel(cost: number): asserts cost is CostLevel {
  if (cost !== 0 && cost !== 1) {
    throw new OnceError("unsupported-cost-level", "Unsupported cost level");
  }
}

/** AES-GCM associated data: the first two decoded token bytes. */
export function associatedData(cost: CostLevel): Uint8Array {
  return Uint8Array.of(VERSION, cost);
}

export function encodeToken({ cost, key }: Token): string {
  const bytes = new Uint8Array(2 + KEY_BYTES);
  bytes.set(associatedData(cost));
  bytes.set(key, 2);
  return toBase64url(bytes);
}

export function decodeToken(token: string): Token {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{46}$/.test(token)) {
    throw new OnceError("invalid-token", "Token must be 46 base64url characters");
  }
  const bytes = fromBase64url(token);
  // Rejects noncanonical trailing bits.
  if (bytes.length !== 2 + KEY_BYTES || toBase64url(bytes) !== token) {
    throw new OnceError("invalid-token", "Token encoding is not canonical");
  }
  const version = bytes[0]!;
  const cost = bytes[1]!;
  if (version === 0) {
    throw new OnceError("invalid-token", "Token version 0 is reserved");
  }
  if (version !== VERSION) {
    throw new OnceError("unsupported-version", "Unsupported token version");
  }
  assertCostLevel(cost);
  return { cost, key: bytes.slice(2) };
}

function toBase64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function fromBase64url(text: string): Uint8Array {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

import { createHash, timingSafeEqual } from "node:crypto";

interface Entry {
  verifier: Buffer;
  blob: Buffer;
  failures: number;
  expiresAt: number;
}

function hash(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest();
}

export function createStore(threshold: number, lifetimeMs = Infinity, now = Date.now) {
  if (!Number.isSafeInteger(threshold) || threshold < 1) throw new RangeError("Invalid threshold");
  if (lifetimeMs !== Infinity && (!Number.isSafeInteger(lifetimeMs) || lifetimeMs < 1)) {
    throw new RangeError("Invalid lifetime");
  }

  const records = new Map<string, Entry>();
  function purge() {
    const time = now();
    for (const [key, entry] of records) {
      if (time >= entry.expiresAt) records.delete(key);
    }
  }

  const timer = lifetimeMs === Infinity ? undefined : setInterval(purge, 1000).unref();
  return {
    stop() {
      clearInterval(timer);
    },

    create(lookup: Buffer, verifier: Buffer, blob: Buffer, ttlMs = lifetimeMs) {
      const key = lookup.toString("hex");
      if (records.has(key)) return false;
      records.set(key, { verifier, blob, failures: 0, expiresAt: now() + ttlMs });
      return true;
    },

    retrieve(id: Buffer, token: Buffer) {
      const key = hash(id).toString("hex");
      const candidate = hash(token);
      const entry = records.get(key);
      if (!entry) return;
      if (now() >= entry.expiresAt) {
        records.delete(key);
        return;
      }
      if (!timingSafeEqual(candidate, entry.verifier)) {
        if (++entry.failures >= threshold) records.delete(key);
        return;
      }
      records.delete(key);
      return entry.blob;
    },
  };
}

export type Store = ReturnType<typeof createStore>;

import { constants } from "node:buffer";
import { buildServer } from "./server.ts";
import { createStore } from "./store.ts";

function positive(name: string, fallback: number, max = Number.MAX_SAFE_INTEGER) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(value) || value > max) {
    throw new Error(`Invalid ${name}`);
  }
  return value;
}

const host = process.env.ONCE_HOST ?? "127.0.0.1";
const port = positive("ONCE_PORT", 8080, 65535);
const threshold = positive("ONCE_THRESHOLD", 3);
const lifetime = positive("ONCE_LIFETIME_MS", Infinity, Number.MAX_SAFE_INTEGER - Date.now());
const maxBlobBytes = positive("ONCE_MAX_BLOB_BYTES", 1048576, constants.MAX_LENGTH - 64);

const store = createStore(threshold, lifetime);
const server = buildServer(store, { maxBlobBytes });
server.listen(port, host);

function shutdown() {
  store.stop();
  server.close();
  setTimeout(() => server.closeAllConnections(), 5000).unref();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

import { constants } from "node:buffer";
import { isIP } from "node:net";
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
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
if (!isIP(host) && (host.length > 253 || /^[\d.]+$/.test(host) ||
    !host.split(".").every(part => label.test(part)))) throw new Error("Invalid ONCE_HOST");

const port = positive("ONCE_PORT", 8080, 65535);
const threshold = positive("ONCE_THRESHOLD", 3);
const lifetime = positive("ONCE_LIFETIME_MS", Infinity, Number.MAX_SAFE_INTEGER - Date.now());
const maxBlobBytes = positive("ONCE_MAX_BLOB_BYTES", 1048576, constants.MAX_LENGTH - 64);
const origins = process.env.ONCE_CORS_ORIGINS?.split(",") ?? [];
for (const origin of origins) {
  if (origins.length === 1 && origin === "*") break;
  if (!/^https?:\/\//.test(origin) || !URL.canParse(origin) || new URL(origin).origin !== origin) {
    throw new Error("Invalid ONCE_CORS_ORIGINS");
  }
}

const store = createStore(threshold, lifetime);
const server = buildServer(store, { maxBlobBytes, origins });
server.listen(port, host);

function shutdown() {
  store.stop();
  server.close();
  setTimeout(() => server.closeAllConnections(), 5000).unref();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

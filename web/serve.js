// Local demo only. Use the same origin for static files and the reference API.
import { createServer } from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { extname } from "node:path";
import { buildServer } from "../servers/node/src/server.ts";
import { createStore } from "../servers/node/src/store.ts";

const types = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".txt": "text/plain",
};

export function demo(now = Date.now) {
  const files = new Map(readdirSync("dist").map(name => ["/" + name, readFileSync("dist/" + name)]));
  const store = createStore(3, 604800000, now);
  const api = buildServer(store, {
    maxBlobBytes: 1048576,
    creationLifetimes: new Map([3600, 86400, 259200, 604800].map(s => [String(s), s * 1000])),
  });
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'");
    const path = req.url.split("?")[0];
    if (path.startsWith("/api/")) return api.emit("request", req, res);
    const key = path === "/" ? "/index.html" : files.has(path + ".html") ? path + ".html" : path;
    if (!files.has(key)) return res.writeHead(404).end();
    res.setHeader("Content-Type", types[extname(key)]);
    res.end(files.get(key));
  });
  server.on("close", store.stop);
  return server;
}

if (import.meta.main) {
  demo().listen(Number(process.env.PORT ?? 3000), "127.0.0.1", function () {
    console.log("Once demo at http://127.0.0.1:" + this.address().port);
  });
}

# Once web interface

This app is for `once.reharis.com`. The [MIT license excludes the Once
artwork and web page copy](../README.md#license). To self-host, follow the
[Worker guide](../servers/cloudflare/README.md) and create your own pages.

Use Node.js 26. Run `npm ci` and `npm start` here. Open
http://127.0.0.1:3000. Set `PORT` to change the port.
Run `npm test` with Google Chrome installed. Use `ONCE_WRANGLER_PORT=8787 npm test`
to run the browser tests against a local Worker on port 8787. The tests
create and consume sample records. The clock tests always use the local demo.

This local demo uses the in-memory reference API. It loses secrets on exit,
has no rate limit and deletes a secret after three wrong attempts.
Use test data only. Links work only on the same device.

The web interface supports plain text only, up to 16 KiB before encryption.
The browser learns the content type only after retrieval. Revealing a non-text
secret consumes the link and shows an unsupported content message.

## Expiration

The web app sends `POST /api/expiring/create` with the same binary body,
media type and responses as [API v1 create](../specs/api/v1.md#4-create).
The required `Once-TTL` header accepts only `3600`, `86400`, `259200` or
`604800` seconds. Missing or invalid values return 400. The server sets
a fixed deadline at creation. The web app never retries through a v1-only
server that could silently ignore a shorter lifetime.

The local demo and Worker also support `POST /api/v1/create` with a fixed
seven-day lifetime. Both endpoints use `POST /api/v1/retrieve`. The standalone
Node reference server has its own deployment settings and serves only v1.

## Static build for once.reharis.com

Run `npm run build`. Serve `dist/` over HTTPS with `index.html` at `/`. Map `/s`,
`/security`, `/privacy`, `/terms` and `/contact` to the corresponding HTML files
without redirecting. The reveal page has its own noindex directive. Route `/api/*` to a production API on the same origin.
Use the response headers in [serve.js](serve.js). Disable proxy retries,
request body logging and buffering to disk. Keep third-party scripts off
both pages. Scripts can read the link key and plaintext.

The app waits for an explicit reveal and never retries a POST itself.
See the [browser transport limits](../specs/vectors/v1/sdk-transport.md#browser-checks).

## Before public launch

Update the FAQ, privacy notice and terms for the actual service, including
expiry, failed attempts, hosting, access logs and contact email retention.
Check both contact inboxes and make the documentation repository public.

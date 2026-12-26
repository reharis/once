# Once web interface

Use Node.js 26. Run `npm ci` and `npm start` here. Open
http://127.0.0.1:3000. Set `PORT` to change the port.
Run `npm test` with Google Chrome installed.

This local demo uses the in-memory reference API. It loses secrets on exit,
has no expiry or rate limit and deletes a secret after three wrong attempts.
Use test data only. Links work only on the same device.

The web interface supports plain text only, up to 1,000 KiB before encryption.
The browser learns the content type only after retrieval. Revealing a non-text
secret consumes the link and shows an unsupported content message.

## Static build

Run `npm run build`. Serve `dist/` over HTTPS with `index.html` at `/`. Map `/s`,
`/security`, `/privacy`, `/terms` and `/contact` to the corresponding HTML files
without redirecting. The reveal page has its own noindex directive. Route `/api/v1/*` to a production API on the same origin.
Use the response headers in [serve.js](serve.js). Disable proxy retries,
request body logging and buffering to disk. Keep third-party scripts off
both pages. Scripts can read the link key and plaintext.

The app waits for an explicit reveal and never retries a POST itself.
See the [browser transport limits](../specs/vectors/v1/sdk-transport.md#browser-checks).

## Before public launch

Update the FAQ, privacy notice and terms for the actual service, including
expiry, failed attempts, hosting, access logs and contact email retention.
Check both contact inboxes and make the documentation repository public.

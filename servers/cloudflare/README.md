# Once on Cloudflare

One Worker serves the web app and [API v1](../../specs/api/v1.md) on the same
origin. Records are in one D1 database. The configuration is
[wrangler.jsonc](../../wrangler.jsonc) in the repository root.

| Path | Handler |
| --- | --- |
| `POST /api/v1/create` | API v1. Records expire after 7 days |
| `POST /api/v1/retrieve` | API v1 |
| `POST /api/expiring/create` | Same as create, with a required `Once-TTL` header |
| All other paths | Static files from `web/dist`, for example `/s` |

`Once-TTL` is the lifetime in seconds. It must be exactly `3600`, `86400`,
`259200` or `604800`. Any other value returns 400. This endpoint is an
extension and is not part of API v1.

## Deploy

Use Node.js 26 and a Cloudflare account. Run these commands in the repository root.

1. Run `npm run build`. It installs the tools and builds the web app.
2. Run `npx --prefix servers/cloudflare wrangler login`.
3. Create the database one time:
   `npx --prefix servers/cloudflare wrangler d1 create once --update-config false`.
   Add `--location` to select a region.
4. Run `npm run deploy`. It applies new migrations, then deploys the Worker.
5. In the Cloudflare dashboard, open the Worker and add your custom domain.
6. Turn on **Always Use HTTPS** for the zone. Do not turn on body logging,
   response caching or automatic retries for `/api/*`.

Wrangler finds the database by the name `once`, so the configuration has no
database ID. Wrangler can write the ID to `wrangler.jsonc` on deploy. Do not
commit that change to a public copy.

To update, get the new code, then do steps 1 and 4 again.

## Never restore the database

D1 Time Travel keeps the database history for 7 days on the free plan and 30
days on the paid plan. You cannot turn it off. Deleted ciphertext and hashes
stay in this history until the period ends.

Do not run `wrangler d1 time-travel restore`. Do not import a D1 export. A
restore can make a used secret available again and can undo failed attempts.
API v1 does not permit this. If the database is damaged, create a new empty
database, change `database_name`, and deploy again. All pending links stop
working.

## Settings

| Setting | Default | Location |
| --- | --- | --- |
| Create requests for each client | 10 in 60 seconds | `CREATE_LIMIT` in `wrangler.jsonc` |
| Retrieve requests for each client | 30 in 60 seconds | `RETRIEVE_LIMIT` in `wrangler.jsonc` |
| Purge schedule | Every 5 minutes | `triggers` in `wrangler.jsonc` |
| Failed attempts that destroy a record | 3 | `FAILURE_THRESHOLD` in `src/index.ts` |
| Largest blob | 1,048,576 bytes | `MAX_BLOB_BYTES` in `src/index.ts` |

The rate-limit period must be 10 or 60 seconds. A client is one IPv4 address
or one IPv6 /64 network. Cloudflare counts separately in each location, so
the limits are approximate. Each `namespace_id` must be unique in your account.

Keep `MAX_BLOB_BYTES` below 1.4 million. D1 limits a row to 2,000,000 bytes,
and base64 storage adds one third.

## Capacity on the free plan

- The Worker handles 100,000 requests each day. Static files do not count.
- D1 allows 100,000 row writes each day. A creation or a deletion also
  writes index rows.
- One database holds 500 MB. This is about 350 blobs of the maximum size.

Rate limits apply to each client, not to the whole service. Many clients
can fill the database until records expire. When D1 rejects a request, the
API returns 500. Monitor the database size. For a public service, reduce
`MAX_BLOB_BYTES` or add Cloudflare rules if necessary.

## Behavior

- D1 stores the lookup key, verifier, ciphertext, failure count and expiry
  time. It never receives the raw credentials, and the Worker never logs them.
- The Worker compares verifiers in constant time. Each write then checks the
  verifier and the expiry again in D1. Only one request can receive a blob.
- The D1 clock controls expiry. An expired record is unavailable
  immediately, before the purge deletes it. Until then, a creation with the
  same key returns 409.
- Each purge deletes at most 1,000 records.
- Workers Logs are off. A failed request writes only a fixed message.
- There are no CORS headers. The web app uses the same origin.

## Test

Run `npm ci`, then `npm run typecheck` and `npm test` in this directory. The
tests use a local `workerd` process and a temporary D1 database. They do not
connect to your account. They also run the
[shared conformance suite](../node/test/conformance.test.ts).

`npm run check` builds the Worker and does not deploy it. Build the web app first.

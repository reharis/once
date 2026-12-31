# Once on Cloudflare

The [configuration in this directory](wrangler.jsonc) deploys the
[API](../../specs/api/v1.md) and uses D1 for storage. It includes no web
pages. The root configuration and root deployment scripts publish the
site for `once.reharis.com`. Do not use them for self-hosting.

| Path | Handler |
| --- | --- |
| `POST /api/v1/create` | API v1. Records expire after 7 days |
| `POST /api/v1/retrieve` | API v1 |
| `POST /api/expiring/create` | Same as create, with a required `Once-TTL` header |
| All other paths | 404, including `/` and `/s` |

`Once-TTL` is the lifetime in seconds. It must be exactly `3600`, `86400`,
`259200` or `604800`. Any other value returns 400. This endpoint is an
extension and is not part of API v1.

## Deploy

Use Node.js 26 and a Cloudflare account. Start in the repository root.

```sh
cd servers/cloudflare
npm ci
npm run check
npx wrangler login
```

Check that the Worker and database name `once-api` and the rate limit
namespace IDs are available in your account. If needed, edit
[`wrangler.jsonc`](wrangler.jsonc) and use the new database name below.

Create the database once.

```sh
npx wrangler d1 create once-api --update-config false
```

Copy the returned ID into the `DB` entry in `d1_databases` as
`"database_id": "<your ID>"`. Keep this change local. Then apply the
migrations and deploy from `servers/cloudflare`.

```sh
npm run migrate
npm run deploy
```

Use the Worker's HTTPS origin in your SDK. For a custom domain, add it to
the Worker in the Cloudflare dashboard and turn on **Always Use HTTPS**
for the zone. Disable body logging, response caching and automatic retries
for `/api/*`.

For updates, pull the new code and run `npm ci`, `npm run check`,
`npm run migrate` and `npm run deploy` in `servers/cloudflare`.

## Add your own web pages

SDK clients can exchange tokens directly. To make browser links work,
create your own pages, text and artwork. The [MIT license](../../README.md#license)
excludes the Once logo and web page copy.

For example, put your static files in `servers/cloudflare/site/`. Include
`index.html` for creation and `s.html` for retrieval. Add this top-level
property to the local `wrangler.jsonc` and run `npm run check` and
`npm run deploy` again.

```jsonc
"assets": {
  "directory": "./site",
  "html_handling": "auto-trailing-slash",
  "run_worker_first": ["/api/*"]
},
```

The [TypeScript SDK](../../sdks/typescript/README.md) creates links of the
form `/s#<token>`. Read the token from the URL fragment in the browser.
Wait for the recipient to select **Reveal** before calling `retrieve`.
A successful call consumes the secret. Keep third-party scripts off both
pages because they can read secrets.

## Never restore the database

D1 Time Travel keeps the database history for 7 days on the free plan and 30
days on the paid plan. You cannot turn it off. Deleted ciphertext and hashes
stay in this history until the period ends.

Do not run `wrangler d1 time-travel restore`. Do not import a D1 export. A
restore can make a used secret available again and can undo failed attempts.
API v1 does not permit this. If the database is damaged, create a new empty
database, update `database_name` and `database_id`, and deploy again. All pending links stop
working.

## Settings

| Setting | Default | Location |
| --- | --- | --- |
| Create requests for each client | 10 in 60 seconds | `CREATE_LIMIT` in `wrangler.jsonc` |
| Retrieve requests for each client | 30 in 60 seconds | `RETRIEVE_LIMIT` in `wrangler.jsonc` |
| Purge schedule | Every 5 minutes | `triggers` in `wrangler.jsonc` |
| Failed attempts that destroy a record | 3 | `FAILURE_THRESHOLD` in `src/index.ts` |
| Largest blob | 17,436 bytes | `MAX_BLOB_BYTES` in `src/index.ts` |

The rate-limit period must be 10 or 60 seconds. A client is one IPv4 address
or one IPv6 /64 network. Cloudflare counts separately in each location, so
the limits are approximate. Each `namespace_id` must be unique in your account.

Keep `MAX_BLOB_BYTES` below 1.4 million. D1 limits a row to 2,000,000 bytes,
and base64 storage adds one third.

## Capacity on the free plan

- The Worker handles 100,000 requests each day. Static files do not count.
- D1 allows 100,000 row writes each day. A creation or a deletion also
  writes index rows.
- One database holds 500 MB. Each maximum-size blob uses 23,248 bytes after base64 encoding, plus record and index overhead.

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
- There are no CORS headers. Serve browser pages on the API origin.

## Test

Run `npm ci`, then `npm run typecheck` and `npm test` in this directory. The
tests use a local `workerd` process and a temporary D1 database. They do not
connect to your account. They also run the
[shared conformance suite](../node/test/conformance.test.ts).

`npm run check` builds the Worker and does not deploy it.

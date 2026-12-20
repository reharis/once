# Once reference server

This single-process server demonstrates [API v1](../../specs/api/v1.md).
Use it for tests only. It keeps all records in memory and loses them on exit.
There is no rate limit or total memory limit. Deleted keys can be used again.
Deletion does not erase bytes from memory immediately.

The server speaks plain HTTP. For real traffic, put TLS in front of it.
Disable body logging, capture and disk buffering at every proxy. Disable
automatic retries for both operations.

## Run

Use Node.js 26. In this directory, run `npm start`. The server needs no
runtime packages. To check the code, run `npm ci`, then `npm run typecheck`
and `npm test`.

## Settings

These defaults apply to this example. Set positive decimal integers for
numeric settings. Leave optional settings unset to disable them.

| Variable | Default | Meaning |
| --- | --- | --- |
| ONCE_HOST | 127.0.0.1 | IP address or host name |
| ONCE_PORT | 8080 | TCP port, 1 to 65535 |
| ONCE_THRESHOLD | 3 | Mismatches that destroy a record |
| ONCE_LIFETIME_MS | No expiry | Milliseconds from creation |
| ONCE_MAX_BLOB_BYTES | 1048576 | Blob limit in bytes, excluding the 64-byte prefix |
| ONCE_CORS_ORIGINS | Off | Comma-separated exact HTTP or HTTPS origins without spaces or trailing slashes, or `*` |

The server checks expiry on retrieval and removes expired records every
second. Until removal, a duplicate creation returns 409.

## Test another implementation

Use an isolated test service. The tests create and consume records. Set the
actual failure threshold. Allow at least 284 blob bytes and enough time
and requests to complete each case.

```sh
ONCE_ORIGIN=https://once.example ONCE_THRESHOLD=3 node --test test/conformance.test.ts
```

Use an origin without a trailing slash. With no settings, the tests start
a local server. Only the flow vector uses a fixed key. If that key already
exists on the remote service, the test skips the remaining exchanges.
Tests that need control of the clock, network or server settings run
separately in `test/server.test.ts` against a local server.

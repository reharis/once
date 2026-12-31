# Once

Once shares a secret that can be retrieved one time. The writer encrypts the
secret on their device and shares a link. The server stores only an encrypted
blob and two hashes. It never receives the link key, the passphrase or the
content type.

Use it at [once.reharis.com](https://once.reharis.com).

**Status:** protocol v1 and API v1 are stable and frozen. The SDKs are at
0.x, so their function names and types can still change.

## Self-host on Cloudflare

Follow the [Cloudflare deployment guide](servers/cloudflare/README.md) to run
the API with one Worker and one D1 database. Use an SDK to create and
retrieve secrets directly.

For browser links, create your own web page, logo and text. Serve your
reveal page at `/s` on the same origin as the API. The web app in
[`web/`](web/README.md) and the root deployment are for `once.reharis.com`.
See [License](#license) for the asset exclusions.

Never restore a secrets database into service. A restore could revive a
used link or undo failed attempts.

## Link expiration

The web app offers 1 hour, 1 day, 3 days and 7 days. Seven days is the
default and maximum. The server starts the clock at creation. The first
successful retrieval ends access immediately.

The web app uses a [separate create endpoint](web/README.md#expiration)
for this feature. The Cloudflare server accepts unmodified v1 SDKs with
a seven-day lifetime. The link format and retrieval API are unchanged.

## Contents

| Path | Purpose |
| --- | --- |
| [specs/protocol/v1.md](specs/protocol/v1.md) | Client protocol: token, key derivation, encryption and decoding |
| [specs/api/v1.md](specs/api/v1.md) | Server API: create and retrieve |
| [specs/sdk/v1.md](specs/sdk/v1.md) | Shared SDK behavior, defaults and errors |
| [specs/vectors/v1](specs/vectors/v1/README.md) | Test vectors for implementations in any language |
| [sdks/typescript](sdks/typescript) | `@reharis/once-sdk` for browsers, Node.js, Deno and Bun |
| [sdks/go](sdks/go) | Go SDK for client protocol v1 and API v1 |
| [web](web) | Browser interface for `once.reharis.com` and local demo |
| [servers/cloudflare](servers/cloudflare) | Cloudflare Worker, D1 migrations and self-hosting guide |
| [servers/node](servers/node) | In-memory Node.js reference server and API conformance tests |
| [RELEASING.md](RELEASING.md) | SDK versions, tags and release steps |

## Install an SDK

```sh
npm install @reharis/once-sdk
go get github.com/reharis/once/sdks/go
```

See the [TypeScript SDK](sdks/typescript/README.md) and [Go SDK](sdks/go/README.md)
for usage, limits and transport details.

## What a deployment decides

The specs define the data format and the one-time retrieval rules. They do not
define how a service is hosted or who can reach it. Each deployment decides:

- **CORS.** Once has no CORS policy. Browsers send a preflight `OPTIONS`
  request before a cross-origin call to this API. A deployment that permits
  other origins must answer it and send the CORS headers. A web app on the
  same origin as the API needs no CORS.
- **Access and network.** Authentication, proxies, TLS setup and regions.
- **Limits.** Blob size, rate limits, failure threshold and expiration.
- **Storage.** Any storage that can meet the atomic retrieval rules.

## License

The code and documentation use the [MIT license](LICENSE). **The MIT
license does not cover the Once logo, site icons, social preview image
or web page copy.** Create your own pages with your own text and artwork
for your service.

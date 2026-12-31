# Once TypeScript SDK

Create and retrieve encrypted one-time secrets with
[Once](https://github.com/reharis/once). The SDK encrypts on your side. The
server never receives the link key, the passphrase or the content type.

```sh
npm install @reharis/once-sdk
```

It has no dependencies. It works in browsers, Node.js 22 or later, Deno and
Bun.

## Use

```ts
import { createClient } from "@reharis/once-sdk";

const once = createClient({ origin: "https://once.example" });

const { token, link } = await once.create({
  content: new TextEncoder().encode("hello"),
  mimeType: "text/plain",
  passphrase: "optional",
});

// This consumes the secret.
const { content, mimeType } = await once.retrieve(token, "optional");
```

Set `origin` to your Once server. See the
[self-hosting guide](https://github.com/reharis/once/tree/main/servers/cloudflare#readme).

`link` is the origin, then `/s#`, then the token. Share the link or the token.
`retrieve` takes the token. Both contain the key, so keep them out of logs.

To use your own transport, call `seal` and `prepareRetrieval`. They do the
cryptography and make no requests.

## Errors

- `OnceApiError`: the server did not return the expected success status. A
  `status` of 404 means that the secret is unavailable or the credentials
  are wrong.
- `OnceError`: a local check or decryption failed. Read `code`.
- `OnceLimitError`: the retrieved data is larger than `maxBlobBytes`. The
  default is 1 MiB. This error can consume the only copy, so set the limit
  before retrieval.

The SDK never retries. If a request fails without a complete response, the
operation may still have succeeded. A repeated wrong passphrase can destroy
the secret.

## Browsers

Browsers and callers that supply `fetch` use Fetch, which can hide redirects
and send a request again after HTTP 421. In Node.js, when no `fetch` option is
supplied and the built-in HTTP request API is available, the client uses
`node:http` or `node:https` directly and dispatches the request once. See the
[browser limitations](https://github.com/reharis/once/blob/main/specs/vectors/v1/sdk-transport.md#browser-checks).
Once servers send no CORS headers by default. Serve your page from the same
origin as the API.

## More

- [SDK contract](https://github.com/reharis/once/blob/main/specs/sdk/v1.md)
- [Client protocol](https://github.com/reharis/once/blob/main/specs/protocol/v1.md)
- [Changelog](https://github.com/reharis/once/blob/main/sdks/typescript/CHANGELOG.md)

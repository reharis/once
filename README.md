# Once

Once shares a secret that can be retrieved one time. The writer encrypts the
secret on their device and shares a link. The server stores only an encrypted
blob and two hashes. It never receives the link key, the passphrase or the
content type.

**Status: draft.** Protocol v1 is not frozen and the SDK is not published.

## Contents

| Path | Purpose |
| --- | --- |
| [specs/protocol/v1.md](specs/protocol/v1.md) | Client protocol: token, key derivation, encryption and decoding |
| [specs/api/v1.md](specs/api/v1.md) | Server API: create and retrieve |
| [specs/vectors/v1](specs/vectors/v1/README.md) | Test vectors for implementations in any language |
| [sdks/typescript](sdks/typescript) | `@reharis/once-sdk` for browsers, Node.js, Deno and Bun |
| [servers/node](servers/node) | In-memory Node.js reference server and API conformance tests |
| [decisions.md](decisions.md) | Agreed decisions |

## TypeScript SDK

```ts
import { createClient } from "@reharis/once-sdk";

const once = createClient({ origin: "https://once.example" });

const { token } = await once.create({
  content: new TextEncoder().encode("hello"),
  mimeType: "text/plain",
  passphrase: "optional",
});

// This consumes the secret.
const { content, mimeType } = await once.retrieve(token, "optional");
```

The share link is the deployment origin, then `/s#`, then the token. The
application builds and reads the link. The SDK does not.

To use your own transport, call `seal` and `prepareRetrieval` directly. They
do the cryptography and make no requests.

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

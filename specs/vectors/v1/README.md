# Once v1 test vectors

Use these examples with the [client protocol](../../protocol/v1.md) and
[server API](../../api/v1.md). All keys and nonces are public test data.
Never use them for real secrets.

Files are UTF-8 JSON. Byte strings use lowercase hex, with `""` for zero
bytes. Tokens, links, MIME types, HTTP fields and valid Unicode passphrases
are literal strings. A null passphrase means absent. Arrays in a passphrase
field contain decimal UTF-16 code units for malformed Unicode. Preserve
unpaired surrogates until validation. Sizes use decimal strings.

- **derivation.json** gives inputs `key`, `cost` and `passphrase` for each
  case. Check the remaining fields, including the token in both directions.
  Null intermediates mean the step is skipped. `lookupKey` and `verifier`
  are the hashes of `secretId` and `retrievalToken`, respectively. The long
  run of combining marks detects libraries that apply the Stream-Safe Text
  Format, which inserts U+034F. Plain NFC does not insert it.
- **envelope.json** gives unpadded size `n` and expected `padded` size or
  `error`. Test these with arithmetic alone. Encode `content` and `mimeType`
  in each `roundTrip` case. For both `roundTrip` and `decode`, decode
  `envelope` and expect `content` unchanged with MIME type `classified`.
  The `decode` cases show bytes to skip. Reject each `malformed` envelope.
- **errors.json** uses protocol section 13 error codes. Seal empty content
  for each `writer` case. Omitted passphrases are absent. Reject
  `beforeRetrieval` cases before any request, even if several inputs fail.
  For `afterRetrieval`, assume HTTP 200 and open `blob`. Only the authentic
  malformed blob lists its plaintext. The preceding case changes its tag.
- **flow.json** uses `input` to produce `sealed` and the link. Run
  `exchanges` in order against an empty service with no intervening expiry.
  Decode each `body` from hex before use. `contentType` and `cacheControl`
  denote the corresponding HTTP headers. Expect `opened` on the first
  retrieval. A separate second request gets 404 before blob validation.
  `unprotected` is the same secret at cost level 0, without exchanges.

[api-cases.md](api-cases.md) lists request sequences that check a server.
`servers/node/test/conformance.test.ts` runs them against any server origin.
Cases that need control of the server are in `server.test.ts` beside it.

[sdk-cases.json](sdk-cases.json) checks shared SDK behavior. Follow
[sdk-transport.md](sdk-transport.md) to run the cases. Edit these by hand.

From `sdks/typescript`, run `npm run vectors` to regenerate the protocol JSON.
Run `npm run vectors:check` to compare without writing. Run
`node --test test/vectors.test.ts` to check the SDK and Node crypto results.

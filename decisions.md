# Decisions

- The cipher is AES-256-GCM.
- Each secret gets a fresh random 256-bit key, and that key encrypts exactly one message.
- Encrypt the entire plaintext envelope together, including the length prefix, binary header, raw content and padding.
- A version byte starts the token, outside the encryption, and it is authenticated as associated data.
- The v1 version byte is `0x01`. Version `0x00` is reserved and invalid. Readers must reject invalid or unsupported versions before making any request.
- The MIME type must contain only an ASCII base MIME type (`type/subtype`). Writers must omit MIME parameters and readers must reject parameterized values. UTF-8 is the default encoding for textual content.
- Writers must reject malformed or parameterized MIME input with an invalid MIME type error, and must not remove parameters. Writers convert valid input to lowercase.
- Writers must emit lowercase MIME types. Readers must accept any valid capitalization and normalize ASCII letters to lowercase before matching the type or applying the unknown-type fallback.
- Each MIME component follows RFC 6838 section 4.2 restricted name syntax (1–127 ASCII characters). Keep the two-byte M field.
- v1 readers recognize only `text/plain` as strict UTF-8 and `application/octet-stream` as raw bytes.
- Readers treat a valid but unknown MIME type as raw bytes (`application/octet-stream`), so the content always reaches the user.
- If textual content fails strict UTF-8 decoding, readers must return the original content bytes unchanged as `application/octet-stream`. Never substitute replacement characters. This fallback applies only to content.
- Writers and readers must preserve all content bytes exactly, including any leading BOM, whitespace and line endings. Do not normalize Unicode, trim, transcode or otherwise transform content.
- Readers never execute or render active content.
- Writers must apply Padmé to the combined byte length of the prefix, binary header including any extensions and content. The padded plaintext envelope is at least 256 bytes. Exclude the nonce and authentication tag from this calculation.
- Writers fill padding with zero bytes (`0x00`). Readers impose no padding or minimum envelope size requirement. After authentication and envelope validation, readers return exactly `N` content bytes and discard all remaining bytes without inspecting their values or recalculating the Padmé target.
- Before encryption, writers must reject padded plaintext envelopes larger than 68,719,476,704 bytes (2^36 − 32), the AES-GCM maximum. Count the prefix, header, content and padding. Exclude the nonce and authentication tag.
- v1 sets no additional payload size cap beyond the format constraints. Clients and servers may set their own operational limits. Chunked encryption is out of scope for v1.
- The passphrase must be valid Unicode scalar values. Reject malformed input such as unpaired surrogates. Never substitute U+FFFD. A U+FFFD supplied by the caller is valid.
- NFC results for unassigned code points can differ between Unicode versions. Document this risk. Do not reject unassigned code points.
- Writers and readers must normalize the passphrase to Unicode NFC, then encode it as UTF-8 for PBKDF2. Preserve case and all whitespace. Do not trim or case-fold.
- For nonzero cost levels, passphrases must be 1 to 1,024 bytes inclusive after NFC normalization and UTF-8 encoding. Writers and readers must reject out-of-range inputs and must never truncate passphrases.
- Writers and readers must reject a passphrase containing U+0000 anywhere before running PBKDF2. This restriction does not apply to secret content.
- For passphrase protection, derive a 32-byte salt locally from the link key with HKDF-SHA256. Never store or transmit the salt. Run PBKDF2-HMAC-SHA256 once with this salt and the selected iteration count to produce 32 bytes.
- At cost level 0, use the 32-byte link key alone as input key material. For passphrase protection, append the raw 32-byte PBKDF2 output to the raw link key with no separator (64 bytes total).
- For every secret, apply HKDF-SHA256 separately to that input key material with labels `once/v1/retrieval` for the retrieval token and `once/v1/encryption` for the AES-256-GCM key. The encryption key stays on the client.
- The cost level alone indicates whether a passphrase is required. Level 0 means no passphrase. Writers must reject a passphrase supplied at level 0 (unexpected passphrase). Readers may ignore it. Recognized nonzero levels require a passphrase. The cost level is authenticated as associated data.
- The link is host + `/s#` + token, where the token is version, cost level and the 32-byte key (34 bytes total) encoded as 46 unpadded base64url characters.
- Before any request, readers must reject tokens unless they contain exactly 46 base64url characters (no padding, whitespace or other characters), decode to exactly 34 bytes and match the unpadded base64url re-encoding of those bytes exactly.
- AES-GCM associated data is exactly the first two bytes of the decoded token, in order: the version byte followed by the cost level byte.
- The secret ID is the 32-byte output of HKDF-SHA256 using the link key and the `once/v1/id` label. The link carries no separate ID.
- The spec defines the token, not the domain.
- After successful creation, SDKs return both the token and the link. The application chooses which one to use. Operations that only seal and do not know the origin return the token.
- The nonce is 12 random bytes, stored in the blob.
- The stored blob is the 12-byte nonce followed by the ciphertext and the full 128-bit (16-byte) AES-GCM authentication tag. Writers produce at least 284 bytes (12 + 256 + 16). Readers must not use this as a minimum for acceptance.
- Readers reject unsupported versions and cost levels before requesting retrieval.
- The PBKDF2 cost is a one-byte level in the token; the spec maps each level to an iteration count (level 1 = 600,000), and readers reject unknown levels.
- Only cost levels 0 and 1 are initially assigned. Assigned iteration counts are immutable. Writers may retire older levels. Readers must support all levels assigned in the revision they implement.

## v1 binary envelope

All lengths count bytes. Integers are unsigned and big-endian. Offsets start at zero in the decrypted envelope.

| Offset | Size in bytes | Field |
|---:|---:|---|
| 0 | 2 | Header length `H` |
| 2 | 8 | Content length `N` |
| 10 | 2 | MIME type length `M` |
| 12 | `M` | ASCII MIME type |
| `12 + M` | `E` | Optional extension bytes |
| `2 + H` | `N` | Raw content |
| `2 + H + N` | Remaining bytes | Padding |

- `H = 10 + M + E` counts the two length fields inside the header, the MIME type and any extensions. It excludes the two-byte prefix, content and padding. Writers must reject headers larger than 65,535 bytes.
- v1 defines no extensions. Writers emit `E = 0`. Readers skip the final `E = H − 10 − M` header bytes without interpreting them. Future extensions must be safe to ignore. Any change that requires readers to understand it needs a new version byte.
- `N` counts only content bytes. Empty content is valid (`N = 0`) and follows the same padding rules as nonempty content.
- After successful authentication, readers must check that the prefix is present and that `H` is at least 10 and fits within the bytes following the prefix. Then check `M ≤ H − 10` and validate the MIME type. Finally, check that `N` fits within the bytes remaining after the header, including padding.
- Use checked arithmetic and compare the full 64-bit value of `N` before narrowing it or allocating space for content. On any malformed envelope, return a decoding error and no content. Do not attempt partial recovery.

## v1 HKDF parameters

All v1 HKDF operations use HKDF-SHA256 with an empty salt and 32 bytes of output. PBKDF2 uses its own derived 32-byte salt.

Use the exact case-sensitive ASCII bytes of each label as HKDF info, with no trailing whitespace or NUL byte.

- Secret ID: `once/v1/id`
- Encryption key: `once/v1/encryption`
- Passphrase salt: `once/v1/passphrase/salt`
- Retrieval token: `once/v1/retrieval`

## Retrieval and storage

- At creation, the client computes SHA-256(secret_id) and SHA-256(retrieval_token) separately over the raw 32-byte values. It sends the two hashes with the encrypted blob and withholds both raw credentials. The server stores the supplied hashes directly as the lookup key and verifier, respectively, without hashing them again.
- Never persist either raw credential on the server, including in logs.
- On retrieval, the client presents the secret ID and retrieval token. The server hashes the ID to locate the record. An unknown ID does not count as a failed attempt.
- For a matching record, compare the hash of the presented retrieval token with the stored verifier. A mismatch increments the failure count on that record. Destroy the secret at the deployment-defined threshold.
- On a match, atomically take and delete the blob so only one request can retrieve it. Return the blob to that request.

## Server API v1

- Use HTTPS POST at `/api/v1/create` and `/api/v1/retrieve`. GET must never consume a record.
- Use raw binary bodies with `application/octet-stream`. Compare the media type case-insensitively. Creation sends the two 32-byte hashes in lookup key then verifier order, followed by any nonempty blob. Retrieval sends the 32-byte ID then the 32-byte retrieval token in the body only. Return the blob unchanged.
- Deployments set a positive failure threshold and may choose any expiration policy, including no expiration. Neither has a standard default. Creator controls are outside v1. Retrieval attempts must never extend expiry.
- Only a well-formed mismatch against a live record counts. Atomically destroy the record at the threshold. Return an empty 404 for all mismatches and unavailable records.
- A record exists from insertion until the server deletes it, including after expiry. How it deletes is the server's choice. Creation over any existing record returns 409 and preserves the record unchanged. The spec does not define whether a deleted key is accepted again. One-time retrieval applies per creation.
- A restore or stale replica must never serve a consumed or destroyed record, or lower a failure count. If the server cannot establish this for a restored record, it discards the record. The method is the server's choice.
- Commit consumption before sending blob bytes. Never restore a record after delivery failure or automatically retry retrieval. No acknowledgment or recovery endpoint.
- The status code alone decides the result. A 201 confirms creation and clients ignore its body. After a 200, clients ignore wrong response headers and let blob authentication decide. If no status arrives or a 200 body is incomplete, clients report an unknown outcome, separately from an HTTP error status, and never retry.
- Deployments may set size and rate limits. Return 413 for oversized requests and 429 for rate limiting. Neither affects failure counts. Lower creation limits must preserve retrieval of previously accepted blobs. Deployment-specific discovery is outside v1.

## Writer padding calculation

Use [Padmé](https://arxiv.org/pdf/1806.03160#page=12) with the Once minimum. Let n be the unpadded envelope size in bytes, including the two-byte prefix, encoded header and content. For x = max(n, 256), let E = ⌊log₂ x⌋, S = ⌊log₂ E⌋ + 1 and q = 2^(E − S). The target is q × ⌈x / q⌉. Append exactly target − n zero bytes. Never round down to fit a limit.

Use checked arithmetic for n and at least 64-bit integer arithmetic below. bit_length counts significant binary digits. DIV is floor division.

```text
padded_size(n):
    limit = 68719476704
    if n < 0 or n > limit: reject
    x = max(n, 256)
    e = bit_length(x) - 1
    s = bit_length(e)
    q = 1 << (e - s)
    target = ((x + q - 1) DIV q) * q
    if target > limit: reject
    return target
```

Reference vectors for padded_size, in bytes. The nonce and tag are excluded.

| n | Expected result |
|---:|---:|
| 255 | 256 |
| 256 | 256 |
| 257 | 272 |
| 272 | 272 |
| 273 | 288 |
| 511 | 512 |
| 512 | 512 |
| 513 | 544 |
| 1023 | 1024 |
| 1024 | 1024 |
| 1025 | 1088 |
| 65535 | 65536 |
| 65536 | 65536 |
| 65537 | 67584 |
| 68182605824 | 68182605824 |
| 68182605825 | reject |
| 68719476704 | reject |
| 68719476705 | reject |

## Error handling

- Define language-independent error categories for invalid tokens, unsupported versions, unsupported cost levels, invalid passphrase format, authentication failure, malformed envelopes and oversized payloads. SDKs may use their native error representations.
- Writer-only categories: unexpected passphrase and invalid MIME type. Both occur before encryption.
- Readers report the first failure in this order — token encoding, length and canonical form, reserved version 0x00 (invalid token), unsupported nonzero version, unsupported cost level, passphrase format, API retrieval, blob authentication, then envelope validation.
- Blobs shorter than 28 bytes and failed GCM verification both return authentication failure. Only authenticated plaintext can produce a malformed envelope error.

## Stability

- Protocol v1 and API v1 were frozen on 2026-12-20, after the TypeScript and Go SDKs agreed on all vectors.
- After the freeze, only clarifications that do not change behavior, new vectors for existing rules, and new cost levels are allowed. Any other change to behavior needs a new version.

## Conformance

- Publish machine-readable JSON test vectors in `specs/vectors/v1/`, generated by a reference implementation and checked by a second independent implementation before v1 is frozen. Cover derivation, envelope and padding, token encoding, one negative case per error category and a full create-to-retrieve flow.
- Spec test tables only check existing rules. Detailed test inputs and extra cases belong in the vectors. The API conformance cases are in `specs/vectors/v1/api-cases.md`.

# Decisions

- The cipher is AES-256-GCM.
- Each secret gets a fresh random 256-bit key, and that key encrypts exactly one message.
- The encrypted payload is an envelope: a length prefix, a JSON header, then the raw content bytes, all encrypted together.
- The prefix is a 2-byte unsigned big-endian integer counting only the JSON header bytes (maximum 65,535 bytes). It excludes the prefix itself, content and padding.
- The header must be a UTF-8 JSON object without a byte order mark (BOM). Readers must reject a BOM or duplicate member names within any object. Any field order and valid JSON whitespace are allowed.
- Writers and readers must ensure that all JSON header strings, including field names and strings in unknown fields, decode to Unicode scalar values. Accept valid escaped surrogate pairs and reject unpaired surrogates without replacement.
- Within each JSON object, writers and readers must reject duplicate field names after decoding JSON escapes. Compare Unicode scalar sequences exactly, case-sensitively and without normalization.
- Writers and readers must enforce a maximum JSON header nesting depth of 16, including in unknown fields. The root object has depth 1. Each nested object or array adds one level. Primitive values add no depth.
- A version byte starts the token, outside the encryption, and it is authenticated as associated data.
- The v1 version byte is `0x01`. Version `0x00` is reserved and invalid. Readers must reject invalid or unsupported versions before making any request.
- Readers ignore header fields they do not know; a change that is not safe to ignore needs a new version byte.
- The header `type` field must be a string containing only a base MIME type (`type/subtype`). Writers must omit MIME parameters and readers must reject parameterized values. UTF-8 is the default encoding for textual content.
- Writers must emit lowercase MIME types. Readers must accept any valid capitalization and normalize ASCII letters to lowercase before matching the type or applying the unknown-type fallback.
- Readers treat an unknown `type` as raw bytes (`application/octet-stream`), so the content always reaches the user.
- If textual content fails strict UTF-8 decoding, readers must return the original content bytes unchanged as `application/octet-stream`. Never substitute replacement characters. This fallback applies only to content. Invalid UTF-8 in the JSON header remains a decoding error.
- Writers and readers must preserve all content bytes exactly, including any leading BOM, whitespace and line endings. Do not normalize Unicode, trim, transcode or otherwise transform content.
- Readers never execute or render active content.
- Writers must apply Padmé to the combined byte length of the prefix, JSON header and content. The padded plaintext envelope is at least 256 bytes. Exclude the nonce and authentication tag from this calculation.
- Writers fill padding with zero bytes (`0x00`). Readers impose no padding or minimum envelope size requirement. After authentication and envelope validation, readers return exactly `length` content bytes and discard all remaining bytes without inspecting their values or recalculating the Padmé target.
- Before encryption, writers must reject padded plaintext envelopes larger than 68,719,476,704 bytes (2^36 − 32), the AES-GCM maximum. Count the prefix, header, content and padding. Exclude the nonce and authentication tag.
- v1 sets no additional payload size cap beyond the format constraints. Clients and servers may set their own operational limits. Chunked encryption is out of scope for v1.
- Writers and readers must normalize the passphrase to Unicode NFC, then encode it as UTF-8 for PBKDF2. Preserve case and all whitespace. Do not trim or case-fold.
- For nonzero cost levels, passphrases must be 1 to 1,024 bytes inclusive after NFC normalization and UTF-8 encoding. Writers and readers must reject out-of-range inputs and must never truncate passphrases.
- Writers and readers must reject a passphrase containing U+0000 anywhere before running PBKDF2. This restriction does not apply to secret content.
- For passphrase protection, derive a 32-byte salt locally from the link key with HKDF-SHA256. Never store or transmit the salt. Run PBKDF2-HMAC-SHA256 once with this salt and the selected iteration count to produce 32 bytes.
- At cost level 0, use the 32-byte link key alone as input key material. For passphrase protection, append the raw 32-byte PBKDF2 output to the raw link key with no separator (64 bytes total).
- For every secret, apply HKDF-SHA256 separately to that input key material with labels `once/v1/retrieval` for the retrieval token and `once/v1/encryption` for the AES-256-GCM key. The encryption key stays on the client.
- The cost level alone indicates whether a passphrase is required. Level 0 means no passphrase. Recognized nonzero levels require a passphrase. The cost level is authenticated as associated data.
- The link is host + `/s#` + token, where the token is version, cost level and the 32-byte key (34 bytes total) encoded as 46 unpadded base64url characters.
- Before any request, readers must reject tokens unless they contain exactly 46 base64url characters (no padding, whitespace or other characters), decode to exactly 34 bytes and match the unpadded base64url re-encoding of those bytes exactly.
- AES-GCM associated data is exactly the first two bytes of the decoded token, in order: the version byte followed by the cost level byte.
- The secret ID is the 32-byte output of HKDF-SHA256 using the link key and the `once/v1/id` label. The link carries no separate ID.
- The spec defines the token, not the domain.
- The v1 header defines only two required fields: `type` and `length`.
- After successful authentication, readers must reject a malformed envelope with a decoding error and return no content. This includes invalid header boundaries, malformed JSON, missing required fields and invalid field values. Do not attempt partial recovery.
- Writers and readers must enforce the JSON number token syntax `0` or `[1-9][0-9]*` for `length`, matching the entire token before numeric conversion. Reject signs (including `-0`), leading zeros, fractions, exponents and quoted numbers.
- `length` must be a JSON integer from 0 through 9,007,199,254,740,991 (2^53 − 1), inclusive. It counts content bytes only. Readers must reject values exceeding the bytes remaining after the header in the decrypted envelope, including padding.
- Empty content is valid. Set `length` to 0 and apply the same padding rules as for nonempty content.
- The nonce is 12 random bytes, stored in the blob.
- The stored blob is the 12-byte nonce followed by the ciphertext and the full 128-bit (16-byte) AES-GCM authentication tag. Writers produce at least 284 bytes (12 + 256 + 16). Readers must not use this as a minimum for acceptance.
- Readers reject unsupported versions and cost levels before requesting retrieval.
- The PBKDF2 cost is a one-byte level in the token; the spec maps each level to an iteration count (level 1 = 600,000), and readers reject unknown levels.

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
- For a matching record, compare the hash of the presented retrieval token with the stored verifier. A mismatch increments the failure count on that record. Destroy the secret at the threshold defined by the API spec.
- On a match, atomically take and delete the blob so only one request can retrieve it. Return the blob to that request.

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
- Leave the division of these decisions between client and server specifications to the formal drafting stage.

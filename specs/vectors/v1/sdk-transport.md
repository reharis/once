# SDK v1 conformance cases

Run every row of [sdk-cases.json](sdk-cases.json) against the
[SDK contract](../../sdk/v1.md). These cases are maintained by hand.

| Group | Procedure |
| --- | --- |
| origins | Construct a client from input. Missing want means reject. Otherwise compare the canonical origin used for links with want. |
| limits | Construct a client with the given blob byte limit. Compare success with valid. |
| protection | Seal valid content. Preserve omitted fields. Compare the token cost byte as a decimal string or the protocol error code with want. Check the local passphrase query. |
| transport | Run one call against an isolated loopback HTTP server using the procedure below. |

## Transport procedure

Use the unprotected case in [flow.json](flow.json). Create with its input
and fresh randomness or retrieve with its token. Use the default limit unless
the case supplies limit. Use the sealed blob from the vector in replies.
Start with an empty response and the given HTTP status. Use the following
reply rules.

| reply | Server or client action |
| --- | --- |
| cancel-invalid | Cancel before calling with an invalid MIME type or token. Expect zero requests. |
| disconnect | Close after reading the request, before sending a status. |
| truncate | Declare the full blob length, send only its first three bytes and close. |
| over-default | Declare 1,048,577 bytes and close without sending the body. |
| short | Send the first three bytes as a complete response. |
| blob | Send the entire blob with its length. |
| chunked | Send the entire blob without a declared length using HTTP chunked framing. |
| false-gzip | Send the original blob with Content-Encoding set to gzip. |
| wrong-type | Send the original blob with Content-Type set to text/plain. |
| redirect | Set Location to /redirect. |
| retry-after | Set Retry-After to 0. |
| empty | Send no body. |

Count actual requests, including requests to unexpected paths and empty
POSTs. Except for cancellation, require exactly one POST to
`/api/v1/<op>` with 348 bytes for creation or 64 for retrieval. Keep the
server open for at least 100 ms after a 421 result to catch a late replay.
Use a finite test deadline. Do not record private request bytes.

Compare the result with want. A decimal string denotes the HTTP status.
For created, verify the link contains the returned token. For opened,
compare both content and MIME type with the vector. Map native errors to
canceled, limit, outcome-unknown or the protocol error code.

## Browser checks

Serve the built TypeScript modules and the test endpoints from one
loopback origin. Run the same requests in the browser and count POSTs
on the server. A Fetch mock cannot detect internal retries or decoding.

In Chrome 157 over loopback HTTP, a normal round trip succeeded and an
oversized blob produced a limit error. Chrome sent **two 64-byte retrieval
POSTs** when the server returned 421. It hid the 307 status and failed to
deliver the false-gzip body. Both failures produced an unknown outcome.
Treat browser Fetch as a limited transport. Keep 421 responses and content
coding transformations out of the deployment path. This does not guarantee
that the browser will never retry.

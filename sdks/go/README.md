# Once Go SDK

This SDK implements [client protocol v1](../../specs/protocol/v1.md) and
[API v1](../../specs/api/v1.md). Use Go 1.26 or later. The only external
dependency is golang.org/x/text for Unicode normalization.

```sh
go get github.com/reharis/once/sdks/go
```

Import `github.com/reharis/once/sdks/go` as `once`. In a function with
a context `ctx` and a separately supplied string `password`:

```go
client, err := once.NewClient("https://once.example")
if err != nil {
    return err
}
created, err := client.Create(ctx,
    once.Secret{Content: []byte("hello"), MIMEType: "text/plain"},
    once.Protection{Passphrase: &password})
if err != nil {
    return err
}

// Share created.Link or created.Token. The recipient supplies the token
// and password. This consumes the record.
secret, err := client.Retrieve(ctx, created.Token, &password)
if err != nil {
    return err
}
```

The link is the origin, then `/s#`, then the token. Retrieve takes the token,
which is the exact link fragment after `#`. Seal does not know the origin, so
it returns only the token. Never log the link, request
bodies, passphrase, or SDK values containing credentials.

`Protection.Cost` is a `*byte`. Omit it to select cost one with a
passphrase or cost zero without one. To set the cost explicitly, use
`Cost: new(byte(1))`. During creation, `Cost: new(byte(0))`
rejects any supplied passphrase. Cost one requires a valid, nonempty passphrase.

Use `required, err := once.RequiresPassphrase(token)` to validate the token
locally before asking for a passphrase. Check the error first.
Use `once.Protection{}` and a nil retrieval passphrase for cost zero.
The reader ignores extra passphrases at cost zero. At cost one, a wrong
passphrase can destroy a record. Unicode versions may normalize previously
unassigned characters differently.

## Transport and failure handling

- Use HTTPS. `NewClient` accepts HTTP only for the literal hosts `localhost`,
  `127.0.0.1` and `[::1]`, ignoring case. One trailing slash is optional.
  Omit credentials, paths, queries and fragments.
- Use an ASCII DNS name, strict dotted decimal IPv4 or bracketed IPv6
  without a zone. DNS names cannot end in a dot, a numeric label or a
  hexadecimal number with a `0x` prefix. The client lowercases the scheme
  and host and formats IPv6 in compressed hexadecimal, including mapped
  addresses. It accepts decimal ports 1–65535 and removes leading zeros,
  default ports and the trailing slash.
- Set a context deadline. Create and Retrieve check cancellation before
  validation. The client uses a fresh HTTP/1 connection per POST and never
  follows redirects or retries, even with `Retry-After`.
- `errors.Is(err, once.ErrOutcomeUnknown)` means that no complete response
  arrived. The operation may have committed. A 5xx status does not prove
  that it did not.
- The default retrieval limit is 1 MiB (1,048,576 encrypted blob bytes).
  To change it, pass a positive byte count as the second argument to `NewClient`.
  Allow for older records. A size error or decoding failure after retrieval
  can leave no copy. Both operations buffer data in memory.
- Use `errors.Is(err, once.StatusError(404))` for an unavailable record
  or rejected credentials. A 201 alone confirms creation. After a 200 the
  record is consumed, so the client ignores wrong response headers and lets
  blob authentication decide. It does not cache responses.
- Seal and PrepareRetrieval work offline. Send their Body fields with
  Deposit and Fetch or your own transport. Call Retrieval.Open on a
  successful fetch. Share the token only after Deposit succeeds.

## Checks

Run `go test ./...` and `go vet ./...` here. Tests use the shared JSON
vectors directly. Run `go test -run '^TestSDK' .` for the shared SDK cases.
The transport cases use a local HTTP server and the unprotected flow vector.
For live tests, run `ONCE_PORT=38762 npm start` in
`servers/node` with an empty store. Then run
`ONCE_TEST_PORT=38762 go test -count=1 -v ./...` here. The live tests use HTTP
on loopback. They consume the public flow vector
and fresh records at both costs.

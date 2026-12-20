# Once Go SDK

This draft implements [client protocol v1](../../specs/protocol/v1.md) and
[API v1](../../specs/api/v1.md). Use Go 1.26 or later. The only external
dependency is golang.org/x/text for Unicode normalization.

Import `github.com/reharis/once/sdks/go` as `once`. In a function with
a context `ctx` and a separately supplied string `password`:

```go
client, err := once.NewClient("https://once.example", 1<<20)
if err != nil {
    return err
}
created, err := client.Create(ctx,
    once.Secret{Content: []byte("hello"), MIMEType: "text/plain"},
    once.Protection{Cost: 1, Passphrase: &password})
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

Use `once.Protection{}` and a nil retrieval passphrase for cost zero.
The reader ignores extra passphrases at cost zero. At cost one, a wrong
passphrase can destroy a record. Unicode versions may normalize previously
unassigned characters differently.

## Transport and failure handling

- NewClient requires an HTTPS origin without a trailing slash. Set a context
  deadline. The client uses a fresh HTTP/1 connection per POST and never
  follows redirects or retries.
- `errors.Is(err, once.ErrOutcomeUnknown)` means that no complete response
  arrived. The operation may have committed. A 5xx status does not prove
  that it did not.
- Set the second argument to a positive maximum response size in blob bytes.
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
vectors directly. For live tests, run `ONCE_PORT=38762 npm start` in
`servers/node` with an empty store. Then run
`ONCE_TEST_PORT=38762 go test -count=1 -v ./...` here. Only the integration
tests use plain HTTP on loopback. They consume the public flow vector
and fresh records at both costs.

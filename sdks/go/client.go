package once

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
)

// StatusError preserves the HTTP status when the expected success code is absent.
type StatusError int

func (s StatusError) Error() string { return fmt.Sprintf("once: HTTP %d", int(s)) }

// ErrOutcomeUnknown means that no complete response arrived. The operation may
// have committed, so never retry it automatically. The cause is also wrapped.
var ErrOutcomeUnknown = errors.New("once: request outcome unknown")

// Client is safe for concurrent use. Use context deadlines to bound requests.
type Client struct {
	origin    string
	transport http.RoundTripper
	maxBlob   int64
}

// NewClient takes a service origin and an optional positive blob limit in bytes.
// The default limit is 1 MiB.
// HTTPS is required except for HTTP on localhost, 127.0.0.1 or [::1].
// The origin may end in a single slash.
// Choose a limit that covers previously stored records. Retrieval consumes
// the record even if the local response limit is exceeded.
func NewClient(origin string, limit ...int64) (*Client, error) {
	origin, err := canonicalOrigin(origin)
	if err != nil {
		return nil, err
	}
	maxBlob := int64(1 << 20)
	if len(limit) > 1 {
		return nil, ErrLimit
	}
	if len(limit) == 1 {
		maxBlob = limit[0]
	}
	if maxBlob <= 0 || maxBlob >= math.MaxInt || maxBlob > 1<<53-1 {
		return nil, ErrLimit
	}
	// A fresh HTTP/1 connection avoids transparent replays on reused
	// connections and HTTP/2 stream retries. RoundTrip bypasses redirects.
	protocols := new(http.Protocols)
	protocols.SetHTTP1(true)
	tr := &http.Transport{Protocols: protocols, DisableCompression: true, DisableKeepAlives: true, Proxy: http.ProxyFromEnvironment}
	return &Client{origin, tr, maxBlob}, nil
}

// Created holds two forms of the same credential. Share either one, but keep
// both out of logs. Link is the service origin, then "/s#", then Token.
type Created struct {
	Token string
	Link  string
}

// Create returns the token and link after the service confirms insertion.
func (c *Client) Create(ctx context.Context, s Secret, p Protection) (Created, error) {
	if err := ctx.Err(); err != nil {
		return Created{}, err
	}
	sealed, err := Seal(s, p)
	if err != nil {
		return Created{}, err
	}
	if err = c.Deposit(ctx, sealed.Body); err != nil {
		return Created{}, err
	}
	return Created{sealed.Token, c.origin + "/s#" + sealed.Token}, nil
}

// Retrieve consumes a matching record before authentication and decoding.
// A wrong passphrase may count toward destruction.
func (c *Client) Retrieve(ctx context.Context, token string, password *string) (Secret, error) {
	if err := ctx.Err(); err != nil {
		return Secret{}, err
	}
	r, err := PrepareRetrieval(token, password)
	if err != nil {
		return Secret{}, err
	}
	blob, err := c.Fetch(ctx, r.Body)
	if err != nil {
		return Secret{}, err
	}
	return r.Open(blob)
}

// Deposit posts the complete creation body from Seal.
func (c *Client) Deposit(ctx context.Context, body []byte) error {
	_, err := c.post(ctx, "create", body, http.StatusCreated)
	return err
}

// Fetch consumes a record using the raw credentials from PrepareRetrieval.
func (c *Client) Fetch(ctx context.Context, body [64]byte) ([]byte, error) {
	return c.post(ctx, "retrieve", body[:], http.StatusOK)
}

func (c *Client) post(ctx context.Context, op string, body []byte, want int) ([]byte, error) {
	// Nothing has been sent yet, so this outcome is known.
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.origin+"/api/v1/"+op, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.GetBody = nil
	req.Header.Set("Content-Type", binaryType)
	res, err := c.transport.RoundTrip(req)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrOutcomeUnknown, err)
	}
	defer res.Body.Close()
	if res.StatusCode != want {
		return nil, StatusError(res.StatusCode)
	}
	// The 201 status alone confirms creation, so its body does not matter.
	if want == http.StatusCreated {
		return nil, nil
	}
	// The record is now consumed. Do not discard the blob because of a wrong
	// header. Authentication decides whether it is valid.
	if res.ContentLength > c.maxBlob {
		return nil, ErrLimit
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, c.maxBlob+1))
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrOutcomeUnknown, err)
	}
	if int64(len(b)) > c.maxBlob {
		return nil, ErrLimit
	}
	return b, nil
}

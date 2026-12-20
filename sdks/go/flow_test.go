package once

import (
	"bytes"
	"context"
	"encoding/hex"
	"io"
	"net/http"
	"os"
	"strconv"
	"testing"
	"time"
)

type flowCase struct {
	Input struct {
		Key, Nonce, MIMEType, Content string
		Protection
	}
	Sealed struct{ Token, LookupKey, Verifier, Blob string }
	Opened struct{ MIMEType, Content string }
}
type exchange struct {
	Request  struct{ Method, Path, ContentType, Body string }
	Response struct {
		Status                          int
		CacheControl, ContentType, Body string
	}
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func TestFlow(t *testing.T) {
	var v struct {
		flowCase
		Origin, Link, Envelope, AAD, Ciphertext, Tag string
		Unprotected                                  flowCase
		Exchanges                                    []exchange
	}
	vectors(t, "flow", &v)
	var protected Sealed
	for _, x := range []flowCase{v.flowCase, v.Unprotected} {
		i := x.Input
		s := Secret{raw(i.Content), i.MIMEType}
		sealed, err := seal(s, i.Protection, bytes.NewReader(raw(i.Key+i.Nonce)))
		check(t, err)
		equal(t, sealed.Token, x.Sealed.Token)
		equal(t, hex.EncodeToString(sealed.Body), x.Sealed.LookupKey+x.Sealed.Verifier+x.Sealed.Blob)
		r, err := PrepareRetrieval(sealed.Token, i.Passphrase)
		check(t, err)
		opened, err := r.Open(sealed.Body[64:])
		check(t, err)
		equal(t, opened.MIMEType, x.Opened.MIMEType)
		equal(t, hex.EncodeToString(opened.Content), x.Opened.Content)
		if i.Cost == 1 {
			protected = sealed
			b, err := encode(s)
			check(t, err)
			equal(t, hex.EncodeToString(b), v.Envelope)
			equal(t, hex.EncodeToString(r.aad[:]), v.AAD)
			equal(t, i.Nonce+v.Ciphertext+v.Tag, x.Sealed.Blob)
			equal(t, v.Origin+"/s#"+sealed.Token, v.Link)
		}
	}
	c, err := NewClient(v.Origin, 1<<20)
	check(t, err)
	live := os.Getenv("ONCE_TEST_PORT") != ""
	if live {
		c = referenceClient(t)
	}
	transport := c.transport
	step := 0
	c.transport = roundTrip(func(req *http.Request) (*http.Response, error) {
		x := v.Exchanges[step]
		step++
		equal(t, req.Method, x.Request.Method)
		equal(t, req.URL.String(), c.origin+x.Request.Path)
		equal(t, req.Header.Get("Content-Type"), x.Request.ContentType)
		equal(t, req.Header.Get("Content-Encoding"), "")
		body, err := io.ReadAll(req.Body)
		check(t, err)
		check(t, req.Body.Close())
		equal(t, hex.EncodeToString(body), x.Request.Body)
		want := x.Response
		if live {
			req.Body = io.NopCloser(bytes.NewReader(body))
			res, err := transport.RoundTrip(req)
			check(t, err)
			b, err := io.ReadAll(res.Body)
			check(t, err)
			check(t, res.Body.Close())
			equal(t, res.StatusCode, want.Status)
			equal(t, res.Header.Get("Cache-Control"), want.CacheControl)
			equal(t, res.Header.Get("Content-Type"), want.ContentType)
			equal(t, hex.EncodeToString(b), want.Body)
			res.Body = io.NopCloser(bytes.NewReader(b))
			return res, nil
		}
		h := make(http.Header)
		h.Set("Cache-Control", want.CacheControl)
		if want.ContentType != "" {
			h.Set("Content-Type", want.ContentType)
		}
		return &http.Response{StatusCode: want.Status, Header: h, Body: io.NopCloser(bytes.NewReader(raw(want.Body)))}, nil
	})
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	check(t, c.Deposit(ctx, protected.Body))
	opened, err := c.Retrieve(ctx, protected.Token, v.Input.Passphrase)
	check(t, err)
	equal(t, hex.EncodeToString(opened.Content), v.Opened.Content)
	equal(t, opened.MIMEType, v.Opened.MIMEType)
	_, err = c.Retrieve(ctx, protected.Token, v.Input.Passphrase)
	equal[error](t, err, StatusError(404))
	equal(t, step, len(v.Exchanges))
}

func referenceClient(t *testing.T) *Client {
	port := os.Getenv("ONCE_TEST_PORT")
	if port == "" {
		t.Skip("set ONCE_TEST_PORT for an isolated loopback server")
	}
	n, err := strconv.ParseUint(port, 10, 16)
	check(t, err)
	c, err := NewClient("https://127.0.0.1", 1<<20)
	check(t, err)
	// The reference server speaks plain HTTP only. Keep this override test-only.
	c.origin = "http://127.0.0.1:" + strconv.Itoa(int(n))
	return c
}

func TestReference(t *testing.T) {
	c := referenceClient(t)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	for _, p := range []Protection{{}, {1, new("Café")}} {
		s := Secret{[]byte{0, 255, 10}, binaryType}
		created, err := c.Create(ctx, s, p)
		check(t, err)
		token := created.Token
		equal(t, created.Link, c.origin+"/s#"+token)
		got, err := c.Retrieve(ctx, token, p.Passphrase)
		check(t, err)
		equal(t, string(got.Content), string(s.Content))
		equal(t, got.MIMEType, s.MIMEType)
		_, err = c.Retrieve(ctx, token, p.Passphrase)
		equal[error](t, err, StatusError(404))
	}
}

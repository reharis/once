package once

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestHTTP(t *testing.T) {
	for _, origin := range []string{"http://once.example", "https://user@once.example", "https://once.example/path", "https://once.example?", "https://once.example#"} {
		if _, err := NewClient(origin, 100); err == nil {
			t.Fatal(origin)
		}
	}
	var calls atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "Application/Octet-Stream")
		switch calls.Add(1) {
		case 1, 2:
			w.Header().Set("Location", "/redirect")
			w.WriteHeader(307)
		case 3:
			w.WriteHeader(503)
		case 4:
			w.Write([]byte("1234"))
		case 5:
			w.Header().Set("Content-Encoding", "gzip")
			w.Write([]byte("abc"))
		case 6:
			w.Header().Set("Content-Type", "application/octet-stream; charset=utf-8")
			w.Write([]byte("abc"))
		case 7:
			w.WriteHeader(201)
			w.Write([]byte("unexpected"))
		case 8:
			w.Write([]byte("abc"))
		case 9:
			w.WriteHeader(201)
		}
	}))
	defer server.Close()
	c, err := NewClient(server.URL, 3)
	check(t, err)
	c.transport.(*http.Transport).TLSClientConfig = server.Client().Transport.(*http.Transport).TLSClientConfig.Clone()
	ctx := t.Context()
	equal[error](t, c.Deposit(ctx, make([]byte, 65)), StatusError(307))
	for _, want := range []error{StatusError(307), StatusError(503), ErrLimit} {
		_, err := c.Fetch(ctx, [64]byte{})
		equal(t, err, want)
	}
	// A wrong header must not discard a blob that was already consumed.
	for range 2 {
		b, err := c.Fetch(ctx, [64]byte{})
		check(t, err)
		equal(t, string(b), "abc")
	}
	// An unexpected body must not hide a confirmed creation.
	check(t, c.Deposit(ctx, make([]byte, 65)))
	b, err := c.Fetch(ctx, [64]byte{})
	check(t, err)
	equal(t, string(b), "abc")
	created, err := c.Create(ctx, Secret{MIMEType: "text/plain"}, Protection{})
	check(t, err)
	_, err = parse(created.Token)
	check(t, err)
	equal(t, created.Link, server.URL+"/s#"+created.Token)
	equal(t, calls.Load(), 9)
}

func TestUnknownOutcome(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 2 {
			w.Header().Set("Content-Length", "100")
			w.Write([]byte("partial"))
			w.(http.Flusher).Flush()
		}
		panic(http.ErrAbortHandler) // Closes the connection.
	}))
	defer server.Close()
	c, err := NewClient(server.URL, 100)
	check(t, err)
	c.transport.(*http.Transport).TLSClientConfig = server.Client().Transport.(*http.Transport).TLSClientConfig.Clone()

	err = c.Deposit(t.Context(), make([]byte, 65))
	equal(t, errors.Is(err, ErrOutcomeUnknown), true)
	_, err = c.Fetch(t.Context(), [64]byte{})
	equal(t, errors.Is(err, ErrOutcomeUnknown) && errors.Is(err, io.ErrUnexpectedEOF), true)

	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	_, err = c.Fetch(ctx, [64]byte{})
	equal(t, errors.Is(err, context.Canceled) && !errors.Is(err, ErrOutcomeUnknown), true)
	equal(t, calls.Load(), 2) // No retries, and nothing sent after cancel.
}

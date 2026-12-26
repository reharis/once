package once

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync/atomic"
	"testing"
	"time"
)

type transportCase struct {
	Op, Reply, Want string
	Status          int
	Limit           *int64
}

func TestSDK(t *testing.T) {
	var cases struct {
		Origins []struct{ Input, Want string }
		Limits  []struct {
			Bytes int64
			Valid bool
		}
		Protection []struct {
			Protection
			Want string
		}
		Transport []transportCase
	}
	vectors(t, "sdk-cases", &cases)
	for _, x := range cases.Origins {
		t.Run("origin/"+x.Input, func(t *testing.T) {
			c, err := NewClient(x.Input)
			if x.Want == "" {
				if err == nil {
					t.Fatal("accepted invalid origin")
				}
				return
			}
			check(t, err)
			equal(t, c.origin, x.Want)
			equal(t, c.maxBlob, 1<<20)
		})
	}
	for _, x := range cases.Limits {
		t.Run(fmt.Sprintf("limit/%d", x.Bytes), func(t *testing.T) {
			_, err := NewClient("https://example.org", x.Bytes)
			if x.Valid {
				check(t, err)
			} else {
				equal(t, err, ErrLimit)
			}
		})
	}
	for i, x := range cases.Protection {
		t.Run(fmt.Sprintf("protection/%d", i), func(t *testing.T) {
			sealed, err := Seal(Secret{MIMEType: binaryType}, x.Protection)
			if err != nil {
				equal(t, err.Error(), x.Want)
				return
			}
			b, err := parse(sealed.Token)
			check(t, err)
			equal(t, strconv.Itoa(int(b[1])), x.Want)
			required, err := RequiresPassphrase(sealed.Token)
			check(t, err)
			equal(t, required, x.Want == "1")
		})
	}
	var flow struct{ Unprotected flowCase }
	vectors(t, "flow", &flow)
	for _, x := range cases.Transport {
		t.Run(fmt.Sprintf("%s/%s/%d", x.Op, x.Reply, x.Status), func(t *testing.T) {
			testTransport(t, x, flow.Unprotected)
		})
	}
}

func testTransport(t *testing.T, x transportCase, f flowCase) {
	blob := raw(f.Sealed.Blob)
	wantBytes := 64
	if x.Op == "create" {
		wantBytes += len(blob)
	}
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		n, err := io.Copy(io.Discard, r.Body)
		if err != nil || n != int64(wantBytes) || r.Method != "POST" || r.RequestURI != "/api/v1/"+x.Op {
			t.Errorf("unexpected request: %s %s, %d bytes, read error %v", r.Method, r.URL.Path, n, err)
		}
		w.Header().Set("Content-Type", binaryType)
		var body []byte
		switch x.Reply {
		case "disconnect", "cancel-invalid":
			panic(http.ErrAbortHandler)
		case "truncate":
			w.Header().Set("Content-Length", strconv.Itoa(len(blob)))
			body = blob[:3]
		case "over-default":
			w.Header().Set("Content-Length", "1048577")
		case "short":
			body = blob[:3]
		case "false-gzip":
			w.Header().Set("Content-Encoding", "gzip")
			body = blob
		case "wrong-type":
			w.Header().Set("Content-Type", "text/plain")
			body = blob
		case "blob", "chunked":
			body = blob
		case "redirect":
			w.Header().Set("Location", "/redirect")
		case "retry-after":
			w.Header().Set("Retry-After", "0")
		case "empty":
		default:
			t.Errorf("unknown reply %q", x.Reply)
		}
		w.WriteHeader(x.Status)
		if x.Reply == "chunked" {
			w.(http.Flusher).Flush()
		}
		w.Write(body)
	}))
	defer server.Close()
	var limits []int64
	if x.Limit != nil {
		limits = append(limits, *x.Limit)
	}
	c, err := NewClient(server.URL, limits...)
	check(t, err)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	secret := Secret{raw(f.Input.Content), f.Input.MIMEType}
	token := f.Sealed.Token
	wantCalls := 1
	if x.Reply == "cancel-invalid" {
		cancel()
		secret.MIMEType = "invalid"
		token = "invalid"
		wantCalls = 0
	}
	var got string
	switch x.Op {
	case "create":
		_, err = c.Create(ctx, secret, Protection{})
		got = "created"
	case "retrieve":
		var opened Secret
		opened, err = c.Retrieve(ctx, token, nil)
		if err == nil {
			equal(t, opened.MIMEType, f.Opened.MIMEType)
			equal(t, hex.EncodeToString(opened.Content), f.Opened.Content)
		}
		got = "opened"
	default:
		t.Fatal(x.Op)
	}
	if x.Status == 421 {
		time.Sleep(100 * time.Millisecond) // Observe any delayed replay.
	}
	equal(t, int(calls.Load()), wantCalls)
	var status StatusError
	switch {
	case errors.Is(err, ErrOutcomeUnknown):
		got = "outcome-unknown"
	case errors.Is(err, context.Canceled):
		got = "canceled"
	case errors.Is(err, ErrLimit):
		got = "limit"
	case errors.As(err, &status):
		got = strconv.Itoa(int(status))
	case err != nil:
		got = err.Error()
	}
	equal(t, got, x.Want)
}

func TestSDKMultipleLimits(t *testing.T) {
	_, err := NewClient("https://example.org", 1, 2)
	equal(t, err, ErrLimit)
}

func TestRequiresPassphraseInvalid(t *testing.T) {
	_, err := RequiresPassphrase("invalid")
	equal(t, err, ErrToken)
}

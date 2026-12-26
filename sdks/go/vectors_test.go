package once

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
)

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
func equal[T comparable](t *testing.T, got, want T) {
	t.Helper()
	if got != want {
		t.Fatalf("got %v, want %v", got, want)
	}
}
func vectors(t *testing.T, name string, dst any) {
	t.Helper()
	b, err := os.ReadFile("../../specs/vectors/v1/" + name + ".json")
	check(t, err)
	check(t, json.Unmarshal(b, dst))
}
func raw(s string) []byte {
	b, err := hex.DecodeString(s)
	if err != nil {
		panic(err)
	}
	return b
}

func TestDerivation(t *testing.T) {
	var cases []struct {
		Key, Token, TokenBytes, IKM, SecretID, RetrievalToken, EncryptionKey, LookupKey, Verifier string
		NormalizedUTF8, Salt, PBKDF2                                                              *string
		Iterations                                                                                int
		Cost                                                                                      byte
		Passphrase                                                                                *string
	}
	vectors(t, "derivation", &cases)
	for _, v := range cases {
		b, err := parse(v.Token)
		check(t, err)
		equal(t, hex.EncodeToString(b), v.TokenBytes)
		equal(t, b[1], v.Cost)
		equal(t, hex.EncodeToString(b[2:]), v.Key)
		p, err := normalize(v.Cost, v.Passphrase)
		check(t, err)
		ikm, err := material(b[2:], p)
		check(t, err)
		equal(t, hex.EncodeToString(ikm), v.IKM)
		if v.Cost == 0 {
			equal(t, v.Iterations, 0)
			equal(t, p, "")
			if v.Salt != nil || v.PBKDF2 != nil || v.NormalizedUTF8 != nil {
				t.Fatal("unexpected passphrase fields")
			}
		} else {
			equal(t, iterations, v.Iterations)
			equal(t, hex.EncodeToString([]byte(p)), *v.NormalizedUTF8)
			salt, err := expand(b[2:], "passphrase/salt")
			check(t, err)
			equal(t, hex.EncodeToString(salt[:]), *v.Salt)
			equal(t, hex.EncodeToString(ikm[32:]), *v.PBKDF2)
		}
		r, err := PrepareRetrieval(v.Token, v.Passphrase)
		check(t, err)
		equal(t, hex.EncodeToString(r.Body[:32]), v.SecretID)
		equal(t, hex.EncodeToString(r.Body[32:]), v.RetrievalToken)
		equal(t, hex.EncodeToString(r.key[:]), v.EncryptionKey)
		equal(t, fmt.Sprintf("%x", sha256.Sum256(r.Body[:32])), v.LookupKey)
		equal(t, fmt.Sprintf("%x", sha256.Sum256(r.Body[32:])), v.Verifier)
	}
}

func TestEnvelope(t *testing.T) {
	type sample struct{ Content, MIMEType, Envelope, Classified, Error string }
	var v struct {
		Padding []struct {
			N, Padded json.Number
			Error     string
		}
		RoundTrip, Decode, Malformed []sample
	}
	vectors(t, "envelope", &v)
	for _, x := range v.Padding {
		n, err := x.N.Int64()
		check(t, err)
		got, err := paddedSize(n)
		if x.Error != "" {
			equal(t, fmt.Sprint(err), x.Error)
			continue
		}
		check(t, err)
		equal(t, fmt.Sprint(got), x.Padded.String())
	}
	for _, x := range v.RoundTrip {
		b, err := encode(Secret{raw(x.Content), x.MIMEType})
		check(t, err)
		equal(t, hex.EncodeToString(b), x.Envelope)
	}
	for _, x := range append(v.RoundTrip, v.Decode...) {
		s, err := decode(raw(x.Envelope))
		check(t, err)
		equal(t, s.MIMEType, x.Classified)
		equal(t, hex.EncodeToString(s.Content), x.Content)
	}
	for _, x := range v.Malformed {
		_, err := decode(raw(x.Envelope))
		equal(t, fmt.Sprint(err), x.Error)
	}
}

func TestErrors(t *testing.T) {
	type sample struct {
		Token, MIMEType, Blob, Envelope, Error string
		Cost                                   byte
		Passphrase                             json.RawMessage
	}
	var v struct{ Writer, BeforeRetrieval, AfterRetrieval []sample }
	vectors(t, "errors", &v)
	for _, x := range v.Writer {
		var p *string
		if x.Passphrase != nil {
			check(t, json.Unmarshal(x.Passphrase, &p))
		}
		_, err := Seal(Secret{MIMEType: x.MIMEType}, Protection{&x.Cost, p})
		equal(t, fmt.Sprint(err), x.Error)
	}
	for _, x := range v.BeforeRetrieval {
		var p *string
		if bytes.HasPrefix(x.Passphrase, []byte("[")) {
			// Preserve lone surrogate code units as invalid UTF-8 (WTF-8).
			var units []uint16
			check(t, json.Unmarshal(x.Passphrase, &units))
			var b []byte
			for _, u := range units {
				if u >= 0xd800 && u <= 0xdfff {
					b = append(b, 0xed, 0x80|byte(u>>6&63), 0x80|byte(u&63))
				} else {
					b = append(b, string(rune(u))...)
				}
			}
			p = new(string(b))
		} else if x.Passphrase != nil {
			check(t, json.Unmarshal(x.Passphrase, &p))
		}
		_, err := (&Client{}).Retrieve(t.Context(), x.Token, p)
		equal(t, fmt.Sprint(err), x.Error)
	}
	for _, x := range v.AfterRetrieval {
		r, err := PrepareRetrieval(x.Token, nil)
		check(t, err)
		blob := raw(x.Blob)
		_, err = r.Open(blob)
		equal(t, fmt.Sprint(err), x.Error)
		if x.Envelope != "" {
			gcm, err := r.gcm()
			check(t, err)
			b, err := gcm.Open(nil, blob[:12], blob[12:], r.aad[:])
			check(t, err)
			equal(t, hex.EncodeToString(b), x.Envelope)
		}
	}
}

func TestNormalization(t *testing.T) {
	marks := strings.Repeat("\u0301", 40)
	equal(t, nfc("e"+marks), "é"+marks[2:])
	equal(t, nfc(marks+"\u034f"+marks), marks+"\u034f"+marks)
	equal(t, nfc(marks+"\u0327"), "\u0327"+marks)
	s, err := normalize(1, new(strings.Repeat("e\u0301", 512)))
	check(t, err)
	equal(t, len(s), 1024)
}

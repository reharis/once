// Package once implements the Once v1 client protocol and HTTP API.
package once

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"io"
	"strings"
	"unicode/utf8"
)

var (
	ErrToken                = errors.New("invalid-token")
	ErrVersion              = errors.New("unsupported-version")
	ErrCost                 = errors.New("unsupported-cost-level")
	ErrPassphrase           = errors.New("invalid-passphrase")
	ErrUnexpectedPassphrase = errors.New("unexpected-passphrase")
	ErrMIME                 = errors.New("invalid-mime-type")
	ErrOversized            = errors.New("oversized-payload")
	ErrAuthentication       = errors.New("authentication-failure")
	ErrEnvelope             = errors.New("malformed-envelope")
	ErrLimit                = errors.New("local size limit exceeded")
)

// Protection selects cost 0 (nil passphrase) or 1 (required passphrase).
type Protection struct {
	// A nil Cost selects 1 when Passphrase is present and 0 otherwise.
	Cost       *byte
	Passphrase *string
}

func (p Protection) cost() byte {
	if p.Cost != nil {
		return *p.Cost
	}
	if p.Passphrase != nil {
		return 1
	}
	return 0
}

func normalize(cost byte, passphrase *string) (string, error) {
	switch cost {
	case 0:
		if passphrase != nil {
			return "", ErrUnexpectedPassphrase
		}
		return "", nil
	case 1:
		if passphrase == nil || !utf8.ValidString(*passphrase) || strings.ContainsRune(*passphrase, 0) {
			return "", ErrPassphrase
		}
		s := nfc(*passphrase)
		if len(s) == 0 || len(s) > 1024 {
			return "", ErrPassphrase
		}
		return s, nil
	default:
		return "", ErrCost
	}
}

func parse(token string) ([]byte, error) {
	if len(token) != 46 {
		return nil, ErrToken
	}
	b, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil || len(b) != 34 || base64.RawURLEncoding.EncodeToString(b) != token || b[0] == 0 {
		return nil, ErrToken
	}
	if b[0] != 1 {
		return nil, ErrVersion
	}
	if b[1] > 1 {
		return nil, ErrCost
	}
	return b, nil
}

// RequiresPassphrase validates a token and reports whether it needs a passphrase.
func RequiresPassphrase(token string) (bool, error) {
	b, err := parse(token)
	if err != nil {
		return false, err
	}
	return b[1] == 1, nil
}

const iterations = 600000

func expand(input []byte, label string) ([32]byte, error) {
	out, err := hkdf.Key(sha256.New, input, nil, "once/v1/"+label, 32)
	if err != nil {
		return [32]byte{}, err
	}
	return [32]byte(out), nil
}

func material(key []byte, password string) ([]byte, error) {
	if password == "" {
		return key, nil
	}
	salt, err := expand(key, "passphrase/salt")
	if err != nil {
		return nil, err
	}
	d, err := pbkdf2.Key(sha256.New, password, salt[:], iterations, 32)
	if err != nil {
		return nil, err
	}
	return append(key[:len(key):len(key)], d...), nil
}

// Retrieval contains sensitive credentials. Send only Body to the retrieval endpoint.
type Retrieval struct {
	Body [64]byte
	aad  [2]byte
	key  [32]byte
}

func derive(token []byte, password string) (Retrieval, error) {
	k := token[2:]
	id, err := expand(k, "id")
	if err != nil {
		return Retrieval{}, err
	}
	ikm, err := material(k, password)
	if err != nil {
		return Retrieval{}, err
	}
	credential, err := expand(ikm, "retrieval")
	if err != nil {
		return Retrieval{}, err
	}
	key, err := expand(ikm, "encryption")
	if err != nil {
		return Retrieval{}, err
	}
	r := Retrieval{aad: [2]byte(token), key: key}
	copy(r.Body[:32], id[:])
	copy(r.Body[32:], credential[:])
	return r, nil
}

func (r Retrieval) gcm() (cipher.AEAD, error) {
	block, err := aes.NewCipher(r.key[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// Sealed separates the private link token from the complete create request body.
type Sealed struct {
	Token string
	Body  []byte
}

// Seal generates a fresh link key and nonce. Share Token only after a successful POST.
func Seal(s Secret, p Protection) (Sealed, error) {
	return seal(s, p, rand.Reader)
}

func seal(s Secret, p Protection, random io.Reader) (Sealed, error) {
	cost := p.cost()
	password, err := normalize(cost, p.Passphrase)
	if err != nil {
		return Sealed{}, err
	}
	plain, err := encode(s)
	if err != nil {
		return Sealed{}, err
	}
	token := [34]byte{1, cost}
	if _, err = io.ReadFull(random, token[2:]); err != nil {
		return Sealed{}, err
	}
	r, err := derive(token[:], password)
	if err != nil {
		return Sealed{}, err
	}
	gcm, err := r.gcm()
	if err != nil {
		return Sealed{}, err
	}
	lookup := sha256.Sum256(r.Body[:32])
	verifier := sha256.Sum256(r.Body[32:])
	body := make([]byte, 76, len(plain)+92)
	copy(body, lookup[:])
	copy(body[32:], verifier[:])
	nonce := body[64:76]
	if _, err = io.ReadFull(random, nonce); err != nil {
		return Sealed{}, err
	}
	body = gcm.Seal(body, nonce, plain, r.aad[:])
	return Sealed{base64.RawURLEncoding.EncodeToString(token[:]), body}, nil
}

// PrepareRetrieval validates locally. Cost zero ignores a supplied passphrase.
func PrepareRetrieval(token string, passphrase *string) (Retrieval, error) {
	b, err := parse(token)
	if err != nil {
		return Retrieval{}, err
	}
	if b[1] == 0 {
		passphrase = nil
	}
	password, err := normalize(b[1], passphrase)
	if err != nil {
		return Retrieval{}, err
	}
	return derive(b, password)
}

// Open authenticates a successful retrieval response before decoding it.
func (r Retrieval) Open(blob []byte) (Secret, error) {
	if r.aad[0] != 1 || len(blob) < 28 || int64(len(blob))-28 > maxPlain {
		return Secret{}, ErrAuthentication
	}
	gcm, err := r.gcm()
	if err != nil {
		return Secret{}, err
	}
	plain, err := gcm.Open(nil, blob[:12], blob[12:], r.aad[:])
	if err != nil {
		return Secret{}, ErrAuthentication
	}
	return decode(plain)
}

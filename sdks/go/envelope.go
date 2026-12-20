package once

import (
	"encoding/binary"
	"math"
	"math/bits"
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	binaryType = "application/octet-stream"
	maxPlain   = 1<<36 - 32
	component  = "[a-zA-Z0-9][a-zA-Z0-9!#$&^_.+-]{0,126}"
)

var mediaType = regexp.MustCompile("^" + component + "/" + component + "$")

// Secret holds arbitrary bytes. Open classifies only valid UTF-8 text/plain as text.
type Secret struct {
	Content  []byte
	MIMEType string
}

func paddedSize(n int64) (int64, error) {
	if n < 0 || n > maxPlain {
		return 0, ErrOversized
	}
	x := max(n, 256)
	e := bits.Len64(uint64(x)) - 1
	q := int64(1) << (e - bits.Len(uint(e)))
	target := (x + q - 1) & ^(q - 1)
	if target > maxPlain {
		return 0, ErrOversized
	}
	return target, nil
}

func encode(s Secret) ([]byte, error) {
	if !mediaType.MatchString(s.MIMEType) {
		return nil, ErrMIME
	}
	mime := strings.ToLower(s.MIMEType)
	start := 12 + len(mime) // At most 267 bytes with no extensions.
	if int64(len(s.Content)) > maxPlain-int64(start) {
		return nil, ErrOversized
	}
	size, err := paddedSize(int64(start) + int64(len(s.Content)))
	if err != nil {
		return nil, err
	}
	if size > math.MaxInt-92 {
		return nil, ErrLimit
	} // Include credentials, nonce and tag.
	b := make([]byte, size)
	binary.BigEndian.PutUint16(b, uint16(start-2))
	binary.BigEndian.PutUint64(b[2:], uint64(len(s.Content)))
	binary.BigEndian.PutUint16(b[10:], uint16(len(mime)))
	copy(b[12:], mime)
	copy(b[start:], s.Content)
	return b, nil
}

func decode(b []byte) (Secret, error) {
	if len(b) < 2 {
		return Secret{}, ErrEnvelope
	}
	h := int(binary.BigEndian.Uint16(b))
	if h < 10 || h > len(b)-2 {
		return Secret{}, ErrEnvelope
	}
	n := binary.BigEndian.Uint64(b[2:])
	m := int(binary.BigEndian.Uint16(b[10:]))
	if m > h-10 || !mediaType.Match(b[12:12+m]) {
		return Secret{}, ErrEnvelope
	}
	payload := b[2+h:]
	if n > uint64(len(payload)) {
		return Secret{}, ErrEnvelope
	}
	content := payload[:n:n]
	mime := binaryType
	if strings.EqualFold(string(b[12:12+m]), "text/plain") && utf8.Valid(content) {
		mime = "text/plain"
	}
	return Secret{content, mime}, nil
}

package once

import (
	"sort"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

func class(r rune) uint8 { return norm.NFD.PropertiesString(string(r)).CCC() }

// x/text applies the stream-safe format, inserting U+034F in long runs
// of non-starters. NFC alone must preserve only caller-supplied joiners.
func nfc(s string) string {
	normalized := norm.NFC.String(s)
	if !strings.Contains(normalized, norm.GraphemeJoiner) {
		return normalized
	}

	// Decompose one scalar at a time to avoid synthetic joiners.
	var d []rune
	for _, r := range s {
		d = append(d, []rune(norm.NFD.String(string(r)))...)
	}
	for i := 0; i < len(d); {
		if class(d[i]) == 0 {
			i++
			continue
		}
		start := i
		for i < len(d) && class(d[i]) != 0 {
			i++
		}
		marks := d[start:i]
		sort.SliceStable(marks, func(a, b int) bool { return class(marks[a]) < class(marks[b]) })
	}

	// Compose unblocked pairs per UAX #15, including Hangul.
	out := d[:0]
	starter := -1
	var last uint8
	for _, r := range d {
		c := class(r)
		if starter >= 0 && (last == 0 || last < c) {
			pair := norm.NFC.String(string(out[starter]) + string(r))
			if combined, n := utf8.DecodeRuneInString(pair); n == len(pair) {
				out[starter] = combined
				continue
			}
		}
		if c == 0 {
			starter = len(out)
		}
		last = c
		out = append(out, r)
	}
	return string(out)
}

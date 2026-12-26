package once

import (
	"encoding/binary"
	"errors"
	"fmt"
	"net/netip"
	"strconv"
	"strings"
)

var errOrigin = errors.New("invalid Once service origin")

func canonicalOrigin(origin string) (string, error) {
	for i := 0; i < len(origin); i++ {
		if origin[i] >= 128 {
			return "", errOrigin
		}
	}
	scheme, authority, ok := strings.Cut(strings.ToLower(origin), "://")
	if !ok || (scheme != "https" && scheme != "http") {
		return "", errOrigin
	}
	authority = strings.TrimSuffix(authority, "/")
	host, port := authority, ""
	if i := strings.LastIndexByte(authority, ':'); i >= 0 && !strings.HasSuffix(authority, "]") {
		host = authority[:i]
		n, err := strconv.ParseUint(authority[i+1:], 10, 16)
		if err != nil || n == 0 {
			return "", errOrigin
		}
		if !(scheme == "https" && n == 443 || scheme == "http" && n == 80) {
			port = ":" + strconv.Itoa(int(n))
		}
	}
	// Only literal loopback spellings qualify before IP normalization.
	if scheme == "http" && host != "localhost" && host != "127.0.0.1" && host != "[::1]" {
		return "", errOrigin
	}
	if strings.HasPrefix(host, "[") && strings.HasSuffix(host, "]") {
		ip, err := netip.ParseAddr(host[1 : len(host)-1])
		if err != nil || !ip.Is6() || ip.Zone() != "" {
			return "", errOrigin
		}
		host = "[" + ip.String() + "]"
		// netip normally prints the mapped suffix in dotted decimal.
		if ip.Is4In6() {
			b := ip.As16()
			host = fmt.Sprintf("[::ffff:%x:%x]", binary.BigEndian.Uint16(b[12:]), binary.BigEndian.Uint16(b[14:]))
		}
	} else if ip, err := netip.ParseAddr(host); err != nil || !ip.Is4() {
		if !validDNSName(host) {
			return "", errOrigin
		}
	}
	return scheme + "://" + host + port, nil
}

func validDNSName(host string) bool {
	if len(host) > 253 {
		return false
	}
	labels := strings.Split(host, ".")
	for _, label := range labels {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, c := range label {
			if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-') {
				return false
			}
		}
	}
	// Avoid names that URL parsers can interpret as legacy IPv4 numbers.
	last := labels[len(labels)-1]
	if hex, ok := strings.CutPrefix(last, "0x"); ok {
		return strings.Trim(hex, "0123456789abcdef") != ""
	}
	return strings.Trim(last, "0123456789") != ""
}

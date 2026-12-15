package meili

import (
	"net/http"
	"regexp"
	"strings"
)

// readPOST lists the POST routes that only read: searches and listings that
// take their parameters in the body.
var readPOST = regexp.MustCompile(`^/(` +
	`multi-search` +
	`|indexes/[^/]+/(search|facet-search|similar|fields)` +
	`|indexes/[^/]+/documents/fetch` +
	`|dynamic-search-rules` + // POST lists the rules
	`|render-template` +
	`)$`)

// ReadOnly reports whether a request leaves the server unchanged, so that it
// is allowed on read-only connections.
func ReadOnly(method, path string) bool {
	p, _, _ := strings.Cut(path, "?")
	p = strings.TrimRight(p, "/")
	switch strings.ToUpper(method) {
	case http.MethodGet, http.MethodHead:
		return true
	case http.MethodPost:
		return readPOST.MatchString(p)
	}
	return false
}

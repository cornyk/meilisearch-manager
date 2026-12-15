package meili

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestURL(t *testing.T) {
	c, _ := New("https://search.example.com/meili/", "", nil, false)
	for in, want := range map[string]string{
		"/indexes":                                       "https://search.example.com/meili/indexes",
		"/indexes/a%20b/documents?x=1":                   "https://search.example.com/meili/indexes/a%20b/documents?x=1",
		"/tasks?statuses=failed,canceled&limit=1":        "https://search.example.com/meili/tasks?statuses=failed,canceled&limit=1",
		`/indexes/a/search?q=hello world&filter=g = "x"`: "https://search.example.com/meili/indexes/a/search?q=hello%20world&filter=g%20=%20%22x%22",
	} {
		got, err := c.URL(in)
		if err != nil || got != want {
			t.Errorf("URL(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, bad := range []string{"indexes", "//evil.example/x", "/a/../keys", "/a/%2e%2e/keys", "/a b", "/a\r\nX: y", "/a#frag", "/a/./b"} {
		if _, err := c.URL(bad); !errors.Is(err, ErrBadPath) {
			t.Errorf("URL(%q) must fail, got %v", bad, err)
		}
	}
	plain, _ := New("http://127.0.0.1:7700", "", nil, false)
	if got, _ := plain.URL("/health"); got != "http://127.0.0.1:7700/health" {
		t.Errorf("no base path: %q", got)
	}
}

// The API key goes in the Authorization header, bodies get a content type,
// error answers are parsed, and redirects are not followed (they would carry
// the key elsewhere).
func TestSendAndErrors(t *testing.T) {
	var gotAuth, gotType, gotBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth, gotType = r.Header.Get("Authorization"), r.Header.Get("Content-Type")
		b := make([]byte, 100)
		n, _ := r.Body.Read(b)
		gotBody = string(b[:n])
		switch r.URL.Path {
		case "/ok":
			w.Write([]byte(`{"id":12345678901234567890}`))
		case "/err":
			w.WriteHeader(400)
			w.Write([]byte(`{"message":"Index ` + "`x`" + ` not found.","code":"index_not_found","type":"invalid_request","link":"https://docs"}`))
		case "/proxy":
			w.WriteHeader(502)
			w.Write([]byte("<html>Bad Gateway</html>"))
		case "/redirect":
			http.Redirect(w, r, "http://elsewhere.invalid/", http.StatusFound)
		case "/big":
			w.Write([]byte(strings.Repeat("x", 100)))
		}
	}))
	defer srv.Close()
	c, _ := New(srv.URL, "s3cret", nil, false)
	ctx := context.Background()

	b, err := c.Call(ctx, http.MethodPost, "/ok", []byte(`{"q":"a"}`))
	if err != nil || string(b) != `{"id":12345678901234567890}` {
		t.Fatalf("Call = %s, %v", b, err)
	}
	if gotAuth != "Bearer s3cret" || gotType != "application/json" || gotBody != `{"q":"a"}` {
		t.Fatalf("request: auth %q, type %q, body %q", gotAuth, gotType, gotBody)
	}

	_, err = c.Call(ctx, http.MethodGet, "/err", nil)
	var ae *APIError
	if !errors.As(err, &ae) || ae.Status != 400 || ae.Code != "index_not_found" || !strings.Contains(err.Error(), "not found") {
		t.Fatalf("API error: %#v", err)
	}
	_, err = c.Call(ctx, http.MethodGet, "/proxy", nil)
	if !errors.As(err, &ae) || ae.Status != 502 || ae.Code != "" || !strings.Contains(ae.Message, "Bad Gateway") {
		t.Fatalf("proxy error: %#v", err)
	}
	r, err := c.Send(ctx, Request{Method: "GET", Path: "/redirect"}, 0)
	if err != nil || r.Status != http.StatusFound {
		t.Fatalf("redirect must not be followed: %+v, %v", r, err)
	}
	r, err = c.Send(ctx, Request{Method: "GET", Path: "/big"}, 10)
	if err != nil || !r.Truncated || len(r.Body) != 10 {
		t.Fatalf("limit: %+v, %v", r, err)
	}

	noKey, _ := New(srv.URL, "", nil, false)
	noKey.Call(ctx, http.MethodGet, "/ok", nil)
	if gotAuth != "" {
		t.Fatalf("no key must send no Authorization header, got %q", gotAuth)
	}
}

func TestReadOnly(t *testing.T) {
	for _, tc := range []struct {
		method, path string
		want         bool
	}{
		{"GET", "/keys", true},
		{"get", "/indexes/x/documents/1", true},
		{"POST", "/indexes/movies/search", true},
		{"POST", "/indexes/movies/search/", true},
		{"POST", "/multi-search", true},
		{"POST", "/indexes/movies/documents/fetch", true},
		{"POST", "/indexes/movies/facet-search?x=1", true},
		{"POST", "/indexes/movies/similar", true},
		{"POST", "/indexes/movies/documents", false},
		{"POST", "/indexes/movies/documents/delete", false},
		{"POST", "/indexes/movies/documents/edit", false},
		{"POST", "/indexes", false},
		{"POST", "/indexes/search", false}, // not a search route
		{"POST", "/keys", false},
		{"POST", "/dumps", false},
		{"POST", "/swap-indexes", false},
		{"POST", "/tasks/cancel", false},
		{"POST", "/logs/stderr", false},
		{"PATCH", "/indexes/movies/settings", false},
		{"PUT", "/indexes/movies/documents", false},
		{"DELETE", "/indexes/movies", false},
	} {
		if got := ReadOnly(tc.method, tc.path); got != tc.want {
			t.Errorf("ReadOnly(%s %s) = %v, want %v", tc.method, tc.path, got, tc.want)
		}
	}
}

func split(t *testing.T, format, in string, max int) []Chunk {
	t.Helper()
	var out []Chunk
	if err := Split(strings.NewReader(in), format, 0, max, func(c Chunk) error { out = append(out, c); return nil }); err != nil {
		t.Fatalf("Split(%s): %v", format, err)
	}
	return out
}

func TestSplit(t *testing.T) {
	// JSON arrays are cut between documents; numbers keep their digits.
	cs := split(t, FormatJSON, ` [ {"id": 12345678901234567890, "t": "a"}, {"id":2}, {"id":3,"t":"`+strings.Repeat("x", 40)+`"} ] `, 60)
	if len(cs) != 2 || cs[0].Docs != 2 || cs[1].Docs != 1 {
		t.Fatalf("json chunks: %+v", cs)
	}
	var docs []json.RawMessage
	if err := json.Unmarshal(cs[0].Body, &docs); err != nil || !strings.Contains(string(cs[0].Body), "12345678901234567890") {
		t.Fatalf("json chunk %s: %v", cs[0].Body, err)
	}
	if cs := split(t, FormatJSON, `{"id": 1, "nested": {"a": [1, 2]}}`, 100); len(cs) != 1 || cs[0].Docs != 1 || string(cs[0].Body) != `{"id":1,"nested":{"a": [1, 2]}}` {
		t.Fatalf("single object: %+v %s", cs, cs[0].Body)
	}
	if err := Split(strings.NewReader(`"x"`), FormatJSON, 0, 10, func(Chunk) error { return nil }); !errors.Is(err, ErrNotArray) {
		t.Fatalf("a JSON string must be refused: %v", err)
	}
	if err := Split(strings.NewReader(`[{"id":1}, {"id":`), FormatJSON, 0, 10, func(Chunk) error { return nil }); err == nil {
		t.Fatal("truncated JSON must fail")
	}
	for _, bad := range []string{`[{"id":1}] x`, `[{"id":1}][{"id":2}]`, `{"id":1} {"id":2}`} {
		if err := Split(strings.NewReader(bad), FormatJSON, 0, 10, func(Chunk) error { return nil }); !errors.Is(err, ErrTrailingData) {
			t.Errorf("%q: want ErrTrailingData, got %v", bad, err)
		}
	}
	if cs := split(t, FormatJSON, "", 10); len(cs) != 0 {
		t.Fatalf("empty file: %+v", cs)
	}

	// NDJSON: lines of any length, blank lines skipped.
	long := `{"id":9,"t":"` + strings.Repeat("y", 200_000) + `"}`
	cs = split(t, FormatNDJSON, "{\"id\":1}\n\n{\"id\":2}\r\n"+long+"\n{\"id\":3}", 100)
	if len(cs) != 3 || cs[0].Docs != 2 || cs[1].Docs != 1 || cs[2].Docs != 1 || len(cs[1].Body) != len(long)+1 {
		t.Fatalf("ndjson chunks: %d %+v", len(cs), cs[0])
	}

	// CSV: every chunk starts with the header; quoted line breaks stay inside a record.
	cs = split(t, FormatCSV, "id,title:string\n1,\"two\nlines\"\n2,b\n3,c\n", 20)
	if len(cs) < 2 {
		t.Fatalf("csv chunks: %+v", cs)
	}
	total := 0
	for _, c := range cs {
		if !strings.HasPrefix(string(c.Body), "id,title:string\n") {
			t.Fatalf("chunk without header: %q", c.Body)
		}
		total += c.Docs
	}
	if total != 3 || !strings.Contains(string(cs[0].Body), "\"two\nlines\"") {
		t.Fatalf("csv: %d docs, %q", total, cs[0].Body)
	}
	var semi []Chunk
	Split(strings.NewReader("id;n\n1;a\n"), FormatCSV, ';', 100, func(c Chunk) error { semi = append(semi, c); return nil })
	if len(semi) != 1 || string(semi[0].Body) != "id;n\n1;a\n" {
		t.Fatalf("semicolon csv: %+v", semi)
	}
}

func TestFormatOf(t *testing.T) {
	for in, want := range map[string]string{"a.json": FormatJSON, "B.NDJSON": FormatNDJSON, "x.jsonl": FormatNDJSON, "d.csv": FormatCSV, "e.tsv": FormatCSV, "f": FormatJSON} {
		if got := FormatOf(in); got != want {
			t.Errorf("FormatOf(%q) = %q", in, got)
		}
	}
}

// Files from Excel and Windows tools start with a UTF-8 byte order mark.
func TestSplitBOM(t *testing.T) {
	bom := "\xEF\xBB\xBF"
	if cs := split(t, FormatJSON, bom+`[{"id":1}]`, 100); len(cs) != 1 || string(cs[0].Body) != `[{"id":1}]` {
		t.Fatalf("json with BOM: %+v", cs)
	}
	if cs := split(t, FormatCSV, bom+"id,name\n1,a\n", 100); len(cs) != 1 || string(cs[0].Body) != "id,name\n1,a\n" {
		t.Fatalf("csv with BOM: %q", cs[0].Body)
	}
	if cs := split(t, FormatNDJSON, bom+`{"id":1}`+"\n", 100); len(cs) != 1 || string(cs[0].Body) != "{\"id\":1}\n" {
		t.Fatalf("ndjson with BOM: %q", cs[0].Body)
	}
}

// A kept-alive connection that the server closed: reading requests (also
// POST searches) are sent again, writes are not.
func TestRetryReadOnlyOnStaleConnection(t *testing.T) {
	var mu sync.Mutex
	counts := map[string]int{}
	hits := func(path string, add int) int {
		mu.Lock()
		defer mu.Unlock()
		counts[path] += add
		return counts[path]
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if hits(r.URL.Path, 1) == 1 { // drop the connection without an answer
			conn, _, _ := w.(http.Hijacker).Hijack()
			conn.Close()
			return
		}
		w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()
	c, _ := New(srv.URL, "", nil, false)
	ctx := context.Background()
	if b, err := c.Call(ctx, "POST", "/indexes/a/search", []byte(`{"q":"x"}`)); err != nil || string(b) != `{"ok":true}` || hits("/indexes/a/search", 0) != 2 {
		t.Fatalf("search retry: %s, %v, %d tries", b, err, hits("/indexes/a/search", 0))
	}
	if _, err := c.Call(ctx, "POST", "/indexes/a/documents", []byte(`[{"id":1}]`)); err == nil || hits("/indexes/a/documents", 0) != 1 {
		t.Fatalf("writes must not be retried: %v, %d tries", err, hits("/indexes/a/documents", 0))
	}
}

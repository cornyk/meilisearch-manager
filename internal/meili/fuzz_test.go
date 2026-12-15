package meili

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

// FuzzSplit: splitting never panics, every JSON chunk is a valid array, and no
// document is lost or duplicated.
func FuzzSplit(f *testing.F) {
	for _, s := range []string{`[{"id":1},{"id":2}]`, `{"a":1}`, "id,n\n1,\"a\nb\"\n", "{\"id\":1}\n\n{\"id\":2}", "\xEF\xBB\xBF[]", `[1,`, ""} {
		f.Add(s, 16)
	}
	f.Fuzz(func(t *testing.T, in string, max int) {
		if max < 1 || max > 1<<16 {
			max = 64
		}
		for _, format := range []string{FormatJSON, FormatNDJSON, FormatCSV} {
			docs := 0
			err := Split(strings.NewReader(in), format, 0, max, func(c Chunk) error {
				if c.Docs < 1 || len(c.Body) == 0 {
					t.Fatalf("%s: empty chunk %+v", format, c)
				}
				if format == FormatJSON && bytes.HasPrefix(c.Body, []byte("[")) {
					var arr []json.RawMessage
					if err := json.Unmarshal(c.Body, &arr); err != nil || len(arr) != c.Docs {
						t.Fatalf("json chunk %q: %v (%d docs, %d parsed)", c.Body, err, c.Docs, len(arr))
					}
				}
				docs += c.Docs
				return nil
			})
			if format == FormatJSON && err == nil {
				var arr []json.RawMessage
				if json.Unmarshal([]byte(strings.TrimPrefix(in, "\xEF\xBB\xBF")), &arr) == nil && len(arr) != docs {
					t.Fatalf("json: %d docs in, %d out", len(arr), docs)
				}
			}
		}
	})
}

package meili

import (
	"bufio"
	"bytes"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strings"
)

// Document file formats accepted by Meilisearch.
const (
	FormatJSON   = "json"
	FormatNDJSON = "ndjson"
	FormatCSV    = "csv"
)

// ContentType returns the Content-Type header for a document format.
func ContentType(format string) string {
	switch format {
	case FormatNDJSON:
		return "application/x-ndjson"
	case FormatCSV:
		return "text/csv"
	}
	return "application/json"
}

// FormatOf guesses the document format from a file name.
func FormatOf(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".ndjson", ".jsonl":
		return FormatNDJSON
	case ".csv", ".tsv":
		return FormatCSV
	}
	return FormatJSON
}

// Chunk is one part of a document file, small enough for one request.
type Chunk struct {
	Body []byte
	Docs int
}

// ErrTrailingData is returned for JSON files with more after the array.
var ErrTrailingData = errors.New("the JSON file has more data after the array of documents")

// ErrNotArray is returned for JSON files that are neither an array nor an object.
var ErrNotArray = errors.New("the JSON file must contain an array of documents or one document")

// Split reads documents in format from r and calls emit with chunks of about
// maxBytes (a single larger document becomes its own chunk). CSV chunks repeat
// the header line; delim is the CSV separator (',' when 0).
func Split(r io.Reader, format string, delim rune, maxBytes int, emit func(Chunk) error) error {
	// Files saved by Excel and many Windows tools start with a UTF-8 BOM, which
	// neither JSON nor Meilisearch's CSV header parsing accept.
	br := bufio.NewReaderSize(r, 1<<20)
	if b, err := br.Peek(3); err == nil && bytes.Equal(b, []byte{0xEF, 0xBB, 0xBF}) {
		br.Discard(3)
	}
	r = br
	switch format {
	case FormatNDJSON:
		return splitNDJSON(r, maxBytes, emit)
	case FormatCSV:
		return splitCSV(r, delim, maxBytes, emit)
	}
	return splitJSON(r, maxBytes, emit)
}

// splitNDJSON reads lines of any length (bufio.Scanner stops at its buffer size).
func splitNDJSON(r io.Reader, maxBytes int, emit func(Chunk) error) error {
	br := bufio.NewReaderSize(r, 1<<20)
	var buf bytes.Buffer
	n := 0
	flush := func() error {
		if n == 0 {
			return nil
		}
		err := emit(Chunk{Body: bytes.Clone(buf.Bytes()), Docs: n})
		buf.Reset()
		n = 0
		return err
	}
	for {
		line, err := br.ReadBytes('\n')
		if t := bytes.TrimSpace(line); len(t) > 0 {
			if buf.Len() > 0 && buf.Len()+len(t) > maxBytes {
				if err := flush(); err != nil {
					return err
				}
			}
			buf.Write(t)
			buf.WriteByte('\n')
			n++
		}
		if err == io.EOF {
			return flush()
		}
		if err != nil {
			return err
		}
	}
}

func splitJSON(r io.Reader, maxBytes int, emit func(Chunk) error) error {
	dec := json.NewDecoder(bufio.NewReaderSize(r, 1<<20))
	dec.UseNumber()
	tok, err := dec.Token()
	if err == io.EOF {
		return nil
	}
	if err != nil {
		return err
	}
	if d, ok := tok.(json.Delim); !ok || d != '[' {
		if ok && d == '{' {
			return splitOneObject(dec, emit)
		}
		return ErrNotArray
	}
	var buf bytes.Buffer
	n := 0
	flush := func() error {
		if n == 0 {
			return nil
		}
		buf.WriteByte(']')
		err := emit(Chunk{Body: bytes.Clone(buf.Bytes()), Docs: n})
		buf.Reset()
		n = 0
		return err
	}
	for dec.More() {
		var doc json.RawMessage
		if err := dec.Decode(&doc); err != nil {
			return fmt.Errorf("document %d: %w", n+1, err)
		}
		if buf.Len() > 0 && buf.Len()+len(doc) > maxBytes {
			if err := flush(); err != nil {
				return err
			}
		}
		if buf.Len() == 0 {
			buf.WriteByte('[')
		} else {
			buf.WriteByte(',')
		}
		buf.Write(doc)
		n++
	}
	if _, err := dec.Token(); err != nil { // closing ]
		return err
	}
	if _, err := dec.Token(); err != io.EOF {
		return ErrTrailingData
	}
	return flush()
}

// splitOneObject handles a file holding a single document. The decoder has
// consumed the opening brace, so the object is rebuilt from its members.
func splitOneObject(dec *json.Decoder, emit func(Chunk) error) error {
	var buf bytes.Buffer
	buf.WriteByte('{')
	first := true
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			return err
		}
		var val json.RawMessage
		if err := dec.Decode(&val); err != nil {
			return err
		}
		if !first {
			buf.WriteByte(',')
		}
		first = false
		k, _ := json.Marshal(key)
		buf.Write(k)
		buf.WriteByte(':')
		buf.Write(val)
	}
	if _, err := dec.Token(); err != nil {
		return err
	}
	if _, err := dec.Token(); err != io.EOF {
		return ErrTrailingData
	}
	buf.WriteByte('}')
	return emit(Chunk{Body: buf.Bytes(), Docs: 1})
}

func splitCSV(r io.Reader, delim rune, maxBytes int, emit func(Chunk) error) error {
	if delim == 0 {
		delim = ','
	}
	cr := csv.NewReader(bufio.NewReaderSize(r, 1<<20))
	cr.Comma = delim
	cr.FieldsPerRecord = 0
	header, err := cr.Read()
	if err == io.EOF {
		return nil
	}
	if err != nil {
		return err
	}
	var buf bytes.Buffer
	w := csv.NewWriter(&buf)
	w.Comma = delim
	n := 0
	start := func() {
		buf.Reset()
		w.Write(header)
		w.Flush()
	}
	flush := func() error {
		if n == 0 {
			return nil
		}
		w.Flush()
		err := emit(Chunk{Body: bytes.Clone(buf.Bytes()), Docs: n})
		n = 0
		start()
		return err
	}
	start()
	for {
		rec, err := cr.Read()
		if err == io.EOF {
			return flush()
		}
		if err != nil {
			return err
		}
		w.Write(rec)
		w.Flush()
		n++
		if buf.Len() >= maxBytes {
			if err := flush(); err != nil {
				return err
			}
		}
	}
}

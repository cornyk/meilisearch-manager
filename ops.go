package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"

	"github.com/cornyk/meilisearch-manager/internal/i18n"
	"github.com/cornyk/meilisearch-manager/internal/meili"
)

// Long operations (importing and exporting documents) run in the background.
// The UI gets "op:progress" and "op:done" events and can cancel them with
// CancelOp.

// OpProgress is sent while an operation runs.
type OpProgress struct {
	ID    string `json:"id"`
	Done  int64  `json:"done"`
	Total int64  `json:"total"` // 0 when unknown
	Docs  int64  `json:"docs"`
}

// OpDone is sent when an operation ends.
type OpDone struct {
	ID       string   `json:"id"`
	Docs     int64    `json:"docs"`
	Tasks    []uint64 `json:"tasks"` // tasks enqueued by an import
	Path     string   `json:"path"`
	Error    string   `json:"error"`
	Canceled bool     `json:"canceled"`
}

type progressFunc func(done, total, docs int64)

// emit sends an event to the UI. Tests have no Wails context; they can read
// the events from a.testEvents instead.
func (a *App) emit(name string, data any) {
	if a.live {
		eventsEmit(a.ctx, name, data)
	} else if a.testEvents != nil {
		a.testEvents <- data
	}
}

// startOp runs fn in the background and returns its ID. Progress events are
// throttled.
func (a *App) startOp(s *server, fn func(ctx context.Context, progress progressFunc, res *OpDone) error) string {
	release := a.hold(s)
	ctx, cancel := context.WithCancel(a.ctx)
	a.opsMu.Lock()
	a.opSeq++
	id := "op" + strconv.Itoa(a.opSeq)
	a.ops[id] = cancel
	a.opsMu.Unlock()

	var mu sync.Mutex
	var last time.Time
	progress := func(done, total, docs int64) {
		mu.Lock()
		defer mu.Unlock()
		if time.Since(last) < 100*time.Millisecond {
			return
		}
		last = time.Now()
		a.emit("op:progress", OpProgress{ID: id, Done: done, Total: total, Docs: docs})
	}
	go func() {
		res := OpDone{ID: id, Tasks: []uint64{}}
		err := fn(ctx, progress, &res)
		cancel()
		release()
		a.opsMu.Lock()
		delete(a.ops, id)
		a.opsMu.Unlock()
		if errors.Is(err, context.Canceled) {
			res.Canceled = true
		} else if err != nil {
			res.Error = apiError(err).Error()
		}
		a.emit("op:done", res)
	}()
	return id
}

// CancelOp cancels a running operation.
func (a *App) CancelOp(id string) {
	a.opsMu.Lock()
	cancel := a.ops[id]
	a.opsMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// ---------- Import ----------

// ImportOptions controls a document import.
type ImportOptions struct {
	Path         string `json:"path"`
	Format       string `json:"format"`       // json | ndjson | csv; empty: from the file name
	Update       bool   `json:"update"`       // PUT (merge fields) instead of POST (replace documents)
	PrimaryKey   string `json:"primaryKey"`   // optional
	CSVDelimiter string `json:"csvDelimiter"` // one character, optional
	ChunkMB      int    `json:"chunkMb"`      // request size; default 20
}

// PickImportFile asks for a document file and returns its path and format
// ("" when cancelled).
func (a *App) PickImportFile() (map[string]any, error) {
	p, err := openFileDialog(a.ctx, runtime.OpenDialogOptions{
		Title: i18n.T("dlg.import"),
		Filters: []runtime.FileFilter{
			{DisplayName: "JSON / NDJSON / CSV", Pattern: "*.json;*.ndjson;*.jsonl;*.csv;*.tsv"},
			{DisplayName: "*", Pattern: "*"},
		},
	})
	if err != nil || p == "" {
		return nil, err
	}
	var size int64
	if fi, err := os.Stat(p); err == nil {
		size = fi.Size()
	}
	return map[string]any{"path": p, "name": filepath.Base(p), "format": meili.FormatOf(p), "size": size}, nil
}

// ImportDocuments sends a document file to index in requests of about
// ChunkMB each, in the background, and returns the operation ID. The result
// lists the enqueued tasks; the documents are indexed when they succeed.
func (a *App) ImportDocuments(name, index string, o ImportOptions) (string, error) {
	s, err := a.srv(name)
	if err != nil {
		return "", err
	}
	method := http.MethodPost
	if o.Update {
		method = http.MethodPut
	}
	path := "/indexes/" + url.PathEscape(index) + "/documents"
	if err := checkWrite(s, method, path); err != nil {
		return "", err
	}
	if o.Format == "" {
		o.Format = meili.FormatOf(o.Path)
	}
	switch o.Format {
	case meili.FormatJSON, meili.FormatNDJSON, meili.FormatCSV:
	default:
		return "", i18n.Errorf("imp.badformat", o.Format)
	}
	var delim rune
	if o.Format == meili.FormatCSV {
		r := []rune(o.CSVDelimiter)
		switch {
		case len(r) == 1:
			delim = r[0]
		case o.CSVDelimiter == "" && filepath.Ext(o.Path) == ".tsv":
			delim = '\t'
		case o.CSVDelimiter == "":
		default:
			return "", i18n.Errorf("imp.baddelim", o.CSVDelimiter)
		}
	}
	q := url.Values{}
	if o.PrimaryKey != "" {
		q.Set("primaryKey", o.PrimaryKey)
	}
	if delim != 0 && delim != ',' {
		q.Set("csvDelimiter", string(delim))
	}
	if len(q) > 0 {
		path += "?" + q.Encode()
	}
	chunk := o.ChunkMB
	if chunk <= 0 || chunk > 90 {
		chunk = 20
	}
	f, err := os.Open(o.Path)
	if err != nil {
		return "", err
	}
	fi, err := f.Stat()
	if err != nil {
		f.Close()
		return "", err
	}
	return a.startOp(s, func(ctx context.Context, progress progressFunc, res *OpDone) error {
		defer f.Close()
		cr := &countingReader{r: f}
		total := fi.Size()
		// send enqueues one chunk; its errors are told apart from errors in the file.
		send := func(c meili.Chunk) error {
			rctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
			defer cancel()
			resp, err := s.client.Send(rctx, meili.Request{Method: method, Path: path,
				Body: bytes.NewReader(c.Body), ContentType: meili.ContentType(o.Format)}, 1<<20)
			if err != nil {
				return err
			}
			if err := meili.AsError(resp); err != nil {
				return err
			}
			var t struct {
				TaskUID uint64 `json:"taskUid"`
			}
			if err := json.Unmarshal(resp.Body, &t); err != nil {
				return err
			}
			res.Tasks = append(res.Tasks, t.TaskUID)
			res.Docs += int64(c.Docs)
			progress(cr.n, total, res.Docs)
			return nil
		}
		var sendErr error
		err := meili.Split(cr, o.Format, delim, chunk<<20, func(c meili.Chunk) error {
			if err := ctx.Err(); err != nil {
				return err
			}
			sendErr = send(c)
			return sendErr
		})
		if err != nil && err != sendErr && ctx.Err() == nil {
			// The file itself is broken: say so, with where it stopped.
			return tr(err, "imp.badfile", o.Format, res.Docs, err)
		}
		return err
	}), nil
}

type countingReader struct {
	r io.Reader
	n int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
	return n, err
}

// ---------- Export ----------

// ExportOptions controls a document export.
type ExportOptions struct {
	Filter string   `json:"filter"` // Meilisearch filter expression, optional
	Fields []string `json:"fields"` // optional
	Format string   `json:"format"` // json | ndjson
}

// exportPage is the number of documents fetched per request.
const exportPage = 1000

// ExportDocuments asks for a file and writes the documents of index (those
// matching Filter) to it in the background. It returns the operation ID, or
// "" when the user cancelled the file dialog.
func (a *App) ExportDocuments(name, index string, o ExportOptions) (string, error) {
	s, err := a.srv(name)
	if err != nil {
		return "", err
	}
	defer a.hold(s)() // the file dialog may stay open for long
	if o.Format != meili.FormatNDJSON {
		o.Format = meili.FormatJSON
	}
	p, err := saveFileDialog(a.ctx, runtime.SaveDialogOptions{
		Title: i18n.T("dlg.export"), DefaultFilename: index + "." + o.Format,
	})
	if err != nil || p == "" {
		return "", err
	}
	return a.exportTo(s, index, o, p), nil
}

func (a *App) exportTo(s *server, index string, o ExportOptions, p string) string {
	return a.startOp(s, func(ctx context.Context, progress progressFunc, res *OpDone) error {
		res.Path = p
		tmp, err := os.CreateTemp(filepath.Dir(p), ".export-*")
		if err != nil {
			return err
		}
		defer os.Remove(tmp.Name()) // no-op after the rename
		w := bufio.NewWriterSize(tmp, 1<<20)
		err = exportDocs(ctx, s.client, index, o, w, func(done, total int64) {
			res.Docs = done
			progress(done, total, done)
		})
		if err == nil {
			err = w.Flush()
		}
		if cerr := tmp.Close(); err == nil {
			err = cerr
		}
		if err != nil {
			return err
		}
		return os.Rename(tmp.Name(), p)
	})
}

// exportDocs pages through POST /indexes/{index}/documents/fetch and writes
// the documents unchanged (numbers keep their text).
func exportDocs(ctx context.Context, c *meili.Client, index string, o ExportOptions, w io.Writer, progress func(done, total int64)) error {
	path := "/indexes/" + url.PathEscape(index) + "/documents/fetch"
	var done int64
	if o.Format == meili.FormatJSON {
		io.WriteString(w, "[")
	}
	for offset := 0; ; offset += exportPage {
		req := map[string]any{"offset": offset, "limit": exportPage}
		if o.Filter != "" {
			req["filter"] = o.Filter
		}
		if len(o.Fields) > 0 {
			req["fields"] = o.Fields
		}
		body, _ := json.Marshal(req)
		rctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		out, err := c.Call(rctx, http.MethodPost, path, body)
		cancel()
		if err != nil {
			return err
		}
		var page struct {
			Results []json.RawMessage `json:"results"`
			Total   int64             `json:"total"`
		}
		if err := json.Unmarshal(out, &page); err != nil {
			return err
		}
		for _, d := range page.Results {
			if o.Format == meili.FormatJSON {
				if done > 0 {
					io.WriteString(w, ",")
				}
				io.WriteString(w, "\n")
				w.Write(d)
			} else {
				w.Write(d)
				io.WriteString(w, "\n")
			}
			done++
		}
		progress(done, page.Total)
		if len(page.Results) < exportPage {
			break
		}
	}
	if o.Format == meili.FormatJSON {
		if done > 0 {
			io.WriteString(w, "\n")
		}
		io.WriteString(w, "]\n")
	}
	return nil
}

// ---------- Tenant tokens ----------

// TenantToken signs a tenant token (a JWT, HS256) with an API key, as the
// Meilisearch SDKs do. searchRules is JSON; expiresAt is a Unix time, 0 for
// no expiry.
func (a *App) TenantToken(apiKey, apiKeyUID, searchRules string, expiresAt int64) (string, error) {
	if apiKey == "" || apiKeyUID == "" {
		return "", i18n.Errorf("tok.nokey")
	}
	var rules json.RawMessage
	if err := json.Unmarshal([]byte(searchRules), &rules); err != nil {
		return "", i18n.Errorf("tok.badrules", err)
	}
	claims := map[string]any{"searchRules": rules, "apiKeyUid": apiKeyUID}
	if expiresAt > 0 {
		if expiresAt <= time.Now().Unix() {
			return "", i18n.Errorf("tok.past")
		}
		claims["exp"] = expiresAt
	}
	enc := base64.RawURLEncoding
	head := enc.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	payload, _ := json.Marshal(claims)
	msg := head + "." + enc.EncodeToString(payload)
	mac := hmac.New(sha256.New, []byte(apiKey))
	mac.Write([]byte(msg))
	return msg + "." + enc.EncodeToString(mac.Sum(nil)), nil
}

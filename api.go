package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/wailsapp/wails/v2/pkg/runtime"

	"github.com/cornyk/meilisearch-manager/internal/i18n"
	"github.com/cornyk/meilisearch-manager/internal/meili"
)

// The frontend works with the Meilisearch API directly: it sends JSON text
// through Call and parses the answers itself (losslessly, so that large
// numeric IDs survive). The backend adds the API key, the tunnel, read-only
// checks and readable errors.

// ServerInfo is what Connect learns about a server.
type ServerInfo struct {
	Version      string `json:"version"` // empty when the key may not read /version
	CommitDate   string `json:"commitDate"`
	Health       string `json:"health"`       // "available" when healthy
	HealthError  string `json:"healthError"`  // /health failed with 5xx (e.g. after a task queue compaction)
	Experimental string `json:"experimental"` // JSON of /experimental-features, empty when not allowed
	KeyError     string `json:"keyError"`     // why /version failed (the API key), if it did
}

// serverInfo checks that the server answers and reads its version and
// experimental features. A key that may not read them still connects:
// search-only keys are useful too.
func (a *App) serverInfo(s *server) (*ServerInfo, error) {
	ctx, cancel := a.reqCtx()
	defer cancel()
	var h struct{ Status string }
	info := &ServerInfo{}
	var ae *meili.APIError
	// After a task queue compaction, /health answers 500 until the server is
	// restarted; the server still works for reading, so connect and warn.
	healthErr := s.client.Get(ctx, "/health", &h)
	if healthErr != nil {
		if !errors.As(healthErr, &ae) || ae.Status < 500 {
			return nil, apiError(healthErr)
		}
		info.HealthError = apiError(healthErr).Error()
	}
	info.Health = h.Status
	var v struct{ PkgVersion, CommitDate string }
	if err := s.client.Get(ctx, "/version", &v); err != nil {
		if !errors.As(err, &ae) {
			return nil, apiError(err)
		}
		if healthErr != nil { // not Meilisearch, or not working at all
			return nil, apiError(healthErr)
		}
		info.KeyError = apiError(err).Error()
	}
	info.Version, info.CommitDate = v.PkgVersion, v.CommitDate
	if b, err := s.client.Call(ctx, http.MethodGet, "/experimental-features", nil); err == nil {
		info.Experimental = string(b)
	}
	return info, nil
}

// checkWrite refuses changes on read-only connections.
func checkWrite(s *server, method, path string) error {
	if s.conn.ReadOnly && !meili.ReadOnly(method, path) {
		return i18n.Errorf("app.readonly", s.conn.Name)
	}
	return nil
}

// Call sends one API request to server name and returns the answer's body
// (JSON text). Error answers become readable errors.
func (a *App) Call(name, method, path, body string) (string, error) {
	s, err := a.srv(name)
	if err != nil {
		return "", err
	}
	method = strings.ToUpper(method)
	if err := checkWrite(s, method, path); err != nil {
		return "", err
	}
	ctx, cancel := a.reqCtx()
	defer cancel()
	// No body at all (and no Content-Type) when there is nothing to send:
	// routes such as POST /dumps take none.
	var b []byte
	if body != "" {
		b = []byte(body)
	}
	out, err := s.client.Call(ctx, method, path, b)
	if err != nil {
		return "", apiError(err)
	}
	return string(out), nil
}

// ---------- Request console ----------

// ConsoleRequest is a request typed in the console.
type ConsoleRequest struct {
	Method      string `json:"method"`
	Path        string `json:"path"`
	Body        string `json:"body"`
	ContentType string `json:"contentType"`
}

// ConsoleResponse is the raw answer shown in the console.
type ConsoleResponse struct {
	Status     int         `json:"status"`
	StatusText string      `json:"statusText"`
	Headers    [][2]string `json:"headers"`
	Body       string      `json:"body"`
	Size       int         `json:"size"`
	Truncated  bool        `json:"truncated"`
	Canceled   bool        `json:"canceled"` // cancelled by the user; Body is what arrived until then
	Ms         int64       `json:"ms"`
}

// consoleLimit bounds the answer shown in the console.
const consoleLimit = 16 << 20

// consoleTimeout bounds console requests; streaming routes (tasks/stream,
// logs/stream) stop then and show what arrived.
const consoleTimeout = 5 * time.Minute

// ConsoleSend sends a request typed in the console and returns the raw answer,
// error statuses included. One request runs at a time per connection; it can
// be stopped with ConsoleCancel.
func (a *App) ConsoleSend(name string, r ConsoleRequest) (*ConsoleResponse, error) {
	s, err := a.srv(name)
	if err != nil {
		return nil, err
	}
	r.Method = strings.ToUpper(strings.TrimSpace(r.Method))
	r.Path = strings.TrimSpace(r.Path)
	if !strings.HasPrefix(r.Path, "/") {
		r.Path = "/" + r.Path
	}
	switch r.Method {
	case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
	default:
		return nil, i18n.Errorf("api.badmethod", r.Method)
	}
	if err := checkWrite(s, r.Method, r.Path); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(a.ctx, consoleTimeout)
	defer cancel()
	s.consoleMu.Lock()
	if s.consoleCancel != nil {
		s.consoleCancel()
	}
	s.consoleSeq++
	seq := s.consoleSeq
	var userCanceled bool
	s.consoleCancel = func() { userCanceled = true; cancel() }
	s.consoleMu.Unlock()
	defer func() {
		s.consoleMu.Lock()
		if s.consoleSeq == seq {
			s.consoleCancel = nil
		}
		s.consoleMu.Unlock()
	}()

	req := meili.Request{Method: r.Method, Path: r.Path, ContentType: r.ContentType}
	if r.Body != "" {
		req.Body = strings.NewReader(r.Body)
	}
	resp, err := s.client.Send(ctx, req, consoleLimit)
	if err != nil {
		if errors.Is(err, meili.ErrBadPath) {
			return nil, i18n.Errorf("api.badpath", r.Path)
		}
		if ctx.Err() != nil {
			s.consoleMu.Lock()
			u := userCanceled
			s.consoleMu.Unlock()
			if u {
				return nil, i18n.Errorf("app.consolecancel")
			}
		}
		return nil, apiError(err)
	}
	out := &ConsoleResponse{
		Status: resp.Status, StatusText: http.StatusText(resp.Status), Size: len(resp.Body),
		Truncated: resp.Truncated, Ms: resp.Duration.Milliseconds(), Canceled: ctx.Err() != nil,
	}
	body := resp.Body
	if !utf8.Valid(body) {
		body = []byte(strings.ToValidUTF8(string(body), "�"))
	}
	out.Body = string(body)
	keys := make([]string, 0, len(resp.Header))
	for k := range resp.Header {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		for _, v := range resp.Header[k] {
			out.Headers = append(out.Headers, [2]string{k, v})
		}
	}
	return out, nil
}

// ConsoleCancel stops the running console request of server name.
func (a *App) ConsoleCancel(name string) {
	a.mu.Lock()
	s := a.servers[name]
	a.mu.Unlock()
	if s == nil {
		return
	}
	s.consoleMu.Lock()
	if s.consoleCancel != nil {
		s.consoleCancel()
	}
	s.consoleMu.Unlock()
}

// ---------- Small helpers ----------

// CopyText puts text on the clipboard.
func (a *App) CopyText(text string) error {
	return runtime.ClipboardSetText(a.ctx, text)
}

// SaveText saves text to a file the user picks. It returns the path, or ""
// when the user cancelled.
func (a *App) SaveText(defaultName, text string) (string, error) {
	p, err := runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{
		Title: i18n.T("dlg.save"), DefaultFilename: defaultName,
	})
	if err != nil || p == "" {
		return "", err
	}
	return p, os.WriteFile(p, []byte(text), 0o600)
}

// PrettyJSON indents JSON text without changing numbers or key order.
// Invalid JSON is returned unchanged.
func (a *App) PrettyJSON(text string) string {
	var buf bytes.Buffer
	if json.Indent(&buf, []byte(text), "", "  ") != nil {
		return text
	}
	return buf.String()
}

// Package meili is a small HTTP client for the Meilisearch API. It does not
// model the API: callers send JSON text and get JSON text back, so that every
// route (also ones added by newer Meilisearch versions) can be used and
// numbers keep their exact text (document IDs may exceed 2^53).
package meili

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"syscall"
	"time"
)

// DialFunc opens a TCP connection to the server (directly or through a tunnel).
type DialFunc func(ctx context.Context, addr string) (net.Conn, error)

// Client talks to one Meilisearch server.
type Client struct {
	base *url.URL
	key  string
	http *http.Client
	tr   *http.Transport
}

// MaxBody bounds the response bodies that are read into memory.
const MaxBody = 64 << 20

// New returns a client for the server at baseURL (scheme, host, optional path).
func New(baseURL, apiKey string, dial DialFunc, skipTLSVerify bool) (*Client, error) {
	u, err := url.Parse(strings.TrimRight(baseURL, "/"))
	if err != nil {
		return nil, err
	}
	tr := &http.Transport{
		Proxy:                 nil, // the jump host is the only way in; never an environment proxy
		MaxIdleConnsPerHost:   4,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 0, // bounded by the request context
		ForceAttemptHTTP2:     true,
	}
	if dial != nil {
		tr.DialContext = func(ctx context.Context, _, addr string) (net.Conn, error) { return dial(ctx, addr) }
	}
	if skipTLSVerify {
		tr.TLSClientConfig = &tls.Config{InsecureSkipVerify: true} //nolint:gosec // asked for in the config
	}
	return &Client{base: u, key: apiKey, tr: tr, http: &http.Client{
		Transport: tr,
		// Redirects would re-send the API key to wherever they point.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}, nil
}

// Close drops idle connections.
func (c *Client) Close() { c.tr.CloseIdleConnections() }

// Request is one API call. Path starts with "/" and may carry a query string;
// it is relative to the base URL.
type Request struct {
	Method      string
	Path        string
	Body        io.Reader
	ContentType string // default application/json when there is a body
}

// Response is the raw answer of the server.
type Response struct {
	Status    int
	Header    http.Header
	Body      []byte
	Truncated bool // the body was longer than the limit and was cut
	Duration  time.Duration
}

// APIError is an error answer of Meilisearch ({"message","code","type","link"}),
// or any other non-2xx answer (for example from a reverse proxy).
type APIError struct {
	Status  int
	Message string
	Code    string
	Type    string
	Link    string
}

func (e *APIError) Error() string {
	if e.Code != "" {
		return fmt.Sprintf("%s (%s)", e.Message, e.Code)
	}
	return fmt.Sprintf("HTTP %d: %s", e.Status, e.Message)
}

// ErrBadPath is returned for paths that are not plain API paths.
var ErrBadPath = errors.New("bad API path")

// URL returns the absolute URL for path (which may carry a query).
func (c *Client) URL(path string) (string, error) {
	p, q, _ := strings.Cut(path, "?")
	if !strings.HasPrefix(p, "/") || strings.HasPrefix(p, "//") || strings.ContainsAny(p, " \t") || strings.ContainsAny(path, "\r\n#") {
		return "", ErrBadPath
	}
	for _, seg := range strings.Split(p, "/") {
		if s, err := url.PathUnescape(seg); err != nil || s == ".." || s == "." {
			return "", ErrBadPath
		}
	}
	u := *c.base
	u.RawPath = ""
	u.Path = ""
	s := u.String() + strings.TrimRight(c.base.EscapedPath(), "/") + p
	if q != "" {
		// Queries typed by hand often hold spaces and quotes (?q=hello world).
		s += "?" + strings.NewReplacer(" ", "%20", `"`, "%22").Replace(q)
	}
	return s, nil
}

// Send performs r and reads at most limit bytes of the answer (MaxBody when
// limit is 0). Non-2xx answers are returned as responses, not errors.
func (c *Client) Send(ctx context.Context, r Request, limit int64) (*Response, error) {
	u, err := c.URL(r.Path)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, r.Method, u, r.Body)
	if err != nil {
		return nil, err
	}
	if r.Body != nil {
		ct := r.ContentType
		if ct == "" {
			ct = "application/json"
		}
		req.Header.Set("Content-Type", ct)
	}
	req.Header.Set("Accept", "application/json, */*")
	if c.key != "" {
		req.Header.Set("Authorization", "Bearer "+c.key)
	}
	start := time.Now()
	resp, err := c.http.Do(req)
	// A kept-alive connection may have been closed by the server, a proxy or a
	// dropped tunnel meanwhile. Reading requests are sent once more on a new
	// connection (Go only does this itself for GET).
	if err != nil && staleConn(err) && ctx.Err() == nil && ReadOnly(r.Method, r.Path) && (req.Body == nil || req.GetBody != nil) {
		if req, err = c.retryRequest(ctx, req); err == nil {
			resp, err = c.http.Do(req)
		}
	}
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if limit <= 0 {
		limit = MaxBody
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	out := &Response{Status: resp.StatusCode, Header: resp.Header, Duration: time.Since(start)}
	if int64(len(body)) > limit {
		body, out.Truncated = body[:limit], true
	}
	out.Body = body
	// A cancelled or timed-out stream (tasks/stream, logs/stream) still returns
	// what arrived.
	if err != nil && !(out.Truncated || ctx.Err() != nil && len(body) > 0) {
		return nil, err
	}
	return out, nil
}

// staleConn reports errors of a connection that broke before an answer came.
func staleConn(err error) bool {
	return errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, syscall.ECONNRESET) ||
		errors.Is(err, net.ErrClosed) || errors.Is(err, syscall.EPIPE)
}

func (c *Client) retryRequest(ctx context.Context, old *http.Request) (*http.Request, error) {
	req := old.Clone(ctx)
	if old.GetBody != nil {
		body, err := old.GetBody()
		if err != nil {
			return nil, err
		}
		req.Body = body
	}
	return req, nil
}

// Call performs a JSON request and returns the body of a 2xx answer. Other
// answers become *APIError.
func (c *Client) Call(ctx context.Context, method, path string, body []byte) ([]byte, error) {
	r := Request{Method: method, Path: path}
	if body != nil {
		r.Body = bytes.NewReader(body)
	}
	resp, err := c.Send(ctx, r, 0)
	if err != nil {
		return nil, err
	}
	if err := AsError(resp); err != nil {
		return nil, err
	}
	if resp.Truncated {
		return nil, fmt.Errorf("response larger than %d MB", MaxBody>>20)
	}
	return resp.Body, nil
}

// AsError returns the *APIError for a non-2xx response, nil otherwise.
func AsError(r *Response) error {
	if r.Status >= 200 && r.Status < 300 {
		return nil
	}
	e := &APIError{Status: r.Status}
	var m struct{ Message, Code, Type, Link string }
	if json.Unmarshal(r.Body, &m) == nil && m.Message != "" {
		e.Message, e.Code, e.Type, e.Link = m.Message, m.Code, m.Type, m.Link
		return e
	}
	msg := strings.TrimSpace(string(r.Body))
	if len(msg) > 300 {
		msg = msg[:300] + "…"
	}
	if msg == "" {
		msg = http.StatusText(r.Status)
	}
	e.Message = msg
	return e
}

// Get calls GET path and decodes the JSON answer into v.
func (c *Client) Get(ctx context.Context, path string, v any) error {
	b, err := c.Call(ctx, http.MethodGet, path, nil)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}

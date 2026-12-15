package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/cornyk/meilisearch-manager/internal/config"
	"github.com/cornyk/meilisearch-manager/internal/i18n"
	"github.com/cornyk/meilisearch-manager/internal/meili"
	"github.com/cornyk/meilisearch-manager/internal/tunnel"
)

// Each failure of a connection has a message that says what to do about it.
func TestConnectionErrorMessages(t *testing.T) {
	inEnglish(t)
	timeout := &net.OpError{Op: "dial", Err: os.ErrDeadlineExceeded}
	for name, tc := range map[string]struct {
		err  error
		want string
	}{
		"dns":      {dialError("h:1", &net.DNSError{Name: "h"}), i18n.T("net.dns", "h")},
		"refused":  {dialError("h:1", syscall.ECONNREFUSED), i18n.T("net.refused", "h:1")},
		"timeout":  {dialError("h:1", timeout), i18n.T("net.timeout", "h:1")},
		"deadline": {dialError("h:1", context.DeadlineExceeded), i18n.T("net.timeout", "h:1")},
		"other":    {dialError("h:1", errors.New("odd")), i18n.T("net.other", "h:1", "odd")},
		"key changed": {tunnelError("j:22", "t:1", "agent", "", &tunnel.HostKeyError{Host: "j", KeyType: "ed", Fingerprint: "SHA256:x", Changed: true}),
			i18n.T("ssh.changed", "j", "ed", "SHA256:x")},
		"key unknown":    {tunnelError("j:22", "t:1", "agent", "", &tunnel.HostKeyError{Host: "j"}), i18n.T("ssh.unknownkey", "j")},
		"no agent keys":  {tunnelError("j:22", "t:1", "agent", "", tunnel.ErrNoAgentKeys), i18n.T("ssh.noagent")},
		"no password":    {tunnelError("j:22", "t:1", "password", "", tunnel.ErrNoAuth), i18n.T("ssh.noauth")},
		"passphrase":     {tunnelError("j:22", "t:1", "key", "k", tunnel.ErrNeedsPassphrase), i18n.T("ssh.passphrase")},
		"key file":       {tunnelError("j:22", "t:1", "key", "k", os.ErrNotExist), i18n.T("ssh.keyfile", "k", os.ErrNotExist)},
		"login":          {tunnelError("j:22", "t:1", "key", "k", errors.New("ssh: unable to authenticate")), i18n.T("ssh.auth.key", "j:22")},
		"target":         {tunnelError("j:22", "t:1", "key", "k", &ssh.OpenChannelError{Message: "no route"}), i18n.T("ssh.target", "t:1", "no route")},
		"closed":         {tunnelError("j:22", "t:1", "key", "k", fmt.Errorf("ssh: handshake failed: %w", io.EOF)), i18n.T("ssh.closed", "j:22")},
		"handshake":      {tunnelError("j:22", "t:1", "key", "k", errors.New("ssh: handshake failed: odd")), i18n.T("ssh.jump", "j:22", "ssh: handshake failed: odd")},
		"jump":           {tunnelError("j:22", "t:1", "key", "k", errors.New("odd")), i18n.T("ssh.jump", "j:22", "odd")},
		"target timeout": {tunnelError("j:22", "t:1", "key", "", &tunnel.TargetError{Err: context.DeadlineExceeded}), i18n.T("ssh.targettimeout", "t:1")},
		"target odd":     {tunnelError("j:22", "t:1", "key", "", &tunnel.TargetError{Err: errors.New("odd")}), i18n.T("ssh.target", "t:1", "odd")},
		"no key":         {apiError(&meili.APIError{Status: 401, Code: "missing_authorization_header"}), i18n.T("api.nokey")},
		"bad key":        {apiError(&meili.APIError{Status: 403, Code: "invalid_api_key"}), i18n.T("api.badkey")},
		"api":            {apiError(&meili.APIError{Status: 404, Code: "index_not_found", Message: "gone"}), i18n.T("api.error", "gone", "index_not_found")},
		"proxy denies":   {apiError(&meili.APIError{Status: 403}), i18n.T("api.denied", 403)},
		"proxy fails":    {apiError(&meili.APIError{Status: 502, Message: "bad gateway"}), i18n.T("api.http", 502, "bad gateway")},
		"bad path":       {apiError(meili.ErrBadPath), i18n.T("api.badpath", "")},
		"lost":           {apiError(io.ErrUnexpectedEOF), i18n.T("net.lost", io.ErrUnexpectedEOF)},
		"certificate":    {apiError(&tls.CertificateVerificationError{Err: errors.New("expired")}), i18n.T("net.cert", "expired")},
		"no TLS":         {apiError(tls.RecordHeaderError{Msg: "x"}), i18n.T("net.nottls")},
		"no TLS (http)":  {apiError(&url.Error{Op: "Get", URL: "u", Err: errors.New("http: server gave HTTP response to HTTPS client")}), i18n.T("net.nottls")},
		"slow":           {apiError(timeout), i18n.T("net.slow")},
		"unknown":        {apiError(errors.New("odd")), "odd"},
		"explained":      {apiError(&url.Error{Op: "Get", URL: "u", Err: dialError("h:1", syscall.ECONNREFUSED)}), i18n.T("net.refused", "h:1")},
	} {
		if tc.err == nil || tc.err.Error() != tc.want || strings.Contains(tc.want, "%!") {
			t.Errorf("%s: got %q, want %q", name, tc.err, tc.want)
		}
	}
	for _, mode := range []string{"agent", "key", "password"} {
		if got := tunnelError("j:22", "t:1", mode, "", errors.New("unable to authenticate")).Error(); strings.HasPrefix(got, "ssh.auth.") {
			t.Errorf("no message for a failed login with %s", mode)
		}
	}
	// Cancelling is not an error to explain.
	for _, err := range []error{dialError("h", context.Canceled), tunnelError("j", "t", "key", "", context.Canceled), apiError(context.Canceled)} {
		if err != context.Canceled {
			t.Errorf("cancelled: %v", err)
		}
	}
	if apiError(nil) != nil {
		t.Error("no error must stay no error")
	}
}

// The loop started with the app closes idle connections and tells the UI.
func TestIdleLoop(t *testing.T) {
	d := fakeDesktop(t)
	writeConfig(t, "connections:\n  - {name: c, url: 'http://h:1'}\n")
	ctx, cancel := context.WithCancel(context.Background())
	a := NewApp()
	a.ctx, a.live = ctx, true
	a.LoadConfig()
	s, err := a.open("c")
	if err != nil {
		t.Fatal(err)
	}
	s.used = s.used.Add(-idleAfter)
	ended := make(chan bool)
	go func() { a.idleLoop(ctx, 5*time.Millisecond); close(ended) }()
	for i := 0; ; i++ {
		d.mu.Lock()
		n := len(d.events)
		d.mu.Unlock()
		if n > 0 {
			break
		}
		if i == 200 {
			t.Fatal("the idle connection was not closed")
		}
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	select {
	case <-ended:
	case <-time.After(5 * time.Second):
		t.Fatal("the loop does not end with the app")
	}
	if len(d.events) != 1 || d.events[0] != (event{"conn:idle", "c"}) {
		t.Fatalf("events: %v", d.events)
	}
}

func writeConfig(t *testing.T, yaml string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(p, []byte(yaml), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv(config.EnvConfigPath, p)
	return p
}

// wait returns the OpDone event of operation id.
func (d *desktop) wait(t *testing.T, id string) OpDone {
	t.Helper()
	if id == "" {
		t.Fatal("no operation was started")
	}
	for range 600 {
		d.mu.Lock()
		for _, e := range d.events {
			if o, ok := e.data.(OpDone); ok && e.name == "op:done" && o.ID == id {
				d.mu.Unlock()
				return o
			}
		}
		d.mu.Unlock()
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("%s did not end", id)
	return OpDone{}
}

// docServer keeps the requests it gets; it answers imports with task numbers
// and exports with two documents.
type docServer struct {
	*httptest.Server
	mu   sync.Mutex
	got  []string
	hang bool
}

func newDocServer(t *testing.T) *docServer {
	s := &docServer{}
	stop := make(chan struct{})
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		s.mu.Lock()
		s.got = append(s.got, r.Method+" "+r.URL.RequestURI()+" "+r.Header.Get("Content-Type")+" "+string(body))
		n, hang := len(s.got), s.hang
		s.mu.Unlock()
		switch {
		case hang:
			select {
			case <-stop:
			case <-r.Context().Done():
			}
		case strings.HasSuffix(r.URL.Path, "/documents/fetch"):
			w.Write([]byte(`{"results":[{"id":12345678901234567890},{"id":2}],"offset":0,"limit":1000,"total":2}`))
		case strings.Contains(r.URL.Path, "/broken/"):
			w.Write([]byte("not json"))
		case strings.Contains(r.URL.Path, "/missing/"):
			w.WriteHeader(404)
			w.Write([]byte(`{"message":"no such index","code":"index_not_found"}`))
		default:
			fmt.Fprintf(w, `{"taskUid":%d}`, n)
		}
	}))
	t.Cleanup(func() { close(stop); s.Close() })
	return s
}

func (s *docServer) last() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.got) == 0 {
		return ""
	}
	return s.got[len(s.got)-1]
}

// Import, export, save and copy through the file dialogs, as the UI does.
func TestDialogs(t *testing.T) {
	inEnglish(t)
	d := fakeDesktop(t)
	srv := newDocServer(t)
	writeConfig(t, fmt.Sprintf("connections:\n  - {name: c, url: %q}\n", srv.URL))
	a := NewApp()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a.startup(ctx)
	a.LoadConfig()
	dir := t.TempDir()
	write := func(name, body string) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}

	d.path = write("docs.csv", "id;name\n1;a\n")
	f, err := a.PickImportFile()
	if err != nil || f["format"] != "csv" || f["name"] != "docs.csv" || f["size"] != int64(12) {
		t.Fatalf("PickImportFile = %v, %v", f, err)
	}
	for name, tc := range map[string]struct {
		o    ImportOptions
		want string // the request
	}{
		"csv with options": {ImportOptions{Path: d.path, CSVDelimiter: ";", PrimaryKey: "id", Update: true}, "PUT /indexes/a%2Fb/documents?csvDelimiter=%3B&primaryKey=id text/csv id;name\n1;a\n"},
		"tsv":              {ImportOptions{Path: write("t.tsv", "id\tn\n1\tx\n")}, "POST /indexes/a%2Fb/documents?csvDelimiter=%09 text/csv id\tn\n1\tx\n"},
		"ndjson":           {ImportOptions{Path: write("n.jsonl", "{\"id\":1}\n")}, "POST /indexes/a%2Fb/documents application/x-ndjson {\"id\":1}\n"},
		"json":             {ImportOptions{Path: write("j.json", `[{"id":1}]`), ChunkMB: 500}, `POST /indexes/a%2Fb/documents application/json [{"id":1}]`},
	} {
		id, err := a.ImportDocuments("c", "a/b", tc.o)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		if o := d.wait(t, id); o.Error != "" || o.Docs != 1 || len(o.Tasks) != 1 {
			t.Errorf("%s: %+v", name, o)
		}
		if got := srv.last(); strings.TrimSpace(got) != strings.TrimSpace(tc.want) {
			t.Errorf("%s: sent %q, want %q", name, got, tc.want)
		}
	}
	for name, o := range map[string]ImportOptions{
		"format": {Path: d.path, Format: "xml"}, "delimiter": {Path: d.path, CSVDelimiter: "ab"}, "missing file": {Path: filepath.Join(dir, "none.json")},
	} {
		if _, err := a.ImportDocuments("c", "i", o); err == nil {
			t.Errorf("import with a bad %s must fail", name)
		}
	}
	if _, err := a.ImportDocuments("nope", "i", ImportOptions{Path: d.path}); err == nil {
		t.Error("import into an unknown connection must fail")
	}
	for _, index := range []string{"missing", "broken"} { // refused, or an answer that is no JSON
		if o := d.wait(t, mustID(t)(a.ImportDocuments("c", index, ImportOptions{Path: filepath.Join(dir, "j.json")}))); o.Error == "" || len(o.Tasks) != 0 {
			t.Errorf("import into %s: %+v", index, o)
		}
	}

	for format, want := range map[string]string{
		"json": `[{"id":12345678901234567890},{"id":2}]`, "ndjson": `{"id":12345678901234567890}{"id":2}`,
	} {
		d.path = filepath.Join(dir, "out."+format)
		id, err := a.ExportDocuments("c", "i", ExportOptions{Format: format, Filter: "x = 1", Fields: []string{"id"}})
		if err != nil {
			t.Fatal(err)
		}
		if o := d.wait(t, id); o.Error != "" || o.Docs != 2 || o.Path != d.path || d.offered != "i."+format {
			t.Fatalf("export %s: %+v, offered %q", format, o, d.offered)
		}
		b, _ := os.ReadFile(d.path)
		if got := strings.Join(strings.Fields(string(b)), ""); got != want {
			t.Errorf("exported %q, want %q", got, want)
		}
		if !strings.Contains(srv.last(), `"filter":"x = 1"`) {
			t.Errorf("the filter was not sent: %s", srv.last())
		}
	}
	d.path = filepath.Join(dir, "docs.csv", "x.json") // below a file
	if o := d.wait(t, mustID(t)(a.ExportDocuments("c", "i", ExportOptions{}))); o.Error == "" {
		t.Error("export into a file that is no folder must fail")
	}
	if _, err := a.ExportDocuments("nope", "i", ExportOptions{}); err == nil {
		t.Error("export from an unknown connection must fail")
	}

	d.path = filepath.Join(dir, "answer.json")
	if p, err := a.SaveText("r.json", "text"); err != nil || p != d.path || d.offered != "r.json" {
		t.Fatalf("SaveText = %q, %v", p, err)
	}
	if b, _ := os.ReadFile(d.path); string(b) != "text" {
		t.Fatalf("saved %q", b)
	}
	if err := a.CopyText("hello"); err != nil || d.clipboard != "hello" {
		t.Fatalf("CopyText: %q, %v", d.clipboard, err)
	}

	// Cancelled dialogs do nothing.
	d.path = ""
	if f, err := a.PickImportFile(); f != nil || err != nil {
		t.Errorf("import cancelled: %v, %v", f, err)
	}
	if id, err := a.ExportDocuments("c", "i", ExportOptions{}); id != "" || err != nil {
		t.Errorf("export cancelled: %q, %v", id, err)
	}
	if p, err := a.SaveText("r.json", "text"); p != "" || err != nil {
		t.Errorf("save cancelled: %q, %v", p, err)
	}

	// A running import can be cancelled; unknown operations are ignored.
	srv.mu.Lock()
	srv.hang = true
	srv.mu.Unlock()
	id := mustID(t)(a.ImportDocuments("c", "i", ImportOptions{Path: filepath.Join(dir, "j.json")}))
	time.Sleep(100 * time.Millisecond)
	a.CancelOp("other")
	a.CancelOp(id)
	if o := d.wait(t, id); !o.Canceled || o.Error != "" {
		t.Errorf("cancelled import: %+v", o)
	}
	a.CancelOp(id)
}

func mustID(t *testing.T) func(string, error) string {
	return func(id string, err error) string {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
}

func TestPrettyJSON(t *testing.T) {
	a := NewApp()
	if got := a.PrettyJSON(`{"b":12345678901234567890,"a":[1]}`); !strings.Contains(got, "\n  \"b\": 12345678901234567890,") || !json.Valid([]byte(got)) {
		t.Errorf("got %s", got)
	}
	if got := a.PrettyJSON("{oops"); got != "{oops" {
		t.Errorf("broken JSON must stay as it is: %s", got)
	}
}

// Testing a connection before it is saved, with the host key prompt.
func TestIntegrationTestConnection(t *testing.T) {
	urls := integration(t)
	inEnglish(t)
	t.Setenv("SSH_AUTH_SOCK", "")
	t.Setenv("HOME", t.TempDir())
	host := strings.TrimSuffix(os.Getenv("MSM_TEST_SSH"), ":22")
	writeConfig(t, fmt.Sprintf("connections:\n  - {name: s, url: %q, api_key: %q, ssh: {host: %s, user: %s, password: %q}}\n",
		urls[0], os.Getenv("MSM_TEST_MEILI_KEY"), host, os.Getenv("MSM_TEST_SSH_USER"), os.Getenv("MSM_TEST_SSH_PASSWORD")))
	a := NewApp()
	if st := a.LoadConfig(); st.Error != "" {
		t.Fatal(st.Error)
	}
	f, err := a.GetConnection("s")
	if err != nil || f.APIKey != "" || f.SSHPassword != "" {
		t.Fatalf("GetConnection = %+v, %v", f, err)
	}
	f.SecretsFrom = "s"
	test := func() *ConnectResult {
		t.Helper()
		r, err := a.TestConnection(*f)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	if r := test(); r.HostKey == nil {
		t.Fatalf("want a host key prompt, got %+v", r)
	}
	if err := a.TrustTestHostKey("SHA256:other"); err == nil {
		t.Fatal("another fingerprint was trusted")
	}
	if err := a.TrustTestHostKey(test().HostKey.Fingerprint); err != nil {
		t.Fatal(err)
	}
	if r := test(); r.Server == nil || r.Server.Version == "" || r.Server.KeyError != "" {
		t.Fatalf("after trusting: %+v", r)
	}
	f.URL = "http://" + host + ":1"
	if _, err := a.TestConnection(*f); err == nil {
		t.Fatal("an unreachable server passed the test")
	}
}

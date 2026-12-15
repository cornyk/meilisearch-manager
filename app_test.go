package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cornyk/meilisearch-manager/internal/i18n"
	"github.com/cornyk/meilisearch-manager/internal/meili"
)

// newApp returns an app whose config file holds yaml.
func newApp(t *testing.T, yaml string) *App {
	t.Helper()
	p := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(p, []byte(yaml), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MSM_CONFIG", p)
	a := NewApp()
	if st := a.LoadConfig(); st.Error != "" {
		t.Fatalf("config: %s", st.Error)
	}
	t.Cleanup(func() { a.shutdown(context.Background()) })
	return a
}

func english(t *testing.T) {
	i18n.Set("en")
	t.Cleanup(func() { i18n.Set("zh-CN") })
}

func TestAPIErrorMessages(t *testing.T) {
	english(t)
	for _, tc := range []struct {
		err  error
		want string
	}{
		{&meili.APIError{Status: 401, Code: "missing_authorization_header", Message: "x"}, "requires an API key"},
		{&meili.APIError{Status: 403, Code: "invalid_api_key", Message: "x"}, "API key is invalid"},
		{&meili.APIError{Status: 404, Code: "index_not_found", Message: "Index `a` not found."}, "Meilisearch error: Index `a` not found. (index_not_found)"},
		{&meili.APIError{Status: 403, Message: "Forbidden"}, "refused the request (HTTP 403)"},
		{&meili.APIError{Status: 502, Message: "Bad Gateway"}, "HTTP 502: Bad Gateway"},
		{context.DeadlineExceeded, "did not answer in time"},
	} {
		if got := apiError(tc.err).Error(); !strings.Contains(got, tc.want) {
			t.Errorf("apiError(%v) = %q, want %q", tc.err, got, tc.want)
		}
	}
}

// fakeServer answers like Meilisearch for the routes the tests use; /slow
// hangs until the request is cancelled.
func fakeServer(t *testing.T) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/health":
			w.Write([]byte(`{"status":"available"}`))
		case "/version":
			if r.Header.Get("Authorization") != "Bearer admin" {
				w.WriteHeader(403)
				w.Write([]byte(`{"message":"The provided API key is invalid.","code":"invalid_api_key","type":"auth","link":""}`))
				return
			}
			w.Write([]byte(`{"pkgVersion":"1.57.0","commitDate":"unknown"}`))
		case "/slow":
			<-r.Context().Done()
		case "/indexes/a/search":
			w.Write([]byte(`{"hits":[{"id":12345678901234567890}]}`))
		default:
			w.WriteHeader(404)
			w.Write([]byte(`{"message":"not found","code":"not_found","type":"invalid_request","link":""}`))
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestConsoleAndReadOnly(t *testing.T) {
	english(t)
	srv := fakeServer(t)
	a := newApp(t, fmt.Sprintf("connections:\n  - {name: rw, url: %q, api_key: admin}\n  - {name: ro, url: %q, api_key: search, read_only: true}\n", srv.URL, srv.URL))

	r, err := a.Connect("rw")
	if err != nil || r.Server.Version != "1.57.0" || r.Server.KeyError != "" {
		t.Fatalf("Connect = %+v, %v", r, err)
	}
	// A key that may not read /version still connects (search-only keys).
	r, err = a.Connect("ro")
	if err != nil || r.Server.Version != "" || !strings.Contains(r.Server.KeyError, "invalid") {
		t.Fatalf("Connect(search key) = %+v, %v", r.Server, err)
	}

	// The console returns error statuses as answers, not errors.
	resp, err := a.ConsoleSend("rw", ConsoleRequest{Method: "get", Path: "nope"})
	if err != nil || resp.Status != 404 || !strings.Contains(resp.Body, "not_found") {
		t.Fatalf("console 404 = %+v, %v", resp, err)
	}
	if _, err := a.ConsoleSend("rw", ConsoleRequest{Method: "TRACE", Path: "/"}); err == nil {
		t.Fatal("unknown methods must be refused")
	}
	if _, err := a.ConsoleSend("rw", ConsoleRequest{Method: "GET", Path: "/a/../keys"}); err == nil || !strings.Contains(err.Error(), "Invalid request path") {
		t.Fatalf("bad path: %v", err)
	}

	// Read-only connections allow reading requests only.
	if out, err := a.Call("ro", "POST", "/indexes/a/search", `{"q":""}`); err != nil || !strings.Contains(out, "12345678901234567890") {
		t.Fatalf("search on a read-only connection: %q, %v", out, err)
	}
	for _, req := range [][2]string{{"POST", "/indexes"}, {"DELETE", "/indexes/a"}, {"PATCH", "/indexes/a/settings"}, {"POST", "/keys"}} {
		if _, err := a.Call("ro", req[0], req[1], "{}"); err == nil || !strings.Contains(err.Error(), "read-only") {
			t.Errorf("%s %s on a read-only connection: %v", req[0], req[1], err)
		}
		if _, err := a.ConsoleSend("ro", ConsoleRequest{Method: req[0], Path: req[1], Body: "{}"}); err == nil {
			t.Errorf("console %s %s on a read-only connection must fail", req[0], req[1])
		}
	}
	if _, err := a.ImportDocuments("ro", "a", ImportOptions{Path: "x.json"}); err == nil {
		t.Error("import on a read-only connection must fail")
	}

	// Cancelling a running console request.
	done := make(chan error, 1)
	go func() { _, err := a.ConsoleSend("rw", ConsoleRequest{Method: "GET", Path: "/slow"}); done <- err }()
	time.Sleep(200 * time.Millisecond)
	a.ConsoleCancel("rw")
	select {
	case err := <-done:
		if err == nil || !strings.Contains(err.Error(), "cancelled") {
			t.Fatalf("cancelled request: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("ConsoleCancel did not stop the request")
	}
}

func TestConnectErrors(t *testing.T) {
	english(t)
	srv := fakeServer(t)
	a := newApp(t, fmt.Sprintf("connections:\n  - {name: refused, url: \"http://127.0.0.1:1\"}\n  - {name: tls, url: %q}\n", strings.Replace(srv.URL, "http:", "https:", 1)))
	if _, err := a.Connect("refused"); err == nil || !strings.Contains(err.Error(), "connection refused") || strings.Contains(err.Error(), "Get \"") {
		t.Fatalf("refused: %v", err)
	}
	if _, err := a.Connect("tls"); err == nil || !strings.Contains(err.Error(), "plain HTTP") {
		t.Fatalf("https to an http server: %v", err)
	}
}

func TestTenantToken(t *testing.T) {
	tok, err := (&App{}).TenantToken("key", "6062abda-a5aa-4414-ac91-ecd7944c0f8d", `{"movies":{"filter":"genre = drama"}}`, time.Now().Add(time.Hour).Unix())
	if err != nil || strings.Count(tok, ".") != 2 {
		t.Fatalf("token %q, %v", tok, err)
	}
	if _, err := (&App{}).TenantToken("key", "uid", `{`, 0); err == nil {
		t.Fatal("bad rules must fail")
	}
	if _, err := (&App{}).TenantToken("key", "uid", `{}`, 1); err == nil {
		t.Fatal("an expiry in the past must fail")
	}
}

// ---------- Integration tests (scripts/test.sh) ----------

func integration(t *testing.T) []string {
	t.Helper()
	urls := os.Getenv("MSM_TEST_MEILI")
	if urls == "" {
		t.Skip("MSM_TEST_MEILI not set; skipping integration test")
	}
	return strings.Split(urls, ",")
}

// waitTask waits until task uid has finished and returns it.
func waitTask(t *testing.T, a *App, conn string, uid uint64) map[string]any {
	t.Helper()
	deadline := time.Now().Add(60 * time.Second)
	for time.Now().Before(deadline) {
		out, err := a.Call(conn, "GET", fmt.Sprintf("/tasks/%d", uid), "")
		if err != nil {
			t.Fatal(err)
		}
		var task map[string]any
		json.Unmarshal([]byte(out), &task)
		switch task["status"] {
		case "succeeded":
			return task
		case "failed", "canceled":
			t.Fatalf("task %d %s: %v", uid, task["status"], task["error"])
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatalf("task %d did not finish", uid)
	return nil
}

// enqueue sends a request that creates a task and waits for it.
func enqueue(t *testing.T, a *App, conn, method, path, body string) map[string]any {
	t.Helper()
	out, err := a.Call(conn, method, path, body)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	var r struct {
		TaskUID uint64 `json:"taskUid"`
	}
	json.Unmarshal([]byte(out), &r)
	return waitTask(t, a, conn, r.TaskUID)
}

func TestIntegrationLifecycle(t *testing.T) {
	english(t)
	key := os.Getenv("MSM_TEST_MEILI_KEY")
	for _, u := range integration(t) {
		t.Run(u, func(t *testing.T) {
			a := newApp(t, fmt.Sprintf("connections:\n  - {name: m, url: %q, api_key: %q}\n", u, key))
			r, err := a.Connect("m")
			if err != nil || r.Server.Version == "" || r.Server.Health != "available" || !strings.Contains(r.Server.Experimental, "metrics") {
				t.Fatalf("Connect = %+v, %v", r.Server, err)
			}
			idx := fmt.Sprintf("t%d", time.Now().UnixNano())
			path := "/indexes/" + idx
			enqueue(t, a, "m", "POST", "/indexes", `{"uid":"`+idx+`","primaryKey":"id"}`)
			t.Cleanup(func() { a.Call("m", "DELETE", path, "") })

			// Numeric IDs beyond 2^53 keep their digits on the way in and out.
			enqueue(t, a, "m", "POST", path+"/documents", `[{"id":12345678901234567890,"title":"Big","genre":"drama","n":1},{"id":2,"title":"Small","genre":"comedy","n":2},{"id":3,"title":"Third","genre":"drama","n":3}]`)
			out, err := a.Call("m", "GET", path+"/documents/12345678901234567890", "")
			if err != nil || !strings.Contains(out, `12345678901234567890`) {
				t.Fatalf("get document: %s, %v", out, err)
			}
			enqueue(t, a, "m", "PATCH", path+"/settings", `{"filterableAttributes":["genre","n"],"sortableAttributes":["n"]}`)
			out, err = a.Call("m", "POST", path+"/documents/fetch", `{"filter":"genre = drama","sort":["n:desc"],"limit":10}`)
			if err != nil || !strings.Contains(out, `"total":2`) || strings.Index(out, `"Third"`) > strings.Index(out, `"Big"`) {
				t.Fatalf("fetch with filter and sort: %s, %v", out, err)
			}
			out, err = a.Call("m", "POST", path+"/search", `{"q":"smal","facets":["genre"]}`)
			if err != nil || !strings.Contains(out, `"Small"`) || !strings.Contains(out, `"facetDistribution"`) {
				t.Fatalf("search: %s, %v", out, err)
			}
			enqueue(t, a, "m", "POST", path+"/documents/delete-batch", `[2]`)
			task := enqueue(t, a, "m", "POST", path+"/documents/delete", `{"filter":"genre = drama AND n = 3"}`)
			if d := task["details"].(map[string]any); d["deletedDocuments"].(float64) != 1 {
				t.Fatalf("delete by filter: %v", task)
			}

			// Import a file in several requests, then export it again.
			dir := t.TempDir()
			var nd strings.Builder
			for i := 10; i < 510; i++ {
				fmt.Fprintf(&nd, `{"id":%d,"title":"doc %d","genre":"g%d","pad":"%s"}`+"\n", i, i, i%3, strings.Repeat("p", 3000))
			}
			src := filepath.Join(dir, "docs.ndjson")
			os.WriteFile(src, []byte(nd.String()), 0o600)
			a.testEvents = make(chan any, 100)
			id, err := a.ImportDocuments("m", idx, ImportOptions{Path: src, ChunkMB: 1})
			if err != nil || id == "" {
				t.Fatalf("ImportDocuments: %q, %v", id, err)
			}
			res := lastOp(t, a)
			if res.Error != "" || res.Docs != 500 || len(res.Tasks) < 2 {
				t.Fatalf("import: %+v", res)
			}
			for _, uid := range res.Tasks {
				waitTask(t, a, "m", uid)
			}
			s, _ := a.srv("m")
			dst := filepath.Join(dir, "out.ndjson")
			a.exportTo(s, idx, ExportOptions{Format: meili.FormatNDJSON, Fields: []string{"id", "title"}}, dst)
			res = lastOp(t, a)
			data, _ := os.ReadFile(dst)
			lines := strings.Split(strings.TrimSpace(string(data)), "\n")
			if res.Error != "" || res.Docs != 501 || len(lines) != 501 || !strings.Contains(string(data), "12345678901234567890") || strings.Contains(string(data), "pad") {
				t.Fatalf("export: %+v, %d lines", res, len(lines))
			}
			jsonOut := filepath.Join(dir, "out.json")
			a.exportTo(s, idx, ExportOptions{Format: meili.FormatJSON, Filter: "title = x"}, jsonOut)
			if res = lastOp(t, a); res.Error == "" {
				// title is not filterable: Meilisearch refuses the filter.
				t.Fatalf("export with a filter on a non-filterable field must fail: %+v", res)
			}
			if _, err := os.Stat(jsonOut); err == nil {
				t.Fatal("a failed export must not leave a file")
			}

			// A tenant token signed with a search key searches only what its rules allow.
			out, err = a.Call("m", "POST", "/keys", `{"actions":["search"],"indexes":["`+idx+`"],"expiresAt":null}`)
			if err != nil {
				t.Fatal(err)
			}
			var k struct{ Key, UID string }
			json.Unmarshal([]byte(out), &k)
			t.Cleanup(func() { a.Call("m", "DELETE", "/keys/"+k.UID, "") })
			tok, err := a.TenantToken(k.Key, k.UID, `{"`+idx+`":{"filter":"genre = drama"}}`, 0)
			if err != nil {
				t.Fatal(err)
			}
			tc, _ := meili.New(u, tok, nil, false)
			b, err := tc.Call(context.Background(), "POST", path+"/search", []byte(`{"q":"","limit":1000}`))
			if err != nil || !strings.Contains(string(b), `"Big"`) || strings.Contains(string(b), `"doc 10"`) {
				t.Fatalf("search with tenant token: %.300s, %v", b, err)
			}
		})
	}
}

func lastOp(t *testing.T, a *App) OpDone {
	t.Helper()
	timeout := time.After(60 * time.Second)
	for {
		select {
		case ev := <-a.testEvents:
			if d, ok := ev.(OpDone); ok {
				return d
			}
		case <-timeout:
			t.Fatal("operation did not finish")
		}
	}
}

// Through the jump host, with each login method that works without a TTY.
func TestIntegrationSSH(t *testing.T) {
	english(t)
	urls := integration(t)
	jump := os.Getenv("MSM_TEST_SSH")
	host := strings.TrimSuffix(jump, ":22")
	key := os.Getenv("MSM_TEST_MEILI_KEY")
	t.Setenv("SSH_AUTH_SOCK", "")
	a := newApp(t, fmt.Sprintf(`connections:
  - name: pw
    url: %q
    api_key: %q
    ssh: {host: %s, user: %s, password: %q}
  - name: key
    url: %q
    api_key: %q
    ssh: {host: %s, user: %s, key_file: %q}
  - name: unreachable
    url: "http://%s:1"
    ssh: {host: %s, user: %s, password: %q}
`, urls[0], key, host, os.Getenv("MSM_TEST_SSH_USER"), os.Getenv("MSM_TEST_SSH_PASSWORD"),
		urls[len(urls)-1], key, host, os.Getenv("MSM_TEST_SSH_USER"), os.Getenv("MSM_TEST_SSH_KEY"),
		host, host, os.Getenv("MSM_TEST_SSH_USER"), os.Getenv("MSM_TEST_SSH_PASSWORD")))

	r, err := a.Connect("pw")
	if err != nil || r.HostKey == nil {
		t.Fatalf("first connection must ask for the host key: %+v, %v", r, err)
	}
	if err := a.TrustHostKey("pw", r.HostKey.Fingerprint); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"pw", "key"} {
		r, err = a.Connect(name)
		if err != nil || r.Server == nil || r.Server.Version == "" {
			t.Fatalf("Connect(%s) = %+v, %v", name, r, err)
		}
		if _, err := a.Call(name, "GET", "/indexes", ""); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
	}
	// A larger answer through the tunnel.
	resp, err := a.ConsoleSend("pw", ConsoleRequest{Method: "GET", Path: "/tasks?limit=1000"})
	if err != nil || resp.Status != 200 {
		t.Fatalf("console through the tunnel: %+v, %v", resp, err)
	}
	_, err = a.Connect("unreachable")
	if err == nil || !strings.Contains(err.Error(), "jump host cannot reach Meilisearch") {
		t.Fatalf("unreachable target: %v", err)
	}
}

// After Disconnect, the next request opens a new connection.
func TestIntegrationReconnect(t *testing.T) {
	english(t)
	urls := integration(t)
	a := newApp(t, fmt.Sprintf("connections:\n  - {name: m, url: %q, api_key: %q}\n", urls[0], os.Getenv("MSM_TEST_MEILI_KEY")))
	if _, err := a.Connect("m"); err != nil {
		t.Fatal(err)
	}
	a.Disconnect("m")
	if _, err := a.Call("m", "GET", "/version", ""); err != nil {
		t.Fatalf("after Disconnect the next call reconnects: %v", err)
	}
}

// The routes the UI uses for operations, keys and index management, on every
// tested version (paths and bodies as the frontend sends them).
func TestIntegrationUIRoutes(t *testing.T) {
	english(t)
	key := os.Getenv("MSM_TEST_MEILI_KEY")
	for _, u := range integration(t) {
		t.Run(u, func(t *testing.T) {
			a := newApp(t, fmt.Sprintf("connections:\n  - {name: m, url: %q, api_key: %q}\n", u, key))
			call := func(method, path, body string) string {
				t.Helper()
				out, err := a.Call("m", method, path, body)
				if err != nil {
					t.Fatalf("%s %s: %v", method, path, err)
				}
				return out
			}
			idx := fmt.Sprintf("r%d", time.Now().UnixNano())
			enqueue(t, a, "m", "POST", "/indexes", `{"uid":"`+idx+`"}`)
			t.Cleanup(func() { a.Call("m", "DELETE", "/indexes/"+idx+"-new", ""); a.Call("m", "DELETE", "/indexes/"+idx, "") })

			// Settings: per-setting reset routes are the kebab-case names.
			enqueue(t, a, "m", "PATCH", "/indexes/"+idx+"/settings", `{"stopWords":["a"],"searchCutoffMs":200,"distinctAttribute":"x"}`)
			for _, s := range []string{"stop-words", "search-cutoff-ms", "distinct-attribute", "displayed-attributes", "typo-tolerance"} {
				enqueue(t, a, "m", "DELETE", "/indexes/"+idx+"/settings/"+s, "")
			}
			if out := call("GET", "/indexes/"+idx+"/settings", ""); !strings.Contains(out, `"stopWords":[]`) || !strings.Contains(out, `"searchCutoffMs":null`) {
				t.Fatalf("reset settings: %s", out)
			}

			// Rename by swapping with a missing index, then rename back with PATCH uid.
			enqueue(t, a, "m", "POST", "/swap-indexes", `[{"indexes":["`+idx+`","`+idx+`-new"],"rename":true}]`)
			call("GET", "/indexes/"+idx+"-new", "")
			enqueue(t, a, "m", "PATCH", "/indexes/"+idx+"-new", `{"uid":"`+idx+`"}`)
			call("GET", "/indexes/"+idx, "")

			// Keys: create, rename, delete.
			out := call("POST", "/keys", `{"name":"t","description":null,"actions":["search","documents.get"],"indexes":["`+idx+`"],"expiresAt":"2099-01-01T00:00:00Z"}`)
			var k struct{ UID string }
			json.Unmarshal([]byte(out), &k)
			if out := call("PATCH", "/keys/"+k.UID, `{"name":"renamed","description":"d"}`); !strings.Contains(out, `"renamed"`) {
				t.Fatalf("rename key: %s", out)
			}
			call("DELETE", "/keys/"+k.UID, "")

			// Operations.
			enqueue(t, a, "m", "POST", "/dumps", "")
			enqueue(t, a, "m", "POST", "/snapshots", "")
			if out := call("PATCH", "/experimental-features", `{"metrics":true}`); !strings.Contains(out, `"metrics":true`) {
				t.Fatalf("experimental features: %s", out)
			}
			resp, err := a.ConsoleSend("m", ConsoleRequest{Method: "GET", Path: "/metrics"})
			if err != nil || resp.Status != 200 || !strings.Contains(resp.Body, "meilisearch_") {
				t.Fatalf("metrics: %+v, %v", resp, err)
			}
			call("PATCH", "/experimental-features", `{"metrics":false}`)
			call("GET", "/webhooks", "")
			call("GET", "/tasks?statuses=enqueued,processing&limit=1", "")
			call("GET", "/batches?limit=5", "")
			enqueue(t, a, "m", "DELETE", "/tasks?statuses=succeeded&types=dumpCreation", "")
			out = call("POST", "/tasks/cancel?statuses=enqueued&indexUids="+idx, "")
			if !strings.Contains(out, "taskUid") {
				t.Fatalf("cancel tasks: %s", out)
			}
		})
	}
}

// After a task queue compaction /health answers 500 but the server works:
// connect with a warning. A server that is not Meilisearch at all fails.
func TestConnectUnhealthy(t *testing.T) {
	english(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/health":
			w.WriteHeader(500)
			w.Write([]byte(`{"message":"The task queue was compacted; restart Meilisearch.","code":"internal","type":"internal","link":""}`))
			return
		case r.URL.Path == "/version":
			w.Write([]byte(`{"pkgVersion":"1.57.0"}`))
			return
		}
	}))
	defer srv.Close()
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(502)
		w.Write([]byte("Bad Gateway"))
	}))
	defer proxy.Close()
	a := newApp(t, fmt.Sprintf("connections:\n  - {name: m, url: %q}\n  - {name: p, url: %q}\n", srv.URL, proxy.URL))
	r, err := a.Connect("m")
	if err != nil || r.Server.Version != "1.57.0" || !strings.Contains(r.Server.HealthError, "compacted") {
		t.Fatalf("unhealthy server: %+v, %v", r, err)
	}
	if _, err := a.Connect("p"); err == nil || !strings.Contains(err.Error(), "HTTP 502") {
		t.Fatalf("a proxy error must fail the connection: %v", err)
	}
}

// A broken file stops the import with a message that says so.
func TestImportBrokenFile(t *testing.T) {
	english(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(202)
		w.Write([]byte(`{"taskUid":7}`))
	}))
	defer srv.Close()
	a := newApp(t, fmt.Sprintf("connections:\n  - {name: m, url: %q}\n", srv.URL))
	a.testEvents = make(chan any, 10)
	p := filepath.Join(t.TempDir(), "docs.json")
	os.WriteFile(p, []byte(`[{"id":1},{"id":2},{"id": oops}]`), 0o600)
	if _, err := a.ImportDocuments("m", "a", ImportOptions{Path: p}); err != nil {
		t.Fatal(err)
	}
	res := lastOp(t, a)
	if !strings.Contains(res.Error, "The file is not valid json") || res.Canceled {
		t.Fatalf("broken file: %+v", res)
	}
}

// More of what the UI sends, on every tested version: saving each setting back
// unchanged (what "edit a setting, then save" sends), embedders with vectors,
// similar documents and hybrid search, editing by function, facet search,
// batches, webhooks, the log level and task payloads.
func TestIntegrationUIRoutesMore(t *testing.T) {
	english(t)
	key := os.Getenv("MSM_TEST_MEILI_KEY")
	for _, u := range integration(t) {
		t.Run(u, func(t *testing.T) {
			a := newApp(t, fmt.Sprintf("connections:\n  - {name: m, url: %q, api_key: %q}\n", u, key))
			call := func(method, path, body string) string {
				t.Helper()
				out, err := a.Call("m", method, path, body)
				if err != nil {
					t.Fatalf("%s %s: %v", method, path, err)
				}
				return out
			}
			idx := fmt.Sprintf("m%d", time.Now().UnixNano())
			p := "/indexes/" + idx
			enqueue(t, a, "m", "POST", "/indexes", `{"uid":"`+idx+`","primaryKey":"id"}`)
			t.Cleanup(func() { a.Call("m", "DELETE", p, "") })

			// Every setting, sent back as GET returned it.
			var settings map[string]json.RawMessage
			json.Unmarshal([]byte(call("GET", p+"/settings", "")), &settings)
			for k, v := range settings {
				if k == "chat" { // needs the chatCompletions feature; checked below
					continue
				}
				enqueue(t, a, "m", "PATCH", p+"/settings", `{"`+k+`":`+string(v)+`}`)
			}

			// A user-provided embedder, documents with vectors, similar and hybrid search.
			enqueue(t, a, "m", "PATCH", p+"/settings", `{"filterableAttributes":["genre"],"embedders":{"default":{"source":"userProvided","dimensions":3}}}`)
			enqueue(t, a, "m", "POST", p+"/documents", `[
				{"id":1,"title":"red apple","genre":"fruit","_vectors":{"default":[1,0,0]}},
				{"id":2,"title":"green apple","genre":"fruit","_vectors":{"default":[0.9,0.1,0]}},
				{"id":3,"title":"blue car","genre":"vehicle","_vectors":{"default":[0,0,1]}}]`)
			out := call("POST", p+"/similar", `{"id":1,"embedder":"default","limit":1}`)
			if !strings.Contains(out, `"green apple"`) {
				t.Fatalf("similar: %s", out)
			}
			out = call("POST", p+"/search", `{"q":"apple","vector":[1,0,0],"hybrid":{"embedder":"default","semanticRatio":0.5},"showRankingScore":true}`)
			if !strings.Contains(out, `"red apple"`) {
				t.Fatalf("hybrid search: %s", out)
			}
			// Editing one embedder field sends only that field (the UI's embedder diff).
			enqueue(t, a, "m", "PATCH", p+"/settings", `{"embedders":{"default":{"distribution":{"mean":0.7,"sigma":0.3}}}}`)
			if out := call("GET", p+"/settings/embedders", ""); !strings.Contains(out, `"userProvided"`) || !strings.Contains(out, `"dimensions":3`) || !strings.Contains(out, `"mean":0.7`) {
				t.Fatalf("a partial embedder update must keep the other fields: %s", out)
			}
			out = call("POST", p+"/facet-search", `{"facetName":"genre","facetQuery":"fru"}`)
			if !strings.Contains(out, `"fruit"`) {
				t.Fatalf("facet search: %s", out)
			}
			out = call("POST", "/multi-search", `{"federation":{},"queries":[{"indexUid":"`+idx+`","q":"apple"},{"indexUid":"`+idx+`","q":"car"}]}`)
			if !strings.Contains(out, `"blue car"`) {
				t.Fatalf("federated multi-search: %s", out)
			}

			// Experimental routes, enabled for the test and disabled again.
			var feats map[string]any
			json.Unmarshal([]byte(call("GET", "/experimental-features", "")), &feats)
			enable := func(f string) bool {
				if _, ok := feats[f]; !ok {
					return false
				}
				call("PATCH", "/experimental-features", `{"`+f+`":true}`)
				t.Cleanup(func() { a.Call("m", "PATCH", "/experimental-features", `{"`+f+`":false}`) })
				return true
			}
			if enable("editDocumentsByFunction") {
				enqueue(t, a, "m", "POST", p+"/documents/edit", `{"function":"doc.title = doc.title.to_upper()","filter":"genre = vehicle"}`)
				if out := call("GET", p+"/documents/3", ""); !strings.Contains(out, `"BLUE CAR"`) {
					t.Fatalf("edit by function: %s", out)
				}
			}
			if enable("logsRoute") {
				call("POST", "/logs/stderr", `{"target":"info"}`)
			}
			if enable("chatCompletions") {
				// GET /settings only lists chat while the feature is on.
				var withChat map[string]json.RawMessage
				json.Unmarshal([]byte(call("GET", p+"/settings", "")), &withChat)
				if c, ok := withChat["chat"]; ok {
					enqueue(t, a, "m", "PATCH", p+"/settings", `{"chat":`+string(c)+`}`)
				}
			}
			task := enqueue(t, a, "m", "POST", p+"/documents", `[{"id":4,"title":"payload","_vectors":{"default":null}}]`)
			if enable("getTaskDocumentsRoute") {
				resp, err := a.ConsoleSend("m", ConsoleRequest{Method: "GET", Path: fmt.Sprintf("/tasks/%v/documents", task["uid"])})
				// Only enqueued or processing tasks still have their documents.
				if err != nil || !(resp.Status == 200 && strings.Contains(resp.Body, "payload") || resp.Status == 404 && strings.Contains(resp.Body, "task_file_not_found")) {
					t.Fatalf("task documents: %+v, %v", resp, err)
				}
			}
			if b, ok := task["batchUid"].(float64); ok {
				if out := call("GET", fmt.Sprintf("/batches/%d", int(b)), ""); !strings.Contains(out, `"stats"`) {
					t.Fatalf("batch: %s", out)
				}
			}

			// Webhooks: create, change, delete.
			out = call("POST", "/webhooks", `{"url":"http://127.0.0.1:9/hook","headers":{"X-Test":"1"}}`)
			var w struct{ UUID string }
			json.Unmarshal([]byte(out), &w)
			if w.UUID == "" {
				t.Fatalf("create webhook: %s", out)
			}
			call("PATCH", "/webhooks/"+w.UUID, `{"url":"http://127.0.0.1:9/hook2","headers":{}}`)
			call("DELETE", "/webhooks/"+w.UUID, "")
			if enable("network") {
				call("GET", "/network", "")
			}
			call("GET", p+"/stats", "")
		})
	}
}

// A connection not used for idleAfter is closed, unless an operation runs on
// it, and the next request opens it again.
func TestIdleAndDisconnect(t *testing.T) {
	english(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`{}`)) }))
	defer srv.Close()
	a := newApp(t, fmt.Sprintf("connections:\n  - {name: m, url: %q}\n", srv.URL))
	open := func() *server {
		a.mu.Lock()
		defer a.mu.Unlock()
		return a.servers["m"]
	}
	s, err := a.srv("m")
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	a.closeIdle(start.Add(idleAfter - time.Minute))
	if open() != s {
		t.Fatal("closed too early")
	}
	release := a.hold(s)
	a.closeIdle(start.Add(2 * idleAfter))
	if err := a.Disconnect("m"); err == nil || open() != s {
		t.Fatalf("closed during an operation: %v", err)
	}
	release()
	a.closeIdle(start.Add(2 * idleAfter))
	if open() != nil {
		t.Fatal("an idle connection must be closed")
	}
	if _, err := a.Call("m", "GET", "/stats", ""); err != nil || open() == nil {
		t.Fatalf("the next request must open it again: %v", err)
	}
	if err := a.Disconnect("m"); err != nil || open() != nil {
		t.Fatalf("Disconnect: %v", err)
	}
	if err := a.Disconnect("m"); err != nil {
		t.Fatalf("Disconnect twice: %v", err)
	}
}

// Editing one connection must not close the others, nor break an operation.
func TestReloadKeepsOthers(t *testing.T) {
	english(t)
	a := newApp(t, "connections:\n  - {name: m, url: \"http://127.0.0.1:1\"}\n  - {name: n, url: \"http://127.0.0.1:2\"}\n")
	s, err := a.srv("m")
	if err != nil {
		t.Fatal(err)
	}
	st, err := a.DeleteConnection("n")
	if err != nil || len(st.Kept) != 1 || st.Kept[0] != "m" {
		t.Fatalf("another connection was closed: %v, %v", st.Kept, err)
	}
	release := a.hold(s)
	if _, err := a.DeleteConnection("m"); err == nil {
		t.Fatal("deleted while an operation runs")
	}
	release()
	f, err := a.GetConnection("m")
	if err != nil {
		t.Fatal(err)
	}
	f.ReadOnly = true
	if st, err = a.SaveConnection("m", *f); err != nil || len(st.Kept) != 0 {
		t.Fatalf("a changed connection must be closed: %v, %v", st.Kept, err)
	}
}

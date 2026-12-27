package server

import (
	"bufio"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"noctuaplan/internal/model"
	"noctuaplan/internal/sample"
	"noctuaplan/internal/store"
)

type fixture struct {
	h    http.Handler
	app  *Server
	st   *store.Store
	data string
}

func newFixture(t *testing.T) fixture {
	t.Helper()
	data := t.TempDir()
	st, err := store.Open(data)
	if err != nil {
		t.Fatal(err)
	}
	web := fstest.MapFS{"index.html": {Data: []byte("<title>NoctuaPlan</title>")}, "assets/a.js": {Data: []byte("1")}}
	app := New(Config{Store: st, Web: web, AllowedHosts: []string{"localhost"}})
	return fixture{app.Handler(), app, st, data}
}

func expect(t *testing.T, w *httptest.ResponseRecorder, code int) string {
	t.Helper()
	if w.Code != code {
		t.Fatalf("status = %d, want %d: %s", w.Code, code, w.Body)
	}
	return w.Body.String()
}

func decode[T any](t *testing.T, body string) (v T) {
	t.Helper()
	if err := json.Unmarshal([]byte(body), &v); err != nil {
		t.Fatalf("%v: %s", err, body)
	}
	return v
}

type projectReply struct {
	Slug     string         `json:"slug"`
	Rev      string         `json:"rev"`
	Document model.Document `json:"document"`
}

func TestAPILifecycle(t *testing.T) {
	f := newFixture(t)
	for _, path := range []string{"/api/health", "/healthz"} {
		if body := expect(t, call(f.h, "GET", path, "", nil), 200); !strings.Contains(body, `"ok"`) {
			t.Error(path, body)
		}
	}
	if list := decode[[]store.Info](t, expect(t, call(f.h, "GET", "/api/projects", "", nil), 200)); len(list) != 0 {
		t.Fatalf("list = %v", list)
	}

	// First boot with seeding enabled: an empty data directory receives the sample, once.
	for range 2 {
		if err := sample.Seed(f.st); err != nil {
			t.Fatal(err)
		}
	}
	list := decode[[]store.Info](t, expect(t, call(f.h, "GET", "/api/projects", "", nil), 200))
	if len(list) != 1 || list[0].Slug != "sample-project" || list[0].Error != "" {
		t.Fatalf("list = %+v", list)
	}

	created := decode[projectReply](t, expect(t, call(f.h, "POST", "/api/projects", `{"name":"Alpha"}`, nil), 201))
	got := decode[projectReply](t, expect(t, call(f.h, "GET", "/api/projects/alpha", "", nil), 200))
	if got.Rev != created.Rev || got.Document.Project.Name != "Alpha" {
		t.Fatalf("read = %+v", got)
	}

	got.Document.Tasks = []model.Task{{ID: "a", Name: "First"}}
	update, _ := json.Marshal(got.Document)
	saved := decode[projectReply](t, expect(t, call(f.h, "PUT", "/api/projects/alpha", string(update), map[string]string{"If-Match": `"` + got.Rev + `"`}), 200))
	onDisk, err := os.ReadFile(filepath.Join(f.data, "projects", "alpha.yaml"))
	if err != nil || store.Rev(onDisk) != saved.Rev || !strings.Contains(string(onDisk), "name: First") {
		t.Fatalf("file does not match the reply: %v\n%s", err, onDisk)
	}

	copied := decode[projectReply](t, expect(t, call(f.h, "POST", "/api/projects", `{"from":"alpha","name":"Beta"}`, nil), 201))
	if copied.Slug != "beta" {
		t.Fatalf("copy = %+v", copied)
	}
	if body := expect(t, call(f.h, "GET", "/api/projects/beta", "", nil), 200); !strings.Contains(body, "First") {
		t.Error("the duplicate lost its tasks")
	}

	export := call(f.h, "GET", "/api/projects/alpha/export", "", nil)
	if expect(t, export, 200) != string(onDisk) || export.Header().Get("Content-Disposition") != `attachment; filename="alpha.yaml"` {
		t.Error("export differs from the file", export.Header())
	}

	expect(t, call(f.h, "DELETE", "/api/projects/alpha", "", nil), 204)
	expect(t, call(f.h, "GET", "/api/projects/alpha", "", nil), 404)
	expect(t, call(f.h, "DELETE", "/api/projects/alpha", "", nil), 404)
}

func TestExternalEditCausesConflict(t *testing.T) {
	f := newFixture(t)
	expect(t, call(f.h, "POST", "/api/projects", `{"name":"Demo"}`, nil), 201)
	got := decode[projectReply](t, expect(t, call(f.h, "GET", "/api/projects/demo", "", nil), 200))
	path := filepath.Join(f.data, "projects", "demo.yaml")
	data, _ := os.ReadFile(path)
	edited := strings.Replace(string(data), "name: Demo", "name: Edited outside", 1)
	if err := os.WriteFile(path, []byte(edited), 0o644); err != nil {
		t.Fatal(err)
	}
	update, _ := json.Marshal(got.Document)
	for _, rev := range []string{got.Rev, "", "nonsense"} {
		expect(t, call(f.h, "PUT", "/api/projects/demo", string(update), map[string]string{"If-Match": rev}), 409)
	}
	if after, _ := os.ReadFile(path); string(after) != edited {
		t.Error("the external edit was overwritten")
	}

	// A file that no longer parses is reported and left alone.
	if err := os.WriteFile(path, []byte("tasks: ["), 0o644); err != nil {
		t.Fatal(err)
	}
	expect(t, call(f.h, "GET", "/api/projects/demo", "", nil), 422)
	if body := expect(t, call(f.h, "GET", "/api/projects", "", nil), 200); !strings.Contains(body, `"error"`) {
		t.Error(body)
	}
}

func TestBadRequests(t *testing.T) {
	f := newFixture(t)
	expect(t, call(f.h, "POST", "/api/projects", `{"name":"Demo"}`, nil), 201)
	expect(t, call(f.h, "POST", "/api/projects", `{`, nil), 400)
	expect(t, call(f.h, "POST", "/api/projects", `{"surprise":1}`, nil), 400)
	expect(t, call(f.h, "POST", "/api/projects", `{}`, nil), 422)
	expect(t, call(f.h, "POST", "/api/projects", `{"from":"nope"}`, nil), 404)
	expect(t, call(f.h, "PUT", "/api/projects/demo", `{"schema_version":9}`, nil), 422)
	expect(t, call(f.h, "PUT", "/api/projects/demo", `not json`, nil), 400)
	expect(t, call(f.h, "POST", "/api/import", "nope: [", nil), 422)
	expect(t, call(f.h, "POST", "/api/import", strings.Repeat("a", maxBody+1), nil), 413)
	expect(t, call(f.h, "POST", "/api/projects/nope/rename", `{"name":"x"}`, nil), 404)
	expect(t, call(f.h, "GET", "/api/nothing", "", nil), 404)
	for _, method := range []string{"POST", "PUT", "DELETE"} {
		expect(t, call(f.h, method, "/api/projects/demo", "", map[string]string{clientHeader: ""}), 403)
	}
	if got := call(f.h, "GET", "/assets/a.js", "", nil).Header().Get("Cache-Control"); !strings.Contains(got, "immutable") {
		t.Errorf("asset caching = %q", got)
	}
}

func TestPathTraversalIsBlockedOnEveryProjectRoute(t *testing.T) {
	f := newFixture(t)
	// A file beside the projects directory that no request may read or change.
	secret := "schema_version: 1\n# top secret\n"
	outside := filepath.Join(f.data, "secret.yaml")
	if err := os.WriteFile(outside, []byte(secret), 0o644); err != nil {
		t.Fatal(err)
	}
	payloads := []string{
		"..%2fsecret", "%2e%2e%2fsecret", "%2e%2e%2f%2e%2e%2fetc%2fpasswd", "%2fetc%2fpasswd",
		"..%5csecret", "secret%00", "..%2fsecret%00.yaml", "%252e%252e%252fsecret", "..", "../secret", "../../etc/passwd",
	}
	routes := []struct{ method, suffix, body string }{
		{"GET", "", ""}, {"PUT", "", `{"schema_version":1}`}, {"DELETE", "", ""},
		{"POST", "/rename", `{"name":"stolen"}`}, {"GET", "/export", ""},
	}
	for _, payload := range payloads {
		for _, route := range routes {
			w := call(f.h, route.method, "/api/projects/"+payload+route.suffix, route.body, nil)
			if w.Code >= 200 && w.Code < 300 && !strings.Contains(w.Body.String(), "<title>") {
				t.Errorf("%s %s%s = %d %s", route.method, payload, route.suffix, w.Code, w.Body)
			}
			if body := w.Body.String(); strings.Contains(body, "top secret") || strings.Contains(body, "root:") {
				t.Errorf("%s %s%s leaked a file", route.method, payload, route.suffix)
			}
		}
	}
	for _, from := range []string{"../secret", "/etc/passwd", `secret\u0000`} {
		expect(t, call(f.h, "POST", "/api/projects", `{"from":"`+from+`"}`, nil), 404)
	}
	// Hostile names become harmless slugs inside the projects directory.
	created := decode[projectReply](t, expect(t, call(f.h, "POST", "/api/projects", `{"name":"../../etc/passwd"}`, nil), 201))
	if created.Slug != "etc-passwd" {
		t.Errorf("slug = %q", created.Slug)
	}
	if after, err := os.ReadFile(outside); err != nil || string(after) != secret {
		t.Error("the file outside the projects directory changed", err)
	}
}

func TestEventStreamDeliversChanges(t *testing.T) {
	f := newFixture(t)
	server := httptest.NewServer(f.app.Handler())
	defer server.Close()
	req, _ := http.NewRequestWithContext(t.Context(), "GET", server.URL+"/api/events", nil)
	req.Host = "localhost"
	res, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	lines := bufio.NewScanner(res.Body)
	// The greeting arrives once the client is subscribed.
	if !lines.Scan() {
		t.Fatal(lines.Err())
	}
	f.app.Publish(store.Change{Slug: "demo", Deleted: true})
	for lines.Scan() {
		if data, ok := strings.CutPrefix(lines.Text(), "data: "); ok {
			if data != `{"slug":"demo","deleted":true}` {
				t.Error(data)
			}
			return
		}
	}
	t.Fatal("no event", lines.Err())
}

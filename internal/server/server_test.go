package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"noctuaplan/internal/store"
)

func setup(t *testing.T) http.Handler {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	web := fstest.MapFS{"index.html": {Data: []byte("<title>NoctuaPlan</title>")}}
	return New(Config{Store: st, Web: web, AllowedHosts: []string{"localhost"}}).Handler()
}

func call(h http.Handler, method, path, body string, header map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, "http://localhost:8080"+path, strings.NewReader(body))
	req.Header.Set(clientHeader, "1")
	for k, v := range header {
		if k == "Host" {
			req.Host = v
		} else {
			req.Header.Set(k, v)
		}
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	return w
}

func TestProjectLifecycle(t *testing.T) {
	h := setup(t)
	created := call(h, "POST", "/api/projects", `{"name":"Demo"}`, nil)
	if created.Code != 201 {
		t.Fatal(created.Body)
	}
	got := call(h, "GET", "/api/projects/demo", "", nil)
	var p struct {
		Rev      string          `json:"rev"`
		Document json.RawMessage `json:"document"`
	}
	if err := json.Unmarshal(got.Body.Bytes(), &p); err != nil || p.Rev == "" {
		t.Fatal(got.Body)
	}
	doc := strings.Replace(string(p.Document), `"Demo"`, `"Demo 2"`, 1)
	if w := call(h, "PUT", "/api/projects/demo", doc, map[string]string{"If-Match": p.Rev}); w.Code != 200 {
		t.Fatal(w.Body)
	}
	if w := call(h, "PUT", "/api/projects/demo", doc, map[string]string{"If-Match": p.Rev}); w.Code != 409 {
		t.Errorf("stale write = %d", w.Code)
	}
	exported := call(h, "GET", "/api/projects/demo/export?format=json", "", nil)
	if w := call(h, "POST", "/api/import", exported.Body.String(), nil); w.Code != 201 || !strings.Contains(w.Body.String(), `"demo-2"`) {
		t.Errorf("import = %d %s", w.Code, w.Body)
	}
	if w := call(h, "POST", "/api/projects/demo/rename", `{"name":"Renamed"}`, nil); !strings.Contains(w.Body.String(), `"renamed"`) {
		t.Error(w.Body)
	}
	if w := call(h, "DELETE", "/api/projects/renamed", "", nil); w.Code != 204 {
		t.Error(w.Code)
	}
}

func TestGuards(t *testing.T) {
	h := setup(t)
	if w := call(h, "POST", "/api/projects", `{"name":"x"}`, map[string]string{clientHeader: ""}); w.Code != 403 {
		t.Errorf("write without client header = %d", w.Code)
	}
	if w := call(h, "GET", "/api/projects", "", map[string]string{"Host": "evil.example"}); w.Code != 403 {
		t.Errorf("foreign host = %d", w.Code)
	}
	w := call(h, "GET", "/", "", nil)
	if w.Code != 200 || !strings.Contains(w.Header().Get("Content-Security-Policy"), "default-src 'self'") {
		t.Errorf("index = %d %v", w.Code, w.Header())
	}
}

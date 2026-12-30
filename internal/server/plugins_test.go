package server

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"noctuaplan/internal/store"
)

func pluginManifest(id string) string {
	return `{"manifest_version":1,"api_version":1,"id":"` + id + `","name":"Plug","version":"1.0.0","description":"Does things","entry":"index.html","capabilities":["project:read","project:write","files"]}`
}

func installPlugin(t *testing.T, base, id string) {
	t.Helper()
	dir := filepath.Join(base, id)
	if err := os.MkdirAll(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string]string{
		"manifest.json":    pluginManifest(id),
		"index.html":       "<html><script src=\"app.js\"></script></html>",
		"app.js":           "console.log('plug')",
		"assets/data.json": `{"ok":true}`,
		"deny.exe":         "no",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func pluginServer(t *testing.T, dir string) http.Handler {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	web := fstest.MapFS{"index.html": {Data: []byte("<title>NoctuaPlan</title>")}}
	return New(Config{Store: st, Web: web, AllowedHosts: []string{"localhost"}, PluginDir: dir}).Handler()
}

func TestPluginListAndFiles(t *testing.T) {
	dir := t.TempDir()
	installPlugin(t, dir, "plug")
	h := pluginServer(t, dir)

	w := call(h, "GET", "/api/plugins", "", nil)
	if w.Code != 200 {
		t.Fatal(w.Body)
	}
	var list struct {
		Plugins []struct {
			ID           string   `json:"id"`
			Capabilities []string `json:"capabilities"`
			Backend      bool     `json:"backend"`
		} `json:"plugins"`
		Errors []struct{ Directory string } `json:"errors"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Plugins) != 1 || list.Plugins[0].ID != "plug" || list.Plugins[0].Backend || list.Plugins[0].Capabilities == nil || list.Errors == nil {
		t.Fatalf("list = %s", w.Body)
	}

	w = call(h, "GET", "/plugins/plug/index.html", "", nil)
	if w.Code != 200 {
		t.Fatalf("entry = %d %s", w.Code, w.Body)
	}
	csp := w.Header().Get("Content-Security-Policy")
	for _, part := range []string{"default-src 'none'", "script-src 'self'", "connect-src 'none'", "sandbox allow-scripts", "frame-ancestors 'self'"} {
		if !strings.Contains(csp, part) {
			t.Errorf("CSP missing %q: %s", part, csp)
		}
	}
	if w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("X-DNS-Prefetch-Control") != "off" {
		t.Errorf("headers = %v", w.Header())
	}
	w = call(h, "GET", "/plugins/plug/app.js", "", nil)
	if w.Code != 200 || w.Header().Get("Content-Type") != "text/javascript; charset=utf-8" {
		t.Errorf("js = %d %q", w.Code, w.Header().Get("Content-Type"))
	}
	w = call(h, "GET", "/plugins/plug/assets/data.json", "", nil)
	if w.Code != 200 {
		t.Errorf("nested json = %d", w.Code)
	}
	w = call(h, "GET", "/plugins/_sdk/noctuaplan.js", "", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "window.noctuaplan") {
		t.Errorf("sdk = %d", w.Code)
	}
	w = call(h, "GET", "/plugins/_sdk/noctuaplan.css", "", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "--bg-canvas") || w.Header().Get("Content-Type") != "text/css; charset=utf-8" {
		t.Errorf("sdk css = %d %q", w.Code, w.Header().Get("Content-Type"))
	}
}

func TestPluginFileRejections(t *testing.T) {
	dir := t.TempDir()
	installPlugin(t, dir, "plug")
	if err := os.WriteFile(filepath.Join(dir, "plug", ".env.json"), []byte("secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	h := pluginServer(t, dir)
	for _, path := range []string{
		"/plugins/plug/%2e%2e/manifest.json",
		"/plugins/plug/%2fmanifest.json",
		"/plugins/plug/assets/%2e%2e/app.js",
		"/plugins/plug/..%2fmanifest.json",
		"/plugins/plug/%5cmanifest.json",
		"/plugins/plug/app.js/",
		"/plugins/plug/deny.exe",
		"/plugins/plug/assets",
		"/plugins/plug/missing.js",
		"/plugins/plug/.env.json",
		"/plugins/unknown/app.js",
	} {
		if w := call(h, "GET", path, "", nil); w.Code != 404 {
			t.Errorf("%s = %d, want 404", path, w.Code)
		}
	}
	for _, path := range []string{"/plugins/plug/../manifest.json", "/plugins/plug/assets/../app.js"} {
		w := call(h, "GET", path, "", nil)
		if w.Code != http.StatusTemporaryRedirect {
			t.Errorf("%s = %d, want mux cleaning redirect", path, w.Code)
		}
	}
}

func TestPluginBrokenBesideValidAndNoDirectory(t *testing.T) {
	dir := t.TempDir()
	installPlugin(t, dir, "good")
	if err := os.Mkdir(filepath.Join(dir, "bad"), 0o755); err != nil {
		t.Fatal(err)
	}
	h := pluginServer(t, dir)
	w := call(h, "GET", "/api/plugins", "", nil)
	var got struct {
		Plugins []any `json:"plugins"`
		Errors  []struct {
			Directory string `json:"directory"`
			Error     string `json:"error"`
		} `json:"errors"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Plugins) != 1 || len(got.Errors) != 1 || got.Errors[0].Directory != "bad" || strings.Contains(got.Errors[0].Error, dir) {
		t.Fatalf("%s", w.Body)
	}

	h = pluginServer(t, filepath.Join(t.TempDir(), "absent"))
	w = call(h, "GET", "/api/plugins", "", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"plugins":[]`) || !strings.Contains(w.Body.String(), `"errors":[]`) {
		t.Fatalf("absent dir = %d %s", w.Code, w.Body)
	}
}

func TestPreview(t *testing.T) {
	h := pluginServer(t, t.TempDir())
	created := call(h, "POST", "/api/projects", `{"name":"Demo"}`, nil)
	if created.Code != 201 {
		t.Fatal(created.Body)
	}
	exported := call(h, "GET", "/api/projects/demo/export", "", nil)
	w := call(h, "POST", "/api/preview", exported.Body.String(), nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"document"`) {
		t.Fatalf("preview = %d %s", w.Code, w.Body)
	}
	w = call(h, "POST", "/api/preview", `not yaml`, nil)
	if w.Code != 422 {
		t.Fatalf("bad preview = %d %s", w.Code, w.Body)
	}
}

func TestActionHelperProcess(t *testing.T) {
	if len(os.Args) < 2 || !strings.Contains(strings.Join(os.Args, " "), "-test.run=TestActionHelperProcess") {
		return
	}
	var input struct {
		Action  string          `json:"action"`
		Params  json.RawMessage `json:"params"`
		Project *struct {
			Slug string `json:"slug"`
			YAML string `json:"yaml"`
		} `json:"project"`
		State json.RawMessage `json:"state"`
	}
	if err := json.NewDecoder(os.Stdin).Decode(&input); err != nil {
		os.Exit(2)
	}
	if input.Action == "echo" {
		os.Stdout.WriteString(`{"type":"progress","message":"half","percent":50}` + "\n")
		stateField := `null`
		if len(input.State) != 0 {
			stateField = `{"present":true}`
		}
		os.Stdout.WriteString(`{"type":"result","message":"done","data":{"params":` + string(input.Params) + `,"received_state":` + stateField + `,"project":`)
		if input.Project == nil {
			os.Stdout.WriteString(`null`)
		} else {
			data, _ := json.Marshal(input.Project)
			os.Stdout.Write(data)
		}
		os.Stdout.WriteString(`}`)
		if strings.Contains(string(input.Params), `"emit_state"`) {
			os.Stdout.WriteString(`,"state":{"secret":"server-only","nested":{"ok":true}}`)
		}
		os.Stdout.WriteString(`}` + "\n")
	} else {
		os.Stdout.WriteString(`{"type":"error","message":"backend failure"}` + "\n")
	}
	os.Exit(0)
}

func installActionPlugin(t *testing.T, capabilities string) string {
	t.Helper()
	base := t.TempDir()
	dir := filepath.Join(base, "plug")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := `{"manifest_version":1,"api_version":1,"id":"plug","name":"Plug","version":"1.0.0","description":"Does things","entry":"index.html","capabilities":` + capabilities + `,"backend":"backend.js"}`
	exe, err := filepath.Abs(os.Args[0])
	if err != nil {
		t.Fatal(err)
	}
	files := map[string]string{
		"manifest.json": manifest,
		"index.html":    "<html></html>",
		"backend.js":    "#!/bin/sh\nexec " + exe + " -test.run=TestActionHelperProcess --\n",
	}
	for name, data := range files {
		mode := os.FileMode(0o644)
		if name == "backend.js" {
			mode = 0o755
		}
		if err := os.WriteFile(filepath.Join(dir, name), []byte(data), mode); err != nil {
			t.Fatal(err)
		}
	}
	return base
}

func TestPluginActionStreamsAndDropsProjectWithoutCapability(t *testing.T) {
	for _, tt := range []struct {
		name         string
		capabilities string
		wantProject  bool
	}{
		{"with read", `["project:read","project:write"]`, true},
		{"without read", `["files"]`, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			dir := installActionPlugin(t, tt.capabilities)
			h := pluginServer(t, dir)
			body := `{"params":{"x":1},"project":{"slug":"demo","yaml":"yaml"}}`
			w := call(h, "POST", "/api/plugins/plug/actions/echo", body, nil)
			if w.Code != 200 || w.Header().Get("Content-Type") != "application/x-ndjson" {
				t.Fatalf("action = %d %v %s", w.Code, w.Header(), w.Body)
			}
			lines := strings.Split(strings.TrimSpace(w.Body.String()), "\n")
			if len(lines) != 2 {
				t.Fatalf("body: %q", w.Body.String())
			}
			var progress map[string]any
			var result struct {
				Type string `json:"type"`
				Data struct {
					Project *struct {
						Slug string `json:"slug"`
					} `json:"project"`
				} `json:"data"`
			}
			if json.Unmarshal([]byte(lines[0]), &progress) != nil || json.Unmarshal([]byte(lines[1]), &result) != nil {
				t.Fatalf("bad ndjson: %q", w.Body.String())
			}
			if progress["type"] != "progress" || result.Type != "result" {
				t.Fatalf("events: %q", w.Body.String())
			}
			if tt.wantProject != (result.Data.Project != nil) {
				t.Fatalf("project presence: %q", lines[1])
			}
		})
	}
}

func TestPluginActionValidationAndBackendError(t *testing.T) {
	dir := installActionPlugin(t, `["project:read"]`)
	h := pluginServer(t, dir)
	for _, tt := range []struct {
		path string
		body string
		want int
	}{
		{"/api/plugins/plug/actions/bad/action", `{"params":{}}`, 405},
		{"/api/plugins/plug/actions/Bad", `{"params":{}}`, 400},
		{"/api/plugins/unknown/actions/echo", `{"params":{}}`, 404},
		{"/api/plugins/plug/actions/echo", `{}`, 400},
		{"/api/plugins/plug/actions/echo", `{"params":[]}`, 400},
	} {
		if w := call(h, "POST", tt.path, tt.body, nil); w.Code != tt.want {
			t.Errorf("%s = %d %s, want %d", tt.path, w.Code, w.Body, tt.want)
		}
	}
	w := call(h, "POST", "/api/plugins/plug/actions/fail", `{"params":{}}`, nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"type":"error"`) || !strings.Contains(w.Body.String(), "backend failure") {
		t.Fatalf("backend error = %d %s", w.Code, w.Body)
	}
	installPlugin(t, dir, "nobackend")
	w = call(h, "POST", "/api/plugins/nobackend/actions/echo", `{"params":{}}`, nil)
	if w.Code != 400 {
		t.Fatalf("backendless = %d", w.Code)
	}
	w = call(h, "GET", "/plugins/plug/backend.js", "", nil)
	if w.Code != 404 {
		t.Fatalf("backend served = %d", w.Code)
	}
}

func TestNoPluginDirLeavesExportAndWriteGuardUnchanged(t *testing.T) {
	h := pluginServer(t, filepath.Join(t.TempDir(), "absent"))
	created := call(h, "POST", "/api/projects", `{"name":"Demo"}`, nil)
	if created.Code != 201 {
		t.Fatal(created.Body)
	}
	exported := call(h, "GET", "/api/projects/demo/export", "", nil)
	if exported.Code != 200 || exported.Header().Get("Content-Type") != "application/yaml" {
		t.Fatalf("export = %d %v", exported.Code, exported.Header())
	}
	w := call(h, "POST", "/api/preview", exported.Body.String(), map[string]string{clientHeader: ""})
	if w.Code != 403 {
		t.Fatalf("preview without X-NoctuaPlan = %d", w.Code)
	}
}

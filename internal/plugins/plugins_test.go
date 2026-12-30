package plugins

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func writePlugin(t *testing.T, base, id string, manifest string) {
	t.Helper()
	dir := filepath.Join(base, id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<html></html>"), 0o644); err != nil {
		t.Fatal(err)
	}
}

func valid(id string) string {
	return `{"manifest_version":1,"api_version":1,"id":"` + id + `","name":"Plug","version":"1.0.0","description":"Does things","entry":"index.html","capabilities":["project:read","project:write","files"]}`
}

func TestScanValidAndBrokenBesideIt(t *testing.T) {
	base := t.TempDir()
	writePlugin(t, base, "good", valid("good"))
	writePlugin(t, base, "bad", `{"manifest_version":2}`)
	got := Scan(base)
	if len(got.Plugins) != 1 || got.Plugins[0].ID != "good" || got.Plugins[0].Backend {
		t.Fatalf("plugins: %#v", got.Plugins)
	}
	if len(got.Errors) != 1 || got.Errors[0].Directory != "bad" || !strings.Contains(got.Errors[0].Error, "unsupported manifest_version") {
		t.Fatalf("errors: %#v", got.Errors)
	}
	if got.Plugins[0].Capabilities == nil {
		t.Fatal("capabilities must not be null")
	}
}

func TestPluginIDMayUseUnderscores(t *testing.T) {
	base := t.TempDir()
	writePlugin(t, base, "good_plugin", valid("good_plugin"))
	got := Scan(base)
	if len(got.Plugins) != 1 || len(got.Errors) != 0 {
		t.Fatalf("underscore id: %#v", got)
	}
}

func TestScanMissingAndEmpty(t *testing.T) {
	for _, dir := range []string{filepath.Join(t.TempDir(), "missing"), t.TempDir(), ""} {
		got := Scan(dir)
		if len(got.Plugins) != 0 || len(got.Errors) != 0 {
			t.Fatalf("%q: %#v", dir, got)
		}
	}
}

func TestManifestValidation(t *testing.T) {
	tests := []struct {
		name     string
		id       string
		manifest string
		want     string
	}{
		{"malformed", "x", `{`, "invalid JSON"},
		{"unknown field", "x", `{"manifest_version":1,"api_version":1,"id":"x","name":"n","version":"1.0.0","description":"d","entry":"index.html","capabilities":[],"network":[]}`, "unknown field"},
		{"trailing", "x", valid("x") + `{}`, "trailing data"},
		{"bad id", "x", strings.Replace(valid("x"), `"id":"x"`, `"id":"Bad"`, 1), "id must"},
		{"directory mismatch", "x", strings.Replace(valid("x"), `"id":"x"`, `"id":"y"`, 1), "directory name"},
		{"bad version", "x", strings.Replace(valid("x"), `"version":"1.0.0"`, `"version":"1.0"`, 1), "semantic version"},
		{"bad capability", "x", strings.Replace(valid("x"), `"project:read"`, `"project_yaml"`, 1), "unsupported capability"},
		{"duplicate capability", "x", strings.Replace(valid("x"), `"files"`, `"project:read"`, 1), "duplicate capability"},
		{"write without read", "x", strings.Replace(valid("x"), `"project:read","project:write","files"`, `"project:write"`, 1), "requires project:read"},
		{"entry missing", "x", strings.Replace(valid("x"), `index.html`, `missing.html`, 1), "does not exist"},
		{"entry escape", "x", strings.Replace(valid("x"), `index.html`, `../index.html`, 1), "relative"},
		{"entry hidden", "x", strings.Replace(valid("x"), `index.html`, `.hidden/index.html`, 1), "dot-prefixed"},
		{"entry encoded", "x", strings.Replace(valid("x"), `index.html`, `index%2ehtml`, 1), "escapes"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			base := t.TempDir()
			writePlugin(t, base, tt.id, tt.manifest)
			got := Scan(base)
			if len(got.Plugins) != 0 || len(got.Errors) != 1 || !strings.Contains(got.Errors[0].Error, tt.want) {
				t.Fatalf("want %q, got %#v", tt.want, got)
			}
		})
	}
}

func TestBackendValidationAndNeverServed(t *testing.T) {
	base := t.TempDir()
	manifest := strings.Replace(valid("back"), `"entry":"index.html"`, `"entry":"index.html","backend":"bin/backend"`, 1)
	writePlugin(t, base, "back", manifest)
	backend := filepath.Join(base, "back", "bin")
	if err := os.Mkdir(backend, 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(backend, "backend")
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	got := Scan(base)
	if len(got.Plugins) != 0 || len(got.Errors) != 1 || !strings.Contains(got.Errors[0].Error, "executable") {
		t.Fatalf("non-executable backend: %#v", got)
	}
	if err := os.Chmod(path, 0o755); err != nil {
		t.Fatal(err)
	}
	p, err := Load(base, "back")
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	if !p.Info.Backend {
		t.Fatal("backend flag not exposed")
	}
	if _, _, err := p.Open("bin/backend"); err == nil {
		t.Fatal("backend was served")
	}
}

func TestSymlinkEscapeAndTraversalRejected(t *testing.T) {
	base := t.TempDir()
	writePlugin(t, base, "plug", valid("plug"))
	outside := t.TempDir()
	if err := os.Symlink(filepath.Join(outside, "secret.txt"), filepath.Join(base, "plug", "link.txt")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outside, "secret.txt"), []byte("secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	p, err := Load(base, "plug")
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	if err := os.WriteFile(filepath.Join(base, "plug", ".env.json"), []byte("secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(base, "plug", ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(base, "plug", ".git", "config.json"), []byte("secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"../secret.txt", "link.txt", ".env.json", ".git/config.json"} {
		if _, _, err := p.Open(path); err == nil {
			t.Fatalf("%s unexpectedly opened", path)
		}
	}
	if err := os.Symlink(outside, filepath.Join(base, "escape")); err != nil {
		t.Fatal(err)
	}
	got := Scan(base)
	found := false
	for _, e := range got.Errors {
		if e.Directory == "escape" {
			found = true
		}
	}
	if !found {
		t.Fatalf("escaping symlink was not reported: %#v", got.Errors)
	}
}

func TestNonRegularFilesRejected(t *testing.T) {
	base := t.TempDir()
	writePlugin(t, base, "fifo", valid("fifo"))
	if err := os.Remove(filepath.Join(base, "fifo", "index.html")); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(filepath.Join(base, "fifo", "index.html"), 0o644); err != nil {
		t.Fatal(err)
	}
	got := Scan(base)
	if len(got.Errors) != 1 || !strings.Contains(got.Errors[0].Error, "regular file") {
		t.Fatalf("%#v", got)
	}
}

func TestScanCapsPluginDirectoriesOnly(t *testing.T) {
	base := t.TempDir()
	for i := range MaxPlugins {
		id := fmt.Sprintf("p%03d", i)
		writePlugin(t, base, id, valid(id))
	}
	for i := range 30 {
		if err := os.WriteFile(filepath.Join(base, fmt.Sprintf("file%02d.txt", i)), []byte("not a plugin"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	got := Scan(base)
	if len(got.Plugins) != MaxPlugins {
		t.Fatalf("plugins = %d, want %d", len(got.Plugins), MaxPlugins)
	}
	for _, e := range got.Errors {
		if e.Directory == "." {
			t.Fatalf("files counted toward the plugin cap: %#v", got.Errors)
		}
	}

	writePlugin(t, base, "p100", valid("p100"))
	got = Scan(base)
	if len(got.Plugins) != MaxPlugins || got.Plugins[0].ID != "p000" || got.Plugins[MaxPlugins-1].ID != "p099" {
		t.Fatalf("capped plugins are not the first sorted directories: %#v", got.Plugins)
	}
	if len(got.Errors) != 1 || got.Errors[0].Directory != "." || got.Errors[0].Error != "more than 100 plugins; the rest were ignored" {
		t.Fatalf("cap error missing: %#v", got.Errors)
	}
}

func TestBuiltinGitSyncManifestIsValid(t *testing.T) {
	base := t.TempDir()
	if err := os.MkdirAll(filepath.Join(base, "git-sync"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"manifest.json", "index.html", "app.js", "style.css"} {
		data, err := os.ReadFile(filepath.Join("..", "..", "builtin", "git-sync", name))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(base, "git-sync", name), data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(base, "git-sync", "backend"), []byte("test backend placeholder"), 0o755); err != nil {
		t.Fatal(err)
	}
	got := Scan(base)
	if len(got.Errors) != 0 || len(got.Plugins) != 1 || got.Plugins[0].ID != "git-sync" {
		t.Fatalf("builtin plugin: %#v", got)
	}
}

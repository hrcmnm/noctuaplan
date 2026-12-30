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
	"noctuaplan/internal/vault"
)

func vaultPluginServer(t *testing.T, pluginDir string) (http.Handler, string) {
	t.Helper()
	dataDir := t.TempDir()
	st, err := store.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	web := fstest.MapFS{"index.html": {Data: []byte("<title>NoctuaPlan</title>")}}
	handler := New(Config{Store: st, Web: web, AllowedHosts: []string{"localhost"}, PluginDir: pluginDir, Vault: vault.Open(filepath.Join(dataDir, "vault", "vault.json"))}).Handler()
	return handler, dataDir
}

func TestVaultLifecycleHTTP(t *testing.T) {
	h, dataDir := vaultPluginServer(t, t.TempDir())
	w := call(h, "GET", "/api/vault", "", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"initialized":false`) || !strings.Contains(w.Body.String(), `"unlocked":false`) {
		t.Fatalf("initial status %d %s", w.Code, w.Body)
	}
	w = call(h, "POST", "/api/vault/unlock", `{"password":"short"}`, nil)
	if w.Code != 400 {
		t.Fatalf("short password = %d", w.Code)
	}
	w = call(h, "POST", "/api/vault/unlock", `{"password":"correct horse"}`, nil)
	if w.Code != 200 {
		t.Fatalf("create unlock = %d %s", w.Code, w.Body)
	}
	if st, err := os.Stat(filepath.Join(dataDir, "vault", "vault.json")); err != nil || st.Mode().Perm() != 0o600 {
		t.Fatalf("vault file mode %v %v", st, err)
	}
	w = call(h, "POST", "/api/vault/lock", `{}`, nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"unlocked":false`) {
		t.Fatalf("lock = %d %s", w.Code, w.Body)
	}
	w = call(h, "POST", "/api/vault/unlock", `{"password":"wrong password"}`, nil)
	if w.Code != 403 || !strings.Contains(w.Body.String(), "password is wrong") {
		t.Fatalf("wrong password = %d %s", w.Code, w.Body)
	}
	w = call(h, "POST", "/api/vault/unlock", `{"password":"correct horse"}`, nil)
	if w.Code != 200 {
		t.Fatalf("reunlock = %d %s", w.Code, w.Body)
	}
	w = call(h, "POST", "/api/vault/reset", `{}`, nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"initialized":false`) {
		t.Fatalf("reset = %d %s", w.Code, w.Body)
	}
}

func TestVaultActionStateEncryptedAndNeverStreamed(t *testing.T) {
	pluginDir := installActionPlugin(t, `["project:read","project:write","vault"]`)
	h, dataDir := vaultPluginServer(t, pluginDir)
	body := `{"params":{"emit_state":true},"project":{"slug":"demo","yaml":"yaml"}}`
	w := call(h, "POST", "/api/plugins/plug/actions/echo", body, nil)
	if w.Code != http.StatusLocked {
		t.Fatalf("locked action = %d %s", w.Code, w.Body)
	}
	if w := call(h, "POST", "/api/vault/unlock", `{"password":"correct horse"}`, nil); w.Code != 200 {
		t.Fatal(w.Body)
	}
	w = call(h, "POST", "/api/plugins/plug/actions/echo", body, nil)
	if w.Code != 200 {
		t.Fatalf("action = %d %s", w.Code, w.Body)
	}
	if strings.Contains(w.Body.String(), "server-only") || strings.Contains(w.Body.String(), `"state"`) {
		t.Fatalf("state reached browser stream: %s", w.Body)
	}
	raw, err := os.ReadFile(filepath.Join(dataDir, "vault", "vault.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "server-only") || strings.Contains(string(raw), "correct horse") {
		t.Fatal("plaintext secret or password in vault file")
	}
	if !strings.Contains(string(raw), "plug/demo") {
		t.Fatalf("entry key missing from vault metadata: %s", raw)
	}

	// The next run receives the decrypted state in stdin. The helper reports
	// only a boolean, proving handoff without exposing the stored value.
	w = call(h, "POST", "/api/plugins/plug/actions/echo", `{"params":{},"project":{"slug":"demo","yaml":"yaml"}}`, nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"received_state":{"present":true}`) {
		t.Fatalf("second action did not receive state: %d %s", w.Code, w.Body)
	}
}

func TestVaultCopyAndProjectRenameDelete(t *testing.T) {
	pluginDir := installActionPlugin(t, `["project:read","vault"]`)
	h, _ := vaultPluginServer(t, pluginDir)
	created := call(h, "POST", "/api/projects", `{"name":"Demo"}`, nil)
	if created.Code != 201 {
		t.Fatal(created.Body)
	}
	if w := call(h, "POST", "/api/vault/unlock", `{"password":"correct horse"}`, nil); w.Code != 200 {
		t.Fatal(w.Body)
	}
	w := call(h, "POST", "/api/plugins/plug/actions/echo", `{"params":{"emit_state":true},"project":{"slug":"demo","yaml":"yaml"}}`, nil)
	if w.Code != 200 {
		t.Fatal(w.Body)
	}
	w = call(h, "POST", "/api/plugins/plug/vault/copy", `{"from":"demo","to":"copy"}`, nil)
	if w.Code != 204 {
		t.Fatalf("copy = %d %s", w.Code, w.Body)
	}

	// Lock before rename: entry ids are slug-independent, so this must not need
	// plaintext access or aliases.
	if w := call(h, "POST", "/api/vault/lock", `{}`, nil); w.Code != 200 {
		t.Fatal(w.Body)
	}
	w = call(h, "POST", "/api/projects/demo/rename", `{"name":"Renamed"}`, nil)
	if w.Code != 200 {
		t.Fatalf("rename = %d %s", w.Code, w.Body)
	}
	if w := call(h, "POST", "/api/vault/unlock", `{"password":"correct horse"}`, nil); w.Code != 200 {
		t.Fatal(w.Body)
	}
	w = call(h, "POST", "/api/plugins/plug/vault/copy", `{"from":"renamed","to":"after-rename"}`, nil)
	if w.Code != 204 {
		t.Fatalf("copy after locked rename = %d %s", w.Code, w.Body)
	}
	w = call(h, "DELETE", "/api/projects/renamed", "", nil)
	if w.Code != 204 {
		t.Fatalf("delete = %d %s", w.Code, w.Body)
	}
	w = call(h, "POST", "/api/plugins/plug/vault/copy", `{"from":"renamed","to":"lost"}`, nil)
	if w.Code != 404 {
		t.Fatalf("deleted project entry remains: %d %s", w.Code, w.Body)
	}
}

func TestBuiltinPluginShadowingAndLoading(t *testing.T) {
	builtin := t.TempDir()
	installPlugin(t, builtin, "plug")
	user := t.TempDir()
	installPlugin(t, user, "plug")
	if err := os.WriteFile(filepath.Join(user, "plug", "app.js"), []byte("user-plugin"), 0o644); err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h := New(Config{Store: st, Web: fstest.MapFS{"index.html": {Data: []byte("x")}}, AllowedHosts: []string{"localhost"}, PluginDir: user, BuiltinPluginDir: builtin}).Handler()
	w := call(h, "GET", "/api/plugins", "", nil)
	if w.Code != 200 {
		t.Fatal(w.Body)
	}
	var list struct {
		Plugins []struct{ ID string }    `json:"plugins"`
		Errors  []struct{ Error string } `json:"errors"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Plugins) != 1 || len(list.Errors) != 1 || !strings.Contains(list.Errors[0].Error, "built-in") {
		t.Fatalf("merged list %s", w.Body)
	}
	w = call(h, "GET", "/plugins/plug/app.js", "", nil)
	if w.Code != 200 || strings.Contains(w.Body.String(), "user-plugin") {
		t.Fatalf("builtin did not win: %d %s", w.Code, w.Body)
	}
}

func TestCorruptVaultStatusAndProjectOperationsRemainAvailable(t *testing.T) {
	dataDir := t.TempDir()
	st, err := store.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	web := fstest.MapFS{"index.html": {Data: []byte("x")}}
	vaultPath := filepath.Join(dataDir, "vault", "vault.json")
	v := vault.Open(vaultPath)
	makeHandler := func() http.Handler {
		return New(Config{Store: st, Web: web, AllowedHosts: []string{"localhost"}, PluginDir: t.TempDir(), Vault: v}).Handler()
	}
	h := makeHandler()
	if w := call(h, "POST", "/api/vault/unlock", `{"password":"correct horse"}`, nil); w.Code != 200 {
		t.Fatal(w.Body)
	}
	if w := call(h, "POST", "/api/projects", `{"name":"Demo"}`, nil); w.Code != 201 {
		t.Fatal(w.Body)
	}
	if err := os.WriteFile(vaultPath, []byte("not-json"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Simulate a restart that cannot decode the vault.
	v = vault.Open(vaultPath)
	h = makeHandler()
	w := call(h, "GET", "/api/vault", "", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"initialized":true`) || !strings.Contains(w.Body.String(), `"unlocked":false`) || !strings.Contains(w.Body.String(), "corrupt") {
		t.Fatalf("corrupt status hides reset path or error: %d %s", w.Code, w.Body)
	}
	w = call(h, "POST", "/api/vault/unlock", `{"password":"correct horse"}`, nil)
	if w.Code != 500 || !strings.Contains(w.Body.String(), "corrupt") {
		t.Fatalf("corrupt unlock = %d %s", w.Code, w.Body)
	}

	// Vault maintenance failure must not turn an already-successful project
	// store operation into an HTTP failure.
	for _, step := range []struct {
		method, path, body string
		want               int
	}{
		{"POST", "/api/projects", `{"name":"Other"}`, 201},
		{"POST", "/api/projects/demo/rename", `{"name":"Renamed"}`, 200},
		{"DELETE", "/api/projects/other", ``, 204},
	} {
		w := call(h, step.method, step.path, step.body, nil)
		if w.Code != step.want {
			t.Fatalf("%s %s = %d %s", step.method, step.path, w.Code, w.Body)
		}
	}
	// The explicit reset path is still available and recovery is possible.
	if w := call(h, "POST", "/api/vault/reset", `{}`, nil); w.Code != 200 {
		t.Fatalf("reset = %d %s", w.Code, w.Body)
	}
	if w := call(h, "POST", "/api/vault/unlock", `{"password":"correct horse"}`, nil); w.Code != 200 {
		t.Fatalf("unlock after reset = %d %s", w.Code, w.Body)
	}
}

func TestCreateDropsStaleVaultEntriesForReusedSlug(t *testing.T) {
	dataDir := t.TempDir()
	st, err := store.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	v := vault.Open(filepath.Join(dataDir, "vault", "vault.json"))
	if err := v.Unlock("correct horse"); err != nil {
		t.Fatal(err)
	}
	if err := v.Write("git-sync", "demo", json.RawMessage(`{"stale":true}`)); err != nil {
		t.Fatal(err)
	}
	h := New(Config{Store: st, Web: fstest.MapFS{"index.html": {Data: []byte("x")}}, AllowedHosts: []string{"localhost"}, PluginDir: t.TempDir(), Vault: v}).Handler()
	w := call(h, "POST", "/api/projects", `{"name":"Demo"}`, nil)
	if w.Code != 201 || !strings.Contains(w.Body.String(), `"slug":"demo"`) {
		t.Fatalf("create = %d %s", w.Code, w.Body)
	}
	if _, found, err := v.Read("git-sync", "demo"); err != nil || found {
		t.Fatalf("stale settings inherited by reused slug: found=%v err=%v", found, err)
	}
}

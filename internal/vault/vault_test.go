package vault

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func openTestVault(t *testing.T) (*Vault, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "vault", "vault.json")
	return Open(path), path
}

func unlockAndWrite(t *testing.T, v *Vault) {
	t.Helper()
	if err := v.Unlock("correct horse"); err != nil {
		t.Fatal(err)
	}
	if err := v.Write("git-sync", "demo", json.RawMessage(`{"secret":"token","n":1}`)); err != nil {
		t.Fatal(err)
	}
}

func TestRoundTripAndPermissions(t *testing.T) {
	v, path := openTestVault(t)
	unlockAndWrite(t, v)
	state, found, err := v.Read("git-sync", "demo")
	if err != nil || !found || string(state) != `{"secret":"token","n":1}` {
		t.Fatalf("read %v %v %s", found, err, state)
	}
	st, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if st.Mode().Perm() != 0o600 {
		t.Fatalf("file mode %o", st.Mode().Perm())
	}
	st, err = os.Stat(filepath.Dir(path))
	if err != nil {
		t.Fatal(err)
	}
	if st.Mode().Perm() != 0o700 {
		t.Fatalf("dir mode %o", st.Mode().Perm())
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{"correct horse", "token", `"secret"`} {
		if strings.Contains(string(raw), secret) {
			t.Fatalf("plaintext %q appears in vault file", secret)
		}
	}
}

func TestWrongPasswordLockAndReset(t *testing.T) {
	v, path := openTestVault(t)
	unlockAndWrite(t, v)
	v.Lock()
	if _, _, err := v.Read("git-sync", "demo"); !errors.Is(err, ErrLocked) {
		t.Fatalf("locked read: %v", err)
	}
	if err := v.Unlock("wrong-password"); !errors.Is(err, ErrWrongPassword) {
		t.Fatalf("wrong password: %v", err)
	}
	if err := v.Unlock("short"); !errors.Is(err, ErrShortPassword) {
		t.Fatalf("short password: %v", err)
	}
	if err := v.Unlock("correct horse"); err != nil {
		t.Fatal(err)
	}
	if _, found, _ := v.Read("git-sync", "demo"); !found {
		t.Fatal("entry lost after relock")
	}
	if err := v.Reset(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("reset left file: %v", err)
	}
	initialized, unlocked := v.Status()
	if initialized || unlocked {
		t.Fatal("status after reset")
	}
}

func TestTamperAndCorruptionAreNotOverwritten(t *testing.T) {
	v, path := openTestVault(t)
	unlockAndWrite(t, v)

	// Ciphertext tampering is detected when the entry is opened. The file is
	// left exactly as it was rather than being repaired or overwritten.
	raw, _ := os.ReadFile(path)
	var file map[string]any
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	entry := file["entries"].(map[string]any)["git-sync/demo"].(map[string]any)
	ciphertext, err := base64.StdEncoding.DecodeString(entry["data"].(string))
	if err != nil {
		t.Fatal(err)
	}
	ciphertext[0] ^= 1
	entry["data"] = base64.StdEncoding.EncodeToString(ciphertext)
	tampered, _ := json.Marshal(file)
	if err := os.WriteFile(path, tampered, 0o600); err != nil {
		t.Fatal(err)
	}
	bad := Open(path)
	if err := bad.Unlock("correct horse"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := bad.Read("git-sync", "demo"); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("tampered entry read: %v", err)
	}
	after, _ := os.ReadFile(path)
	if string(after) != string(tampered) {
		t.Fatal("tampered file was overwritten")
	}

	// Structural corruption prevents unlocking and likewise is never silently
	// replaced. Explicit reset remains the only recovery.
	if err := os.WriteFile(path, []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	bad = Open(path)
	if err := bad.Unlock("correct horse"); err == nil {
		t.Fatal("corrupt vault unlocked")
	}
	after, _ = os.ReadFile(path)
	if string(after) != "{not json" {
		t.Fatal("corrupt file was overwritten")
	}
	if err := bad.Reset(); err != nil {
		t.Fatal(err)
	}
}

func TestSwappedEntryCiphertextsAreRejected(t *testing.T) {
	v, path := openTestVault(t)
	if err := v.Unlock("correct horse"); err != nil {
		t.Fatal(err)
	}
	if err := v.Write("git-sync", "one", json.RawMessage(`{"value":1}`)); err != nil {
		t.Fatal(err)
	}
	if err := v.Write("git-sync", "two", json.RawMessage(`{"value":2}`)); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(path)
	var file map[string]any
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	entries := file["entries"].(map[string]any)
	one := entries["git-sync/one"].(map[string]any)
	two := entries["git-sync/two"].(map[string]any)
	one["data"], two["data"] = two["data"], one["data"]
	one["nonce"], two["nonce"] = two["nonce"], one["nonce"]
	raw, _ = json.Marshal(file)
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	bad := Open(path)
	if err := bad.Unlock("correct horse"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := bad.Read("git-sync", "one"); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("swapped ciphertext read: %v", err)
	}
}

func TestLockedRenameRoundTripAndReusedNames(t *testing.T) {
	v, path := openTestVault(t)
	unlockAndWrite(t, v)
	v.Lock()
	if err := v.RenameProject("demo", "renamed"); err != nil {
		t.Fatal(err)
	}
	if err := v.RenameProject("renamed", "demo"); err != nil {
		t.Fatal(err)
	}
	// Restart while still locked: the direct mapping move must survive without
	// producing a self-referential or chained alias.
	restarted := Open(path)
	if initialized, _ := restarted.Status(); !initialized {
		t.Fatal("vault missing after restart")
	}
	if err := restarted.Unlock("correct horse"); err != nil {
		t.Fatal(err)
	}
	state, found, err := restarted.Read("git-sync", "demo")
	if err != nil || !found || !strings.Contains(string(state), "token") {
		t.Fatalf("round-trip rename read %v %v %s", found, err, state)
	}
}

func TestLockedRenameDoesNotChainIntoAnotherProjectEntry(t *testing.T) {
	v, _ := openTestVault(t)
	if err := v.Unlock("correct horse"); err != nil {
		t.Fatal(err)
	}
	if err := v.Write("git-sync", "a", json.RawMessage(`{"owner":"a"}`)); err != nil {
		t.Fatal(err)
	}
	if err := v.Write("git-sync", "c", json.RawMessage(`{"owner":"c"}`)); err != nil {
		t.Fatal(err)
	}
	v.Lock()
	// A -> B, then C -> A. B must remain empty rather than chaining into C's
	// former entry; C's settings now belong to A.
	if err := v.RenameProject("a", "b"); err != nil {
		t.Fatal(err)
	}
	if err := v.RenameProject("c", "a"); err != nil {
		t.Fatal(err)
	}
	if err := v.Unlock("correct horse"); err != nil {
		t.Fatal(err)
	}
	stateB, foundB, err := v.Read("git-sync", "b")
	if err != nil || !foundB || !strings.Contains(string(stateB), `"owner":"a"`) {
		t.Fatalf("B after A rename: %v %v %s", foundB, err, stateB)
	}
	if strings.Contains(string(stateB), `"owner":"c"`) {
		t.Fatal("rename chaining leaked C's settings into B")
	}
	state, found, err := v.Read("git-sync", "a")
	if err != nil || !found || !strings.Contains(string(state), `"owner":"c"`) {
		t.Fatalf("A after C rename: %v %v %s", found, err, state)
	}
}

func TestRenameDropsStaleTargetEntry(t *testing.T) {
	v, _ := openTestVault(t)
	if err := v.Unlock("correct horse"); err != nil {
		t.Fatal(err)
	}
	if err := v.Write("git-sync", "from", json.RawMessage(`{"owner":"from"}`)); err != nil {
		t.Fatal(err)
	}
	if err := v.Write("git-sync", "to", json.RawMessage(`{"owner":"stale"}`)); err != nil {
		t.Fatal(err)
	}
	v.Lock()
	if err := v.RenameProject("from", "to"); err != nil {
		t.Fatal(err)
	}
	if err := v.Unlock("correct horse"); err != nil {
		t.Fatal(err)
	}
	state, found, err := v.Read("git-sync", "to")
	if err != nil || !found || !strings.Contains(string(state), `"owner":"from"`) {
		t.Fatalf("target after rename: %v %v %s", found, err, state)
	}
	if strings.Contains(string(state), "stale") {
		t.Fatal("stale target survived rename")
	}
}

func TestUnlockedRenameCopyAndDelete(t *testing.T) {
	v, _ := openTestVault(t)
	unlockAndWrite(t, v)
	if err := v.RenameProject("demo", "renamed"); err != nil {
		t.Fatal(err)
	}
	if _, found, _ := v.Read("git-sync", "renamed"); !found {
		t.Fatal("rename lost entry")
	}
	if err := v.Copy("git-sync", "renamed", "copy"); err != nil {
		t.Fatal(err)
	}
	if err := v.DeleteProject("renamed"); err != nil {
		t.Fatal(err)
	}
	if _, found, _ := v.Read("git-sync", "renamed"); found {
		t.Fatal("delete left entry")
	}
	if _, found, _ := v.Read("git-sync", "copy"); !found {
		t.Fatal("copy removed with original")
	}
}

func TestKDFBoundsAndFormatValidation(t *testing.T) {
	v, path := openTestVault(t)
	unlockAndWrite(t, v)
	raw, _ := os.ReadFile(path)
	var file map[string]any
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	file["kdf"].(map[string]any)["memory_kib"] = float64(1 << 30)
	raw, _ = json.Marshal(file)
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	bad := Open(path)
	if err := bad.Unlock("correct horse"); err == nil {
		t.Fatal("out-of-bound KDF accepted")
	}
}

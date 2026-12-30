// Package vault stores per-plugin settings encrypted with a user password.
package vault

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"golang.org/x/crypto/argon2"
)

const (
	Version       = 1
	verifierID    = "verifier"
	verifierPlain = "noctuaplan vault verifier"
	minPassword   = 8
)

var (
	ErrLocked        = errors.New("the plugin vault is locked")
	ErrWrongPassword = errors.New("the vault password is wrong")
	ErrShortPassword = errors.New("the vault password must be at least 8 characters")
	ErrCorrupt       = errors.New("the plugin vault is corrupt or was tampered with; use the explicit reset if you want to discard it")
	ErrNotFound      = errors.New("vault entry not found")
	errOpenEntry     = errors.New("entry cannot be decrypted")
)

type kdfParameters struct {
	Name      string `json:"name"`
	Time      uint32 `json:"time"`
	MemoryKiB uint32 `json:"memory_kib"`
	Threads   uint8  `json:"threads"`
	Salt      []byte `json:"salt"`
}

type encryptedEntry struct {
	ID    string `json:"id"`
	Nonce []byte `json:"nonce"`
	Data  []byte `json:"data"`
}

type fileFormat struct {
	Version  int                       `json:"version"`
	KDF      kdfParameters             `json:"kdf"`
	Verifier encryptedEntry            `json:"verifier"`
	Entries  map[string]encryptedEntry `json:"entries"`
}

type payload struct {
	ID    string          `json:"id"`
	State json.RawMessage `json:"state"`
}

// Vault is safe for concurrent use. The derived key exists only in memory and
// is zeroed when the vault is locked or reset.
type Vault struct {
	path     string
	mu       sync.Mutex
	key      []byte
	file     *fileFormat
	loadErr  error
	unlocked bool
}

func keyID() (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return fmt.Sprintf("entry-%x", raw), nil
}

func nonce() ([]byte, error) {
	n := make([]byte, 12)
	_, err := rand.Read(n)
	return n, err
}

func aad(id string) []byte {
	return []byte("noctuaplan-vault:v1:" + id)
}

func validKDF(k kdfParameters) bool {
	return k.Name == "argon2id" && k.Time >= 1 && k.Time <= 8 && k.MemoryKiB >= 8192 && k.MemoryKiB <= 262144 && k.Threads >= 1 && k.Threads <= 8 && len(k.Salt) == 16
}

func defaultKDF() (kdfParameters, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return kdfParameters{}, err
	}
	return kdfParameters{Name: "argon2id", Time: 3, MemoryKiB: 65536, Threads: 4, Salt: salt}, nil
}

func decodeFile(data []byte) (*fileFormat, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	var f fileFormat
	if err := dec.Decode(&f); err != nil || dec.Decode(&struct{}{}) != io.EOF {
		return nil, ErrCorrupt
	}
	if f.Version != Version || !validKDF(f.KDF) || len(f.Verifier.Nonce) != 12 || len(f.Verifier.Data) == 0 || f.Entries == nil {
		return nil, ErrCorrupt
	}
	for key, entry := range f.Entries {
		if key == "" || len(entry.Nonce) != 12 || len(entry.Data) == 0 || entry.ID == "" {
			return nil, ErrCorrupt
		}
	}
	return &f, nil
}

func readFile(path string) (*fileFormat, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return decodeFile(data)
}

// Open loads the vault format without unlocking it. A malformed or unreadable
// file is kept as an error state so it is never silently replaced; Reset is
// still possible.
func Open(path string) *Vault {
	f, err := readFile(path)
	if err != nil && !errors.Is(err, ErrCorrupt) {
		err = fmt.Errorf("the plugin vault cannot be read: %w", err)
	}
	return &Vault{path: path, file: f, loadErr: err}
}

func (v *Vault) initializedLocked() bool {
	return v.file != nil || v.loadErr != nil
}

func (v *Vault) Initialized() bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.initializedLocked()
}

func (v *Vault) Unlocked() bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.unlocked
}

// Status reports whether a vault exists and whether this server process holds
// its derived key. A corrupt or unreadable vault still counts as initialized,
// which is what lets the UI reach the explicit reset path.
func (v *Vault) Status() (initialized, unlocked bool) {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.initializedLocked(), v.unlocked
}

// LoadError reports the reason a corrupt or unreadable vault cannot be used.
func (v *Vault) LoadError() error {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.loadErr
}

func derive(password string, k kdfParameters) []byte {
	return argon2.IDKey([]byte(password), k.Salt, k.Time, k.MemoryKiB, k.Threads, 32)
}

func seal(key []byte, id string, plaintext []byte) (encryptedEntry, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return encryptedEntry{}, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return encryptedEntry{}, err
	}
	n, err := nonce()
	if err != nil {
		return encryptedEntry{}, err
	}
	return encryptedEntry{ID: id, Nonce: n, Data: gcm.Seal(nil, n, plaintext, aad(id))}, nil
}

func openEntry(key []byte, entry encryptedEntry) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	id := entry.ID
	if id == "" {
		id = verifierID
	}
	plain, err := gcm.Open(nil, entry.Nonce, entry.Data, aad(id))
	if err != nil {
		return nil, errOpenEntry
	}
	return plain, nil
}

// persistLocked atomically replaces the vault file. v.mu must be held.
func (v *Vault) persistLocked() error {
	dir := filepath.Dir(v.path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	_ = os.Chmod(dir, 0o700)
	data, err := json.Marshal(v.file)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".vault-*.tmp")
	if err != nil {
		return err
	}
	name := tmp.Name()
	defer os.Remove(name)
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(name, v.path); err != nil {
		return err
	}
	return os.Chmod(v.path, 0o600)
}

// Unlock derives the key from password. On first use it creates the vault.
func (v *Vault) Unlock(password string) error {
	if len(password) < minPassword {
		return ErrShortPassword
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.unlocked {
		return nil
	}
	if v.loadErr != nil {
		return v.loadErr
	}
	if v.file == nil {
		k, err := defaultKDF()
		if err != nil {
			return err
		}
		key := derive(password, k)
		verifier, err := seal(key, verifierID, []byte(verifierPlain))
		if err != nil {
			clear(key)
			return err
		}
		v.file = &fileFormat{Version: Version, KDF: k, Verifier: verifier, Entries: map[string]encryptedEntry{}}
		if err := v.persistLocked(); err != nil {
			clear(key)
			v.file = nil
			return err
		}
		v.key = key
		v.unlocked = true
		return nil
	}
	key := derive(password, v.file.KDF)
	plain, err := openEntry(key, v.file.Verifier)
	if err != nil || string(plain) != verifierPlain {
		clear(key)
		return ErrWrongPassword
	}
	v.key = key
	v.unlocked = true
	return nil
}

func zero(value []byte) {
	for i := range value {
		value[i] = 0
	}
}

// Lock discards the derived key. Ciphertext remains on disk.
func (v *Vault) Lock() {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.key != nil {
		zero(v.key)
	}
	v.key = nil
	v.unlocked = false
}

// Reset explicitly deletes the vault file. It is the only recovery path for a
// forgotten password or an unreadable vault and destroys all stored settings.
func (v *Vault) Reset() error {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.key != nil {
		zero(v.key)
	}
	v.key = nil
	v.unlocked = false
	v.file = nil
	v.loadErr = nil
	if err := os.Remove(v.path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

func validState(state json.RawMessage) bool {
	if len(bytes.TrimSpace(state)) == 0 || string(bytes.TrimSpace(state)) == "null" {
		return false
	}
	var value any
	return json.Unmarshal(state, &value) == nil
}

func entryKey(plugin, slug string) (string, error) {
	if plugin == "" || slug == "" || strings.Contains(plugin, "/") || strings.Contains(slug, "/") || strings.Contains(slug, "\x00") {
		return "", errors.New("invalid vault entry name")
	}
	return plugin + "/" + slug, nil
}

func (v *Vault) requireUnlocked() error {
	if v.loadErr != nil {
		return v.loadErr
	}
	if !v.unlocked || v.key == nil || v.file == nil {
		return ErrLocked
	}
	return nil
}

func (v *Vault) decryptEntryLocked(mapKey string) (json.RawMessage, error) {
	entry, ok := v.file.Entries[mapKey]
	if !ok {
		return nil, ErrNotFound
	}
	plain, err := openEntry(v.key, entry)
	if err != nil {
		return nil, ErrCorrupt
	}
	var decoded payload
	if json.Unmarshal(plain, &decoded) != nil || decoded.ID != entry.ID || !validState(decoded.State) {
		return nil, ErrCorrupt
	}
	return append(json.RawMessage(nil), decoded.State...), nil
}

func (v *Vault) encryptEntryLocked(state json.RawMessage) (encryptedEntry, error) {
	if !validState(state) {
		return encryptedEntry{}, errors.New("vault state must be JSON")
	}
	id, err := keyID()
	if err != nil {
		return encryptedEntry{}, err
	}
	body, err := json.Marshal(payload{ID: id, State: state})
	if err != nil {
		return encryptedEntry{}, err
	}
	return seal(v.key, id, body)
}

// Read returns one entry's state. The boolean is false when none exists.
func (v *Vault) Read(plugin, slug string) (json.RawMessage, bool, error) {
	key, err := entryKey(plugin, slug)
	if err != nil {
		return nil, false, err
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	if err := v.requireUnlocked(); err != nil {
		return nil, false, err
	}
	state, err := v.decryptEntryLocked(key)
	if errors.Is(err, ErrNotFound) {
		return nil, false, nil
	}
	return state, err == nil, err
}

// Write replaces one entry. State must be valid JSON; use DeleteEntry to
// remove an entry.
func (v *Vault) Write(plugin, slug string, state json.RawMessage) error {
	key, err := entryKey(plugin, slug)
	if err != nil {
		return err
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	if err := v.requireUnlocked(); err != nil {
		return err
	}
	entry, err := v.encryptEntryLocked(state)
	if err != nil {
		return err
	}
	v.file.Entries[key] = entry
	return v.persistLocked()
}

// DeleteEntry removes one plugin's entry for a project.
func (v *Vault) DeleteEntry(plugin, slug string) error {
	key, err := entryKey(plugin, slug)
	if err != nil {
		return err
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	if err := v.requireUnlocked(); err != nil {
		return err
	}
	delete(v.file.Entries, key)
	return v.persistLocked()
}

// Copy copies decrypted state to another project slug while unlocked.
func (v *Vault) Copy(plugin, from, to string) error {
	state, found, err := v.Read(plugin, from)
	if err != nil {
		return err
	}
	if !found {
		return ErrNotFound
	}
	return v.Write(plugin, to, state)
}

func projectPart(key string) (plugin, slug string, ok bool) {
	plugin, slug, ok = strings.Cut(key, "/")
	return plugin, slug, ok && plugin != "" && slug != ""
}

// RenameProject moves every plugin entry for a renamed project. Entries use
// random ids as AEAD associated data rather than the project slug, so the name
// mapping can be moved even while locked. Any entry already under the target
// slug is stale and is dropped first.
func (v *Vault) RenameProject(from, to string) error {
	if from == "" || to == "" || from == to {
		return nil
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.loadErr != nil {
		return v.loadErr
	}
	if v.file == nil {
		return nil
	}
	changed := false
	for key := range v.file.Entries {
		_, slug, ok := projectPart(key)
		if ok && slug == to {
			delete(v.file.Entries, key)
			changed = true
		}
	}
	moves := map[string]string{}
	for key := range v.file.Entries {
		plugin, slug, ok := projectPart(key)
		if ok && slug == from {
			moves[key] = plugin + "/" + to
		}
	}
	for old, target := range moves {
		v.file.Entries[target] = v.file.Entries[old]
		delete(v.file.Entries, old)
		changed = true
	}
	if !changed {
		return nil
	}
	return v.persistLocked()
}

// DeleteProject removes every plugin entry belonging to slug. It works while
// locked because deletion does not require decryption.
func (v *Vault) DeleteProject(slug string) error {
	if slug == "" {
		return nil
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.loadErr != nil {
		return v.loadErr
	}
	if v.file == nil {
		return nil
	}
	changed := false
	for key := range v.file.Entries {
		_, entrySlug, ok := projectPart(key)
		if ok && entrySlug == slug {
			delete(v.file.Entries, key)
			changed = true
		}
	}
	if !changed {
		return nil
	}
	return v.persistLocked()
}

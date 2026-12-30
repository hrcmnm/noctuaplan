// Package plugins discovers, validates and runs browser-side plugin packages.
package plugins

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	MaxPlugins   = 100
	maxManifest  = 64 << 10
	manifestName = "manifest.json"
)

var idPattern = regexp.MustCompile(`^[a-z0-9]+([_-][a-z0-9]+)*$`)

type Manifest struct {
	ManifestVersion int      `json:"manifest_version"`
	APIVersion      int      `json:"api_version"`
	ID              string   `json:"id"`
	Name            string   `json:"name"`
	Version         string   `json:"version"`
	Description     string   `json:"description"`
	Entry           string   `json:"entry"`
	Capabilities    []string `json:"capabilities"`
	Backend         string   `json:"backend,omitempty"`
}

type Info struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Version      string   `json:"version"`
	Description  string   `json:"description"`
	Entry        string   `json:"entry"`
	Capabilities []string `json:"capabilities"`
	Backend      bool     `json:"backend"`
}

type ScanError struct {
	Directory string `json:"directory"`
	Error     string `json:"error"`
}

type Result struct {
	Plugins []Info      `json:"plugins"`
	Errors  []ScanError `json:"errors"`
}

type Plugin struct {
	Info     Info
	manifest Manifest
	root     *os.Root
}

func (p *Plugin) Close() {
	if p.root != nil {
		_ = p.root.Close()
	}
}

func (p *Plugin) Manifest() Manifest {
	return p.manifest
}

func noControl(s string) bool {
	for _, r := range s {
		if unicode.IsControl(r) {
			return false
		}
	}
	return true
}

var versionPattern = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z]+)*)?$`)

func cleanRelative(path, label string) error {
	if !fs.ValidPath(path) || strings.HasPrefix(path, "/") || strings.ContainsAny(path, "\\?#%") {
		return fmt.Errorf("%s must be a relative path without escapes", label)
	}
	for part := range strings.SplitSeq(path, "/") {
		if strings.HasPrefix(part, ".") {
			return fmt.Errorf("%s must not contain dot-prefixed path segments", label)
		}
	}
	return nil
}

func validateManifest(m *Manifest, dir string, root *os.Root) error {
	if m.ManifestVersion != 1 {
		return fmt.Errorf("unsupported manifest_version %d", m.ManifestVersion)
	}
	if m.APIVersion != 1 {
		return fmt.Errorf("unsupported api_version %d", m.APIVersion)
	}
	if len(m.ID) > 64 || !idPattern.MatchString(m.ID) {
		return errors.New("id must be lowercase letters, digits, dashes or underscores, at most 64 characters")
	}
	if m.ID != dir {
		return errors.New("id must equal the plugin directory name")
	}
	if chars := utf8.RuneCountInString(m.Name); chars < 1 || chars > 80 || !noControl(m.Name) {
		return errors.New("name must be 1-80 characters without control characters")
	}
	if chars := utf8.RuneCountInString(m.Description); chars < 1 || chars > 500 || !noControl(m.Description) {
		return errors.New("description must be 1-500 characters without control characters")
	}
	if !versionPattern.MatchString(m.Version) {
		return errors.New("version must be semantic version x.y.z")
	}
	if m.Capabilities == nil {
		return errors.New("capabilities must be present, possibly empty")
	}
	seenCaps := map[string]bool{}
	for _, c := range m.Capabilities {
		if c != "project:read" && c != "project:write" && c != "files" && c != "vault" {
			return fmt.Errorf("unsupported capability %q", c)
		}
		if seenCaps[c] {
			return fmt.Errorf("duplicate capability %q", c)
		}
		seenCaps[c] = true
	}
	if seenCaps["project:write"] && !seenCaps["project:read"] {
		return errors.New("project:write requires project:read")
	}
	if err := cleanRelative(m.Entry, "entry"); err != nil || !strings.HasSuffix(m.Entry, ".html") {
		if err == nil {
			err = errors.New("entry must end in .html")
		}
		return err
	}
	st, err := root.Stat(m.Entry)
	if err != nil {
		return errors.New("entry file does not exist inside the plugin directory")
	}
	if !st.Mode().IsRegular() {
		return errors.New("entry file must be a regular file")
	}
	if m.Backend != "" {
		if err := cleanRelative(m.Backend, "backend"); err != nil {
			return err
		}
		st, err := root.Stat(m.Backend)
		if err != nil {
			return errors.New("backend file does not exist inside the plugin directory")
		}
		if !st.Mode().IsRegular() || st.Mode().Perm()&0o111 == 0 {
			return errors.New("backend must be a regular executable file")
		}
	}
	return nil
}

func readManifest(root *os.Root) (*Manifest, error) {
	st, err := root.Stat(manifestName)
	if err != nil {
		return nil, errors.New("manifest.json is missing or unreadable")
	}
	if !st.Mode().IsRegular() {
		return nil, errors.New("manifest.json must be a regular file")
	}
	if st.Size() > maxManifest {
		return nil, errors.New("manifest.json exceeds 64 KiB")
	}
	f, err := root.Open(manifestName)
	if err != nil {
		return nil, errors.New("manifest.json is missing or unreadable")
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxManifest+1))
	if err != nil {
		return nil, errors.New("manifest.json is unreadable")
	}
	if len(data) > maxManifest {
		return nil, errors.New("manifest.json exceeds 64 KiB")
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	var m Manifest
	if err := dec.Decode(&m); err != nil {
		return nil, fmt.Errorf("manifest.json is invalid JSON: %v", err)
	}
	if dec.Decode(&struct{}{}) != io.EOF {
		return nil, errors.New("manifest.json has trailing data")
	}
	return &m, nil
}

func load(base *os.Root, dir string) (*Plugin, error) {
	st, err := base.Stat(dir)
	if err != nil {
		return nil, errors.New("plugin directory is unreadable or escapes the plugins directory")
	}
	if !st.IsDir() {
		return nil, errors.New("plugin entry is not a directory")
	}
	root, err := base.OpenRoot(dir)
	if err != nil {
		return nil, errors.New("plugin directory is unreadable or escapes the plugins directory")
	}
	m, err := readManifest(root)
	if err != nil {
		root.Close()
		return nil, err
	}
	if err := validateManifest(m, dir, root); err != nil {
		root.Close()
		return nil, err
	}
	caps := append([]string(nil), m.Capabilities...)
	if caps == nil {
		caps = []string{}
	}
	return &Plugin{
		manifest: *m,
		root:     root,
		Info: Info{
			ID: m.ID, Name: m.Name, Version: m.Version, Description: m.Description, Entry: m.Entry,
			Capabilities: caps, Backend: m.Backend != "",
		},
	}, nil
}

// Scan reads one plugin directory anew. A missing or empty directory is not an error.
func Scan(dir string) Result {
	return scanOne(dir)
}

func scanOne(dir string) Result {
	result := Result{Plugins: []Info{}, Errors: []ScanError{}}
	if dir == "" {
		return result
	}
	base, err := os.OpenRoot(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return result
	}
	if err != nil {
		result.Errors = append(result.Errors, ScanError{Directory: ".", Error: "plugins directory is unreadable"})
		return result
	}
	defer base.Close()
	top, err := base.Open(".")
	if err != nil {
		result.Errors = append(result.Errors, ScanError{Directory: ".", Error: "plugins directory is unreadable"})
		return result
	}
	entries, err := top.ReadDir(-1)
	top.Close()
	if err != nil {
		result.Errors = append(result.Errors, ScanError{Directory: ".", Error: "plugins directory is unreadable"})
		return result
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Name() < entries[j].Name() })
	count := 0
	capped := false
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}
		pluginDir := entry.IsDir()
		if entry.Type()&os.ModeSymlink != 0 {
			st, err := base.Stat(name)
			if err != nil {
				result.Errors = append(result.Errors, ScanError{Directory: name, Error: "plugin directory is unreadable or escapes the plugins directory"})
				continue
			}
			pluginDir = st.IsDir()
		}
		if !pluginDir {
			continue
		}
		if count >= MaxPlugins {
			capped = true
			continue
		}
		count++
		plugin, err := load(base, name)
		if err != nil {
			result.Errors = append(result.Errors, ScanError{Directory: name, Error: err.Error()})
			continue
		}
		result.Plugins = append(result.Plugins, plugin.Info)
		plugin.Close()
	}
	if capped {
		result.Errors = append(result.Errors, ScanError{Directory: ".", Error: "more than 100 plugins; the rest were ignored"})
	}
	sort.Slice(result.Plugins, func(i, j int) bool { return result.Plugins[i].ID < result.Plugins[j].ID })
	sort.Slice(result.Errors, func(i, j int) bool { return result.Errors[i].Directory < result.Errors[j].Directory })
	return result
}

// ScanMerged scans built-in plugins first and then user-installed plugins. A
// user plugin using a built-in id is ignored and reported, so built-ins remain
// predictable even when the user plugin directory is writable.
func ScanMerged(builtinDir, userDir string) Result {
	result := scanOne(builtinDir)
	builtins := map[string]bool{}
	for _, plugin := range result.Plugins {
		builtins[plugin.ID] = true
	}
	if builtinDir != "" {
		if entries, err := os.ReadDir(builtinDir); err == nil {
			for _, entry := range entries {
				if entry.IsDir() || entry.Type()&os.ModeSymlink != 0 {
					builtins[entry.Name()] = true
				}
			}
		}
	}
	user := scanOne(userDir)
	for _, plugin := range user.Plugins {
		if builtins[plugin.ID] {
			result.Errors = append(result.Errors, ScanError{Directory: plugin.ID, Error: "a built-in plugin with this id exists; the user plugin was ignored"})
			continue
		}
		result.Plugins = append(result.Plugins, plugin)
	}
	result.Errors = append(result.Errors, user.Errors...)
	sort.Slice(result.Plugins, func(i, j int) bool { return result.Plugins[i].ID < result.Plugins[j].ID })
	sort.Slice(result.Errors, func(i, j int) bool { return result.Errors[i].Directory < result.Errors[j].Directory })
	return result
}

func directoryHasPlugin(dir, id string) bool {
	if dir == "" || !idPattern.MatchString(id) || len(id) > 64 {
		return false
	}
	st, err := os.Stat(filepath.Join(dir, id))
	return err == nil && st.IsDir()
}

// LoadMerged opens the built-in plugin with id when present, otherwise the
// user-installed one. It also returns the base directory for backend execution.
func LoadMerged(builtinDir, userDir, id string) (*Plugin, string, error) {
	if directoryHasPlugin(builtinDir, id) {
		plugin, err := Load(builtinDir, id)
		return plugin, builtinDir, err
	}
	plugin, err := Load(userDir, id)
	return plugin, userDir, err
}

// Load revalidates and opens one plugin for serving or execution.
func Load(dir, id string) (*Plugin, error) {
	if dir == "" || !idPattern.MatchString(id) || len(id) > 64 {
		return nil, errors.New("unknown plugin")
	}
	base, err := os.OpenRoot(dir)
	if err != nil {
		return nil, errors.New("unknown plugin")
	}
	defer base.Close()
	return load(base, id)
}

// Open validates and opens a served file inside the plugin.
func (p *Plugin) Open(name string) (*os.File, os.FileInfo, error) {
	if !fs.ValidPath(name) || strings.HasPrefix(name, "/") || strings.Contains(name, "\\") {
		return nil, nil, errors.New("invalid path")
	}
	for part := range strings.SplitSeq(name, "/") {
		if strings.HasPrefix(part, ".") {
			return nil, nil, errors.New("invalid path")
		}
	}
	if p.manifest.Backend != "" && name == p.manifest.Backend {
		return nil, nil, errors.New("backend is not served")
	}
	st, err := p.root.Stat(name)
	if err != nil {
		return nil, nil, errors.New("not found")
	}
	if !st.Mode().IsRegular() {
		return nil, nil, errors.New("not a regular file")
	}
	f, err := p.root.Open(name)
	if err != nil {
		return nil, nil, errors.New("not found")
	}
	return f, st, nil
}

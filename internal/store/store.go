// Package store keeps one YAML file per project and never leaves a partially
// written file behind.
package store

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"noctuaplan/internal/model"
)

const ext = ".yaml"

var (
	ErrNotFound = errors.New("project not found")
	// ErrConflict means the file changed since the caller last read it.
	ErrConflict = errors.New("the project file changed on disk")

	slugPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 _.-]{0,120}$`)
	notSlug     = regexp.MustCompile(`[^a-z0-9]+`)
)

type Info struct {
	Slug     string    `json:"slug"`
	Name     string    `json:"name"`
	Rev      string    `json:"rev"`
	Modified time.Time `json:"modified"`
	Error    string    `json:"error,omitempty"`
}

type Store struct {
	dir string
	mu  sync.Mutex // serializes read-compare-write sequences
}

// Open prepares the projects directory below dataDir.
func Open(dataDir string) (*Store, error) {
	dir := filepath.Join(dataDir, "projects")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	stale, _ := filepath.Glob(filepath.Join(dir, ".*.tmp-*"))
	for _, f := range stale {
		_ = os.Remove(f)
	}
	return &Store{dir: dir}, nil
}

// Rev identifies one exact version of a file's content.
func Rev(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func Slugify(name string) string {
	s := strings.Trim(notSlug.ReplaceAllString(strings.ToLower(name), "-"), "-")
	if len(s) > 60 {
		s = strings.TrimRight(s[:60], "-")
	}
	if s == "" {
		return "project"
	}
	return s
}

func (s *Store) path(slug string) (string, error) {
	if !slugPattern.MatchString(slug) {
		return "", ErrNotFound
	}
	return filepath.Join(s.dir, slug+ext), nil
}

// Slugs lists the project files, sorted.
func (s *Store) Slugs() ([]string, error) {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return nil, err
	}
	var slugs []string
	for _, e := range entries {
		slug, ok := strings.CutSuffix(e.Name(), ext)
		if ok && !e.IsDir() && slugPattern.MatchString(slug) {
			slugs = append(slugs, slug)
		}
	}
	slices.Sort(slugs)
	return slugs, nil
}

func (s *Store) Stat(slug string) (fs.FileInfo, error) {
	p, err := s.path(slug)
	if err != nil {
		return nil, err
	}
	return os.Stat(p)
}

// Read returns the raw file and its revision.
func (s *Store) Read(slug string) ([]byte, string, error) {
	p, err := s.path(slug)
	if err != nil {
		return nil, "", err
	}
	data, err := os.ReadFile(p)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, "", ErrNotFound
	}
	if err != nil {
		return nil, "", err
	}
	return data, Rev(data), nil
}

func (s *Store) Load(slug string) (*model.Document, string, error) {
	data, rev, err := s.Read(slug)
	if err != nil {
		return nil, "", err
	}
	doc, err := model.Decode(data)
	return doc, rev, err
}

// List describes every project, including ones that fail to parse.
func (s *Store) List() ([]Info, error) {
	slugs, err := s.Slugs()
	if err != nil {
		return nil, err
	}
	list := []Info{}
	for _, slug := range slugs {
		stat, err := s.Stat(slug)
		if err != nil {
			continue
		}
		info := Info{Slug: slug, Name: slug, Modified: stat.ModTime().UTC()}
		doc, rev, err := s.Load(slug)
		info.Rev = rev
		if err != nil {
			info.Error = err.Error()
		} else {
			info.Name = doc.Project.Name
		}
		list = append(list, info)
	}
	return list, nil
}

// Create writes doc to a new file named after the project.
func (s *Store) Create(doc *model.Document) (slug, rev string, err error) {
	data, err := encode(doc)
	if err != nil {
		return "", "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	slug = s.freeSlug(Slugify(doc.Project.Name), "")
	p, err := s.path(slug)
	if err != nil {
		return "", "", err
	}
	return slug, Rev(data), writeAtomic(p, data)
}

func (s *Store) freeSlug(base, own string) string {
	slug := base
	for i := 2; slug != own; i++ {
		if _, err := s.Stat(slug); errors.Is(err, fs.ErrNotExist) {
			break
		}
		slug = fmt.Sprintf("%s-%d", base, i)
	}
	return slug
}

// Save replaces a project, but only if the file is still at expectedRev.
func (s *Store) Save(slug string, doc *model.Document, expectedRev string) (string, error) {
	data, err := encode(doc)
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, current, err := s.Read(slug)
	if err != nil {
		return "", err
	}
	if current != expectedRev {
		return current, ErrConflict
	}
	p, _ := s.path(slug)
	return Rev(data), writeAtomic(p, data)
}

// Rename changes the project name and moves the file to the matching slug.
func (s *Store) Rename(slug, name string) (string, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, _, err := s.Load(slug)
	if err != nil {
		return "", "", err
	}
	doc.Project.Name = name
	data, err := encode(doc)
	if err != nil {
		return "", "", err
	}
	next := s.freeSlug(Slugify(name), slug)
	from, _ := s.path(slug)
	to, err := s.path(next)
	if err != nil {
		return "", "", err
	}
	if err := writeAtomic(to, data); err != nil {
		return "", "", err
	}
	if from != to {
		if err := os.Remove(from); err != nil {
			return "", "", err
		}
	}
	return next, Rev(data), syncDir(s.dir)
}

func (s *Store) Delete(slug string) error {
	p, err := s.path(slug)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.Remove(p); errors.Is(err, fs.ErrNotExist) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	return syncDir(s.dir)
}

func encode(doc *model.Document) ([]byte, error) {
	if err := doc.Normalize(); err != nil {
		return nil, &ValidationError{err}
	}
	return model.Encode(doc)
}

// ValidationError marks a document the caller must fix.
type ValidationError struct{ Err error }

func (e *ValidationError) Error() string { return e.Err.Error() }
func (e *ValidationError) Unwrap() error { return e.Err }

// writeAtomic writes to a temporary file, fsyncs it, renames it over path and
// fsyncs the directory, so a crash leaves either the old or the new content.
func writeAtomic(path string, data []byte) (err error) {
	mode := fs.FileMode(0o644)
	if stat, statErr := os.Stat(path); statErr == nil {
		mode = stat.Mode().Perm()
	}
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			_ = tmp.Close()
			_ = os.Remove(tmp.Name())
		}
	}()
	if _, err = tmp.Write(data); err != nil {
		return err
	}
	if err = tmp.Chmod(mode); err != nil {
		return err
	}
	if err = tmp.Sync(); err != nil {
		return err
	}
	if err = tmp.Close(); err != nil {
		return err
	}
	if err = os.Rename(tmp.Name(), path); err != nil {
		return err
	}
	return syncDir(dir)
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

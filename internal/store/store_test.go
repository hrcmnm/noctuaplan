package store

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"noctuaplan/internal/model"
)

func open(t *testing.T) (*Store, string) {
	t.Helper()
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	return s, filepath.Join(dir, "projects")
}

func doc(name string) *model.Document {
	return model.New(name, time.Date(2027, 1, 4, 0, 0, 0, 0, time.UTC))
}

func TestCreateSaveAndConflict(t *testing.T) {
	s, dir := open(t)
	slug, rev, err := s.Create(doc("Board Bring-up!"))
	if err != nil || slug != "board-bring-up" {
		t.Fatalf("slug=%q err=%v", slug, err)
	}
	if second, _, _ := s.Create(doc("Board bring up")); second != "board-bring-up-2" {
		t.Errorf("second slug = %q", second)
	}
	d, loaded, err := s.Load(slug)
	if err != nil || loaded != rev {
		t.Fatalf("load: %v", err)
	}
	d.Project.Description = "changed"
	next, err := s.Save(slug, d, rev)
	if err != nil || next == rev {
		t.Fatalf("save: %v", err)
	}
	if _, err := s.Save(slug, d, rev); !errors.Is(err, ErrConflict) {
		t.Errorf("stale save: %v", err)
	}
	left, _ := filepath.Glob(filepath.Join(dir, ".*"))
	if len(left) != 0 {
		t.Errorf("temporary files left behind: %v", left)
	}
}

func TestInvalidDocumentLeavesFileUntouched(t *testing.T) {
	s, _ := open(t)
	slug, rev, _ := s.Create(doc("A"))
	bad := doc("A")
	bad.Project.StartDate = "soon"
	var invalid *ValidationError
	if _, err := s.Save(slug, bad, rev); !errors.As(err, &invalid) {
		t.Fatalf("err = %v", err)
	}
	if _, now, _ := s.Read(slug); now != rev {
		t.Error("file changed")
	}
}

func TestRenameDeleteAndBrokenFiles(t *testing.T) {
	s, dir := open(t)
	slug, _, _ := s.Create(doc("Old name"))
	next, _, err := s.Rename(slug, "New name")
	if err != nil || next != "new-name" {
		t.Fatalf("rename: %q %v", next, err)
	}
	if _, _, err := s.Read(slug); !errors.Is(err, ErrNotFound) {
		t.Error("old file still present")
	}
	if same, _, _ := s.Rename(next, "New Name"); same != next {
		t.Errorf("same slug rename moved to %q", same)
	}
	if err := os.WriteFile(filepath.Join(dir, "broken.yaml"), []byte("nope: ["), 0o644); err != nil {
		t.Fatal(err)
	}
	list, err := s.List()
	if err != nil || len(list) != 2 || list[0].Error == "" {
		t.Fatalf("list = %+v, %v", list, err)
	}
	if err := s.Delete(next); err != nil {
		t.Fatal(err)
	}
	if err := s.Delete("../etc/passwd"); !errors.Is(err, ErrNotFound) {
		t.Errorf("traversal: %v", err)
	}
}

func TestWatcherSeesExternalEdits(t *testing.T) {
	s, dir := open(t)
	slug, _, _ := s.Create(doc("A"))
	w := NewWatcher(s)
	if c := w.Scan(); len(c) != 0 {
		t.Fatalf("unexpected changes %v", c)
	}
	path := filepath.Join(dir, slug+ext)
	data, _ := os.ReadFile(path)
	if err := os.WriteFile(path, []byte(strings.Replace(string(data), "name: A", "name: Edited", 1)), 0o644); err != nil {
		t.Fatal(err)
	}
	if c := w.Scan(); len(c) != 1 || c[0].Slug != slug || c[0].Deleted {
		t.Fatalf("changes = %v", c)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if c := w.Scan(); len(c) != 1 || !c[0].Deleted {
		t.Fatalf("changes = %v", c)
	}
}

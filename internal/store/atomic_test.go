package store

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"

	"noctuaplan/internal/model"
)

func leftovers(t *testing.T, dir string) []string {
	t.Helper()
	left, err := filepath.Glob(filepath.Join(dir, ".*"))
	if err != nil {
		t.Fatal(err)
	}
	return left
}

// Every writer increments a counter with load-save-retry while readers parse
// the file. A torn write would fail to parse; a lost update would miscount.
func TestConcurrentWritesAreAtomicAndNeverLost(t *testing.T) {
	const writers, rounds = 8, 15
	s, dir := open(t)
	first := doc("Stress")
	first.Project.Description = "0"
	// A large payload makes a partial write visible if one were possible.
	for i := range 300 {
		first.Tasks = append(first.Tasks, model.Task{ID: "t" + strconv.Itoa(i), Name: strings.Repeat("x", 200)})
	}
	slug, _, err := s.Create(first)
	if err != nil {
		t.Fatal(err)
	}

	stop := make(chan struct{})
	var readers, group sync.WaitGroup
	for range 4 {
		readers.Go(func() {
			for {
				select {
				case <-stop:
					return
				default:
				}
				if d, _, err := s.Load(slug); err != nil || len(d.Tasks) != 300 {
					t.Errorf("reader saw a partial file: %v", err)
					return
				}
			}
		})
	}
	for range writers {
		group.Go(func() {
			for done := 0; done < rounds; {
				d, rev, err := s.Load(slug)
				if err != nil {
					t.Errorf("load: %v", err)
					return
				}
				n, _ := strconv.Atoi(d.Project.Description)
				d.Project.Description = strconv.Itoa(n + 1)
				switch _, err := s.Save(slug, d, rev); {
				case err == nil:
					done++
				case !errors.Is(err, ErrConflict):
					t.Errorf("save: %v", err)
					return
				}
			}
		})
	}
	group.Wait()
	close(stop)
	readers.Wait()

	d, _, err := s.Load(slug)
	if err != nil || d.Project.Description != strconv.Itoa(writers*rounds) {
		t.Errorf("counter = %q, want %d (%v)", d.Project.Description, writers*rounds, err)
	}
	if left := leftovers(t, dir); len(left) != 0 {
		t.Errorf("temporary files left behind: %v", left)
	}
}

func TestConcurrentCreatesGetDistinctSlugs(t *testing.T) {
	s, _ := open(t)
	var group sync.WaitGroup
	for range 20 {
		group.Go(func() {
			if _, _, err := s.Create(doc("Same")); err != nil {
				t.Error(err)
			}
		})
	}
	group.Wait()
	if slugs, _ := s.Slugs(); len(slugs) != 20 {
		t.Errorf("%d files for 20 creates", len(slugs))
	}
}

func TestExternalEditIsNeverOverwritten(t *testing.T) {
	s, dir := open(t)
	slug, rev, _ := s.Create(doc("A"))
	path := filepath.Join(dir, slug+ext)
	edited := []byte("# edited by hand\n")
	data, _ := os.ReadFile(path)
	edited = append(edited, data...)
	if err := os.WriteFile(path, edited, 0o644); err != nil {
		t.Fatal(err)
	}
	current, err := s.Save(slug, doc("A"), rev)
	if !errors.Is(err, ErrConflict) || current != Rev(edited) {
		t.Fatalf("save over an external edit: rev=%q err=%v", current, err)
	}
	if after, _ := os.ReadFile(path); string(after) != string(edited) {
		t.Error("the external edit was overwritten")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Save(slug, doc("A"), rev); !errors.Is(err, ErrNotFound) {
		t.Errorf("save to a deleted file: %v", err)
	}
}

func TestFailedWriteLeavesNoTemporaryFile(t *testing.T) {
	dir := t.TempDir()
	// Renaming a file over a directory fails after the temporary file exists.
	target := filepath.Join(dir, "taken.yaml")
	if err := os.Mkdir(target, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := writeAtomic(target, []byte("data")); err == nil {
		t.Fatal("expected the rename to fail")
	}
	if left := leftovers(t, dir); len(left) != 0 {
		t.Errorf("temporary files left behind: %v", left)
	}
	if err := writeAtomic(filepath.Join(dir, "missing", "a.yaml"), nil); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("write into a missing directory: %v", err)
	}
}

func TestWriteKeepsPermissionsAndOpenRemovesCrashLeftovers(t *testing.T) {
	dir := t.TempDir()
	projects := filepath.Join(dir, "projects")
	if err := os.MkdirAll(projects, 0o755); err != nil {
		t.Fatal(err)
	}
	stale := filepath.Join(projects, ".a.yaml.tmp-123")
	if err := os.WriteFile(stale, []byte("half a fi"), 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(stale); !errors.Is(err, fs.ErrNotExist) {
		t.Error("crash leftover was not removed")
	}
	slug, rev, _ := s.Create(doc("A"))
	path := filepath.Join(projects, slug+ext)
	if err := os.Chmod(path, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Save(slug, doc("A"), rev); err != nil {
		t.Fatal(err)
	}
	if stat, _ := os.Stat(path); stat.Mode().Perm() != 0o600 {
		t.Errorf("mode = %v", stat.Mode().Perm())
	}
}

func TestSlugifyAndPathsStayInsideTheProjectsDirectory(t *testing.T) {
	s, dir := open(t)
	for _, name := range []string{"../../etc/passwd", "/etc/passwd", "a\x00b", `..\windows`, "...", "", strings.Repeat("long name ", 40)} {
		slug := Slugify(name)
		if !slugPattern.MatchString(slug) || len(slug) > 60 || strings.ContainsAny(slug, "/\\\x00.") {
			t.Errorf("Slugify(%q) = %q", name, slug)
		}
	}
	for _, slug := range []string{"..", "../x", "a/../../x", "/etc/passwd", "a\x00", ".hidden", `a\b`, "", strings.Repeat("a", 200)} {
		if p, err := s.path(slug); err == nil {
			t.Errorf("path(%q) = %q", slug, p)
		}
		_, _, readErr := s.Read(slug)
		_, saveErr := s.Save(slug, doc("A"), "")
		_, _, renameErr := s.Rename(slug, "B")
		for _, err := range []error{readErr, saveErr, renameErr, s.Delete(slug)} {
			if !errors.Is(err, ErrNotFound) {
				t.Errorf("%q: %v", slug, err)
			}
		}
	}
	if p, _ := s.path("ok"); filepath.Dir(p) != dir {
		t.Errorf("path = %q", p)
	}
}

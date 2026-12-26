package store

import (
	"context"
	"time"
)

// Change reports that a project file appeared, changed or disappeared.
type Change struct {
	Slug    string `json:"slug"`
	Rev     string `json:"rev,omitempty"`
	Deleted bool   `json:"deleted,omitempty"`
}

type seen struct {
	size    int64
	modTime time.Time
	rev     string
}

// Watcher polls the projects directory. Polling works on every kind of Docker
// volume, including ones that do not deliver file system events.
type Watcher struct {
	store *Store
	files map[string]seen
}

// NewWatcher records the current state as the baseline.
func NewWatcher(s *Store) *Watcher {
	w := &Watcher{store: s, files: map[string]seen{}}
	w.Scan()
	return w
}

// Scan returns what changed since the previous scan.
func (w *Watcher) Scan() []Change {
	slugs, err := w.store.Slugs()
	if err != nil {
		return nil
	}
	var changes []Change
	present := map[string]bool{}
	for _, slug := range slugs {
		stat, err := w.store.Stat(slug)
		if err != nil {
			continue
		}
		present[slug] = true
		old := w.files[slug]
		if old.rev != "" && old.size == stat.Size() && old.modTime.Equal(stat.ModTime()) {
			continue
		}
		_, rev, err := w.store.Read(slug)
		if err != nil {
			continue
		}
		w.files[slug] = seen{stat.Size(), stat.ModTime(), rev}
		if rev != old.rev {
			changes = append(changes, Change{Slug: slug, Rev: rev})
		}
	}
	for slug := range w.files {
		if !present[slug] {
			delete(w.files, slug)
			changes = append(changes, Change{Slug: slug, Deleted: true})
		}
	}
	return changes
}

// Run scans until ctx is done.
func (w *Watcher) Run(ctx context.Context, every time.Duration, emit func(Change)) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			for _, c := range w.Scan() {
				emit(c)
			}
		}
	}
}

// Package server exposes the project store over a small JSON API and serves
// the embedded frontend.
package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"noctuaplan/internal/model"
	"noctuaplan/internal/store"
)

const (
	maxBody = 10 << 20
	// clientHeader must accompany every write. A foreign web page cannot set it
	// without a CORS preflight, which this server never approves.
	clientHeader = "X-NoctuaPlan"
)

type Config struct {
	Store *store.Store
	Web   fs.FS
	// AllowedHosts restricts the Host header (DNS rebinding protection).
	// Empty means any host is accepted.
	AllowedHosts []string
}

type Server struct {
	cfg     Config
	mu      sync.Mutex
	clients map[chan store.Change]struct{}
}

func New(cfg Config) *Server {
	return &Server{cfg: cfg, clients: map[chan store.Change]struct{}{}}
}

// Publish sends a file change to every connected browser.
func (s *Server) Publish(c store.Change) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for ch := range s.clients {
		select {
		case ch <- c:
		default: // a stalled client resynchronizes when it reconnects
		}
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.health)
	mux.HandleFunc("GET /api/projects", s.list)
	mux.HandleFunc("POST /api/projects", s.create)
	mux.HandleFunc("POST /api/import", s.importFile)
	mux.HandleFunc("GET /api/projects/{slug}", s.get)
	mux.HandleFunc("PUT /api/projects/{slug}", s.put)
	mux.HandleFunc("DELETE /api/projects/{slug}", s.remove)
	mux.HandleFunc("POST /api/projects/{slug}/rename", s.rename)
	mux.HandleFunc("GET /api/projects/{slug}/export", s.export)
	mux.HandleFunc("GET /api/events", s.events)
	mux.Handle("GET /api/", http.NotFoundHandler())
	mux.Handle("GET /", s.static())
	return s.guard(mux)
}

func (s *Server) guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !s.hostAllowed(r.Host) {
			fail(w, http.StatusForbidden, "host not allowed; see ALLOWED_HOSTS in .env.example")
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Header.Get(clientHeader) == "" {
			fail(w, http.StatusForbidden, "missing "+clientHeader+" header")
			return
		}
		h := w.Header()
		h.Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		r.Body = http.MaxBytesReader(w, r.Body, maxBody)
		next.ServeHTTP(w, r)
	})
}

func (s *Server) hostAllowed(hostport string) bool {
	if len(s.cfg.AllowedHosts) == 0 {
		return true
	}
	host := hostport
	if h, _, err := net.SplitHostPort(hostport); err == nil {
		host = h
	}
	host = strings.Trim(host, "[]")
	return slices.ContainsFunc(s.cfg.AllowedHosts, func(a string) bool { return a == "*" || strings.EqualFold(a, host) })
}

func (s *Server) health(w http.ResponseWriter, _ *http.Request) {
	if _, err := s.cfg.Store.Slugs(); err != nil {
		fail(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	reply(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) list(w http.ResponseWriter, _ *http.Request) {
	list, err := s.cfg.Store.List()
	if err != nil {
		failErr(w, err)
		return
	}
	reply(w, http.StatusOK, list)
}

type project struct {
	Slug     string          `json:"slug"`
	Rev      string          `json:"rev"`
	Document *model.Document `json:"document,omitempty"`
}

func (s *Server) get(w http.ResponseWriter, r *http.Request) {
	doc, rev, err := s.cfg.Store.Load(r.PathValue("slug"))
	if err != nil && rev != "" {
		// The file exists but does not parse: report why and leave it alone.
		fail(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	if err != nil {
		failErr(w, err)
		return
	}
	reply(w, http.StatusOK, project{r.PathValue("slug"), rev, doc})
}

func (s *Server) put(w http.ResponseWriter, r *http.Request) {
	var doc model.Document
	if !body(w, r, &doc) {
		return
	}
	slug := r.PathValue("slug")
	rev, err := s.cfg.Store.Save(slug, &doc, strings.Trim(r.Header.Get("If-Match"), `"`))
	if err != nil {
		failErr(w, err)
		return
	}
	reply(w, http.StatusOK, project{Slug: slug, Rev: rev})
}

type createRequest struct {
	Name     string          `json:"name"`
	From     string          `json:"from"`     // duplicate this project
	Document *model.Document `json:"document"` // or create from this content
}

func (s *Server) create(w http.ResponseWriter, r *http.Request) {
	var req createRequest
	if !body(w, r, &req) {
		return
	}
	doc := req.Document
	if req.From != "" {
		var err error
		if doc, _, err = s.cfg.Store.Load(req.From); err != nil {
			failErr(w, err)
			return
		}
	}
	if doc == nil {
		doc = model.New(req.Name, time.Now())
	} else if req.Name != "" {
		doc.Project.Name = req.Name
	}
	s.store(w, doc)
}

func (s *Server) importFile(w http.ResponseWriter, r *http.Request) {
	data, err := io.ReadAll(r.Body)
	if err != nil {
		fail(w, http.StatusRequestEntityTooLarge, err.Error())
		return
	}
	doc, err := model.Decode(data)
	if err != nil {
		fail(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	s.store(w, doc)
}

func (s *Server) store(w http.ResponseWriter, doc *model.Document) {
	slug, rev, err := s.cfg.Store.Create(doc)
	if err != nil {
		failErr(w, err)
		return
	}
	reply(w, http.StatusCreated, project{Slug: slug, Rev: rev})
}

func (s *Server) rename(w http.ResponseWriter, r *http.Request) {
	var req createRequest
	if !body(w, r, &req) {
		return
	}
	slug, rev, err := s.cfg.Store.Rename(r.PathValue("slug"), req.Name)
	if err != nil {
		failErr(w, err)
		return
	}
	reply(w, http.StatusOK, project{Slug: slug, Rev: rev})
}

func (s *Server) remove(w http.ResponseWriter, r *http.Request) {
	if err := s.cfg.Store.Delete(r.PathValue("slug")); err != nil {
		failErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) export(w http.ResponseWriter, r *http.Request) {
	slug, format := r.PathValue("slug"), r.URL.Query().Get("format")
	var data []byte
	var err error
	contentType := "application/yaml"
	switch format {
	case "", "yaml":
		format = "yaml"
		data, _, err = s.cfg.Store.Read(slug)
	case "json":
		contentType = "application/json"
		var doc *model.Document
		if doc, _, err = s.cfg.Store.Load(slug); err == nil {
			data, err = model.EncodeJSON(doc)
		}
	default:
		fail(w, http.StatusBadRequest, "format must be yaml or json")
		return
	}
	if err != nil {
		failErr(w, err)
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", slug+"."+format))
	_, _ = w.Write(data)
}

func (s *Server) events(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		fail(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}
	ch := make(chan store.Change, 32)
	s.mu.Lock()
	s.clients[ch] = struct{}{}
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.clients, ch)
		s.mu.Unlock()
	}()
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	fmt.Fprint(w, "retry: 2000\n\n")
	flusher.Flush()
	heartbeat := time.NewTicker(25 * time.Second)
	defer heartbeat.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-heartbeat.C:
			fmt.Fprint(w, ": ping\n\n")
		case c := <-ch:
			data, _ := json.Marshal(c)
			fmt.Fprintf(w, "data: %s\n\n", data)
		}
		flusher.Flush()
	}
}

// Serve runs until ctx is cancelled, then shuts down gracefully. Cancelling
// also ends the long-lived event streams.
func Serve(ctx context.Context, addr string, handler http.Handler) error {
	srv := &http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
		BaseContext:       func(net.Listener) context.Context { return ctx },
	}
	done := make(chan error, 1)
	go func() { done <- srv.ListenAndServe() }()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		timeout, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return srv.Shutdown(timeout)
	}
}

func (s *Server) static() http.Handler {
	files := http.FileServerFS(s.cfg.Web)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cache := "no-cache"
		if strings.HasPrefix(r.URL.Path, "/assets/") {
			cache = "public, max-age=31536000, immutable"
		}
		w.Header().Set("Cache-Control", cache)
		files.ServeHTTP(w, r)
	})
}

func body(w http.ResponseWriter, r *http.Request, into any) bool {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(into); err != nil {
		fail(w, http.StatusBadRequest, "invalid request body: "+err.Error())
		return false
	}
	return true
}

func reply(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, status int, message string) {
	reply(w, status, map[string]string{"error": message})
}

func failErr(w http.ResponseWriter, err error) {
	var invalid *store.ValidationError
	switch {
	case errors.Is(err, store.ErrNotFound):
		fail(w, http.StatusNotFound, err.Error())
	case errors.Is(err, store.ErrConflict):
		fail(w, http.StatusConflict, err.Error())
	case errors.As(err, &invalid):
		fail(w, http.StatusUnprocessableEntity, err.Error())
	default:
		log.Printf("request failed: %v", err)
		fail(w, http.StatusInternalServerError, err.Error())
	}
}

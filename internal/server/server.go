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
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"noctuaplan/internal/model"
	"noctuaplan/internal/plugins"
	"noctuaplan/internal/store"
	"noctuaplan/internal/vault"
)

const (
	maxBody       = 10 << 20
	maxPluginFile = 5 << 20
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
	PluginDir    string
	// BuiltinPluginDir contains plugins shipped inside the application image.
	BuiltinPluginDir string
	// Vault stores encrypted per-plugin project settings. Nil disables vault plugins.
	Vault *vault.Vault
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
	mux.HandleFunc("GET /api/health", s.health)
	mux.HandleFunc("GET /api/projects", s.list)
	mux.HandleFunc("POST /api/projects", s.create)
	mux.HandleFunc("POST /api/import", s.importFile)
	mux.HandleFunc("GET /api/projects/{slug}", s.get)
	mux.HandleFunc("PUT /api/projects/{slug}", s.put)
	mux.HandleFunc("DELETE /api/projects/{slug}", s.remove)
	mux.HandleFunc("POST /api/projects/{slug}/rename", s.rename)
	mux.HandleFunc("GET /api/projects/{slug}/export", s.export)
	mux.HandleFunc("GET /api/events", s.events)
	mux.HandleFunc("GET /api/vault", s.vaultStatus)
	mux.HandleFunc("POST /api/vault/unlock", s.vaultUnlock)
	mux.HandleFunc("POST /api/vault/lock", s.vaultLock)
	mux.HandleFunc("POST /api/vault/reset", s.vaultReset)
	mux.HandleFunc("POST /api/plugins/{id}/vault/copy", s.vaultCopy)
	mux.HandleFunc("GET /api/plugins", s.pluginList)
	mux.HandleFunc("POST /api/plugins/{id}/actions/{action}", s.pluginAction)
	mux.HandleFunc("POST /api/preview", s.preview)
	mux.Handle("GET /api/", http.NotFoundHandler())
	mux.HandleFunc("GET /plugins/_sdk/noctuaplan.js", s.pluginSDK)
	mux.HandleFunc("GET /plugins/_sdk/noctuaplan.css", s.pluginSDKCSS)
	mux.HandleFunc("GET /plugins/{id}/{path...}", s.pluginFile)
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
	// A slug can be reused after its YAML file was deleted outside the app. Drop
	// stale encrypted plugin state so the new project never inherits it. The
	// store operation has already succeeded, so a vault problem is not fatal.
	if s.cfg.Vault != nil {
		if err := s.cfg.Vault.DeleteProject(slug); err != nil {
			log.Printf("vault cleanup for created project %q: %v", slug, err)
		}
	}
	reply(w, http.StatusCreated, project{Slug: slug, Rev: rev})
}

func (s *Server) rename(w http.ResponseWriter, r *http.Request) {
	var req createRequest
	if !body(w, r, &req) {
		return
	}
	old := r.PathValue("slug")
	slug, rev, err := s.cfg.Store.Rename(old, req.Name)
	if err != nil {
		failErr(w, err)
		return
	}
	if s.cfg.Vault != nil {
		if err := s.cfg.Vault.RenameProject(old, slug); err != nil {
			log.Printf("vault rename %q -> %q after project rename: %v", old, slug, err)
		}
	}
	reply(w, http.StatusOK, project{Slug: slug, Rev: rev})
}

func (s *Server) remove(w http.ResponseWriter, r *http.Request) {
	slug := r.PathValue("slug")
	if err := s.cfg.Store.Delete(slug); err != nil {
		failErr(w, err)
		return
	}
	if s.cfg.Vault != nil {
		if err := s.cfg.Vault.DeleteProject(slug); err != nil {
			log.Printf("vault delete for removed project %q: %v", slug, err)
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) export(w http.ResponseWriter, r *http.Request) {
	slug := r.PathValue("slug")
	data, _, err := s.cfg.Store.Read(slug)
	if err != nil {
		failErr(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/yaml")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", slug+".yaml"))
	_, _ = w.Write(data)
}

func (s *Server) vaultAvailable(w http.ResponseWriter) *vault.Vault {
	if s.cfg.Vault == nil {
		fail(w, http.StatusServiceUnavailable, "the plugin vault is unavailable")
		return nil
	}
	return s.cfg.Vault
}

func (s *Server) vaultStatus(w http.ResponseWriter, _ *http.Request) {
	v := s.vaultAvailable(w)
	if v == nil {
		return
	}
	initialized, unlocked := v.Status()
	response := map[string]any{"initialized": initialized, "unlocked": unlocked}
	if err := v.LoadError(); err != nil {
		response["error"] = err.Error()
	}
	reply(w, http.StatusOK, response)
}

type vaultPasswordRequest struct {
	Password string `json:"password"`
}

func (s *Server) vaultUnlock(w http.ResponseWriter, r *http.Request) {
	v := s.vaultAvailable(w)
	if v == nil {
		return
	}
	var req vaultPasswordRequest
	if !body(w, r, &req) {
		return
	}
	if err := v.Unlock(req.Password); err != nil {
		switch {
		case errors.Is(err, vault.ErrWrongPassword):
			fail(w, http.StatusForbidden, err.Error())
		case errors.Is(err, vault.ErrShortPassword):
			fail(w, http.StatusBadRequest, err.Error())
		default:
			fail(w, http.StatusInternalServerError, err.Error())
		}
		return
	}
	reply(w, http.StatusOK, map[string]bool{"initialized": true, "unlocked": true})
}

func (s *Server) vaultLock(w http.ResponseWriter, _ *http.Request) {
	v := s.vaultAvailable(w)
	if v == nil {
		return
	}
	v.Lock()
	reply(w, http.StatusOK, map[string]bool{"initialized": true, "unlocked": false})
}

func (s *Server) vaultReset(w http.ResponseWriter, _ *http.Request) {
	v := s.vaultAvailable(w)
	if v == nil {
		return
	}
	if err := v.Reset(); err != nil {
		fail(w, http.StatusInternalServerError, err.Error())
		return
	}
	reply(w, http.StatusOK, map[string]bool{"initialized": false, "unlocked": false})
}

type vaultCopyRequest struct {
	From string `json:"from"`
	To   string `json:"to"`
}

func (s *Server) vaultCopy(w http.ResponseWriter, r *http.Request) {
	v := s.vaultAvailable(w)
	if v == nil {
		return
	}
	var req vaultCopyRequest
	if !body(w, r, &req) {
		return
	}
	if !pluginActionPattern.MatchString(r.PathValue("id")) {
		fail(w, http.StatusBadRequest, "invalid plugin id")
		return
	}
	if err := v.Copy(r.PathValue("id"), req.From, req.To); err != nil {
		switch {
		case errors.Is(err, vault.ErrLocked):
			fail(w, http.StatusLocked, err.Error())
		case errors.Is(err, vault.ErrNotFound):
			fail(w, http.StatusNotFound, err.Error())
		default:
			fail(w, http.StatusInternalServerError, err.Error())
		}
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) pluginList(w http.ResponseWriter, _ *http.Request) {
	reply(w, http.StatusOK, plugins.ScanMerged(s.cfg.BuiltinPluginDir, s.cfg.PluginDir))
}

var pluginTypes = map[string]string{
	".html": "text/html; charset=utf-8",
	".js":   "text/javascript; charset=utf-8",
	".css":  "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".txt":  "text/plain; charset=utf-8",
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".gif":  "image/gif",
	".svg":  "image/svg+xml",
	".webp": "image/webp",
	".ico":  "image/x-icon",
}

func (s *Server) pluginFile(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	name := r.PathValue("path")
	plugin, _, err := plugins.LoadMerged(s.cfg.BuiltinPluginDir, s.cfg.PluginDir, id)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer plugin.Close()
	if name == "" || name == plugin.Manifest().Backend {
		http.NotFound(w, r)
		return
	}
	f, st, err := plugin.Open(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	if st.Size() > maxPluginFile {
		http.NotFound(w, r)
		return
	}
	dot := strings.LastIndex(name, ".")
	if dot < 0 {
		http.NotFound(w, r)
		return
	}
	ext := strings.ToLower(name[dot:])
	contentType, ok := pluginTypes[ext]
	if !ok {
		http.NotFound(w, r)
		return
	}
	h := w.Header()
	h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts")
	h.Set("X-DNS-Prefetch-Control", "off")
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Type", contentType)
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, io.LimitReader(f, maxPluginFile))
}

var pluginActionPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)

func (s *Server) pluginSDK(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(plugins.SDKJS)
}

func (s *Server) pluginSDKCSS(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/css; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(plugins.SDKCSS)
}

type pluginActionRequest struct {
	Params  json.RawMessage         `json:"params"`
	Project *plugins.BackendProject `json:"project,omitempty"`
}

func capability(plugin plugins.Info, wanted string) bool {
	return slices.Contains(plugin.Capabilities, wanted)
}

func (s *Server) pluginAction(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	action := r.PathValue("action")
	if !pluginActionPattern.MatchString(action) {
		fail(w, http.StatusBadRequest, "invalid action name")
		return
	}
	var req pluginActionRequest
	if !body(w, r, &req) {
		return
	}
	trimmed := strings.TrimSpace(string(req.Params))
	if trimmed == "" || trimmed == "null" || !strings.HasPrefix(trimmed, "{") {
		fail(w, http.StatusBadRequest, "params must be an object")
		return
	}
	plugin, pluginBase, err := plugins.LoadMerged(s.cfg.BuiltinPluginDir, s.cfg.PluginDir, id)
	if err != nil {
		fail(w, http.StatusNotFound, "unknown plugin")
		return
	}
	info := plugin.Info
	backendless := !info.Backend
	plugin.Close()
	if backendless {
		fail(w, http.StatusBadRequest, "plugin has no backend")
		return
	}
	project := req.Project
	if !capability(info, "project:read") {
		project = nil
	}
	var state json.RawMessage
	if capability(info, "vault") {
		if s.cfg.Vault == nil {
			fail(w, http.StatusServiceUnavailable, "the plugin vault is unavailable")
			return
		}
		_, unlocked := s.cfg.Vault.Status()
		if !unlocked {
			fail(w, http.StatusLocked, "the plugin vault is locked")
			return
		}
		if project == nil || project.Slug == "" {
			fail(w, http.StatusBadRequest, "vault actions require the current project")
			return
		}
		var err error
		state, _, err = s.cfg.Vault.Read(id, project.Slug)
		if err != nil {
			fail(w, http.StatusInternalServerError, err.Error())
			return
		}
	}

	h := w.Header()
	h.Set("Content-Type", "application/x-ndjson")
	h.Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	flusher, canFlush := w.(http.Flusher)
	writeEvent := func(event plugins.Event) error {
		if len(event.State) != 0 {
			if capability(info, "vault") && project != nil {
				if err := s.cfg.Vault.Write(id, project.Slug, event.State); err != nil {
					event = plugins.Event{Type: "error", Message: "The encrypted plugin settings could not be saved: " + err.Error()}
				}
			}
			// Vault state is for the backend and server only; never stream it.
			event.State = nil
		}
		line, err := json.Marshal(event)
		if err != nil {
			return err
		}
		if _, err := w.Write(append(line, '\n')); err != nil {
			return err
		}
		if canFlush {
			flusher.Flush()
		}
		return nil
	}
	runner := plugins.Runner{Timeout: plugins.DefaultBackendTimeout, State: state}
	err = runner.RunBackend(r.Context(), pluginBase, id, action, req.Params, project, writeEvent)
	var failure *plugins.Failure
	if errors.As(err, &failure) && strings.TrimSpace(failure.StderrTail) != "" {
		log.Printf("plugin %s backend stderr tail:\n%s", id, failure.StderrTail)
	}
}

func (s *Server) preview(w http.ResponseWriter, r *http.Request) {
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
	reply(w, http.StatusOK, map[string]any{"document": doc})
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

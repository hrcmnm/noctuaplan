// Package gittest provides a real git HTTP and SSH server for integration and
// end-to-end tests. It delegates the git protocol to the git executable.
package gittest

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"

	"golang.org/x/crypto/ssh"
)

const (
	Username = "gituser"
	Password = "gitpass"
)

// Server is a test git server. HTTPBasicAuth is required for git-over-HTTP;
// SSH accepts any public key so tests can exercise NoctuaPlan's key handling
// without depending on a provider-specific key format.
type Server struct {
	Root       string
	HTTPAddr   string
	SSHAddr    string
	httpServer *http.Server
	httpLn     net.Listener
	sshLn      net.Listener
	hostKeys   []*recordedHostKey
	enabled    map[string]bool
	closeOnce  sync.Once
	mu         sync.RWMutex
	httpHook   func(*http.Request)
	modes      map[string]string
}

// HostKey describes one SSH host key offered by the test server.
type HostKey struct {
	Type        string
	Fingerprint string
}

type recordedHostKey struct {
	signer      ssh.Signer
	keyType     string
	fingerprint string
	uses        atomic.Int32
}

func (k *recordedHostKey) PublicKey() ssh.PublicKey { return k.signer.PublicKey() }

func (k *recordedHostKey) Sign(random io.Reader, data []byte) (*ssh.Signature, error) {
	k.uses.Add(1)
	return k.signer.Sign(random, data)
}

func (k *recordedHostKey) SignWithAlgorithm(random io.Reader, data []byte, algorithm string) (*ssh.Signature, error) {
	k.uses.Add(1)
	algorithmSigner, ok := k.signer.(ssh.AlgorithmSigner)
	if !ok {
		return nil, errors.New("underlying signer does not support algorithm selection")
	}
	return algorithmSigner.SignWithAlgorithm(random, data, algorithm)
}

func mustHostKeys() ([]*recordedHostKey, error) {
	_, edKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	ecKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	rsaKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return nil, err
	}
	out := make([]*recordedHostKey, 0, 3)
	for _, key := range []any{ecKey, edKey, rsaKey} {
		signer, err := ssh.NewSignerFromKey(key)
		if err != nil {
			return nil, err
		}
		public := signer.PublicKey()
		out = append(out, &recordedHostKey{signer: signer, keyType: public.Type(), fingerprint: ssh.FingerprintSHA256(public)})
	}
	return out, nil
}

// HostKeys returns the host keys currently offered by the SSH server.
func (s *Server) HostKeys() []HostKey {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]HostKey, 0, len(s.hostKeys))
	for _, key := range s.hostKeys {
		if s.enabled[key.keyType] {
			out = append(out, HostKey{Type: key.keyType, Fingerprint: key.fingerprint})
		}
	}
	return out
}

// HostKeyUses reports how many times each host key type has been used for a
// server host-key signature. Tests use deltas to observe client negotiation.
func (s *Server) HostKeyUses() map[string]int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := map[string]int{}
	for _, key := range s.hostKeys {
		out[key.keyType] = int(key.uses.Load())
	}
	return out
}

// SetHostKeyTypes selects which host key types are offered. It is intended
// for tests that simulate a provider rotating away from a pinned key type.
func (s *Server) SetHostKeyTypes(types ...string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.enabled = map[string]bool{}
	for _, keyType := range types {
		s.enabled[keyType] = true
	}
}

// SetHTTPHook installs a test hook invoked after authentication but before
// git http-backend handles a request. Pass nil to remove it.
func (s *Server) SetHTTPHook(hook func(*http.Request)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.httpHook = hook
}

// SetRepoMode selects the test authentication mode: empty means private,
// "public401" and "public403" allow unauthenticated reads but require write
// authentication with the corresponding refusal status.
func (s *Server) SetRepoMode(name, mode string) {
	if !strings.HasSuffix(name, ".git") {
		name += ".git"
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.modes[name] = mode
}

func run(name string, args ...string) error {
	cmd := exec.Command(name, args...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s %s: %v: %s", name, strings.Join(args, " "), err, out)
	}
	return nil
}

// CreateBare creates a SHA-1 bare repository with main as its initial branch.
func CreateBare(root, name string) (string, error) {
	return CreateBareWithFormat(root, name, "")
}

// CreateBareWithFormat creates a bare repository with main as its initial
// branch and enables unauthenticated receive-pack inside the git CGI layer
// (the layer itself still requires basic authentication). Format may be
// "sha1", "sha256" or empty for the git default.
func CreateBareWithFormat(root, name, format string) (string, error) {
	if strings.Contains(name, "/") || strings.Contains(name, "..") || name == "" {
		return "", errors.New("invalid test repository name")
	}
	if format != "" && format != "sha1" && format != "sha256" {
		return "", errors.New("invalid test object format")
	}
	if !strings.HasSuffix(name, ".git") {
		name += ".git"
	}
	path := filepath.Join(root, name)
	args := []string{"init", "--bare", "--initial-branch=main"}
	if format != "" {
		args = append(args, "--object-format="+format)
	}
	args = append(args, path)
	if err := run("git", args...); err != nil {
		return "", err
	}
	if err := run("git", "-C", path, "config", "http.receivepack", "true"); err != nil {
		return "", err
	}
	// The test server intentionally does not protect refs server-side. Push
	// races therefore prove that NoctuaPlan/go-git performs the non-fast-forward
	// refusal client-side before sending the ref update.
	if err := run("git", "-C", path, "config", "receive.denyNonFastforwards", "false"); err != nil {
		return "", err
	}
	return path, nil
}

// CommitFile clones repo into a temporary worktree, replaces one file, commits
// and pushes it. It is intentionally implemented with real git.
func CommitFile(repo, filePath, content, message string) (string, error) {
	tmp, err := os.MkdirTemp("", "noctuaplan-gittest-work-*")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	if err := run("git", "clone", repo, tmp); err != nil {
		return "", err
	}
	full := filepath.Join(tmp, filepath.FromSlash(filePath))
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		return "", err
	}
	if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
		return "", err
	}
	for _, args := range [][]string{
		{"-C", tmp, "config", "user.name", "Git Test"},
		{"-C", tmp, "config", "user.email", "git-test@example.com"},
		{"-C", tmp, "add", filePath},
		{"-C", tmp, "commit", "-m", message},
		{"-C", tmp, "push", "origin", "main"},
	} {
		if err := run("git", args...); err != nil {
			return "", err
		}
	}
	cmd := exec.Command("git", "-C", tmp, "rev-parse", "HEAD")
	out, err := cmd.Output()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

// CommitDeletion clones repo, removes one file, commits and pushes the removal.
func CommitDeletion(repo, filePath, message string) (string, error) {
	tmp, err := os.MkdirTemp("", "noctuaplan-gittest-work-*")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	if err := run("git", "clone", repo, tmp); err != nil {
		return "", err
	}
	for _, args := range [][]string{
		{"-C", tmp, "config", "user.name", "Git Test"},
		{"-C", tmp, "config", "user.email", "git-test@example.com"},
		{"-C", tmp, "rm", filePath},
		{"-C", tmp, "commit", "-m", message},
		{"-C", tmp, "push", "origin", "main"},
	} {
		if err := run("git", args...); err != nil {
			return "", err
		}
	}
	cmd := exec.Command("git", "-C", tmp, "rev-parse", "HEAD")
	out, err := cmd.Output()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

// CreateRef creates a branch, lightweight tag or annotated tag on main using
// real git and pushes that ref to the bare test repository.
func CreateRef(repo, kind, name string) error {
	if strings.ContainsAny(name, " \t\r\n") || strings.Contains(name, "..") || name == "" {
		return errors.New("invalid test ref name")
	}
	tmp, err := os.MkdirTemp("", "noctuaplan-gittest-ref-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	if err := run("git", "clone", repo, tmp); err != nil {
		return err
	}
	for _, args := range [][]string{
		{"-C", tmp, "config", "user.name", "Git Test"},
		{"-C", tmp, "config", "user.email", "git-test@example.com"},
	} {
		if err := run("git", args...); err != nil {
			return err
		}
	}
	var args []string
	switch kind {
	case "branch":
		args = []string{"-C", tmp, "branch", name}
	case "tag":
		args = []string{"-C", tmp, "tag", name}
	case "annotated-tag":
		args = []string{"-C", tmp, "tag", "-a", name, "-m", "Annotated " + name}
	default:
		return errors.New("invalid test ref kind")
	}
	if err := run("git", args...); err != nil {
		return err
	}
	refspec := name
	if kind != "branch" {
		refspec = "refs/tags/" + name
	}
	return run("git", "-C", tmp, "push", "origin", refspec)
}

func ReadFile(repo, filePath string) ([]byte, error) {
	tmp, err := os.MkdirTemp("", "noctuaplan-gittest-read-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmp)
	if err := run("git", "clone", repo, tmp); err != nil {
		return nil, err
	}
	return os.ReadFile(filepath.Join(tmp, filepath.FromSlash(filePath)))
}

func Log(repo string) (string, error) {
	cmd := exec.Command("git", "-C", repo, "log", "--format=%h %an <%ae> %s", "--all")
	out, err := cmd.CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("git log: %v: %s", err, out)
	}
	return string(out), nil
}

// Start creates listeners. Use fixed addresses such as :8081 and :2222 in the
// e2e container, or 127.0.0.1:0 in tests.
func Start(root, httpAddr, sshAddr string) (*Server, error) {
	if err := os.MkdirAll(root, 0o755); err != nil {
		return nil, err
	}
	s := &Server{Root: root, modes: map[string]string{}}
	var err error
	s.httpLn, err = net.Listen("tcp", httpAddr)
	if err != nil {
		return nil, err
	}
	s.HTTPAddr = s.httpLn.Addr().String()
	mux := http.NewServeMux()
	mux.HandleFunc("/control/create", s.controlCreate)
	mux.HandleFunc("/control/write", s.controlWrite)
	mux.HandleFunc("/control/file", s.controlFile)
	mux.HandleFunc("/control/log", s.controlLog)
	mux.HandleFunc("/control/ref", s.controlRef)
	mux.HandleFunc("/", s.gitHTTP)
	s.httpServer = &http.Server{Handler: mux}
	go func() { _ = s.httpServer.Serve(s.httpLn) }()

	s.hostKeys, err = mustHostKeys()
	if err != nil {
		s.Close()
		return nil, err
	}
	s.enabled = map[string]bool{}
	for _, key := range s.hostKeys {
		s.enabled[key.keyType] = true
	}
	if sshAddr != "" {
		s.sshLn, err = net.Listen("tcp", sshAddr)
		if err != nil {
			s.Close()
			return nil, err
		}
		s.SSHAddr = s.sshLn.Addr().String()
		go s.acceptSSH()
	}
	return s, nil
}

func (s *Server) Close() {
	s.closeOnce.Do(func() {
		if s.httpServer != nil {
			_ = s.httpServer.Close()
		}
		if s.httpLn != nil {
			_ = s.httpLn.Close()
		}
		if s.sshLn != nil {
			_ = s.sshLn.Close()
		}
	})
}

func (s *Server) repoPath(name string) (string, bool) {
	name = strings.TrimPrefix(name, "/")
	if strings.Contains(name, "..") || !strings.HasSuffix(name, ".git") {
		return "", false
	}
	path := filepath.Join(s.Root, filepath.FromSlash(name))
	cleanRoot := filepath.Clean(s.Root)
	if filepath.Clean(path) != path || !strings.HasPrefix(path, cleanRoot+string(filepath.Separator)) {
		return "", false
	}
	return path, true
}

func repoNameFromPath(path string) string {
	part := strings.TrimPrefix(path, "/")
	if cut, _, ok := strings.Cut(part, ".git/"); ok {
		return cut + ".git"
	}
	return strings.TrimSuffix(part, "/")
}

func isReceivePack(r *http.Request) bool {
	return strings.HasSuffix(r.URL.Path, "/git-receive-pack") || (strings.HasSuffix(r.URL.Path, "/info/refs") && r.URL.Query().Get("service") == "git-receive-pack")
}

func (s *Server) gitHTTP(w http.ResponseWriter, r *http.Request) {
	repo := repoNameFromPath(r.URL.Path)
	write := isReceivePack(r)
	s.mu.RLock()
	mode := s.modes[repo]
	s.mu.RUnlock()
	publicRead := strings.HasPrefix(mode, "public")
	needAuth := !publicRead || write
	user, password, _ := r.BasicAuth()
	if needAuth {
		if user != Username || password != Password {
			if mode == "public403" && write {
				http.Error(w, "write access forbidden", http.StatusForbidden)
				return
			}
			w.Header().Set("WWW-Authenticate", `Basic realm="noctuaplan-test-git"`)
			http.Error(w, "authentication required", http.StatusUnauthorized)
			return
		}
	}
	s.mu.RLock()
	hook := s.httpHook
	s.mu.RUnlock()
	if hook != nil {
		hook(r)
	}
	service := strings.HasSuffix(r.URL.Path, "/info/refs") || strings.HasSuffix(r.URL.Path, "/git-upload-pack") || strings.HasSuffix(r.URL.Path, "/git-receive-pack")
	if !service {
		http.NotFound(w, r)
		return
	}
	cmd := exec.Command("git", "http-backend")
	contentLength := r.Header.Get("Content-Length")
	if contentLength == "" {
		contentLength = "0"
	}
	cmd.Env = []string{
		"GIT_PROJECT_ROOT=" + s.Root,
		"GIT_HTTP_EXPORT_ALL=1",
		"REQUEST_METHOD=" + r.Method,
		"PATH_INFO=" + r.URL.Path,
		"QUERY_STRING=" + r.URL.RawQuery,
		"CONTENT_TYPE=" + r.Header.Get("Content-Type"),
		"CONTENT_LENGTH=" + contentLength,
		"REMOTE_USER=" + user,
		"GATEWAY_INTERFACE=CGI/1.1",
		"SERVER_PROTOCOL=HTTP/1.1",
	}
	cmd.Stdin = r.Body
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		http.Error(w, "git http-backend: "+stderr.String(), http.StatusInternalServerError)
		return
	}
	response := stdout.Bytes()
	headerEnd := bytes.Index(response, []byte("\r\n\r\n"))
	sep := 4
	if headerEnd < 0 {
		headerEnd = bytes.Index(response, []byte("\n\n"))
		sep = 2
	}
	if headerEnd < 0 {
		http.Error(w, "git http-backend produced no CGI headers", http.StatusInternalServerError)
		return
	}
	status := http.StatusOK
	for _, line := range strings.Split(strings.ReplaceAll(string(response[:headerEnd]), "\r\n", "\n"), "\n") {
		name, value, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		value = strings.TrimSpace(value)
		if strings.EqualFold(name, "Status") {
			code, _, _ := strings.Cut(value, " ")
			if n, err := strconv.Atoi(code); err == nil {
				status = n
			}
			continue
		}
		w.Header().Add(name, value)
	}
	w.WriteHeader(status)
	_, _ = w.Write(response[headerEnd+sep:])
}

type controlRequest struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	Content string `json:"content"`
	Message string `json:"message"`
	Mode    string `json:"mode"`
	Format  string `json:"format"`
	Kind    string `json:"kind"`
	Ref     string `json:"ref"`
}

func (s *Server) controlCreate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.NotFound(w, r)
		return
	}
	var req controlRequest
	if json.NewDecoder(r.Body).Decode(&req) != nil {
		http.Error(w, "bad json", 400)
		return
	}
	if _, err := CreateBareWithFormat(s.Root, req.Name, req.Format); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	if req.Mode != "" {
		name := req.Name
		if !strings.HasSuffix(name, ".git") {
			name += ".git"
		}
		s.mu.Lock()
		s.modes[name] = req.Mode
		s.mu.Unlock()
	}
	w.WriteHeader(204)
}

func (s *Server) controlWrite(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.NotFound(w, r)
		return
	}
	var req controlRequest
	if json.NewDecoder(r.Body).Decode(&req) != nil {
		http.Error(w, "bad json", 400)
		return
	}
	repo, ok := s.repoPath(req.Name)
	if !ok {
		http.Error(w, "bad repo", 400)
		return
	}
	commit, err := CommitFile(repo, req.Path, req.Content, req.Message)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	_ = json.NewEncoder(w).Encode(map[string]string{"commit": commit})
}

func (s *Server) controlRef(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.NotFound(w, r)
		return
	}
	var req controlRequest
	if json.NewDecoder(r.Body).Decode(&req) != nil {
		http.Error(w, "bad json", 400)
		return
	}
	repo, ok := s.repoPath(req.Name)
	if !ok {
		http.Error(w, "bad repo", 400)
		return
	}
	if err := CreateRef(repo, req.Kind, req.Ref); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	w.WriteHeader(204)
}

func (s *Server) controlFile(w http.ResponseWriter, r *http.Request) {
	repo, ok := s.repoPath(r.URL.Query().Get("name"))
	if !ok {
		http.Error(w, "bad repo", 400)
		return
	}
	data, err := ReadFile(repo, r.URL.Query().Get("path"))
	if err != nil {
		http.Error(w, err.Error(), 404)
		return
	}
	_, _ = w.Write(data)
}

func (s *Server) controlLog(w http.ResponseWriter, r *http.Request) {
	repo, ok := s.repoPath(r.URL.Query().Get("name"))
	if !ok {
		http.Error(w, "bad repo", 400)
		return
	}
	text, err := Log(repo)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	_, _ = io.WriteString(w, text)
}

func (s *Server) acceptSSH() {
	for {
		conn, err := s.sshLn.Accept()
		if err != nil {
			return
		}
		config := &ssh.ServerConfig{
			PublicKeyCallback: func(_ ssh.ConnMetadata, _ ssh.PublicKey) (*ssh.Permissions, error) {
				return &ssh.Permissions{}, nil
			},
		}
		s.mu.RLock()
		for _, key := range s.hostKeys {
			if s.enabled[key.keyType] {
				config.AddHostKey(key)
			}
		}
		s.mu.RUnlock()
		go s.handleSSH(conn, config)
	}
}

func (s *Server) handleSSH(netConn net.Conn, config *ssh.ServerConfig) {
	serverConn, channels, requests, err := ssh.NewServerConn(netConn, config)
	if err != nil {
		_ = netConn.Close()
		return
	}
	defer serverConn.Close()
	go ssh.DiscardRequests(requests)
	for channelRequest := range channels {
		if channelRequest.ChannelType() != "session" {
			_ = channelRequest.Reject(ssh.UnknownChannelType, "only session channels")
			continue
		}
		channel, requests, err := channelRequest.Accept()
		if err != nil {
			continue
		}
		go s.handleSession(channel, requests)
	}
}

func splitCommand(command string) []string {
	var out []string
	var current strings.Builder
	quoted := false
	for _, r := range command {
		switch {
		case r == '\'':
			quoted = !quoted
		case r == ' ' && !quoted:
			if current.Len() != 0 {
				out = append(out, current.String())
				current.Reset()
			}
		default:
			current.WriteRune(r)
		}
	}
	if current.Len() != 0 {
		out = append(out, current.String())
	}
	return out
}

func (s *Server) handleSession(channel ssh.Channel, requests <-chan *ssh.Request) {
	defer channel.Close()
	for request := range requests {
		if request.Type != "exec" {
			if request.WantReply {
				_ = request.Reply(false, nil)
			}
			continue
		}
		var payload struct{ Value string }
		if ssh.Unmarshal(request.Payload, &payload) != nil {
			_ = request.Reply(false, nil)
			continue
		}
		parts := splitCommand(payload.Value)
		if len(parts) != 2 || (parts[0] != "git-upload-pack" && parts[0] != "git-receive-pack") {
			_ = request.Reply(false, nil)
			continue
		}
		repo, ok := s.repoPath(strings.TrimPrefix(parts[1], "/"))
		if !ok {
			_ = request.Reply(false, nil)
			continue
		}
		_ = request.Reply(true, nil)
		cmd := exec.Command(parts[0], repo)
		cmd.Stdin = channel
		cmd.Stdout = channel
		cmd.Stderr = channel.Stderr()
		err := cmd.Run()
		status := uint32(0)
		if err != nil {
			status = 1
		}
		_, _ = channel.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{status}))
		return
	}
}

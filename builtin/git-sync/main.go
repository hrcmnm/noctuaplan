// Command git-sync is NoctuaPlan's built-in two-way project/git synchronizer.
package main

import (
	"bytes"
	"context"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"path"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/go-git/go-billy/v6"
	"github.com/go-git/go-billy/v6/memfs"
	git "github.com/go-git/go-git/v6"
	"github.com/go-git/go-git/v6/config"
	"github.com/go-git/go-git/v6/plumbing"
	"github.com/go-git/go-git/v6/plumbing/client"
	"github.com/go-git/go-git/v6/plumbing/filemode"
	formatcfg "github.com/go-git/go-git/v6/plumbing/format/config"
	"github.com/go-git/go-git/v6/plumbing/object"
	"github.com/go-git/go-git/v6/plumbing/protocol/capability"
	"github.com/go-git/go-git/v6/plumbing/transport"
	githttp "github.com/go-git/go-git/v6/plumbing/transport/http"
	"github.com/go-git/go-git/v6/storage/memory"
	xssh "golang.org/x/crypto/ssh"

	"noctuaplan/pluginsdk"
)

const conflictMessage = "The file in git has changes this project has not pulled. Pull from git, or resolve the difference outside NoctuaPlan."

const deletedFileConflictMessage = "The project file was deleted in git. Restore it in git, choose another path, or use Forget settings and push again."

type authorState struct {
	Name  string `json:"name,omitempty"`
	Email string `json:"email,omitempty"`
}

type syncState struct {
	URL        string            `json:"url,omitempty"`
	Branch     string            `json:"branch,omitempty"`
	Tag        string            `json:"tag,omitempty"`
	Path       string            `json:"path,omitempty"`
	Author     authorState       `json:"author,omitempty"`
	Key        string            `json:"key,omitempty"`
	KnownHosts map[string]string `json:"known_hosts,omitempty"`
	Baseline   string            `json:"baseline,omitempty"`
}

type actionParams struct {
	URL                 string `json:"url"`
	Branch              string `json:"branch"`
	Tag                 string `json:"tag"`
	Path                string `json:"path"`
	AuthorName          string `json:"author_name"`
	AuthorEmail         string `json:"author_email"`
	Message             string `json:"message"`
	Username            string `json:"username"`
	Password            string `json:"password"`
	Passphrase          string `json:"passphrase"`
	AcceptedHost        string `json:"accepted_host"`
	AcceptedFingerprint string `json:"accepted_fingerprint"`
	KeyContent          string `json:"key_content"`
	RemoveKey           bool   `json:"remove_key"`
	Blob                string `json:"blob"`
}

type endpointInfo struct {
	endpoint *url.URL
	kind     string
}

var scpLike = regexp.MustCompile(`^[^\s@]+@[^\s:]+:[^\s]+$`)

func coded(code, message string, data any) error {
	return &pluginsdk.Error{Code: code, Message: message, Data: data}
}

func parseURL(raw string) (endpointInfo, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return endpointInfo{}, coded("invalid_url", "Enter a repository URL.", nil)
	}
	if strings.ContainsAny(raw, "\x00\r\n\t ") {
		return endpointInfo{}, coded("invalid_url", "The repository URL must not contain whitespace.", nil)
	}
	if scpLike.MatchString(raw) && !strings.Contains(raw, "://") {
		ep, err := transport.ParseURL(raw)
		if err != nil || ep.Hostname() == "" {
			return endpointInfo{}, coded("invalid_url", "The SSH repository URL is invalid.", nil)
		}
		return endpointInfo{endpoint: ep, kind: "ssh"}, nil
	}
	u, err := url.Parse(raw)
	if err != nil || !u.IsAbs() {
		return endpointInfo{}, coded("invalid_url", "Use an https, http, ssh or git URL, or a scp-like SSH address.", nil)
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme == "file" || (scheme != "https" && scheme != "http" && scheme != "ssh" && scheme != "git") {
		return endpointInfo{}, coded("invalid_url", "Only https, http, ssh and git URLs, or scp-like SSH addresses, are supported. file:// URLs are not allowed.", nil)
	}
	if u.User != nil {
		if _, hasPassword := u.User.Password(); hasPassword {
			return endpointInfo{}, coded("invalid_url", "Do not put a password in the repository URL. NoctuaPlan asks for credentials only when the server requires them.", nil)
		}
	}
	if u.Hostname() == "" || u.RawQuery != "" || u.Fragment != "" {
		return endpointInfo{}, coded("invalid_url", "The repository URL is invalid.", nil)
	}
	ep, err := transport.ParseURL(raw)
	if err != nil {
		return endpointInfo{}, coded("invalid_url", "The repository URL is invalid.", nil)
	}
	kind := "http"
	if scheme == "ssh" {
		kind = "ssh"
	} else if scheme == "git" {
		kind = "git"
	}
	return endpointInfo{endpoint: ep, kind: kind}, nil
}

func epURLUsername(ep *url.URL) string {
	if ep.User == nil {
		return ""
	}
	return ep.User.Username()
}

func validatePath(value string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return "", coded("path_invalid", "Enter the project file path inside the repository.", nil)
	}
	if strings.Contains(value, "\\") || strings.ContainsAny(value, "\x00\r\n") {
		return "", coded("path_invalid", "The repository path must use forward slashes.", nil)
	}
	clean := path.Clean(value)
	if clean == "." || path.IsAbs(clean) || clean != value || strings.HasPrefix(clean, "../") || clean == ".." {
		return "", coded("path_invalid", "The repository path must be relative and clean, without '..'.", nil)
	}
	for _, part := range strings.Split(clean, "/") {
		if part == "" || part == "." || part == ".." || part == ".git" {
			return "", coded("path_invalid", "The repository path must not contain empty, dot or .git segments.", nil)
		}
	}
	if strings.HasSuffix(clean, "/") {
		return "", coded("path_invalid", "The repository path must name a file.", nil)
	}
	return clean, nil
}

func validateBranch(value string) error {
	if value == "" {
		return nil
	}
	bad := strings.ContainsAny(value, " ~^:?*[]\\") || strings.Contains(value, "..") || strings.Contains(value, "//") || strings.HasPrefix(value, "/") || strings.HasSuffix(value, "/") || strings.HasPrefix(value, ".") || strings.HasSuffix(value, ".") || strings.HasSuffix(value, ".lock")
	if bad {
		return coded("invalid_branch", "The branch name is invalid.", nil)
	}
	for _, r := range value {
		if r < 32 || r == 127 {
			return coded("invalid_branch", "The branch name is invalid.", nil)
		}
	}
	return nil
}

func decodeState(raw json.RawMessage) (syncState, error) {
	state := syncState{KnownHosts: map[string]string{}}
	if len(raw) == 0 {
		return state, nil
	}
	if err := json.Unmarshal(raw, &state); err != nil {
		return state, errors.New("the stored Git Sync settings are not valid JSON")
	}
	if state.KnownHosts == nil {
		state.KnownHosts = map[string]string{}
	}
	return state, nil
}

func parseParams(raw json.RawMessage) actionParams {
	var params actionParams
	if len(raw) != 0 {
		_ = json.Unmarshal(raw, &params)
	}
	return params
}

func hasParam(raw json.RawMessage, name string) bool {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil {
		return false
	}
	_, ok := fields[name]
	return ok
}

// updateSettings applies either a complete action payload or a partial save.
// Partial saves preserve absent fields and validate only non-empty values,
// which lets a user store an SSH key before every text field is filled in.
func updateSettings(state *syncState, params actionParams, raw json.RawMessage, complete bool) error {
	urlPresent := complete || hasParam(raw, "url")
	branchPresent := complete || hasParam(raw, "branch")
	tagPresent := complete || hasParam(raw, "tag")
	pathPresent := complete || hasParam(raw, "path")
	authorNamePresent := complete || hasParam(raw, "author_name")
	authorEmailPresent := complete || hasParam(raw, "author_email")

	url := state.URL
	if urlPresent {
		url = params.URL
		if complete || url != "" {
			if _, err := parseURL(url); err != nil {
				return err
			}
		}
	}
	branch := state.Branch
	if branchPresent {
		branch = params.Branch
		if err := validateBranch(branch); err != nil {
			return err
		}
	}
	tag := state.Tag
	if tagPresent {
		tag = params.Tag
		if err := validateBranch(tag); err != nil {
			return coded("invalid_tag", "The tag name is invalid.", nil)
		}
	}
	if branch != "" && tag != "" {
		return coded("invalid_ref", "Choose either a branch or a tag, not both.", nil)
	}
	clean := state.Path
	if pathPresent {
		clean = params.Path
		if complete || clean != "" {
			var err error
			clean, err = validatePath(clean)
			if err != nil {
				return err
			}
		}
	}
	if state.URL != url || state.Branch != branch || state.Tag != tag || state.Path != clean {
		state.Baseline = ""
	}
	state.URL = url
	state.Branch = branch
	state.Tag = tag
	state.Path = clean
	if authorNamePresent {
		state.Author.Name = strings.TrimSpace(params.AuthorName)
	}
	if authorEmailPresent {
		state.Author.Email = strings.TrimSpace(params.AuthorEmail)
	}
	if params.RemoveKey {
		state.Key = ""
	}
	if params.KeyContent != "" {
		state.Key = params.KeyContent
	}
	return nil
}

func statusData(state syncState) map[string]any {
	return map[string]any{
		"url":          state.URL,
		"branch":       state.Branch,
		"tag":          state.Tag,
		"path":         state.Path,
		"author_name":  state.Author.Name,
		"author_email": state.Author.Email,
		"has_key":      state.Key != "",
		"baseline":     state.Baseline != "",
	}
}

func hostKeyName(ep *url.URL) string {
	host := strings.ToLower(ep.Hostname())
	port := ep.Port()
	if port != "" && port != "22" {
		return host + ":" + port
	}
	return host
}

type hostKeyError struct {
	kind        string
	host        string
	fingerprint string
	keyType     string
	stored      string
}

func (e *hostKeyError) Error() string {
	if e.kind == "changed" {
		return fmt.Sprintf("The SSH host key for %s changed. Stored fingerprint: %s. Offered key type: %s. Offered fingerprint: %s. Verify the offered fingerprint against the provider's published fingerprints and use Forget settings only if the change is genuine. The stored trust entry was not updated.", e.host, e.stored, e.keyType, e.fingerprint)
	}
	return fmt.Sprintf("The SSH host key for %s is not trusted yet.", e.host)
}

func typedHostKeyPin(keyType, fingerprint string) string {
	return keyType + " " + fingerprint
}

func parseHostKeyPin(pin string) (keyType, fingerprint string, typed bool) {
	parts := strings.SplitN(pin, " ", 2)
	if len(parts) == 2 && parts[0] != "" && strings.HasPrefix(parts[1], "SHA256:") {
		return parts[0], parts[1], true
	}
	return "", pin, false
}

func hostKeyFamily(keyType string) string {
	switch {
	case keyType == xssh.KeyAlgoRSA || strings.HasPrefix(keyType, "rsa-sha2-") || strings.HasPrefix(keyType, "ssh-rsa-cert-"):
		return "rsa"
	case strings.HasPrefix(keyType, "ecdsa-sha2-"):
		return "ecdsa"
	case keyType == xssh.KeyAlgoED25519 || keyType == xssh.CertAlgoED25519v01:
		return "ed25519"
	case keyType == xssh.KeyAlgoMLDSA44 || keyType == xssh.KeyAlgoMLDSA65 || keyType == xssh.KeyAlgoMLDSA87 || keyType == xssh.KeyAlgoMLDSA44Ed25519 || keyType == xssh.CertAlgoMLDSA44v01Go || keyType == xssh.CertAlgoMLDSA65v01Go || keyType == xssh.CertAlgoMLDSA87v01Go || keyType == xssh.CertAlgoMLDSA44Ed25519:
		return "mldsa"
	default:
		return ""
	}
}

// secureDefaultHostKeyAlgorithms is x/crypto's previous secure default order
// with SHA-1 RSA/DSS algorithms omitted. In particular, plain host keys prefer
// ECDSA before RSA-SHA2 and Ed25519, matching the pins made by the v5 build.
var secureDefaultHostKeyAlgorithms = []string{
	xssh.CertAlgoRSASHA256v01,
	xssh.CertAlgoRSASHA512v01,
	xssh.CertAlgoECDSA256v01,
	xssh.CertAlgoECDSA384v01,
	xssh.CertAlgoECDSA521v01,
	xssh.CertAlgoED25519v01,
	xssh.CertAlgoMLDSA44v01Go,
	xssh.CertAlgoMLDSA65v01Go,
	xssh.CertAlgoMLDSA87v01Go,
	xssh.CertAlgoMLDSA44Ed25519,
	xssh.KeyAlgoECDSA256,
	xssh.KeyAlgoECDSA384,
	xssh.KeyAlgoECDSA521,
	xssh.KeyAlgoRSASHA256,
	xssh.KeyAlgoRSASHA512,
	xssh.KeyAlgoED25519,
	xssh.KeyAlgoMLDSA44,
	xssh.KeyAlgoMLDSA65,
	xssh.KeyAlgoMLDSA87,
	xssh.KeyAlgoMLDSA44Ed25519,
}

var hostKeyAlgorithmsByFamily = map[string][]string{
	"ecdsa": {
		xssh.CertAlgoECDSA256v01,
		xssh.KeyAlgoECDSA256,
		xssh.CertAlgoECDSA384v01,
		xssh.KeyAlgoECDSA384,
		xssh.CertAlgoECDSA521v01,
		xssh.KeyAlgoECDSA521,
	},
	"rsa": {
		xssh.CertAlgoRSASHA256v01,
		xssh.CertAlgoRSASHA512v01,
		xssh.KeyAlgoRSASHA256,
		xssh.KeyAlgoRSASHA512,
	},
	"ed25519": {
		xssh.CertAlgoED25519v01,
		xssh.KeyAlgoED25519,
	},
	"mldsa": {
		xssh.CertAlgoMLDSA44v01Go,
		xssh.KeyAlgoMLDSA44,
		xssh.CertAlgoMLDSA65v01Go,
		xssh.KeyAlgoMLDSA65,
		xssh.CertAlgoMLDSA87v01Go,
		xssh.KeyAlgoMLDSA87,
		xssh.CertAlgoMLDSA44Ed25519,
		xssh.KeyAlgoMLDSA44Ed25519,
	},
}

func hostKeyAlgorithms(pin, forcedFamily string) []string {
	if algorithms, ok := hostKeyAlgorithmsByFamily[forcedFamily]; ok {
		return append([]string(nil), algorithms...)
	}
	keyType, _, typed := parseHostKeyPin(pin)
	family := ""
	if typed {
		family = hostKeyFamily(keyType)
	}
	preferred, ok := hostKeyAlgorithmsByFamily[family]
	if !ok {
		return append([]string(nil), secureDefaultHostKeyAlgorithms...)
	}
	// A typed pin prefers its own family but still lists the other secure
	// families. If the server drops the pinned type, the handshake can then
	// complete with the replacement key and the callback can report exactly
	// what was offered instead of a bare algorithm-negotiation failure.
	out := append([]string(nil), preferred...)
	seen := map[string]bool{}
	for _, algorithm := range preferred {
		seen[algorithm] = true
	}
	for _, algorithm := range secureDefaultHostKeyAlgorithms {
		if !seen[algorithm] {
			out = append(out, algorithm)
		}
	}
	return out
}

type noctuaplanSSHAuth struct {
	user                string
	signer              xssh.Signer
	state               *syncState
	host                string
	acceptedHost        string
	acceptedFingerprint string
	forcedFamily        string
}

func (a *noctuaplanSSHAuth) ClientConfig(_ context.Context, _ *transport.Request) (*xssh.ClientConfig, error) {
	return &xssh.ClientConfig{
		User:              a.user,
		Auth:              []xssh.AuthMethod{xssh.PublicKeys(a.signer)},
		HostKeyCallback:   a.verifyHostKey,
		HostKeyAlgorithms: hostKeyAlgorithms(a.state.KnownHosts[a.host], a.forcedFamily),
	}, nil
}

func (a *noctuaplanSSHAuth) verifyHostKey(_ string, _ net.Addr, publicKey xssh.PublicKey) error {
	fingerprint := xssh.FingerprintSHA256(publicKey)
	keyType := publicKey.Type()
	stored := a.state.KnownHosts[a.host]
	pinnedType, pinnedFingerprint, typed := parseHostKeyPin(stored)
	if typed {
		if pinnedType == keyType && pinnedFingerprint == fingerprint {
			return nil
		}
		return &hostKeyError{kind: "changed", host: a.host, fingerprint: fingerprint, keyType: keyType, stored: pinnedFingerprint}
	}
	if stored != "" {
		if stored == fingerprint {
			a.state.KnownHosts[a.host] = typedHostKeyPin(keyType, fingerprint)
			return nil
		}
		return &hostKeyError{kind: "legacy_mismatch", host: a.host, fingerprint: fingerprint, keyType: keyType, stored: stored}
	}
	if a.acceptedHost == a.host && a.acceptedFingerprint == fingerprint {
		a.state.KnownHosts[a.host] = typedHostKeyPin(keyType, fingerprint)
		return nil
	}
	return &hostKeyError{kind: "unknown", host: a.host, fingerprint: fingerprint, keyType: keyType}
}

func sshAuth(state *syncState, params actionParams, ep *url.URL) (*noctuaplanSSHAuth, error) {
	if state.Key == "" {
		return nil, coded("bad_key", "Choose an SSH private key file first.", nil)
	}
	key := []byte(state.Key)
	var signer xssh.Signer
	var err error
	if params.Passphrase == "" {
		signer, err = xssh.ParsePrivateKey(key)
		var missing *xssh.PassphraseMissingError
		if errors.As(err, &missing) {
			return nil, coded("passphrase_required", "This SSH private key is protected by a passphrase.", nil)
		}
	} else {
		signer, err = xssh.ParsePrivateKeyWithPassphrase(key, []byte(params.Passphrase))
		if err != nil && (strings.Contains(strings.ToLower(err.Error()), "passphrase") || strings.Contains(strings.ToLower(err.Error()), "decryption password incorrect")) {
			return nil, coded("passphrase_required", "The SSH key passphrase was not accepted.", nil)
		}
	}
	if err != nil {
		return nil, coded("bad_key", "The stored SSH private key could not be read.", nil)
	}
	user := ""
	if ep.User != nil {
		user = ep.User.Username()
	}
	if user == "" {
		user = "git"
	}
	return &noctuaplanSSHAuth{
		user:                user,
		signer:              signer,
		state:               state,
		host:                hostKeyName(ep),
		acceptedHost:        params.AcceptedHost,
		acceptedFingerprint: params.AcceptedFingerprint,
	}, nil
}

type authBundle struct {
	options []client.Option
	ssh     *noctuaplanSSHAuth
}

func authFor(state *syncState, params actionParams, info endpointInfo) (authBundle, error) {
	if info.kind == "ssh" {
		auth, err := sshAuth(state, params, info.endpoint)
		if err != nil {
			return authBundle{}, err
		}
		return authBundle{options: []client.Option{client.WithSSHAuth(auth)}, ssh: auth}, nil
	}
	if info.kind == "http" && (params.Username != "" || params.Password != "") {
		username := params.Username
		if username == "" {
			username = epURLUsername(info.endpoint)
		}
		if username == "" {
			username = "token"
		}
		return authBundle{options: []client.Option{client.WithHTTPAuth(&githttp.BasicAuth{Username: username, Password: params.Password})}}, nil
	}
	return authBundle{}, nil
}

func legacyHostPin(pin string) bool {
	_, _, typed := parseHostKeyPin(pin)
	return pin != "" && !typed
}

func changedFromLegacyMismatch(mismatch *hostKeyError) error {
	return &hostKeyError{kind: "changed", host: mismatch.host, fingerprint: mismatch.fingerprint, keyType: mismatch.keyType, stored: mismatch.stored}
}

// withSSHHostKeyRetries preserves pins written before host keys carried a
// type. The first mismatch may simply mean that the old client preferred a
// different key family, so each remaining family is tried in turn. Success is
// possible only on an exact fingerprint match, which also upgrades the pin to
// the typed encoding; otherwise the original mismatch becomes changed_host.
func withSSHHostKeyRetries(state *syncState, info endpointInfo, auth authBundle, operation func() error) error {
	if info.kind != "ssh" || auth.ssh == nil || !legacyHostPin(state.KnownHosts[hostKeyName(info.endpoint)]) {
		return operation()
	}
	tried := map[string]bool{}
	var firstMismatch *hostKeyError
	forcedFamily := ""
	for {
		auth.ssh.forcedFamily = forcedFamily
		err := operation()
		auth.ssh.forcedFamily = ""
		var hostErr *hostKeyError
		if errors.As(err, &hostErr) && hostErr.kind == "legacy_mismatch" {
			if firstMismatch == nil {
				firstMismatch = hostErr
			}
			tried[hostKeyFamily(hostErr.keyType)] = true
		} else if forcedFamily != "" && err != nil && strings.Contains(err.Error(), "no common algorithm for host key") {
			tried[forcedFamily] = true
		} else {
			return err
		}
		forcedFamily = ""
		for _, family := range []string{"ecdsa", "rsa", "ed25519", "mldsa"} {
			if !tried[family] {
				forcedFamily = family
				break
			}
		}
		if forcedFamily == "" {
			return changedFromLegacyMismatch(firstMismatch)
		}
	}
}

type remoteFile struct {
	content string
	blob    string
	commit  string
	branch  string
}

func directEntry(tree *object.Tree, name string) *object.TreeEntry {
	for i := range tree.Entries {
		if tree.Entries[i].Name == name {
			return &tree.Entries[i]
		}
	}
	return nil
}

// remoteTreeFile walks the git tree explicitly. A missing parent or file is
// simply "not found" because push may create it; an existing non-directory
// parent, directory, symlink or other non-regular final entry is path_invalid.
func remoteTreeFile(tree *object.Tree, filePath string) (content string, blob string, found bool, err error) {
	current := tree
	parts := strings.Split(filePath, "/")
	for _, part := range parts[:len(parts)-1] {
		entry := directEntry(current, part)
		if entry == nil {
			return "", "", false, nil
		}
		if entry.Mode != filemode.Dir {
			return "", "", false, coded("path_invalid", "A parent of the repository path is not a directory.", nil)
		}
		current, err = current.Tree(part)
		if err != nil {
			return "", "", false, err
		}
	}
	entry := directEntry(current, parts[len(parts)-1])
	if entry == nil {
		return "", "", false, nil
	}
	if entry.Mode != filemode.Regular && entry.Mode != filemode.Executable {
		return "", "", false, coded("path_invalid", "The repository path names a directory, symlink or other non-regular file.", nil)
	}
	remote, err := current.TreeEntryFile(entry)
	if err != nil {
		return "", "", false, err
	}
	content, err = remote.Contents()
	if err != nil {
		return "", "", false, err
	}
	return content, entry.Hash.String(), true, nil
}

func cloneReference(state *syncState) plumbing.ReferenceName {
	if state.Tag != "" {
		return plumbing.NewTagReferenceName(state.Tag)
	}
	if state.Branch != "" {
		return plumbing.NewBranchReferenceName(state.Branch)
	}
	return ""
}

func advertisedObjectFormat(ctx context.Context, rawURL string, auth []client.Option) (formatcfg.ObjectFormat, error) {
	endpoint, err := transport.ParseURL(rawURL)
	if err != nil {
		return formatcfg.SHA1, err
	}
	session, err := client.New(auth...).Handshake(ctx, &transport.Request{URL: endpoint, Command: transport.UploadPackService})
	if err != nil {
		return formatcfg.SHA1, err
	}
	defer func() { _ = session.Close() }()
	for _, value := range session.Capabilities().Get(capability.ObjectFormat) {
		if formatcfg.ObjectFormat(value) == formatcfg.SHA256 {
			return formatcfg.SHA256, nil
		}
	}
	return formatcfg.SHA1, nil
}

func cloneRepository(ctx context.Context, url string, ref plumbing.ReferenceName, auth []client.Option, depth int, progress func(string, int)) (*git.Repository, bool, error) {
	progress("Fetching the git repository", 15)
	storage := memory.NewStorage()
	worktree := memfs.New()
	options := &git.CloneOptions{
		URL:           url,
		ClientOptions: auth,
		SingleBranch:  true,
		NoCheckout:    false,
		Progress:      io.Discard,
		Depth:         depth,
	}
	if ref != "" {
		options.ReferenceName = ref
	}
	repo, err := git.CloneContext(ctx, storage, worktree, options)
	empty := errors.Is(err, transport.ErrEmptyRemoteRepository)
	if err != nil && !empty {
		return nil, false, err
	}
	if !empty {
		return repo, false, nil
	}
	// An empty repository never reaches fetch negotiation, so go-git has no
	// opportunity to adopt the object format advertised there. Read the same
	// server capability explicitly before creating the in-memory repository.
	format, formatErr := advertisedObjectFormat(ctx, url, auth)
	if formatErr != nil {
		return nil, true, formatErr
	}
	storage = memory.NewStorage()
	if format == formatcfg.SHA256 {
		storage = memory.NewStorage(memory.WithObjectFormat(formatcfg.SHA256))
	}
	worktree = memfs.New()
	repo, err = git.Init(storage, git.WithWorkTree(worktree), git.WithDefaultBranch(plumbing.NewBranchReferenceName("main")))
	if err != nil {
		return nil, true, err
	}
	if _, err := repo.CreateRemote(&config.RemoteConfig{Name: git.DefaultRemoteName, URLs: []string{url}}); err != nil {
		return nil, true, err
	}
	return repo, true, nil
}

func headTree(repo *git.Repository) (*object.Tree, plumbing.Hash, string, error) {
	head, err := repo.Head()
	if err != nil {
		return nil, plumbing.ZeroHash, "", err
	}
	commit, err := repo.CommitObject(head.Hash())
	if err != nil {
		return nil, plumbing.ZeroHash, "", err
	}
	tree, err := commit.Tree()
	if err != nil {
		return nil, plumbing.ZeroHash, "", err
	}
	return tree, head.Hash(), head.Name().Short(), nil
}

func cloneRemote(ctx context.Context, state *syncState, params actionParams, info endpointInfo, auth authBundle, progress func(string, int)) (*git.Repository, *remoteFile, bool, error) {
	_ = params
	var repo *git.Repository
	var empty bool
	err := withSSHHostKeyRetries(state, info, auth, func() error {
		var cloneErr error
		repo, empty, cloneErr = cloneRepository(ctx, state.URL, cloneReference(state), auth.options, 0, progress)
		return cloneErr
	})
	if err != nil {
		return nil, nil, false, classifyGitError(err, state.Branch != "" || state.Tag != "")
	}
	if empty {
		return repo, nil, true, nil
	}
	tree, commitHash, refShort, err := headTree(repo)
	if err != nil {
		return nil, nil, false, classifyGitError(err, state.Branch != "" || state.Tag != "")
	}
	content, blob, found, err := remoteTreeFile(tree, state.Path)
	if err != nil {
		return nil, nil, false, err
	}
	var file *remoteFile
	if found {
		file = &remoteFile{content: content, blob: blob, commit: commitHash.String(), branch: refShort}
	} else {
		file = &remoteFile{commit: commitHash.String(), branch: refShort}
	}
	return repo, file, false, nil
}

func classifyGitError(err error, explicitBranch bool) error {
	var unknown *hostKeyError
	if errors.As(err, &unknown) {
		data := map[string]string{"host": unknown.host, "fingerprint": unknown.fingerprint, "key_type": unknown.keyType}
		if unknown.stored != "" {
			data["stored_fingerprint"] = unknown.stored
		}
		if unknown.kind == "unknown" {
			return coded("unknown_host", unknown.Error(), data)
		}
		return coded("changed_host", unknown.Error(), data)
	}
	if errors.Is(err, transport.ErrAuthenticationRequired) || errors.Is(err, transport.ErrAuthorizationFailed) {
		return coded("auth_required", "The git server rejected the credentials or requires a username and access token.", nil)
	}
	if errors.Is(err, transport.ErrRepositoryNotFound) {
		return coded("repository_not_found", "The git repository was not found or is not visible with these credentials.", nil)
	}
	if errors.Is(err, plumbing.ErrReferenceNotFound) || strings.Contains(strings.ToLower(err.Error()), "couldn't find remote ref") {
		if explicitBranch {
			return coded("branch_not_found", "The branch was not found in the git repository.", nil)
		}
		return coded("repository_not_found", "The git repository has no readable default branch.", nil)
	}
	var dnsError *net.DNSError
	if errors.As(err, &dnsError) {
		return coded("host_unreachable", "The git host could not be resolved.", nil)
	}
	var netError net.Error
	if errors.As(err, &netError) && netError.Timeout() {
		return coded("host_unreachable", "The git server timed out.", nil)
	}
	var unknownAuthority x509.UnknownAuthorityError
	var hostnameError x509.HostnameError
	var certificateInvalid x509.CertificateInvalidError
	if errors.As(err, &unknownAuthority) || errors.As(err, &hostnameError) || errors.As(err, &certificateInvalid) || strings.Contains(strings.ToLower(err.Error()), "certificate") {
		return coded("tls_certificate", "The git server's TLS certificate could not be verified. Custom certificate authorities are not supported.", nil)
	}
	lower := strings.ToLower(err.Error())
	switch {
	case strings.Contains(lower, "non-fast-forward") || strings.Contains(lower, "incorrect old value") || strings.Contains(lower, "failed to update ref") || strings.Contains(lower, "cannot lock ref"):
		return coded("conflict", conflictMessage, nil)
	case strings.Contains(lower, "hook declined") || strings.Contains(lower, "protected branch") || strings.Contains(lower, "rejected"):
		return coded("rejected_by_remote", "The git server rejected the push: "+err.Error(), nil)
	case strings.Contains(lower, "connection refused") || strings.Contains(lower, "no route to host") || strings.Contains(lower, "network is unreachable") || strings.Contains(lower, "no such host"):
		return coded("host_unreachable", "The git server is unreachable.", nil)
	case strings.Contains(lower, "read-only") || strings.Contains(lower, "permission denied") && strings.Contains(lower, "git://"):
		return coded("read_only_git", "git:// is read-only on this server; use HTTPS or SSH for push.", nil)
	}
	detail := strings.TrimSpace(err.Error())
	if len(detail) > 200 {
		detail = detail[:200] + "..."
	}
	return coded("protocol_error", "The git server sent an unexpected protocol response: "+detail, nil)
}

func semanticEqual(a, b string) bool {
	adoc, err := pluginsdk.Decode([]byte(a))
	if err != nil {
		return false
	}
	bdoc, err := pluginsdk.Decode([]byte(b))
	if err != nil {
		return false
	}
	aout, err := pluginsdk.Encode(adoc)
	if err != nil {
		return false
	}
	bout, err := pluginsdk.Encode(bdoc)
	if err != nil {
		return false
	}
	return string(aout) == string(bout)
}

type remoteFileEntry struct {
	Path       string `json:"path"`
	Selectable bool   `json:"selectable"`
}

func connectRefs(ctx context.Context, request pluginsdk.Request, progress func(string, int)) (pluginsdk.Result, error) {
	params := parseParams(request.Params)
	state, err := decodeState(request.State)
	if err != nil {
		return pluginsdk.Result{}, err
	}
	if err := updateSettings(&state, params, request.Params, false); err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	info, err := parseURL(state.URL)
	if err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	auth, err := authFor(&state, params, info)
	if err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	progress("Listing branches and tags", 30)
	var refs []*plumbing.Reference
	err = withSSHHostKeyRetries(&state, info, auth, func() error {
		remote := git.NewRemote(memory.NewStorage(), &config.RemoteConfig{Name: git.DefaultRemoteName, URLs: []string{state.URL}})
		var listErr error
		refs, listErr = remote.ListContext(ctx, &git.ListOptions{ClientOptions: auth.options})
		return listErr
	})
	if errors.Is(err, transport.ErrEmptyRemoteRepository) {
		refs = nil
		err = nil
	}
	if err != nil {
		return withState(state, pluginsdk.Result{}, classifyGitError(err, false))
	}
	branches := []string{}
	tags := []string{}
	defaultBranch := ""
	for _, ref := range refs {
		name := ref.Name()
		if name == plumbing.HEAD && ref.Type() == plumbing.SymbolicReference && ref.Target().IsBranch() {
			defaultBranch = ref.Target().Short()
			continue
		}
		if name.IsBranch() {
			branches = append(branches, name.Short())
			continue
		}
		text := name.String()
		if strings.HasPrefix(text, "refs/tags/") && !strings.HasSuffix(text, "^{}") {
			tags = append(tags, strings.TrimPrefix(text, "refs/tags/"))
		}
	}
	sort.Strings(branches)
	sort.Strings(tags)
	if defaultBranch == "" {
		switch {
		case slicesContain(branches, "main"):
			defaultBranch = "main"
		case slicesContain(branches, "master"):
			defaultBranch = "master"
		case len(branches) != 0:
			defaultBranch = branches[0]
		}
	}
	empty := len(branches) == 0 && len(tags) == 0
	return withState(state, pluginsdk.Result{Data: map[string]any{"branches": branches, "tags": tags, "default_branch": defaultBranch, "empty": empty}, Message: "Repository connected."}, nil)
}

func slicesContain(values []string, wanted string) bool {
	for _, value := range values {
		if value == wanted {
			return true
		}
	}
	return false
}

func listFiles(ctx context.Context, request pluginsdk.Request, progress func(string, int)) (pluginsdk.Result, error) {
	params := parseParams(request.Params)
	state, err := decodeState(request.State)
	if err != nil {
		return pluginsdk.Result{}, err
	}
	// Work on a copy: browsing a ref must not set or clear the stored sync
	// baseline. KnownHosts deliberately shares its map with the original state,
	// so a newly trusted host is still persisted with the result.
	working := state
	if err := updateSettings(&working, params, request.Params, false); err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	info, err := parseURL(working.URL)
	if err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	auth, err := authFor(&working, params, info)
	if err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	var repo *git.Repository
	var empty bool
	err = withSSHHostKeyRetries(&working, info, auth, func() error {
		var cloneErr error
		repo, empty, cloneErr = cloneRepository(ctx, working.URL, cloneReference(&working), auth.options, 1, progress)
		return cloneErr
	})
	if err != nil {
		return withState(state, pluginsdk.Result{}, classifyGitError(err, working.Branch != "" || working.Tag != ""))
	}
	if empty {
		return withState(state, pluginsdk.Result{Data: map[string]any{"files": []remoteFileEntry{}, "truncated": false}, Message: "The repository is empty."}, nil)
	}
	progress("Reading the repository tree", 70)
	tree, _, _, err := headTree(repo)
	if err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	walker := object.NewTreeWalker(tree, true, nil)
	defer walker.Close()
	entries := []remoteFileEntry{}
	truncated := false
	for {
		name, entry, err := walker.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return withState(state, pluginsdk.Result{}, err)
		}
		if entry.Mode == filemode.Dir {
			continue
		}
		if len(entries) >= 20000 {
			truncated = true
			break
		}
		entries = append(entries, remoteFileEntry{Path: name, Selectable: entry.Mode == filemode.Regular || entry.Mode == filemode.Executable})
	}
	return withState(state, pluginsdk.Result{Data: map[string]any{"files": entries, "truncated": truncated}, Message: "Repository files loaded."}, nil)
}

func shortHash(value string) string {
	if len(value) > 8 {
		return value[:8]
	}
	return value
}

func withState(state syncState, result pluginsdk.Result, err error) (pluginsdk.Result, error) {
	result.State = state
	return result, err
}

func pull(ctx context.Context, request pluginsdk.Request, progress func(string, int)) (pluginsdk.Result, error) {
	params := parseParams(request.Params)
	state, err := decodeState(request.State)
	if err != nil {
		return pluginsdk.Result{}, err
	}
	if err := updateSettings(&state, params, request.Params, true); err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	info, _ := parseURL(state.URL)
	auth, err := authFor(&state, params, info)
	if err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	_, file, empty, err := cloneRemote(ctx, &state, params, info, auth, progress)
	if err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	if empty || file == nil || file.blob == "" {
		return withState(state, pluginsdk.Result{}, coded("file_not_found", "The project file does not exist in the git repository.", nil))
	}
	progress("Validating the project file", 75)
	if _, err := pluginsdk.Decode([]byte(file.content)); err != nil {
		return withState(state, pluginsdk.Result{}, coded("invalid_project", "The file in git is not a valid NoctuaPlan project: "+err.Error(), nil))
	}
	result := pluginsdk.Result{
		YAML:    file.content,
		Data:    map[string]any{"blob": file.blob, "commit": file.commit, "branch": file.branch},
		Message: "Pulled " + shortHash(file.commit),
	}
	return withState(state, result, nil)
}

func push(ctx context.Context, request pluginsdk.Request, progress func(string, int)) (pluginsdk.Result, error) {
	params := parseParams(request.Params)
	state, err := decodeState(request.State)
	if err != nil {
		return pluginsdk.Result{}, err
	}
	if err := updateSettings(&state, params, request.Params, true); err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	if strings.TrimSpace(params.Message) == "" {
		return withState(state, pluginsdk.Result{}, coded("message_required", "Enter a commit message before pushing.", nil))
	}
	if state.Author.Name == "" || state.Author.Email == "" {
		return withState(state, pluginsdk.Result{}, coded("author_required", "Enter an author name and email before pushing.", nil))
	}
	if state.Tag != "" {
		return withState(state, pluginsdk.Result{}, coded("tag_read_only", "Tags are read-only. Choose a branch before pushing.", nil))
	}
	if request.Project == nil || request.Project.YAML == "" {
		return withState(state, pluginsdk.Result{}, pluginsdk.ErrMissingProject)
	}
	info, _ := parseURL(state.URL)
	if info.kind == "git" {
		return withState(state, pluginsdk.Result{}, coded("read_only_git", "git:// is read-only; use HTTPS or SSH for push.", nil))
	}
	auth, err := authFor(&state, params, info)
	if err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	repo, file, empty, err := cloneRemote(ctx, &state, params, info, auth, progress)
	if err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	if !empty && file != nil && file.blob != "" {
		if semanticEqual(file.content, request.Project.YAML) {
			state.Baseline = file.blob
			return withState(state, pluginsdk.Result{Data: map[string]any{"commit": file.commit, "branch": file.branch, "up_to_date": true}, Message: "Already up to date at " + shortHash(file.commit)}, nil)
		}
		if state.Baseline == "" || state.Baseline != file.blob {
			return withState(state, pluginsdk.Result{}, coded("conflict", conflictMessage, nil))
		}
	} else if state.Baseline != "" {
		return withState(state, pluginsdk.Result{}, coded("conflict", deletedFileConflictMessage, map[string]any{"deleted_in_git": true}))
	}

	progress("Writing the project file", 60)
	worktree, err := repo.Worktree()
	if err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	if dir := path.Dir(state.Path); dir != "." {
		if err := worktree.Filesystem().MkdirAll(dir, 0o755); err != nil {
			return withState(state, pluginsdk.Result{}, err)
		}
	}
	if err := writeFile(worktree.Filesystem(), state.Path, []byte(request.Project.YAML)); err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	// SkipStatus is deliberate here as well as fast: unlike the status-driven
	// Add path, it stages an ignored project path anyway. A repository's
	// .gitignore must never make NoctuaPlan report success for a file absent from
	// the pushed tree.
	if err := worktree.AddWithOptions(&git.AddOptions{Path: state.Path, SkipStatus: true}); err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	commit, err := worktree.Commit(params.Message, &git.CommitOptions{Author: &object.Signature{Name: state.Author.Name, Email: state.Author.Email, When: time.Now()}})
	if err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	if err := verifyCommittedFile(repo, commit, state.Path, []byte(request.Project.YAML)); err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	branch := state.Branch
	if branch == "" {
		if file != nil && file.branch != "" {
			branch = file.branch
		} else {
			branch = "main"
		}
	}
	reference := plumbing.NewBranchReferenceName(branch)
	progress("Pushing the commit", 85)
	var remoteMessages bytes.Buffer
	err = repo.PushContext(ctx, &git.PushOptions{
		RemoteName:    git.DefaultRemoteName,
		RefSpecs:      []config.RefSpec{config.RefSpec(commit.String() + ":" + reference.String())},
		ClientOptions: auth.options,
		Progress:      &remoteMessages,
	})
	if err != nil && !errors.Is(err, git.NoErrAlreadyUpToDate) {
		if detail := strings.TrimSpace(remoteMessages.String()); detail != "" {
			err = fmt.Errorf("%w: %s", err, detail)
		}
		return withState(state, pluginsdk.Result{}, classifyGitError(err, state.Branch != ""))
	}
	state.Baseline = computeBlobHash(repo, []byte(request.Project.YAML))
	return withState(state, pluginsdk.Result{Data: map[string]any{"commit": commit.String(), "branch": branch}, Message: "Pushed " + shortHash(commit.String())}, nil)
}

func blobHashForFormat(format formatcfg.ObjectFormat, data []byte) string {
	if format != formatcfg.SHA256 {
		format = formatcfg.SHA1
	}
	hasher := plumbing.NewHasher(format, plumbing.BlobObject, int64(len(data)))
	_, _ = hasher.Write(data)
	return hasher.Sum().String()
}

func repositoryObjectFormat(repo *git.Repository) formatcfg.ObjectFormat {
	cfg, err := repo.Storer.Config()
	if err == nil && cfg.Extensions.ObjectFormat == formatcfg.SHA256 {
		return formatcfg.SHA256
	}
	return formatcfg.SHA1
}

func computeBlobHash(repo *git.Repository, data []byte) string {
	return blobHashForFormat(repositoryObjectFormat(repo), data)
}

// verifyCommittedFile is a final no-damage guard before any ref update is
// attempted: the committed tree must contain exactly the application YAML at
// the configured path.

func verifyCommittedFile(repo *git.Repository, commitHash plumbing.Hash, filePath string, want []byte) error {
	commit, err := object.GetCommit(repo.Storer, commitHash)
	if err != nil {
		return err
	}
	tree, err := commit.Tree()
	if err != nil {
		return err
	}
	file, err := tree.File(filePath)
	if err != nil {
		return fmt.Errorf("committed project file is missing at %s: %w", filePath, err)
	}
	blob, err := object.GetBlob(repo.Storer, file.Hash)
	if err != nil {
		return err
	}
	reader, err := blob.Reader()
	if err != nil {
		return err
	}
	got, err := io.ReadAll(reader)
	_ = reader.Close()
	if err != nil {
		return err
	}
	if !bytes.Equal(got, want) {
		return errors.New("committed project file content does not match the application YAML")
	}
	return nil
}

func writeFile(fs billy.Filesystem, name string, content []byte) error {
	file, err := fs.Create(name)
	if err != nil {
		return err
	}
	_, writeErr := file.Write(content)
	closeErr := file.Close()
	if writeErr != nil {
		return writeErr
	}
	return closeErr
}

func saveSettings(request pluginsdk.Request) (pluginsdk.Result, error) {
	params := parseParams(request.Params)
	state, err := decodeState(request.State)
	if err != nil {
		return pluginsdk.Result{}, err
	}
	if err := updateSettings(&state, params, request.Params, false); err != nil {
		return withState(state, pluginsdk.Result{}, err)
	}
	return withState(state, pluginsdk.Result{Data: statusData(state), Message: "Settings saved."}, nil)
}

func validBlobID(value string) bool {
	return plumbing.IsHash(value)
}

func main() {
	pluginsdk.Run(map[string]pluginsdk.Handler{
		"status": func(_ context.Context, request pluginsdk.Request, _ func(string, int)) (pluginsdk.Result, error) {
			state, err := decodeState(request.State)
			if err != nil {
				return pluginsdk.Result{}, err
			}
			return pluginsdk.Result{Data: statusData(state), Message: "Settings loaded."}, nil
		},
		"save": func(_ context.Context, request pluginsdk.Request, _ func(string, int)) (pluginsdk.Result, error) {
			return saveSettings(request)
		},
		"connect": connectRefs,
		"files":   listFiles,
		"forget": func(_ context.Context, _ pluginsdk.Request, _ func(string, int)) (pluginsdk.Result, error) {
			return pluginsdk.Result{State: syncState{}, Message: "Stored Git Sync settings were forgotten."}, nil
		},
		"accept": func(_ context.Context, request pluginsdk.Request, _ func(string, int)) (pluginsdk.Result, error) {
			params := parseParams(request.Params)
			state, err := decodeState(request.State)
			if err != nil {
				return pluginsdk.Result{}, err
			}
			if !validBlobID(params.Blob) {
				return withState(state, pluginsdk.Result{}, coded("invalid_blob", "The pull acknowledgement did not contain a valid git blob hash.", nil))
			}
			state.Baseline = params.Blob
			return withState(state, pluginsdk.Result{Message: "Git baseline recorded."}, nil)
		},
		"pull": pull,
		"push": push,
	})
}

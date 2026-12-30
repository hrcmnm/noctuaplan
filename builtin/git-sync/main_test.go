package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-git/go-git/v6/plumbing"
	formatcfg "github.com/go-git/go-git/v6/plumbing/format/config"
	xssh "golang.org/x/crypto/ssh"

	"noctuaplan/internal/gittest"
	"noctuaplan/pluginsdk"
)

func sampleYAML(t *testing.T) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "internal", "sample", "sample-project.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

type gitFixture struct {
	server *gittest.Server
	root   string
	repo   string
	http   string
	ssh    string
}

func startGit(t *testing.T) gitFixture {
	t.Helper()
	return startGitFormat(t, "")
}

func startGitFormat(t *testing.T, format string) gitFixture {
	t.Helper()
	if _, err := os.Stat("/usr/bin/git"); err != nil {
		if _, lookErr := os.Stat("/bin/git"); lookErr != nil {
			t.Skip("git executable is unavailable")
		}
	}
	root := t.TempDir()
	server, err := gittest.Start(root, "127.0.0.1:0", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(server.Close)
	repo, err := gittest.CreateBareWithFormat(root, "repo.git", format)
	if err != nil {
		t.Fatal(err)
	}
	return gitFixture{
		server: server,
		root:   root,
		repo:   repo,
		http:   "http://" + server.HTTPAddr + "/repo.git",
		ssh:    "ssh://git@" + server.SSHAddr + "/repo.git",
	}
}

func syncRequest(t *testing.T, yaml string, state syncState, params actionParams) pluginsdk.Request {
	t.Helper()
	var rawState json.RawMessage
	if state.URL != "" || state.Key != "" || state.Baseline != "" || len(state.KnownHosts) != 0 {
		data, err := json.Marshal(state)
		if err != nil {
			t.Fatal(err)
		}
		rawState = data
	}
	rawParams, err := json.Marshal(params)
	if err != nil {
		t.Fatal(err)
	}
	var project *pluginsdk.ProjectSnapshot
	if yaml != "" {
		project = &pluginsdk.ProjectSnapshot{Slug: "demo", YAML: yaml}
	}
	return pluginsdk.Request{Params: rawParams, State: rawState, Project: project}
}

func fixtureObjectFormat(format string) formatcfg.ObjectFormat {
	if format == "sha256" {
		return formatcfg.SHA256
	}
	return formatcfg.SHA1
}

func recreateBareFormat(t *testing.T, fixture gitFixture, format string) string {
	t.Helper()
	repo, err := gittest.CreateBareWithFormat(fixture.root, "repo.git", format)
	if err != nil {
		t.Fatal(err)
	}
	return repo
}

func baseParams(url string) actionParams {
	return actionParams{
		URL:         url,
		Path:        "plans/project.yaml",
		AuthorName:  "Ada Planner",
		AuthorEmail: "ada@example.com",
		Message:     "Update project plan",
		Username:    gittest.Username,
		Password:    gittest.Password,
	}
}

func noProgress(string, int) {}

func errorCode(err error) string {
	var coded *pluginsdk.Error
	if !errors.As(err, &coded) {
		return ""
	}
	return coded.Code
}

func resultState(t *testing.T, result pluginsdk.Result) syncState {
	t.Helper()
	data, err := json.Marshal(result.State)
	if err != nil {
		t.Fatal(err)
	}
	var state syncState
	if err := json.Unmarshal(data, &state); err != nil {
		t.Fatal(err)
	}
	return state
}

func seedProject(t *testing.T, fixture gitFixture, yaml string) {
	t.Helper()
	if _, err := gittest.CommitFile(fixture.repo, "plans/project.yaml", yaml, "Initial project"); err != nil {
		t.Fatal(err)
	}
}

func commitSymlink(t *testing.T, fixture gitFixture, linkPath, target, message string) {
	t.Helper()
	tmp := t.TempDir()
	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %s: %v: %s", strings.Join(args, " "), err, out)
		}
	}
	run("clone", fixture.repo, tmp)
	if err := os.Symlink(target, filepath.Join(tmp, filepath.FromSlash(linkPath))); err != nil {
		t.Fatal(err)
	}
	run("-C", tmp, "config", "user.name", "Git Test")
	run("-C", tmp, "config", "user.email", "git-test@example.com")
	run("-C", tmp, "add", linkPath)
	run("-C", tmp, "commit", "-m", message)
	run("-C", tmp, "push", "origin", "main")
}

func logLines(t *testing.T, fixture gitFixture) []string {
	t.Helper()
	log, err := gittest.Log(fixture.repo)
	if err != nil {
		t.Fatal(err)
	}
	return strings.Split(strings.TrimSpace(log), "\n")
}

func TestPullOverHTTPWithCredentialsAndAuthenticationFailure(t *testing.T) {
	fixture := startGit(t)
	yaml := sampleYAML(t)
	seedProject(t, fixture, yaml)

	params := baseParams(fixture.http)
	params.Username = ""
	params.Password = ""
	request := syncRequest(t, "", syncState{}, params)
	_, err := pull(context.Background(), request, noProgress)
	if errorCode(err) != "auth_required" {
		t.Fatalf("unauthenticated pull error %v", err)
	}

	params = baseParams(fixture.http)
	result, err := pull(context.Background(), syncRequest(t, "", syncState{}, params), noProgress)
	if err != nil {
		t.Fatal(err)
	}
	if result.YAML != yaml {
		t.Fatal("pull did not return the repository YAML")
	}
	data := result.Data.(map[string]any)
	if !plumbing.IsHash(data["blob"].(string)) || data["commit"].(string) == "" {
		t.Fatalf("missing blob/commit data: %#v", data)
	}
	if result.State != nil {
		state := resultState(t, result)
		if state.Baseline != "" {
			t.Fatal("pull changed the baseline")
		}
	}
}

func TestPushCreatesFileInEmptyRepository(t *testing.T) {
	fixture := startGit(t)
	yaml := sampleYAML(t)
	params := baseParams(fixture.http)
	result, err := push(context.Background(), syncRequest(t, yaml, syncState{}, params), noProgress)
	if err != nil {
		t.Fatal(err)
	}
	state := resultState(t, result)
	wantBlob := blobHashForFormat(formatcfg.SHA1, []byte(yaml))
	if state.Baseline != wantBlob {
		t.Fatalf("baseline %q want %q", state.Baseline, wantBlob)
	}
	content, err := gittest.ReadFile(fixture.repo, "plans/project.yaml")
	if err != nil {
		t.Fatal(err)
	}
	if string(content) != yaml {
		t.Fatal("committed content differs")
	}
	log, err := gittest.Log(fixture.repo)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(log, "Update project plan") || !strings.Contains(log, "Ada Planner <ada@example.com>") {
		t.Fatalf("commit metadata missing: %s", log)
	}

	// If the repository is emptied/recreated after a successful sync, the
	// missing remote file is a deletion conflict rather than an overwrite.
	if err := os.RemoveAll(fixture.repo); err != nil {
		t.Fatal(err)
	}
	if _, err := gittest.CreateBare(fixture.root, "repo.git"); err != nil {
		t.Fatal(err)
	}
	_, err = push(context.Background(), syncRequest(t, yaml, state, params), noProgress)
	if errorCode(err) != "conflict" {
		t.Fatalf("empty repository with a baseline: %v", err)
	}
}

func TestPushCreatesParentDirectoriesInNonemptyRepository(t *testing.T) {
	fixture := startGit(t)
	if _, err := gittest.CommitFile(fixture.repo, "README.md", "# test\n", "Initial README"); err != nil {
		t.Fatal(err)
	}
	yaml := sampleYAML(t)
	params := baseParams(fixture.http)
	result, err := push(context.Background(), syncRequest(t, yaml, syncState{}, params), noProgress)
	if err != nil {
		t.Fatal(err)
	}
	state := resultState(t, result)
	if state.Baseline == "" {
		t.Fatal("push did not record a baseline")
	}
	content, err := gittest.ReadFile(fixture.repo, "plans/project.yaml")
	if err != nil {
		t.Fatal(err)
	}
	if string(content) != yaml {
		t.Fatal("nested project file was not created")
	}
}

func TestPushUpToDateAndRemoteChangeConflict(t *testing.T) {
	for _, format := range []string{"sha1", "sha256"} {
		t.Run(format, func(t *testing.T) {
			fixture := startGitFormat(t, format)
			yaml := sampleYAML(t)
			params := baseParams(fixture.http)
			first, err := push(context.Background(), syncRequest(t, yaml, syncState{}, params), noProgress)
			if err != nil {
				t.Fatal(err)
			}
			state := resultState(t, first)
			before := len(logLines(t, fixture))
			second, err := push(context.Background(), syncRequest(t, yaml, state, params), noProgress)
			if err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(second.Message, "Already up to date") {
				t.Fatalf("second push message %q", second.Message)
			}
			if len(logLines(t, fixture)) != before {
				t.Fatal("up-to-date push created a commit")
			}

			changed := strings.Replace(yaml, "name: Kickoff", "name: Changed in git", 1)
			if _, err := gittest.CommitFile(fixture.repo, "plans/project.yaml", changed, "External change"); err != nil {
				t.Fatal(err)
			}
			_, err = push(context.Background(), syncRequest(t, yaml, resultState(t, second), params), noProgress)
			if errorCode(err) != "conflict" || !strings.Contains(err.Error(), "has changes this project has not pulled") {
				t.Fatalf("conflict error: %v", err)
			}
			content, err := gittest.ReadFile(fixture.repo, "plans/project.yaml")
			if err != nil {
				t.Fatal(err)
			}
			if string(content) != changed {
				t.Fatal("conflicting push overwrote git")
			}
		})
	}
}

func TestExistingFileWithoutBaselineAndDeletedFileConflicts(t *testing.T) {
	for _, format := range []string{"sha1", "sha256"} {
		t.Run(format, func(t *testing.T) {
			fixture := startGitFormat(t, format)
			yaml := sampleYAML(t)
			seedProject(t, fixture, yaml)
			params := baseParams(fixture.http)
			_, err := push(context.Background(), syncRequest(t, strings.Replace(yaml, "name: Kickoff", "name: Local edit", 1), syncState{}, params), noProgress)
			if errorCode(err) != "conflict" {
				t.Fatalf("existing file without baseline: %v", err)
			}

			// A missing remote file is only a conflict when a prior baseline proves it
			// existed at the last successful sync.
			if err := os.RemoveAll(fixture.repo); err != nil {
				t.Fatal(err)
			}
			fixture.repo = recreateBareFormat(t, fixture, format)
			params = baseParams(fixture.http)
			createdResult, err := push(context.Background(), syncRequest(t, yaml, syncState{}, params), noProgress)
			if err != nil {
				t.Fatal(err)
			}
			created := resultState(t, createdResult)
			if _, err := gittest.CommitDeletion(fixture.repo, "plans/project.yaml", "Delete project"); err != nil {
				t.Fatal(err)
			}
			_, err = push(context.Background(), syncRequest(t, yaml, created, params), noProgress)
			if errorCode(err) != "conflict" || !strings.Contains(err.Error(), "deleted in git") || !strings.Contains(err.Error(), "Forget settings") {
				t.Fatalf("deleted remote file did not get recovery guidance: %v", err)
			}
		})
	}
}

func installHook(t *testing.T, repo, hook, script string) {
	t.Helper()
	path := filepath.Join(repo, "hooks", hook)
	if err := os.WriteFile(path, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
}

func TestPushRaceIsConflictAndHookRejectionIncludesServerMessage(t *testing.T) {
	for _, format := range []string{"sha1", "sha256"} {
		t.Run(format, func(t *testing.T) {
			fixture := startGitFormat(t, format)
			yaml := sampleYAML(t)
			seedProject(t, fixture, yaml)
			params := baseParams(fixture.http)
			blob := blobHashForFormat(fixtureObjectFormat(format), []byte(yaml))
			state := syncState{URL: fixture.http, Path: "plans/project.yaml", Baseline: blob}

			// Two pushes cloning the same starting commit race at receive-pack. The
			// small sleep makes the overlap deterministic enough for an integration test:
			// one push wins and the other must be refused without overwriting it.
			installHook(t, fixture.repo, "pre-receive", "#!/bin/sh\nsleep 1\n")
			local := strings.Replace(yaml, "name: Kickoff", "name: Local edit", 1)
			type outcome struct{ err error }
			results := make(chan outcome, 2)
			for i := range 2 {
				go func() {
					content := strings.Replace(local, "name: Local edit", fmt.Sprintf("name: Local edit %d", i), 1)
					_, err := push(context.Background(), syncRequest(t, content, state, params), noProgress)
					results <- outcome{err: err}
				}()
			}
			first, second := <-results, <-results
			errs := []error{first.err, second.err}
			successes, conflicts := 0, 0
			for _, err := range errs {
				if err == nil {
					successes++
				} else if errorCode(err) == "conflict" {
					conflicts++
				}
			}
			if successes != 1 || conflicts != 1 {
				t.Fatalf("race outcomes success=%d conflict=%d errors=%v", successes, conflicts, errs)
			}

			if err := os.RemoveAll(fixture.repo); err != nil {
				t.Fatal(err)
			}
			fixture.repo = recreateBareFormat(t, fixture, format)
			seedProject(t, fixture, yaml)
			installHook(t, fixture.repo, "pre-receive", "#!/bin/sh\necho 'protected by test hook' >&2\nexit 1\n")
			_, pushErr := push(context.Background(), syncRequest(t, strings.Replace(yaml, "name: Kickoff", "name: Local edit", 1), state, params), noProgress)
			if errorCode(pushErr) != "rejected_by_remote" || !strings.Contains(pushErr.Error(), "protected by test hook") {
				t.Fatalf("hook rejection error: %v", pushErr)
			}
		})
	}
}

func sshKey(t *testing.T, passphrase string) string {
	t.Helper()
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	var block *pem.Block
	if passphrase == "" {
		block, err = xssh.MarshalPrivateKey(key, "noctuaplan-test")
	} else {
		block, err = xssh.MarshalPrivateKeyWithPassphrase(key, "noctuaplan-test", []byte(passphrase))
	}
	if err != nil {
		t.Fatal(err)
	}
	return string(pem.EncodeToMemory(block))
}

func TestGitProtocolPull(t *testing.T) {
	fixture := startGit(t)
	yaml := sampleYAML(t)
	seedProject(t, fixture, yaml)

	// git:// itself is read-only, but pull should work without any credentials.
	// Reserve a port, release it, and let the real git daemon bind it.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Skipf("cannot reserve git daemon port: %v", err)
	}
	_, port, err := net.SplitHostPort(ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	if err := ln.Close(); err != nil {
		t.Fatal(err)
	}
	daemon := exec.Command("git", "daemon", "--export-all", "--base-path="+fixture.root, "--listen=127.0.0.1", "--port="+port)
	if err := daemon.Start(); err != nil {
		t.Skipf("git daemon unavailable: %v", err)
	}
	t.Cleanup(func() {
		_ = daemon.Process.Kill()
		_ = daemon.Wait()
	})

	params := baseParams("git://127.0.0.1:" + port + "/repo.git")
	params.Username = ""
	params.Password = ""
	var result pluginsdk.Result
	for attempts := 0; attempts < 20; attempts++ {
		result, err = pull(context.Background(), syncRequest(t, "", syncState{}, params), noProgress)
		if err == nil {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if err != nil {
		t.Fatal(err)
	}
	if result.YAML != yaml {
		t.Fatal("git:// pull returned different YAML")
	}
}

func TestSSHPullUnknownTrustAndChangedHostKey(t *testing.T) {
	for _, format := range []string{"sha1", "sha256"} {
		t.Run(format, func(t *testing.T) {
			fixture := startGitFormat(t, format)
			yaml := sampleYAML(t)
			seedProject(t, fixture, yaml)
			state := syncState{Key: sshKey(t, "")}
			params := baseParams(fixture.ssh)
			params.Username = ""
			params.Password = ""

			_, err := pull(context.Background(), syncRequest(t, "", state, params), noProgress)
			var coded *pluginsdk.Error
			if !errors.As(err, &coded) || coded.Code != "unknown_host" {
				t.Fatalf("unknown host error: %v", err)
			}
			data, ok := coded.Data.(map[string]string)
			if !ok || data["fingerprint"] == "" || data["host"] == "" {
				t.Fatalf("unknown host data %#v", coded.Data)
			}
			params.AcceptedHost = data["host"]
			params.AcceptedFingerprint = data["fingerprint"]
			result, err := pull(context.Background(), syncRequest(t, "", state, params), noProgress)
			if err != nil {
				t.Fatal(err)
			}
			trusted := resultState(t, result)
			wantPin := typedHostPin(data["key_type"], data["fingerprint"])
			if trusted.KnownHosts[data["host"]] != wantPin {
				t.Fatalf("host not pinned with type: %#v", trusted.KnownHosts)
			}

			// Restart the SSH side with the same repositories but a newly generated
			// host key. HTTP can stop permanently; only the SSH address is reused.
			address := fixture.server.SSHAddr
			fixture.server.Close()
			time.Sleep(50 * time.Millisecond)
			restarted, err := gittest.Start(fixture.root, "127.0.0.1:0", address)
			if err != nil {
				t.Fatal(err)
			}
			defer restarted.Close()
			_, err = pull(context.Background(), syncRequest(t, "", trusted, params), noProgress)
			if errorCode(err) != "changed_host" {
				t.Fatalf("changed host error: %v", err)
			}
		})
	}
}

func sshHostForTest(t *testing.T, rawURL string) string {
	t.Helper()
	info, err := parseURL(rawURL)
	if err != nil {
		t.Fatal(err)
	}
	return hostKeyName(info.endpoint)
}

func typedHostPin(keyType, fingerprint string) string {
	return keyType + " " + fingerprint
}

func TestHostKeyAlgorithmOrderIsSecureAndV5Compatible(t *testing.T) {
	index := map[string]int{}
	for i, algorithm := range secureDefaultHostKeyAlgorithms {
		if algorithm == xssh.KeyAlgoRSA || algorithm == xssh.CertAlgoRSAv01 || strings.HasPrefix(algorithm, "ssh-dss") {
			t.Fatalf("insecure host key algorithm %q is enabled", algorithm)
		}
		index[algorithm] = i
	}
	for _, algorithm := range []string{xssh.KeyAlgoRSASHA256, xssh.KeyAlgoRSASHA512} {
		if _, ok := index[algorithm]; !ok {
			t.Fatalf("secure RSA host key algorithm %q is missing", algorithm)
		}
	}
	if index[xssh.KeyAlgoECDSA256] > index[xssh.KeyAlgoRSASHA256] || index[xssh.KeyAlgoRSASHA256] > index[xssh.KeyAlgoED25519] {
		t.Fatalf("host key order is not v5-compatible: %#v", secureDefaultHostKeyAlgorithms)
	}
}

func TestSSHLegacyHostPinsRetryKeyFamilies(t *testing.T) {
	fixture := startGitFormat(t, "sha1")
	seedProject(t, fixture, sampleYAML(t))
	host := sshHostForTest(t, fixture.ssh)
	keys := fixture.server.HostKeys()
	if len(keys) != 3 {
		t.Fatalf("test server host keys: %#v", keys)
	}
	for _, hostKey := range keys {
		t.Run(hostKey.Type, func(t *testing.T) {
			state := syncState{
				Key:        sshKey(t, ""),
				KnownHosts: map[string]string{host: hostKey.Fingerprint},
			}
			params := baseParams(fixture.ssh)
			params.Username = ""
			params.Password = ""
			result, err := pull(context.Background(), syncRequest(t, "", state, params), noProgress)
			if err != nil {
				t.Fatalf("legacy %s pin did not connect: %v", hostKey.Type, err)
			}
			trusted := resultState(t, result)
			want := typedHostPin(hostKey.Type, hostKey.Fingerprint)
			if trusted.KnownHosts[host] != want {
				t.Fatalf("legacy pin was not upgraded: got %q want %q", trusted.KnownHosts[host], want)
			}
		})
	}
}

func TestSSHHostPinMismatchIsChangedHost(t *testing.T) {
	fixture := startGitFormat(t, "sha1")
	seedProject(t, fixture, sampleYAML(t))
	host := sshHostForTest(t, fixture.ssh)
	stored := "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
	state := syncState{
		Key:        sshKey(t, ""),
		KnownHosts: map[string]string{host: stored},
	}
	params := baseParams(fixture.ssh)
	params.Username = ""
	params.Password = ""
	result, err := pull(context.Background(), syncRequest(t, "", state, params), noProgress)
	if errorCode(err) != "changed_host" {
		t.Fatalf("mismatched pin error: %v", err)
	}
	message := err.Error()
	for _, want := range []string{host, stored, "Offered", "published fingerprints", "Forget settings"} {
		if !strings.Contains(message, want) {
			t.Fatalf("changed-host message missing %q: %s", want, message)
		}
	}
	failed := resultState(t, result)
	if failed.KnownHosts[host] != stored {
		t.Fatalf("pin changed after failure: %q", failed.KnownHosts[host])
	}
}

func TestSSHTypedHostPinSelectsFamily(t *testing.T) {
	fixture := startGitFormat(t, "sha1")
	seedProject(t, fixture, sampleYAML(t))
	host := sshHostForTest(t, fixture.ssh)
	for _, hostKey := range fixture.server.HostKeys() {
		t.Run(hostKey.Type, func(t *testing.T) {
			before := fixture.server.HostKeyUses()
			state := syncState{
				Key:        sshKey(t, ""),
				KnownHosts: map[string]string{host: typedHostPin(hostKey.Type, hostKey.Fingerprint)},
			}
			params := baseParams(fixture.ssh)
			params.Username = ""
			params.Password = ""
			if _, err := pull(context.Background(), syncRequest(t, "", state, params), noProgress); err != nil {
				t.Fatal(err)
			}
			after := fixture.server.HostKeyUses()
			if after[hostKey.Type] == before[hostKey.Type] {
				t.Fatalf("pinned host key type %s was not used", hostKey.Type)
			}
			for keyType, count := range after {
				if keyType != hostKey.Type && count != before[keyType] {
					t.Fatalf("unpinned host key type %s was used", keyType)
				}
			}
		})
	}
}

func TestSSHServerDroppingPinnedTypeIsChangedHost(t *testing.T) {
	fixture := startGitFormat(t, "sha1")
	seedProject(t, fixture, sampleYAML(t))
	host := sshHostForTest(t, fixture.ssh)
	keys := fixture.server.HostKeys()
	pinned := keys[0]
	remaining := []string{}
	for _, key := range keys[1:] {
		remaining = append(remaining, key.Type)
	}
	fixture.server.SetHostKeyTypes(remaining...)
	pin := typedHostPin(pinned.Type, pinned.Fingerprint)
	state := syncState{
		Key:        sshKey(t, ""),
		KnownHosts: map[string]string{host: pin},
	}
	params := baseParams(fixture.ssh)
	params.Username = ""
	params.Password = ""
	result, err := pull(context.Background(), syncRequest(t, "", state, params), noProgress)
	if errorCode(err) != "changed_host" {
		t.Fatalf("dropped pinned type error: %v", err)
	}
	failed := resultState(t, result)
	if failed.KnownHosts[host] != pin {
		t.Fatalf("pin changed after failure: %q", failed.KnownHosts[host])
	}
}

func TestSSHPassphraseFlow(t *testing.T) {
	for _, format := range []string{"sha1", "sha256"} {
		t.Run(format, func(t *testing.T) {
			fixture := startGitFormat(t, format)
			yaml := sampleYAML(t)
			seedProject(t, fixture, yaml)
			state := syncState{Key: sshKey(t, "")}
			params := baseParams(fixture.ssh)
			params.Username = ""
			params.Password = ""

			// Establish the host pin with an unencrypted key first; host trust is a
			// separate flow and otherwise masks the passphrase error.
			_, err := pull(context.Background(), syncRequest(t, "", state, params), noProgress)
			var unknown *pluginsdk.Error
			if !errors.As(err, &unknown) || unknown.Code != "unknown_host" {
				t.Fatalf("initial host trust: %v", err)
			}
			unknownData := unknown.Data.(map[string]string)
			params.AcceptedHost = unknownData["host"]
			params.AcceptedFingerprint = unknownData["fingerprint"]
			trustedResult, err := pull(context.Background(), syncRequest(t, "", state, params), noProgress)
			if err != nil {
				t.Fatal(err)
			}
			state = resultState(t, trustedResult)
			state.Key = sshKey(t, "correct passphrase")

			_, err = pull(context.Background(), syncRequest(t, "", state, params), noProgress)
			if errorCode(err) != "passphrase_required" {
				t.Fatalf("missing passphrase: %v", err)
			}
			params.Passphrase = "wrong"
			_, err = pull(context.Background(), syncRequest(t, "", state, params), noProgress)
			if errorCode(err) != "passphrase_required" {
				t.Fatalf("wrong passphrase: %v", err)
			}
			params.Passphrase = "correct passphrase"
			if _, err := pull(context.Background(), syncRequest(t, "", state, params), noProgress); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestPathBranchAndInvalidProjectErrors(t *testing.T) {
	for _, format := range []string{"sha1", "sha256"} {
		t.Run(format, func(t *testing.T) {
			fixture := startGitFormat(t, format)
			yaml := sampleYAML(t)
			seedProject(t, fixture, yaml)
			params := baseParams(fixture.http)
			params.Path = "../secret.yaml"
			_, err := pull(context.Background(), syncRequest(t, "", syncState{}, params), noProgress)
			if errorCode(err) != "path_invalid" {
				t.Fatalf("bad path: %v", err)
			}

			params = baseParams(fixture.http)
			params.Path = ".git/config"
			_, err = pull(context.Background(), syncRequest(t, "", syncState{}, params), noProgress)
			if errorCode(err) != "path_invalid" {
				t.Fatalf(".git path: %v", err)
			}

			params = baseParams(fixture.http)
			params.Path = "plans"
			_, err = pull(context.Background(), syncRequest(t, "", syncState{}, params), noProgress)
			if errorCode(err) != "path_invalid" {
				t.Fatalf("directory path: %v", err)
			}

			params = baseParams(fixture.http)
			params.Path = "plans/project.yaml/child.yaml"
			_, err = pull(context.Background(), syncRequest(t, "", syncState{}, params), noProgress)
			if errorCode(err) != "path_invalid" {
				t.Fatalf("file-as-parent path: %v", err)
			}

			commitSymlink(t, fixture, "linked.yaml", "plans/project.yaml", "Add a symlink")
			params = baseParams(fixture.http)
			params.Path = "linked.yaml"
			_, err = pull(context.Background(), syncRequest(t, "", syncState{}, params), noProgress)
			if errorCode(err) != "path_invalid" {
				t.Fatalf("symlink path: %v", err)
			}

			params = baseParams(fixture.http)
			params.Branch = "missing-branch"
			_, err = pull(context.Background(), syncRequest(t, "", syncState{}, params), noProgress)
			if errorCode(err) != "branch_not_found" {
				t.Fatalf("missing branch: %v", err)
			}

			params = baseParams(fixture.http)
			if _, err := gittest.CommitFile(fixture.repo, "plans/project.yaml", "not: an-noctuaplan-project\n", "Invalid project"); err != nil {
				t.Fatal(err)
			}
			_, err = pull(context.Background(), syncRequest(t, "", syncState{}, params), noProgress)
			if errorCode(err) != "invalid_project" {
				t.Fatalf("invalid project: %v", err)
			}
		})
	}
}

func TestURLValidation(t *testing.T) {
	for _, raw := range []string{"file:///tmp/repo", "ftp://example/repo.git", "https://user:password@example/repo.git"} {
		if _, err := parseURL(raw); errorCode(err) != "invalid_url" {
			t.Fatalf("%s accepted or misclassified: %v", raw, err)
		}
	}
	parsed, err := parseURL("git@example.com:group/project.git")
	if err != nil {
		t.Fatal(err)
	}
	if parsed.endpoint.Scheme != "ssh" || epURLUsername(parsed.endpoint) != "git" || parsed.endpoint.Host != "example.com" || parsed.endpoint.Path != "group/project.git" {
		t.Fatalf("scp-like URL parsed incorrectly: %#v", parsed.endpoint)
	}
}

func TestPartialSaveAcceptsSubsetsAndPreservesSettings(t *testing.T) {
	initial := syncState{
		URL:      "https://example.invalid/repo.git",
		Branch:   "main",
		Path:     "plans/project.yaml",
		Author:   authorState{Name: "Ada", Email: "ada@example.com"},
		Baseline: "0123456789abcdef0123456789abcdef01234567",
	}
	stateRaw, _ := json.Marshal(initial)
	result, err := saveSettings(pluginsdk.Request{
		Params: json.RawMessage(`{"key_content":"PRIVATE KEY"}`),
		State:  stateRaw,
	})
	if err != nil {
		t.Fatalf("key-only partial save: %v", err)
	}
	got := resultState(t, result)
	if got.Key != "PRIVATE KEY" || got.URL != initial.URL || got.Path != initial.Path || got.Baseline != initial.Baseline {
		t.Fatalf("partial save did not preserve settings: %+v", got)
	}

	result, err = saveSettings(pluginsdk.Request{
		Params: json.RawMessage(`{"path":""}`),
		State:  stateRaw,
	})
	if err != nil {
		t.Fatalf("empty path partial save: %v", err)
	}
	got = resultState(t, result)
	if got.Path != "" || got.Baseline != "" {
		t.Fatalf("empty path did not save and clear baseline: %+v", got)
	}

	if _, err := saveSettings(pluginsdk.Request{
		Params: json.RawMessage(`{"path":"../bad.yaml"}`),
		State:  stateRaw,
	}); errorCode(err) != "path_invalid" {
		t.Fatalf("invalid non-empty path error: %v", err)
	}

	full := baseParams("https://example.invalid/repo.git")
	full.Path = ""
	if _, err := pull(context.Background(), syncRequest(t, sampleYAML(t), syncState{}, full), noProgress); errorCode(err) != "path_invalid" {
		t.Fatalf("pull did not keep complete validation: %v", err)
	}
}

func gitOutput(t *testing.T, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %s: %v: %s", strings.Join(args, " "), err, out)
	}
	return string(out)
}

func commitFixtureFiles(t *testing.T, fixture gitFixture, message string, populate func(string)) {
	t.Helper()
	tmp := t.TempDir()
	gitOutput(t, "clone", fixture.repo, tmp)
	populate(tmp)
	for _, args := range [][]string{
		{"-C", tmp, "config", "user.name", "Git Test"},
		{"-C", tmp, "config", "user.email", "git-test@example.com"},
		{"-C", tmp, "add", "-A"},
		{"-C", tmp, "commit", "-m", message},
		{"-C", tmp, "push", "origin", "main"},
	} {
		gitOutput(t, args...)
	}
}

func treeLinesWithout(t *testing.T, fixture gitFixture, omit string) string {
	t.Helper()
	lines := strings.Split(strings.TrimSpace(gitOutput(t, "-C", fixture.repo, "ls-tree", "-r", "HEAD")), "\n")
	kept := make([]string, 0, len(lines))
	for _, line := range lines {
		if !strings.HasSuffix(line, "\t"+omit) {
			kept = append(kept, line)
		}
	}
	return strings.Join(kept, "\n")
}

func TestPushLeavesUnrelatedFilesModesAndSymlinksUnchanged(t *testing.T) {
	for _, format := range []string{"sha1", "sha256"} {
		t.Run(format, func(t *testing.T) {
			fixture := startGitFormat(t, format)
			commitFixtureFiles(t, fixture, "Repository fixture", func(tmp string) {
				if err := os.MkdirAll(filepath.Join(tmp, "nested", "dir"), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(tmp, "nested", "dir", "keep.txt"), []byte("nested content\n"), 0o644); err != nil {
					t.Fatal(err)
				}
				if err := os.MkdirAll(filepath.Join(tmp, "bin"), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(tmp, "bin", "run.sh"), []byte("#!/bin/sh\necho ok\n"), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink("nested/dir/keep.txt", filepath.Join(tmp, "linked-keep")); err != nil {
					t.Fatal(err)
				}
			})
			before := treeLinesWithout(t, fixture, "plans/project.yaml")

			yaml := sampleYAML(t)
			result, err := push(context.Background(), syncRequest(t, yaml, syncState{}, baseParams(fixture.http)), noProgress)
			if err != nil {
				t.Fatal(err)
			}
			if resultState(t, result).Baseline == "" {
				t.Fatal("push did not set a baseline")
			}
			if after := treeLinesWithout(t, fixture, "plans/project.yaml"); after != before {
				t.Fatalf("unrelated tree entries changed\nbefore:\n%s\nafter:\n%s", before, after)
			}
		})
	}
}

func TestPushCommitsProjectPathEvenWhenGitIgnored(t *testing.T) {
	for _, format := range []string{"sha1", "sha256"} {
		t.Run(format, func(t *testing.T) {
			fixture := startGitFormat(t, format)
			commitFixtureFiles(t, fixture, "Ignore generated plans", func(tmp string) {
				if err := os.WriteFile(filepath.Join(tmp, ".gitignore"), []byte("plans/project.yaml\n"), 0o644); err != nil {
					t.Fatal(err)
				}
			})
			yaml := sampleYAML(t)
			result, err := push(context.Background(), syncRequest(t, yaml, syncState{}, baseParams(fixture.http)), noProgress)
			if err != nil {
				t.Fatalf("ignored project path was not committed: %v", err)
			}
			content, err := gittest.ReadFile(fixture.repo, "plans/project.yaml")
			if err != nil {
				t.Fatal(err)
			}
			if string(content) != yaml {
				t.Fatal("pushed blob content differs from application YAML")
			}
			want := blobHashForFormat(fixtureObjectFormat(format), []byte(yaml))
			if got := resultState(t, result).Baseline; got != want {
				t.Fatalf("baseline %q want pushed blob %q", got, want)
			}
		})
	}
}

func TestReceivePackAdvertisementRaceIsConflictWithoutDamage(t *testing.T) {
	for _, format := range []string{"sha1", "sha256"} {
		t.Run(format, func(t *testing.T) {
			fixture := startGitFormat(t, format)
			yaml := sampleYAML(t)
			seedProject(t, fixture, yaml)
			params := baseParams(fixture.http)
			state := syncState{
				URL:      fixture.http,
				Path:     "plans/project.yaml",
				Baseline: blobHashForFormat(fixtureObjectFormat(format), []byte(yaml)),
			}
			injectedContent := strings.Replace(yaml, "description:", "description: injected race ", 1)
			injected := false
			fixture.server.SetHTTPHook(func(r *http.Request) {
				if injected || !strings.HasSuffix(r.URL.Path, "/info/refs") || r.URL.Query().Get("service") != "git-receive-pack" {
					return
				}
				injected = true
				if _, err := gittest.CommitFile(fixture.repo, "plans/project.yaml", injectedContent, "Remote won the race"); err != nil {
					t.Errorf("inject remote commit: %v", err)
				}
			})
			defer fixture.server.SetHTTPHook(nil)

			local := strings.Replace(yaml, "description:", "description: local edit ", 1)
			result, err := push(context.Background(), syncRequest(t, local, state, params), noProgress)
			if errorCode(err) != "conflict" {
				t.Fatalf("advertisement race error: %v", err)
			}
			if !injected {
				t.Fatal("test hook did not observe the receive-pack advertisement")
			}
			content, readErr := gittest.ReadFile(fixture.repo, "plans/project.yaml")
			if readErr != nil {
				t.Fatal(readErr)
			}
			if string(content) != injectedContent {
				t.Fatal("conflicting push overwrote the remote commit")
			}
			if got := resultState(t, result).Baseline; got != state.Baseline {
				t.Fatalf("baseline changed after conflict: %q want %q", got, state.Baseline)
			}
		})
	}
}

func rawSyncRequest(t *testing.T, state syncState, params string) pluginsdk.Request {
	t.Helper()
	var rawState json.RawMessage
	if state.URL != "" || state.Key != "" || state.Baseline != "" || len(state.KnownHosts) != 0 {
		data, err := json.Marshal(state)
		if err != nil {
			t.Fatal(err)
		}
		rawState = data
	}
	return pluginsdk.Request{Params: json.RawMessage(params), State: rawState}
}

func seedRefs(t *testing.T, fixture gitFixture) {
	t.Helper()
	if err := gittest.CreateRef(fixture.repo, "branch", "feature"); err != nil {
		t.Fatal(err)
	}
	if err := gittest.CreateRef(fixture.repo, "tag", "v-light"); err != nil {
		t.Fatal(err)
	}
	if err := gittest.CreateRef(fixture.repo, "annotated-tag", "v-annotated"); err != nil {
		t.Fatal(err)
	}
}

func TestConnectListsBranchesTagsDefaultAndHandlesEmptyPrivatePublic(t *testing.T) {
	for _, format := range []string{"sha1", "sha256"} {
		t.Run(format, func(t *testing.T) {
			fixture := startGitFormat(t, format)
			seedProject(t, fixture, sampleYAML(t))
			seedRefs(t, fixture)

			privateParams := fmt.Sprintf(`{"url":%q}`, fixture.http)
			_, err := connectRefs(context.Background(), rawSyncRequest(t, syncState{}, privateParams), noProgress)
			if errorCode(err) != "auth_required" {
				t.Fatalf("private connect without credentials: %v", err)
			}

			authed := fmt.Sprintf(`{"url":%q,"username":%q,"password":%q}`, fixture.http, gittest.Username, gittest.Password)
			result, err := connectRefs(context.Background(), rawSyncRequest(t, syncState{}, authed), noProgress)
			if err != nil {
				t.Fatal(err)
			}
			data := result.Data.(map[string]any)
			branches := data["branches"].([]string)
			tags := data["tags"].([]string)
			if !slicesContain(branches, "main") || !slicesContain(branches, "feature") {
				t.Fatalf("branches: %#v", branches)
			}
			if !slicesContain(tags, "v-light") || !slicesContain(tags, "v-annotated") || slicesContain(tags, "v-annotated^{}") {
				t.Fatalf("tags: %#v", tags)
			}
			if data["default_branch"] != "main" || data["empty"] != false {
				t.Fatalf("default/empty: %#v", data)
			}

			if err := os.RemoveAll(fixture.repo); err != nil {
				t.Fatal(err)
			}
			fixture.repo = recreateBareFormat(t, fixture, format)
			result, err = connectRefs(context.Background(), rawSyncRequest(t, syncState{}, authed), noProgress)
			if err != nil {
				t.Fatal(err)
			}
			data = result.Data.(map[string]any)
			if data["empty"] != true || len(data["branches"].([]string)) != 0 || len(data["tags"].([]string)) != 0 {
				t.Fatalf("empty connect data: %#v", data)
			}

			publicRoot := t.TempDir()
			publicServer, err := gittest.Start(publicRoot, "127.0.0.1:0", "")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(publicServer.Close)
			publicRepo, err := gittest.CreateBareWithFormat(publicRoot, "public.git", format)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := gittest.CommitFile(publicRepo, "project.yaml", sampleYAML(t), "public"); err != nil {
				t.Fatal(err)
			}
			publicServer.SetRepoMode("public.git", "public401")
			publicURL := "http://" + publicServer.HTTPAddr + "/public.git"
			if _, err := connectRefs(context.Background(), rawSyncRequest(t, syncState{}, fmt.Sprintf(`{"url":%q}`, publicURL)), noProgress); err != nil {
				t.Fatalf("public connect prompted or failed: %v", err)
			}
		})
	}
}

func TestFilesListsNestedSymlinkAndTagWithoutTouchingBaseline(t *testing.T) {
	for _, format := range []string{"sha1", "sha256"} {
		t.Run(format, func(t *testing.T) {
			fixture := startGitFormat(t, format)
			commitFixtureFiles(t, fixture, "tree fixture", func(tmp string) {
				if err := os.MkdirAll(filepath.Join(tmp, "nested"), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(tmp, "nested", "project.yaml"), []byte(sampleYAML(t)), 0o644); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(tmp, "run.sh"), []byte("#!/bin/sh\n"), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink("nested/project.yaml", filepath.Join(tmp, "project-link")); err != nil {
					t.Fatal(err)
				}
			})
			if err := gittest.CreateRef(fixture.repo, "tag", "tree-tag"); err != nil {
				t.Fatal(err)
			}
			baseline := "0123456789abcdef0123456789abcdef01234567"
			params := fmt.Sprintf(`{"url":%q,"tag":"tree-tag","username":%q,"password":%q}`, fixture.http, gittest.Username, gittest.Password)
			result, err := listFiles(context.Background(), rawSyncRequest(t, syncState{Baseline: baseline}, params), noProgress)
			if err != nil {
				t.Fatal(err)
			}
			data := result.Data.(map[string]any)
			entries := data["files"].([]remoteFileEntry)
			byPath := map[string]bool{}
			for _, entry := range entries {
				byPath[entry.Path] = entry.Selectable
			}
			if byPath["nested/project.yaml"] != true || byPath["run.sh"] != true {
				t.Fatalf("selectable regular/executable files missing: %#v", entries)
			}
			if selectable, ok := byPath["project-link"]; !ok || selectable {
				t.Fatalf("symlink missing or selectable: %#v", entries)
			}
			if data["truncated"] != false {
				t.Fatalf("unexpected truncation: %#v", data)
			}
			if got := resultState(t, result).Baseline; got != baseline {
				t.Fatalf("files changed baseline: %q want %q", got, baseline)
			}
		})
	}
}

func TestPullFromLightweightAndAnnotatedTagsAndPushTagReadOnly(t *testing.T) {
	for _, format := range []string{"sha1", "sha256"} {
		t.Run(format, func(t *testing.T) {
			fixture := startGitFormat(t, format)
			yaml := sampleYAML(t)
			seedProject(t, fixture, yaml)
			if err := gittest.CreateRef(fixture.repo, "tag", "light"); err != nil {
				t.Fatal(err)
			}
			if err := gittest.CreateRef(fixture.repo, "annotated-tag", "annotated"); err != nil {
				t.Fatal(err)
			}
			changed := strings.Replace(yaml, "description:", "description: main moved ", 1)
			if _, err := gittest.CommitFile(fixture.repo, "plans/project.yaml", changed, "Move main"); err != nil {
				t.Fatal(err)
			}
			for _, tag := range []string{"light", "annotated"} {
				params := actionParams{URL: fixture.http, Tag: tag, Path: "plans/project.yaml", Username: gittest.Username, Password: gittest.Password}
				result, err := pull(context.Background(), syncRequest(t, "", syncState{}, params), noProgress)
				if err != nil {
					t.Fatalf("pull tag %s: %v", tag, err)
				}
				if result.YAML != yaml {
					t.Fatalf("pull tag %s did not read tagged content", tag)
				}
			}

			params := actionParams{URL: fixture.http, Tag: "light", Path: "plans/project.yaml", AuthorName: "Ada", AuthorEmail: "ada@example.com", Message: "write", Username: gittest.Username, Password: gittest.Password}
			_, err := push(context.Background(), syncRequest(t, yaml, syncState{}, params), noProgress)
			if errorCode(err) != "tag_read_only" {
				t.Fatalf("push with tag: %v", err)
			}
			content, err := gittest.ReadFile(fixture.repo, "plans/project.yaml")
			if err != nil {
				t.Fatal(err)
			}
			if string(content) != changed {
				t.Fatal("tag push contacted or altered the repository")
			}
		})
	}
}

func TestPublicReadRepositoryPushRequiresAndAcceptsWriteCredentials(t *testing.T) {
	for _, format := range []string{"sha1", "sha256"} {
		t.Run(format, func(t *testing.T) {
			for _, mode := range []string{"public401", "public403"} {
				t.Run(mode, func(t *testing.T) {
					fixture := startGitFormat(t, format)
					fixture.server.SetRepoMode("repo.git", mode)
					yaml := sampleYAML(t)
					seedProject(t, fixture, yaml)

					params := baseParams(fixture.http)
					params.Username = ""
					params.Password = ""
					pullResult, err := pull(context.Background(), syncRequest(t, "", syncState{}, params), noProgress)
					if err != nil {
						t.Fatalf("public pull prompted or failed in %s: %v", mode, err)
					}
					if pullResult.YAML != yaml {
						t.Fatal("public pull content differs")
					}

					local := strings.Replace(yaml, "description:", "description: public write ", 1)
					writeState := syncState{URL: fixture.http, Path: "plans/project.yaml", Baseline: blobHashForFormat(fixtureObjectFormat(format), []byte(yaml))}
					_, err = push(context.Background(), syncRequest(t, local, writeState, params), noProgress)
					if errorCode(err) != "auth_required" {
						t.Fatalf("unauthenticated public push in %s: %v", mode, err)
					}
					params.Username = gittest.Username
					params.Password = "wrong"
					_, err = push(context.Background(), syncRequest(t, local, writeState, params), noProgress)
					if errorCode(err) != "auth_required" {
						t.Fatalf("wrong-token public push in %s: %v", mode, err)
					}
					params.Password = gittest.Password
					if _, err := push(context.Background(), syncRequest(t, local, writeState, params), noProgress); err != nil {
						t.Fatalf("authenticated public push in %s: %v", mode, err)
					}
					content, err := gittest.ReadFile(fixture.repo, "plans/project.yaml")
					if err != nil {
						t.Fatal(err)
					}
					if string(content) != local {
						t.Fatal("authenticated public push content differs")
					}
				})
			}
		})
	}
}

func TestSHA256HTTPConnectFilesPullAndPush(t *testing.T) {
	fixture := startGit(t)
	repo, err := gittest.CreateBareWithFormat(fixture.root, "sha256.git", "sha256")
	if err != nil {
		t.Fatal(err)
	}
	yaml := sampleYAML(t)
	if _, err := gittest.CommitFile(repo, "plans/project.yaml", yaml, "Initial SHA-256 project"); err != nil {
		t.Fatal(err)
	}
	url := "http://" + fixture.server.HTTPAddr + "/sha256.git"
	params := baseParams(url)
	connectResult, err := connectRefs(context.Background(), syncRequest(t, "", syncState{}, params), noProgress)
	if err != nil {
		t.Fatalf("sha256 connect: %v", err)
	}
	connectData := connectResult.Data.(map[string]any)
	if connectData["default_branch"] != "main" || len(connectData["branches"].([]string)) != 1 {
		t.Fatalf("sha256 connect refs: %#v", connectData)
	}
	filesResult, err := listFiles(context.Background(), syncRequest(t, "", syncState{}, params), noProgress)
	if err != nil {
		t.Fatalf("sha256 files: %v", err)
	}
	files := filesResult.Data.(map[string]any)["files"].([]remoteFileEntry)
	if len(files) != 1 || files[0].Path != "plans/project.yaml" || !files[0].Selectable {
		t.Fatalf("sha256 files: %#v", files)
	}
	pullResult, err := pull(context.Background(), syncRequest(t, "", syncState{}, params), noProgress)
	if err != nil {
		t.Fatalf("sha256 pull: %v", err)
	}
	if pullResult.YAML != yaml || len(pullResult.Data.(map[string]any)["blob"].(string)) != 64 || len(pullResult.Data.(map[string]any)["commit"].(string)) != 64 {
		t.Fatalf("sha256 pull result: %#v", pullResult.Data)
	}

	local := strings.Replace(yaml, "description:", "description: sha256 pushed ", 1)
	pushState := resultState(t, pullResult)
	pushState.Baseline = pullResult.Data.(map[string]any)["blob"].(string)
	pushParams := params
	pushParams.Message = "Update SHA-256 project"
	pushResult, err := push(context.Background(), syncRequest(t, local, pushState, pushParams), noProgress)
	if err != nil {
		t.Fatalf("sha256 push: %v", err)
	}
	baseline := resultState(t, pushResult).Baseline
	want := blobHashForFormat(formatcfg.SHA256, []byte(local))
	if baseline != want || len(baseline) != 64 {
		t.Fatalf("sha256 baseline %q want %q", baseline, want)
	}
	content, err := gittest.ReadFile(repo, "plans/project.yaml")
	if err != nil {
		t.Fatal(err)
	}
	if string(content) != local {
		t.Fatal("sha256 pushed content differs")
	}
}

func trustedSSH(t *testing.T, url string, key string) (actionParams, syncState) {
	t.Helper()
	state := syncState{Key: key}
	params := baseParams(url)
	params.Username = ""
	params.Password = ""
	_, err := connectRefs(context.Background(), syncRequest(t, "", state, params), noProgress)
	var unknown *pluginsdk.Error
	if !errors.As(err, &unknown) || unknown.Code != "unknown_host" {
		t.Fatalf("initial ssh trust: %v", err)
	}
	data := unknown.Data.(map[string]string)
	params.AcceptedHost = data["host"]
	params.AcceptedFingerprint = data["fingerprint"]
	connected, err := connectRefs(context.Background(), syncRequest(t, "", state, params), noProgress)
	if err != nil {
		t.Fatalf("trusted ssh connect: %v", err)
	}
	return params, resultState(t, connected)
}

func TestSHA256SSHConnectPullAndPush(t *testing.T) {
	fixture := startGit(t)
	repo, err := gittest.CreateBareWithFormat(fixture.root, "sha256ssh.git", "sha256")
	if err != nil {
		t.Fatal(err)
	}
	yaml := sampleYAML(t)
	if _, err := gittest.CommitFile(repo, "plans/project.yaml", yaml, "Initial SHA-256 SSH project"); err != nil {
		t.Fatal(err)
	}
	url := "ssh://git@" + fixture.server.SSHAddr + "/sha256ssh.git"
	params, trusted := trustedSSH(t, url, sshKey(t, ""))
	pullResult, err := pull(context.Background(), syncRequest(t, "", trusted, params), noProgress)
	if err != nil {
		t.Fatalf("sha256 ssh pull: %v", err)
	}
	if pullResult.YAML != yaml {
		t.Fatal("sha256 ssh pull content differs")
	}

	local := strings.Replace(yaml, "description:", "description: sha256 ssh ", 1)
	pushState := trusted
	pushState.Baseline = pullResult.Data.(map[string]any)["blob"].(string)
	pushParams := params
	pushParams.Message = "Update SHA-256 over SSH"
	pushResult, err := push(context.Background(), syncRequest(t, local, pushState, pushParams), noProgress)
	if err != nil {
		t.Fatalf("sha256 ssh push: %v", err)
	}
	if baseline := resultState(t, pushResult).Baseline; baseline != blobHashForFormat(formatcfg.SHA256, []byte(local)) || len(baseline) != 64 {
		t.Fatalf("sha256 ssh baseline %q", baseline)
	}
	content, err := gittest.ReadFile(repo, "plans/project.yaml")
	if err != nil {
		t.Fatal(err)
	}
	if string(content) != local {
		t.Fatal("sha256 ssh pushed content differs")
	}
}

func TestSHA256EmptyRepositoryFirstPushHTTPAndSSH(t *testing.T) {
	for _, transportKind := range []string{"http", "ssh"} {
		t.Run(transportKind, func(t *testing.T) {
			fixture := startGitFormat(t, "sha256")
			yaml := sampleYAML(t)
			var params actionParams
			var state syncState
			if transportKind == "ssh" {
				params, state = trustedSSH(t, fixture.ssh, sshKey(t, ""))
			} else {
				params = baseParams(fixture.http)
			}
			params.Path = "plans/project.yaml"
			result, err := push(context.Background(), syncRequest(t, yaml, state, params), noProgress)
			if err != nil {
				t.Fatalf("sha256 empty first push: %v", err)
			}
			baseline := resultState(t, result).Baseline
			if want := blobHashForFormat(formatcfg.SHA256, []byte(yaml)); baseline != want || len(baseline) != 64 {
				t.Fatalf("sha256 empty baseline %q want %q", baseline, want)
			}
			content, err := gittest.ReadFile(fixture.repo, "plans/project.yaml")
			if err != nil {
				t.Fatal(err)
			}
			if string(content) != yaml {
				t.Fatal("sha256 empty first push content differs")
			}
		})
	}
}

func TestAcceptValidatesBothObjectIDLengths(t *testing.T) {
	valid64 := strings.Repeat("a", 64)
	if !validBlobID(valid64) {
		t.Fatal("accept validation does not accept a SHA-256 hex object id")
	}
	valid40 := strings.Repeat("1", 40)
	if !validBlobID(valid40) {
		t.Fatal("accept validation does not accept a SHA-1 hex object id")
	}
	for _, invalid := range []string{"", strings.Repeat("a", 39), strings.Repeat("a", 41), strings.Repeat("a", 63), strings.Repeat("g", 64)} {
		if validBlobID(invalid) {
			t.Fatalf("invalid object id accepted: %q", invalid)
		}
	}
}

func TestUnclassifiedProtocolErrorIsTruncatedAndCoded(t *testing.T) {
	longDetail := "pkt-line 1: no space after hash (" + strings.Repeat("0123456789abcdef capabilities", 30) + ")"
	err := classifyGitError(errors.New(longDetail), false)
	if errorCode(err) != "protocol_error" {
		t.Fatalf("unclassified protocol error: %v", err)
	}
	if strings.Contains(err.Error(), "capabilities capabilities capabilities capabilities capabilities") || len(err.Error()) > 270 {
		t.Fatalf("protocol detail was not bounded: %q", err.Error())
	}
	if !strings.Contains(err.Error(), "unexpected protocol response") {
		t.Fatalf("protocol error is not readable: %q", err.Error())
	}
}

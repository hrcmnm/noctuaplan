package plugins

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"time"
)

const (
	DefaultBackendTimeout = 10 * time.Minute
	maxEventLine          = 12 << 20
	maxStderrTail         = 64 << 10
)

type BackendProject struct {
	Slug string `json:"slug"`
	YAML string `json:"yaml"`
}

type backendInput struct {
	APIVersion int             `json:"api_version"`
	Action     string          `json:"action"`
	Params     json.RawMessage `json:"params"`
	Project    *BackendProject `json:"project"`
	State      json.RawMessage `json:"state,omitempty"`
}

type Event struct {
	Type    string          `json:"type"`
	Message string          `json:"message,omitempty"`
	Percent *int            `json:"percent,omitempty"`
	YAML    string          `json:"yaml,omitempty"`
	Data    json.RawMessage `json:"data,omitempty"`
	Code    string          `json:"code,omitempty"`
	State   json.RawMessage `json:"state,omitempty"`
}

type Failure struct {
	Message    string
	StderrTail string
}

func (f *Failure) Error() string { return f.Message }

type Runner struct {
	Timeout time.Duration
	// State is decrypted vault state for this one action run.
	State json.RawMessage
}

func backendEnv() []string {
	env := []string{"PATH=" + os.Getenv("PATH"), "HOME=/tmp"}
	for _, key := range []string{"TMPDIR", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy", "SSL_CERT_FILE", "SSL_CERT_DIR"} {
		if value, ok := os.LookupEnv(key); ok {
			env = append(env, key+"="+value)
		}
	}
	return env
}

func writeInput(stdin io.WriteCloser, action string, params json.RawMessage, project *BackendProject, state json.RawMessage) {
	_ = json.NewEncoder(stdin).Encode(backendInput{APIVersion: 1, Action: action, Params: params, Project: project, State: state})
	_ = stdin.Close()
}

func validEvent(event Event) bool {
	if event.Type != "progress" && event.Type != "result" && event.Type != "error" {
		return false
	}
	if event.Type == "progress" {
		return event.Message != "" && event.YAML == "" && len(event.Data) == 0
	}
	if event.Type == "error" {
		return event.Message != "" && event.Percent == nil && event.YAML == ""
	}
	return event.Percent == nil
}

type stderrTailWriter struct {
	mu   sync.Mutex
	tail []byte
}

func (w *stderrTailWriter) Write(data []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.tail = append(w.tail, data...)
	if len(w.tail) > maxStderrTail {
		w.tail = w.tail[len(w.tail)-maxStderrTail:]
	}
	return len(data), nil
}

func (w *stderrTailWriter) String() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return string(w.tail)
}

// RunBackend starts one backend process, streams its events through emit and
// waits for it. Exactly one terminal result/error event is a successful
// protocol exchange; protocol and process failures are reported as Failure.
func (r Runner) RunBackend(ctx context.Context, dir, id, action string, params json.RawMessage, project *BackendProject, emit func(Event) error) error {
	plugin, err := Load(dir, id)
	if err != nil {
		return &Failure{Message: "unknown plugin"}
	}
	manifest := plugin.Manifest()
	backend := manifest.Backend
	plugin.Close()
	if backend == "" {
		return &Failure{Message: "plugin has no backend"}
	}
	if len(params) == 0 || string(params) == "null" {
		params = json.RawMessage(`{}`)
	}
	timeout := r.Timeout
	if timeout == 0 {
		timeout = DefaultBackendTimeout
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	pluginDir, err := filepath.Abs(filepath.Join(dir, id))
	if err != nil {
		return &Failure{Message: "could not locate the plugin backend"}
	}
	execPath, err := filepath.Abs(filepath.Join(pluginDir, backend))
	if err != nil {
		return &Failure{Message: "could not locate the plugin backend"}
	}
	cmd := exec.Command(execPath)
	cmd.Dir = pluginDir
	cmd.Env = backendEnv()
	cmd.WaitDelay = 5 * time.Second
	setProcessGroup(cmd)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return &Failure{Message: "could not start the plugin backend"}
	}
	stdoutReader, stdoutWriter := io.Pipe()
	stderrTail := &stderrTailWriter{}
	cmd.Stdout = stdoutWriter
	cmd.Stderr = stderrTail
	if err := cmd.Start(); err != nil {
		_ = stdoutReader.Close()
		_ = stdoutWriter.Close()
		return &Failure{Message: "could not start the plugin backend: " + err.Error()}
	}
	go writeInput(stdin, action, params, project, r.State)

	wait := make(chan error, 1)
	go func() {
		err := cmd.Wait()
		_ = stdoutWriter.Close()
		wait <- err
	}()

	killed := false
	var killMu sync.Mutex
	kill := func() {
		killMu.Lock()
		defer killMu.Unlock()
		if !killed {
			killed = true
			killProcessGroup(cmd)
		}
	}
	watchDone := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			kill()
		case <-watchDone:
		}
	}()

	terminal := 0
	terminalType := ""
	fatal := ""
	emitFailure := error(nil)
	emitEvent := func(event Event) {
		if emit != nil && emitFailure == nil {
			emitFailure = emit(event)
			if emitFailure != nil {
				kill()
			}
		}
	}

	scanner := bufio.NewScanner(stdoutReader)
	scanner.Buffer(make([]byte, 64<<10), maxEventLine+1)
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			if fatal == "" {
				fatal = "the plugin backend wrote an empty event line"
				kill()
			}
			continue
		}
		if fatal != "" || emitFailure != nil {
			continue
		}
		var event Event
		if json.Unmarshal(line, &event) != nil || !validEvent(event) {
			fatal = "the plugin backend wrote a non-JSON or unknown event line"
			kill()
			continue
		}
		if event.Type != "progress" {
			terminal++
			terminalType = event.Type
			if terminal > 1 {
				fatal = "the plugin backend wrote more than one terminal event"
				kill()
				continue
			}
		}
		emitEvent(event)
	}
	if scanErr := scanner.Err(); scanErr != nil {
		if fatal == "" {
			fatal = "the plugin backend wrote an event line over 12 MiB or stdout could not be read"
		}
		kill()
		// Scanner stops consuming an overlong line. Keep draining while the
		// killed process exits so the stdout copier and Wait cannot deadlock.
		_, _ = io.Copy(io.Discard, stdoutReader)
	}
	waitErr := <-wait
	close(watchDone)
	stderr := stderrTail.String()
	if emitFailure != nil {
		return &Failure{Message: "could not stream the plugin response: " + emitFailure.Error(), StderrTail: stderr}
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) || errors.Is(ctx.Err(), context.Canceled) {
		message := "the plugin backend run was canceled"
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			message = fmt.Sprintf("the plugin backend timed out after %s", timeout)
		}
		emitEvent(Event{Type: "error", Message: message})
		return &Failure{Message: message, StderrTail: stderr}
	}
	if fatal != "" {
		emitEvent(Event{Type: "error", Message: fatal})
		return &Failure{Message: fatal, StderrTail: stderr}
	}
	if terminal != 1 {
		message := "the plugin backend exited without exactly one result or error event"
		if waitErr != nil {
			message = "the plugin backend exited unsuccessfully without a result or error event"
		}
		emitEvent(Event{Type: "error", Message: message})
		return &Failure{Message: message, StderrTail: stderr}
	}
	if waitErr != nil && terminalType != "error" {
		message := "the plugin backend exited unsuccessfully after its terminal event"
		emitEvent(Event{Type: "error", Message: message})
		return &Failure{Message: message, StderrTail: stderr}
	}
	if terminalType == "error" {
		return &Failure{Message: "the plugin backend reported an error", StderrTail: stderr}
	}
	return nil
}

package plugins

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestHelperProcess(t *testing.T) {
	if len(os.Args) < 3 || os.Args[len(os.Args)-2] != "-test.run=TestHelperProcess" && os.Args[len(os.Args)-1] != "-test.run=TestHelperProcess" {
		return
	}
	var input struct {
		Action  string          `json:"action"`
		Params  json.RawMessage `json:"params"`
		Project *BackendProject `json:"project"`
	}
	if err := json.NewDecoder(os.Stdin).Decode(&input); err != nil {
		os.Exit(2)
	}
	emit := func(event string) {
		os.Stdout.WriteString(event + "\n")
		os.Stdout.Sync()
	}
	switch input.Action {
	case "success":
		emit(`{"type":"progress","message":"half","percent":50}`)
		os.Stdout.WriteString(`{"type":"result","message":"done","yaml":"yaml","data":{"action":`)
		data, _ := json.Marshal(input.Action)
		os.Stdout.Write(data)
		os.Stdout.WriteString(`,"params":`)
		os.Stdout.Write(input.Params)
		if input.Project != nil {
			project, _ := json.Marshal(input.Project)
			os.Stdout.WriteString(`,"project":`)
			os.Stdout.Write(project)
		}
		os.Stdout.WriteString("}}\n")
	case "failure":
		emit(`{"type":"error","message":"backend says no"}`)
	case "crash":
		os.Exit(2)
	case "garbage":
		emit(`not json`)
	case "large":
		data, _ := json.Marshal(map[string]string{"type": "result", "yaml": strings.Repeat("x", 4<<20)})
		os.Stdout.Write(data)
		os.Stdout.WriteString("\n")
	case "chatter":
		for {
			emit(`{"type":"progress","message":"working","percent":1}`)
		}
	case "twice":
		emit(`{"type":"result","message":"one"}`)
		emit(`{"type":"result","message":"two"}`)
	case "sleep":
		time.Sleep(2 * time.Minute)
		emit(`{"type":"result","message":"late"}`)
	}
	os.Exit(0)
}

func installRunnerPlugin(t *testing.T) string {
	t.Helper()
	base := t.TempDir()
	writePlugin(t, base, "runny", strings.Replace(valid("runny"), `"entry":"index.html"`, `"entry":"index.html","backend":"backend"`, 1))
	exe, err := filepath.Abs(os.Args[0])
	if err != nil {
		t.Fatal(err)
	}
	script := "#!/bin/sh\nexec " + exe + " -test.run=TestHelperProcess --\n"
	if err := os.WriteFile(filepath.Join(base, "runny", "backend"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return base
}

func collect(ctx context.Context, dir, action string, params json.RawMessage, project *BackendProject, timeout time.Duration) ([]Event, error) {
	var events []Event
	runner := Runner{Timeout: timeout}
	err := runner.RunBackend(ctx, dir, "runny", action, params, project, func(event Event) error {
		events = append(events, event)
		return nil
	})
	return events, err
}

func TestBackendSuccessProgressInputAndEnv(t *testing.T) {
	dir := installRunnerPlugin(t)
	events, err := collect(context.Background(), dir, "success", json.RawMessage(`{"x":1}`), &BackendProject{Slug: "demo", YAML: "yaml"}, 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 || events[0].Type != "progress" || events[0].Percent == nil || *events[0].Percent != 50 {
		t.Fatalf("events: %#v", events)
	}
	last := events[1]
	if last.Type != "result" || last.YAML != "yaml" || last.Message != "done" {
		t.Fatalf("terminal: %#v", last)
	}
	var data struct {
		Action  string          `json:"action"`
		Params  map[string]int  `json:"params"`
		Project *BackendProject `json:"project"`
	}
	if err := json.Unmarshal(last.Data, &data); err != nil {
		t.Fatal(err)
	}
	if data.Action != "success" || data.Params["x"] != 1 || data.Project == nil || data.Project.Slug != "demo" {
		t.Fatalf("input not delivered: %s", last.Data)
	}
}

func TestBackendErrorCrashGarbageAndDuplicate(t *testing.T) {
	dir := installRunnerPlugin(t)
	for _, tt := range []struct {
		action string
		want   string
	}{
		{"failure", "backend says no"},
		{"crash", "exited unsuccessfully"},
		{"garbage", "non-JSON or unknown"},
		{"twice", "more than one terminal"},
	} {
		t.Run(tt.action, func(t *testing.T) {
			events, err := collect(context.Background(), dir, tt.action, nil, nil, 5*time.Second)
			if err == nil {
				t.Fatalf("action %s unexpectedly succeeded", tt.action)
			}
			last := events[len(events)-1]
			if last.Type != "error" || !strings.Contains(last.Message, tt.want) {
				t.Fatalf("events %#v, want %q", events, tt.want)
			}
		})
	}
}

func TestBackendTimeoutAndCancel(t *testing.T) {
	dir := installRunnerPlugin(t)
	started := time.Now()
	events, err := collect(context.Background(), dir, "sleep", nil, nil, 50*time.Millisecond)
	if err == nil || len(events) == 0 || events[len(events)-1].Type != "error" || !strings.Contains(events[len(events)-1].Message, "timed out") {
		t.Fatalf("timeout: %#v %v", events, err)
	}
	if time.Since(started) > 2*time.Second {
		t.Fatal("timeout did not kill the process promptly")
	}

	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		time.Sleep(50 * time.Millisecond)
		cancel()
	}()
	events, err = collect(ctx, dir, "sleep", nil, nil, 10*time.Second)
	if err == nil || len(events) == 0 || events[len(events)-1].Type != "error" || !strings.Contains(events[len(events)-1].Message, "canceled") {
		t.Fatalf("cancel: %#v %v", events, err)
	}
}

func TestBackendRunsWithRelativePluginDir(t *testing.T) {
	dir := installRunnerPlugin(t)
	t.Chdir(dir)
	events, err := collect(context.Background(), ".", "success", json.RawMessage(`{"x":1}`), nil, 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) == 0 || events[len(events)-1].Type != "result" {
		t.Fatalf("events: %#v", events)
	}
}

func TestBackendLargeResultFollowedByExit(t *testing.T) {
	dir := installRunnerPlugin(t)
	events, err := collect(context.Background(), dir, "large", nil, nil, 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 1 || len(events[0].YAML) != 4<<20 {
		t.Fatalf("events: len=%d yaml=%d err=%v", len(events), len(events[0].YAML), err)
	}
}

func TestBackendEmitFailureKillsAndDrains(t *testing.T) {
	dir := installRunnerPlugin(t)
	clientGone := errors.New("client gone")
	started := time.Now()
	runner := Runner{Timeout: 5 * time.Second}
	err := runner.RunBackend(context.Background(), dir, "runny", "chatter", nil, nil, func(Event) error {
		return clientGone
	})
	if err == nil || !strings.Contains(err.Error(), "could not stream") {
		t.Fatalf("err: %v", err)
	}
	if time.Since(started) > 2*time.Second {
		t.Fatal("emit failure did not stop the backend promptly")
	}
}

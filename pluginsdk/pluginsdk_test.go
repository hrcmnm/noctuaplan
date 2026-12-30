package pluginsdk

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func lines(t *testing.T, output string) []map[string]any {
	t.Helper()
	var events []map[string]any
	for _, line := range strings.Split(strings.TrimSpace(output), "\n") {
		var event map[string]any
		if err := json.Unmarshal([]byte(line), &event); err != nil {
			t.Fatal(err)
		}
		events = append(events, event)
	}
	return events
}

func TestRunSuccessProgressAndInput(t *testing.T) {
	var out bytes.Buffer
	input := `{"api_version":1,"action":"sync","params":{"x":1},"project":{"slug":"demo","yaml":"yaml"}}` + "\n"
	runIO(context.Background(), strings.NewReader(input), &out, map[string]Handler{
		"sync": func(_ context.Context, request Request, progress func(string, int)) (Result, error) {
			if request.Action != "sync" || string(request.Params) != `{"x":1}` || request.Project == nil || request.Project.Slug != "demo" {
				t.Fatalf("request: %#v", request)
			}
			progress("half", 50)
			return Result{YAML: "next", Data: map[string]int{"n": 1}, Message: "done"}, nil
		},
	})
	events := lines(t, out.String())
	if len(events) != 2 || events[0]["type"] != "progress" || events[0]["percent"] != 50.0 || events[1]["type"] != "result" || events[1]["yaml"] != "next" || events[1]["message"] != "done" {
		t.Fatalf("%s", out.String())
	}
}

func TestRunUnknownActionAndHandlerError(t *testing.T) {
	for _, tt := range []struct {
		input string
		want  string
	}{
		{`{"api_version":1,"action":"missing","params":{}}` + "\n", `unknown action "missing"`},
		{`{"api_version":1,"action":"fail","params":{}}` + "\n", "nope"},
		{`bad` + "\n", "invalid NoctuaPlan backend request"},
	} {
		var out bytes.Buffer
		runIO(context.Background(), strings.NewReader(tt.input), &out, map[string]Handler{
			"fail": func(context.Context, Request, func(string, int)) (Result, error) { return Result{}, errors.New("nope") },
		})
		events := lines(t, out.String())
		if len(events) != 1 || events[0]["type"] != "error" || events[0]["message"] != tt.want {
			t.Fatalf("%q: %s, want %q", tt.input, out.String(), tt.want)
		}
	}
}

func TestRunStateAndCodedErrors(t *testing.T) {
	var out bytes.Buffer
	input := `{"api_version":1,"action":"fail","params":{},"state":{"secret":"value"}}` + "\n"
	runIO(context.Background(), strings.NewReader(input), &out, map[string]Handler{
		"fail": func(_ context.Context, request Request, _ func(string, int)) (Result, error) {
			if string(request.State) != `{"secret":"value"}` {
				t.Fatalf("state %s", request.State)
			}
			return Result{State: map[string]string{"updated": "state"}}, &Error{Code: "conflict", Message: "coded failure", Data: map[string]string{"detail": "x"}}
		},
	})
	events := lines(t, out.String())
	if len(events) != 1 || events[0]["type"] != "error" || events[0]["code"] != "conflict" || events[0]["message"] != "coded failure" {
		t.Fatalf("%s", out.String())
	}
	data, ok := events[0]["data"].(map[string]any)
	if !ok || data["detail"] != "x" {
		t.Fatalf("coded data %s", out.String())
	}
	state, ok := events[0]["state"].(map[string]any)
	if !ok || state["updated"] != "state" {
		t.Fatalf("error state %s", out.String())
	}
}

func TestRunResultState(t *testing.T) {
	var out bytes.Buffer
	input := `{"api_version":1,"action":"ok","params":{}}` + "\n"
	runIO(context.Background(), strings.NewReader(input), &out, map[string]Handler{
		"ok": func(context.Context, Request, func(string, int)) (Result, error) {
			return Result{State: map[string]bool{"saved": true}}, nil
		},
	})
	events := lines(t, out.String())
	state, ok := events[0]["state"].(map[string]any)
	if len(events) != 1 || !ok || state["saved"] != true {
		t.Fatalf("%s", out.String())
	}
}

func TestEncodeNormalizes(t *testing.T) {
	doc := modelNew()
	data, err := Encode(doc)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(data, []byte("schema_version: 1")) {
		t.Fatalf("%s", data)
	}
}

func modelNew() *Document {
	return &Document{
		SchemaVersion: 1,
		Project: Project{
			Name: "Demo", StartDate: "2027-01-04", Currency: "€",
			Calendar: Calendar{Workdays: []string{"mon", "tue", "wed", "thu", "fri"}},
		},
		Tasks: []Task{{ID: "a", Name: "A", Status: "not_started", Duration: intPtr(1)}},
	}
}

func intPtr(v int) *int { return &v }

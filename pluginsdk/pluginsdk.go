// Package pluginsdk is the public SDK for NoctuaPlan plugin backends.
package pluginsdk

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"

	"noctuaplan/internal/model"
)

type Document = model.Document
type Project = model.Project
type Calendar = model.Calendar
type Holiday = model.Holiday
type Column = model.Column
type Task = model.Task
type Dependency = model.Dependency

var Statuses = model.Statuses

func Decode(data []byte) (*Document, error) {
	return model.Decode(data)
}

// Encode validates and normalizes doc before producing NoctuaPlan's canonical YAML.
func Encode(doc *Document) ([]byte, error) {
	if err := doc.Normalize(); err != nil {
		return nil, err
	}
	return model.Encode(doc)
}

type ProjectSnapshot struct {
	Slug string `json:"slug"`
	YAML string `json:"yaml"`
}

type Request struct {
	Action  string
	Params  json.RawMessage
	Project *ProjectSnapshot
	State   json.RawMessage
}

type Result struct {
	YAML    string
	Data    any
	Message string
	State   any
}

// Error is a backend failure with a machine-readable code and optional
// structured data for the plugin UI. Message remains the readable text.
type Error struct {
	Code    string
	Message string
	Data    any
}

func (e *Error) Error() string { return e.Message }

type Handler func(ctx context.Context, request Request, progress func(message string, percent int)) (Result, error)

type input struct {
	APIVersion int              `json:"api_version"`
	Action     string           `json:"action"`
	Params     json.RawMessage  `json:"params"`
	Project    *ProjectSnapshot `json:"project"`
	State      json.RawMessage  `json:"state,omitempty"`
}

type event struct {
	Type    string `json:"type"`
	Message string `json:"message,omitempty"`
	Percent *int   `json:"percent,omitempty"`
	YAML    string `json:"yaml,omitempty"`
	Data    any    `json:"data,omitempty"`
	Code    string `json:"code,omitempty"`
	State   any    `json:"state,omitempty"`
}

func writeEvent(w io.Writer, value event) {
	_ = json.NewEncoder(w).Encode(value)
}

func runIO(ctx context.Context, stdin io.Reader, stdout io.Writer, handlers map[string]Handler) {
	var in input
	if err := json.NewDecoder(stdin).Decode(&in); err != nil || in.APIVersion != 1 {
		writeEvent(stdout, event{Type: "error", Message: "invalid NoctuaPlan backend request"})
		return
	}
	handler := handlers[in.Action]
	if handler == nil {
		writeEvent(stdout, event{Type: "error", Message: "unknown action " + fmt.Sprintf("%q", in.Action)})
		return
	}
	progress := func(message string, percent int) {
		writeEvent(stdout, event{Type: "progress", Message: message, Percent: &percent})
	}
	result, err := handler(ctx, Request{Action: in.Action, Params: in.Params, Project: in.Project, State: in.State}, progress)
	if err != nil {
		out := event{Type: "error", Message: err.Error(), State: result.State}
		var coded *Error
		if errors.As(err, &coded) {
			out.Code = coded.Code
			out.Data = coded.Data
		}
		writeEvent(stdout, out)
		return
	}
	writeEvent(stdout, event{Type: "result", YAML: result.YAML, Data: result.Data, Message: result.Message, State: result.State})
}

// Run dispatches exactly one backend action. Plugin backends must write no
// other output to stdout; all user-visible protocol events are emitted here.
func Run(handlers map[string]Handler) {
	runIO(context.Background(), os.Stdin, os.Stdout, handlers)
}

var ErrMissingProject = errors.New("NoctuaPlan did not provide project YAML")

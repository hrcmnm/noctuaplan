// Package model defines the NoctuaPlan project file format (schema version 1),
// its validation rules and its deterministic YAML/JSON serialization.
package model

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"

	"go.yaml.in/yaml/v3"
)

const SchemaVersion = 1

const header = "# NoctuaPlan project file. Format: docs/file-format.md\n"

type Document struct {
	SchemaVersion int     `yaml:"schema_version" json:"schema_version"`
	Project       Project `yaml:"project" json:"project"`
	Tasks         []Task  `yaml:"tasks" json:"tasks"`
}

type Project struct {
	Name        string   `yaml:"name" json:"name"`
	Description string   `yaml:"description,omitempty" json:"description,omitempty"`
	StartDate   string   `yaml:"start_date" json:"start_date"`
	Currency    string   `yaml:"currency" json:"currency"`
	Calendar    Calendar `yaml:"calendar" json:"calendar"`
	Columns     []Column `yaml:"columns,omitempty" json:"columns,omitempty"`
}

type Calendar struct {
	Workdays []string  `yaml:"workdays,flow" json:"workdays"`
	Holidays []Holiday `yaml:"holidays,omitempty" json:"holidays,omitempty"`
}

type Holiday struct {
	Date string `yaml:"date" json:"date"`
	Name string `yaml:"name,omitempty" json:"name,omitempty"`
}

type Column struct {
	ID      string   `yaml:"id" json:"id"`
	Name    string   `yaml:"name" json:"name"`
	Type    string   `yaml:"type" json:"type"`
	Options []string `yaml:"options,omitempty,flow" json:"options,omitempty"`
}

// Task is one row. Rows are stored flat, in outline (pre-order) sequence.
type Task struct {
	ID                 string         `yaml:"id" json:"id"`
	ParentID           string         `yaml:"parent_id,omitempty" json:"parent_id,omitempty"`
	Name               string         `yaml:"name" json:"name"`
	Status             string         `yaml:"status" json:"status"`
	Assignee           string         `yaml:"assignee,omitempty" json:"assignee,omitempty"`
	Duration           *int           `yaml:"duration,omitempty" json:"duration,omitempty"`
	StartNoEarlierThan string         `yaml:"start_no_earlier_than,omitempty" json:"start_no_earlier_than,omitempty"`
	Start              string         `yaml:"start,omitempty" json:"start,omitempty"`
	End                string         `yaml:"end,omitempty" json:"end,omitempty"`
	PercentComplete    int            `yaml:"percent_complete,omitempty" json:"percent_complete,omitempty"`
	Cost               float64        `yaml:"est_cost,omitempty" json:"est_cost,omitempty"`
	Hours              float64        `yaml:"est_hours,omitempty" json:"est_hours,omitempty"`
	BaselineStart      string         `yaml:"baseline_start,omitempty" json:"baseline_start,omitempty"`
	BaselineEnd        string         `yaml:"baseline_end,omitempty" json:"baseline_end,omitempty"`
	Predecessors       []Dependency   `yaml:"predecessors,omitempty" json:"predecessors,omitempty"`
	Notes              string         `yaml:"notes,omitempty" json:"notes,omitempty"`
	Custom             map[string]any `yaml:"custom,omitempty" json:"custom,omitempty"`
}

type Dependency struct {
	ID   string `yaml:"id" json:"id"`
	Type string `yaml:"type" json:"type"`
	Lag  int    `yaml:"lag,omitempty" json:"lag,omitempty"`
}

var (
	Weekdays    = []string{"mon", "tue", "wed", "thu", "fri", "sat", "sun"}
	Statuses    = []string{"not_started", "in_progress", "blocked", "in_review", "complete"}
	depTypes    = []string{"FS", "SS", "FF", "SF"}
	columnTypes = []string{"text", "number", "dropdown", "checkbox", "date"}
	idPattern   = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
)

// New returns an empty project starting on the given day.
func New(name string, start time.Time) *Document {
	return &Document{
		SchemaVersion: SchemaVersion,
		Project: Project{
			Name:      name,
			StartDate: start.Format(time.DateOnly),
			Currency:  "€",
			Calendar:  Calendar{Workdays: slices.Clone(Weekdays[:5])},
		},
		Tasks: []Task{},
	}
}

// Decode parses YAML or JSON (a YAML subset), rejecting unknown keys so that
// nothing a user typed is silently dropped on the next save.
func Decode(data []byte) (*Document, error) {
	dec := yaml.NewDecoder(bytes.NewReader(data))
	dec.KnownFields(true)
	var doc Document
	if err := dec.Decode(&doc); err != nil {
		if errors.Is(err, io.EOF) {
			return nil, errors.New("file is empty")
		}
		return nil, err
	}
	if err := dec.Decode(new(yaml.Node)); !errors.Is(err, io.EOF) {
		return nil, errors.New("file must contain exactly one document")
	}
	if err := doc.Normalize(); err != nil {
		return nil, err
	}
	return &doc, nil
}

// Encode produces the canonical YAML form. The document must be normalized.
func Encode(doc *Document) ([]byte, error) {
	buf := bytes.NewBufferString(header)
	enc := yaml.NewEncoder(buf)
	enc.SetIndent(2)
	if err := enc.Encode(doc); err != nil {
		return nil, err
	}
	if err := enc.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// EncodeJSON produces the indented JSON archive form.
func EncodeJSON(doc *Document) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	err := enc.Encode(doc)
	return buf.Bytes(), err
}

func validDate(s string) bool {
	t, err := time.Parse(time.DateOnly, s)
	return err == nil && t.Year() >= 1990 && t.Year() <= 2200
}

func normalizeText(s string) string { return strings.ReplaceAll(s, "\r\n", "\n") }

// Normalize validates the document and puts it into canonical form: rows in
// outline order, derived fields removed from summary rows.
func (d *Document) Normalize() error {
	if d.SchemaVersion != SchemaVersion {
		return fmt.Errorf("unsupported schema_version %d (this build reads %d)", d.SchemaVersion, SchemaVersion)
	}
	p := &d.Project
	if strings.TrimSpace(p.Name) == "" {
		return errors.New("project.name is required")
	}
	if !validDate(p.StartDate) {
		return fmt.Errorf("project.start_date %q is not a YYYY-MM-DD date", p.StartDate)
	}
	p.Description = normalizeText(p.Description)
	if err := p.Calendar.normalize(); err != nil {
		return err
	}
	columns := map[string]Column{}
	for _, c := range p.Columns {
		if _, dup := columns[c.ID]; dup || !idPattern.MatchString(c.ID) {
			return fmt.Errorf("custom column id %q is invalid or duplicated", c.ID)
		}
		if !slices.Contains(columnTypes, c.Type) {
			return fmt.Errorf("custom column %q has unknown type %q", c.ID, c.Type)
		}
		columns[c.ID] = c
	}
	return d.normalizeTasks(columns)
}

func (c *Calendar) normalize() error {
	for _, w := range c.Workdays {
		if !slices.Contains(Weekdays, w) {
			return fmt.Errorf("calendar.workdays: unknown day %q", w)
		}
	}
	c.Workdays = slices.DeleteFunc(slices.Clone(Weekdays), func(w string) bool { return !slices.Contains(c.Workdays, w) })
	if len(c.Workdays) == 0 {
		return errors.New("calendar.workdays needs at least one day")
	}
	for _, h := range c.Holidays {
		if !validDate(h.Date) {
			return fmt.Errorf("calendar.holidays: %q is not a YYYY-MM-DD date", h.Date)
		}
	}
	slices.SortStableFunc(c.Holidays, func(a, b Holiday) int { return strings.Compare(a.Date, b.Date) })
	c.Holidays = slices.CompactFunc(c.Holidays, func(a, b Holiday) bool { return a.Date == b.Date })
	return nil
}

func (d *Document) normalizeTasks(columns map[string]Column) error {
	index := make(map[string]int, len(d.Tasks))
	for i, t := range d.Tasks {
		if !idPattern.MatchString(t.ID) {
			return fmt.Errorf("task %d (%q) has a missing or invalid id", i+1, t.Name)
		}
		if _, dup := index[t.ID]; dup {
			return fmt.Errorf("duplicate task id %q", t.ID)
		}
		index[t.ID] = i
	}
	children := map[string][]int{}
	for i, t := range d.Tasks {
		if t.ParentID != "" {
			if _, ok := index[t.ParentID]; !ok {
				return fmt.Errorf("task %q: parent_id %q does not exist", t.Name, t.ParentID)
			}
		}
		children[t.ParentID] = append(children[t.ParentID], i)
	}
	ordered := make([]Task, 0, len(d.Tasks))
	var walk func(parent string)
	walk = func(parent string) {
		for _, i := range children[parent] {
			ordered = append(ordered, d.Tasks[i])
			walk(d.Tasks[i].ID)
		}
	}
	walk("")
	if len(ordered) != len(d.Tasks) {
		return errors.New("parent_id links form a loop")
	}
	for i := range ordered {
		if err := ordered[i].normalize(len(children[ordered[i].ID]) > 0, index, columns); err != nil {
			return fmt.Errorf("task %q: %w", ordered[i].Name, err)
		}
	}
	d.Tasks = ordered
	return nil
}

func (t *Task) normalize(summary bool, ids map[string]int, columns map[string]Column) error {
	if t.Status == "" {
		t.Status = Statuses[0]
	}
	if !slices.Contains(Statuses, t.Status) {
		return fmt.Errorf("unknown status %q", t.Status)
	}
	t.Notes = normalizeText(t.Notes)
	if summary {
		// Summary values are always rolled up from the children.
		t.Duration, t.PercentComplete, t.Cost, t.Hours = nil, 0, 0, 0
		t.StartNoEarlierThan, t.Start, t.End, t.BaselineStart, t.BaselineEnd = "", "", "", "", ""
	} else if t.Duration == nil {
		one := 1
		t.Duration = &one
	}
	if t.Duration != nil && (*t.Duration < 0 || *t.Duration > 10000) {
		return errors.New("duration must be between 0 and 10000 working days")
	}
	if t.PercentComplete < 0 || t.PercentComplete > 100 {
		return errors.New("percent_complete must be between 0 and 100")
	}
	for _, n := range []float64{t.Cost, t.Hours} {
		if math.IsNaN(n) || n < 0 || n > 1e12 {
			return errors.New("est_cost and est_hours must be between 0 and 1e12")
		}
	}
	for _, s := range []string{t.StartNoEarlierThan, t.Start, t.End, t.BaselineStart, t.BaselineEnd} {
		if s != "" && !validDate(s) {
			return fmt.Errorf("%q is not a YYYY-MM-DD date", s)
		}
	}
	for i := range t.Predecessors {
		dep := &t.Predecessors[i]
		if dep.Type == "" {
			dep.Type = "FS"
		}
		if _, ok := ids[dep.ID]; !ok || dep.ID == t.ID {
			return fmt.Errorf("predecessor %q does not exist or is the task itself", dep.ID)
		}
		if !slices.Contains(depTypes, dep.Type) || dep.Lag < -10000 || dep.Lag > 10000 {
			return fmt.Errorf("invalid dependency type %q or lag %d", dep.Type, dep.Lag)
		}
	}
	for key, v := range t.Custom {
		col, ok := columns[key]
		if !ok {
			return fmt.Errorf("custom value %q has no matching column in project.columns", key)
		}
		if date, isTime := v.(time.Time); isTime {
			v = date.Format(time.DateOnly)
			t.Custom[key] = v
		}
		switch v.(type) {
		case string:
			ok = col.Type == "text" || col.Type == "dropdown" || col.Type == "date"
		case bool:
			ok = col.Type == "checkbox"
		case int, float64:
			ok = col.Type == "number"
		default:
			ok = false
		}
		if !ok {
			return fmt.Errorf("custom value %q does not match column type %q", key, col.Type)
		}
	}
	return nil
}

package model

import (
	"strings"
	"testing"
)

const minimal = `
schema_version: 1
project:
  name: Demo
  start_date: 2027-01-04
  currency: $
  calendar:
    workdays: [fri, mon]
    holidays:
      - date: "2027-02-01"
      - date: "2027-01-01"
  columns:
    - {id: due, name: Due, type: date}
tasks:
  - {id: child, parent_id: parent, name: Child, start: 2027-01-04, custom: {due: 2027-03-01}}
  - {id: parent, name: Parent, duration: 9, est_cost: 5}
  - id: later
    name: Later
    duration: 0
    predecessors: [{id: child}]
    notes: "line one\r\nline two\n"
`

func TestDecodeNormalizes(t *testing.T) {
	doc, err := Decode([]byte(minimal))
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, task := range doc.Tasks {
		ids = append(ids, task.ID)
	}
	if got := strings.Join(ids, ","); got != "parent,child,later" {
		t.Errorf("outline order = %s", got)
	}
	if p := doc.Tasks[0]; p.Duration != nil || p.Cost != 0 {
		t.Errorf("summary kept derived fields: %+v", p)
	}
	if c := doc.Tasks[1]; c.Duration == nil || *c.Duration != 1 || c.Start != "2027-01-04" || c.Custom["due"] != "2027-03-01" {
		t.Errorf("child = %+v", c)
	}
	if got := strings.Join(doc.Project.Calendar.Workdays, ","); got != "mon,fri" {
		t.Errorf("workdays = %s", got)
	}
	if doc.Project.Calendar.Holidays[0].Date != "2027-01-01" {
		t.Error("holidays not sorted")
	}
	if dep := doc.Tasks[2].Predecessors[0]; dep.Type != "FS" {
		t.Errorf("dependency type = %q", dep.Type)
	}
}

func TestEncodeIsDeterministicAndRoundTrips(t *testing.T) {
	doc, err := Decode([]byte(minimal))
	if err != nil {
		t.Fatal(err)
	}
	first, err := Encode(doc)
	if err != nil {
		t.Fatal(err)
	}
	again, err := Decode(first)
	if err != nil {
		t.Fatalf("own output does not parse: %v\n%s", err, first)
	}
	second, _ := Encode(again)
	if string(first) != string(second) {
		t.Errorf("not stable:\n%s\n---\n%s", first, second)
	}
	for _, want := range []string{"schema_version: 1", `start_date: "2027-01-04"`, "notes: |\n", "duration: 0"} {
		if !strings.Contains(string(first), want) {
			t.Errorf("missing %q in:\n%s", want, first)
		}
	}
}

func TestJSONArchiveImports(t *testing.T) {
	doc, _ := Decode([]byte(minimal))
	data, err := EncodeJSON(doc)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Decode(data); err != nil {
		t.Fatalf("%v\n%s", err, data)
	}
}

func TestDecodeRejects(t *testing.T) {
	cases := map[string][2]string{
		"unknown key":      {"name: Demo", "name: Demo\n  colour: red"},
		"future schema":    {"schema_version: 1", "schema_version: 2"},
		"missing parent":   {"parent_id: parent", "parent_id: nobody"},
		"parent loop":      {"name: Parent,", "name: Parent, parent_id: child,"},
		"dangling pred":    {"predecessors: [{id: child}]", "predecessors: [{id: ghost}]"},
		"duplicate id":     {"id: later", "id: child"},
		"bad date":         {"start: 2027-01-04", "start: 2027-13-04"},
		"unknown column":   {"custom: {due:", "custom: {nope:"},
		"merge conflict":   {"tasks:", "<<<<<<< HEAD\ntasks:"},
		"no workdays":      {"workdays: [fri, mon]", "workdays: []"},
		"negative length":  {"duration: 0", "duration: -1"},
		"second document":  {"tasks:", "tasks: []\n---\ntasks:"},
		"percent too high": {"duration: 0", "duration: 0\n    percent_complete: 101"},
	}
	for name, c := range cases {
		if _, err := Decode([]byte(strings.Replace(minimal, c[0], c[1], 1))); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
}

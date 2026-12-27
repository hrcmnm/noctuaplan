package model

import (
	"strings"
	"testing"
)

func TestMalformedInputIsAnErrorNotAPanic(t *testing.T) {
	for name, input := range map[string]string{
		"empty":           "",
		"only a comment":  "# nothing\n",
		"scalar":          "just text",
		"list":            "- 1\n- 2\n",
		"unclosed flow":   "project: {name: a",
		"tab indent":      "project:\n\tname: a",
		"binary":          "\x00\x01\x02",
		"wrong type":      "schema_version: one",
		"duplicate key":   "schema_version: 1\nschema_version: 1\n",
		"recursive alias": "a: &a [*a]",
	} {
		if doc, err := Decode([]byte(input)); err == nil {
			t.Errorf("%s: parsed as %+v", name, doc)
		}
	}
}

// Keys come out in a fixed order whatever order they came in, so diffs stay small.
func TestKeyOrderIsDeterministic(t *testing.T) {
	const a = `
schema_version: 1
project:
  name: P
  start_date: 2027-01-04
  currency: €
  calendar: {workdays: [mon]}
  columns: [{id: z, name: Z, type: text}, {id: a, name: A, type: number}]
tasks:
  - {id: t, name: T, notes: n, assignee: Ann, status: blocked, custom: {z: v, a: 2}}
`
	const b = `
tasks:
  - {custom: {a: 2, z: v}, status: blocked, assignee: Ann, notes: n, name: T, id: t}
project:
  columns: [{type: text, name: Z, id: z}, {type: number, name: A, id: a}]
  calendar: {workdays: [mon]}
  currency: €
  start_date: 2027-01-04
  name: P
schema_version: 1
`
	encode := func(input string) string {
		doc, err := Decode([]byte(input))
		if err != nil {
			t.Fatal(err)
		}
		out, err := Encode(doc)
		if err != nil {
			t.Fatal(err)
		}
		return string(out)
	}
	first := encode(a)
	if second := encode(b); first != second {
		t.Fatalf("order depends on input:\n%s\n---\n%s", first, second)
	}
	at := 0
	for _, key := range []string{"schema_version:", "project:", "name: P", "start_date:", "currency:", "calendar:", "columns:", "tasks:", "id: t", "name: T", "status:", "assignee:", "notes:", "custom:", "a: 2", "z: v"} {
		i := strings.Index(first[at:], key)
		if i < 0 {
			t.Fatalf("%q is missing or out of order:\n%s", key, first)
		}
		at += i
	}
}

func TestCustomFieldsSurviveAndUnknownKeysAreRejected(t *testing.T) {
	const input = `
schema_version: 1
project:
  name: P
  start_date: 2027-01-04
  currency: €
  calendar: {workdays: [mon]}
  columns:
    - {id: s, name: S, type: text}
    - {id: n, name: N, type: number}
    - {id: c, name: C, type: checkbox}
    - {id: d, name: D, type: dropdown, options: [x, y]}
tasks:
  - {id: t, name: T, custom: {s: "yes: #not a comment", n: 1.5, c: true, d: y}}
`
	doc, err := Decode([]byte(input))
	if err != nil {
		t.Fatal(err)
	}
	out, _ := Encode(doc)
	again, err := Decode(out)
	if err != nil {
		t.Fatal(err)
	}
	for key, want := range map[string]any{"s": "yes: #not a comment", "n": 1.5, "c": true, "d": "y"} {
		if got := again.Tasks[0].Custom[key]; got != want {
			t.Errorf("custom %s = %#v, want %#v", key, got, want)
		}
	}
	for name, change := range map[string][2]string{
		"unknown task key":  {"name: T,", "name: T, colour: red,"},
		"unknown top key":   {"tasks:", "extra: 1\ntasks:"},
		"wrong custom type": {"n: 1.5", "n: lots"},
		"nested custom":     {"n: 1.5", "n: {a: 1}"},
		"duplicate column":  {"{id: n,", "{id: s,"},
		"unknown col type":  {"type: number", "type: colour"},
		"bad holiday":       {"{workdays: [mon]}", "{workdays: [mon], holidays: [{date: soon}]}"},
		"bad status":        {"name: T,", "name: T, status: done,"},
		"self predecessor":  {"name: T,", "name: T, predecessors: [{id: t}],"},
		"negative cost":     {"name: T,", "name: T, est_cost: -1,"},
		"missing project":   {"name: P", "name: \"  \""},
		"bad task id":       {"id: t,", "id: \"a b\","},
	} {
		if _, err := Decode([]byte(strings.Replace(input, change[0], change[1], 1))); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
}

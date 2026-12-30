[Wiki home](README.md)

# Project file format

Canonical reference: schema version 1 in `internal/model/model.go` and `docs/file-format.md`. One project is one UTF-8 YAML file:

```text
data/projects/<slug>.yaml
```

NoctuaPlan writes a header comment:

```yaml
# NoctuaPlan project file. Format: docs/file-format.md
```

## Complete shape

```yaml
schema_version: 1
project:
  name: Board bring-up
  description: Optional text
  start_date: "2027-01-04"
  currency: €
  calendar:
    workdays: [mon, tue, wed, thu, fri]
    holidays:
      - date: "2027-01-06"
        name: Epiphany
  columns:
    - id: risk
      name: Risk
      type: dropdown
      options: [Low, High]
tasks:
  - id: 5b0c-example
    name: Phase 1
    status: not_started
  - id: 9f1a-example
    parent_id: 5b0c-example
    name: Power rails
    status: in_progress
    assignee: Ann, Bo
    duration: 4
    start_no_earlier_than: "2027-01-11"
    start: "2027-01-11"
    end: "2027-01-14"
    percent_complete: 25
    est_cost: 1200.5
    est_hours: 16
    baseline_start: "2027-01-04"
    baseline_end: "2027-01-07"
    predecessors:
      - id: 77aa-example
        type: FS
        lag: 2
    notes: |
      Markdown notes.
    custom:
      risk: High
```

## Top-level fields

| Field | Required | Rule |
| --- | --- | --- |
| `schema_version` | yes | integer `1` only |
| `project` | yes | project metadata object |
| `tasks` | yes | flat array in outline order; may be empty in a newly created project |

Unknown keys anywhere are rejected by the YAML decoder rather than silently discarded. The file must contain exactly one YAML document. JSON is technically a YAML subset, but canonical output is YAML.

## `project`

| Field | Required | Type/rule |
| --- | --- | --- |
| `name` | yes | non-empty after trimming |
| `description` | no | text; CRLF normalized to LF |
| `start_date` | yes | `YYYY-MM-DD`, years 1990–2200 |
| `currency` | canonical output includes it | display string; validation does not require a non-empty value; UI editor limits input to 6 chars |
| `calendar` | yes | working-week and holiday object |
| `columns` | no | custom column definitions |

### `calendar`

```yaml
calendar:
  workdays: [mon, tue, wed, thu, fri]
  holidays:
    - date: "2027-01-06"
      name: Epiphany
```

- weekday keys are exactly `mon`, `tue`, `wed`, `thu`, `fri`, `sat`, `sun`;
- at least one workday is required;
- normalization orders weekdays Monday through Sunday;
- holiday dates use the same ISO date validation;
- holidays are sorted and duplicate dates compacted;
- holiday `name` is optional display metadata.

### `columns`

Custom column types are:

```text
text | number | dropdown | checkbox | date
```

Rules:

- column `id` uses letters, digits, `_`, `-`, length 1–64;
- IDs must be unique;
- dropdown `options` are stored in flow form when written by yaml output;
- task custom values must type-match their declared column.

## `tasks`

Rows are a flat list in outline order. Children directly follow ancestors in pre-order. WBS/depth/row number are derived.

| Field | Required | Rule |
| --- | --- | --- |
| `id` | yes | unique; letters/digits/`_`/`-`, 1–64 chars |
| `parent_id` | no | existing task ID; omit for top-level rows |
| `name` | yes | displayed title |
| `status` | canonical yes | one of `not_started`, `in_progress`, `blocked`, `in_review`, `complete`; empty normalizes to `not_started` |
| `assignee` | no | free text; comma-separated tokens used by filter |
| `duration` | leaf canonical yes | integer working days 0–10000; omitted/zero-derived on summaries |
| `start_no_earlier_than` | no | input constraint date |
| `start` | leaf output | computed output date |
| `end` | leaf output | computed output date |
| `percent_complete` | no | integer 0–100 |
| `est_cost` | no | number 0–1e12, non-NaN |
| `est_hours` | no | number 0–1e12, non-NaN |
| `baseline_start` / `baseline_end` | no | leaf baseline dates |
| `predecessors` | no | array of dependency objects |
| `notes` | no | Markdown text; CRLF normalized to LF |
| `custom` | no | object keyed by custom column ID |

### Dependency object

```yaml
- id: predecessor-task-id
  type: FS
  lag: 2
```

- `type`: `FS`, `SS`, `FF` or `SF`; empty normalizes to `FS`;
- `lag`: integer working days, -10000 through 10000; negative means lead;
- predecessor ID must exist and cannot be the task itself.

## Normalization rules

When decoding or saving, NoctuaPlan normalizes rather than merely validating:

1. tasks are walked from roots into pre-order;
2. parent links must be acyclic;
3. missing default leaf duration becomes 1;
4. empty status becomes `not_started`;
5. empty dependency type becomes `FS`;
6. weekday/holiday canonical ordering is applied;
7. CRLF text becomes LF;
8. summary rows have duration, percent, cost, hours, earliest-start, computed dates and baseline fields removed;
9. custom values are checked against the current custom column definitions.

Canonical YAML uses 2-space indentation and deterministic field ordering from Go structs.

## Input vs output fields

| Field | Input? | Output? | Notes |
| --- | --- | --- | --- |
| `duration` | yes | yes | leaf input; refreshed after end-date edits |
| `start_no_earlier_than` | yes | yes | actual user constraint |
| `start` / `end` | no effect as scheduling input | yes | recalculated output |
| WBS/row | no | display only | never stored |
| summary roll-ups | no | display only | removed from stored summary rows |

Hand-editing `start` or `end` does not move the schedule. Edit `start_no_earlier_than`, duration, dependencies, calendar or project start.

## What invalid files do

A syntactically invalid or validation-failing file:

- appears in project listing with its error;
- causes `GET /api/projects/{slug}` to return HTTP 422;
- is not overwritten automatically;
- can be fixed in an external editor and then reloaded.

Because unknown keys are rejected, adding your own metadata keys is not forward-compatible. Use custom columns for task metadata.

## Atomicity and comments

Saves are atomic, but canonical YAML generation does not preserve comments. If comments matter, keep them in a separate annotated copy or accept that NoctuaPlan's next save removes them.

## Compatibility posture

Only schema version 1 exists in the current code. A file with another version is rejected with an explicit unsupported-version error. There is no migration framework yet; introducing one is future work rather than implemented behavior.

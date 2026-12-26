# NoctuaPlan project file format, schema version 1

One project is one UTF-8 YAML file: `data/projects/<slug>.yaml`. The slug is
derived from the project name. JSON with the same keys can be imported.

```yaml
schema_version: 1
project:
  name: Board bring-up          # required
  description: Optional text
  start_date: "2027-01-04"      # required
  currency: €
  calendar:
    workdays: [mon, tue, wed, thu, fri]
    holidays:
      - date: "2027-01-06"
        name: Epiphany
  columns:                      # optional custom columns
    - id: risk
      name: Risk
      type: dropdown            # text | number | dropdown | checkbox | date
      options: [Low, High]
tasks:                          # flat list, in outline order
  - id: 5b0c…                   # stable, unique: letters, digits, - and _
    name: Phase 1
    status: not_started
  - id: 9f1a…
    parent_id: 5b0c…            # omitted for top-level tasks
    name: Power rails
    status: in_progress         # not_started | in_progress | blocked | in_review | complete
    assignee: Ann, Bo
    duration: 4                 # working days; 0 is a milestone
    start_no_earlier_than: "2027-01-11"
    start: "2027-01-11"         # computed
    end: "2027-01-14"           # computed
    percent_complete: 25
    est_cost: 1200.5
    est_hours: 16
    baseline_start: "2027-01-04"
    baseline_end: "2027-01-07"
    predecessors:
      - id: 77aa…               # the predecessor's task id
        type: FS                # FS | SS | FF | SF
        lag: 2                  # working days; negative is a lead
    notes: |
      Markdown.
    custom:
      risk: High                # keyed by column id
```

## Rules

- **Order** of `tasks` is the row order. A task's children follow it directly.
  WBS codes and row numbers are not stored; they follow from this order.
- **Summary tasks** (tasks with children) store no duration, dates, progress,
  cost, hours or baseline. These are always rolled up from the children.
- **`start` and `end` are output only.** NoctuaPlan recalculates them from
  `duration`, `predecessors`, `start_no_earlier_than`, the calendar and
  `project.start_date`. To move a task by hand, set `start_no_earlier_than`;
  editing `start` or `end` in the file has no effect.
- After an external edit the stored `start`/`end` are refreshed by the next save
  made in the application.
- Unknown keys are rejected rather than silently discarded. A file that does not
  parse is listed with its error and is never overwritten.
- YAML **comments are not preserved** when the application saves.
- Saves are atomic (temporary file, fsync, rename).

## Scheduling

- A task starts on the latest of what its predecessors allow and its
  `start_no_earlier_than`. Without predecessors it starts on that date, or on
  the project start date.
- A predecessor on a summary task applies to every task inside it. A summary
  used as a predecessor starts with its first child and finishes with its last.
- A milestone driven by a finishing task falls at the end of that task's last
  day; its successor starts on the next working day. A milestone placed by date
  or project start falls at the start of the day.
- Circular dependencies are rejected in the application. If a file contains one,
  the offending link is ignored and reported.

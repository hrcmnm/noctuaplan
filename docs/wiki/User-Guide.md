[Wiki home](README.md)

# User guide

This guide describes the application as implemented in the current UI. For terms such as WBS, float and lead/lag, see [Glossary and FAQ](Glossary-and-FAQ.md).

## Projects and the sidebar

The sidebar lists every readable `.yaml` file in the project store. It provides:

- **New project** — creates an empty project after asking for a name.
- **Duplicate** — copies the currently open project under a name you choose.
- **Rename** — changes the project name and moves the YAML file to the matching slug.
- **Delete** — asks for confirmation and deletes `data/projects/<slug>.yaml`.
- **Import project** — imports a `.yaml` file through file selection.
- **Export project** — offers either the canonical project YAML or a self-contained HTML report.
- plugin buttons — installed valid plugins appear below the project controls.

NoctuaPlan saves continuously. The toolbar status is:

| Status | Meaning |
| --- | --- |
| `Saved` | the in-memory document matches the file content last acknowledged by the server |
| `Saving…` | a debounce timer or serialized save operation is in progress |
| `Save failed` | the server rejected the save for a non-conflict reason, or the request failed |
| `Not saved` | a disk conflict/delete is blocking further edits |

NoctuaPlan normally writes after a short debounce (implemented as 400 ms) and serializes disk operations so results cannot interleave. Closing or navigating away while dirty triggers the browser's unsaved-changes prompt.

## Grid editing

The task grid behaves like a spreadsheet backed by a project document.

### Built-in columns

| Column | Editable | Meaning |
| --- | --- | --- |
| `#` | no | row number in outline order |
| `WBS` | no | decimal outline code derived from row order |
| `Task Name` | yes | task title |
| `Status` | yes | Not Started, In Progress, Blocked, In Review or Complete |
| `Assignee` | yes | free text; comma-separated names are split for the assignee filter |
| `Duration` | yes on leaf rows | working days; `0` is a milestone |
| `Start Date` | yes on leaf rows | edits `start_no_earlier_than`, the earliest allowed start |
| `End Date` | yes on leaf rows | adjusts duration so the task ends on this working date |
| `Predecessors` | yes | dependency syntax described below |
| `% Complete` | yes on leaf rows | 0–100; summaries use duration-weighted roll-up |
| `Est. Cost` | yes on leaf rows | non-negative number, rolled up to summaries |
| `Est. Hours` | yes on leaf rows | non-negative number, rolled up to summaries |
| `Baseline Start` | yes on leaf rows | baseline comparison date |
| `Baseline End` | yes on leaf rows | baseline comparison date |
| `Notes` | yes | opens a notes drawer; a dot marks rows with notes |
| `Early Start`, `Early Finish` | no | hidden by default; forward-pass dates |
| `Late Start`, `Late Finish` | no | hidden by default; backward-pass dates |
| `Total Float` | no | hidden by default; scheduling slack in working days |

Summary rows (tasks with children) roll up duration, dates, progress, cost, hours and baseline values. Rolled-up cells are not directly editable. The application tells you when a value is rolled up.

### Editing values

- Press **Enter**, **F2**, click/activate a cell, or type a character in a text/number/percent cell.
- **Esc** leaves row multi-select; editing controls have their own completion behavior.
- A status can be picked from its select editor or typed as a known label/key.
- Duration accepts a number and tolerates a trailing `d` in input.
- Cost/hours parsing strips whitespace, commas and common currency symbols; negative and non-finite values are rejected.
- Dates use `YYYY-MM-DD`.
- Notes are edited in a side drawer and support Markdown rendering. Newlines are normalized to LF.

Invalid input is rejected with a toast and does not become part of the document.

## Keyboard and selection

The sheet is one focusable application widget. When you are not editing inside an input/dialog:

| Key | Action |
| --- | --- |
| Insert or Ctrl+Enter | insert a row below |
| Arrow keys | move the active cell/row |
| Shift+Arrow | extend a range selection vertically |
| PageUp/PageDown | move by about one visible page |
| Home/End | first/last column in the row; with Ctrl/Cmd, first/last row |
| Ctrl/Cmd+A | select all visible rows |
| Enter or F2 | edit active cell |
| Typing a character | replace a text/number/percent cell value, spreadsheet-style |
| Tab | indent selection |
| Shift+Tab | outdent selection |
| Delete or Backspace | ask to delete selected subtrees |
| Escape | collapse multi-selection to the active row |
| Ctrl/Cmd+Z | undo |
| Ctrl/Cmd+Y | redo |
| Space on a summary name | collapse/expand that summary |
| Ctrl+wheel over the Gantt | continuous zoom |

Click selection supports normal single selection, Ctrl/Cmd-style toggle behavior through the UI selection logic, and range selection from the anchor. Rows are virtualized: only the visible window plus overscan is rendered.

## Hierarchy, WBS and moving tasks

The file stores a **flat** task list in outline order. WBS codes and depths are derived, not stored. A task's `parent_id` points to its parent; valid files are normalized into pre-order.

- **Indent** makes a selected row a child of the sibling above it when such a sibling exists.
- **Outdent** moves a subtree out after its former parent.
- Dragging rows uses before/after/inside positions and moves whole subtrees.
- Deleting a parent deletes its children after confirmation. Dependencies pointing into the deleted subtree are removed.
- Collapse state is local browser state per project slug, not part of the project file.

Because WBS follows position, moving rows changes WBS codes and therefore changes any dependency reference typed by WBS at edit time. Stored dependencies use stable task IDs.

## Dependency syntax

The **Predecessors** cell accepts comma/semicolon-separated references:

```text
3
3FS+2d
4SS
1.2FF-1d
```

Rules implemented by `parsePredecessors`:

- a bare integer is a row number;
- a value containing a dot is a WBS code (`2.` means top-level code 2);
- type is optional and defaults to `FS`;
- types are `FS`, `SS`, `FF`, `SF` (case-insensitive in input);
- `+Nd` is lag and `-Nd` is lead;
- lag/lead is in working days and must be no more than 10000 in magnitude;
- a task cannot depend on itself, and the same predecessor cannot be listed twice.

Stored YAML uses the predecessor's stable ID, uppercase type and integer `lag`.

### Dependency type behavior

| Type | Constraint |
| --- | --- |
| FS | successor start is at or after predecessor finish plus lag |
| SS | successor start is at or after predecessor start plus lag |
| FF | successor finish is at or after predecessor finish plus lag |
| SF | successor finish is at or after predecessor start plus lag |

A predecessor placed on a summary applies to every task inside that summary. When a summary is used as a predecessor, its effective span is determined by its children.

Circular dependencies are rejected at edit time when possible. If a file already contains a loop, the scheduler drops the offending link and reports it rather than failing the whole project.

## Scheduling behavior

The scheduler computes in working-day indices using the project calendar.

### Leaf tasks

A leaf starts on the latest of:

1. what its effective predecessors permit;
2. its `start_no_earlier_than`, if present;
3. the project start date when there are no predecessors and no earliest-start constraint.

`duration` is in working days. A duration of `0` creates a milestone. A milestone driven by a finishing predecessor falls at the end of that predecessor's final day; a successor then starts on the next working day. A date/project-start-placed milestone falls at the start of the day.

If dependencies push a task later than its requested earliest start, the row is marked as pushed and a toast explains that a predecessor prevents the requested start when you edit the start.

Editing **End Date** recalculates duration across working days. It rejects an end before the computed start.

### Summary tasks

Summary rows:

- start with the earliest child start and finish with the latest child end;
- derive duration from the calendar span;
- use duration-weighted progress over descendant leaves;
- sum cost and hours in cent-like hundredths internally to avoid decimal addition artifacts;
- roll baseline start/end from child baseline dates;
- do not store duration/date/progress/cost/hours/baseline values in canonical YAML.

### Backward pass, float and critical path

The backward pass calculates late dates. `Total Float` is the difference between late and early position in working days. Rows with float less than or equal to zero are critical. Enabling **Highlight Critical Path** colors critical bars and critical dependency links.

Early/late columns are hidden by default; enable them in the **Columns** menu.

## Calendar and project settings

The project settings gear edits:

- description;
- project start date;
- currency symbol, up to six characters;
- working weekdays;
- holidays/non-working days;
- custom columns.

Holidays are entered one per line as `YYYY-MM-DD` followed by an optional name:

```text
2027-01-01 New Year's Day
2027-05-01
```

At least one working day is required. Dates are constrained by the model/UI to valid ISO dates in the supported range; the backend accepts years 1990–2200.

Workday order is canonicalized to Monday through Sunday, and duplicate holiday dates are compacted when normalized.

## Custom columns

Project settings can define columns of these types:

- text
- number
- dropdown
- checkbox
- date

A dropdown's comma-separated options become select choices. Values are stored per task under `custom` using the column ID. If a column is removed or its type no longer matches a stored value, saving project settings drops the incompatible value.

The **Columns** menu controls visibility for all columns. It also offers **Reset columns**. Column order and width preferences are stored locally in the browser (`localStorage`), while the custom-column definitions and values are part of the project file.

## Filters, views and zoom

### Filters

- **Filter tasks** matches text against task name and assignee.
- **All assignees** filters by exact comma-separated assignee token.
- When filtering, matching tasks and their ancestors remain visible so hierarchy context is not lost.
- Filters affect the displayed rows only; they do not edit or delete hidden tasks.

### Views

- **Split View**: grid left, Gantt right, draggable splitter.
- **Grid Only**: full-width sheet.
- **Gantt Only**: full-width chart.

The view, zoom level, splitter width, sidebar state and column preferences are local browser preferences.

### Zoom

Zoom presets are:

| Preset | Pixels per day |
| --- | ---: |
| Days | 28 |
| Weeks | 10 |
| Months | 3.5 |
| Years | 1 |

Continuous zoom is clamped to 1–112 pixels/day. Buttons multiply/divide by a step of 1.25; the slider maps logarithmically across that range. Ctrl+wheel zooms continuously and keeps the pointer's date approximately anchored.

## Themes

The toolbar theme button cycles light → dark → system. Plugin iframes receive the current effective theme and use the shared SDK stylesheet variables when authors include it.

## Baselines

**Set baseline** copies the currently computed start/end dates of every leaf task into `baseline_start` and `baseline_end`. Summary baselines are rolled up from descendants.

Baseline bars are shown on the Gantt. Baseline cells on leaf rows are editable, so you can correct a baseline manually. Summary baseline cells are read-only roll-ups.

## Import and export

### YAML

**Export project → Project file (.yaml)** uses the canonical server export. It is the appropriate format for backup, import and Git Sync.

**Import project** accepts a `.yaml` file, validates it through the same model decoder as normal files, creates a new project and opens it. Unknown keys and invalid values are rejected; a malformed file does not overwrite anything.

### HTML report

**Export project → HTML report** generates one self-contained interactive file in the browser. It includes grid, Gantt, notes and column preferences used at export time. The implementation uses the same schedule data as the application and does not contact a service.

When the browser supports the File System Access API, NoctuaPlan uses a save picker; otherwise it falls back to a normal download. Cancelling the picker is not an error.

## External edits and conflicts

The server polls the project directory once per second and sends changes to browsers over server-sent events.

### If you have no unsaved edits

When the file changes cleanly, NoctuaPlan reloads it and shows:

```text
Reloaded: the project file changed on disk.
```

### If you have unsaved edits

NoctuaPlan does not merge. It blocks saving and shows a conflict banner. The current conflict messages include:

- `This project changed on disk while you had unsaved edits.`
- `This project changed on disk, so your edits were not saved.`
- `This project file was deleted or renamed on disk.`
- `The file changed on disk and no longer parses: <reason>`

The conflict UI gives ways to discard/reload or save your version as a copy rather than blindly overwriting. Exact buttons depend on the conflict state; no automatic task-level merge is performed.

### Invalid YAML

A file that does not parse is still listed with its validation error. NoctuaPlan does not silently rewrite or discard it. If it becomes invalid while you have unsaved edits, the conflict state prevents overwriting it accidentally.

## Undo and redo

Edits are immutable document snapshots in memory. Undo history is capped at 200 entries. Plugin-applied project changes go through the same mutation path and are therefore one undoable edit. File deletion outside the app cannot be undone by Ctrl+Z because it is not an edit in the app.

## Practical tips

- Keep the data directory in your normal backup system.
- Use Git Sync if you want one file synchronized into a repository, but understand its no-merge conflict policy first.
- Use row numbers for quick dependency entry and stable IDs when editing YAML by hand.
- Set the project calendar before entering many durations; holidays affect all calculations.
- Use milestones (`0d`) for gates and delivery points.
- Filter by assignee for review meetings; filtering does not change the file.

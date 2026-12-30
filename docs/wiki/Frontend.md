[Wiki home](README.md)

# Frontend

The frontend is a Vite-built Svelte 5 application in `web/`. It uses Svelte runes (`$state`, `$derived`, `$effect`) rather than a separate global-state library. TypeScript checking is strict enough that `npm run check` fails on warnings in the test target.

## Runtime structure

```mermaid
flowchart TD
  main["main.ts"]
  appcomp["App.svelte"]
  appstate["App state class\nlib/app.svelte.ts"]
  sidebar["Sidebar.svelte"]
  toolbar["Toolbar.svelte"]
  workspace["Workspace.svelte"]
  gridh["GridHeader/GridBody"]
  ganth["GanttHeader/GanttBody"]
  dialogs["Dialog/Settings/Notes/Plugin components"]
  libs["pure libraries\nschedule/tree/edit/columns/calendar/timeline/plugins"]

  main --> appcomp
  appcomp --> appstate
  appcomp --> sidebar
  appcomp --> toolbar
  appcomp --> workspace
  workspace --> gridh
  workspace --> ganth
  appcomp --> dialogs
  appstate --> libs
```

## Important files

| File | Responsibility |
| --- | --- |
| `web/src/main.ts` | application entry and root component mounting |
| `web/src/lib/app.svelte.ts` | central `App` state class: projects, open document, schedule, editing, selection, undo, autosave, conflicts, plugin launch preparation, import/export |
| `web/src/lib/types.ts` | frontend TypeScript shapes mirroring schema-version-1 fields |
| `web/src/lib/api.ts` | typed fetch wrapper; always sends `X-NoctuaPlan: 1`; handles JSON errors |
| `web/src/lib/schedule.ts` | scheduling/critical-path engine |
| `web/src/lib/calendar.ts` | UTC day arithmetic and lazy working-day calendar index |
| `web/src/lib/tree.ts` | outline/WBS calculation, hierarchy operations, insertion/removal, IDs |
| `web/src/lib/edit.ts` | parsing/validation of cell edits and canonical save representation |
| `web/src/lib/predecessors.ts` | row/WBS dependency syntax parsing and display formatting |
| `web/src/lib/columns.ts` | built-in/custom column definitions, display formatting, visibility/order/width preferences |
| `web/src/lib/timeline.ts` | Gantt zoom/range/header tiers/dependency connector geometry |
| `web/src/lib/history.ts` | immutable snapshot undo/redo capped at 200 entries |
| `web/src/lib/save.ts` | File System Access save picker with download fallback |
| `web/src/lib/markdown.ts` | notes Markdown rendering/sanitization path |
| `web/src/lib/theme.ts` | light/dark/system theme mode |
| `web/src/lib/plugins/*` | plugin postMessage protocol, session lifecycle, NDJSON parsing, project diff and review formatting |
| `web/src/utils/htmlExport.ts` | self-contained interactive HTML report generation |
| `web/src/utils/htmlViewer.js` | JavaScript embedded into exported reports |

## The `App` state class

`App` in `app.svelte.ts` is the single owner of document/session state.

### State highlights

- `projects`: sidebar metadata;
- `slug`, `doc`, `rev`: open project identity/content/revision;
- `savedDoc`: last document object acknowledged as saved;
- `schedule`: derived recomputation from `doc`;
- `conflict`, `saveFailed`, `loadError`: save/load failure state;
- `selection`, `active`, `editing`: grid interaction state;
- `collapsed`, `search`, `assignee`: display state;
- `prefs`: local view/zoom/critical/split/sidebar/column settings;
- `activePlugin`, `pluginList`: plugin host state;
- private serialized promise queue for disk operations.

The distinction between `doc` and `savedDoc` is object identity: `dirty` means they are not the same immutable object.

### Mutation model

Every edit goes through `mutate(change)`:

1. reject when a file conflict is unresolved;
2. clone the immutable document;
3. apply the caller's mutation;
4. compare JSON to detect no-op edits;
5. recompute schedule and reject newly introduced circular dependency links;
6. push the previous document to undo history;
7. replace `doc` with the clone;
8. trigger autosave.

This gives undo/redo, validation and saving a single choke point. Plugin-applied reviews use the same mechanism, which is why they are one undo step.

### Save queue

Edits call `changed()`, which resets a 400 ms debounce. `flush()` runs in a promise queue so create/open/save/import/rename operations cannot interleave arbitrarily. The loop continues while the document is dirty and no conflict exists.

The server is called with:

```ts
api.save(slug, forSave(doc, computeSchedule(doc)), rev)
```

`forSave` strips rolled-up fields from summaries and refreshes computed leaf start/end/duration before the canonical server encode.

On HTTP 409 or 404, saving stops and a conflict is set. Other errors set `saveFailed` and show a toast but do not silently discard the edit.

### External file changes

`start()` opens an `EventSource` to `/api/events`. On every event:

- project list refreshes;
- irrelevant slugs are ignored;
- deleted current file produces a deleted/renamed conflict;
- clean users reload the new revision automatically;
- dirty users enter conflict state;
- parse failures produce either a conflict (dirty) or a load error (clean).

Reconnect/open treats the project as potentially changed because events can be missed.

## Scheduling engine walkthrough

`computeSchedule(doc)` in `schedule.ts` performs these steps:

1. Build a `WorkCalendar` from the project's weekdays/holidays.
2. Build outline metadata: depth, WBS, row number and children.
3. Convert dependencies from stable task IDs into node indices, dropping missing/self references.
4. Build a graph with hierarchy entry/exit nodes and dependency edges.
5. Topologically sort it. If there is a loop, re-add dependencies one at a time and drop exactly the offending links while recording their loop path.
6. For leaves in topological order:
   - inherit dependencies from ancestor summaries;
   - determine earliest start from predecessors and explicit earliest-start/project start;
   - compute finish as start + duration;
   - handle milestone boundary side;
   - mark whether dependencies pushed the task beyond its requested date;
   - copy progress/cost/hours/baseline inputs.
7. Roll summary rows up from children: earliest/latest dates, baseline dates, cost/hours.
8. Compute duration-weighted summary progress in reverse row order.
9. Run a backward pass from the project finish to calculate late dates. Summary predecessor effects are constrained through descendant leaves.
10. Calculate float and mark `critical` when `float <= 0`.
11. Build Gantt dependency links, including whether each link is critical.
12. Return per-task computed data, links, ignored circular links and overall date span.

The scheduler is pure. It does not mutate the document or perform I/O, which makes it suitable for Vitest and fuzz-style tests.

## Rendering architecture

`Workspace.svelte` owns layout, scrolling, virtualization and keyboard behavior.

- One vertically scrollable `.scroller` is the keyboard focus target.
- Grid and Gantt panes synchronize horizontal positions through separate bottom scrollbars.
- `first`/`last` row indices are derived from scroll position, row height and overscan of 8 rows.
- Split mode has a draggable vertical separator.
- Active-cell scroll-into-view logic considers both row and column positions.
- Initial Gantt framing brings project start (or today inside the project) into view.
- Ctrl+wheel zoom preserves the date under the pointer approximately.

`GridBody.svelte` renders rows/cells/editors. `GanttBody.svelte` renders SVG bars, progress, milestones, baselines, today line, dependencies and drag interactions. `GanttHeader.svelte` renders time tiers calculated by `timeline.ts`.

## Dialogs and components

| Component | Role |
| --- | --- |
| `App.svelte` | top-level shell, global dialogs/toasts, active plugin mounting |
| `Sidebar.svelte` | project list and project/plugin actions |
| `Toolbar.svelte` | editing commands, view/zoom/critical/baseline/filter/columns/theme/settings/help |
| `Dialog.svelte` | host modal used for prompts/confirms/alerts |
| `SettingsModal.svelte` | project metadata, calendar and custom columns |
| `NotesDrawer.svelte` | notes editing/rendering |
| `CellEditor.svelte` | per-column editor control |
| `Icon.svelte` | icon sprite/component |
| `PluginWindow.svelte` | vault gate, iframe lifecycle, backend streaming, review/import/artifact handling |
| `PluginReview.svelte` | human-readable project diff review |

## Local persistence

The project document itself is server/file-backed. Browser `localStorage` stores only preferences such as:

- `noctuaplan.prefs` — view, pixels/day, critical highlighting, split width, sidebar and column prefs;
- `noctuaplan.collapsed.<slug>` — collapsed row IDs per project;
- theme mode.

This distinction matters: clearing browser storage does not delete project data.

## Frontend API conventions

`api.ts` sends `X-NoctuaPlan: 1` on every request. Non-2xx responses are converted to `ApiError` with status and server-provided message. `GET /api/projects/{slug}/export` is exposed as a URL because YAML export is fetched/downloaded rather than JSON-decoded.

The frontend does not expose revision as a user setting. It is tracked internally and sent as `If-Match` on save.

## HTML export implementation

`htmlExport.ts` constructs a standalone HTML document embedding project data, renderer code and styles. It uses current computed schedule and column preferences. Tests include DOM and serialization checks. Because it is generated locally, export does not need a backend endpoint beyond reading the already open project data.

## Plugin host frontend

The plugin host is strict because iframes execute arbitrary installed plugin code:

- the iframe uses `sandbox="allow-scripts"` and `referrerpolicy="no-referrer"`;
- host/plugin messages include protocol marker, plugin ID and nonce;
- a second iframe navigation invalidates the run;
- malformed protocol traffic is fatal to the plugin session;
- backend action responses are streamed as NDJSON and progress is relayed;
- proposals are preview-validated, diffed and reviewed before mutation.

The detailed contract is in [Plugin Architecture](Plugin-Architecture.md).

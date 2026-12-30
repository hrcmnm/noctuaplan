# NoctuaPlan

NoctuaPlan is a self-hosted, file-backed work-breakdown-structure (WBS) and Gantt project planner. It stores every project as one UTF-8 YAML file under `data/projects/`, recalculates the schedule in the browser, watches the files for external changes, and writes atomically. The core app loads nothing from the internet at runtime; plugins such as Git Sync connect to the servers you use them with.

The intended use is a personal or small-team planner that you control: you can edit the YAML by hand, put the data directory in backup or version control, and run the application in Docker or Podman on loopback. NoctuaPlan has no login or multi-user permission system; see [Security Model](Security-Model.md) before exposing it anywhere.

## Pages

### Start here
- [Getting Started](Getting-Started.md)
- [User Guide](User-Guide.md)
- [Git Sync Guide](Git-Sync-Guide.md)
- [Glossary and FAQ](Glossary-and-FAQ.md)

### Development
- [Architecture Overview](Architecture-Overview.md)
- [Backend](Backend.md)
- [Frontend](Frontend.md)
- [Project File Format](File-Format.md)
- [Plugin Architecture](Plugin-Architecture.md)
- [Writing a Plugin](Writing-a-Plugin.md)
- [Security Model](Security-Model.md)
- [Testing and Development](Testing-and-Development.md)
- [Design Decisions](Design-Decisions.md)
- [Future Work](Future-Work.md)

## Screenshots

![NoctuaPlan split view: editable task grid beside a Gantt chart](../screenshots/split-view.png)

The default **split view** combines the spreadsheet-like task grid with the schedule chart.

![NoctuaPlan Gantt view with dependencies, baselines and critical path](../screenshots/gantt-view.png)

The **Gantt view** shows bars, dependencies, milestones, progress, baselines, drag handles and the critical path.

![NoctuaPlan grid view in the light theme](../screenshots/grid-view.png)

The **grid view** gives the whole window to the task sheet. The theme can be light, dark or system-controlled.

![Git Sync connected to a test repository, showing branch/tag selection and the file tree](images/connect.png)

The built-in **Git Sync** plugin can connect to a repository, list branches and tags, select an existing project file, pull with review, and push with conflict protection.

## Feature tour

- Create, duplicate, rename, import, export and delete projects from the sidebar.
- Edit tasks in a spreadsheet-like grid with row numbers, WBS codes, hierarchy, statuses, assignments, dates, dependencies, progress, costs, hours, notes and custom columns.
- Use Insert, Tab/Shift+Tab, Delete, Ctrl/Cmd+Z, Ctrl/Cmd+Y, Ctrl/Cmd+A, arrow/Page/Home/End navigation and spreadsheet-style typing.
- Organize tasks with indentation, drag-and-drop moves, collapse/expand and multi-select.
- Schedule leaf tasks from duration, calendar, project start date, explicit earliest starts and FS/SS/FF/SF dependencies with lead/lag.
- Roll summary rows up from children. Duration zero is a milestone.
- See early/late dates and total float as optional columns, and highlight the critical path.
- Set a baseline, compare baseline bars with current bars, and manually adjust per-leaf baseline dates if needed.
- Zoom continuously or choose day/week/month/year presets. Ctrl+wheel zooms the Gantt under the pointer.
- Filter by text and assignee without editing the underlying document.
- Export the canonical YAML or a self-contained interactive HTML report.
- Edit the project YAML outside NoctuaPlan. The file watcher reloads clean changes or shows a conflict instead of overwriting them.
- Use sandboxed plugins. Project updates are never written directly by a plugin: NoctuaPlan validates and shows a review first, and one accepted review is one undo step.
- Synchronize a project with one YAML file in a git repository using the built-in Git Sync plugin over HTTPS, HTTP, SSH or `git://`; both SHA-1 and SHA-256 object formats are supported.

## How to read this wiki

### Beginner/user path

1. [Getting Started](Getting-Started.md) — install and open the application.
2. [User Guide](User-Guide.md) — plan, edit, schedule, filter, export and recover from file conflicts.
3. [Git Sync Guide](Git-Sync-Guide.md) — vault setup, connect/browse/pull/push and every error dialog.
4. [Glossary and FAQ](Glossary-and-FAQ.md) — scheduling and project-management terms plus practical answers.

### Developer path

1. [Architecture Overview](Architecture-Overview.md) — the moving parts and request flows.
2. [Backend](Backend.md) and [Frontend](Frontend.md) — package-by-package and component-by-component guides.
3. [Project File Format](File-Format.md) — the YAML contract.
4. [Plugin Architecture](Plugin-Architecture.md) and [Writing a Plugin](Writing-a-Plugin.md) — the extension system.
5. [Security Model](Security-Model.md), [Testing and Development](Testing-and-Development.md), [Design Decisions](Design-Decisions.md) and [Future Work](Future-Work.md).

## Repository layout

| Path | Responsibility |
| --- | --- |
| `cmd/noctuaplan/` | server entry point and health-check mode |
| `cmd/gittestserver/` | standalone real-git server used only by end-to-end tests |
| `internal/model/` | schema version 1 validation, normalization and canonical YAML |
| `internal/store/` | project-file slugs, revisions, atomic writes, delete/rename and polling watcher |
| `internal/server/` | HTTP API, static UI, security guards, plugin endpoints and SSE |
| `internal/vault/` | password-encrypted plugin settings |
| `internal/plugins/` | plugin discovery/validation, embedded UI SDK and backend process runner |
| `internal/webui/` | embedded compiled frontend |
| `internal/sample/` | sample project used by dev/test seeds |
| `internal/gittest/` | in-process real-git HTTP/SSH test server |
| `pluginsdk/` | public Go helper module for plugin backends |
| `builtin/git-sync/` | built-in Git Sync UI and Go backend |
| `web/` | Svelte 5 frontend |
| `e2e/` | Playwright browser tests |
| `docs/` | in-repository documentation and screenshots |

## Non-goals and boundaries in the current code

NoctuaPlan currently does **not** implement authentication, authorization, sharing, comments, task-level merge, a database server, mobile-specific UI, server-side daemon plugins, direct network access from plugin iframes, custom certificate authorities, force-push, git merge, or pushing to tags. Some of these are deliberate design decisions; others are possible future work. Do not infer a feature from a button label or a planning term — the linked developer pages cite the implementation.

---

This wiki documents the current NoctuaPlan source tree. Statements about behavior are grounded in the checked-in code and tests; proposed future work is clearly labelled.

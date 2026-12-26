# NoctuaPlan

A self-hosted WBS and Gantt planner. Projects are plain YAML files on your disk.
Nothing is loaded from the internet at runtime.

## Quick start

Requirements: `make`, plus Docker with Compose v2 or [Podman](#podman). The first build downloads the
pinned base images and packages; running it needs no network.

```sh
git clone <repository> noctuaplan && cd noctuaplan
make up          # http://localhost:8080
```

On first start a sample project, *Embedded Linux Bringup*, is created in
`data/projects/`.

| Command | |
| --- | --- |
| `make` | list all targets |
| `make up` / `make down` | start / stop; `./data` is never touched |
| `make logs`, `make restart` | follow logs, restart |
| `make dev` | hot reload at http://localhost:5173 |
| `make test` | Go and TypeScript tests, formatting and type checks |
| `make clean` | remove containers, images and local build output |
| `make clean-data` | delete all projects (asks first) |

`make clean` leaves Docker's shared BuildKit cache alone, because it also holds
other projects' layers; `docker builder prune` clears it.

## Podman

Every `make` target works with Podman. It is picked automatically when Docker is
not installed (or `docker` is Podman's shim); otherwise ask for it:

```sh
make up ENGINE=podman
```

Use the same `ENGINE` for later commands (`down`, `logs`, `clean`, ...), or
`export ENGINE=podman`. Docker and Podman keep separate images and containers.

- `podman-compose` is used if installed. Otherwise `podman compose` delegates to
  Docker's Compose plugin, which needs `systemctl --user start podman.socket`.
- The same `compose.yaml` serves both engines: rootless Podman needs
  `USERNS_MODE=keep-id` so project files stay owned by you, and `make` sets it
  automatically. To run Compose without `make`, uncomment `USERNS_MODE` in
  `.env` (copy `.env.example`) and build with the health-check-preserving image
  format: `BUILDAH_FORMAT=docker podman-compose up -d --build`.
- Rootless containers stop when you log out and do not return after a reboot
  unless you run `loginctl enable-linger` and
  `systemctl --user enable podman-restart.service`. That service only restarts
  containers with `restart: always`, so change the policy in
  `compose.yaml`, or use a Quadlet unit.
- Rootless Podman cannot publish ports below 1024 by default.

## Configuration

Copy `.env.example` to `.env`. NoctuaPlan has **no login**, so it listens on
`127.0.0.1` only. Set `BIND_ADDRESS=0.0.0.0` only on a network where everyone may
read, change and delete every project.

## Keyboard

| Keys | Action |
| --- | --- |
| Arrows, Home, End, PageUp/Down | move between cells |
| Enter, F2, double-click, or just type | edit |
| Escape | cancel the edit |
| Tab / Shift+Tab | indent / outdent |
| Insert, Ctrl/Cmd+Enter | new row below |
| Delete, Backspace | delete selected rows (asks first) |
| Shift+click, Ctrl/Cmd+click | multi-select |
| Drag the row number | move rows with their subtrees |
| Space | collapse or expand a summary |
| Ctrl/Cmd+Z, Ctrl+Y / Cmd+Shift+Z | undo, redo (up to 200 steps) |

In the Predecessors column a whole number is a row number and a dotted value is
a WBS code: `3`, `3FS+2d`, `4SS`, `1.2FF-1d`. Write `2.` for the top-level WBS
code 2.

## Working with files

- Edit, `git pull` or copy files in `data/projects/` at any time; the browser
  reloads within a second or two. If you had unsaved edits, you choose between
  reloading and keeping yours as a copy.
- The format is described in [docs/file-format.md](docs/file-format.md).
- Export to CSV, JSON or YAML from the toolbar; import from the sidebar.
  CSV uses row numbers for predecessors and `WBS`, a `Level` column or name
  indentation for hierarchy. CSV does not carry the calendar, project settings
  or custom column types (imported custom columns become text).

## Layout

| Path | |
| --- | --- |
| `cmd/`, `internal/` | Go server: file format, atomic store, watcher, API |
| `web/src/lib/` | scheduling engine (roll-ups, cascade, critical path), state |
| `web/src/components/` | Svelte 5 grid and SVG Gantt |

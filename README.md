<div align="center">

<img src="web/public/logo.svg" alt="NoctuaPlan logo" width="120">

# NoctuaPlan

[![Build](https://img.shields.io/github/actions/workflow/status/hrcmnm/noctuaplan/ci.yml?branch=develop&style=for-the-badge&labelColor=414868&logoColor=c0caf5&label=build&logo=githubactions)](https://github.com/hrcmnm/noctuaplan/actions/workflows/ci.yml)
[![Last commit](https://img.shields.io/github/last-commit/hrcmnm/noctuaplan/develop?style=for-the-badge&labelColor=414868&logoColor=c0caf5&color=9a9b2f&logo=github)](https://github.com/hrcmnm/noctuaplan/commits/develop)
[![Tag](https://img.shields.io/github/v/tag/hrcmnm/noctuaplan?style=for-the-badge&labelColor=414868&logoColor=c0caf5&color=7a68c8&logo=git)](https://github.com/hrcmnm/noctuaplan/releases)
[![License](https://img.shields.io/github/license/hrcmnm/noctuaplan?style=for-the-badge&labelColor=414868&logoColor=c0caf5&color=8c76cc&logo=opensourceinitiative)](LICENSE)

> A self-hosted, file-backed WBS and Gantt project planner. Your projects are plain
> YAML files on your own disk, and plugins can extend it.

![NoctuaPlan split view with task grid and Gantt chart](docs/screenshots/split-view.png)

*Split view — editable task grid alongside the Gantt timeline.*

![NoctuaPlan Gantt view with critical path and dependencies](docs/screenshots/gantt-view.png)

*Gantt view — dependencies, critical path, milestones, baselines and progress.*

![NoctuaPlan grid view in the light theme](docs/screenshots/grid-view.png)

*Grid view in the light theme — custom columns, checkboxes and roll-ups.*

</div>

## Fair Warning

I built this for myself, and an AI did most of the typing while I supervised with
beer. It works on my machine, which is legally a miracle. If it gets hungry and
eats your project file—or throws up modern art all over your YAML—**that’s
between you, God, and `git reflog`.** Provided "as-is" with zero warranty—use at
your own risk and keep backups.

NoctuaPlan is free software under the [MIT License](LICENSE). It is an
independent open-source project, not affiliated with or endorsed by any
commercial software vendor. All product and company names that appear
anywhere are trademarks of their respective owners and are used only to
describe file or tool compatibility.

## Download

- [Latest release](https://github.com/hrcmnm/noctuaplan/releases)
- Or clone the repository: see [Quick start](#quick-start)

## Contents

- [Documentation](#documentation)
- [Features](#features)
- [Quick start](#quick-start)
- [Know before you run it](#know-before-you-run-it)
- [Plugins and Git Sync](#plugins-and-git-sync)
- [Working with files](#working-with-files)
- [Keyboard](#keyboard)
- [Configuration](#configuration)
- [Podman](#podman)
- [Testing](#testing)
- [Layout](#layout)
- [License and third-party software](#license-and-third-party-software)

## Documentation

The [NoctuaPlan wiki](docs/wiki/README.md) has user guides, the architecture,
design decisions and future work. See also the [project file format](docs/file-format.md)
and the [plugin guide](docs/plugins.md).

## Features

- Editable task grid with hierarchy and automatic WBS codes, beside a Gantt chart
- Finish-to-start, start-to-start, finish-to-finish and start-to-finish dependencies with lag or lead
- Critical path, baselines, milestones and roll-ups
- Working-day calendar with holidays, and custom columns
- One YAML file per project; edits made on disk are picked up automatically
- Export to YAML or a self-contained interactive HTML report
- Dark and light themes
- Plugins with their own UI and optional backend; you review every change before it is applied
- Built-in **Git Sync** to pull and push a project from any git server

The core app works offline: it loads no scripts, fonts or other assets from the
internet and sends no telemetry. Plugins are the exception. The built-in **Git
Sync** plugin connects to the git server you give it, and the backend of any
plugin you install can connect anywhere.

## Quick start

Requirements: [Task](https://taskfile.dev) 3 (`v3.55.0` or newer), plus Docker
with Compose v2 or [Podman](#podman). Install Task with
`go install github.com/go-task/task/v3/cmd/task@v3.55.0` or a package manager.
The first build downloads the pinned base images and packages; running it needs
no network.

```sh
git clone https://github.com/hrcmnm/noctuaplan.git && cd noctuaplan
task up          # http://localhost:8080
```

| Command | |
| --- | --- |
| `task` | list all tasks |
| `task up` / `task down` | start / stop; `./data` is never touched |
| `task logs`, `task restart` | follow logs, restart |
| `task dev` | hot reload at http://localhost:5173 |
| `task test` | unit, integration and component tests with coverage, formatting and type checks |
| `task test-e2e` | browser tests in headless Chromium |
| `task test-all` | both of the above |
| `task clean` | remove containers, images and local build output |
| `task clean-data` | delete all projects (asks first) |

`task clean` leaves Docker's shared BuildKit cache alone, because it also holds
other projects' layers; `docker builder prune` clears it.

`task up` starts with no projects. `task dev` and the test suite seed a sample
project into an empty data directory (`SEED_SAMPLE=1`).

## Know before you run it

- **No login.** Anyone who can reach the port can read, change and delete every
  project. Keep it on `127.0.0.1` (the default).
- **Plugin backends are ordinary programs** with the same permissions as the
  NoctuaPlan server, including direct access to project files and the network.
  Install only plugins you trust.
- **Git Sync uses a beta library** (go-git v6). Keep your repositories backed up.
- **Early software.** Browser tests run in Chromium only.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Plugins and Git Sync

NoctuaPlan ships the built-in **Git Sync** plugin. It synchronizes the open
project with one YAML file in a git repository over HTTPS, HTTP, SSH or
`git://`. Both SHA-1 and SHA-256 repositories are supported. Its Connect
button lists branches and tags and shows a selectable
repository file tree; public HTTP repositories can be browsed and pulled
without credentials, while write credentials are requested only when pushing
requires them. Push never merges or force-pushes: if the remote file changed
since the last sync, NoctuaPlan shows a conflict instead of overwriting it. Pull
shows a review with **Overwrite this project**, **Import as new project** and
**Cancel**.

Git Sync settings, SSH private keys, pinned SSH host-key fingerprints and sync
baselines are stored in an encrypted vault at `data/vault/vault.json`. The
first use creates a vault password; it cannot be recovered, and resetting the
vault loses the stored settings and keys. HTTPS credentials and SSH passphrases
are entered only when needed and live only until the plugin window closes. See
[docs/plugins.md](docs/plugins.md#git-sync-user-guide) for provider token notes,
URL forms, conflict rules and limitations.

NoctuaPlan can also run optional, developer-installed third-party plugins from
`./plugins` (or `PLUGIN_DIR`). Each plugin gets a sidebar button that opens its
sandboxed UI directly. A plugin can read a canonical copy of the open project,
offer files for explicit saving, and use an optional backend executable for
two-way sync with external services. Project updates always come back as YAML
for a user review. Applied changes are one normal undo step.

A backend is trusted ordinary executable code with NoctuaPlan's permissions: it
can use the network and access project files directly, so install only plugins
you trust. The normal runtime image is distroless, so backends must be static
binaries unless the image is customized. See [docs/plugins.md](docs/plugins.md)
for the author guide, vault protocol, raw protocols, apply semantics, debugging
and security limitations.

## Working with files

- Edit, `git pull` or copy files in `data/projects/` at any time; the browser
  reloads within a second or two. If you had unsaved edits, you choose between
  reloading and keeping yours as a copy.
- The format is described in [docs/file-format.md](docs/file-format.md).
- `.yaml` is the only project file format. In the sidebar, **Export project**
  asks for a format (project YAML or HTML report) and then where to save it;
  **Import project** opens a file as a new one.
- The HTML report is a single self-contained, interactive file with the project
  summary, task grid, Gantt chart, notes, filters, column picker and calendar
  details.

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

## Configuration

Copy `.env.example` to `.env`. `PLUGIN_DIR` selects the read-only third-party plugin directory (`./plugins` by default). When running the server directly rather than in the normal image, `BUILTIN_PLUGIN_DIR` selects the built-in plugin directory (`./builtin-plugins` by default). NoctuaPlan has **no login**, so it listens on
`127.0.0.1` only. Set `BIND_ADDRESS=0.0.0.0` only on a network where everyone may
read, change and delete every project — and use any unlocked plugin vault.

## Podman

Every `task` target works with Podman. It is picked automatically when Docker is
not installed (or `docker` is Podman's shim); otherwise ask for it:

```sh
task up ENGINE=podman
```

Use the same `ENGINE` for later commands (`down`, `logs`, `clean`, ...), or
`export ENGINE=podman`. Docker and Podman keep separate images and containers.

- `podman-compose` is used if installed. Otherwise `podman compose` delegates to
  Docker's Compose plugin, which needs `systemctl --user start podman.socket`.
- The same `compose.yaml` serves both engines: rootless Podman needs
  `USERNS_MODE=keep-id` so project files stay owned by you, and `task` sets it
  automatically. To run Compose without `task`, uncomment `USERNS_MODE` in
  `.env` (copy `.env.example`) and build with the health-check-preserving image
  format: `BUILDAH_FORMAT=docker podman-compose up -d --build`.
- Rootless containers stop when you log out and do not return after a reboot
  unless you run `loginctl enable-linger` and
  `systemctl --user enable podman-restart.service`. That service only restarts
  containers with `restart: always`, so change the policy in
  `compose.yaml`, or use a Quadlet unit.
- Rootless Podman cannot publish ports below 1024 by default.

## Testing

Everything runs in containers. Building the test images downloads pinned
packages; the tests themselves run without network access and never touch
`./data`.

| Layer | Where | Runner |
| --- | --- | --- |
| File format, atomic writes, conflicts, HTTP API | `cmd/`, `internal/` | `go test -race -cover` |
| WBS, scheduling, critical path, HTML export, seeded fuzz | `web/src/lib/`, `web/src/utils/` | Vitest |
| Cell editing, shortcuts, columns, filters, theme | `web/src/components/` | Vitest, Testing Library, jsdom |
| The built app in a real browser | `e2e/` | Playwright, headless Chromium |

`task test-e2e` starts a throwaway NoctuaPlan plus a real HTTP/SSH git test server
on a temporary data directory and an internal network, using `compose.test.yaml` and `Containerfile.test`. Every
browser test fails on a console error, an uncaught error or a request to another
origin. Screenshots and traces of failures are written to `test-results/`.

## Layout

| Path | |
| --- | --- |
| `cmd/`, `internal/` | Go server: file format, atomic store, watcher, API |
| `web/src/lib/` | scheduling engine (roll-ups, cascade, critical path), state |
| `web/src/components/` | Svelte 5 grid and SVG Gantt |

## License and third-party software

NoctuaPlan itself is released under the [MIT License](LICENSE), copyright (c) 2026
NoctuaPlan Contributors. The logo and colour theme are original to this project and
fall under the same license.

Open-source components, with the licenses they are distributed under. The
"Shipped" ones end up in the container image; the image keeps their license
texts in `/licenses`, and the frontend build writes `third-party-licenses.md`
next to the bundle.

| Component | Version | License | Role |
| --- | --- | --- | --- |
| [Go](https://go.dev) standard library and runtime | 1.27.5 | BSD-3-Clause | Shipped (server binary) |
| [go.yaml.in/yaml/v3](https://github.com/yaml/go-yaml) | 3.0.6 | MIT and Apache-2.0 | Shipped (YAML files) |
| [go-git/v6](https://github.com/go-git/go-git) | 6.0.0-beta.2 | Apache-2.0 | Shipped (Git Sync; beta library release) |
| [go-billy/v6](https://github.com/go-git/go-billy) | 6.0.0-beta.1 | Apache-2.0 | Shipped (in-memory git files) |
| [golang.org/x/crypto](https://pkg.go.dev/golang.org/x/crypto) | 0.62.0 | BSD-3-Clause | Shipped (Argon2id and SSH) |
| [Svelte](https://svelte.dev) | 5.61.1 | MIT | Shipped (UI runtime) |
| [marked](https://github.com/markedjs/marked) | 18.4.2 | MIT | Shipped (Markdown notes) |
| [DOMPurify](https://github.com/cure53/DOMPurify) | 3.5.1 | MPL-2.0 OR Apache-2.0 | Shipped (notes sanitising) |
| [Inter](https://rsms.me/inter/) via `@fontsource-variable/inter` | 5.3.2 | SIL OFL-1.1 | Shipped (font files) |
| [Distroless](https://github.com/GoogleContainerTools/distroless) `static` | debian13 | Apache-2.0 (plus the licenses of the Debian files it contains) | Shipped (runtime base image) |
| [Vite](https://vite.dev) | 8.4.4 | MIT | Build and dev only |
| [@sveltejs/vite-plugin-svelte](https://github.com/sveltejs/vite-plugin-svelte) | 7.3.3 | MIT | Build and dev only |
| [TypeScript](https://www.typescriptlang.org) | 6.0.3 | Apache-2.0 | Build and test only |
| [svelte-check](https://github.com/sveltejs/language-tools) | 4.8.1 | MIT | Test only |
| [Vitest](https://vitest.dev) | 5.1.2 | MIT | Test only |
| [yaml](https://eemeli.org/yaml/) (JavaScript) | 2.9.1 | ISC | Test only |
| [@vitest/coverage-v8](https://vitest.dev) | 5.1.2 | MIT | Test only |
| [Testing Library](https://testing-library.com): dom, svelte, user-event | 10.4.2, 5.4.2, 14.6.15 | MIT | Test only |
| [jsdom](https://github.com/jsdom/jsdom) | 31.3.0 | MIT | Test only |
| [Playwright](https://playwright.dev) and its browser image | 1.66.1 | Apache-2.0 (the image also contains browsers and Ubuntu under their own licenses) | Test only |

Packages that these tools pull in are covered by `web/package-lock.json` and
`e2e/package-lock.json`; at the time of writing they are MIT, ISC, BSD-2-Clause,
BSD-3-Clause, Apache-2.0, BlueOak-1.0.0, OFL-1.1 and MPL-2.0 (Lightning CSS, used
by Vite, is MPL-2.0). None of them ends up in the shipped image except as listed
above.

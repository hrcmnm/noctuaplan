[Wiki home](README.md)

# Testing and development

Everything needed for normal verification runs in containers. Tests are designed not to touch the developer's real `./data` directory.

## Task targets

Run `task` or `task help` for the live list. Current targets from `Taskfile.yml`:

| Target | What it does |
| --- | --- |
| `task` / `task help` | lists tasks |
| `task build` | builds production image |
| `task up` / `task run` | build if needed, start background container, wait for health, print URL/data path |
| `task where` | prints running URL and project file directory |
| `task down` / `task stop` | stop/remove compose containers, keeping project files |
| `task restart` | restart container and print URL |
| `task logs` | follow logs |
| `task dev` | hot-reload dev API + Vite server |
| `task test` | runs `test-go` then `test-web` |
| `task test-go` | formatting, vet, race tests and Go coverage in a networkless container |
| `task test-web` | Svelte/type checks and Vitest coverage in a networkless container |
| `task test-e2e` | browser tests in isolated compose project with real git server |
| `task test-all` | `test` then `test-e2e` |
| `task clean` | remove containers/images/build outputs, never `./data` |
| `task clean-data` | delete project YAML files after typing `delete` |

Use `ENGINE=podman` consistently for Podman.

## Development loop

```sh
task dev
```

Open:

```text
http://localhost:5173
```

The dev compose stack contains:

- API container running `scripts/dev-api.sh`;
- Vite container serving `web/` with hot reload.

`dev-api.sh` polls Go/embedded asset inputs once per second, rebuilds and restarts the API after changes. It also copies/builds the Git Sync backend into a temporary built-in plugin directory. `SEED_SAMPLE=1` creates sample data in an empty dev data directory.

The Vite server uses `API_URL=http://api:8080` for proxying. Frontend dependencies are installed in the image one directory above the mounted source so mounting `./web` does not hide `node_modules`.

## Test layers

| Layer | Location | Runner | Coverage focus |
| --- | --- | --- | --- |
| Go unit/integration | `cmd/`, `internal/`, `pluginsdk/`, `builtin/git-sync/` | `go test -race -cover` | model, store, HTTP, vault, plugin scan/runner, git sync |
| frontend pure logic | `web/src/lib/`, `web/src/utils/` | Vitest | WBS, dependencies, scheduling, critical path, export, save/diff/protocol |
| frontend components | `web/src/components/` | Vitest + Testing Library + jsdom | editing, keyboard, view behavior, plugins |
| browser end-to-end | `e2e/` | Playwright Chromium | real app workflows and git sync |
| seeded/fuzz-style logic | `web/src/utils/fuzz.test.ts` and related tests | Vitest | scheduler/serialization edge cases |

### `task test-go`

The `test-go` image runs `scripts/test-go.sh`:

1. `gofmt -l` must be empty;
2. `go vet ./...`;
3. `go test -race -count=1 -cover ./...`;
4. prints total statement coverage.

The container runs with `--network none`.

### `task test-web`

The `test-web` image runs:

```sh
npm run check
npm run test:unit -- --coverage.reportsDirectory=/tmp/coverage
```

`npm run check` uses `svelte-check --fail-on-warnings`. This also runs with no network.

### `task test-e2e`

The e2e compose project has three services:

- `noctuaplan` — throwaway production-like app;
- `git` — real git HTTP/SSH test server;
- `e2e` — Playwright runner.

Properties:

- no published ports;
- internal Docker/Podman network (`internal: true`);
- temporary `E2E_DATA`/`E2E_PLUGINS` directories created by Task and deleted by deferred cleanup;
- one Playwright worker, no retries;
- fixed viewport 1600×900, UTC timezone, `en-US` locale;
- screenshots/traces retained on failure under `test-results/`.

The Taskfile runs the suite once, restarts NoctuaPlan, then runs `vaultrestart.spec.ts` with `VAULT_RESTART_AFTER=1` to cover vault behavior across server restart.

## Browser hygiene fixture

Every e2e test uses an automatic fixture that fails the test on:

- browser console errors;
- uncaught page errors;
- HTTP(S) requests to an origin other than the app under test.

This catches accidental external runtime dependencies and unexpected application errors.

## Real git test server

`internal/gittest` starts real `git` binaries behind HTTP and SSH transports for integration/e2e tests. It supports repository fixtures needed by Git Sync tests, including SHA-1/SHA-256 object formats, authentication modes, SSH keys/host keys and hooks.

The production NoctuaPlan runtime does **not** use this server or the git binary; it uses go-git in memory. The test server exists to verify behavior against real git protocol implementations.

Covered Git Sync behaviors include:

- connect/list branches/tags/default branch/empty repo;
- file-tree browsing;
- pull/push;
- lightweight and annotated tags;
- public-read/auth-write behavior;
- wrong credentials;
- unknown/changed SSH host keys;
- encrypted SSH keys/passphrases;
- non-fast-forward/race conflicts;
- remote hook rejection;
- `.gitignore`-matched project paths;
- preservation of unrelated files, executable bits and symlinks;
- SHA-1 and SHA-256 variants over HTTP, with key connect/pull/push coverage over SSH.

## Writing tests

### Go

Use normal `*_test.go` files near the package. Prefer integration tests that exercise real filesystem/server behavior over testing only implementation details. Existing tests use temporary directories and must not depend on `./data`.

Run the narrow test locally only if your environment already has Go dependencies; the supported repo-wide verification is `task test-go` because it includes formatting/vet/race/coverage in the pinned container.

### Frontend

Vitest tests live beside source files. Examples:

- pure scheduling: `web/src/utils/scheduler.test.ts`;
- WBS/outline: `web/src/utils/wbs.test.ts`;
- components: `web/src/components/editing.test.ts`;
- plugin protocol/session: `web/src/lib/plugins/*.test.ts`;
- Git Sync UI script unit tests: `web/src/lib/gitsync.test.ts`.

Use Testing Library for visible behavior. Avoid mocking so deeply that the test only verifies itself; component tests use the real `App` state where practical.

### End-to-end

Specs live directly under `e2e/`. Shared helpers are in `e2e/fixtures.ts`.

Guidelines visible in the current suite:

- one worker and deterministic order;
- fixed clock for schedule-sensitive tests;
- import fixture projects through the UI where practical;
- inspect resulting YAML in the temporary `/data` mount;
- verify both UI state and file/git state;
- no sleeps when an expectation can poll;
- keep external network disabled.

## Debugging

### Application logs

```sh
task logs
```

Plugin backend stderr tails are logged after failed runs. Store/vault maintenance failures after already successful project operations are logged rather than rewriting API success into failure.

### Browser

Use developer tools on the Vite dev server or production UI. The toolbar status, toast text and dialogs are usually the first indication of save/conflict state.

### Direct API

Remember the write header:

```sh
curl -H 'X-NoctuaPlan: 1' http://localhost:8080/api/projects
```

(For this GET the header is harmless; it is required for writes.)

### Git Sync backend

Because stdout is protocol, debug with stderr or tests. Do not add print statements to stdout. The plugin backend can also be exercised through integration tests in `builtin/git-sync/main_test.go`.

## Commit conventions visible in git history

The repository uses conventional-commit-like prefixes. Examples from `git log`:

```text
feat: add interactive HTML export and unify export flow
fix: use root container IDs for rootless Docker
test: add full-stack Go, Vitest, and containerized Playwright E2E test suite
chore: move E2E orchestration into Taskfile
docs: document plugins, the vault and Git Sync
build: ship built-in plugins and extend dev and e2e stacks
```

Scoped examples include:

```text
feat(plugins): add plugin discovery, backend runner and SDKs
feat(vault): add password-encrypted store for plugin settings
feat(server): expose plugin, preview and vault endpoints
feat(web): host plugins with reviewed, undoable project updates
feat(git-sync): add built-in two-way git synchronization plugin
```

Keep changes focused. Formatting is enforced by `gofmt` and frontend checks; there is no separate documented linter beyond vet/svelte-check.

## Dependencies and licences

### Go direct dependencies

| Dependency | Use |
| --- | --- |
| `go.yaml.in/yaml/v3` | YAML decoding/encoding |
| `golang.org/x/crypto` | Argon2id and SSH primitives |
| `github.com/go-git/go-git/v6` | git transport/object operations (currently beta) |
| `github.com/go-git/go-billy/v6` | in-memory filesystem abstraction |

### Frontend runtime dependencies

| Dependency | Use |
| --- | --- |
| `svelte` | UI framework |
| `marked` | Markdown parsing for notes/report |
| `dompurify` | sanitization |
| `@fontsource-variable/inter` | bundled font |

### Test/build dependencies

Vite, TypeScript, Vitest, Testing Library, jsdom, Playwright, YAML parser and coverage tooling are development dependencies. Exact versions are pinned in `web/package-lock.json` and `e2e/package-lock.json`; base images are digest-pinned in `Containerfile`.

The production image copies licences/notices for Go, NoctuaPlan and Go modules into `/licenses`. The build enumerates modules with `go list -m` and copies top-level `LICENSE`/`COPYING`/`NOTICE` files when present.

## Continuous integration

No `.github/` workflows or other CI configuration are present in the repository tree at the time of writing. Verification is currently local/containerized through the Task targets. Adding CI is a realistic future-work item.

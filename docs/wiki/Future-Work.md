[Wiki home](README.md)

# Future work

Everything on this page is a **proposal or possible direction**, not a commitment and not implemented behavior. Each item cites the current gap in code. Ordering is not a roadmap.

## Task-level three-way merge

**Motivation.** External file edits, multi-editor use and Git Sync conflicts currently stop at detection. Users must choose/copy/resolve externally.

**Sketch.** Parse base/current/their documents and merge stable task IDs field-by-field. Detect hierarchy/order moves separately from field edits. Present conflicts in the review UI. Start with non-overlapping edits and explicit conflict choices.

**Where.** `web/src/lib/plugins/diff.ts` already computes two-way differences; conflict handling is in `app.svelte.ts`; validation in `internal/model` would remain the safety net.

**Risk.** Semantic hierarchy/order merge is hard. A wrong automatic merge is worse than no merge. Requires careful undo/save semantics and extensive fixtures.

## Jira or other tracker plugin

**Motivation.** The plugin backend design explicitly anticipates services whose browser APIs/CORS policies make direct iframe calls impractical. A tracker plugin could import/update issues as tasks.

**Sketch.** Backend action reads project snapshot, maps tracker issues to tasks/custom columns, proposes YAML. Write-back actions should occur only after user review or be idempotent/external-state-aware. Store instance URL and auth metadata carefully; decide whether tokens belong in vault state.

**Where.** new user plugin under `plugins/` using `pluginsdk`; no core change required for a first version.

**Risk.** External side effects are not undone by NoctuaPlan review/undo. API rate limits, pagination, custom field mapping and credential safety are significant.

## Custom CA support

**Motivation.** TLS interception/appliances and private git servers with private certificate authorities currently produce `tls_certificate`; the backend reports that custom CAs are unsupported.

**Sketch.** Add explicit configuration for CA bundle paths or PEM content, pass through plugin backend environment/process setup, and document exact trust scope. Prefer per-host or deployment-level configuration over a global “disable verification”.

**Where.** `backendEnv` in `internal/plugins/run.go` already passes `SSL_CERT_FILE`/`SSL_CERT_DIR` if present; go-git transport setup in `builtin/git-sync` would need verification of what it honors.

**Risk.** Misconfiguration can silently broaden trust. Must never become an insecure-skip-verify checkbox.

## Move from go-git v6 beta to stable

**Motivation.** SHA-256 support required the beta `v6.0.0-beta.2` line. Beta APIs and behavior can change.

**Sketch.** Track go-git v6 stable releases, upgrade go-billy/gcfg together, rerun the full SHA-1/SHA-256 HTTP/SSH matrix, re-check error classification and non-fast-forward protection after every upgrade.

**Where.** root `go.mod`, `builtin/git-sync/main.go`, `main_test.go`.

**Risk.** Behavior differences in transport/protocol negotiation can regress real providers even when unit tests pass. Keep broad integration tests.

## Large-repository performance and shallow push behavior

**Motivation.** Git Sync clones/fetches in memory. Very large repositories can cost memory/time even when only one file is needed.

**Sketch.** Measure object memory and depth behavior on large fixtures. Investigate whether shallow push/fetch support in go-git v6 is sufficient for all operations, especially initial empty repos and conflict detection. Cache nothing persistently unless cache invalidation/security is designed.

**Where.** `builtin/git-sync` clone/fetch/push paths; `internal/gittest` can generate fixtures.

**Risk.** Shallow history can conflict with fast-forward/base verification expectations. Memory-backed large repos may hit container memory limits before network limits.

## Authentication and multi-user support

**Motivation.** Currently anyone reaching the port has full access. This blocks safe shared deployment.

**Sketch.** Decide first whether NoctuaPlan wants to be multi-user at all. Possible stages: external proxy auth documentation, single shared password, per-user sessions/roles, per-project authorization. CSRF header remains necessary but not sufficient.

**Where.** every route in `internal/server`; project ownership in `store`; UI identity/sharing assumptions throughout frontend.

**Risk.** Auth retrofit touches every endpoint and file permission assumption. Multi-user simultaneous editing still needs conflict/merge policy.

## Vault auto-lock and password change

**Motivation.** The vault remains unlocked until explicit lock or server restart. There is also no implemented password-change flow.

**Sketch.** Add configurable/idle auto-lock in server memory and a re-encrypt operation requiring old password. Ensure in-flight plugin actions finish or fail predictably.

**Where.** `internal/vault`, `web/src/components/PluginWindow.svelte`, server vault endpoints.

**Risk.** Auto-lock can surprise long-running actions if state is read late; password change must be atomic to avoid corrupting all entries.

## Plugin backend resource limits and sandboxing

**Motivation.** Backend executables currently inherit broad server permissions. Protocol timeouts limit duration but not CPU, memory, filesystem or network use.

**Sketch.** Container-aware resource constraints, perhaps separate helper container/VM, seccomp/unshare/cgroup policies where portable, or declarative backend permissions. At minimum document and measure current exposure more precisely.

**Where.** `internal/plugins/run.go`, compose/container runtime configuration, plugin manifest/capability model.

**Risk.** Linux-only sandboxing harms portability; rootless Docker/Podman capabilities differ; overpromising a sandbox is dangerous.

## Firefox/Safari and Podman compatibility testing

**Motivation.** Current browser e2e uses Chromium only. Podman support is implemented but not continuously verified in the same way as the primary path.

**Sketch.** Add Playwright Firefox/WebKit projects where feasible and an optional Podman test job. Separate genuinely browser-specific failures from test-harness limitations.

**Where.** `e2e/playwright.config.ts`, `Containerfile.test`, Taskfile engine selection.

**Risk.** WebKit/Firefox in containers increase image size/time; File System Access API differences require fallback testing rather than uniform expectations.

## CI pipeline

**Motivation.** No `.github` workflow or other CI configuration exists in the repository at the time of writing. Contributors must remember local containerized verification.

**Sketch.** CI job running `task test` and ideally `task test-e2e` in a Docker-capable runner. Pin tool versions through the same Task/container path. Publish coverage as artifacts without making flaky browser tests optional.

**Where.** new CI configuration outside current source; no application code dependency.

**Risk.** CI container-in-container/rootless differences can produce false failures. E2E runtime cost may be high.

## Plugin installation, packaging and versioning

**Motivation.** Installing a plugin currently means manually copying a directory containing an executable. There is no signed package format, update flow or compatibility metadata beyond manifest/API versions.

**Sketch.** Define an archive format, checksum/signature story, install/uninstall UI, compatibility range and version pinning. Keep the scan/manifest format as the runtime contract.

**Where.** `internal/plugins` scan/load, sidebar UI, server plugin endpoints.

**Risk.** Easy installation increases malware risk. Signing/key distribution is a product problem, not just a file-format problem.

## Authenticated vault name-to-entry mapping

**Motivation.** The plaintext `plugin/slug` mapping is not authenticated. Write access to the vault file could remap names even though contents remain encrypted.

**Sketch.** Include mapping keys in authenticated data or maintain an encrypted/authenticated index. Migration must handle existing vaults and locked rename/delete behavior, which currently works because random entry IDs are independent of slug.

**Where.** `internal/vault/vault.go`, especially `RenameProject`, `DeleteProject`, `encryptEntryLocked` and `decryptEntryLocked`.

**Risk.** Authenticating slug-derived names makes locked renames difficult or impossible unless additional key-hardening/index design is added. Migration mistakes can make vaults unreadable.

## Schema migration framework

**Motivation.** Only `schema_version: 1` exists. Any future format evolution currently has no migration path.

**Sketch.** Add versioned decoders/migrations, explicit write policy and tests for unknown/newer versions. Decide whether migrations write immediately or only after user confirmation.

**Where.** `internal/model`, store load/save paths, import/preview endpoints.

**Risk.** Auto-migrating user files can destroy forward compatibility. Migration bugs affect every project, not just new features.

## Collaborative editing or presence

**Motivation.** Current concurrency is optimistic conflict detection for a effectively single-editor workflow.

**Sketch.** This is a large architectural direction: operation log, server-side document state, CRDT/OT or locking, identity/auth, and merge-aware UI. Do not confuse it with simple task merge.

**Where.** cross-cutting replacement of whole-document save in `app.svelte.ts`/`internal/server`/`store`.

**Risk.** Very high complexity and a different product shape. Should not be started piecemeal.

## Accessibility and mobile adaptation

**Motivation.** The grid is keyboard-capable and uses ARIA roles in key widgets, but the UI is fundamentally desktop-oriented. Small screens and assistive-technology coverage are not explicitly tested.

**Sketch.** Audit focus order, grid semantics, announcements, drag alternatives and touch interactions. Add automated accessibility checks where meaningful, then manual screen-reader testing.

**Where.** `Workspace`, `GridBody`, `GanttBody`, dialogs and plugin review components.

**Risk.** A dense spreadsheet/Gantt cannot become mobile-friendly through CSS alone; interaction redesign may be needed.

## Export/interchange formats

**Motivation.** Current implemented formats are NoctuaPlan YAML and HTML report. Users may need CSV, PDF, iCalendar or tracker-specific interchange.

**Sketch.** Prefer plugins for optional exporters using the `files` capability. Core should keep canonical YAML stable. Any lossy export must be labelled as such.

**Where.** `web/src/utils/htmlExport.ts` as an example of self-contained export; plugin artifact flow for generated files.

**Risk.** Importing lossy formats can create a false impression of full project fidelity. Time-zone/calendar semantics are easy to get wrong.

## Performance at large project sizes

**Motivation.** Whole-document clone/save and full schedule recomputation are simple but may become costly for very large projects.

**Sketch.** Profile before optimizing. Candidate work includes structural sharing, incremental schedule caching, save compression/debounce tuning, or virtualization measurements. Preserve immutable undo semantics.

**Where.** `app.svelte.ts`, `schedule.ts`, `tree.ts`, virtualized `Workspace`.

**Risk.** Incremental scheduling bugs are subtle. Do not trade correctness for benchmark-driven micro-optimizations.

## Better plugin UX surfaces

**Motivation.** Plugins currently open one centered modal. Some integrations benefit from panels, menu commands or project-level badges.

**Sketch.** Extend manifest with explicit UI surface declarations and host APIs, keeping backwards compatibility. Any new surface needs capability/consent design.

**Where.** `Sidebar.svelte`, `PluginWindow.svelte`, protocol in `web/src/lib/plugins/protocol.ts`.

**Risk.** More surfaces multiply security/UX review complexity and can clutter the core planner.

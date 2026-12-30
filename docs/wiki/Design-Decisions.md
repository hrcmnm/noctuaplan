[Wiki home](README.md)

# Design decisions

These are architecture-decision records for the current implementation. They explain why the code looks the way it does. “Evidence” points to implementation locations; consequences include honest downsides.

> **How to read these.** They were written after the fact. The plugin and Git Sync choices (ADR 7 onwards) largely follow the project owner's stated requirements. For the earlier core choices (ADR 1–6), the reasoning and alternatives are inferred from the code and docs, not taken from a record made at the time.

## ADR 1: YAML files are the database

**Context.** Users should be able to inspect, back up, diff, edit and version project data without an application-specific database server.

**Decision.** Store one schema-version-1 YAML file per project under `data/projects/`. Treat the filesystem as the source of truth.

**Why.** YAML is hand-editable, portable and fits the application's local/self-hosted model. A strict schema and canonical writer keep files predictable.

**Consequences.** Concurrent multi-user editing is limited; comments are not preserved; filesystem semantics matter; malformed external edits must be surfaced rather than hidden.

**Evidence.** `internal/store`, `internal/model`, `docs/file-format.md`.

**Alternatives considered.** SQLite/Postgres would improve transactions and queries but hide state behind a database and complicate the backup/edit-story.

## ADR 2: Flat task list in outline order, with derived WBS and computed dates

**Context.** Hierarchy can be represented as nested objects or as flat rows with parent references. WBS/row numbers can be stored or derived.

**Decision.** Store flat tasks in pre-order with optional `parent_id`. Derive row number, depth, WBS and schedule dates. Store stable IDs, not WBS references, in dependencies.

**Why.** This matches grid editing, makes moves simple, avoids renumbering stored dependency references, and keeps display position deterministic.

**Consequences.** Files must be normalized into outline order; invalid parent loops need explicit validation; moving rows changes displayed WBS even though IDs remain stable.

**Evidence.** `internal/model.normalizeTasks`, `web/src/lib/tree.ts`, `web/src/lib/schedule.ts`.

**Alternatives considered.** Nested YAML mirrors hierarchy visually but makes reordering/subtree operations and schema validation more awkward.

## ADR 3: Optimistic concurrency with content revisions and file watching

**Context.** Files can change both inside and outside the app. Locking files across editors/platforms is unreliable, especially through container bind mounts.

**Decision.** Use SHA-256 of exact file bytes as revision. Browser saves send `If-Match`; server compares current bytes before writing. Poll the project directory once per second and notify browsers over SSE.

**Why.** Detecting change is more portable than preventing it. Content hashes avoid mtime-only false positives/negatives.

**Consequences.** There is no merge; conflicts require user action. Polling adds up to about a second of latency. A hash is not a human-meaningful version number.

**Evidence.** `internal/store/store.go`, `internal/store/watch.go`, `internal/server/server.go`, `web/src/lib/app.svelte.ts`.

**Alternatives considered.** inotify/fanotify alone is not portable across all bind mounts; exclusive file locks are not respected consistently by external editors.

## ADR 4: No login; loopback plus Host/header guards

**Context.** The first deployment target is a local single-user app. Multi-user identity would affect every endpoint and UI flow.

**Decision.** Do not implement authentication. Bind to loopback by default, check Host headers for DNS rebinding resistance, and require `X-NoctuaPlan` on writes as a CSRF barrier.

**Why.** This matches the intended trust boundary honestly instead of pretending a weak login is meaningful access control.

**Consequences.** Network exposure is dangerous and explicitly documented. Anyone reaching the port has full control. This is unsuitable for multi-user deployment without an external authentication boundary or future first-class auth.

**Evidence.** `cmd/noctuaplan/main.go`, `internal/server/server.go`, README/.env warnings.

**Alternatives considered.** Built-in users/sessions or reverse-proxy-only auth. Both remain possible future work; neither is currently implemented.

## ADR 5: Container-first, distroless runtime, no runtime internet assets

**Context.** The app should be reproducible and easy to run locally without installing Go/Node toolchains.

**Decision.** Multi-stage pinned container build. Compile static Go binaries, embed frontend assets, run a distroless image as nonroot, and bundle fonts/assets rather than loading CDN resources.

**Why.** Small attack surface, reproducible runtime, and offline behavior after build.

**Consequences.** First build downloads pinned images/packages. Debugging inside the production image is limited because it has no shell. Container/UID integration is a recurring portability concern.

**Evidence.** `Containerfile`, `compose.yaml`, e2e hygiene fixture.

**Alternatives considered.** Native binaries/packages and richer base images. They are more flexible for debugging but less uniform for the primary workflow.

## ADR 6: Svelte state in the browser plus whole-document save

**Context.** Scheduling is interactive and highly client-side: every keystroke can alter dates, roll-ups, critical path and rendering.

**Decision.** Keep the editable document in a Svelte 5 state class, compute schedules in the browser, mutate immutable snapshots, and save the whole canonical document with revision checking.

**Why.** Immediate feedback, simple undo model, no per-cell server round trip, and one clear conflict boundary.

**Consequences.** Very large projects have whole-document serialization cost; simultaneous editors cannot merge; object identity is important and accidental mutation would break dirty/undo semantics.

**Evidence.** `web/src/lib/app.svelte.ts`, `web/src/lib/schedule.ts`, `web/src/lib/history.ts`.

**Alternatives considered.** server-side scheduling/operational transforms/per-cell patches. These support collaboration better but add substantial complexity.

## ADR 7: Plugins as sandboxed iframe UI plus per-action backend process

**Context.** Browser-only plugins cannot reliably implement integrations such as Jira Cloud or git synchronization: browser calls can be blocked by the external service's browser/CORS policy, and git needs protocol/object machinery not naturally available in a sandboxed iframe.

**Decision.** Split plugins into a sandboxed iframe UI and an optional backend executable spawned once per action. The host mediates every privileged operation. The backend protocol is stdin JSON + stdout NDJSON.

**Why.** The UI remains isolated while real integration work happens server-side. Per-action processes avoid daemon lifecycle/state management and make timeout/cancellation straightforward.

**Consequences.** Backend plugins are trusted server-side executables, not sandboxed extensions. Starting processes has overhead. Plugin authors must respect a strict protocol. Arbitrary backend trust was consciously accepted by the project owner in favor of usefulness.

**Evidence.** `internal/plugins/run.go`, `web/src/components/PluginWindow.svelte`, `docs/plugins.md`.

**Alternatives considered.** Browser-only plugins; WASM plugins; long-running daemons; embedding every integration in core. Each fails either capability, lifecycle or maintainability goals for the current design.

## ADR 8: No server-side daemon plugins

**Context.** Some plugin systems expose persistent background processes.

**Decision.** Do not support daemon plugins. Every action starts a process, receives one request, emits progress/terminal event and exits.

**Why.** Lifecycle is easy to reason about; cancellation/timeout can kill a process group; no stale plugin process survives the window/server; state belongs in encrypted vault or external systems.

**Consequences.** Backends cannot maintain sockets or caches across actions except through their own external mechanisms. Repeated actions pay startup cost.

**Evidence.** `internal/plugins/run.go`.

**Alternatives considered.** supervised daemon protocol. It could improve latency and streaming integrations but requires lifecycle supervision, crash policy and privilege design.

## ADR 9: Project changes sent through the plugin API are reviewed and applied as one undo step

**Context.** A plugin can generate bad or unwanted project data. Users need a trust boundary and a recovery path.

**Decision.** `propose` validates YAML, checks staleness, computes a diff, displays review, and applies through the normal mutation path only after user choice. Import as new project is separate. Applied reviews are one undo step.

**Why.** Keeps project integrity centralized in model validation and preserves user agency.

**Consequences.** This governs the plugin API only. A backend executable runs with the server's permissions and could edit project files on disk without review. Interactive flows cannot silently batch-update projects through the API. Plugins must handle rejection/staleness. External side effects remain outside this protection.

**Evidence.** `web/src/components/PluginWindow.svelte`, `web/src/lib/plugins/diff.ts`.

**Alternatives considered.** capability-gated direct writes. Faster but unsafe and inconsistent with the review-first UX.

## ADR 10: One sidebar button per plugin, opening directly without a consent screen

**Context.** Capabilities need visibility, but repeated consent prompts create friction.

**Decision.** The sidebar exposes one button per valid plugin. Clicking opens the plugin modal directly; the modal header displays capability descriptions. There is no separate “are you sure?” screen.

**Why.** User plugins are already an explicit installation act; the capability header keeps powers visible without repetitive friction.

**Consequences.** Users may underestimate backend trust because installation is the only strong consent point. Capability text is descriptive, not enforced as a security boundary for backend behavior.

**Evidence.** `web/src/components/Sidebar.svelte`, `PluginWindow.svelte`.

**Alternatives considered.** per-run consent, install-time permission dialogs. Either could be added, but neither exists now.

## ADR 11: Centered modal rather than docked plugin panel

**Context.** Plugins need enough UI room without destabilizing the grid/Gantt layout.

**Decision.** Plugins open in a centered modal dialog. Reviews appear in the same window and conceal the iframe while active.

**Why.** Modal focus makes review/alert flow explicit and avoids complex responsive interactions with split panes.

**Consequences.** Users cannot interact with the project grid while a plugin is open; long side-by-side comparison workflows are limited.

**Evidence.** `PluginWindow.svelte` dialog styling.

**Alternatives considered.** docked side panel or separate page. Future plugin UX could revisit this for larger workflows.

## ADR 12: Git Sync built into the image

**Context.** Git synchronization is core to the file-backed philosophy, but user plugin installation is an extra step.

**Decision.** Ship Git Sync as a built-in plugin in `/app/builtin-plugins`, while keeping it on the same plugin architecture as user plugins.

**Why.** Demonstrates and exercises the plugin system, provides first-class sync behavior, and avoids special-case project-write paths in core.

**Consequences.** The production image includes git-sync code even for users who never use it. Built-in IDs cannot be overridden by user plugins.

**Evidence.** `builtin/git-sync`, `Containerfile`, `internal/plugins.ScanMerged`.

**Alternatives considered.** separate downloadable plugin. More modular but harder to discover/test and easier to version-skew.

## ADR 13: go-git instead of a git binary; move to v6 beta for SHA-256

**Context.** The distroless production image should not need a git executable. Real-world hosting includes SHA-256 repositories. go-git v5's SHA-256 support was build-tag constrained in a way incompatible with supporting both object formats in one binary.

**Decision.** Use go-git library operations in memory, not shelling out to git. Migrate to go-git `v6.0.0-beta.2` because it supports SHA-1 and SHA-256 at runtime in one binary.

**Why.** Keeps distroless/no-runtime-git design while covering both object formats.

**Consequences.** v6 is a beta dependency. API behavior had to be re-tested rather than assumed. Compatibility risk is real and tracked as future work to move to stable.

**Evidence.** `builtin/git-sync/go.mod` usage in root `go.mod`, `main.go`, integration matrix in `main_test.go`.

**Alternatives considered.** shipping git CLI (violates minimal runtime and still needs integration), v5 build-tag hack or dual binaries (cannot provide one clean dual-format runtime), staying SHA-1-only (fails real repositories). The project deliberately accepted beta risk.

## ADR 14: SSH key selected in the UI, not filesystem path or mounted `~/.ssh`

**Context.** Container paths and host user SSH directories do not map cleanly across Docker/Podman/rootless deployments.

**Decision.** Let the user choose a private key file in the plugin UI and store its content encrypted in the vault. Do not reference host paths or mount `~/.ssh`.

**Why.** Explicit, portable and protected at rest. Avoids silently exposing all host SSH keys to the container.

**Consequences.** Users must select/copy keys into NoctuaPlan rather than using existing agents. There is no ssh-agent integration. Keys remain until removed/reset.

**Evidence.** `builtin/git-sync/app.js`, backend key handling, vault storage.

**Alternatives considered.** mounting `~/.ssh`, entering a path, ssh-agent forwarding. Each leaks broader host state or is container-fragile.

## ADR 15: Password-encrypted vault; password held only in server memory; credentials/passphrases never stored

**Context.** Git settings and keys need persistence, but plaintext credential files are undesirable.

**Decision.** Encrypt per-plugin project state with a password-derived Argon2id/AES-GCM vault. Keep derived key only in server memory while unlocked. Do not persist HTTP credentials or SSH passphrases at all; keep them only in transient plugin-window memory for the immediate retry flow.

**Why.** Protects stored keys/settings without a full secret-management system and limits replay/credential leakage.

**Consequences.** Forgotten passwords are unrecoverable. Users re-enter credentials/passphrases across sessions. Unlocking exposes use of vault to anyone who can access the server API. Memory secrecy depends on process/host boundary rather than a plugin sandbox.

**Evidence.** `internal/vault`, `PluginWindow.svelte`, `builtin/git-sync/app.js`.

**Alternatives considered.** OS keychains, plaintext files, external secret managers. All are platform/deployment-specific or weaker/simple-but-less-secure.

## ADR 16: No merge and no force-push in Git Sync; conflicts resolved outside the app

**Context.** Project files are structured but task-level semantic merge is unsolved in the current app. Force-push can destroy remote history.

**Decision.** Detect divergence and stop. Never force-push. Require users to resolve repository state externally, then deliberately pull/push/forget/re-establish synchronization.

**Why.** Data preservation beats convenience. A wrong automatic merge or force-push can silently destroy work.

**Consequences.** Collaboration through one synced file is frictionful. Users must understand git conflict workflow.

**Evidence.** conflict tests and coded conflict paths in `builtin/git-sync`.

**Alternatives considered.** line-level YAML merge, task-level three-way merge, force-with-lease. Task-level merge is future work; force is intentionally rejected.

## ADR 17: Pull offers overwrite, import as new, or cancel

**Context.** Pulling remote YAML can either update the open project or represent a divergent copy.

**Decision.** Use the standard review flow with three outcomes when allowed: overwrite/apply current project, import as a new project, or cancel/reject.

**Why.** Gives a non-destructive path when the user is unsure and makes cancellation normal.

**Consequences.** Sync baseline acceptance must be tied carefully to outcome; the UI requires an extra step even when the user expected overwrite.

**Evidence.** `PluginWindow.svelte`, `builtin/git-sync/app.js` pull flow.

**Alternatives considered.** direct overwrite or always create copies. Both are either dangerous or noisy.

## ADR 18: Tags are pull-only

**Context.** Git tags usually name release/commit snapshots and are not branch-like moving workspaces.

**Decision.** Connect/browse/pull from lightweight or annotated tags, but disable/refuse push when a tag is selected.

**Why.** Allows reading released/fixed project states without implying mutable tag synchronization.

**Consequences.** Users must switch to a branch before pushing. At-most-one branch/tag state needs validation and backwards compatibility with older settings.

**Evidence.** `tag_read_only` backend path and UI disabled push.

**Alternatives considered.** moving tags or creating tag updates. This is surprising and risky for a planner sync feature.

## ADR 19: Typed SSH host-key pinning with legacy-pin recovery

**Context.** SSH servers often offer several host-key families. Pinning only a fingerprint without key type can cause false “changed host” errors when negotiation order changes.

**Decision.** Store new pins as `<key-type> <SHA256:fingerprint>`. Continue reading legacy bare fingerprints. On legacy mismatch, retry other secure key families and upgrade only on exact match. Never accept/replace/add on mismatch.

**Why.** Preserves old user pins while making comparison unambiguous and preserving MITM resistance.

**Consequences.** More handshake/retry complexity. Provider key rotation still requires explicit user verification/action.

**Evidence.** `builtin/git-sync/main.go` host-key logic and multi-key tests in `internal/gittest`/`main_test.go`.

**Alternatives considered.** trust-on-first-use only, fingerprint-only pins, or automatic replacement. Automatic replacement is a security failure; fingerprint-only is ambiguous across key families.

[Wiki home](README.md)

# Glossary and FAQ

## Glossary

| Term | Meaning in NoctuaPlan |
| --- | --- |
| WBS | Work breakdown structure. A decimal outline code derived from row order; it is displayed, not stored. |
| Outline order | Pre-order sequence of the flat task list: parent followed by descendants. |
| Summary task | A task with children. Its dates/progress/cost/hours/baseline are rolled up. |
| Leaf task | A task without children; the unit actually scheduled. |
| Milestone | A leaf task with duration `0`. |
| Duration | Working days according to the project calendar. |
| FS / SS / FF / SF | Finish-to-start, start-to-start, finish-to-finish and start-to-finish dependency types. |
| Lag | Positive delay in working days after a dependency boundary. |
| Lead | Negative lag: the successor may begin before the dependency boundary. |
| `start_no_earlier_than` | User constraint: the earliest date on which a leaf may start. |
| Computed start/end | Dates recalculated by NoctuaPlan; stored on leaf rows as output, not authoritative input. |
| Early start/finish | Forward-pass dates under current constraints. |
| Late start/finish | Backward-pass dates that do not delay the computed project finish. |
| Total float | Scheduling slack in working days; zero or negative means critical in NoctuaPlan's implementation. |
| Critical path | Tasks with `float <= 0`, optionally highlighted. |
| Baseline | Snapshot of leaf start/end dates used for visual comparison. |
| Slug | File-safe project identifier used in URLs and `data/projects/<slug>.yaml`. |
| Revision (`rev`) | SHA-256 hash of the exact project-file bytes, used for optimistic concurrency. |
| Atomic write | Temporary file + fsync + rename + directory fsync; crash leaves old or new complete content, not a partial file. |
| SSE | Server-sent events. NoctuaPlan uses `/api/events` to notify browsers about file changes. |
| Plugin | Sandboxed iframe UI optionally paired with a per-action backend executable. |
| Capability | Manifest-declared permission: `project:read`, `project:write`, `files` or `vault`. |
| Backend action | One short-lived plugin helper process invoked with one JSON request and returning NDJSON events. |
| Vault | Password-encrypted per-plugin settings store. |
| Vault state | Opaque JSON written by a plugin backend and passed back to later actions for the same plugin/project. |
| Host key pin | Stored SSH host key fingerprint, now including key type, used to detect server replacement. |
| Baseline (Git Sync) | Last accepted git blob ID for the synchronized project file; separate from project schedule baselines. |

## FAQ

### Does NoctuaPlan have accounts or permissions?

No. There is no login. The default bind address is loopback, and Host/write-header checks are CSRF/DNS-rebinding protections, not user authentication. See [Security Model](Security-Model.md).

### Is there a save button?

No. Edits are saved automatically after a short debounce and serialized server write. Watch the toolbar status.

### Can two people edit the same project at once?

They can open it, but there is no real-time collaborative merge. Whichever save matches the current file revision succeeds; the other becomes a conflict. NoctuaPlan is safest as a single-editor application.

### Can NoctuaPlan merge two versions of a project?

No. Neither external file conflicts nor git conflicts are merged in the application. Resolve externally, save as a copy, overwrite deliberately, or import as a new project where offered.

### Why did editing `start` in the YAML not move the task?

`start` and `end` are output fields. Use `start_no_earlier_than`, duration and predecessors as inputs. See [Project File Format](File-Format.md).

### Why is a summary row not editable?

Summary duration/date/progress/cost/hours/baseline values are derived from descendants. Edit the leaves or the hierarchy.

### How do I make a milestone?

Set a leaf duration to `0`.

### Why does a task refuse my requested start date?

Predecessors can push it later. NoctuaPlan keeps the constraint but schedules at the earliest valid time and tells you when a predecessor wins.

### Are dependencies stored by row number?

No. Row/WBS references are only input syntax. Stored dependencies use stable task IDs.

### What happens if I create a dependency loop?

The editor rejects new circular dependencies when it can. A loop already present in a file is ignored link-by-link and reported rather than crashing the scheduler.

### Are comments in YAML preserved?

No. The canonical writer does not preserve YAML comments. Unknown keys are rejected so hand-written data is not silently discarded.

### Can I edit project files outside the app?

Yes. This is a core design feature. The watcher reloads clean changes or blocks/conflicts when you have unsaved edits.

### Where is the vault password stored?

Nowhere. The password derives a key using Argon2id. A verifier entry checks whether the password is correct. The derived key is held in server memory only while unlocked.

### Does locking the vault encrypt the data directory?

The ciphertext is always encrypted on disk. Locking discards the server-process key. It does not encrypt project YAML files, which are plaintext by design.

### Can plugins modify my project directly?

No. A plugin proposes YAML. NoctuaPlan validates it, diffs it, shows a review and applies it only after you choose to apply/import. One apply is one undoable edit.

### Can plugin backends access the network?

The backend executable runs as a child process with server permissions and can use the server environment/network. This is powerful and trusted. Plugin iframes have network access blocked by CSP. See [Security Model](Security-Model.md).

### Does Git Sync force-push or merge?

No. It refuses non-fast-forward situations and reports conflicts. Resolve the repository outside NoctuaPlan, then pull or deliberately forget/re-establish sync state as appropriate.

### Can Git Sync push to a tag?

No. Tags are pull-only/read-only in Git Sync. Select a branch before pushing.

### Are SHA-256 git repositories supported?

Yes. The backend uses go-git v6 beta with runtime support for SHA-1 and SHA-256. The beta status is documented in [Design Decisions](Design-Decisions.md) and [Future Work](Future-Work.md).

### Does NoctuaPlan support Microsoft Project files?

No importer/exporter for Microsoft Project formats exists in the current code. YAML and HTML are the implemented export paths.

### Does the HTML report send data anywhere?

No. It is generated client-side into a self-contained file. End-to-end hygiene tests fail on off-origin network requests in the application itself.

### Is there a mobile app?

No. The current frontend is a desktop-style keyboard/mouse grid and Gantt UI.

### Where do I start contributing?

Read [Testing and Development](Testing-and-Development.md), run `task test` and `task test-e2e`, and follow the conventional-commit style visible in `git log`.

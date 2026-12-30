[Wiki home](README.md)

# Backend

The backend is a single Go module named `noctuaplan` using Go `1.27.5`. It has no framework; routing uses the standard library `net/http` ServeMux patterns.

## Package map

| Package/path | Responsibility |
| --- | --- |
| `cmd/noctuaplan` | environment defaults, store/vault/server construction, signal-aware serve, file watcher startup, healthcheck mode |
| `cmd/gittestserver` | test-only executable wrapping `internal/gittest` |
| `internal/model` | schema version 1 types, validation, normalization, deterministic YAML encode/decode |
| `internal/store` | slugs, revisions, atomic file operations, polling watcher |
| `internal/server` | HTTP API, guards, static frontend, SSE, plugin endpoints, vault endpoints |
| `internal/vault` | Argon2id/AES-GCM encrypted plugin state and vault file lifecycle |
| `internal/plugins` | manifest validation/discovery, safe plugin file opening, embedded UI SDK, backend process runner |
| `internal/webui` | embeds compiled frontend assets |
| `internal/sample` | sample project seed used only when `SEED_SAMPLE=1` |
| `internal/gittest` | real-git HTTP/SSH server and repositories for integration/e2e tests |
| `pluginsdk` | public Go SDK used by plugin backends outside the server internals |
| `builtin/git-sync` | built-in plugin backend plus browser UI assets |

## Entry point

`cmd/noctuaplan/main.go`:

1. treats argument `healthcheck` as a client-side health-check command;
2. opens `DATA_DIR` (default `./data`);
3. optionally seeds sample data when `SEED_SAMPLE=1`;
4. opens the vault at `<DATA_DIR>/vault/vault.json`;
5. builds the server with embedded web assets and plugin directories;
6. starts `store.NewWatcher(st).Run(ctx, time.Second, app.Publish)`;
7. listens on `LISTEN_ADDR` (default `127.0.0.1`) and `PORT` (default `8080`);
8. shuts down gracefully on SIGINT/SIGTERM.

`allowedHosts` behavior:

- explicit `ALLOWED_HOSTS` split on commas/spaces wins;
- loopback bind defaults to `localhost`, `127.0.0.1`, `::1`;
- non-loopback bind without explicit hosts accepts any Host.

## HTTP API reference

All non-GET/HEAD requests require header `X-NoctuaPlan: 1`. Request bodies are capped at 10 MiB. JSON errors use:

```json
{"error":"message"}
```

`failErr` maps store errors as: not found → 404, revision conflict → 409, validation → 422, otherwise logged → 500.

| Method/path | Request | Success | Important failures | Notes |
| --- | --- | --- | --- | --- |
| `GET /healthz` | none | 200 `{status:"ok"}` | 503 if project directory listing fails | used by container healthcheck |
| `GET /api/health` | none | 200 `{status:"ok"}` | 503 | used by e2e readiness |
| `GET /api/projects` | none | 200 array `{slug,name,rev,modified,error?}` | 500 | parse errors included per project |
| `POST /api/projects` | JSON `{name?,from?,document?}` | 201 `{slug,rev}` | 400/404/422/500 | create empty, duplicate or exact document; also drops stale vault entries for reused slug |
| `POST /api/import` | raw YAML body | 201 `{slug,rev}` | 413/422/500 | validates model before storing |
| `GET /api/projects/{slug}` | none | 200 `{slug,rev,document}` | 404; 422 when file exists but invalid; 500 | revision is SHA-256 of file bytes |
| `PUT /api/projects/{slug}` | JSON document + `If-Match: "<rev>"` | 200 `{slug,rev}` | 400/404/409/422/500 | optimistic concurrency |
| `DELETE /api/projects/{slug}` | none | 204 | 404/500 | also deletes vault entries when possible |
| `POST /api/projects/{slug}/rename` | JSON `{name}` | 200 `{slug,rev}` | 400/404/422/500 | moves file and vault key mapping when possible |
| `GET /api/projects/{slug}/export` | none | 200 `application/yaml` attachment | 404/500 | raw canonical bytes |
| `GET /api/events` | none | SSE stream | 500 if streaming unsupported | `retry: 2000`, heartbeat comments every 25 s |
| `GET /api/vault` | none | 200 `{initialized,unlocked,error?}` | 503 if vault disabled | corrupt vault still counts initialized |
| `POST /api/vault/unlock` | JSON `{password}` | 200 `{initialized:true,unlocked:true}` | 400 short password; 403 wrong password; 500/503 | creates vault on first successful unlock |
| `POST /api/vault/lock` | JSON `{}` | 200 `{initialized:true,unlocked:false}` | 503 | zeroes in-memory derived key |
| `POST /api/vault/reset` | JSON `{}` | 200 `{initialized:false,unlocked:false}` | 500/503 | deletes vault file and all settings |
| `POST /api/plugins/{id}/vault/copy` | JSON `{from,to}` | 204 | 400 invalid id/body; 404 missing entry; 423 locked; 500/503 | copies decrypted state while unlocked |
| `GET /api/plugins` | none | 200 `{plugins:[],errors:[]}` | — | scan errors are data, not request failure |
| `POST /api/plugins/{id}/actions/{action}` | JSON `{params:object,project?}` | 200 `application/x-ndjson` stream | 400/404/423/500/503 | project stripped unless `project:read`; vault state only with `vault` and unlocked vault |
| `POST /api/preview` | raw YAML | 200 `{document}` | 413/422 | validates/normalizes plugin proposal |
| `GET /plugins/_sdk/noctuaplan.js` | none | 200 JS | — | embedded browser SDK |
| `GET /plugins/_sdk/noctuaplan.css` | none | 200 CSS | — | embedded plugin stylesheet |
| `GET /plugins/{id}/{path...}` | none | 200 typed file | 404 for unknown/denied/oversized/unsupported file | plugin file CSP and sandbox |
| `GET /` and frontend assets | none | static files | — | immutable cache only under `/assets/` |

Not every theoretical error combination is enumerated in code as a distinct branch; this table lists implemented response mappings and endpoint-specific explicit failures.

## Server guards

`guard` wraps every route:

```text
Content-Security-Policy: default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
```

The write header is a CSRF measure: a foreign web page cannot add `X-NoctuaPlan` without a CORS preflight, and this server never approves one. It is not authentication.

## Store design

`internal/store` stores one file per project.

### Slugs

`Slugify` lowercases the project name, replaces non-alphanumeric runs with `-`, trims dashes, caps the base at 60 characters, and falls back to `project`. Collisions use `-2`, `-3`, etc.

A slug accepted for direct file operations must match:

```text
^[A-Za-z0-9][A-Za-z0-9 _.-]{0,120}$
```

### Atomicity

`writeAtomic`:

1. creates `.<name>.tmp-*` in the same directory;
2. writes all bytes;
3. applies existing file mode or `0644`;
4. fsyncs file;
5. closes;
6. renames over target;
7. fsyncs directory.

Startup removes stale hidden temp files matching that pattern. This is the basis for “no partial YAML file” behavior.

### Revision/concurrency

`Rev(data)` is SHA-256 hex. `Save` reads the current file inside the store mutex and compares exact revision before writing. It does not file-lock against external editors; conflict detection replaces locking.

### Watcher

`Watcher.Scan` uses size/mtime as a cheap check but hashes file content to compare revisions. It reports:

```json
{"slug":"name","rev":"..."}
```

or:

```json
{"slug":"name","deleted":true}
```

## Model validation

`internal/model` is canonicalizing and strict:

- YAML decoder uses known-field validation;
- exactly one YAML document;
- schema version must be 1;
- task IDs match letters/digits/`_`/`-`, length 1–64;
- hierarchy must be acyclic and every parent must exist;
- rows are normalized into outline pre-order;
- unknown statuses/types/weekdays/column types rejected;
- durations 0–10000;
- lag -10000..10000;
- percent 0–100;
- cost/hours 0..1e12 and non-NaN;
- dates valid `YYYY-MM-DD` in years 1990–2200;
- custom values must match declared custom column types.

## Vault implementation

The vault format is JSON containing:

- version 1;
- Argon2id parameters and random 16-byte salt;
- verifier encrypted entry;
- map of plugin/project names to encrypted entries.

Current default KDF parameters:

| Parameter | Value |
| --- | ---: |
| algorithm | Argon2id |
| time | 3 |
| memory | 65536 KiB |
| threads | 4 |
| key length | 32 bytes |
| salt | 16 random bytes |

Entries use AES-GCM with 12-byte random nonces. A random per-entry ID is additional authenticated data, and the encrypted payload repeats that ID. The plaintext map key `plugin/slug` is **not** authenticated; file-write access could remap names, though not decrypt contents. This limitation is intentional to document and is listed in future work.

The vault file and directory use restrictive modes (`0600` file, `0700` directory) and atomic replacement. `Lock` and `Reset` zero the derived key bytes in memory. Project rename/delete maintenance runs even while locked because entries use random IDs rather than slug-derived authenticated data.

## Plugin discovery and file serving

Manifest validation is strict; see [Plugin Architecture](Plugin-Architecture.md). Important server-level limits:

- maximum 100 plugins per scan;
- manifest max 64 KiB;
- served plugin file max 5 MiB;
- backend executable is never served;
- dot-prefixed path segments and escapes denied;
- only whitelisted content extensions served;
- symlink escape prevention uses `os.Root`.

Plugin files receive this CSP:

```text
default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts
```

## Backend process protocol runner

`internal/plugins/run.go` implements NDJSON process isolation by time, not privilege isolation:

- one process per action;
- JSON request on stdin;
- NDJSON events on stdout;
- stderr captured to a bounded 64 KiB tail for logs;
- default timeout 10 minutes;
- max event line 12 MiB;
- process group kill;
- `WaitDelay` 5 seconds;
- exactly one terminal `result` or `error` event required.

Environment passed to backends is minimal: `PATH`, `HOME=/tmp`, temp/proxy/SSL variables when already present.

## Git Sync backend

The built-in backend uses go-git v6 beta and in-memory storage/worktrees. It does not shell out to git and does not write clones to disk. Major actions are `status`, `save`, `forget`, `connect`, `files`, `pull`, `accept`, `push`. The user-facing behavior is documented in [Git Sync Guide](Git-Sync-Guide.md); implementation tests cover conflict and no-damage guarantees across SHA-1/SHA-256 and HTTP/SSH matrices.

[Wiki home](README.md)

# Architecture overview

NoctuaPlan is deliberately small: one Go server process serves a compiled browser application and stores projects as YAML files. There is no database server, message queue or background daemon.

## Component diagram

```mermaid
flowchart LR
  browser["Browser\nSvelte 5 application"]
  server["Go HTTP server\ninternal/server"]
  model["Project model\ninternal/model"]
  store["Project store\ninternal/store"]
  watcher["Polling file watcher\ninternal/store/watch.go"]
  vault["Encrypted plugin vault\ninternal/vault"]
  scan["Plugin discovery\ninternal/plugins"]
  files["YAML project files\ndata/projects/*.yaml"]
  vfile["Vault file\ndata/vault/vault.json"]
  iframe["Sandboxed plugin iframe"]
  backend["Short-lived plugin backend process"]

  browser -->|"HTTP JSON/YAML/SSE"| server
  server --> model
  server --> store
  store --> files
  watcher --> files
  watcher -->|"change events"| server
  server --> vault
  vault --> vfile
  server --> scan
  browser -->|"postMessage only"| iframe
  iframe -->|"host-mediated action call"| browser
  browser -->|"POST action, NDJSON stream"| server
  server -->|"spawn per action"| backend
```

The browser is not merely a renderer. It owns the editable document, schedule computation, undo history, review UI and plugin host mediation. The server owns validation, canonical serialization, atomic persistence, plugin file serving, vault encryption and backend execution.

## Process and container model

### Production container

The production image is distroless and runs as `nonroot` inside the image. Compose then normally overrides the user to your host UID/GID so project files remain owned by you.

Important properties from `compose.yaml` and `Containerfile`:

- one `/noctuaplan` process;
- static Go binary, `CGO_ENABLED=0`;
- no shell or git binary required by the production runtime;
- frontend embedded in the Go binary;
- built-in Git Sync backend copied into `/app/builtin-plugins/git-sync/backend`;
- `/app/data` bind-mounted read-write;
- `/app/plugins` bind-mounted read-only;
- read-only root filesystem;
- `/tmp` as tmpfs;
- all Linux capabilities dropped;
- `no-new-privileges`;
- health check using `/noctuaplan healthcheck`.

The server listens on `0.0.0.0` inside the container because Compose controls the host-side binding. The default host binding is `127.0.0.1`.

### Development

`task dev` runs two containers:

- Go API rebuild/restart loop (`scripts/dev-api.sh`);
- Vite frontend server on `DEV_PORT` with hot reload.

The dev API seeds the sample project with `SEED_SAMPLE=1`. The production start does not.

## Document lifecycle

NoctuaPlan's central data object is a schema-version-1 document:

```mermaid
flowchart TD
  input["User edit / imported YAML / plugin proposal"]
  normalize["Validate + normalize\ninternal/model"]
  schedule["Compute schedule in browser\nweb/src/lib/schedule.ts"]
  canonical["Canonical save representation\nforSave()"]
  api["PUT with If-Match revision"]
  atomic["Atomic store write"]
  yaml["data/projects/slug.yaml"]

  input --> normalize --> schedule --> canonical --> api --> atomic --> yaml
```

Key invariant: the browser may display derived data, but the server and model decide whether a document is valid and how it is canonically encoded. Unknown keys are rejected. Summary-row derived values are removed before save.

## Load flow

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as Go server
  participant D as Project file

  B->>S: GET /api/projects
  S->>D: list and parse YAML files
  S-->>B: project metadata + errors
  B->>S: GET /api/projects/{slug}
  S->>D: read exact bytes
  S->>S: model.Decode + Normalize
  S-->>B: document + rev (SHA-256 of bytes)
  B->>B: computeSchedule(document)
```

If a file exists but fails to parse, the server returns HTTP 422 with the validation error. The file is left untouched.

## Save flow with optimistic concurrency

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as Go server
  participant D as Project file

  B->>B: mutate immutable document
  B->>B: wait 400 ms debounce / flush serialized queue
  B->>S: PUT /api/projects/{slug}\nIf-Match: "rev"
  S->>S: validate + normalize + canonical encode
  S->>D: read current bytes
  alt current rev matches If-Match
    S->>D: temp file, fsync, rename, fsync directory
    S-->>B: new rev
    B->>B: mark document saved
  else mismatch or file missing
    S-->>B: 409 conflict or 404 not found
    B->>B: block saving and show conflict
  end
```

`rev` is not a version counter; it is the SHA-256 hash of exact file bytes. The store mutex serializes read-compare-write sequences inside one server process. The filesystem is the shared truth, so external writes can still race — they are detected by revision mismatch or watcher notification rather than prevented by locking.

## File watcher and server-sent events

```mermaid
sequenceDiagram
  participant F as Project directory
  participant W as Watcher goroutine
  participant S as Go server
  participant B as Browser

  loop every 1 second
    W->>F: scan slugs/stat/read hashes
    F-->>W: changed/deleted entries
    W->>S: Publish(change)
    S-->>B: SSE data event
  end
  S-->>B: heartbeat comment every 25 seconds
```

Polling is intentional: it works on bind mounts and filesystems that do not reliably deliver inotify events through container boundaries. A stalled SSE client can miss a queued event because channels are non-blocking; reconnect/open handling resynchronizes by treating the open project as possibly changed.

## Export flow

YAML export is server-side raw canonical bytes:

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as Go server
  participant F as Project file

  B->>S: GET /api/projects/{slug}/export
  S->>F: read bytes
  S-->>B: application/yaml attachment
```

HTML export is different: it is generated entirely in the browser from the open document and computed schedule, then saved with the File System Access API when available or a download fallback.

## Plugin execution overview

```mermaid
sequenceDiagram
  participant P as Plugin iframe
  participant H as NoctuaPlan host UI
  participant S as Go server
  participant X as Backend executable
  participant V as Vault

  P->>H: ready / SDK connect
  H->>P: init(theme, nonce, optional project YAML snapshot)
  P->>H: call(action, params)
  H->>S: POST /api/plugins/{id}/actions/{action}
  alt plugin has vault capability
    S->>V: decrypt state for plugin/project
  end
  S->>X: spawn process; JSON request on stdin
  X-->>S: NDJSON progress/result/error on stdout
  alt result carries state
    S->>V: encrypt and atomically persist state
  end
  S-->>H: streamed NDJSON without state
  H-->>P: response over postMessage
```

Project mutation is separate and always host-reviewed:

```mermaid
sequenceDiagram
  participant P as Plugin iframe
  participant H as NoctuaPlan host UI
  participant S as Go server
  participant U as User

  P->>H: propose(yaml)
  H->>S: POST /api/preview
  S-->>H: validated normalized document
  H->>H: compare against snapshot
  alt stale project
    H-->>P: reject with fresh YAML
  else changed
    H->>U: show review diff
    alt apply
      H->>H: normal mutation as one undo step
      H->>S: normal autosave PUT
      H-->>P: applied + canonical YAML
    else import as new
      H->>S: POST /api/import
      H-->>P: imported + slug + canonical YAML
    else reject/cancel
      H-->>P: rejected; nothing written
    end
  else unchanged
    H-->>P: unchanged
  end
```

## Security and request guards

Every response passes through the server guard:

- Host allow-list check when configured/defaulted;
- non-GET/HEAD writes require `X-NoctuaPlan: 1`;
- strict application CSP;
- `X-Content-Type-Options: nosniff`;
- `Referrer-Policy: no-referrer`;
- request bodies limited to 10 MiB.

Plugin files get a separate stricter CSP including `connect-src 'none'` and `sandbox allow-scripts`. Backend executables are intentionally not sandboxed by NoctuaPlan; see [Security Model](Security-Model.md).

## Failure philosophy

The implementation favors explicit, non-destructive failure:

- malformed project files are listed but never overwritten;
- save conflicts block further writes instead of merging;
- vault corruption still leads to unlock/reset rather than silent replacement;
- plugin protocol violations terminate the plugin session;
- git conflicts stop before push;
- atomic writes avoid half-written project/vault files.

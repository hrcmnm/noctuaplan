[Wiki home](README.md)

# Plugin architecture

NoctuaPlan plugins extend the UI without giving plugin JavaScript direct control over the project file. A plugin is a directory containing a strict `manifest.json`, browser assets and optionally one executable backend helper.

## Trust model in one paragraph

The iframe UI is sandboxed and cannot make network requests. The backend executable is trusted server-side code launched by the NoctuaPlan server. This asymmetry is deliberate: browser isolation limits accidental/malicious UI behavior, while backends exist specifically to do things browsers cannot safely or reliably do, such as git synchronization. Installing a backend plugin is therefore equivalent to installing software on the server. See [Security Model](Security-Model.md).

## Directory and manifest

A plugin directory name must equal its manifest `id`. Example:

```text
plugins/hello-stats/
  manifest.json
  index.html
  backend          # optional executable
```

Manifest shape implemented by `internal/plugins/plugins.go`:

```json
{
  "manifest_version": 1,
  "api_version": 1,
  "id": "hello-stats",
  "name": "Hello Stats",
  "version": "1.0.0",
  "description": "Counts tasks in the open project.",
  "entry": "index.html",
  "capabilities": ["project:read", "files"],
  "backend": "backend"
}
```

### Validation rules

| Field/rule | Current implementation |
| --- | --- |
| `manifest_version` | must be `1` |
| `api_version` | must be `1` |
| `id` | lowercase letters/digits plus `-`/`_` separators, max 64 chars, must equal directory name |
| `name` | 1–80 Unicode characters, no control chars |
| `description` | 1–500 Unicode characters, no control chars |
| `version` | semantic version `x.y.z` with optional prerelease/build accepted by the implemented regex |
| `capabilities` | required array, possibly empty |
| `entry` | clean relative `.html` path, regular file, inside plugin |
| `backend` | optional clean relative path to regular executable file |
| unknown fields | rejected |
| manifest size | max 64 KiB |
| plugin count | max 100 per scan |

Supported capabilities:

| Capability | Meaning |
| --- | --- |
| `project:read` | host supplies a snapshot `{slug,yaml}` to the iframe and eligible backend calls |
| `project:write` | plugin may use `propose`; requires `project:read` |
| `files` | plugin may offer files for the user to save |
| `vault` | backend may receive/write encrypted per-project state |

No other capability exists in the current implementation. In particular there is no network capability: iframe network access is blocked regardless of manifest, and backend network behavior is not capability-mediated.

`project:write` without `project:read` is invalid. Duplicate capabilities are invalid.

## Discovery: built-in vs user plugins

`ScanMerged(builtinDir, userDir)` scans built-ins first, then user plugins.

- Built-ins are shipped inside the application image (`/app/builtin-plugins` in production).
- User plugins are mounted from `PLUGIN_DIR` read-only.
- A user plugin using a built-in ID is ignored and reported.
- scan errors are returned in `GET /api/plugins`; they do not prevent other valid plugins from loading.
- scan uses `os.Root` protections against symlink escape.

In the production image Git Sync is the built-in plugin.

## Serving and iframe sandbox

The host iframe uses:

```html
sandbox="allow-scripts" referrerpolicy="no-referrer"
```

Served plugin files use a strict CSP whose decisive restrictions include:

- `default-src 'none'`
- `connect-src 'none'`
- `script-src 'self'`
- `object-src 'none'`
- `frame-src 'none'`
- `worker-src 'none'`
- `form-action 'none'`
- `frame-ancestors 'self'`
- `sandbox allow-scripts`

Consequences:

- plugin UI cannot `fetch` the NoctuaPlan API or the internet directly;
- plugin UI cannot embed frames/workers/forms/objects;
- plugin assets are same-origin URLs but bounded by sandbox/CSP;
- all privileged interaction must go through host-mediated `postMessage` or backend calls.

Only whitelisted extensions/content types are served. Files over 5 MiB, dot-path segments, missing extensions, backend executables and non-regular files are not served.

## Browser SDK and postMessage protocol

The browser SDK is served from:

```text
/plugins/_sdk/noctuaplan.js
/plugins/_sdk/noctuaplan.css
```

A plugin starts with:

```js
window.noctuaplan.connect().then(function (op) { /* ... */ })
```

### Host-to-plugin initialization

1. Host creates iframe without `src` initially.
2. Plugin sends `{noctuaplan:1,type:"ready"}`.
3. Host sends `init` containing a nonce, theme and optionally project snapshot.
4. SDK stores the host origin and nonce.
5. Later requests include `noctuaplan:1`, plugin id and nonce.

Messages without correct envelope/nonce are ignored; malformed protocol messages can be fatal. A second iframe navigation invalidates the session because nonce/state can no longer be trusted.

### Plugin API surface

| SDK method | Host effect |
| --- | --- |
| `op.backend(action, params, options)` | invoke backend executable through server; returns `{yaml?,data?,message?}` |
| `op.propose(yaml, summary, options)` | validate/diff/review a project replacement |
| `op.alert(title, message)` | show host modal alert |
| `op.saveFile(fileOrFiles)` | offer artifacts for user-directed saving |
| `op.close(message?)` | close plugin window |

`op.project` is either `null` or `{slug,yaml}` depending on `project:read`. It is a snapshot, not live reactive state.

### Message limits enforced in host protocol parsing

- backend action names match lowercase plugin-action pattern;
- `params` must be an object;
- proposed YAML max 10 MiB;
- summaries/messages max 500 chars;
- alerts title max 120 chars, message max 2000 chars;
- files: 1–10 artifacts;
- artifact name 1–128 chars, no path/control forbidden characters;
- artifact max 10 MiB, total max 20 MiB;
- artifact MIME must have a valid type/subtype shape.

These are implementation constraints, not suggested conventions.

## Backend process protocol

For each backend call the server spawns one fresh process. There is no long-running plugin daemon protocol.

### Input

Exactly one JSON object on stdin:

```json
{
  "api_version": 1,
  "action": "stats",
  "params": {},
  "project": {"slug":"demo","yaml":"..."},
  "state": {}
}
```

- `project` is present only when the plugin declares `project:read` and the host supplied it.
- `state` is decrypted vault state only when the plugin declares `vault` and the vault is unlocked.
- unknown action handling is plugin-defined; `pluginsdk` returns an error event for unknown actions.

### Output

Stdout is newline-delimited JSON events:

```json
{"type":"progress","message":"Decoding project","percent":20}
{"type":"result","message":"Done","data":{"tasks":3}}
```

or:

```json
{"type":"error","message":"Readable failure","code":"some_code","data":{}}
```

Rules enforced by the server runner:

- valid types: `progress`, `result`, `error`;
- progress requires nonempty message and cannot carry YAML/data;
- error requires nonempty message and cannot carry percent/YAML;
- result cannot carry percent;
- exactly one terminal `result` or `error`;
- no empty lines or unknown/malformed lines;
- event line max 12 MiB;
- stdout must not contain arbitrary logging;
- process must not exit unsuccessfully after a successful terminal result;
- timeout default is 10 minutes.

Stderr may be used for debugging; the server retains only a bounded tail for logs.

### State/vault flow

A backend event may include `state`. The server does not stream state back to the browser. If the plugin has `vault` capability and a project context exists, the server writes that state encrypted for `plugin/slug` before continuing the stream. On the next action the decrypted state is passed on stdin.

Because state is opaque JSON controlled by the backend, plugin authors must treat it as their own format and version it themselves if it evolves.

## Review/apply/stale rules

Project mutation uses `propose`, not the backend result alone.

```mermaid
sequenceDiagram
  participant P as Plugin
  participant H as Host
  participant S as Server
  participant U as User

  P->>H: propose(yaml, summary, allowNewProject?)
  H->>S: POST /api/preview
  S-->>H: validated document or 422
  H->>H: compare against original snapshot
  alt document object/slug/conflict changed
    H->>H: refresh snapshot
    H-->>P: error "project changed..." + fresh YAML
  else no diff
    H-->>P: unchanged
  else diff
    H->>U: show review
    alt reject/cancel
      H-->>P: rejected
    else apply/overwrite
      H->>H: mutate as one undo step and flush save
      H-->>P: applied + canonical YAML
    else import as new
      H->>S: POST /api/import
      H-->>P: imported + slug + canonical YAML
    end
  end
```

Important details:

- The plugin-written summary is labelled as plugin-written rather than trusted as UI chrome.
- Computed dates are ignored in the diff comparison where appropriate because they are derived.
- Custom values compare as `custom.<column id>`.
- Apply re-checks staleness before mutation.
- Apply waits for disk save; failure is returned to the plugin.
- Import copies vault state to the new project slug when the plugin uses vault and state exists.
- Ctrl+Z undoes an applied review because it is one mutation.
- Undoing/rejecting does **not** undo external side effects already performed by a backend (such as a pushed commit or an issue created in another service).

## Artifact flow

`op.saveFile` does not write directly to disk. It returns artifact objects to the host, which lists them under **Files from this run**. The user clicks **Save** for each artifact and chooses a location through the browser save picker/download mechanism.

## Sequence: Git Sync pull

```mermaid
sequenceDiagram
  participant U as User
  participant UI as Git Sync iframe
  participant H as Host
  participant S as Server
  participant B as git-sync backend
  participant G as Git remote
  participant V as Vault

  U->>UI: click Pull
  UI->>H: backend("pull", settings)
  H->>S: POST action with project snapshot
  S->>V: decrypt git-sync state
  S->>B: spawn with action/settings/state/project
  B->>G: clone/fetch in memory
  G-->>B: file YAML, blob, commit
  B-->>S: result yaml + data
  S-->>H: NDJSON result (state stripped if present)
  H-->>UI: response
  UI->>H: propose(yaml, "Pulled...")
  H->>U: review diff
  U->>H: overwrite/import/cancel
  alt accepted or unchanged
    UI->>H: backend("accept", {blob})
    H->>S: action
    S->>B: spawn
    B-->>S: result state with new baseline
    S->>V: encrypt state
  else rejected
    UI->>UI: no accept; baseline unchanged
  end
```

## Sequence: Git Sync push

```mermaid
sequenceDiagram
  participant U as User
  participant UI as Git Sync iframe
  participant H as Host
  participant S as Server
  participant B as git-sync backend
  participant G as Git remote
  participant V as Vault

  U->>UI: click Push
  UI->>H: backend("push", settings + message)
  H->>S: POST action with project snapshot
  S->>V: decrypt state
  S->>B: spawn
  B->>G: clone/fetch in memory
  B->>B: check baseline, write project YAML,\ncommit, verify exact tree blob
  B->>G: non-force push
  G-->>B: accepted or rejection/conflict
  B-->>S: result or coded error + state
  alt success and state emitted
    S->>V: persist updated encrypted state
  end
  S-->>H: NDJSON terminal event
  H-->>UI: response
```

The vault write happens server-side only when the backend emits state. Credentials/passphrases passed as transient action params are not persisted by the framework.

## Error propagation

Backend errors can carry:

- `message` — user-readable text;
- `code` — stable machine-readable string;
- `data` — structured details.

The browser SDK rejects the returned promise with an `Error` object and copies `code`/`data` onto it. Git Sync uses this for auth, passphrase, unknown-host and conflict handling.

## Plugin lifecycle termination

The host aborts in-flight backend requests when the plugin window closes. Malformed protocol traffic, unexpected navigation, or a fatal session event removes the iframe source and rejects any open review. Closing the plugin also discards transient JavaScript memory in that iframe.

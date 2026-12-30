# NoctuaPlan plugins

Plugins add project-specific tools to NoctuaPlan. A plugin can show its own
interface in a sandboxed iframe, read a canonical copy of the open project,
offer files for the user to save, and — if it has a backend executable —
synchronize with an external service. Project changes are never written
directly by the plugin: the backend returns updated YAML, NoctuaPlan shows a
review diff, and the user chooses whether to apply it.

NoctuaPlan ships one built-in plugin, **Git Sync**, documented below. The same
plugin mechanism remains available for third-party, developer-installed
plugins.

> **Trust warning:** a backend is an ordinary executable running with the same
> permissions as the NoctuaPlan process. It can access the network and can read
> or write project files directly, bypassing the browser review. The sandbox
> and review protocol do not confine it. Install third-party plugins only from
> authors and packages you trust.

## Built-in and third-party plugin directories

Built-in plugin sources live in `builtin/` in this repository. The production
image compiles their backends and installs them below `/app/builtin-plugins`.
A fresh clone started with `task up` (or a normal compose build) therefore has
Git Sync without any plugin installation step.

`BUILTIN_PLUGIN_DIR` selects the built-in parent directory (`./builtin-plugins`
outside the image, `/app/builtin-plugins` in it). `PLUGIN_DIR` selects the
third-party parent directory (`./plugins` by default). NoctuaPlan scans both and
merges them. If a third-party directory uses a built-in plugin id, the copy is
ignored and reported as a plugin scan error; the built-in plugin always wins.
`task dev` also builds and serves the built-in Git Sync backend.

A third-party plugin is one directory below `PLUGIN_DIR`:

```text
plugins/
  example-sync/
    manifest.json
    index.html
    app.js
    style.css
    backend          # optional executable
```

NoctuaPlan scans the directories when the sidebar is loaded or the browser window
regains focus. Each valid plugin gets one sidebar button; clicking it opens the
plugin UI directly. Broken plugin directories are shown disabled with their
scan error. No project means the buttons are disabled.

The runtime container image is distroless: it has no shell, Python, Node or
shared-system tooling. A backend shipped for the normal image must therefore be
a static executable (for Go, build with `CGO_ENABLED=0`) unless you customize
the image.

## Manifest

`manifest.json` is strict JSON; unknown fields make the plugin broken.

```json
{
  "manifest_version": 1,
  "api_version": 1,
  "id": "example-sync",
  "name": "Example Sync",
  "version": "1.0.0",
  "description": "Synchronizes the project with an example service.",
  "entry": "index.html",
  "capabilities": ["project:read", "project:write"],
  "backend": "backend"
}
```

- `id` must equal its directory name and use lowercase letters, digits, `-`
  or `_`.
- `entry` is a confined relative path to an HTML file.
- `capabilities` is required and may be empty.
  - `project:read`: the iframe init message and backend input receive a
    canonical project YAML snapshot.
  - `project:write`: the plugin may ask the host to review updated YAML. It
    requires `project:read`.
  - `files`: the plugin may offer files for the user to save explicitly.
  - `vault`: actions use the encrypted plugin-settings vault and the host shows
    vault unlock/lock controls.
- `backend` is optional, a confined relative path to a regular executable file.
  It is never served over HTTP.

There is no network permission manifest field. The iframe itself always runs
with `connect-src 'none'` and `sandbox="allow-scripts"`; external service
access belongs in the backend.

## Git Sync user guide

Git Sync synchronizes the open project with one YAML file in a git repository.
It uses go-git inside the backend; no git executable is needed in the NoctuaPlan
runtime image. Both SHA-1 and SHA-256 repositories are supported over HTTP(S)
and SSH, including the first push to an empty SHA-256 repository. The go-git
v6 release currently used for that runtime object-format support is a beta.
Git Sync deliberately does **not** merge branches, rebase, force-push or
resolve conflicts automatically.

Open a project, choose **Git Sync** in the sidebar, and fill in:

- repository URL;
- branch (empty means the remote default branch) or a tag;
- path of the project file inside the repository;
- author name and email;
- commit message, required for push;
- for SSH, a private key file.

You can type settings directly, or choose **Connect**. Connect lists refs
without cloning the whole repository into memory first, fills a branch/tag
dropdown and then loads a shallow single-ref file tree. Folders can be expanded
and collapsed; regular files are selectable with the mouse or keyboard, while
symlinks and submodules are visible but not selectable. Choosing a file fills
the path field. The path remains editable, and each folder (including the
repository root) offers **New file here** for a file that does not exist yet.
Changing the URL discards the fetched refs and tree. Connecting is optional:
saved settings are shown when the window opens, and Pull/Push work without
connecting first.

Tags are read-only. Pulling a lightweight or annotated tag is supported, but
Push is disabled with a tag selected; choose a branch before pushing. Empty
repositories are reported as empty, offer branch `main`, and the first push
creates the first commit.

**Pull** fetches the file, validates it as a NoctuaPlan project and opens the
normal review. Pull reviews have three choices:

- **Overwrite this project** replaces the open project in one undoable step;
- **Import as new project** leaves the open project byte-for-byte unchanged,
  imports the pulled document as a separate project, copies the Git Sync vault
  entry to it and opens the copy;
- **Cancel** changes nothing.

**Push** fetches the current remote first and then follows strict conflict
rules. It creates the file when the repository/path is new. If the remote file
is semantically identical to the open project, it reports that everything is
already up to date and records the sync baseline without committing. If the
remote file changed since the last successful sync, has no baseline, or was
deleted remotely after a baseline existed, push stops with a conflict and does
not commit. For a deletion the conflict explains the recovery choices: restore
the file in git, choose another path, or explicitly use **Forget settings** and
push again. Forget settings asks for confirmation because it also deletes the
stored SSH key. A non-fast-forward push race is treated as the same conflict.
Pull or resolve the difference outside NoctuaPlan; NoctuaPlan never force-pushes.

### URLs, credentials and SSH host keys

Accepted URL forms are `https://`, `http://`, `ssh://`, scp-like
`user@host:path`, and `git://`. `file://`, unknown schemes, and URLs containing
a password are rejected. HTTP is accepted with a warning because credentials
are not encrypted in transit. `git://` is normally read-only and therefore only
useful for pull.

Public HTTP/HTTPS repositories can be browsed, cloned and pulled without
credentials; NoctuaPlan does not ask for a username merely because the URL uses
HTTP. If pushing to that repository requires authentication, the credential
dialog appears at push time. Private repositories keep the same on-demand
behavior at connect, pull or push time: credentials are requested only when
the server refuses the operation.

GitHub, GitLab and Bitbucket generally require an access token rather than an
account password for HTTPS git operations. Enter the username/token only when
Git Sync opens its credential dialog after the server reports that
authentication is required. Cancelling that dialog stops the operation with a
clear explanation; a cancelled push leaves the repository unchanged. Those
credentials live only in the plugin window's JavaScript memory until it closes.
They are scoped to the exact repository URL they were entered for, discarded
when that URL changes, and never written to vault state, disk or logs.

SSH private keys are different: the selected key content is stored only in the
encrypted vault so synchronization can be repeated. The UI shows that a key is
stored and lets you replace or remove it. A passphrase is requested only when
needed and kept only in plugin-window memory for that window; it is scoped to
the repository URL in the same way.

The first SSH connection shows the host key type and SHA256 fingerprint and
asks whether to trust it. Accepted fingerprints are pinned per host in vault
state together with their key type. Pins written by older versions contain only
the fingerprint; on a mismatch Git Sync securely retries the other key families
and accepts only an exact fingerprint match, then records the type. If the host
key later changes, Git Sync treats it as a hard error rather than replacing the
pin.

### Vault password and security

The first vault plugin use asks you to create a vault password (at least eight
characters). Settings are encrypted with a key derived using Argon2id and are
stored in `DATA_DIR/vault/vault.json`; the directory is mode `0700` and the file
mode `0600`. The password itself is never stored. The derived key exists only
in the NoctuaPlan server process memory until you choose **Lock** in the plugin
window or the server stops. After a restart NoctuaPlan asks for the password
again.

The password cannot be recovered. If it is forgotten, **Forgot password** can
reset the vault, which permanently deletes every stored plugin setting and SSH
key but does not affect project files. While the vault is unlocked, anyone who
can use that NoctuaPlan instance can use the unlocked stored settings. This is
one reason the default bind address is loopback; do not expose NoctuaPlan on a
shared network unless everyone on it may use the unlocked vault.

Git Sync stores non-secret settings, SSH private keys, pinned host fingerprints
and its sync baseline in the vault. HTTPS credentials and SSH passphrases are
never stored. Project rename and deletion move or remove the corresponding
vault entries.

Each vault entry carries a random internal id and that id — not the project
slug — is the authenticated-encryption associated data. The entry name is only
a mapping key. A project rename therefore moves the mapping keys directly, even
while locked, without decrypting or re-encrypting entries; stale entries under
the target slug are dropped first. Deleting a project removes its entries, and
creating or importing a project first removes stale entries for a reused slug.

The plaintext name-to-entry mapping is deliberately not authenticated: someone
who can already write the vault file could remap names, but the random-entry-id
encryption still prevents them from reading or changing the stored contents.
This is the deliberate rename-while-locked design: ciphertext is never lost or
rebound merely because the project was renamed while locked.

### Limitations

- no merge, rebase or force-push;
- no provider-specific API integration;
- custom certificate authorities are not supported for HTTPS;
- provider-specific protocol quirks are not specially accommodated;
- symbolic links, directories, non-directory parents and non-regular git file
  modes are rejected at the configured path;
- very large repositories may be slow because a full single-branch clone is held
  in memory rather than on disk; NoctuaPlan does not rely on shallow-push behavior.

## JavaScript plugin API

Serve the SDK as a classic script before the plugin script. The optional SDK
stylesheet supplies NoctuaPlan's light/dark theme variables and native-looking
base control styles; use plugin CSS only for layout when you want the UI to
match the host:

```html
<link rel="stylesheet" href="/plugins/_sdk/noctuaplan.css">
<script src="/plugins/_sdk/noctuaplan.js"></script>
<script src="app.js" defer></script>
```

`noctuaplan.js` sets `data-theme` on the plugin document element from the host's
current theme.

It exposes `window.noctuaplan`:

```js
const op = await noctuaplan.connect()
// op.project: {slug, yaml} or null
// op.theme: 'light' or 'dark'

const result = await op.backend('pull', {url}, {
  onProgress(message, percent) {},
})
// result: {yaml?, data?, message?}

if (result.yaml) {
  const review = await op.propose(result.yaml, 'Short plugin-written summary')
  // review.outcome: 'applied', 'rejected' or 'unchanged'
}

// A sync plugin that can import rather than overwrite passes:
const pulled = await op.propose(result.yaml, 'Pulled from git', {allowNewProject: true})
// outcome may additionally be 'imported', with imported.slug.

await op.alert('Git conflict', 'The file in git has changes this project has not pulled.')

await op.saveFile({name: 'receipt.json', mime: 'application/json', content: '{}'})
// saveFile also accepts an array of file objects

op.close('Optional completion message')
```

A request promise rejects with `Error` when the host answers `ok:false`.
Backend errors can carry machine-readable `code` and arbitrary JSON `data`;
the SDK exposes them as `error.code` and `error.data`. If the host supplies
refreshed project YAML (for example after the project became stale or a
proposal was applied), the SDK updates `op.project.yaml`.

Credentials that must not be stored belong in run-time input fields. Inputs
disappear when the plugin window closes. The plugin UI must never put such
tokens in protocol messages intended for display, artifacts, DOM text or
browser storage.

## Go backend SDK

Backends use the public module package `noctuaplan/pluginsdk`; plugin authors do
not import NoctuaPlan's `internal/` packages. The NoctuaPlan module path is not a
fetchable public module, so a backend developed outside this repository needs a
local replacement in its `go.mod`:

```go
require noctuaplan v0.0.0

replace noctuaplan => /path/to/noctuaplan/checkout
```

Alternatively, skip the Go SDK entirely and implement the raw stdin/stdout JSON
protocol below in any language, provided the runtime image can execute the
program (a static executable in the normal distroless image).

```go
package main

import (
    "context"
    "noctuaplan/pluginsdk"
)

func pull(ctx context.Context, req pluginsdk.Request, progress func(string, int)) (pluginsdk.Result, error) {
    progress("Downloading", 20)
    doc, err := pluginsdk.Decode([]byte(req.Project.YAML))
    if err != nil { return pluginsdk.Result{}, err }

    // Change doc...

    yaml, err := pluginsdk.Encode(doc) // Normalize is applied first
    if err != nil { return pluginsdk.Result{}, err }
    return pluginsdk.Result{YAML: string(yaml), Message: "Pull complete"}, nil
}

func main() {
    pluginsdk.Run(map[string]pluginsdk.Handler{"pull": pull})
}
```

`pluginsdk` re-exports the document model types (`Document`, `Project`, `Task`,
`Column`, and related types) plus `Decode` and `Encode`. `Run` owns stdin and
stdout; write nothing else to stdout. Return an error for the terminal error
event, or `pluginsdk.Error{Code, Message, Data}` when the UI needs a stable
machine-readable error. An error can also return a non-zero `Result` with
replacement vault `State`. Unknown actions produce an error event.

For a `vault` plugin, `req.State` contains the decrypted per-plugin/project
state object, or is empty/`null` when none exists. `Result.State` may replace it, including the `Result`
value returned alongside an error. NoctuaPlan encrypts and stores that state,
then strips it before forwarding the event stream to the browser.

Build statically for the distroless runtime image:

```sh
CGO_ENABLED=0 go build -trimpath -o backend ./src
```

## Raw backend protocol

Normally the SDK handles this. For other languages, the contract is:

- NoctuaPlan starts one backend process per action call; there is no daemon. A
  run times out after 10 minutes; timeout or browser disconnect kills the whole
  process group.
- Executable: `<plugin dir>/<backend>`, working directory: the plugin directory.
- Environment is intentionally small: `PATH`, `HOME=/tmp`, `TMPDIR`, proxy
  variables in both letter cases, and TLS certificate-file variables.
- Standard input is exactly one UTF-8 JSON object followed by EOF. Its complete
  shape is:

```json
{
  "api_version": 1,
  "action": "pull",
  "params": {},
  "project": {"slug": "demo", "yaml": "schema_version: 1\n..."},
  "state": null
}
```

`api_version` is currently always `1`; `action` is the path segment from the
plugin UI; `params` is the object supplied by the plugin UI; `project` is either
`null` or an object with string `slug` and canonical string `yaml`. NoctuaPlan
sends `project` only when the manifest has `project:read`. `state` is sent only
for `vault` plugins and is omitted when that plugin/project has no saved state;
when present it is the decrypted JSON value, usually an object.

- Standard output is UTF-8 newline-delimited JSON. Emit zero or more progress
  events followed by exactly one terminal event. Every line must be one complete
  JSON object and at most 12 MiB. The complete event shapes are:

```json
{"type":"progress","message":"Half done","percent":50}
```

`message` is a string and `percent` is an optional integer percentage.

```json
{"type":"result","yaml":"schema_version: 1\n...","data":{},"message":"Done","state":{}}
```

This is a terminal success. `yaml` is an optional updated project YAML string,
`data` is an optional JSON value returned to the plugin UI, and `message` is an
optional human-readable string. `state` is optional and meaningful only for a
vault plugin. NoctuaPlan removes `state` before the browser sees the event.

```json
{"type":"error","message":"Server returned HTTP 401","code":"auth_required","data":{},"state":{}}
```

This is the terminal failure; `message` is required. `code` is an optional
machine-readable string and `data` an optional JSON value, both forwarded to
the plugin UI. `state` is encrypted/stored for vault plugins and stripped like
a result state. After either terminal event the process should exit promptly.
Another terminal event is a protocol failure. A process that exits without a
terminal event, writes malformed/unknown lines, or writes an overlong line is
also treated as failed. stderr is not sent to the browser; a bounded tail may
appear in the NoctuaPlan server log with the plugin id when the run fails.
NoctuaPlan never deliberately logs action params, vault state or project YAML.

## Raw iframe protocol

Normally the JS SDK handles this. Messages use `postMessage` envelopes with
`noctuaplan: 1`; authenticated plugin messages also carry the host-supplied
`plugin` id and random `nonce`.

Plugin to host:

- `{type:'ready'}`
- `{type:'call',id,action,params}`
- `{type:'propose',id,yaml,summary?,allowNewProject?}`
- `{type:'alert',id,title,message}`
- `{type:'files',id,files:[{name,mime,content}]}`
- `{type:'close',message?}`

Host to plugin:

- `{type:'init',plugin,nonce,theme,project?}`
- `{type:'progress',id,message,percent?}`
- `{type:'response',id,ok:true,data}`
- `{type:'response',id,ok:false,error,yaml?,code?,data?}`

The host validates message shape, artifact names/MIME/types and size limits,
the proposal size, and capabilities. Capability violations produce `ok:false`;
malformed protocol traffic ends the run; authenticated messages with unknown
types are ignored so newer plugins can tolerate an older host. Closing the
window aborts in-flight backend requests. A second iframe load/navigation also
ends the run because the nonce and state can no longer be trusted.

## Review and apply semantics

When a plugin proposes YAML:

1. NoctuaPlan validates it through the same model decoder used for project files.
2. If the open document object, slug or conflict state changed since the plugin
   snapshot was taken, NoctuaPlan refreshes its snapshot and rejects the request
   with `The project changed since the plugin read it. Run the action again.`
   and the fresh YAML. The plugin should run its backend action again rather
   than blindly retrying the same proposal.
3. Otherwise NoctuaPlan normalizes both documents for saving and diffs them.
   Computed start/end dates are ignored. Custom values are compared as
   `custom.<column id>`.
4. No difference returns `unchanged` without showing the review screen.
5. A non-empty diff is shown in the plugin window. The plugin-written summary
   is labelled as such. Added, removed, changed and reordered tasks are shown;
   removals are visually flagged.
6. **Reject** (or **Cancel** in a three-way import-capable review) returns
   `rejected` and writes nothing.
7. **Apply changes**/**Overwrite this project** re-checks staleness, applies
   project + tasks through the normal editing mutation path as one undo step,
   waits for the disk save, and only then returns `applied` with the new
   canonical YAML. Save failure or a mutation rejection is returned as
   `ok:false`.
8. When `allowNewProject` was true, **Import as new project** imports the YAML
   through the normal import API, copies a vault entry if needed, opens the new
   project and returns `imported` with its slug and canonical YAML.

Ctrl+Z can undo an applied review because it is one normal edit. External writes
already made by a backend — for example issues created in Jira or commits pushed
to a remote git server — are **not** undone by rejecting the review or by
undoing the project edit. Backend authors should make external writes
idempotent.

## Debugging

- Browser UI problems: open the browser console. The host reports malformed
  protocol traffic in the plugin window.
- Backend problems: run the executable manually in the plugin directory, paste
  one JSON request on stdin, and inspect its NDJSON stdout. Do not print debug
  output to stdout; use stderr while developing.
- Scan problems: the sidebar's disabled plugin button title and
  `GET /api/plugins` contain the validation error.
- Watch NoctuaPlan container logs for bounded backend stderr after a failed run.
- Remember that iframe network access is deliberately blocked. If `fetch` fails
  inside the iframe, move that work behind a backend action.

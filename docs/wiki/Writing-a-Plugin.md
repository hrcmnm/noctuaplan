[Wiki home](README.md)

# Writing a plugin

This tutorial builds a real minimal plugin named `hello-stats`. The final code on this page was compiled and executed against a throwaway NoctuaPlan container while this wiki was written. It:

- reads the open project snapshot;
- runs a Go backend action;
- counts tasks, summaries and milestones;
- offers a small text report for the user to save.

It does not write project data. Writing is covered afterwards with `project:write` and `propose`.

## Mental model

Write a plugin as two separate pieces:

1. **iframe UI** — HTML/JavaScript running sandboxed, no network access;
2. **optional backend executable** — trusted server-side helper started once per action.

Never print debugging text to backend stdout. Stdout is the protocol. Use stderr for diagnostics while developing.

## Part 1: smallest UI-only plugin

Create a directory whose name is the plugin ID:

```text
plugins/hello-ui/
  manifest.json
  index.html
```

`manifest.json`:

```json
{
  "manifest_version": 1,
  "api_version": 1,
  "id": "hello-ui",
  "name": "Hello UI",
  "version": "1.0.0",
  "description": "Shows the current project slug.",
  "entry": "index.html",
  "capabilities": ["project:read"]
}
```

`index.html`:

```html
<!doctype html>
<meta charset="utf-8">
<title>Hello UI</title>
<link rel="stylesheet" href="/plugins/_sdk/noctuaplan.css">
<script src="/plugins/_sdk/noctuaplan.js"></script>
<main class="plugin">
  <h1>Hello UI</h1>
  <p id="output">Connecting…</p>
</main>
<script>
window.noctuaplan.connect().then(function (op) {
  document.getElementById('output').textContent = 'Open project: ' + op.project.slug
})
</script>
```

Install it by copying `hello-ui/` into the host `PLUGIN_DIR` (`./plugins` by default), then restart or refocus NoctuaPlan. The sidebar refresh occurs on window focus in the current frontend.

This UI-only example works because `project:read` gives the iframe a snapshot as `op.project = {slug,yaml}`. It cannot call a backend because no `backend` field exists.

## Part 2: complete backend plugin

Create:

```text
hello-stats/
  manifest.json
  index.html
  backend            # compiled executable, chmod +x
```

### `manifest.json`

```json
{
  "manifest_version": 1,
  "api_version": 1,
  "id": "hello-stats",
  "name": "Hello Stats",
  "version": "1.0.0",
  "description": "Counts tasks in the open project and offers a small report.",
  "entry": "index.html",
  "capabilities": ["project:read", "files"],
  "backend": "backend"
}
```

Important points:

- directory name must be exactly `hello-stats`;
- `backend` names an executable regular file inside the same plugin directory;
- `files` is required only because the UI offers a report artifact;
- this plugin does not declare `project:write`, so the host will not treat it as a writer.

### `index.html`

```html
<!doctype html>
<meta charset="utf-8">
<title>Hello Stats</title>
<link rel="stylesheet" href="/plugins/_sdk/noctuaplan.css">
<script src="/plugins/_sdk/noctuaplan.js"></script>
<main class="plugin">
  <h1>Hello Stats</h1>
  <p id="project">Connecting…</p>
  <button id="count" type="button">Count tasks</button>
  <button id="report" type="button" hidden>Offer report</button>
  <pre id="output" aria-live="polite"></pre>
</main>
<script>
(function () {
  var output = document.getElementById('output')
  var report = document.getElementById('report')
  var stats = null
  window.noctuaplan.connect().then(function (op) {
    document.getElementById('project').textContent = 'Project: ' + op.project.slug
    document.getElementById('count').addEventListener('click', function () {
      output.textContent = 'Counting…'
      op.backend('stats', {}).then(function (result) {
        stats = result.data
        output.textContent = JSON.stringify(stats, null, 2)
        report.hidden = false
      }).catch(function (error) {
        output.textContent = error.message
      })
    })
    report.addEventListener('click', function () {
      var text = 'Tasks: ' + stats.tasks + '\nSummaries: ' + stats.summaries + '\nMilestones: ' + stats.milestones + '\n'
      op.saveFile({ name: 'hello-stats.txt', mime: 'text/plain', content: text })
    })
  })
})()
</script>
```

The UI does not fetch anything directly. `op.backend` goes through the host and server. `op.saveFile` only offers an artifact; the user still chooses whether/where to save it.

### Go backend: `backend-main.go`

```go
package main

import (
	"context"

	"noctuaplan/pluginsdk"
)

func stats(ctx context.Context, request pluginsdk.Request, progress func(string, int)) (pluginsdk.Result, error) {
	if request.Project == nil {
		return pluginsdk.Result{}, pluginsdk.ErrMissingProject
	}
	progress("Decoding project", 20)
	document, err := pluginsdk.Decode([]byte(request.Project.YAML))
	if err != nil {
		return pluginsdk.Result{}, err
	}
	parents := map[string]bool{}
	for _, task := range document.Tasks {
		if task.ParentID != "" {
			parents[task.ParentID] = true
		}
	}
	stats := map[string]int{"tasks": len(document.Tasks)}
	for _, task := range document.Tasks {
		if parents[task.ID] {
			stats["summaries"]++
		} else if task.Duration != nil && *task.Duration == 0 {
			stats["milestones"]++
		}
	}
	progress("Done", 100)
	return pluginsdk.Result{Message: "Task statistics counted.", Data: stats}, nil
}

func main() {
	pluginsdk.Run(map[string]pluginsdk.Handler{"stats": stats})
}
```

`pluginsdk` types are aliases of the server's model types, so `pluginsdk.Decode` applies real schema validation rather than a loose YAML parse.

### `go.mod` outside the NoctuaPlan repository

The Go package lives in the NoctuaPlan module. When developing in a separate directory, use a `replace` directive:

```go
module example.com/hello-stats

go 1.27.5

require noctuaplan v0.0.0

replace noctuaplan => /absolute/path/to/noctuaplan
```

Then:

```sh
go mod tidy
go build -o hello-stats/backend backend-main.go
chmod 755 hello-stats/backend
```

For a Linux production container, build for Linux if you are on another platform. In this tutorial the build was performed on the same Linux host.

## Verification actually performed

The code above was copied to `/tmp/noctuaplan-plugin-tutorial` during wiki preparation. Results:

```text
go build ... => BUILD_OK
backend size about 4.7 MiB
```

It was then copied into an isolated plugin directory and tested with a throwaway container named `noctuaplan-wiki-plugin-check` on loopback port `18444`. The scan response included:

```json
{"id":"hello-stats","name":"Hello Stats","version":"1.0.0","capabilities":["project:read","files"],"backend":true}
```

with no scan errors. Calling the action directly through the app server streamed:

```json
{"type":"progress","message":"Decoding project","percent":20}
{"type":"progress","message":"Done","percent":100}
{"type":"result","message":"Task statistics counted.","data":{"milestones":1,"summaries":1,"tasks":3}}
```

The throwaway container was removed afterwards.

## Installing and running it yourself

From the NoctuaPlan host checkout:

```sh
mkdir -p plugins
cp -a /path/to/hello-stats plugins/
```

Then restart NoctuaPlan or refocus the browser window. Open a project and click **Hello Stats** in the sidebar.

For `task dev`, `PLUGIN_DIR` is mounted read-only into the development API container. You do not need to rebuild the app image for a pure user plugin, but the backend executable must already exist and be executable.

## Adding a write-capable plugin

To modify the project, declare both capabilities:

```json
"capabilities": ["project:read", "project:write"]
```

Then produce a valid schema-version-1 YAML document and call:

```js
op.propose(yaml, 'Short plugin-written summary.', { allowNewProject: true }).then(function (review) {
  // review.outcome: unchanged, rejected, applied or imported
})
```

Rules you must design around:

1. `propose` is not a write API; it opens a user review.
2. The user can reject. Rejection is a normal outcome.
3. If the project changed since your snapshot, NoctuaPlan rejects with fresh YAML. Run your backend logic again rather than retrying stale output blindly.
4. Do not perform irreversible external writes before the review is accepted if you can avoid it.
5. If your backend must perform external writes, make them idempotent; NoctuaPlan cannot undo them.

A backend can return project YAML in `Result.YAML`, but even that is only data returned to the plugin UI. It becomes a project change only if the UI calls `propose` and the user accepts.

## Using vault state

Declare `vault`:

```json
"capabilities": ["project:read", "vault"]
```

Then a backend handler receives decrypted `request.State` and can return `Result.State`:

```go
return pluginsdk.Result{
	Message: "Settings saved.",
	State: map[string]string{"example": "value"},
}, nil
```

Guidelines:

- state must be valid JSON;
- it is per plugin and per project slug;
- the server strips it from the browser stream;
- a missing state arrives as empty/nil depending on invocation; do not assume your key exists;
- include your own version field if the format may evolve;
- never store large documents in it; it is intended for settings/credentials-like small state;
- the vault must be unlocked or the server returns locked before spawning your backend.

## Coded backend errors

Return `*pluginsdk.Error` when UI logic needs structured handling:

```go
return pluginsdk.Result{}, &pluginsdk.Error{
	Code:    "example_invalid",
	Message: "Explain what the user can fix.",
	Data:    map[string]string{"field": "example"},
}
```

In the iframe:

```js
op.backend('action', {}).catch(function (error) {
  if (error.code === 'example_invalid') {
    // show targeted UI
  }
})
```

Use stable lowercase snake-case-like codes. Git Sync is the best in-repository example.

## Raw backend protocol without `pluginsdk`

You can write backends in any language if the executable implements the exact stdin/stdout contract. Minimal pseudocode:

```text
read one JSON object from stdin
write zero or more {"type":"progress","message":"...","percent":N} lines
write exactly one {"type":"result","message":"...","data":...} line
exit successfully
```

or exactly one terminal error:

```json
{"type":"error","message":"Readable failure","code":"example"}
```

Do not write banners, logs or whitespace-only lines to stdout. Do not emit two terminal events. Do not keep running indefinitely; the framework timeout is 10 minutes.

## Debugging

### Scan problems

Check:

```sh
curl http://localhost:8080/api/plugins
```

A scan error identifies the plugin directory and validation failure. Common mistakes:

- directory name not equal to `id`;
- missing executable bit;
- backend path is served as a file or does not exist;
- unknown capability;
- unsupported manifest/API version;
- control characters or invalid semantic version;
- symlink escaping the plugin directory.

### Backend protocol problems

Run the executable manually in its plugin directory and paste one request on stdin. Example shape:

```json
{"api_version":1,"action":"stats","params":{},"project":{"slug":"demo","yaml":"..."}}
```

Inspect stdout as NDJSON. Use stderr for debug printing. NoctuaPlan container logs include a bounded stderr tail after failed backend runs.

### Browser problems

Open browser developer tools. Remember that `fetch` inside the iframe intentionally fails because `connect-src 'none'`. Move such work into a backend action.

## Distribution and installation cautions

A plugin backend is executable code with server permissions. Users should inspect it and install it deliberately. There is currently no plugin package signing, versioned update system or permission prompt beyond the capability display. Those are possible future work, not implemented protections.

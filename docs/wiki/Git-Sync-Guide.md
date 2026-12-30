[Wiki home](README.md)

# Git Sync guide

Git Sync is the built-in plugin that synchronizes the open NoctuaPlan project with one YAML file in a git repository. It supports HTTPS, HTTP, SSH and `git://` repository URLs and both SHA-1 and SHA-256 repository object formats. It never merges and never force-pushes.

This page is a task-oriented manual. For the trust and crypto details see [Security Model](Security-Model.md); for plugin internals see [Plugin Architecture](Plugin-Architecture.md).

## What synchronization means

Git Sync tracks, per project:

- repository URL;
- either one branch or one tag;
- path of the project YAML file inside the repository;
- commit author name/email;
- optional SSH private key;
- SSH host-key trust pins;
- the last accepted synchronized file blob ID (the sync baseline).

These durable settings live encrypted in the NoctuaPlan plugin vault. HTTP credentials and SSH key passphrases entered in retry dialogs are **not** stored there; they live only in the plugin window's JavaScript memory and are cleared when the window closes. They are also scoped to the exact repository URL for which they were entered.

A pull does not blindly overwrite the open project. The returned YAML is validated, diffed and reviewed. A push first verifies that the exact committed tree blob matches the canonical project YAML and that the remote state is compatible with the sync baseline.

## First-time vault setup

Git Sync stores settings encrypted. The first time it needs the vault, NoctuaPlan asks you to create a vault password.

![Vault creation/unlock dialog for the Git Sync plugin](images/vault-dialog.png)

Rules and consequences:

- Password minimum: 8 characters.
- The password is not stored. Argon2id derives the encryption key.
- The derived key exists only in server memory until you lock the vault or restart/stop the server.
- Forgetting the password means the encrypted settings cannot be recovered.
- **Forgot password** leads to an explicit reset that deletes all encrypted plugin settings and keys for every project. Project YAML files are not affected.
- **Lock** in the plugin window discards the in-memory key and closes the plugin.

If the vault file is corrupt or tampered with, NoctuaPlan still shows the unlock/reset path and the error rather than pretending no vault exists. Do not edit `data/vault/vault.json` manually.

## Opening Git Sync

Open a project, then click **Git Sync** in the sidebar. The plugin opens directly in a centered modal. There is no extra consent screen; the header lists what the plugin can do.

Saved repository settings load without automatically contacting the remote. You can use **Pull from git** or **Push to git** directly with saved settings.

![Git Sync form in a dark theme](images/plugin-form.png)

## Connecting and browsing a repository

The **Connect** button is beside **Repository URL**. Connecting performs a remote reference listing only; it does not clone onto disk and does not change the sync baseline.

![Connected repository with branch/tag dropdown and file tree](images/connect.png)

After connecting:

1. Git Sync lists branches and tags.
2. The dropdown groups them under **Branches** and **Tags**.
3. The previously saved branch/tag is preselected if it still exists; otherwise the remote default branch is preferred.
4. A shallow, in-memory file listing is loaded for the selected ref.
5. Directories are sorted before files; folders expand/collapse.
6. Click a regular file to put its path into **Project file path**.
7. Symlinks and submodules are visible but disabled because only regular files can be synchronized.
8. Use **New file here** at the root or in a folder to fill `<folder>/project.yaml` or `project.yaml`. The filename portion is selected in the editable path field so you can rename it immediately.
9. Changing branch/tag reloads the tree and preserves the current path.
10. Changing the URL clears refs, tree, branch/tag and transient credentials/passphrase.

The path field remains editable. You are not limited to existing files because pushing can create a file.

The file listing is capped at the first 20,000 entries. It never sends file contents; it is only a tree listing.

### Empty repositories

For an empty repository, Git Sync says it is empty, offers branch `main`, shows an empty tree with root **New file here**, and push can create the first commit.

### Public and private HTTP repositories

- A public repository can connect, browse and pull with no credential prompt.
- Credentials are requested when the server requires authentication. For a public repository that is normally only at push time.
- A private repository may already require credentials during connect/browse/pull.
- If credentials are wrong, Git Sync asks again.
- Cancelling the credential dialog stops the operation. For push, the popup explains that pushing needs a username and access token and that the repository remains unchanged.

![Credential prompt in the Git Sync plugin](images/credential-modal.png)

The prompt says that GitHub, GitLab and Bitbucket usually require an access token rather than the account password. Use the token type and permissions required by your provider; NoctuaPlan itself does not dictate a provider-specific token scope.

## Pulling

1. Ensure URL, branch/tag and path are set.
2. Click **Pull from git**.
3. The backend clones in memory, reads the file and returns its YAML plus the blob/commit identity.
4. NoctuaPlan validates and diffs the YAML against the current project.
5. Review the change.

![Review after a pull, with overwrite/import/cancel choices](images/pull-review.png)

The review choices are:

- **Overwrite this project** / apply — replace the open project's project settings and tasks through the normal editing mutation path. This is one Ctrl+Z undo step.
- **Import as new project** — create a separate project instead of overwriting. Vault settings are copied to the new slug when applicable.
- **Cancel** / reject — write nothing.

If there is no difference, the outcome is `unchanged` and no review screen appears. Only after an overwrite/import/unchanged outcome does Git Sync accept the pulled blob as the new sync baseline. Rejecting or closing leaves the baseline unchanged.

## Pushing

1. Select a **branch**, not a tag.
2. Enter **Author name** and **Author email**.
3. Enter a commit message.
4. Click **Push to git**.

The backend:

- clones/fetches in memory only;
- reads the current remote state;
- checks the sync baseline to detect whether the remote file changed independently;
- materializes the current canonical project YAML at the configured repository path;
- commits it as one commit;
- verifies that the blob at that path in the in-memory pushed tree is byte-identical to the app YAML;
- pushes without force.

A `.gitignore` rule matching the project path does **not** silently prevent synchronization: the backend stages the exact path without relying on status filtering and verifies the resulting blob before pushing.

After push, unrelated repository files, executable bits and symlinks are left unchanged. Integration tests exercise nested files and file modes for both SHA-1 and SHA-256 repositories.

## Branches and tags

At most one of branch/tag is set in saved state. Existing settings from before tags existed remain valid because `tag` is optional.

- Branches support pull and push.
- Lightweight and annotated tags support connect/file browsing/pull.
- Tags are read-only: the UI disables **Push to git** and shows a short explanation; the backend also returns `tag_read_only` before contacting the remote for a write.

Changing URL, branch, tag or path clears the sync baseline because the saved baseline no longer describes the same remote file.

## HTTPS tokens and HTTP warnings

Use HTTPS whenever possible. If the URL begins with plain `http://`, the form shows a warning because credentials and data are not protected by TLS.

Do not embed a password in the URL. NoctuaPlan rejects repository URLs containing a password and asks only when the server requires credentials. Custom/private certificate authorities are not supported by the current git transport; TLS verification failures are reported as `tls_certificate`.

## SSH keys, passphrases and host trust

SSH URLs can be standard (`ssh://...`) or scp-like (`user@host:path`).

### Selecting a key

Use **Choose SSH private key** in the plugin UI. The key file content is stored encrypted in the vault. It is not a filesystem path reference and it does not use or mount your `~/.ssh` directory. **Remove SSH key** deletes the stored key entry while keeping other settings.

### Passphrases

If the private key is encrypted, the backend returns `passphrase_required` and the UI asks for the passphrase. The passphrase is kept only in the plugin window's memory until the window closes, and it is scoped to the exact repository URL. A wrong passphrase re-prompts.

### First connection to a host

For an unknown SSH host, the modal shows:

- host;
- key type;
- SHA256 fingerprint.

Verify it against the hosting provider's published fingerprints before choosing **Trust and retry**. The pin is stored in encrypted vault state as a typed fingerprint (`<key-type> <SHA256:fingerprint>`).

### Changed host keys

If the offered key does not match the pin, Git Sync refuses the connection. Older pins that contain only a bare fingerprint are still accepted: on mismatch NoctuaPlan retries other host-key families and upgrades the pin only after an exact fingerprint match. It never accepts, replaces or adds a pin on mismatch.

The changed-host message includes:

- host;
- stored fingerprint;
- offered key type;
- offered fingerprint;
- advice to verify against provider-published fingerprints and use **Forget settings** only if the change is genuine.

This protects against silent man-in-the-middle replacement. It also means legitimate provider key rotation requires explicit user action.

## Conflicts

Git Sync deliberately does not merge. A conflict means the remote file state no longer matches the last accepted sync baseline or fast-forward expectations.

![Git conflict popup](images/conflict-popup.png)

Typical causes:

- someone edited or deleted the file in git since your last successful pull/push;
- the remote advanced after the in-memory clone but before push ref advertisement;
- you pushed or pulled in another NoctuaPlan instance using the same project/settings;
- the repository was force-pushed or rewritten externally;
- the path/branch/tag/URL changed, invalidating the baseline.

Resolution is external and deliberate:

1. Inspect the repository history outside NoctuaPlan.
2. Decide which version is authoritative.
3. If git contains the desired version, pull and overwrite/import.
4. If NoctuaPlan contains the desired version, reconcile the repository externally first. Depending on the situation this can mean committing/restoring the desired file in git, choosing another path, or using **Forget settings** and then re-establishing synchronization with a careful pull/push.
5. Never expect Git Sync to merge task-level edits or force-push over someone else's commit.

When a baseline exists but the file was deleted in git, the message is specific: restore it in git, choose another path, or use **Forget settings** and push again. **Forget settings** opens a confirmation because it deletes stored repository settings, sync baseline and SSH private key for that project.

## Error popups and what to do

The backend sends machine-readable error codes. The UI normally shows the readable message inline and in a NoctuaPlan alert. This table lists the implemented coded errors and practical responses.

| Code/message family | Meaning and what to do |
| --- | --- |
| `invalid_url` | URL missing, whitespace-containing, syntactically invalid, unsupported scheme, `file://`, scp-like parse failure, or password embedded. Use HTTPS/HTTP/SSH/git URL or valid scp-like SSH; remove embedded passwords. |
| `path_invalid` | Path missing, uses backslashes, is absolute/unclean, contains `..`, empty/dot/`.git` segments, names no file, crosses a non-directory, or refers to directory/symlink/non-regular file. Choose a normal file path in the tree. |
| `invalid_branch` / `invalid_tag` | Git ref name invalid according to backend validation. Correct the name. |
| `invalid_ref` | Both branch and tag were set. Choose at most one. |
| `message_required` | Enter a commit message before push. |
| `author_required` | Enter author name and email before push. |
| `tag_read_only` | You selected a tag. Tags can be browsed/pulled but not pushed. Choose a branch. |
| `read_only_git` | `git://` transport can read but not write on this server. Use HTTPS or SSH for push. |
| `bad_key` | No key selected when required, or the stored encrypted private key cannot be parsed/read. Choose a valid OpenSSH private key. |
| `passphrase_required` | The private key is encrypted or the previous passphrase was wrong. Enter the passphrase. Cancelling stops the operation. |
| `unknown_host` | First-time SSH host. Verify host/key type/SHA256 fingerprint externally, then **Trust and retry**. |
| `changed_host` | Offered host key does not match the pin. Treat as suspicious; verify provider rotation before forgetting/re-pinning. |
| `auth_required` | Server rejected credentials or requires username/token. Enter correct credentials. Cancelling a push leaves the remote unchanged. |
| `repository_not_found` | Repo missing, wrong URL, no permission with current credentials, or no readable default branch where one was required. Check URL and access. |
| `branch_not_found` | Branch/ref not found. Reconnect and choose an existing branch/tag. |
| `host_unreachable` | DNS resolution failure, timeout or network unreachable. Check hostname, network, proxy and container connectivity. |
| `tls_certificate` | TLS verification failed. Custom certificate authorities are not supported; use a publicly verifiable certificate or another transport. |
| `rejected_by_remote` | Receive hook or server policy rejected push. Read the included remote message and fix the repository-side policy/content. |
| `conflict` | Remote file/state changed since baseline or fast-forward protection triggered. Resolve outside the app as described above. |
| `file_not_found` | The configured file does not exist at the selected ref. Choose another file/path or create it with push after considering baseline state. |
| `invalid_project` | The file in git is not valid NoctuaPlan schema-version-1 YAML. Fix or choose another file. |
| `invalid_blob` | Internal acknowledgement did not contain a valid git blob hash. Do not ignore it; it means pull/accept did not complete. |
| `protocol_error` | Server sent an unexpected protocol/parse response. Detail is truncated to the first 200 characters so raw capability dumps are not dumped into the UI. Check server compatibility/proxy interference. |
| plugin process/protocol errors | Backend timeout, malformed NDJSON, missing terminal event or nonzero exit. Check container logs for bounded stderr tail. |

Uncoded validation failures in the form — missing URL/path, missing author or commit message — are shown inline before any backend operation.

## Limitations

Current implemented boundaries:

- one NoctuaPlan project ↔ one file path in one repository/ref;
- no automatic merge;
- no force-push;
- no pushing to tags;
- no direct use of agent keys or host `~/.ssh` paths;
- no custom certificate-authority support;
- no file contents in the repository browser;
- file tree capped at 20,000 entries;
- backend action timeout is the plugin framework default of 10 minutes;
- sync settings are per project slug in the vault;
- HTTP credentials/passphrases are transient and disappear when the plugin window closes;
- `git://` is read-only for practical use in this plugin;
- Git Sync depends on the go-git v6 beta transport implementation. This is documented and tested but is still a beta dependency.

## Operational checklist

Before pushing to an important repository:

1. Confirm URL/ref/path visually in the connected tree.
2. Pull and inspect the review first if uncertain.
3. Use a provider access token rather than account password.
4. Verify SSH fingerprints out of band.
5. Keep repository backups/history; NoctuaPlan never replaces the need for git hygiene.
6. If a conflict appears, stop and resolve externally rather than repeatedly clicking push.

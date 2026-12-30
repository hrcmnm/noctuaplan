[Wiki home](README.md)

# Security model

NoctuaPlan is designed primarily as a loopback, single-user application. Its security posture is explicit but narrow. This page separates implemented protections from things that are not protected.

## Deployment boundary

### Default

The host port is bound to `127.0.0.1` by default. That means only processes/users on the same machine can reach the web UI in normal use.

### No login

There is **no authentication or authorization system**:

- no users;
- no sessions;
- no roles;
- no per-project permissions;
- no audit trail;
- no CSRF login secret because there is no login at all.

Setting `BIND_ADDRESS=0.0.0.0` means anyone who can reach the port can read, modify, delete, import and export every project and can use an unlocked plugin vault. Treat that as a conscious decision to expose the whole data directory's project layer, not as a convenience feature.

## What the HTTP guards do — and do not do

### Host header check

When `ALLOWED_HOSTS` is set or defaults to loopback names, requests with other Host values receive 403. This is DNS-rebinding protection.

If the server is bound to a non-loopback address and no `ALLOWED_HOSTS` is set, any Host is accepted because the deployment is assumed intentionally network-visible.

### `X-NoctuaPlan` write header

Every non-GET/HEAD request must include `X-NoctuaPlan: 1`. A foreign website cannot add this header in a cross-origin browser request without a CORS preflight, and NoctuaPlan does not approve CORS preflights.

This helps prevent drive-by CSRF from another website. It does **not** authenticate a user or stop any local process/malicious script that can directly send the header.

### Response headers

The application sends:

- restrictive CSP;
- `X-Content-Type-Options: nosniff`;
- `Referrer-Policy: no-referrer`.

Plugin files use a stricter CSP described in [Plugin Architecture](Plugin-Architecture.md).

## Filesystem exposure

Project YAML files are plaintext by design. Anyone with read access to `DATA_DIR` can read every project. Anyone with write access can modify/delete them; NoctuaPlan detects many such changes through revisions/watch events but cannot prevent them.

The server writes files as the container user configured by Compose. File permissions on project YAML are existing mode or `0644` for new files, so host-local permissions matter. Do not treat project files as secrets.

## Vault cryptography

The vault protects plugin settings such as Git Sync repository settings and SSH private keys.

### Implemented parameters

| Item | Current implementation |
| --- | --- |
| password minimum | 8 characters |
| KDF | Argon2id |
| time parameter | 3 |
| memory | 65536 KiB |
| threads | 4 |
| derived key length | 32 bytes |
| salt | 16 random bytes |
| encryption | AES-GCM |
| nonce | 12 random bytes per entry |
| verifier | encrypted known plaintext |
| file mode | `0600` |
| vault directory mode | `0700` |

The password itself is not stored. Unlock derives a key and decrypts a verifier entry. A wrong password yields 403 at the HTTP layer.

### Memory exposure

While unlocked, the derived key exists in server-process memory. Any plugin backend running with server permissions could potentially access the same machine/resources according to operating-system privileges; NoctuaPlan does not provide memory isolation between server and plugin backend. Locking zeroes the key slice, but Go cannot provide perfect guarantees about copies made by runtime/compiler behavior beyond this implemented best effort.

Stopping the server process discards the key because it is not persisted.

### Plaintext mapping limitation

The vault's plaintext map key `plugin/slug` is not authenticated. Someone with write access to the vault file could rename/remap entries. They could not decrypt contents merely by doing so, because encrypted entries use random IDs as AEAD associated data and payloads repeat the ID. This limitation is documented in code and listed in [Future Work](Future-Work.md).

### Corruption/tampering

Malformed or tampered vault data is not overwritten silently. The vault reports initialized with a load error, letting the user choose explicit reset. Reset deletes all plugin settings/keys.

## Plugin security

### Iframe UI isolation

The plugin iframe:

- uses sandbox `allow-scripts`;
- has no network access under CSP (`connect-src 'none'`);
- cannot frame others, use workers/objects/forms, or navigate the host;
- uses a nonce-bound postMessage protocol;
- receives project YAML only if `project:read` is declared.

This reduces what UI code can do by itself. It does not make a malicious plugin harmless because it can still ask the host user to approve actions, display misleading UI, or invoke its trusted backend.

### Backend trust

A backend executable:

- runs as a child process of the NoctuaPlan server;
- inherits server user permissions;
- can read **and write** files, including project YAML, and use the network and other resources available to the server user/container;
- receives project YAML when `project:read` is declared;
- receives decrypted vault state for its own plugin/project when `vault` is declared.

NoctuaPlan limits process lifetime/protocol output, but does not sandbox syscalls, CPU, memory or network. Installing a backend plugin is like installing software in the NoctuaPlan container/host permission context.

### Review limitation

The review system covers changes a plugin proposes through the host API. It does not stop a backend executable from editing project files directly on disk. Nor can it protect external systems. If a backend already pushed a commit or called an external API, rejecting the project diff does not reverse that action.

## Git Sync security properties

- HTTPS credentials are transient plugin-window memory, not vault-persisted.
- SSH private keys are stored encrypted in the vault after explicit file selection.
- SSH passphrases are transient plugin-window memory.
- Transient credentials/passphrases are scoped to the exact URL entered and cleared on URL change.
- Host keys are pinned by type + SHA256 fingerprint.
- Unknown hosts require explicit trust.
- Changed keys are refused; mismatches never automatically replace pins.
- Push never uses force and has client-side fast-forward/conflict protection.
- TLS certificate verification is not disabled; custom CAs are unsupported rather than bypassed.
- Plain `http://` displays a warning but is not forbidden.

## Container hardening

The normal Compose deployment uses:

- read-only root filesystem;
- tmpfs `/tmp`;
- `cap_drop: ALL`;
- `no-new-privileges`;
- read-only user plugin mount;
- distroless production base image;
- nonroot image user by default.

These reduce server compromise impact but do not create a plugin backend sandbox. Bind mounts intentionally grant access to data/plugin directories.

## Network/runtime supply-chain posture

The production application does not load runtime browser assets from the internet. Base images and package dependencies are pinned in lockfiles/image digests. The first build necessarily downloads them.

End-to-end tests fail browser tests on off-origin HTTP requests from the app. This is a regression test for accidental external runtime loading, not a runtime firewall for backend processes.

## Data-loss protections relevant to security

- atomic project writes;
- atomic vault writes;
- revision conflict detection;
- malformed files never auto-overwritten;
- explicit reset required for corrupt vault;
- no automatic force-push or host-key replacement.

These are integrity protections, not confidentiality protections.

## Practical hardening advice

1. Keep `BIND_ADDRESS=127.0.0.1`.
2. Do not expose the port through a reverse proxy unless you add authentication outside NoctuaPlan and understand the remaining trust model.
3. Use host filesystem permissions on `DATA_DIR`.
4. Install only plugin backends you trust as server-side code.
5. Lock the vault when finished using vault-capable plugins.
6. Use unique, least-privileged git access tokens.
7. Prefer HTTPS or SSH over plain HTTP/git transport.
8. Verify SSH fingerprints out of band.
9. Keep backups outside the same write permission boundary.
10. Remember encryption of the vault does not encrypt project YAML.

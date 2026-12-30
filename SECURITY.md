# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue or pull
request. On GitHub, open the **Security** tab of this repository and choose
**Report a vulnerability**.

Include the version or commit, how to reproduce the problem and what an attacker
could do with it. Do not send real tokens, keys, passwords or project files.

This is a personal project maintained on a best-effort basis, with no
guaranteed response time. Fixes go to the latest code on `develop`; older
versions are not patched.

## What is in scope

NoctuaPlan has no login and is meant to listen on `127.0.0.1`. That anyone who can
reach the port can use it, and that an installed plugin backend can do whatever
the server can, are documented design limits rather than vulnerabilities.

Ways around the documented protections are in scope, for example a web page
reaching a local NoctuaPlan, a plugin UI escaping its sandbox, recovering vault
contents without the password, or Git Sync overwriting remote work.

See the [security model](docs/wiki/Security-Model.md) for the full picture.

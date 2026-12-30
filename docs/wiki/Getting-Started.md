[Wiki home](README.md)

# Getting started

This page takes you from a clean checkout to a first project. The commands below are exactly the targets in `Taskfile.yml`; if you prefer not to install Task, equivalent Compose commands are shown.

## Prerequisites

- Docker with Compose v2, or Podman. The task runner detects Docker first and falls back to Podman when Docker is absent.
- Task 3, version `v3.55.0` or newer. The README gives this Go install command:

```sh
go install github.com/go-task/task/v3/cmd/task@v3.55.0
```

- Git, to clone the repository.
- Enough disk/network access for the **first build**. Base images and npm/Go packages are pinned. The built application does not load runtime assets from the internet.

## Clone and start

```sh
git clone https://github.com/hrcmnm/noctuaplan.git
cd noctuaplan
task up
```

`task up`:

1. creates the configured data and plugin directories if needed;
2. builds or rebuilds the production image;
3. starts the container in the background;
4. waits for `/noctuaplan healthcheck` inside the container;
5. prints the local URL and project-file directory.

Open the printed address. With defaults it is:

```text
http://localhost:8080
```

A fresh `task up` starts with **no projects**. `task dev` and tests seed a sample project, but the production start does not.

## Your first project

1. In the left sidebar, choose **New project**.
2. Keep or change the proposed name and choose **Create**.
3. Press **Insert**, click **Add task**, or press **Ctrl+Enter**.
4. Type a task name and press **Enter**.
5. Change its duration in the **Duration** column. Duration is in working days.
6. Add another task and put `1` in its **Predecessors** column to make it follow row 1.
7. Select rows and use **Tab** / **Shift+Tab** to build a hierarchy.
8. Try the **Split View**, **Grid Only** and **Gantt Only** buttons.
9. Use the project settings gear to change the start date, working days, holidays, currency, description and custom columns.

The save status in the toolbar normally changes through `Saving…` to `Saved` automatically. You do not press a save button.

## Where data lives

With defaults:

```text
./data/projects/<slug>.yaml
./data/vault/vault.json   # only after creating the plugin vault
./plugins/                # user-installed plugins, mounted read-only
```

The file name slug is derived from the project name. Example: `Board bring-up` becomes `board-bring-up.yaml`; collisions get `-2`, `-3`, and so on.

Project files are ordinary YAML. You can back up, copy or edit them while NoctuaPlan runs. The watcher normally notices within about one second; see [User Guide](User-Guide.md) for exactly what happens.

The vault file is not a project backup mechanism. It contains encrypted per-plugin settings and is created only when a vault-capable plugin first asks you to create a password. Do not edit it by hand.

## Stopping, restarting and logs

```sh
task logs      # follow logs
task restart   # restart container
task down      # stop and remove containers; project files remain on disk
task up        # start again
```

`task stop` and `task run` are aliases for `down` and `up` respectively.

## Configuration

Copy `.env.example` to `.env` and adjust values. Every value is optional. The Compose files consume these settings:

| Variable | Default | Meaning |
| --- | ---: | --- |
| `PORT` | `8080` | host port published for the web UI |
| `BIND_ADDRESS` | `127.0.0.1` | host address the port is bound to; also used by the server-side default Host allow-list logic |
| `ALLOWED_HOSTS` | empty | comma/space-separated Host header names accepted by the server; empty allows loopback names when bound to loopback, otherwise any name |
| `DATA_DIR` | `./data` | host directory containing `projects/` and possibly `vault/` |
| `PLUGIN_DIR` | `./plugins` | user plugin directory, mounted read-only |
| `DEV_PORT` | `5173` | host port for the Vite server in `task dev` |
| `USERNS_MODE` | normally empty | rootless Podman uses `keep-id`; Docker must keep this empty |

There are also server environment variables not normally set in `.env`: `BUILTIN_PLUGIN_DIR` selects the built-in plugin directory when running the binary directly (`./builtin-plugins` by default), and `SEED_SAMPLE=1` creates the sample project in an empty store. The production image sets `LISTEN_ADDR=0.0.0.0`, `PORT=8080`, `DATA_DIR=/app/data`, `PLUGIN_DIR=/app/plugins` and `BUILTIN_PLUGIN_DIR=/app/builtin-plugins` inside the container.

> **Warning:** NoctuaPlan has **no login**. `BIND_ADDRESS=0.0.0.0` makes every project readable, editable and deletable by anyone who can reach the port, and also exposes use of an unlocked plugin vault. Read [Security Model](Security-Model.md) first.

## Running without Task

From the repository root:

```sh
mkdir -p data plugins
docker compose -f compose.yaml up -d --build
docker compose -f compose.yaml logs -f
docker compose -f compose.yaml down
```

For rootless Podman without Task, copy `.env.example` to `.env`, uncomment `USERNS_MODE=keep-id`, and use a Compose implementation while preserving the Docker health-check image format:

```sh
BUILDAH_FORMAT=docker podman-compose up -d --build
```

The README notes that `podman compose` may instead delegate to Docker's Compose plugin; then the Podman user socket may need to be running, for example with `systemctl --user start podman.socket` on systems that use systemd user services.

## Podman

Every Task target supports Podman. Selection rules:

1. an explicit `ENGINE` variable wins;
2. Docker is used when `docker --version` identifies Docker;
3. otherwise Podman is used when installed.

Force it consistently:

```sh
task up ENGINE=podman
task logs ENGINE=podman
task down ENGINE=podman
```

or:

```sh
export ENGINE=podman
```

Docker and Podman have separate image/container stores, so mixing engines without specifying `ENGINE` can make commands appear to “lose” containers.

Rootless Podman specifics documented in the repository:

- `task` sets `USERNS_MODE=keep-id` when rootless Podman is detected so files remain owned by you.
- Containers do not automatically survive logout/reboot unless you configure lingering and a restart mechanism such as `loginctl enable-linger` and `systemctl --user enable podman-restart.service`; the shipped service uses `restart: unless-stopped`, while the README notes that some restart services only restart `restart: always` containers.
- Rootless Podman normally cannot publish privileged ports below 1024.

## Troubleshooting a first run

| Symptom | What to check |
| --- | --- |
| `task: command not found` | Install Task, or use the Compose commands above. |
| Compose cannot find the engine | Check `docker compose version`, `podman-compose` or `podman compose`; use `ENGINE=` explicitly. |
| Port already in use | Set `PORT=another-port` in `.env`, then `task up`. |
| Browser cannot connect | Run `task where`; verify whether it printed `localhost` and the configured port. Run `task logs`. |
| Container unhealthy during `task up` | `task up` prints recent logs itself. Check whether `DATA_DIR` is writable by the container user. |
| Project files become owned unexpectedly | With rootless Podman use Task or `USERNS_MODE=keep-id`; do not mix arbitrary manual UID settings. |
| `host not allowed` responses | Set `ALLOWED_HOSTS` to the exact DNS name you use, or keep the loopback default. |
| Nothing appears in `data/projects` | Create a project first; a production start intentionally begins empty. |
| Plugin does not appear | Check `GET /api/plugins` or container logs; manifest validation errors are reported there and in the sidebar tooltip. |

## Cleaning up

```sh
task clean       # containers/images/local build output; never ./data
task clean-data  # permanently delete project YAML files after typing "delete"
```

`task clean` intentionally does not prune Docker's shared BuildKit cache because that cache can contain layers belonging to unrelated projects.

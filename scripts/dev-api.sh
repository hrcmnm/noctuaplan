#!/bin/sh
# Rebuilds and restarts the API whenever Go sources or embedded files change.
stamp=/tmp/stamp
pid=
trap '[ -n "$pid" ] && kill "$pid" 2>/dev/null; exit 0' INT TERM

while true; do
  touch "$stamp"
  mkdir -p /tmp/builtin-plugins/git-sync
  cp builtin/git-sync/manifest.json builtin/git-sync/index.html builtin/git-sync/app.js builtin/git-sync/style.css /tmp/builtin-plugins/git-sync/ 2>/dev/null || true
  if go build -o /tmp/builtin-plugins/git-sync/backend ./builtin/git-sync && go build -o /tmp/noctuaplan ./cmd/noctuaplan; then
    chmod 755 /tmp/builtin-plugins/git-sync/backend
    /tmp/noctuaplan &
    pid=$!
  fi
  while [ -z "$(find cmd internal pluginsdk builtin go.mod -newer "$stamp" \( -name '*.go' -o -name '*.yaml' -o -name '*.js' -o -name '*.html' -o -name '*.css' -o -name go.mod \) -print -quit)" ]; do
    sleep 1
  done
  echo "change detected, rebuilding"
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null
    wait "$pid"
    pid=
  fi
done

#!/bin/sh
# Rebuilds and restarts the API whenever Go sources or embedded files change.
stamp=/tmp/stamp
pid=
trap '[ -n "$pid" ] && kill "$pid" 2>/dev/null; exit 0' INT TERM

while true; do
  touch "$stamp"
  if go build -o /tmp/noctuaplan ./cmd/noctuaplan; then
    /tmp/noctuaplan &
    pid=$!
  fi
  while [ -z "$(find cmd internal go.mod -newer "$stamp" \( -name '*.go' -o -name '*.yaml' -o -name go.mod \) -print -quit)" ]; do
    sleep 1
  done
  echo "change detected, rebuilding"
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null
    wait "$pid"
    pid=
  fi
done

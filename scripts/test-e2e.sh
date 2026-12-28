#!/bin/sh
# Runs the browser tests against a throwaway stack and removes its data.
set -eu

: "${E2E:?E2E compose command is required}"
mkdir -p test-results
E2E_DATA="$(mktemp -d)"
export E2E_DATA

cleanup() {
  $E2E down -v >/dev/null 2>&1 || true
  rm -rf "$E2E_DATA"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

$E2E build
$E2E up -d noctuaplan
$E2E run --rm e2e

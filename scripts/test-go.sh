#!/bin/sh
# Formatting, vet and the race-enabled tests with a coverage summary.
set -e
unformatted=$(gofmt -l cmd internal pluginsdk builtin)
test -z "$unformatted" || { echo "gofmt needed: $unformatted"; exit 1; }
go vet ./...
go test -race -count=1 -cover -coverprofile=/tmp/cover.out ./...
printf '\nGo coverage (statements): '
go tool cover -func=/tmp/cover.out | awk '/^total:/ {print $3}'

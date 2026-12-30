ARG NODE_IMAGE=docker.io/library/node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
ARG GO_IMAGE=docker.io/library/golang:1.27.5-trixie@sha256:9e90ede802d84ae4c908cea5ebd9751386bd5c925d94e51c45b38844341e4e50
ARG RUNTIME_IMAGE=gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5

# ---- frontend -------------------------------------------------------------
# Dependencies live one level above the sources, so the dev container can mount
# ./web without hiding them.
FROM ${NODE_IMAGE} AS web-deps
WORKDIR /deps
COPY web/package.json web/package-lock.json web/.npmrc ./
RUN npm ci --no-update-notifier && chmod -R a+rX /deps
WORKDIR /deps/web

FROM web-deps AS web-build
COPY web/ ./
RUN npm run build

FROM web-deps AS test-web
COPY web/ ./
COPY internal/sample/sample-project.yaml /deps/internal/sample/
COPY internal/plugins/sdk.js /deps/internal/plugins/sdk.js
COPY builtin/git-sync/app.js /deps/builtin/git-sync/app.js
CMD ["sh", "-c", "npm run check && npm run test:unit -- --coverage.reportsDirectory=/tmp/coverage"]

FROM web-deps AS dev-web

# ---- backend --------------------------------------------------------------
FROM ${GO_IMAGE} AS go-deps
ENV GOTOOLCHAIN=local GOFLAGS=-buildvcs=false
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download

FROM go-deps AS test-go
COPY cmd ./cmd
COPY internal ./internal
COPY pluginsdk ./pluginsdk
COPY builtin ./builtin
COPY scripts ./scripts
CMD ["sh", "scripts/test-go.sh"]

FROM go-deps AS dev-api
ENV HOME=/tmp GOCACHE=/tmp/gocache

FROM go-deps AS build
COPY cmd ./cmd
COPY internal ./internal
COPY pluginsdk ./pluginsdk
COPY builtin ./builtin
COPY LICENSE ./LICENSE
COPY --from=web-build /deps/web/dist ./internal/webui/dist
RUN mkdir -p /out/licenses /out/data /out/plugins /out/builtin-plugins/git-sync \
 && cp builtin/git-sync/manifest.json builtin/git-sync/index.html builtin/git-sync/app.js builtin/git-sync/style.css /out/builtin-plugins/git-sync/ \
 && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/noctuaplan ./cmd/noctuaplan \
 && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/builtin-plugins/git-sync/backend ./builtin/git-sync \
 && cp LICENSE /out/licenses/noctuaplan-LICENSE \
 && cp "$(go env GOROOT)/LICENSE" /out/licenses/go-LICENSE \
 && go list -m -f '{{.Path}} {{.Dir}}' all | while read -r mod dir; do \
      { [ "$mod" = noctuaplan ] || [ -z "$dir" ]; } && continue; \
      file=$(find "$dir" -maxdepth 1 -type f \( -iname 'LICENSE' -o -iname 'LICENSE.*' -o -iname 'COPYING' \) -print -quit); \
      if [ -n "$file" ]; then cp "$file" "/out/licenses/$(printf '%s' "$mod" | tr '/.' '__')-LICENSE"; fi; \
      notice=$(find "$dir" -maxdepth 1 -type f -iname 'NOTICE*' -print -quit); \
      if [ -n "$notice" ]; then cp "$notice" "/out/licenses/$(printf '%s' "$mod" | tr '/.' '__')-NOTICE"; fi; \
    done


FROM go-deps AS git-server-build
COPY cmd/gittestserver ./cmd/gittestserver
COPY internal/gittest ./internal/gittest
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/gittestserver ./cmd/gittestserver

# The golang base image already contains the real git binary used by the test
# server; this target is only used by the isolated end-to-end compose project.
FROM ${GO_IMAGE} AS git-server
COPY --from=git-server-build /out/gittestserver /gittestserver
ENV GITTEST_HTTP_ADDR=:9000 GITTEST_SSH_ADDR=:9001
EXPOSE 9000 9001
ENTRYPOINT ["/gittestserver"]

# ---- runtime --------------------------------------------------------------
FROM ${RUNTIME_IMAGE}
LABEL org.opencontainers.image.title="NoctuaPlan" org.opencontainers.image.licenses="MIT" org.noctuaplan.project="true"
COPY --from=build /out/noctuaplan /noctuaplan
COPY --from=build --chown=65532:65532 /out/data /app/data
COPY --from=build /out/plugins /app/plugins
COPY --from=build /out/builtin-plugins /app/builtin-plugins
COPY --from=build /out/licenses /licenses
ENV LISTEN_ADDR=0.0.0.0 PORT=8080 DATA_DIR=/app/data PLUGIN_DIR=/app/plugins BUILTIN_PLUGIN_DIR=/app/builtin-plugins
USER nonroot:nonroot
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=4s --start-period=5s --start-interval=1s CMD ["/noctuaplan", "healthcheck"]
ENTRYPOINT ["/noctuaplan"]

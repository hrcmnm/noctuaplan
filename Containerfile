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
COPY scripts ./scripts
CMD ["sh", "scripts/test-go.sh"]

FROM go-deps AS dev-api
ENV HOME=/tmp GOCACHE=/tmp/gocache

FROM go-deps AS build
COPY cmd ./cmd
COPY internal ./internal
COPY --from=web-build /deps/web/dist ./internal/webui/dist
COPY LICENSE /out/licenses/NoctuaPlan-LICENSE
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/noctuaplan ./cmd/noctuaplan && mkdir /out/data \
 && d="$(go list -m -f '{{.Dir}}' go.yaml.in/yaml/v3)" && cp "$d/LICENSE" /out/licenses/go-yaml-LICENSE && cp "$d/NOTICE" /out/licenses/go-yaml-NOTICE \
 && cp "$(go env GOROOT)/LICENSE" /out/licenses/go-LICENSE

# ---- runtime --------------------------------------------------------------
FROM ${RUNTIME_IMAGE}
LABEL org.opencontainers.image.title="NoctuaPlan" org.opencontainers.image.licenses="MIT" org.noctuaplan.project="true"
COPY --from=build /out/noctuaplan /noctuaplan
COPY --from=build --chown=65532:65532 /out/data /app/data
COPY --from=build /out/licenses /licenses
ENV LISTEN_ADDR=0.0.0.0 PORT=8080 DATA_DIR=/app/data
USER nonroot:nonroot
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=4s --start-period=5s --start-interval=1s CMD ["/noctuaplan", "healthcheck"]
ENTRYPOINT ["/noctuaplan"]

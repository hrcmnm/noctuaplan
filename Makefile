# NoctuaPlan. Run `make` to list the targets.
.DEFAULT_GOAL := help

# Container engine: docker or podman. Override with `make up ENGINE=podman`.
# A `docker` command that is really Podman (podman-docker) counts as podman.
ifeq ($(origin ENGINE),undefined)
ENGINE := $(shell if docker --version 2>/dev/null | grep -q '^Docker' || ! command -v podman >/dev/null; then echo docker; else echo podman; fi)
endif

# Rootless Docker maps the host user to container root; use UID/GID 0 so
# bind-mounted project files stay owned by you.
ifeq ($(ENGINE),docker)
ROOTLESS_DOCKER := $(shell docker info --format '{{.SecurityOptions}}' 2>/dev/null | grep -q 'rootless' && echo true)
endif
ifeq ($(ROOTLESS_DOCKER),true)
export NOCTUAPLAN_UID ?= 0
export NOCTUAPLAN_GID ?= 0
else
export NOCTUAPLAN_UID := $(shell id -u)
export NOCTUAPLAN_GID := $(shell id -g)
endif

FILES := -f compose.yaml
DEV_FILES := -f compose.dev.yaml
ifeq ($(ENGINE),podman)
# Podman's default image format silently drops HEALTHCHECK.
export BUILDAH_FORMAT := docker
COMPOSE_CMD := $(shell command -v podman-compose >/dev/null && echo podman-compose || echo podman compose)
# podman-compose otherwise keeps the old container after a rebuild.
UP_FLAGS := --force-recreate
ifeq ($(shell podman info --format '{{.Host.Security.Rootless}}' 2>/dev/null),true)
# Rootless Podman: map your user to the same UID in the container, so the
# project files stay owned by you. Empty USERNS_MODE means the engine default.
export USERNS_MODE := keep-id
endif
else
COMPOSE_CMD := docker compose
endif

COMPOSE := $(COMPOSE_CMD) $(FILES)
DEV := $(COMPOSE_CMD) $(DEV_FILES)
E2E := $(COMPOSE_CMD) -f compose.test.yaml
# The host directory mounted as /app/data: DATA_DIR from the environment, else
# from .env, else ./data (the same precedence Compose uses).
DATA_SOURCE = dir="$${DATA_DIR-$$(sed -n 's/^DATA_DIR=//p' .env 2>/dev/null | tail -n 1 | tr -d "\"'")}"; realpath -m "$${dir:-./data}"

.PHONY: help build up run down stop restart logs dev test test-go test-web test-e2e test-all clean clean-data

help: ## Print the available targets
	@awk 'BEGIN {FS = ":.*## "} /^[a-z0-9-]+:.*## / {printf "  make %-11s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

build: ## Build the production image
	$(COMPOSE) build

up: ## Build if needed and start in the background
	@mkdir -p "$$($(DATA_SOURCE))"
	$(COMPOSE) up -d --build $(UP_FLAGS)
	@for i in $$(seq 60); do $(COMPOSE) exec -T noctuaplan /noctuaplan healthcheck >/dev/null 2>&1 && exit 0; sleep 0.5; done; \
	echo "NoctuaPlan did not become healthy:"; $(COMPOSE) logs --tail=30; exit 1
	@$(MAKE) --no-print-directory where

run: up ## Same as up

where:
	@setting() { sed -n "s/^$$1=//p" .env 2>/dev/null | tail -n 1 | tr -d "\"'"; }; \
	port="$${PORT-$$(setting PORT)}"; addr="$${BIND_ADDRESS-$$(setting BIND_ADDRESS)}"; \
	case "$$addr" in ''|127.0.0.1|0.0.0.0) addr=localhost;; esac; \
	echo "NoctuaPlan is running at http://$$addr:$${port:-8080}"; \
	echo "Project files:        $$($(DATA_SOURCE))/projects"

down: ## Stop and remove the containers (project files are kept)
	$(COMPOSE) down

stop: down ## Same as down

restart: ## Restart the running container
	$(COMPOSE) restart
	@$(MAKE) --no-print-directory where

logs: ## Follow the container logs
	$(COMPOSE) logs -f --tail=100

dev: ## Hot-reload development servers in containers (Ctrl+C stops)
	@mkdir -p "$$($(DATA_SOURCE))"
	@echo "Open the Vite URL: http://localhost:$${DEV_PORT:-$$(sed -n 's/^DEV_PORT=//p' .env 2>/dev/null | grep . || echo 5173)}"
	$(DEV) up --build

test: test-go test-web ## Run unit, integration and component tests with coverage

test-go:
	$(ENGINE) build -f Containerfile --target test-go -t noctuaplan-test-go .
	$(ENGINE) run --rm --network none noctuaplan-test-go

test-web:
	$(ENGINE) build -f Containerfile --target test-web -t noctuaplan-test-web .
	$(ENGINE) run --rm --network none noctuaplan-test-web

test-e2e: ## Run the browser tests against a throwaway NoctuaPlan
	@mkdir -p test-results
	@export E2E_DATA="$$(mktemp -d)"; \
	trap '$(E2E) down -v >/dev/null 2>&1; rm -rf "$$E2E_DATA"' EXIT; trap 'exit 130' INT TERM; \
	$(E2E) build && $(E2E) up -d noctuaplan && $(E2E) run --rm e2e

test-all: ## Run test, then test-e2e
	@$(MAKE) --no-print-directory test
	@$(MAKE) --no-print-directory test-e2e

clean: ## Remove containers, images and local build output (never ./data)
	-$(COMPOSE) down --remove-orphans
	-$(DEV) down --remove-orphans
	-$(ENGINE) image rm -f noctuaplan:latest noctuaplan-dev-api noctuaplan-dev-web noctuaplan-test-go noctuaplan-test-web noctuaplan-e2e-app noctuaplan-e2e-runner
	-$(ENGINE) image prune -f --filter label=org.noctuaplan.project=true
	rm -rf web/node_modules web/dist e2e/node_modules test-results

clean-data: ## Delete ALL project files, after confirmation
	@dir="$$($(DATA_SOURCE))"; \
	printf 'This permanently deletes every project file in %s/projects\nType "delete" to confirm: ' "$$dir"; \
	read answer; \
	if [ "$$answer" != delete ]; then echo "Aborted; nothing was deleted."; exit 1; fi; \
	$(COMPOSE) down && rm -f "$$dir"/projects/*.yaml "$$dir"/projects/.*.tmp-*

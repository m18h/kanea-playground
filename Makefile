NODE ?= node
NPM ?= npm
K6 ?= k6
WASMTOOLS ?= wasm-tools
WASMTIME ?= wasmtime

PORT ?= 8081
HOST ?= 0.0.0.0
IMAGE ?= kanea-playground
FN_IMAGE ?= kanea-playground-fn
TAG ?= latest
BASE_URL ?= http://localhost:$(PORT)
FN_URL ?=
SCENARIO ?= load
DURATION ?=
RATE ?=

.PHONY: help deps wasm wasm-fn wasm-http run fn-serve test docker-build docker-run docker-push fn-image k6 k6-smoke k6-load k6-throughput k6-concurrency k6-cpu k6-wasm k6-stress clean

help:
	@echo "kanea-playground (all wasm authored in JS — no Rust toolchain needed)"
	@echo ""
	@echo "build & run"
	@echo "  make wasm            build both wasm modules into pkg/ (npm install runs once)"
	@echo "  make run             build the compute wasm + start the node app on PORT (default 8080)"
	@echo "  make fn-serve        serve the wasm FaaS function locally via wasmtime (:8090)"
	@echo "  make test            run the node smoke tests"
	@echo ""
	@echo "images (exercises real multi-stage builds — good kanea build-stage test)"
	@echo "  make docker-build    build the node app image ($(IMAGE):$(TAG))"
	@echo "  make docker-run      run the app image locally"
	@echo "  make docker-push     push the app image (REGISTRY-aware IMAGE)"
	@echo "  make fn-image        build the scratch image for the kanea function ($(FN_IMAGE):$(TAG))"
	@echo ""
	@echo "load testing (requires k6: brew install k6)"
	@echo "  make k6-smoke        walk every endpoint once"
	@echo "  make k6-load         default mixed load (throughput + concurrency + cpu)"
	@echo "  make k6-throughput   constant arrival-rate throughput test"
	@echo "  make k6-concurrency  ramping-VU concurrency test"
	@echo "  make k6-cpu          sustained wasm CPU load (autoscaling trigger)"
	@echo "  make k6-wasm         hit the wasm FaaS function"
	@echo "  make k6-stress       ramp arrival rate until it hurts"
	@echo ""
	@echo "  override with: BASE_URL=... FN_URL=... DURATION=60s RATE=300 SCENARIO=..."

deps: .deps

.deps: package.json package-lock.json
	$(NPM) install --no-audit --no-fund
	@touch .deps

wasm: wasm-fn wasm-http

wasm-fn: .deps wasm/fn.wat wasm/build-fn.mjs
	$(NODE) wasm/build-fn.mjs

wasm-http: .deps wasm/wasi-http/index.js wasm/wasi-http/build.mjs
	$(NODE) wasm/wasi-http/build.mjs
	$(WASMTOOLS) validate pkg/http-fn.wasm

run: wasm-fn
	PORT=$(PORT) HOST=$(HOST) $(NODE) server.js

fn-serve: wasm-http
	$(WASMTIME) serve -S cli pkg/http-fn.wasm --addr 127.0.0.1:8090

test: wasm-fn
	$(NODE) --test test/*.test.js

docker-build:
	docker build $(ADD_HOST) -t $(IMAGE):$(TAG) .

docker-run:
	docker run --rm -p $(PORT):8080 -e PORT=8080 $(IMAGE):$(TAG)

docker-push:
	docker push $(IMAGE):$(TAG)

fn-image:
	docker build $(ADD_HOST) -t $(FN_IMAGE):$(TAG) -f wasm/wasi-http/Dockerfile .

K6_ENV = -e BASE_URL=$(BASE_URL) $(if $(FN_URL),-e FN_URL=$(FN_URL),) $(if $(DURATION),-e DURATION=$(DURATION),) $(if $(RATE),-e RATE=$(RATE),)

# Some Docker networks resolve registry.npmjs.org to IPv6 only without IPv6
# egress; pin an IPv4 address resolved on the host for the build containers.
NPM_REGISTRY_IP ?= $(shell $(NODE) -e "require('dns').resolve4('registry.npmjs.org',(e,a)=>process.stdout.write(e||!a?'':a[0]))" 2>/dev/null)
ADD_HOST = $(if $(NPM_REGISTRY_IP),--add-host registry.npmjs.org:$(NPM_REGISTRY_IP),)

k6:
	$(K6) run $(K6_ENV) -e SCENARIO=$(SCENARIO) k6/loadtest.js

k6-smoke:
	$(K6) run $(K6_ENV) k6/smoke.js

k6-load:
	$(MAKE) k6 SCENARIO=load

k6-throughput:
	$(MAKE) k6 SCENARIO=throughput

k6-concurrency:
	$(MAKE) k6 SCENARIO=concurrency

k6-cpu:
	$(MAKE) k6 SCENARIO=cpu

k6-wasm:
	$(MAKE) k6 SCENARIO=wasm

k6-stress:
	$(MAKE) k6 SCENARIO=stress

clean:
	rm -rf pkg .deps

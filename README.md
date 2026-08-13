# kanea-playground

A load-testing playground for [kanea](https://github.com/m18h/kanea). Deploy it to a
kanea node, then drive traffic through it with k6 to measure throughput, concurrency,
the GitOps/BuildKit build stage, and the wasm FaaS path.

Two deployables live in this repo. **All wasm is authored in JavaScript — no Rust
toolchain required.**

| Artifact | What it is | Image |
|---|---|---|
| **Node web app** (`server.js`) | Zero-dependency `node:http` server with a dashboard and endpoints covering every workload type | `Dockerfile` (multi-stage: WAT→wasm build → `node:22-alpine`) |
| **wasm FaaS function** (`wasm/wasi-http/`) | wasi-http component built from plain JS via `componentize-js`, the shape kanea functions run (wasmtime shim) | `wasm/wasi-http/Dockerfile` (`FROM scratch` + `/app.wasm`) |

## Quickstart (local)

Requires: Node ≥ 20 (npm installs the wasm build deps), and optionally
`wasmtime`, `wasm-tools`, `k6`, Docker (`brew install wasmtime wasm-tools k6`).

```sh
make wasm                # npm install + build both wasm modules into pkg/
make run                 # builds pkg/fn.wasm, serves on :8080
make fn-serve            # optional: serve the wasm FaaS function locally on :8090
FUNCTION_URL=http://127.0.0.1:8090 make run   # wire the app's fn proxy to it
make test                # node --test smoke suite (16 tests)
```

Open http://localhost:8080 — the dashboard shows the **hostname**, instance id, pid,
memory, wasm status and live request stats, plus interactive pages:

- `/echo` — what the server actually received (headers, peer address, body)
- `/latency` — concurrent async-IO probe
- `/stream` — chunked-streaming probe
- `/wasm` — call the in-app wasm functions and the kanea function via proxy

## Endpoints

| Method | Path | Exercises |
|---|---|---|
| GET | `/healthz`, `/readyz` | probes |
| GET | `/api/info` | instance identity: hostname, pid, node version, cpus, memory, env |
| GET | `/api/stats` | request counters, in-flight, latency percentiles (JSON) |
| GET | `/metrics` | Prometheus scrape target |
| GET/POST | `/api/echo` | request echo (headers/query/body/peer) |
| GET | `/api/io?ms=N` | async wait without blocking the event loop |
| GET | `/api/cpu?iters=N[&engine=js]` | CPU burn — wasm engine by default, `js` to compare |
| GET | `/api/fib?n=N` | wasm i64 compute |
| GET/POST | `/api/hash` | wasm fnv1a over query param or body |
| GET | `/api/stream?chunks=&size=&delay=` | chunked streaming |
| GET | `/api/error?rate=0..1` | synthetic 500s |
| GET | `/api/alloc?mb=N&hold=1` (DELETE frees) | memory pressure |
| GET | `/api/fn-proxy/<path>` | server-side call to the kanea function (`FUNCTION_URL`) |

## The wasm modules (both authored in JS)

**Compute module — `wasm/fn.wat` → `pkg/fn.wasm` (~300 bytes).** A hand-written WAT
module assembled by `wasm/build-fn.mjs` using `wabt`. It is loaded inside the Node
process and backs `/api/fib`, `/api/cpu` and `/api/hash`. Exports: `fib` (i64),
`busy` (xorshift CPU burn), `fnv1a` (hash over wasm memory) and `alloc` (bump
allocator for passing buffers in).

**FaaS function — `wasm/wasi-http/index.js` → `pkg/http-fn.wasm`.** A wasi-http
proxy written in plain JavaScript using the standard `fetch`-event API
(`addEventListener('fetch', …)` with `Request`/`Response`). `wasm/wasi-http/build.mjs`
runs [componentize-js](https://github.com/bytecodealliance/jco) to embed it in a
SpiderMonkey engine and produce a WebAssembly Component exporting
`wasi:http/incoming-handler` — the interface kanea's wasmtime shim serves. The
wasi-http WIT world is vendored in `wasm/wasi-http/wit/`. Routes:

| Path | Behaviour |
|---|---|
| `/` | JSON hello: method, path, query, headers, invocation counter |
| `/healthz` | liveness |
| `/fib?n=N` | wasm compute (i64 via BigInt) |
| `/hog?mb=N` | allocates N MiB and holds it; **no `mb` = allocate until OOM-killed** — for testing kanea's cgroup memory caps |

Two things to know about the JS function:

- It embeds SpiderMonkey, so the component is ~14 MB and the runtime baseline is
  tens of MiB — the example kanea spec gives it 256 MiB. Factor that into `/hog`
  cap tests.
- The component targets `wasi:http@0.2.10` (the version componentize-js's engine
  is built against). Kanea's own spike validated a Rust-built `0.2.12` module on
  its shim; 0.2.x interfaces are shape-stable, but if your kanea's shim is
  version-strict, verify the function deploys before trusting FaaS results.

Build and check it without kanea:

```sh
make wasm-http
wasmtime serve -S cli pkg/http-fn.wasm --addr 127.0.0.1:8090   # -S cli provides the wasi:cli imports the engine needs
curl localhost:8090/fib?n=30
```

## Load testing with k6

```sh
make k6-smoke                                        # walk every endpoint once
make k6-load   BASE_URL=https://pg.example.com       # mixed: throughput + concurrency + cpu
make k6-throughput BASE_URL=... RATE=300             # constant arrival rate
make k6-concurrency BASE_URL=... DURATION=60s        # ramping VUs
make k6-cpu    BASE_URL=...                          # sustained wasm CPU load (autoscaling trigger)
make k6-wasm   BASE_URL=... FN_URL=https://fn.example.com   # hit the kanea function
make k6-stress BASE_URL=...                          # ramp arrival rate until it hurts
```

`FN_URL` points k6 at the deployed function directly; without it, wasm requests go
through the app's `/api/fn-proxy` (which needs `FUNCTION_URL` set on the app).

## Deploying to kanea

CI (`.github/workflows/build.yml`) builds and tests on every push, then builds
and publishes both images to GHCR (public):

- `ghcr.io/m18h/kanea-playground:main` — the Node app
- `ghcr.io/m18h/kanea-playground-fn:main` — the wasm FaaS function (scratch + `/app.wasm`)

The multi-stage Dockerfiles are deliberately real build workloads (npm + wasm
tooling running inside BuildKit) — a kanea GitOps pipeline pointed at this repo
exercises the build stage end to end. An example spec lives in
[`deploy/kanea.hcl`](deploy/kanea.hcl): the service (2 replicas behind `expose`)
plus the wasm `function` with an http trigger.

> Local-build note: on Docker networks whose resolver returns IPv6-only records
> for `registry.npmjs.org` (no IPv6 egress), npm in the build container times
> out. `make docker-build` / `make fn-image` detect this and pass
> `--add-host registry.npmjs.org:<ipv4>` automatically.

Suggested test matrix once deployed:

1. **Build stage** — push the repo, wire a pipeline, watch BuildKit produce both images.
2. **Routing/LB** — `count = 2+`, then `watch -n0.2 'curl -s https://<domain>/api/info | jq .hostname'` — hostnames should alternate between replicas.
3. **Throughput** — `make k6-throughput RATE=<ramp>` until p95 or error thresholds slip.
4. **Concurrency** — `make k6-concurrency`; compare `/api/io` wall time vs `wait × VUs` (event loop should keep them overlapping).
5. **Autoscaling** — `make k6-cpu` and watch the dashboard/kanea dashboard for new replicas; `/api/alloc?hold=1` does the same via memory.
6. **FaaS** — deploy the function image, `make k6-wasm FN_URL=...`; `/hog` verifies the function's memory cap kills it (kanea spike check G).
7. **Error path** — k6 against `/api/error?rate=0.5` while watching the dashboard status breakdown.

## Layout

```
server.js               node:http app (zero runtime deps)
lib/stats.js            request counters + latency ring buffer + prometheus output
lib/wasm.js             loads pkg/fn.wasm (fib/busy/fnv1a + bump allocator)
public/                 dashboard + echo/latency/stream/wasm pages
wasm/fn.wat             compute module source (WAT)
wasm/build-fn.mjs       JS build: fn.wat -> pkg/fn.wasm (wabt)
wasm/wasi-http/index.js the FaaS function (plain JS, fetch-event API)
wasm/wasi-http/build.mjs JS build: componentize-js -> pkg/http-fn.wasm
wasm/wasi-http/wit/     vendored wasi:http@0.2.10 world (trimmed to the proxy)
wasm/wasi-http/Dockerfile  scratch image for the kanea function
k6/loadtest.js          scenarios: smoke/load/throughput/concurrency/cpu/wasm/stress
k6/smoke.js             one-VU endpoint walk
deploy/kanea.hcl        example service + function spec
Dockerfile              multi-stage app image (wabt build -> node runtime)
```
